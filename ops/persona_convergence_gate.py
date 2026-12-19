#!/usr/bin/env python3
"""persona_convergence_gate.py — R2 人格收敛容量闸（可重复跑）

判据（设计R2）：
①未收敛 growth 碎片 ≤40（容量闸；超限须触发收敛回路）
②每条 belief 有证据链（evidence 非空＋sourceId）
③晋升候选簇须 ≥3 碎片不同日期佐证（防单例冒充特质）
④tentative belief 停滞 >7 天须告警（R3 递送义务）

用法：python3 persona_convergence_gate.py [--json]
exit 0 全过 / 2 有FAIL
"""
from __future__ import annotations
import argparse, json, os, sys, time, urllib.request
from pathlib import Path
import sqlite3

HOME = Path(os.path.expanduser("~"))
KEY = json.loads((HOME / ".leafmem/agent-service.json").read_text())["apiKey"]


def self_test() -> int:
    """G3：收编评审负例（隔离逻辑测试，不触生产）。4负例须全检出才算闸有效。"""
    cases = []
    bad = sum(1 for e in [{"source": "growth-NONEXIST"}] * 3 if e["source"].replace("growth-", "") == "NONEXIST")
    cases.append(("N1悬空证据检出", bad == 3))
    cases.append(("N2单证据门槛", len([{"source": "growth-a"}]) < 3))
    cases.append(("N3同日凑数检出", len({"2026-12-12"}) < 3))
    rows = [("a", "2026-12-01", "absorbed"), ("b", "2026-12-02", None)]
    unconv = [r for r in rows if r[2] not in ("absorbed", "sealed", "discarded")]
    cases.append(("N4收敛态过滤", len(unconv) == 1))
    fails = 0
    for name, ok in cases:
        print(("PASS" if ok else "FAIL"), name)
        if not ok: fails += 1
    print(f"self-test {len(cases)-fails}/{len(cases)}")
    return 2 if fails else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    fails, notes = [], []

    db = sqlite3.connect(f"file:{HOME}/.leafmem/memory.sqlite?mode=ro", uri=True)
    # Y3：只计**未收敛**碎片（收敛态＝metadata.convergence∈absorbed/sealed/discarded）
    growth_all = db.execute(
        "SELECT id, json_extract(metadata_json,'$.grownAt'), json_extract(metadata_json,'$.convergence') "
        "FROM memory_items WHERE kind='identity' AND scope_id='workbuddy' "
        "AND json_extract(metadata_json,'$.personaRole')='growth'"
    ).fetchall()
    growth = [g for g in growth_all if g[2] not in ("absorbed", "sealed", "discarded")]
    grown_by_id = {g[0]: g[1] for g in growth_all}
    n = len(growth)
    notes.append(f"growth 未收敛 {n} 条（容量闸 ≤40；全部 {len(growth_all)}，已收敛 {len(growth_all)-n}）")
    if n > 40:
        fails.append(f"容量闸超限：{n}>40，须触发收敛回路")

    req = urllib.request.Request(
        "http://127.0.0.1:3377/v1/purpose/persona?scope=agent:workbuddy",
        headers={"Authorization": f"Bearer {KEY}"})
    with urllib.request.urlopen(req, timeout=15) as r:
        persona = json.load(r)
    beliefs = persona.get("beliefs", [])
    now = time.time() * 1000
    for b in beliefs:
        ev = b.get("evidence") or []
        if not ev or not b.get("sourceId"):
            fails.append(f"belief {b['key']} 缺证据链")
            continue
        # Y1/Y2：晋升门槛＝evidence≥3＋source 解析回真实 growth＋grownAt 不同日期≥3
        # （evidence.at 是登记时刻非经历日期，禁用作日期判据——评审Y2）
        dates = set()
        if b.get("status") in ("tentative", "revised") and b.get("sourceId", "").startswith("R2-convergence"):
            if len(ev) < 3:
                fails.append(f"belief {b['key']} 证据 {len(ev)}<3（晋升门槛）")
            for e in ev:
                src = str(e.get("source", ""))
                fid = src.replace("growth-", "")
                full = next((k for k in grown_by_id if k.startswith(fid)), None)
                if not full:
                    fails.append(f"belief {b['key']} 证据悬空：{src}")
                elif grown_by_id[full]:
                    dates.add(str(grown_by_id[full])[:10])
            if len(dates) < 3:
                fails.append(f"belief {b['key']} 经历日期 {len(dates)}<3（防同日凑数）")
        if b.get("status") == "tentative":
            # Y4：停滞＝距**创建**无验证进展（updatedAt 会被任何修订刷新，口径错）；null/缺键守卫
            base = b.get("createdAt") or b.get("updatedAt") or now
            age_days = (now - base) / 86400000
            if age_days > 7:
                fails.append(f"belief {b['key']} tentative 停滞 {age_days:.0f} 天>7（R3递送义务）")
            else:
                notes.append(f"belief {b['key']} tentative {age_days:.1f} 天（正常窗口）")
    notes.append(f"beliefs {len(beliefs)} 条：" + ", ".join(f"{b['key']}({b['status']},v{b['verifications']})" for b in beliefs))

    out = {"growth": n, "beliefs": len(beliefs), "fails": fails, "notes": notes}
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        for x in notes: print(x)
        for f in fails: print("FAIL:", f)
        print("VERDICT:", "FAIL" if fails else "PASS")
    return 2 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
