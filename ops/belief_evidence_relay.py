#!/usr/bin/env python3
"""R3 信念晋升证据递送器（B236/B235，2026-12-12）

**问题**（体检弱点1）：「学习.偶遇」tentative 12 天 verif=0——不是证据不够，
是没人把真实任务证据递给晋升判据。晋升 API 早已完备（verify/verificationKey/
expectedPreviousHash/两次独立→consolidated），缺的只是**消费入口**。

**纪律**（v1 评审 Y8）：
- 本工具**只产候选证据＋来源回执，不自动登记**（登记须主脑/人确认）。
- verificationKey 必须绑定**真实任务回执**（BACKLOG B 编号 ＋ checkpoint done 证据），
  **拒绝纯文本/关键词相似匹配**（防阅读自述被登记为验证）。
- 不改 belief（引擎 addPersonaBelief 的 reflection 作者约束由调用方满足）。

用法：
  python3 belief_evidence_relay.py                 # 列 tentative belief ＋ 候选证据
  python3 belief_evidence_relay.py --key 学习.偶遇  # 只看某条
  python3 belief_evidence_relay.py --json          # 机器可读

输出候选后，由主脑判断同向性并显式调 /v1/purpose/persona/belief 登记（verify=true）。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
SERVICE = HOME / ".leafmem" / "agent-service.json"
CHECKPOINTS = HOME / "WorkBuddy" / "mission" / ".workbuddy" / "memory" / "checkpoints"
BACKLOG = HOME / "WorkBuddy" / "mission" / ".workbuddy" / "memory" / "BACKLOG.md"
SCOPE = "agent:workbuddy"


def api_key() -> str:
    return json.loads(SERVICE.read_text())["apiKey"]


def get(path: str) -> dict:
    req = urllib.request.Request(
        f"http://127.0.0.1:3377{path}", headers={"Authorization": f"Bearer {api_key()}"}
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def load_backlog_ids() -> set[str]:
    if not BACKLOG.exists():
        return set()
    return set(re.findall(r"\bB\d{2,4}\b", BACKLOG.read_text(encoding="utf-8")))


def real_task_receipts() -> list[dict]:
    """真实任务回执＝checkpoint 中有 done 步骤且证据路径真实存在的任务。

    只认机械可核的：①B 编号在 BACKLOG 有登记 ②至少一个 done 步 ③该步 evidence
    路径真实存在（存在性≠有效性，故还要 evidence 非空）。
    **不认**：纯文本描述、自述完成、无证据路径的 done。
    """
    known = load_backlog_ids()
    out = []
    if not CHECKPOINTS.exists():
        return out
    for f in sorted(CHECKPOINTS.glob("*.json")):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        tid = str(d.get("task_id") or f.stem)
        steps = d.get("steps") or []
        done = [s for s in steps if s.get("status") == "done"]
        if not done:
            continue
        verified_evidence = []
        for s in done:
            for p in s.get("evidence") or []:
                try:
                    if Path(os.path.expanduser(str(p))).exists():
                        verified_evidence.append({"step": s.get("step", "")[:60], "path": str(p)})
                except Exception:
                    continue
        if not verified_evidence:
            continue
        out.append(
            {
                "taskId": tid,
                "in_backlog": tid in known,
                "title": str(d.get("title", ""))[:80],
                "doneSteps": len(done),
                "totalSteps": len(steps),
                "evidence": verified_evidence[:3],
                "verificationKey": f"task-{tid}-verified",
            }
        )
    return out


def match_candidates(belief: dict, receipts: list[dict]) -> list[dict]:
    """产候选：只做**机械可核的资格过滤**，同向性判断留给主脑。

    资格＝①任务在 BACKLOG 登记 ②有真实证据 ③verificationKey 未被用过。
    **不做文本相似匹配**（评审 Y8：防阅读/自述被当验证）。
    """
    used = set(belief.get("verificationKeys") or [])
    out = []
    for r in receipts:
        if not r["in_backlog"]:
            continue
        if r["verificationKey"] in used:
            continue
        out.append(
            {
                **r,
                "needsHumanJudgement": "同向性须主脑判断：该任务的真实结果是否支持该判断？",
                "notAutoRegistered": True,
            }
        )
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--key", default="")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    persona = get(f"/v1/purpose/persona?scope={SCOPE}")
    beliefs = persona.get("beliefs") or []
    targets = [
        b
        for b in beliefs
        if b.get("status") in ("tentative", "revised")
        and (not args.key or b.get("key") == args.key)
    ]
    receipts = real_task_receipts()

    report = {
        "generatedAt": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "realTaskReceipts": len(receipts),
        "beliefs": [],
        "discipline": "只产候选不自动登记；verificationKey 绑真实任务回执；拒纯文本匹配",
    }
    for b in targets:
        cands = match_candidates(b, receipts)
        report["beliefs"].append(
            {
                "key": b.get("key"),
                "status": b.get("status"),
                "verifications": b.get("verifications", 0),
                "needMore": max(0, 2 - int(b.get("verifications", 0))),
                "statement": b.get("statement", ""),
                "appliesWhen": b.get("appliesWhen", ""),
                "hash": b.get("hash", ""),
                "candidates": cands,
            }
        )

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
        return 0

    print(f"真实任务回执源：{len(receipts)} 个（BACKLOG 登记＋done 步＋证据路径实存）")
    for b in report["beliefs"]:
        print(f"\n【{b['key']}】{b['status']} verif={b['verifications']} 还需 {b['needMore']} 次独立验证")
        print(f"  判断：{b['statement']}")
        print(f"  处境：{b['appliesWhen']}")
        if not b["candidates"]:
            print("  候选：无（资格过滤后为空——不得为凑数放宽资格）")
        for c in b["candidates"]:
            print(f"  候选 {c['taskId']}：{c['title']}")
            print(f"    done {c['doneSteps']}/{c['totalSteps']}｜key={c['verificationKey']}")
            for e in c["evidence"][:2]:
                print(f"    证据：{e['path']}")
        print("  ⚠️ 同向性须主脑判断后显式登记，本工具不自动写入")
    return 0


if __name__ == "__main__":
    sys.exit(main())
