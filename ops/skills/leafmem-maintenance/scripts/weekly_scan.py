#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LeafMem 周维护量化扫描（只读，零 LLM 依赖）

用途：为 leafmem-maintenance 步骤 4/5/6 提供**可复核**的候选清单，替代人工抽样目视。
输出五类信号：
  1) 真重复      —— 全文规范化 SHA256（技能 NEVER 规则：禁用前缀聚类）
  2) 碎片簇候选  —— (日期, 主tag) 聚类 n>=3，并给出**簇内 3-gram 凝聚度 maxJac**
                    判定：maxJac >= 0.55 才算「真碎片簇」；否则为同日同tag但主题各异的独立记忆
  3) 跨日近重复  —— 3-gram 倒排索引（对 1800+ 条为秒级；朴素 O(n^2) 集合交集不可用）
  4) 超长/畸形   —— content > 4000 字符，并标记 content==summary 畸形体
  5) 蒸馏候选    —— 近 30 天 lesson 按 tag 聚类 >=3；附 principle 覆盖清单与 supports 断链检查

用法：
  python3 scripts/weekly_scan.py                # 人类可读报告
  python3 scripts/weekly_scan.py --json         # 机器可读（便于自动化比对）
  python3 scripts/weekly_scan.py --days 30      # 蒸馏候选的回看天数（默认 30）

只读：绝不写入/删除任何记忆。删除动作一律回到 SKILL.md 步骤 4/5 经 MCP 执行。
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from itertools import combinations

DB = os.path.expanduser("~/.leafmem/memory.sqlite")
COHESION_THRESHOLD = 0.55   # 簇内凝聚度阈值：>= 判真碎片簇
NEAR_DUP_THRESHOLD = 0.72   # 跨日近重复阈值
GRAM_N = 3
LONG_CHARS = 4000


def norm(s):
    return re.sub(r"\s+", "", s or "").strip()


def sha16(s):
    return hashlib.sha256(norm(s).encode("utf-8")).hexdigest()[:16]


def grams(s, n=GRAM_N):
    s = norm(s)
    return {s[i:i + n] for i in range(max(0, len(s) - n + 1))}


def jaccard(a, b):
    if not a or not b:
        return 0.0
    inter = len(a & b)
    return inter / len(a | b) if inter else 0.0


def load(con):
    rows = [dict(r) for r in con.execute(
        "SELECT id, kind, content, summary, importance, created_at, updated_at, "
        "tags_json, metadata_json, source FROM memory_items "
        "WHERE scope_type='agent' AND scope_id='workbuddy'")]
    for r in rows:
        for key, src in (("tags", "tags_json"), ("meta", "metadata_json")):
            try:
                v = json.loads(r[src]) if r[src] else ([] if key == "tags" else {})
            except Exception:
                v = [] if key == "tags" else {}
            r[key] = v if isinstance(v, (list, dict)) else ([] if key == "tags" else {})
    return rows


def scan_exact_dups(rows):
    groups = defaultdict(list)
    for r in rows:
        groups[sha16(r["content"])].append(r)
    return [v for v in groups.values() if len(v) > 1]


def _is_purpose(r):
    """goal/thought 是 purpose 目标/思路池的状态存储，同文 ≠ 重复。"""
    if r.get("kind") in ("goal", "thought"):
        return True
    m = r.get("meta") or {}
    return bool(m.get("goalId") or m.get("thoughtId"))


def _is_persona_version(r):
    """identity + metadata.personaRole 是人格信念版本历史（belief.previousHash 链）。"""
    m = r.get("meta") or {}
    return bool(m.get("personaRole"))


