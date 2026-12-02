#!/usr/bin/env python3
"""周整扫描「同文分组」判据回归（2026-12-03 立）。

背景：persona 信念版本链（kind=identity + metadata.personaRole，belief.previousHash 链）
正文完全相同。未隔离时 3 条 revision 落进「可删真重复」段，按周整步骤 4 会被删到只剩
最新一条——断链、丢人格演化证据，不可逆。

本测试双向验：既证明设计性同文被隔离，也证明隔离**没有过宽**
（缺 personaRole 的 identity、以及与普通记录混在同组的，仍必须判真重复）。

跑法：python3 ops/skills/leafmem-maintenance/scripts/test_weekly_scan_persona.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from weekly_scan import split_exact_groups, scan_exact_dups  # noqa: E402

SAME = "同一段正文"


def row(rid, kind, content=SAME, **meta):
    return {"id": rid, "kind": kind, "content": content, "meta": meta,
            "importance": 0.5, "updated_at": "2026-12-03T00:00:00Z"}


def groups(rows):
    return split_exact_groups(scan_exact_dups(rows))


def t1_plain_duplicate_is_deletable():
    exact, purpose, persona = groups([row("a", "note"), row("b", "note")])
    assert len(exact) == 1 and not purpose and not persona, (exact, purpose, persona)
    return "普通同文仍判真重复"


def t2_thought_goal_pair_is_purpose():
    exact, purpose, persona = groups([
        row("a", "thought", thoughtId="t-1"),
        row("b", "goal", goalId="g-1"),
    ])
    assert not exact and len(purpose) == 1 and not persona, (exact, purpose, persona)
    return "thought→goal 同文归 purpose 池，不进可删段"


def t3_persona_version_chain_is_isolated():
    exact, purpose, persona = groups([
        row("a", "identity", personaRole="belief"),
        row("b", "identity", personaRole="belief"),
        row("c", "identity", personaRole="belief"),
    ])
    assert not exact and not purpose and len(persona) == 1, (exact, purpose, persona)
    return "persona 信念版本链单列，不进可删段"


def t4_identity_without_persona_role_still_deletable():
    # 负例（判据不能过宽）：identity 但无 personaRole 溯源，属普通同文，必须可删
    exact, purpose, persona = groups([row("a", "identity"), row("b", "identity")])
    assert len(exact) == 1 and not persona, (exact, purpose, persona)
    return "无 personaRole 的 identity 同文仍判真重复"


def t5_mixed_group_stays_deletable():
    # 负例（群体守卫）：组内混入普通记录时，不能因其中一条带 personaRole 就整组放过
    exact, purpose, persona = groups([
        row("a", "identity", personaRole="belief"),
        row("b", "note"),
    ])
    assert len(exact) == 1 and not persona, (exact, purpose, persona)
    return "混入普通记录的组仍判真重复"


def main():
    tests = [t1_plain_duplicate_is_deletable, t2_thought_goal_pair_is_purpose,
             t3_persona_version_chain_is_isolated, t4_identity_without_persona_role_still_deletable,
             t5_mixed_group_stays_deletable]
    bad = 0
    for t in tests:
        try:
            print(f"✅ {t.__name__}: {t()}")
        except AssertionError as e:
            bad += 1
            print(f"❌ {t.__name__}: {e}")
    print(f"\n{len(tests) - bad}/{len(tests)} 通过")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
