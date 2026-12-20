#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LeafMem 周检 · 一次性数据采集（2026-11-02 立，替代逐一 Bash 调用）。

背景：周检任务原先分散发 ~60 次 Bash（环境检查/sqlite 查询/观察脚本/卫生检查各一次），
逼近 WorkBuddy「连续 80 次工具调用」保护阈值。本脚本把**全部确定性采集**收成 1 次调用，
输出 JSON + 人读摘要；后续的维护动作（存档/去重/整合/蒸馏/降权）仍由 MCP 工具按技能 SOP 执行。

只读为主：唯一写入是 `observation.py --mode weekly` 自己追加它的观测日志（这是它的职责）。
用法：
  python3 collect_canary_data.py            # 采集并打印
  python3 collect_canary_data.py --json      # 只输出 JSON（供后续步骤解析）
  python3 collect_canary_data.py --no-observe  # 跳过 observation.py（复跑/调试用）
"""
import argparse, json, os, shutil, sqlite3, subprocess, sys, time
from pathlib import Path
from datetime import datetime

HOME = os.path.expanduser("~")
DB = os.path.join(HOME, ".leafmem", "memory.sqlite")
# portable（B290 连带修，2026-12-19）：脚本路径锚 __file__ 同目录，解释器用 sys.executable
# （调用方以何解释器跑本脚本，子步骤就用同一解释器；原硬编码本机绝对路径
#  违反 USER.md「禁依赖宿主受管目录」且被 publish-audit 公开面路径闸拦截）。
_OPS_DIR = os.path.dirname(os.path.abspath(__file__))
OBS_PY = sys.executable
OBS_SCRIPT = os.path.join(_OPS_DIR, "observation.py")
HYGIENE = os.path.join(_OPS_DIR, "memory_hygiene_check.py")
PY = sys.executable


def sh(cmd, timeout=180):
    try:
        p = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except Exception as e:
        return 99, f"{type(e).__name__}: {e}"


def env_check():
    # 2026-12-19 B291 连带修：旧判据 pgrep "leafmem-mcp" 匹配不到现行服务进程
    # （leafmem-agent.js serve，launchd com.leafmem.agent）→ 恒假阴性「离线」。
    # 双判据：服务进程名 OR HTTP 探活（401=在线需鉴权，连接拒绝=离线）。
    rc, out = sh(["pgrep", "-f", "leafmem-agent.js serve"])
    pids = [x for x in out.split() if x.isdigit()]
    http_alive = False
    try:
        cfg = json.loads((Path(HOME) / ".leafmem/agent-service.json").read_text())
        import urllib.request
        req = urllib.request.Request(f"http://{cfg.get('host','127.0.0.1')}:{cfg.get('port',3377)}/health")
        try:
            urllib.request.urlopen(req, timeout=3)
            http_alive = True
        except urllib.error.HTTPError:
            http_alive = True  # 401/403＝服务在，仅鉴权拦
        except Exception:
            http_alive = False
    except Exception:
        pass
    size = None
    if os.path.exists(DB):
        b = os.path.getsize(DB)
        size = {"bytes": b, "human": f"{b/1048576:.1f} MB"}
    return {"mcp_online": bool(pids) or http_alive, "mcp_pids": pids, "http_alive": http_alive, "db": DB,
            "db_exists": os.path.exists(DB), "db_size": size,
            "disk_free_gb": round(shutil.disk_usage(HOME).free / 1073741824, 1)}


def db_stats():
    """统计记忆规模与一致性（表名/列名做存在性判断，缺则跳过，不臆造）。"""
    if not os.path.exists(DB):
        return {"error": "memory.sqlite 不存在"}
    out = {}
    try:
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True).cursor()
        tabs = [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        out["tables"] = len(tabs)
        # 主表实测名 memory_items（2026-11-02 校准；旧名 memories 作兜底）
        tbl = "memory_items" if "memory_items" in tabs else ("memories" if "memories" in tabs else None)
        if tbl:
            cols = [r[1] for r in c.execute(f"PRAGMA table_info({tbl})")]
            out["table"] = tbl
            out["memory_rows"] = c.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
            if "kind" in cols:
                out["by_kind"] = {k: n for k, n in c.execute(
                    f"SELECT kind, COUNT(*) FROM {tbl} GROUP BY kind ORDER BY 2 DESC")}
            if "archived" in cols:
                out["archived"] = c.execute(f"SELECT COUNT(*) FROM {tbl} WHERE archived=1").fetchone()[0]
            tcol = "created_at" if "created_at" in cols else ("createdAt" if "createdAt" in cols else None)
            if tcol:
                out["new_24h"] = c.execute(
                    f"SELECT COUNT(*) FROM {tbl} WHERE {tcol} > datetime('now','-1 day')").fetchone()[0]
                out["new_7d"] = c.execute(
                    f"SELECT COUNT(*) FROM {tbl} WHERE {tcol} > datetime('now','-7 day')").fetchone()[0]
        # 🔴 D-02（2026-12-20 审计）：向量覆盖率指标——394 条无向量曾慢性累积 6 个月无人知
        # （周检只核 DB=FTS=Mirror 行数不核向量）。缺向量>5% 或孤儿>0 须跑 ops/backfill-vectors.mjs。
        if "memory_vectors" in tabs and tbl:
            try:
                vtotal = c.execute("SELECT COUNT(*) FROM memory_vectors").fetchone()[0]
                missing = c.execute(
                    f"SELECT COUNT(*) FROM {tbl} i WHERE i.scope_type='agent' AND i.scope_id='workbuddy' "
                    "AND NOT EXISTS (SELECT 1 FROM memory_vectors v WHERE v.id=i.id "
                    "AND v.model_id LIKE '%etv2%' AND v.updated_at=i.updated_at)").fetchone()[0]
                scoped = c.execute(
                    f"SELECT COUNT(*) FROM {tbl} WHERE scope_type='agent' AND scope_id='workbuddy'").fetchone()[0]
                orphans = c.execute(
                    f"SELECT COUNT(*) FROM memory_vectors v WHERE NOT EXISTS "
                    f"(SELECT 1 FROM {tbl} i WHERE i.id=v.id)").fetchone()[0]
                cov = round(1 - missing / scoped, 4) if scoped else 0
                out["vector_coverage"] = {"coverage": cov, "missing": missing,
                                          "orphans": orphans, "vectors_total": vtotal,
                                          "ok": scoped > 10000 and cov >= 0.95 and orphans == 0}
            except Exception as e:
                out["vector_coverage"] = {"error": str(e)[:80]}
        # FTS 一致性（主表对应 memory_items_fts）
        fts = "memory_items_fts" if "memory_items_fts" in tabs else next(
            (t for t in tabs if t.endswith("_fts")), None)
        if fts and tbl:
            try:
                out["fts_rows"] = c.execute(f"SELECT COUNT(*) FROM {fts}").fetchone()[0]
            except Exception as e:
                out["fts_error"] = str(e)[:80]
        if "principles" in tabs:
            out["principle_rows"] = c.execute("SELECT COUNT(*) FROM principles").fetchone()[0]
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {e}"
    return out


def observe():
    if not os.path.exists(OBS_SCRIPT):
        return {"skipped": True, "reason": f"脚本不存在 {OBS_SCRIPT}"}
    rc, out = sh([OBS_PY, OBS_SCRIPT, "--mode", "weekly"], timeout=300)
    tail = [l for l in out.strip().splitlines() if l.strip()][-12:]
    return {"exit": rc, "tail": tail}


def hygiene():
    if not os.path.exists(HYGIENE):
        return {"skipped": True, "reason": "脚本不存在"}
    rc, out = sh([PY, HYGIENE], timeout=300)
    tail = [l for l in out.strip().splitlines() if l.strip()][-12:]
    return {"exit": rc, "tail": tail}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-observe", action="store_true")
    a = ap.parse_args()
    t0 = time.time()
    data = {"ts": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
            "env": env_check(), "db": db_stats()}
    if not a.no_observe:
        data["observation"] = observe()
    data["hygiene"] = hygiene()
    data["elapsed_s"] = round(time.time() - t0, 1)
    if a.json:
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return 0
    e, d = data["env"], data["db"]
    print(f"=== LeafMem 周检采集 {data['ts']}（{data['elapsed_s']}s）===")
    print(f"MCP: {'在线 '+','.join(e['mcp_pids']) if e['mcp_online'] else '❌ 离线'}｜库: "
          f"{(e['db_size'] or {}).get('human','缺失')}｜磁盘余 {e['disk_free_gb']} GB")
    if "memory_rows" in d:
        print(f"记忆 {d['memory_rows']} 条｜kind {d.get('by_kind')}｜近 1 天 +{d.get('new_24h')}／近 7 天 +{d.get('new_7d')}")
        if "fts_rows" in d:
            print(f"FTS {d['fts_rows']} 行 {'✅ 一致' if d['fts_rows']==d['memory_rows'] else '⚠️ 与记忆数不一致'}")
        if "principle_rows" in d:
            print(f"principle {d['principle_rows']} 条")
    else:
        print("库统计异常:", d.get("error"))
    for key, label in (("observation", "周度观察"), ("hygiene", "卫生检查")):
        o = data.get(key) or {}
        if not o:
            print(f"{label}: 未执行")
            continue
        if o.get("skipped"):
            print(f"{label}: 跳过（{o.get('reason')}）")
        else:
            print(f"{label}: exit={o.get('exit')}")
            for l in o.get("tail", [])[-6:]:
                print("   ", l)
    return 0


if __name__ == "__main__":
    sys.exit(main())