def split_exact_groups(groups):
    """把「全文同文」组分成三段：可删真重复 / purpose 状态池 / persona 版本链。

    🔴 purpose 子系统隔离（2026-11-30 立）：kind=goal/thought 由 purpose-manager.ts
    （2026-11-29 上线）写入 memory_items，作为目标/思路池的状态存储——同文 ≠ 重复：
    同一段文字可被提炼成不同 domain 的目标（metadata.goalId 不同，实测 verify/learn、
    fix/create 各一对），thought→goal 晋升也保留同文。删任一条都会让 saveGoal /
    findThoughtRecord 的 list+kind 过滤找不回该状态（目标池静默丢失）。

    🔴 persona 信念版本链隔离（2026-12-03 立）：kind=identity + metadata.personaRole
    是 dsh-soul/purpose 的**版本历史**——同一信念每获一次证据就写一条新 revision
    （belief.previousHash 指向上一版，status tentative→revised→consolidated）。
    正文完全相同是设计使然，删旧版＝断链、丢人格演化证据，且周整 4c 已禁删 identity。
    未隔离时实测 3 条（2026-12-02 revision 1/2/3）落进「可删真重复」段，属不可逆风险。

    两段都走 surface-don't-hide：单列观察，不进可删段。判据须双向可验——
    identity 无 personaRole、或组内混入普通记录时，仍判真重复（见 test_weekly_scan_persona.py）。
    """
    exact, purpose, persona = [], [], []
    for g in groups:
        if all(_is_persona_version(x) for x in g):
            persona.append(g)
        elif all(_is_purpose(x) or _is_persona_version(x) for x in g):
            purpose.append(g)
        else:
            exact.append(g)
    return exact, purpose, persona


# 🔴 面包屑剥离（与 ops/ingest-daily-logs.py 的 BREADCRUMB_RE 同口径）：
# 两个回流执行器（语义层 13k1c / 哨兵 ops）给同一段正文加的面包屑格式不同——
# legacy 写 `[日期·标题] 正文`、v3 写 `[日期·标题·序号/总] 正文`。故「全文 SHA256」
# 永远判它们不同（这是「周整清了 90 条、次日又长出来」的机制性原因）。
# 剥壳后再比，才看得见「同一段正文」。
_BREADCRUMB_RE = re.compile(r"^\[(?:[^\[\]]|\[[^\]]*\]){0,200}\]\s*")

# 🔴 section 时间前缀（2026-11-09 修，漏判事故驱动）：
# 两代回流执行器给同一节起的名带不同时间写法——legacy 写 `09:02 三线周检…`、
# v3 写 `09:02–09:40 三线周检…`。只剥「（续N）」时 sec_key 不等，判据因此放过真重复
# （2026-11-09 实测 2 组：daily 健康哨兵 / 三线周检，靠人工归一化验 MD5 才补到）。
# 实测写法还包括 `09:0x` / `19:0x-19:5x`（未精确到分的 x 记法）、`21:26`（单点时刻）
# 与中文「至」分隔，一并覆盖。
_TIME_PREFIX_RE = re.compile(
    r"^\d{1,2}[:：]\d{1,2}[0-9xX]?"
    r"(?:\s*[–—\-~至]\s*\d{1,2}[:：]\d{1,2}[0-9xX]?)?"
    r"\s*"
)


def _bare(s):
    """剥面包屑 + 去尾部 `---` + 去全部空白 → 正文指纹的材料（与 ingest 侧 normalize 同义）。

    🔴 2026-11-09 补尾部 `---`：v3 分块器写入时本已剔除文末 `---`，legacy 写入器没剔，
    于是同一段正文在库里差 3 个字符（2026-11-09 实证 `e0eb7468` bare=644 / `775fb01a`
    bare=647，差异恰为尾部 `---`）。不补这一条，同节同文的 legacy 副本永远判不出来。
    """
    s = re.sub(r"-{3,}\s*$", "", _BREADCRUMB_RE.sub("", s or ""))
    return re.sub(r"\s+", "", s)


def _sec_key(sec):
    """section 归一到「主标题」用于同节判定（2026-11-09 立，漏判事故驱动）。

    两代执行器 / 同一节的多次运行给同一节起的名会带三处动态修饰：
      ① 时间前缀：`09:02 …` vs `09:02–09:40 …`
      ② 续块后缀：`…（续2）`
      ③ 括号内运行编号：`…（ext-skill-weekly-check）` vs `…（ext-skill-weekly-check 第 10 次）`
    三者任一不同，section 字面就不等，同文因此漏判（2026-11-09 实证 c8d45e24 组）。

    🔴 取「首个左括号前的主干」而不是剥尾部修饰：尾部括号内容形态多（编号/耗时/口径），
    逐个正则剥会留残括号导致仍然不等；主干比对一次覆盖全部形态。
    🔴 不再 `[:40]` 硬截断——截断会把「第 40 字符恰好落在差异位」的长节名放大成关键差异
    （同一事故的第二重成因）。
    """
    s = _TIME_PREFIX_RE.sub("", sec or "").strip()
    s = re.sub(r"（续\d+）$", "", s).strip()
    head = re.split(r"[（(]", s, 1)[0].strip()
    return head or s  # 节名本身以括号开头时回退全文，避免空键把不相关节并到一起


