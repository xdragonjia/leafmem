#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LeafMem 观察记录脚本（2026-08-07，Phase 9 闭环）

用途：确定性采集 LeafMem 治理数据（不依赖 LLM、不调外部 API），追加到观测日志，
输出人读摘要与判定（ALERT/WARN/INFO），供自动化任务据此决定是否飞书提醒。

用法：
  python3 observation.py [--mode daily|weekly]

  daily  —— 静默采集 + 追加日志；仅当出现 ALERT/WARN 时打印 [NEED_PUSH] 标记
  weekly —— 在 daily 基础上，额外生成周对比摘要（vs 上一次 weekly 记录）并总是打印 [NEED_PUSH]

数据源：直接读 SQLite（~/.leafmem/memory.sqlite，可 LEAFMEM_DB 覆盖），快速且无需服务在线。

scope 解析（2026-09-03 通用化，供任意宿主用户使用）：
  1. 环境变量 LEAFMEM_SCOPE 显式指定（优先）；
  2. 否则自动探测主 scope = 记录数最多的 agent scope（与主 scope 模型一致：
     共用拓扑下所有宿主落同一主 scope；单宿主即其自身 scope）。
"""
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

DB = os.path.expanduser("~/.leafmem/memory.sqlite")
LOG_DIR = os.environ.get("LEAFMEM_OBSERVATION_LOG") or os.path.join(os.path.expanduser("~"), ".leafmem", "observation")
LOG = os.path.join(LOG_DIR, "leafmem-observation-log.jsonl")
# 主 scope：LEAFMEM_SCOPE 覆盖 > 自动探测最大 agent scope；main() 启动时填充
SCOPE = None


def resolve_scope(db):
    """解析观测目标 scope：环境变量覆盖优先，否则取记录数最多的 agent scope。"""
    override = os.environ.get("LEAFMEM_SCOPE", "").strip()
    if override:
        return override
    row = db.execute(
        "SELECT scope_id FROM memory_items WHERE scope_type='agent' "
        "GROUP BY scope_id ORDER BY COUNT(*) DESC LIMIT 1"
    ).fetchone()
    return row[0] if row else "workbuddy"

DAY = 86400_000  # ms


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def ms(iso):
    try:
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    except Exception:
        return None


def collect(db, now_ms):
    m = {}
    m["ts"] = now_iso()
    m["total"] = db.execute("SELECT COUNT(*) FROM memory_items WHERE scope_id=?", (SCOPE,)).fetchone()[0]
    kinds = dict(db.execute(
        "SELECT kind, COUNT(*) FROM memory_items WHERE scope_id=? GROUP BY kind", (SCOPE,)).fetchall())
    m["kind_counts"] = kinds
    m["principle_count"] = kinds.get("principle", 0)

    # principles: supports integrity + freshness
    rows = db.execute(
        "SELECT id, metadata_json, updated_at FROM memory_items WHERE scope_id=? AND kind='principle'",
        (SCOPE,)).fetchall()
    supports_missing = 0
    newest_principle = None
    for pid, mj, upd in rows:
        meta = json.loads(mj or "{}")
        for sid in (meta.get("supports") or []):
            if not db.execute("SELECT 1 FROM memory_items WHERE id=?", (sid,)).fetchone():
                supports_missing += 1
        t = ms(upd)
        if t and (newest_principle is None or t > newest_principle):
            newest_principle = t
    m["principle_supports_missing"] = supports_missing
    m["newest_principle_at"] = datetime.fromtimestamp(newest_principle / 1000, timezone.utc).isoformat() if newest_principle else None

    # recall feedback loop health
    r = db.execute(
        "SELECT COALESCE(SUM(json_extract(metadata_json,'$.recallCount')),0), "
        "SUM(CASE WHEN json_extract(metadata_json,'$.recallCount')>0 THEN 1 ELSE 0 END) "
        "FROM memory_items WHERE scope_id=?", (SCOPE,)).fetchone()
    m["recall_total"] = int(r[0] or 0)
    m["records_with_recall"] = int(r[1] or 0)
    hot = db.execute(
        "SELECT json_extract(metadata_json,'$.recallCount') rc, substr(coalesce(summary,content),1,40) "
        "FROM memory_items WHERE scope_id=? AND rc > 0 ORDER BY rc DESC LIMIT 5",
        (SCOPE,)).fetchall()
    m["recall_hot_top5"] = [{"count": int(a), "head": b} for a, b in hot]

    # FTS consistency (regression watch: earlier bug left 145 stale rows)
    fts = db.execute("SELECT COUNT(*) FROM memory_items_fts").fetchone()[0]
    mem = db.execute("SELECT COUNT(*) FROM memory_items").fetchone()[0]
    m["fts_rows"] = fts
    m["memory_rows"] = mem
    m["fts_stale"] = db.execute(
        "SELECT COUNT(*) FROM memory_items_fts WHERE id NOT IN (SELECT id FROM memory_items)").fetchone()[0]

    # entity graph
    m["entity_count"] = db.execute("SELECT COUNT(*) FROM entities").fetchone()[0]
    m["entity_links"] = db.execute("SELECT COUNT(*) FROM entity_links").fetchone()[0]
    # 🔴 2026-12-04（关系语义层 S3/S5）：语义边指标——leafmem-maintenance 步骤 11
    # 的触发判据是「语义边连续 2 周零增长」，但观测脚本原先不采集该指标 ⇒ 判据无法评估
    # ＝纪律写了但读面不存在。同时采集悬空/幽灵边（治理回归的常备监控）。
    m["semantic_edges"] = db.execute(
        "SELECT COUNT(*) FROM entity_relations WHERE relation != 'co_occurs'").fetchone()[0]
    m["batch_edges"] = db.execute(
        "SELECT COUNT(*) FROM entity_relations WHERE origin = 'llm-batch'").fetchone()[0]
    m["batch_edge_memories"] = db.execute(
        "SELECT COUNT(DISTINCT memory_id) FROM entity_relations WHERE origin = 'llm-batch'").fetchone()[0]
    m["dangling_relations"] = db.execute(
        "SELECT COUNT(*) FROM entity_relations r WHERE NOT EXISTS(SELECT 1 FROM entities e WHERE e.id=r.source_entity_id) "
        "OR NOT EXISTS(SELECT 1 FROM entities e WHERE e.id=r.target_entity_id)").fetchone()[0]
    m["ghost_memory_relations"] = db.execute(
        "SELECT COUNT(*) FROM entity_relations WHERE memory_id IS NOT NULL "
        "AND NOT EXISTS(SELECT 1 FROM memory_items m WHERE m.id=memory_id)").fetchone()[0]

    # profile + reflect markers (active_documents)
    prof = db.execute("SELECT content, updated_at FROM active_documents WHERE kind='profile' AND scope_id=?", (SCOPE,)).fetchone()
    m["profile_present"] = prof is not None
    m["profile_updated_at"] = prof[1] if prof else None
    m["profile_sections"] = prof[0].count("## ") if prof else 0
    # 🔴 B128（2026-12-06 小龙追问「为什么119天没发现」后立）：画像注入**内容级**审计。
    # 原巡检只有存在性/新鲜度判据（present/sections/14天），违反「存在性断言冒充有效性」
    # 纪律——画像每周被"检查"但检查的是"在不在"不是"对不对"。本判据直接复算注入算法
    # 的输入输出：源文档高优先节（§3铁律/§1身份）是否真能进注入预算。
    m["profile_injection_audit"] = None
    if prof:
        try:
            content = prof[0]
            # 与 formatProfileForInjection 同口径：剥首个 ## 前噪声，按节优先级装配 cap=3800
            import re as _re
            first = content.find("## ")
            body = content[first:] if first >= 0 else content
            secs = _re.split(r"(?m)(?=^## )", body)
            prio = {"3": 0, "1": 1, "4": 2, "2": 3, "5": 4}
            ranked = []
            for s in secs:
                mm = _re.match(r"^## §(\d+)", s.strip())
                if mm and mm.group(1) in prio:
                    ranked.append((prio[mm.group(1)], s.strip()))
            ranked.sort(key=lambda x: x[0])
            used, kept_titles, dropped_titles = 0, [], []
            for p, s in ranked:
                cost = len(s) + 2
                if p == 0 or used + cost <= 3800:
                    kept_titles.append(s.split("\n")[0][:20]); used += cost
                else:
                    dropped_titles.append(s.split("\n")[0][:20])
            has_s3 = any("§3" in t for t in kept_titles)
            has_s1 = any("§1" in t for t in kept_titles)
            m["profile_injection_audit"] = {
                "source_chars": len(content), "injected_chars": used,
                "s3_reachable": has_s3, "s1_reachable": has_s1,
                "dropped": dropped_titles,
                "noise_preamble_chars": first if first >= 0 else 0,
            }
        except Exception:
            pass
    ctx = db.execute("SELECT metadata_json FROM active_documents WHERE kind='context' AND scope_id=?", (SCOPE,)).fetchone()
    last_reflect = None
    if ctx:
        last_reflect = (json.loads(ctx[0] or "{}").get("lastReflectAt"))
    m["last_reflect_at"] = last_reflect

    # 🔴 B127-W4（2026-12-06）：§3 铁律到达率（近7天，独立文件不污染 B121 分母）。
    # 跨仓读 ~/.leafbrain/ontology/runs/profile_injection_log.jsonl；fail-open：
    # 缺文件输出「无数据」（None），禁把断链伪装成 0%（B88 纪律）。
    m["profile_s3_arrival"] = None
    m["profile_s3_count"] = 0
    try:
        pij = Path.home() / ".leafbrain" / "ontology" / "runs" / "profile_injection_log.jsonl"
        if pij.exists():
            cutoff_iso = datetime.fromtimestamp((now_ms - 7 * DAY) / 1000, timezone.utc).isoformat()
            rows = []
            for line in pij.read_text(encoding="utf-8").splitlines():
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                if rec.get("ts", "") >= cutoff_iso:
                    # 🔴 生产口径：只算 agent:workbuddy scope 在列的轮（测试 scope/空 scope
                    # 无画像属正常，混入分母＝到达率失真——12-06 实测 29% 假告警根因）。
                    if "agent:workbuddy" in (rec.get("scopes") or []):
                        rows.append(rec)
            m["profile_s3_count"] = len(rows)
            if rows:
                m["profile_s3_arrival"] = round(sum(1 for r in rows if r.get("profile_s3")) / len(rows), 4)
    except Exception:
        pass

    # decay candidates (informational)
    cutoff = now_ms - 180 * DAY
    recent = now_ms - 90 * DAY
    m["decay_candidates"] = db.execute(
        "SELECT COUNT(*) FROM memory_items WHERE scope_id=? AND importance>0.3 AND updated_at < ? "
        "AND tags_json NOT LIKE '%pinned%' "
        "AND (json_extract(metadata_json,'$.lastRecalledAt') IS NULL OR json_extract(metadata_json,'$.lastRecalledAt') < ?)",
        (SCOPE, datetime.fromtimestamp(cutoff / 1000, timezone.utc).isoformat(),
         datetime.fromtimestamp(recent / 1000, timezone.utc).isoformat())).fetchone()[0]
    return m


def judge(cur, prev):
    findings = []  # (level, text)
    # ALERT: hard regressions of previously-fixed bugs
    if cur["fts_stale"] > 0:
        findings.append(("ALERT", f"FTS 陈旧行回归：{cur['fts_stale']} 条（已知 bug 复发，需清理+JOIN 检查）"))
    if cur["fts_rows"] != cur["memory_rows"]:
        findings.append(("ALERT", f"FTS 与记忆行数不一致：{cur['fts_rows']} vs {cur['memory_rows']}"))
    if cur["principle_supports_missing"] > 0:
        findings.append(("ALERT", f"principle 证据链断裂：{cur['principle_supports_missing']} 个 supports 指向不存在的记忆"))
    # 🔴 2026-12-04：关系边完整性回归监控（治理脚本 foreign_keys=OFF 曾积累 1,798 悬空边）
    if cur.get("dangling_relations", 0) > 0:
        findings.append(("ALERT", f"实体关系悬空边回归：{cur['dangling_relations']} 条（端点实体已删；查治理脚本 PRAGMA foreign_keys）"))
    if cur.get("ghost_memory_relations", 0) > 0:
        findings.append(("ALERT", f"幽灵记忆边：{cur['ghost_memory_relations']} 条（memory_id 指向已删记忆，撤销锚点失效）"))
    # WARN: feedback loop / maintenance liveness
    if prev:
        days = (ms(cur["ts"]) - ms(prev["ts"])) / DAY
        if days >= 2 and cur["recall_total"] == prev.get("recall_total", 0):
            findings.append(("WARN", f"recall 回流停滞：{days:.0f} 天 recall_total 无增长（{cur['recall_total']}），P0-2 反馈回路可能未生效"))
    if cur["last_reflect_at"] and (ms(cur["ts"]) - ms(cur["last_reflect_at"])) > 10 * DAY:
        findings.append(("WARN", f"reflect 超过 10 天未运行（last={cur['last_reflect_at'][:10]}），周检可能未挂接 reflect"))
    if cur["profile_present"] and cur["profile_updated_at"] and (ms(cur["ts"]) - ms(cur["profile_updated_at"])) > 14 * DAY:
        findings.append(("WARN", f"画像超过 14 天未刷新（updated={cur['profile_updated_at'][:10]}）"))
    # 🔴 B128 内容级审计判定：高优先节不可达＝ALERT（不是 WARN——铁律丢 119 天无人知
    # 的教训：存在性全绿掩盖内容残缺，此类必须最高级告警）。
    _pa = cur.get("profile_injection_audit")
    if _pa:
        if not _pa["s3_reachable"]:
            findings.append(("ALERT", f"画像注入内容级审计：§3 铁律不可达注入预算（源 {_pa['source_chars']} 字符，装配 {_pa['injected_chars']}）——B125 同族复发，立即查 formatProfileForInjection"))
        elif not _pa["s1_reachable"]:
            findings.append(("ALERT", f"画像注入内容级审计：§1 身份不可达注入预算——立即查"))
        elif _pa["dropped"]:
            findings.append(("WARN", f"画像注入有节被丢（{'、'.join(_pa['dropped'])}）——确认是否预期（§6 不注入属预期）"))
        else:
            findings.append(("INFO", f"画像注入内容级审计 PASS（源 {_pa['source_chars']}→装配 {_pa['injected_chars']} 字符，§3/§1 可达，噪声 {_pa['noise_preamble_chars']} 字符已剥）"))
    # 🔴 B127-W4：§3 到达率（count 原值随行输出，防「全0也报0%」断链伪装；评审隐患5）。
    if cur.get("profile_s3_count", 0) >= 10:
        _rate = cur.get("profile_s3_arrival")
        if _rate is not None and _rate < 0.95:
            findings.append(("WARN", f"§3 铁律到达率 {_rate:.0%}（近7天 {cur['profile_s3_count']} 轮，count={cur['profile_s3_count']}）——画像注入通道须查"))
        else:
            findings.append(("INFO", f"§3 铁律到达率 {_rate:.0%}（近7天 {cur['profile_s3_count']} 轮）"))
    elif cur.get("profile_present"):
        findings.append(("INFO", f"§3 到达率样本不足（count={cur.get('profile_s3_count', 0)}<10），暂不判定"))
    # 🔴 2026-12-04：语义边零增长＝步骤 11 批处理触发条件（技能判据的机械读面）
    if prev and "batch_edges" in prev:
        days = (ms(cur["ts"]) - ms(prev["ts"])) / DAY
        if days >= 14 and cur.get("batch_edges", 0) == prev.get("batch_edges", 0):
            findings.append(("WARN", f"语义边 {days:.0f} 天零增长（{cur.get('batch_edges', 0)} 条）——跑 ops/llm-relation-batch.mjs（步骤 11）"))
    # INFO: progress signals
    if prev:
        new_p = cur["principle_count"] - prev.get("principle_count", 0)
        if new_p > 0:
            findings.append(("INFO", f"新增 principle {new_p} 条（累计 {cur['principle_count']}）"))
        dr = cur["recall_total"] - prev.get("recall_total", 0)
        if dr > 0:
            findings.append(("INFO", f"recall 使用 +{dr}（累计 {cur['recall_total']}），用进废退回路运转中"))
    findings.append(("INFO", f"decay 候选 {cur['decay_candidates']} 条（>180天未召回，待 2-4 周后复查）"))
    return findings


def main():
    global SCOPE
    mode = "weekly" if "--mode" in sys.argv and sys.argv[sys.argv.index("--mode") + 1] == "weekly" else "daily"
    os.makedirs(LOG_DIR, exist_ok=True)

    prev = None
    prev_weekly = None
    if os.path.exists(LOG):
        lines = [json.loads(l) for l in open(LOG) if l.strip()]
        same = [l for l in lines if l.get("mode") == mode]
        if lines:
            prev = lines[-1]
        if same:
            prev_weekly = same[-1]

    db = sqlite3.connect(DB)
    SCOPE = resolve_scope(db)
    cur = collect(db, int(time.time() * 1000))
    cur["scope"] = SCOPE
    cur["mode"] = mode
    db.close()

    findings = judge(cur, prev if prev and prev.get("mode") == mode or (prev and mode == "daily") else prev)
    # 🔴 B129（评审 F1）：findings 落盘——原只 print 不落盘，morning_purpose audit
    # 素材源读不到告警＝静默空转。cur 与 findings 同写 jsonl，消费方读落盘字段。
    # 🔴 B130（评审 A5/H2/H3）：audit 素材链阳性探针——检测机制必须自检可被触发，
    # 否则只是安慰剂（Taleb：静默全绿＝119 天事故同构）。
    # 时序：探针读 OBS_LOG 末行——上一轮已落盘（本轮 cur 尚未 append），上一轮有
    # ALERT 而素材链断＝真阳性；本轮新 ALERT 的探针覆盖在下一轮（每轮必跑，不漏）。
    # 通道：subprocess 调技能侧契约化入口（不 import 技能文件——耦合方向产品仓→
    # 技能入口）；断链/超时/文件缺失→ALERT 而非静默绿。只断言 obs 来源子集。
    probe_script = os.environ.get("MORNING_PROBE_SCRIPT") or os.path.join(
        os.path.expanduser("~"), ".workbuddy", "skills",
        "daily-retrospective", "scripts", "morning_purpose.py")
    try:
        import subprocess
        pr = subprocess.run([sys.executable, probe_script, "--audit-probe"],
                            capture_output=True, text=True, timeout=30)
        if pr.returncode != 0:
            raise RuntimeError(f"probe exit={pr.returncode}: {(pr.stderr or pr.stdout)[:80]}")
        pd = json.loads(pr.stdout.strip().splitlines()[-1]) if pr.stdout.strip() else {}
        if not pd.get("ok"):
            findings.append(("ALERT", f"audit 素材链断裂：obs 告警 {pd.get('obs_alerts')} 条但素材产出 {pd.get('obs_materials')} 条——晨间向内怀疑通道失效，立即查 morning_purpose._obs_audit_materials"))
        else:
            findings.append(("INFO", f"audit 素材链阳性探针 PASS（obs 告警 {pd.get('obs_alerts')}→素材 {pd.get('obs_materials')}）"))
    except Exception as e:
        findings.append(("ALERT", f"audit 探针断链（{str(e)[:60]}）——技能侧 morning_purpose.py --audit-probe 不可达，向内怀疑通道失去自检"))
    # 🔴 B129（评审 F1）：findings 落盘（含探针）——morning_purpose audit 素材源读落盘字段。
    cur["findings"] = [{"level": lv, "text": tx} for lv, tx in findings]
    with open(LOG, "a") as f:
        f.write(json.dumps(cur, ensure_ascii=False) + "\n")

    # human summary
    print(f"=== LeafMem observation ({mode}) {cur['ts'][:19]} ===")
    print(f"memories={cur['total']} principles={cur['principle_count']} recall_total={cur['recall_total']} "
          f"(used_by={cur['records_with_recall']}) entities={cur['entity_count']}/{cur['entity_links']}")
    print(f"profile: present={cur['profile_present']} sections={cur['profile_sections']} "
          f"updated={str(cur['profile_updated_at'])[:10]} | reflect_last={str(cur['last_reflect_at'])[:10]}")
    print(f"fts={cur['fts_rows']}/{cur['memory_rows']} stale={cur['fts_stale']} | decay_candidates={cur['decay_candidates']}")
    for level, text in findings:
        print(f"  [{level}] {text}")

    if mode == "weekly" and prev_weekly:
        print("--- weekly delta vs last weekly ---")
        print(f"  principles {prev_weekly.get('principle_count')} -> {cur['principle_count']}; "
              f"recall {prev_weekly.get('recall_total')} -> {cur['recall_total']}; "
              f"total {prev_weekly.get('total')} -> {cur['total']}")

    actionable = [f for f in findings if f[0] in ("ALERT", "WARN")]
    if mode == "weekly" or actionable:
        print("[NEED_PUSH]")
        for level, text in actionable:
            print(f"PUSH-{level}: {text}")
        if mode == "weekly" and not actionable:
            print("PUSH-INFO: 周度观察一切正常，无告警")


if __name__ == "__main__":
    main()
