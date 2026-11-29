#!/usr/bin/env python3
"""DSH 会话日志 → 每日工作摘要（LeafMem 回流源，2026-11-29 L3）。

读 ~/.dsh/sessions/*/session-*/session.v4.jsonl.zstd（多帧 zstd，魔数切帧），
按 turn 聚合（user 问题 + assistant 结论 + 工具调用摘要），按日产出
~/.dsh/memory-daily/YYYY-MM-DD.md（与 WorkBuddy daily md 同构，节标题＝会话主题）。

幂等：state 记 session → 已消化最大 seq；只追加新 turn。
回流：哨兵 ingest-daily-logs --source "dsh=$HOME/.dsh/memory-daily"。
🔴 回流的是工作日志（experience 层），不是把会话全量塞记忆。

用法：python3 ops/dsh-session-digest.py [--state ~/.leafmem/dsh-digest-state.json] [--dry-run]
"""
import argparse
import datetime
import json
import os
import sys
from pathlib import Path

import zstandard

MAGIC = bytes([0x28, 0xB5, 0x2F, 0xFD])
SESS_ROOT = Path.home() / ".dsh" / "sessions"
OUT_DIR = Path.home() / ".dsh" / "memory-daily"
DEFAULT_STATE = Path.home() / ".leafmem" / "dsh-digest-state.json"


def read_events(path: Path):
    """多帧安全解压（dsh-seams 实证：常规 zlib 只解第一帧）。"""
    data = path.read_bytes()
    idxs, i = [], 0
    while True:
        j = data.find(MAGIC, i)
        if j < 0:
            break
        idxs.append(j)
        i = j + 4
    d = zstandard.ZstdDecompressor()
    events = []
    for k, s in enumerate(idxs):
        e = idxs[k + 1] if k + 1 < len(idxs) else len(data)
        try:
            chunk = d.decompress(data[s:e], max_output_size=64 * 1024 * 1024)
            events += [json.loads(ln) for ln in chunk.decode("utf-8").strip().split("\n") if ln.strip()]
        except Exception:
            continue
    return events


def text_of(content):
    if isinstance(content, str):
        return content
    return "\n".join(b.get("text", "") for b in (content or []) if b.get("type") == "text")


def aggregate_turns(events):
    """按 turn/start..turn/end seq 区间聚合。返回 {turn: {date, user, answer, tools, title}}。"""
    bounds = []
    for ev in events:
        if ev.get("type") in ("turn/start", "turn/end"):
            bounds.append((ev["seq"], ev["type"], ev.get("data", {}).get("turn"), ev.get("time")))
    turns = {}
    starts = [(s, t, ts) for s, ty, t, ts in bounds if ty == "turn/start"]
    ends = {t: (s, ts) for s, ty, t, ts in bounds if ty == "turn/end"}
    title = ""
    for ev in events:
        if ev.get("type") == "session/title":
            title = ev.get("data", {}).get("title", "") or title
    for s, tn, ts in starts:
        if tn is None:
            continue
        end_seq = ends.get(tn, (10**9, ts))[0]
        user, answer, tools = "", "", []
        for ev in events:
            seq = ev.get("seq", 0)
            if not (s <= seq <= end_seq):
                continue
            t = ev.get("type")
            data = ev.get("data", {})
            if t == "user/message" and (data.get("source", {}) or {}).get("kind") == "user":
                user = text_of(data.get("content", []))
            elif t == "assistant/message":
                txt = text_of(data.get("message", {}).get("content", []))
                if len(txt) > len(answer):
                    answer = txt
            elif t == "tool/call":
                name = data.get("name", "")
                args = data.get("arguments", "")
                # PTC run_code 内间接调用也算
                if name and name != "run_code":
                    tools.append(name)
                elif "tools." in str(args):
                    import re
                    tools += re.findall(r"tools\.([a-z_]+)\(", str(args))
        date = datetime.datetime.fromtimestamp(ts / 1000).strftime("%Y-%m-%d") if ts else ""
        turns[tn] = {"date": date, "user": user, "answer": answer,
                     "tools": sorted(set(tools)), "title": title, "end_seq": end_seq}
    return turns


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", default=str(DEFAULT_STATE))
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    state = json.loads(Path(args.state).read_text()) if Path(args.state).exists() else {}
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    new_turns = 0
    by_date = {}

    for ws in sorted(SESS_ROOT.iterdir()) if SESS_ROOT.exists() else []:
        for sd in sorted(ws.glob("session-*")):
            f = sd / "session.v4.jsonl.zstd"
            if not f.exists():
                f = sd / "session.v3.jsonl.zstd"
            if not f.exists():
                continue
            sid = sd.name
            done_seq = state.get(sid, 0)
            events = read_events(f)
            turns = aggregate_turns(events)
            for tn, info in turns.items():
                if info["end_seq"] <= done_seq or not info["user"]:
                    continue
                by_date.setdefault(info["date"], []).append((sid, tn, info))
                state[sid] = max(state.get(sid, 0), info["end_seq"])
                new_turns += 1

    for date, items in sorted(by_date.items()):
        if not date:
            continue
        out = OUT_DIR / f"{date}.md"
        existing = out.read_text() if out.exists() else f"# {date}\n"
        lines = []
        for sid, tn, info in items:
            topic = info["title"] or info["user"][:40]
            # 🔴 2026-11-29 修：节标题带会话短 id——不同会话问同一问题会撞名，
            #    recall/去重/溯源均混淆（实证：两轮「立行立改」测试同标题两条记录）。
            short_sid = sid.replace("session-", "")[:8]
            lines.append(f"\n## DSH 会话 {short_sid} · {topic}（turn {tn}）\n")
            lines.append(f"- **问**：{info['user'][:300]}\n")
            if info["tools"]:
                lines.append(f"- **工具**：{', '.join(info['tools'][:8])}\n")
            if info["answer"]:
                lines.append(f"- **结论**：{info['answer'][:600]}\n")
        if not args.dry_run:
            out.write_text(existing + "".join(lines))
        print(f"{'DRY ' if args.dry_run else ''}{date}: +{len(items)} turns → {out}")

    if not args.dry_run:
        Path(args.state).write_text(json.dumps(state, ensure_ascii=False, indent=1))
    print(f"新增 {new_turns} turns；state → {args.state}")
    return 0


if __name__ == "__main__":
    sys.exit(main())