def scan_executor_dups(rows):
    """🔴 双执行器同文重复（2026-11-03 立，事故驱动）。

    判据：**同 source_file + 同 section + 剥壳后正文相同** ⇒ 同一段 daily 内容被两个
    执行器各入一次。限定 section 是为了不误伤「不同节引用同一段话」的合法情形
    （实测全库 39 组剥壳重复里，7 组属此类，不该删）。

    为什么单列一段：`scan_exact_dups`（全文 SHA256）抓不到它，`scan_near_dups`
    （3-gram Jaccard≥0.72）抓得到但**只是"近重复"，SKILL 步骤 4 的删除动作不消费该段**——
    报告了却没人处置，故复发不止。本段把「可删」与「仅提示」分开：返回的组即为
    可机械判定的真重复（择一保留），并要求调用方核对 v3/legacy 构成再动手。
    """
    groups = defaultdict(list)
    for r in rows:
        meta = r.get("meta") or {}
        sf = meta.get("source_file")
        sec = meta.get("section")
        if not sf or not sec:
            continue  # 非 daily 回流条目，不属本判据范围
        # section 归一到「主标题」：剥时间前缀/续块后缀/括号内运行编号，不做 40 字符截断。
        # 🔴 见 _sec_key 文档：2026-11-09 两组同文即因这三处修饰漏判。
        sec_key = _sec_key(sec)
        bare = _bare(r["content"])
        if not bare:
            continue
        groups[(os.path.basename(sf), sec_key,
                hashlib.md5(bare.encode()).hexdigest()[:16])].append(r)
    out = []
    for (sf, sec, fp), v in groups.items():
        if len(v) < 2:
            continue
        # 标注版本构成，供人工/自动择一：v3 带 chunk.span（可溯源）优于 legacy
        for r in v:
            r["_has_span"] = bool((r.get("meta") or {}).get("chunk", {}).get("span"))
        keep = next((r for r in v if r["_has_span"]), v[0])
        out.append({
            "source_file": sf, "section": sec, "fp": fp, "n": len(v),
            "has_span": sum(1 for r in v if r["_has_span"]),
            "keep_id": keep["id"],
            "drop_ids": [r["id"] for r in v if r["id"] != keep["id"]],
            "members": [{"id": r["id"], "kind": r["kind"], "date": (r["created_at"] or "")[:10],
                         "span": r["_has_span"]} for r in v],
        })
    return out


def scan_overwrite_residue(rows):
    """🔴 覆盖走样残留（2026-11-16 立，事故驱动）：正文日期 ≠ 溯源日期。

    判据：记录带 chunk 溯源（source_file/section），正文以 `[YYYY-MM-DD·` 开头，
    而该日期与 metadata 的 doc_date（或 source_file 文件名日期）不一致。

    为什么单列：这是 `remember()` 0.85 模糊合并的破坏痕迹——同模板节（「📌 今日一览」
    「（文件头）」「今日执行摘要」）跨日相似度天然 >0.85，后一日的节被并进前一日记录，
    旧记录 content 被替换、createdAt 与 ingested_at 保留、tags 被并集污染。
    该损坏**无报错、无告警、FTS 一致、条数正常**，只有比对「正文自称日期 vs 溯源日期」
    才看得见；`exact_dups`（全同）与 `near_dups`（近重复）都抓不到它。
    实证：2026-10-21 旧导入器批量回填漏传 dedupe:false，一次产生 77 条。

    处置：存量按「有配对正确孪生 → 删残影；无孪生 → 只修 metadata（内容权威）」处理；
    增量由 core/memory.ts looksStructuralChunk() 在汇聚点拦截，本段只做回归看门狗。
    """
    pat = re.compile(r"^\s*\[(\d{4}-\d{2}-\d{2})·")
    out = []
    for r in rows:
        meta = r.get("meta") or {}
        sec = meta.get("section")
        sf = meta.get("source_file")
        if not sec or not sf:
            continue  # 非分块回流条目，不属本判据范围
        m = pat.match(r.get("content") or "")
        if not m:
            continue
        body_date = m.group(1)
        ref = meta.get("doc_date") or ""
        if not ref:
            fm = re.search(r"(\d{4}-\d{2}-\d{2})\.md$", str(sf))
            ref = fm.group(1) if fm else ""
        if not ref or body_date == ref:
            continue
        try:
            from datetime import date as _d

            gap = abs((_d.fromisoformat(body_date) - _d.fromisoformat(ref)).days)
        except Exception:
            gap = None
        out.append({
            "id": r["id"],
            "kind": r["kind"],
            "body_date": body_date,
            "meta_date": ref,
            "gap_days": gap,
            "span": bool((meta.get("chunk") or {}).get("span")),
            "ingested_at": (meta.get("ingested_at") or "")[:10],
            "section": sec[:40],
            "source_file": os.path.basename(str(sf)),
            "head": (r.get("content") or "")[:50].replace("\n", " "),
        })
    out.sort(key=lambda x: (x["ingested_at"], x["id"]))
    return out


