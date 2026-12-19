#!/usr/bin/env python3
"""archive_and_purge.py — E5'：把 superseded 记录**归档后立即物理删除**（取代原定 30 天等待）。

为什么取消 30 天等待（2026-10-22 实测依据）：
  1. 2,411 条 superseded 的**全量**覆盖核验 100% 通过（内容完整存在于其 v3 块中），指针零悬空；
  2. 在副本库上模拟删除后，**注入路径指标完全不变**（R@1=27 R@3=33 R@8=35 MRR=0.741，分类逐项相同）；
  3. 内容还有两重来源：v3 块 + 源 md 文件本身。
  ⇒ 安全性是**结构性**的（覆盖 + 备份 + 归档），不是时间性的。等 30 天不产生任何新信息，
     反而制造"到期无人执行"的烂尾风险（本项目已有同类教训）。

可回滚设计（这才是"等 30 天"真正想要的东西）：
  - 归档 JSON.gz（全字段）+ sha256，可被 restore_archive.py 原样写回；
  - 删前 VACUUM INTO 整库快照。

三道前置门禁（任一不过即中止，不删）：
  A. 覆盖：squeeze(旧正文) ⊆ squeeze(引用块正文拼接)  —— 全量，不是抽样
  B. 指针：supersededBy 全部指向存在的 v3 块
  C. 归档：写入后读回校验条数与 id 集合一致

用法：
  python3 archive_and_purge.py              # 预检 + 归档 + 快照，不删除
  python3 archive_and_purge.py --purge      # 追加真删除
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from daily_chunker import normalize, squeeze  # noqa: E402

DB = os.path.expanduser("~/.leafmem/memory.sqlite")
BACKUP_DIR = Path(os.path.expanduser("~/WorkBuddy/backups/02mem"))
RUNS = Path(__file__).resolve().parent / "runs"
STAMP = time.strftime("%Y%m%d")
SCOPE = "agent:workbuddy"
PREFIX_LEN = 120


def strip_prefix(text: str) -> str:
    t = (text or "").lstrip()
    if t.startswith("["):
        end = t.find("]")
        if 0 < end <= PREFIX_LEN:
            return t[end + 1 :].strip()
    return t


def load_cfg() -> tuple[str, str]:
    cfg = json.loads((Path.home() / ".leafmem/agent-service.json").read_text())
    return f"http://127.0.0.1:{cfg['port']}", cfg["apiKey"]


def api(base: str, key: str, method: str, path: str, body=None, timeout: int = 180):
    req = urllib.request.Request(
        base + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--purge", action="store_true", help="归档并预检通过后执行物理删除")
    ap.add_argument("--chunk", type=int, default=100)
    args = ap.parse_args()

    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30)
    rows = {rid: (content or "", meta) for rid, content, meta in con.execute(
        "SELECT id, content, metadata_json FROM memory_items")}
    total_before = len(rows)
    superseded = {rid: json.loads(meta or "{}") for rid, (_, meta) in rows.items()
                  if (json.loads(meta or "{}") or {}).get("status") == "superseded"}
    con.close()
    print(f"库内 {total_before} 条｜superseded {len(superseded)} 条")
    if not superseded:
        print("无 superseded，无需动作")
        return 0

    # ---- 门禁 A+B：覆盖与指针（全量）----
    bad_cov, bad_ptr = [], []
    for rid, meta in superseded.items():
        ids = meta.get("supersededBy") or []
        if not ids or not all(cid in rows for cid in ids):
            bad_ptr.append(rid)
            continue
        joined = squeeze("".join(strip_prefix(rows[cid][0]) for cid in ids))
        old = squeeze(normalize(strip_prefix(rows[rid][0])))
        if old and old not in joined:
            bad_cov.append(rid)
    print(f"  门禁A 覆盖不成立 {len(bad_cov)}｜门禁B 指针异常 {len(bad_ptr)}")
    if bad_cov or bad_ptr:
        print("  ❌ 前置门禁未过，中止（不归档、不删除）")
        for x in (bad_cov + bad_ptr)[:5]:
            print("    -", x[:8])
        return 1

    # ---- 归档 ----
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    RUNS.mkdir(parents=True, exist_ok=True)
    arc_path = BACKUP_DIR / f"superseded-archive-{STAMP}.json.gz"
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30)
    payload = []
    for rid in superseded:
        r = con.execute(
            "SELECT id, scope_type, scope_id, scope_weight, kind, content, summary, confidence,"
            " importance, source, tags_json, metadata_json, created_at, updated_at"
            " FROM memory_items WHERE id = ?", (rid,)).fetchone()
        payload.append({
            "id": r[0], "scope_type": r[1], "scope_id": r[2], "scope_weight": r[3],
            "kind": r[4], "content": r[5], "summary": r[6], "confidence": r[7],
            "importance": r[8], "source": r[9], "tags_json": r[10], "metadata_json": r[11],
            "created_at": r[12], "updated_at": r[13],
        })
    con.close()
    raw = json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "count": len(payload),
                      "records": payload}, ensure_ascii=False).encode()
    with gzip.open(arc_path, "wb") as f:
        f.write(raw)
    digest = hashlib.sha256(raw).hexdigest()

    # ---- 门禁 C：归档读回校验 ----
    with gzip.open(arc_path, "rb") as f:
        back = json.loads(f.read())
    ids_in = {x["id"] for x in back["records"]}
    ok_archive = len(back["records"]) == len(superseded) and ids_in == set(superseded)
    print(f"  门禁C 归档读回：{len(back['records'])} 条 / id 集合一致={ids_in == set(superseded)}"
          f"｜sha256={digest[:16]}…｜{arc_path.name} ({arc_path.stat().st_size // 1024}KB)")
    if not ok_archive:
        print("  ❌ 归档校验失败，中止")
        return 1
    if not args.purge:
        print("\n[预检通过] 归档已写入；未删除。加 --purge 执行物理删除。")
        return 0

    # ---- 快照（删前整库）----
    snap = BACKUP_DIR / f"memory-before-purge-{STAMP}.sqlite"
    if not snap.exists():
        c2 = sqlite3.connect(DB)
        c2.execute(f"VACUUM INTO '{snap}'")
        c2.close()
    print(f"  快照：{snap.name} ({snap.stat().st_size // 1024 // 1024}MB)")

    # ---- 物理删除（HTTP，带 scope；断言每批 deleted == len）----
    base, key = load_cfg()
    ids = list(superseded)
    deleted = 0
    began = time.time()
    started_iso = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime())
    for i in range(0, len(ids), args.chunk):
        part = ids[i : i + args.chunk]
        resp = api(base, key, "DELETE", "/v1/memories/batch",
                   {"ids": part, "scope": SCOPE}, timeout=600)
        got = resp.get("deleted", 0)
        if got != len(part):
            print(f"  ❌ 批次 {i} 删除数不符：期望 {len(part)} 实得 {got}")
            return 1
        deleted += got
        print(f"  删除 {i + len(part)}/{len(ids)}（累计 {deleted}）")
    print(f"  删除完成 {deleted} 条，用时 {round(time.time() - began, 1)}s")

    # ---- 收尾：FTS 孤儿清理 + 复核 ----
    con = sqlite3.connect(DB)
    orphans = con.execute(
        "SELECT count(*) FROM memory_items_fts WHERE id NOT IN (SELECT id FROM memory_items)"
    ).fetchone()[0]
    if orphans:
        con.execute("DELETE FROM memory_items_fts WHERE id NOT IN (SELECT id FROM memory_items)")
        con.commit()
    left_sup = con.execute(
        "SELECT count(*) FROM memory_items WHERE json_extract(metadata_json,'$.status')='superseded'"
    ).fetchone()[0]
    total_after = con.execute("SELECT count(*) FROM memory_items").fetchone()[0]
    fts_after = con.execute("SELECT count(*) FROM memory_items_fts").fetchone()[0]
    con.close()

    # 收尾断言：删除期间可能有**其他会话写入**（实测 2026-10-22 有 1 条 lesson 在窗口内写入）。
    # 不能简单断言 total_after == total_before - deleted，否则并发写会被误报成"删除不完整"。
    # 正确做法：差额必须能由"窗口内新建的记录"解释，否则才算异常。
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30)
    new_rows = [(rid, created) for rid, created in con.execute(
        "SELECT id, created_at FROM memory_items WHERE created_at >= ?", (started_iso,))]
    con.close()
    expected_min = total_before - deleted
    delta = total_after - expected_min
    concurrency_ok = delta >= 0 and delta <= len(new_rows)
    report = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "archived": len(payload), "archive": str(arc_path), "sha256": digest,
        "snapshot": str(snap), "deleted": deleted,
        "superseded_left": left_sup, "orphan_fts_cleaned": orphans,
        "total_before": total_before, "total_after": total_after, "fts_rows": fts_after,
        "delta_vs_expected": delta,
        "concurrent_writes": [{"id": r[:8], "created": c} for r, c in new_rows[:5]],
        "concurrency_ok": concurrency_ok,
    }
    (RUNS / "e5-purge-result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"\n结果：总 {total_before} → {total_after}｜superseded 残留 {left_sup}｜"
          f"FTS 孤儿清理 {orphans}｜FTS 行 {fts_after}")
    if delta:
        print(f"  差额 {delta:+d} 条，窗口内新写入 {len(new_rows)} 条"
              f"（{'可由并发写解释' if concurrency_ok else '无法解释，需排查'}）")
    ok = left_sup == 0 and concurrency_ok and delta <= len(new_rows)
    print("结论:", "✅ 通过" if ok else "❌ 未达预期")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
