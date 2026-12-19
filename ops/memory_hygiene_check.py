#!/usr/bin/env python3
"""memory_hygiene_check.py — LeafMem 存放卫生守卫（只读，周检用）。

为什么存在：E5 已把 2,411 条 superseded 归档后物理删除。但**未来还会再产生**
superseded（迁移残留、冲突标记），若不设守卫就会慢慢堆回"死重量"——
过期记录虽被检索过滤，却仍占库体、仍进 FTS 统计。

检查项（任一异常 → exit 1）：
  1. superseded / archived 数量超阈值（默认 300，正常应为 0 或几十条瞬时状态）
  2. 存在 superseded 但 supersededBy 指向不存在的记录（悬空指针 = 删了块没删旧条）
  3. FTS 孤儿行（fts 有行但 memory_items 无此 id）> 0  —— 会扰动 BM25 的 idf
  4. 归档文件存在性：backups/02mem 下至少有一份 superseded-archive-*.json.gz
  5. quick_check 不为 ok

输出：JSON 摘要到 stdout + 结果文件，便于自动化判定与留痕。
"""
from __future__ import annotations

import glob
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

DB = os.environ.get("LEAFMEM_DB") or os.path.expanduser("~/.leafmem/memory.sqlite")
BACKUP_DIR = os.path.expanduser("~/WorkBuddy/backups/02mem")
OUT = Path(__file__).resolve().parent / "runs" / "hygiene-check.json"
SUPERSEDED_LIMIT = 300


def main() -> int:
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=30)
    total = con.execute("SELECT count(*) FROM memory_items").fetchone()[0]
    superseded = con.execute(
        "SELECT count(*) FROM memory_items WHERE json_extract(metadata_json,'$.status') IN ('superseded','archived')"
    ).fetchone()[0]
    active = con.execute(
        "SELECT count(*) FROM memory_items WHERE COALESCE(json_extract(metadata_json,'$.status'),'active')"
        " NOT IN ('superseded','archived')"
    ).fetchone()[0]
    ids = {r[0] for r in con.execute("SELECT id FROM memory_items")}
    dangling = []
    for rid, meta in con.execute(
        "SELECT id, metadata_json FROM memory_items WHERE json_extract(metadata_json,'$.supersededBy') IS NOT NULL"
    ):
        try:
            refs = json.loads(meta or "{}").get("supersededBy") or []
        except Exception:
            refs = []
        if isinstance(refs, str):
            refs = [refs]
        missing = [x for x in refs if x not in ids]
        if missing:
            dangling.append({"id": rid[:8], "missing": len(missing)})
    fts_rows = con.execute("SELECT count(*) FROM memory_items_fts").fetchone()[0]
    fts_orphans = con.execute(
        "SELECT count(*) FROM memory_items_fts WHERE id NOT IN (SELECT id FROM memory_items)"
    ).fetchone()[0]
    # 🔴 2026-10-22 新增：**缺失**演化指针（不是悬空）。
    # 原守卫只查"supersededBy 指向不存在"，查不出"该有却没有"——
    # 早期版本只写 status/supersededAt，库里 3 条 superseded 的 supersededBy 全为 null
    # 而守卫一直报 OK。演化链断了就答不出"这条被谁取代"，也无法反向回滚。
    # 例外：归档后物理删除的场景（superseded 但新版本已不存在）不算缺陷，故按"有 active 同主题页"才判。
    superseded_no_ptr = con.execute(
        "SELECT count(*) FROM memory_items"
        " WHERE json_extract(metadata_json,'$.status')='superseded'"
        "   AND coalesce(json_extract(metadata_json,'$.supersededBy'),'')=''"
    ).fetchone()[0]
    quick = con.execute("PRAGMA quick_check").fetchone()[0]
    con.close()

    archives = sorted(glob.glob(os.path.join(BACKUP_DIR, "superseded-archive-*.json.gz")))
    issues = []
    if superseded > SUPERSEDED_LIMIT:
        issues.append(f"superseded/archived 累计 {superseded} 条 > 阈值 {SUPERSEDED_LIMIT}")
    if dangling:
        issues.append(f"{len(dangling)} 条 supersededBy 指向不存在的记录")
    if superseded_no_ptr:
        issues.append(f"{superseded_no_ptr} 条 superseded 缺 supersededBy（演化链断，"
                      f"修：status_page_gen.py --backfill-superseded-by）")
    if fts_orphans > 0:
        issues.append(f"FTS 孤儿 {fts_orphans} 行（扰动 BM25 idf）")
    if not archives:
        issues.append("backups/02mem 下没有 superseded 归档文件（删了却无回滚通道）")
    if quick != "ok":
        issues.append(f"quick_check = {quick}")

    report = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "total": total, "active": active, "superseded": superseded,
        "fts_rows": fts_rows, "fts_orphans": fts_orphans,
        "superseded_no_ptr": superseded_no_ptr,
        "dangling_refs": dangling[:5], "archives": [os.path.basename(a) for a in archives[-3:]],
        "quick_check": quick, "issues": issues, "ok": not issues,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))
    return 0 if not issues else 1


if __name__ == "__main__":
    sys.exit(main())
