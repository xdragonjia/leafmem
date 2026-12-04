#!/usr/bin/env python3
"""build_memory_links.py — 规则建链（A-MEM 借鉴的零 LLM 成本版，2026-10-21）

A-MEM 的链接生成用 LLM 判断（每条新记忆 k 次调用，成本爆炸是 2026 调研点名的
生产陷阱）。本机版用**规则**建链，零 LLM：
  ① 共享 ≥2 个非通用 tag 的记忆对 → same_topic 链接（conf 0.6）
  ② 同 kind=lesson 且共享高 salience 实体词（情境索引词）→ same_topic（conf 0.7）
  ③ metadata.supersededBy 已存在 → supersede 链接（conf 1.0）
约束：每记忆最多 6 条链接（防 hub 爆炸）；只增不删（删记忆时 CASCADE 清）；
增量：只对近 30 天更新的记忆建链（老记忆链接已稳定）。
LLM 判断建链/记忆演化（A-MEM evolution）归每周知识维护与知识系统协同做
（语义层晶体关联可反哺链接），不在每日链跑（成本纪律）。
"""
import json
import sqlite3
import time
from collections import defaultdict
from pathlib import Path

DB = Path.home() / '.leafmem' / 'memory.sqlite'
GENERIC_TAGS = {'daily-log', 'lesson', 'workbuddy', 'memory', 'leafmem'}
MAX_LINKS_PER_MEMORY = 6


def main():
    conn = sqlite3.connect(DB)
    cutoff = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time() - 30 * 86400))
    rows = conn.execute(
        "SELECT id, kind, tags_json, metadata_json FROM memory_items WHERE updated_at >= ?",
        (cutoff,)).fetchall()
    # ① 共享 tag 建链
    tag_map = defaultdict(list)
    for mid, kind, tags_j, meta_j in rows:
        tags = [t for t in (json.loads(tags_j or '[]')) if t not in GENERIC_TAGS]
        for t in tags:
            tag_map[t].append(mid)
    pairs = defaultdict(int)
    for t, ids in tag_map.items():
        if len(ids) > 12:  # 过泛的 tag 不建链（hub 防爆）
            continue
        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                pairs[(ids[i], ids[j])] += 1
    existing = {(s, t) for s, t, _ in conn.execute(
        "SELECT source_id, target_id, relation FROM memory_links WHERE relation='same_topic'")}
    link_count = defaultdict(int)
    for s, t in conn.execute("SELECT source_id, target_id FROM memory_links"):
        link_count[s] += 1
        link_count[t] += 1
    new = 0
    now = time.strftime('%Y-%m-%dT%H:%M:%S')
    for (a, b), shared in pairs.items():
        if shared < 2 or (a, b) in existing or (b, a) in existing:
            continue
        if link_count[a] >= MAX_LINKS_PER_MEMORY or link_count[b] >= MAX_LINKS_PER_MEMORY:
            continue
        conn.execute("INSERT OR IGNORE INTO memory_links VALUES (?,?,?,?,?)",
                     (a, b, 'same_topic', min(0.5 + shared * 0.1, 0.9), now))
        link_count[a] += 1
        link_count[b] += 1
        new += 1
    # ④ 同事件锚 → same_event 链接（2026-12-04 B117）
    # 🔴 为什么单独一类：①的 GENERIC_TAGS 把 daily-log 排除、且「共享≥2非通用tag」
    # ＋「tag>12条不建链」＋「每记忆≤6链接」三重限制，导致 experience 链接覆盖仅 4.8%。
    # 事件归属是**确定性事实**（正文自带 [日期·标题] 锚），不是相似度，
    # 故不受上述启发式限制约束。实测最大簇 38 片、共享 106 实体却簇内零链接。
    ev = 0
    try:
        ev_rows = conn.execute(
            "SELECT event_id, memory_id FROM memory_event_fragments ORDER BY event_id, seq").fetchall()
        from collections import defaultdict as _dd
        clusters = _dd(list)
        for eid, mid in ev_rows:
            clusters[eid].append(mid)
        for eid, mids in clusters.items():
            if len(mids) < 2:
                continue
            # 链式相连（seq 序），不两两全连——38 片全连会产生 703 条边
            for a, b in zip(mids, mids[1:]):
                r = conn.execute("INSERT OR IGNORE INTO memory_links VALUES (?,?,?,?,?)",
                                 (a, b, 'same_event', 1.0, now))
                ev += r.rowcount
    except sqlite3.OperationalError:
        pass  # 事件层未建表时静默（老库兼容）
    # ③ supersededBy → supersede 链接
    sup = 0
    for mid, meta_j in conn.execute("SELECT id, metadata_json FROM memory_items").fetchall():
        try:
            succ = (json.loads(meta_j or '{}') or {}).get('supersededBy')
        except Exception:
            continue
        if not succ:
            continue
        r = conn.execute("INSERT OR IGNORE INTO memory_links VALUES (?,?,?,?,?)",
                         (mid, succ, 'supersede', 1.0, now))
        sup += r.rowcount
    conn.commit()
    total = conn.execute("SELECT count(*) FROM memory_links").fetchone()[0]
    conn.close()
    print(f'=== 规则建链: 新增 same_topic {new} / supersede {sup} / same_event {ev} | 总链接 {total} ===')


if __name__ == '__main__':
    main()
