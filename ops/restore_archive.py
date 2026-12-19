#!/usr/bin/env python3
"""restore_archive.py — 从 superseded 归档恢复记录（E5' 的回滚通道）。

设计意义：正因为有这条通道，"删不删"才不需要靠 30 天等待期兜底——
删错了随时可以按原 id 写回（id 保持不变，supersededBy 指针也就继续有效）。

用法：
  python3 restore_archive.py <archive.json.gz>            # 预检（只读）
  python3 restore_archive.py <archive.json.gz> --apply    # 真写回
"""
from __future__ import annotations

import argparse
import gzip
import json
import sys
import time
import urllib.request
from pathlib import Path

SCOPE = "agent:workbuddy"


def load_cfg() -> tuple[str, str]:
    cfg = json.loads((Path.home() / ".leafmem/agent-service.json").read_text())
    return f"http://127.0.0.1:{cfg['port']}", cfg["apiKey"]


def api(base: str, key: str, method: str, path: str, body=None, timeout: int = 300):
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
    ap.add_argument("archive")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--chunk", type=int, default=50)
    ap.add_argument("--keep-status", action="store_true",
                    help="保留归档里的 status（审计用）。默认清空 superseded 标记，恢复为可用记忆")
    args = ap.parse_args()

    with gzip.open(args.archive, "rb") as f:
        data = json.loads(f.read())
    records = data["records"]
    print(f"归档 {args.archive}：{len(records)} 条（归档时间 {data.get('at')}）")

    base, key = load_cfg()
    existing = {m["id"] for m in api(base, key, "GET",
                                     f"/v1/memories?limit=9000&scope={SCOPE}").get("memories", [])}
    todo = [r for r in records if r["id"] not in existing]
    print(f"  库内已存在 {len(records) - len(todo)} 条｜待写回 {len(todo)} 条")
    if not todo:
        print("无需写回")
        return 0
    if not args.apply:
        print("[预检] 加 --apply 执行写回")
        return 0

    ok = 0
    for i in range(0, len(todo), args.chunk):
        part = todo[i : i + args.chunk]
        items = []
        for r in part:
            meta = json.loads(r["metadata_json"] or "{}")
            if not args.keep_status:
                # 🔴 归档里这些记录带 status=superseded / supersededBy，
                # 原样写回会"恢复了但召回看不见"（2026-10-22 实测踩到）。
                # 默认清掉失效标记，让它重新成为可用记忆；--keep-status 保留供审计核对。
                for k in ("status", "supersededBy", "supersededAt"):
                    meta.pop(k, None)
            items.append({
                "id": r["id"],                       # 保持原 id，supersededBy 指针继续有效
                "kind": r["kind"],
                "content": r["content"],
                "summary": r["summary"] or "",
                "confidence": r["confidence"],
                "importance": r["importance"],
                "source": r["source"],
                "tags": json.loads(r["tags_json"] or "[]"),
                "metadata": meta,
                "scope": SCOPE,
                "dedupe": False,
            })
        # 批量创建接口不保证按 id 写入；逐条 ensure 更可靠（恢复是低频操作，慢无所谓）
        for it in items:
            try:
                api(base, key, "POST", "/v1/memories", it)
                ok += 1
            except Exception as exc:  # noqa: BLE001
                print(f"  ✗ {it['id'][:8]} {exc}")
        print(f"  写回 {min(i + args.chunk, len(todo))}/{len(todo)}（成功 {ok}）")
    print(f"完成：写回 {ok}/{len(todo)}｜{time.strftime('%Y-%m-%dT%H:%M:%S')}")
    return 0 if ok == len(todo) else 1


if __name__ == "__main__":
    sys.exit(main())