def scan_instruction_pollution(rows):
    """🔴 1d. 指令型偏好/决策残留（2026-12-07 立，B-261207-02 同族第 2 次）。

    根因：runtime 规则抽取的 preference 线索含裸词「请用」，一次性操作/测试指令
    （请用 tools.schedule_create…/实测任务/隔离验收）被误存为 preference/decision。
    写入端守卫已修（src/system/sanitize.ts isOperationalInstruction，v8，
    runtime.captureTurn 存储循环单点，仅 source=turn_inference）。

    🔴 哨兵判据独立于守卫（评审 Y1：同判据兜底＝空转）——本段**全量列出**
    source=turn_inference 的 preference/decision（宽判据＝人工复核清单），
    另附守卫强信号命中项（高优先）。判据＝人工复核后残留 0；不是自动删除依据。
    守卫放行的混合句/无 API 形态指令在此可见，兜底成立。
    """
    strong = re.compile(
        r"tools\.\w+|mcp__|测试你的|实测任务|隔离验收|只读验收|只做一件事|注入面验证"
        r"|rrule=|RRULE:FREQ=|target=this_session|schedule-[0-9a-f]{8}", re.I)
    out = []
    for r in rows:
        if r["kind"] not in ("preference", "decision"):
            continue
        if r.get("source") != "turn_inference":
            continue
        c = r.get("content") or ""
        out.append({
            "id": r["id"],
            "kind": r["kind"],
            "strong_hit": bool(strong.search(c)),
            "created": (r.get("created_at") or "")[:10],
            "head": c[:60].replace("\n", " "),
        })
    out.sort(key=lambda x: (not x["strong_hit"], x["created"]))
    return out


def scan_fragments(rows):
    clusters = defaultdict(list)
    for r in rows:
        tl = r["tags"] if isinstance(r["tags"], list) else []
        clusters[((r["created_at"] or "")[:10], tl[0] if tl else "(no-tag)")].append(r)
    out = []
    for (d, main), v in clusters.items():
        if len(v) < 3:
            continue
        gs = [(r, grams(r["content"])) for r in v]
        jacs = [jaccard(ga, gb) for (_, ga), (_, gb) in combinations(gs, 2) if ga and gb]
        if not jacs:
            jacs = [0.0]
        mx = max(jacs)
        out.append({
            "date": d, "tag": main, "n": len(v),
            "avg_len": int(sum(len(r["content"]) for r in v) / len(v)),
            "max_jac": round(mx, 3),
            "avg_jac": round(sum(jacs) / len(jacs), 3),
            "high_pairs": sum(1 for j in jacs if j >= COHESION_THRESHOLD),
            "is_fragment": mx >= COHESION_THRESHOLD,
            "ids": [r["id"] for r in v],
        })
    return sorted(out, key=lambda x: -x["max_jac"])


def scan_near_dups(rows):
    recs = []
    for r in rows:
        g = grams(r["content"])
        if len(norm(r["content"])) > 80 and g:
            recs.append((r, g))
    inv = defaultdict(list)
    for idx, (_, g) in enumerate(recs):
        for gr in g:
            inv[gr].append(idx)
    counter = defaultdict(int)
    for gr, idxs in inv.items():
        if len(idxs) > 600 or len(idxs) < 2:   # 高频 gram 跳过：噪声大且开销高
            continue
        for a in range(len(idxs)):
            for b in range(a + 1, len(idxs)):
                counter[(idxs[a], idxs[b])] += 1
    out = []
    for (i, j), common in counter.items():
        ri, gi = recs[i]
        rj, gj = recs[j]
        if common < 0.5 * min(len(gi), len(gj)):
            continue
        jac = common / (len(gi) + len(gj) - common)
        if jac >= NEAR_DUP_THRESHOLD:
            out.append({
                "jac": round(jac, 3), "common": common,
                "a": {"id": ri["id"], "kind": ri["kind"], "date": ri["created_at"][:10],
                      "head": norm(ri["content"])[:110]},
                "b": {"id": rj["id"], "kind": rj["kind"], "date": rj["created_at"][:10],
                      "head": norm(rj["content"])[:110]},
            })
    return sorted(out, key=lambda x: -x["jac"])


