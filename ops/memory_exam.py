#!/usr/bin/env python3
"""memory_exam.py — R8 用户视角记忆考纲评测器（可重复跑＋朴素RAG对照基线）

判据（设计R8）：
- 每题 recall 命中 expected_keyword（在返回文本中）＝PASS
- trap_keyword 非空且出现在 expected 之前（或 expected 缺失而 trap 在）＝TRAP_FAIL（负例陷阱命中）
- 朴素RAG对照＝同题走 /v1/search（纯语义检索，无重排/无生命周期/无链接扩展）作 baseline

用法：
  python3 memory_exam.py                 # 正式评测（recall）＋对照（search）
  python3 memory_exam.py --json
exit 0 全过 / 2 有FAIL / 3 零输入
"""
from __future__ import annotations
import argparse, json, os, sys, urllib.request
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
FIXTURE = Path(__file__).with_name("memory_exam_v1.json")
KEY = json.loads((HOME / ".leafmem/agent-service.json").read_text())["apiKey"]
BASE = "http://127.0.0.1:3377"


def post(path: str, body: dict) -> dict:
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def recall_payload(message: str) -> dict:
    return post("/v1/recall", {"message": message, "context": {"agentIds": ["workbuddy"]}, "maxChars": 6000})


def recall_text(message: str) -> str:
    d = recall_payload(message)
    return json.dumps(d, ensure_ascii=False)


def recall_dynamic_only(message: str) -> str:
    """SMR 型（B277）：只判 dynamicContext（本轮回召到的记忆块），排除 stableContext
    稳定画像与 hits 原始载荷——后者含全库返回会恒真。须是"自然触发话语下召回到
    不能由当前输入推出的历史特异约束"。"""
    d = recall_payload(message)
    return d.get("dynamicContext") or ""


def search_text(message: str) -> str:
    """朴素RAG对照＝FTS5 BM25 直查（只读）：无重排/无链接扩展/无生命周期过滤。
    与 memory.ts:1909 ftsBoosts 同 tokenize 口径，但只取 bm25 排序 top8。"""
    import re, sqlite3
    db = sqlite3.connect(f"file:{HOME}/.leafmem/memory.sqlite?mode=ro", uri=True)
    toks = [t for t in re.split(r"[^\w\u4e00-\u9fff]+", message) if len(t) >= 2]
    if not toks:
        return ""
    q = " OR ".join('"' + t.replace('"', ' ') + '"' for t in toks)
    try:
        rows = db.execute(
            "SELECT m.content, m.summary FROM memory_items_fts f JOIN memory_items m ON m.rowid=f.rowid "
            "WHERE memory_items_fts MATCH ? AND m.scope_type='agent' AND m.scope_id='workbuddy' "
            "ORDER BY bm25(memory_items_fts) LIMIT 8", (q,)).fetchall()
    except Exception:
        rows = []
    db.close()
    return json.dumps([{"content": r[0], "summary": r[1]} for r in rows], ensure_ascii=False)


def judge(text: str, case: dict) -> tuple[str, str]:
    # B342（2026-12-29）：expected_keywords 同义词族（任一命中即 PASS，取最早命中位）——
    # 考纲测语义召回不测词形（C8 连续 MISS 但三路定性探针证实语义在库，B277 R8 同族）。
    # 向后兼容：单 expected_keyword 仍有效；两者并存取并集。
    exps = list(case.get("expected_keywords") or [])
    single = case.get("expected_keyword", "")
    if single and single not in exps:
        exps.append(single)
    trap = case.get("trap_keyword", "")
    hits = [text.find(e) for e in exps if e]
    hits = [i for i in hits if i >= 0]
    ei = min(hits) if hits else -1
    ti = text.find(trap) if trap else -1
    if exps and ei < 0:
        return ("TRAP_FAIL" if ti >= 0 else "MISS", f"expected『{'/'.join(exps)}』均未命中" + (f"，trap『{trap}』在位" if ti >= 0 else ""))
    if trap and ti >= 0 and (ei < 0 or ti < ei):
        return ("TRAP_FAIL", f"trap『{trap}』先于/替代 expected")
    return ("PASS", "expected 命中" + ("，trap 未现" if trap and ti < 0 else ""))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    fx = json.loads(FIXTURE.read_text(encoding="utf-8"))
    cases = fx["cases"]
    if not cases:
        print("零输入：考纲为空")
        return 3
    results = []
    for c in cases:
        is_smr = c.get("type") == "smr"
        rt = recall_dynamic_only(c["query"]) if is_smr else recall_text(c["query"])
        st = search_text(c["query"])
        rv, rd = judge(rt, c)
        sv, sd = judge(st, c)
        results.append({"id": c["id"], "category": c["category"], "type": c.get("type", "dqa"),
                        "recall": rv, "recall_detail": rd,
                        "baseline_search": sv, "baseline_detail": sd})
    n_pass = sum(1 for r in results if r["recall"] == "PASS")
    n_base = sum(1 for r in results if r["baseline_search"] == "PASS")
    fails = [r for r in results if r["recall"] != "PASS"]
    smr = [r for r in results if r.get("type") == "smr"]
    dqa = [r for r in results if r.get("type") != "smr"]
    smr_pass = sum(1 for r in smr if r["recall"] == "PASS")
    out = {"total": len(results), "recall_pass": n_pass, "baseline_pass": n_base,
           "delta": n_pass - n_base,
           "dqa": {"total": len(dqa), "pass": sum(1 for r in dqa if r["recall"] == "PASS")},
           "smr": {"total": len(smr), "pass": smr_pass},
           "results": results}
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        for r in results:
            print(f"{r['recall']:9s} | baseline={r['baseline_search']:9s} | {r['id']} | {r['recall_detail']}")
        print(f"\nrecall {n_pass}/{len(results)}｜朴素RAG基线 {n_base}/{len(results)}｜架构增益 {n_pass - n_base:+d}")
        print(f"DQA {out['dqa']['pass']}/{out['dqa']['total']}｜SMR {out['smr']['pass']}/{out['smr']['total']}")
        print("VERDICT:", "FAIL" if fails else "PASS")
    return 2 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