def scan_long(rows):
    out = []
    for r in rows:
        if len(r["content"] or "") > LONG_CHARS:
            out.append({
                "id": r["id"], "kind": r["kind"], "len": len(r["content"]),
                "content_eq_summary": norm(r["content"]) == norm(r["summary"]),
                "head": norm(r["content"])[:60],
            })
    return out


def scan_distill(rows, days):
    cutoff = (__import__("datetime").date.today() -
              __import__("datetime").timedelta(days=days)).isoformat()
    lessons = [r for r in rows if r["kind"] == "lesson" and (r["created_at"] or "") >= cutoff]
    tagc = defaultdict(list)
    for r in lessons:
        for t in (r["tags"] if isinstance(r["tags"], list) else []):
            if t and not t.isdigit() and t not in ("lesson", "principle", "reflected"):
                tagc[t].append(r)
    candidates = [{"tag": k, "n": len(v),
                   "ids": [r["id"] for r in v],
                   "heads": [norm(r["content"])[:95] for r in v[:8]]}
                  for k, v in sorted(tagc.items(), key=lambda kv: -len(kv[1])) if len(v) >= 3]

    prin = [r for r in rows if r["kind"] == "principle"]
    allids = {r["id"] for r in rows}
    missing = []
    for p in prin:
        sup = (p["meta"] or {}).get("supports") or []
        if isinstance(sup, list):
            for s in sup:
                if s not in allids:
                    missing.append({"principle": p["id"], "support": s})
    return {"lessons": len(lessons), "candidates": candidates,
            "principles": len(prin), "supports_missing": missing}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--days", type=int, default=30, help="蒸馏候选回看天数")
    args = ap.parse_args()

    if not os.path.exists(DB):
        print(f"FATAL: 找不到 {DB}", file=sys.stderr)
        sys.exit(2)
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    rows = load(con)

    _exact_dups, _purpose_same, _persona_versions = split_exact_groups(scan_exact_dups(rows))

    result = {
        "total": len(rows),
        "kinds": dict(Counter(r["kind"] for r in rows)),
        "exact_dups": _exact_dups,
        "purpose_same_text": _purpose_same,
        "persona_versions": _persona_versions,
        "fragment_clusters": scan_fragments(rows),
        "near_dups": scan_near_dups(rows),
        "long_items": scan_long(rows),
        "distill": scan_distill(rows, args.days),
        "executor_dups": scan_executor_dups(rows),
        "overwrite_residue": scan_overwrite_residue(rows),
        "instruction_pollution": scan_instruction_pollution(rows),
    }

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
        return

    print(f"TOTAL={result['total']}")
    print(f"kind 分布: {result['kinds']}")

    print(f"\n=== 1. 真重复（全文 SHA256）: {len(result['exact_dups'])} 组 ===")
    for g in result["exact_dups"]:
        print(f"  n={len(g)} :: " + " | ".join(
            f"{r['id']} kind={r['kind']} imp={r['importance']} upd={r['updated_at'][:19]}" for r in g))

    _ps = result.get("purpose_same_text", [])
    if _ps:
        print(f"\n=== 1a. purpose 状态池同文（goal/thought，非重复·禁删）: {len(_ps)} 组 ===")
        for g in _ps:
            print(f"  n={len(g)} :: " + " | ".join(
                f"{r['id'][:8]} kind={r['kind']} "
                f"goal={((r.get('meta') or {}).get('goalId') or '-')}" for r in g))

    pv = result.get("persona_versions", [])
    if pv:
        print(f"\n=== 1a2. persona 信念版本链同文（identity+personaRole，非重复·禁删）: {len(pv)} 组 ===")
        for g in pv:
            print(f"  n={len(g)} :: " + " | ".join(
                f"{r['id'][:8]} rev={((r.get('meta') or {}).get('belief') or {}).get('revision', '-')} "
                f"status={((r.get('meta') or {}).get('belief') or {}).get('status', '-')}" for r in g))

    ed = result.get("executor_dups", [])
    print(f"\n=== 1b. 双执行器同文重复（同 file+同 section+剥壳正文相同）: {len(ed)} 组，"
          f"可删 {sum(g['n'] - 1 for g in ed)} 条 ===")
    for g in ed[:20]:
        print(f"  {g['source_file']} | {g['section'][:28]} | n={g['n']} 带span={g['has_span']}"
              f" → 保留 {g['keep_id'][:8]}，删 {','.join(x[:8] for x in g['drop_ids'])}")
    if len(ed) > 20:
        print(f"  …… 共 {len(ed)} 组")
    if ed:
        print("  🔴 处置：保留带 span 的 v3 版；删前必须走 archive_and_purge（先归档再删）。")

    frags = [c for c in result["fragment_clusters"] if c["is_fragment"]]
    orr = result.get("overwrite_residue", [])
    print(f"\n=== 1c. 覆盖走样残留（正文日期 ≠ 溯源日期）: {len(orr)} 条 ===")
    if orr:
        for r in orr[:12]:
            print(f"  {r['id'][:8]} 正文{r['body_date']} vs 溯源{r['meta_date']} "
                  f"gap={r['gap_days']} span={r['span']} ing={r['ingested_at']} :: {r['section']}")
        if len(orr) > 12:
            print(f"  …… 共 {len(orr)} 条")
        print("  🔴 处置：正文内容权威，只修 metadata；有配对正确孪生才可删残影。")

    ip = result.get("instruction_pollution", [])
    print(f"\n=== 1d. 指令型偏好/决策残留（turn_inference 全量人工复核清单）: {len(ip)} 条 ===")
    for r in ip[:15]:
        mark = "🔴强信号" if r["strong_hit"] else "待复核"
        print(f"  {r['id'][:8]} [{r['kind']}] {r['created']} {mark} :: {r['head']}")
    if len(ip) > 15:
        print(f"  …… 共 {len(ip)} 条")
    if ip:
        print("  🔴 判据独立于写入守卫（宽判据全量列出）：逐条人工裁定，指令/测试形态→删或降 note；真偏好保留。")

    print(f"\n=== 2. 碎片簇: 候选 {len(result['fragment_clusters'])} 个，"
          f"其中真碎片簇 {len(frags)} 个（maxJac>={COHESION_THRESHOLD}） ===")
    for c in result["fragment_clusters"][:15]:
        mark = "🔴真碎片簇" if c["is_fragment"] else "独立记忆"
        print(f"  {c['date']} | {c['tag']:<22} n={c['n']:>3} 均长={c['avg_len']:>5} "
              f"maxJac={c['max_jac']:.3f} 均Jac={c['avg_jac']:.3f} 高相似对={c['high_pairs']:<3} {mark}")

    print(f"\n=== 3. 跨日近重复（Jaccard>={NEAR_DUP_THRESHOLD}）: {len(result['near_dups'])} 对 ===")
    for p in result["near_dups"][:20]:
        print(f"  jac={p['jac']:.3f} common={p['common']} | "
              f"{p['a']['id'][:8]}({p['a']['kind']},{p['a']['date']}) <-> "
              f"{p['b']['id'][:8]}({p['b']['kind']},{p['b']['date']})")
        print(f"     A: {p['a']['head']}")
        print(f"     B: {p['b']['head']}")

    print(f"\n=== 4. content>{LONG_CHARS} 字符: {len(result['long_items'])} 条 ===")
    for r in result["long_items"][:12]:
        flag = "⚠️畸形(content==summary)" if r["content_eq_summary"] else "合法长文"
        print(f"  {r['id'][:8]} len={r['len']} kind={r['kind']} {flag} :: {r['head']}")

    d = result["distill"]
    print(f"\n=== 5. 蒸馏候选（近 {args.days} 天 lesson={d['lessons']}）: "
          f"tag 候选 {len(d['candidates'])} 个 | 现有 principle {d['principles']} 条 ===")
    for c in d["candidates"][:15]:
        print(f"  ■ {c['tag']:<24} n={c['n']}")
        for h in c["heads"][:4]:
            print(f"       {h}")
    print(f"\n  supports 断链: {len(d['supports_missing'])}")
    for m in d["supports_missing"][:10]:
        print(f"     {m['principle'][:8]} -> {m['support']}")


if __name__ == "__main__":
    main()
