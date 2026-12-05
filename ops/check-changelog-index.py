#!/usr/bin/env python3
"""check-changelog-index.py — CHANGELOG 正文小节 ↔ 版本索引一致性门禁。

事故背景（同型两次）：
  2026-11-28 根 CHANGELOG 版本索引漏 1.11.0/1.12.0/1.12.1 三行（正文早在）。
  2026-12-05 ops/skills/leafmem-maintenance/CHANGELOG.md 索引漏 1.12.3–1.16.2 九行。
模式命名：「正文与索引双写不同步」——收尾 git status 只能发现未提交，
发现不了「正文写了索引没写」；须机械门禁在发布审计汇聚点拦截。

判据：对每个含「## 版本索引」表的 CHANGELOG：
  1. 正文每个 `## [x.y.z]` 版本小节必须在索引表中有对应行（按版本号精确匹配）；
  2. 索引表每行版本必须有对应正文小节（防索引指向不存在的节）；
  3. 索引行锚点 `(#1162)` 须与 GitHub slug 规则一致（去点去括号小写）；
  4. `## [Unreleased]` 小节不进索引（约定），不参与判据。
无索引表的 CHANGELOG（如根 CHANGELOG.md 的 Unreleased 流式体例）跳过，不算 PASS 也不算 FAIL。

用法：
  python3 ops/check-changelog-index.py            # 审计 git 跟踪的全部 CHANGELOG
  python3 ops/check-changelog-index.py --self-test # 正负例自检（沙箱，不碰仓库）
exit 0 = 全部一致；exit 1 = 有不一致（发布审计据此阻断）；exit 2 = 自检失败/用法错。
"""
import re
import subprocess
import sys
import tempfile
from pathlib import Path

SEC_RE = re.compile(r"^## \[(\d+(?:\.\d+)*)\]")
IDX_ROW_RE = re.compile(r"^\|\s*\[(\d+(?:\.\d+)*)\]\(#([^\s\)]+)\)\s*\|")


def github_slug(heading_text: str) -> str:
    # GitHub anchor slug 作用于整个标题文本（含日期/主题），非仅版本号：
    # 小写 → 去除非 [\w\- ] 字符（CJK 属 \w 保留）→ 空格转连字符。
    # 例："[1.8.6] - 2026-11-14" -> "186---2026-11-14"
    #     "[1.16.2] - 2026-12-04（归属纠正二轮：全量对账 5 项改动面）"
    #       -> "1162---2026-12-04归属纠正二轮全量对账-5-项改动面"
    s = heading_text.strip().lower()
    s = re.sub(r"[^\w\- ]", "", s, flags=re.UNICODE)
    return s.replace(" ", "-")


def check_text(text: str, name: str):
    """返回 (status, problems)。status: 'ok' | 'skip' | 'fail'"""
    if "## 版本索引" not in text:
        return "skip", []
    sections = {}
    index_rows = {}
    in_index = False
    problems = []
    for line in text.splitlines():
        m = SEC_RE.match(line)
        if m:
            sections[m.group(1)] = line
            in_index = False
            continue
        if line.startswith("## 版本索引"):
            in_index = True
            continue
        if in_index and line.startswith("#"):
            in_index = False
        if in_index:
            r = IDX_ROW_RE.match(line)
            if r:
                ver, anchor = r.group(1), r.group(2)
                if ver in index_rows:
                    problems.append(f"{name}: 索引重复行 [{ver}]")
                index_rows[ver] = anchor
    for ver in sections:
        if ver not in index_rows:
            problems.append(f"{name}: 正文小节 [{ver}] 缺索引行")
    for ver, anchor in index_rows.items():
        if ver not in sections:
            problems.append(f"{name}: 索引行 [{ver}] 无对应正文小节")
            continue
        # 锚点两可：短式 #1162（本仓既有约定）或 GitHub 全标题 slug
        # （如 #186---2026-11-14）。两者皆不匹配才判错。
        short = ver.replace(".", "").lower()
        full = github_slug(sections[ver][3:])
        if anchor != short and anchor != full:
            problems.append(
                f"{name}: 索引 [{ver}] 锚点 #{anchor} 既非短式 #{short} 也非标题 slug #{full}"
            )
    if not sections and not index_rows:
        # 有索引标题但两边皆空 = 零输入，禁全绿
        problems.append(f"{name}: 版本索引与正文小节均为空（零输入守卫）")
    return ("fail" if problems else "ok"), problems


def tracked_changelogs(root: Path):
    out = subprocess.run(
        ["git", "ls-files"], cwd=root, capture_output=True, text=True, check=True
    ).stdout
    return [
        root / p
        for p in out.splitlines()
        if Path(p).name.upper().startswith("CHANGELOG") and p.endswith(".md")
    ]


def self_test() -> int:
    cases = []

    def case(name, text, expect_status, expect_problem_substr=None):
        cases.append((name, text, expect_status, expect_problem_substr))

    good = (
        "# Changelog\n\n## [1.2.0] - 2026-12-01（B）\n内容\n\n"
        "## [1.1.0] - 2026-11-01（A）\n内容\n\n"
        "## 版本索引\n\n| 版本 | 日期 | 主题 |\n|---|---|---|\n"
        "| [1.2.0](#120) | 2026-12-01 | B |\n"
        "| [1.1.0](#110) | 2026-11-01 | A |\n"
    )
    case("正例：正文与索引一致", good, "ok")
    case(
        "负例：正文有节索引漏行（12-05 事故同型）",
        good.replace("| [1.2.0](#120) | 2026-12-01 | B |\n", ""),
        "fail",
        "缺索引行",
    )
    case(
        "负例：索引行无正文小节",
        good + "| [9.9.9](#999) | 2027-01-01 | 幽灵 |\n",
        "fail",
        "无对应正文小节",
    )
    case(
        "负例：锚点错（#1200 ≠ #120）",
        good.replace("[1.2.0](#120)", "[1.2.0](#1200)"),
        "fail",
        "锚点",
    )
    case(
        "负例：索引重复行",
        good + "| [1.1.0](#110) | 2026-11-01 | A 重复 |\n",
        "fail",
        "重复行",
    )
    case(
        "跳过：无版本索引表（根 CHANGELOG Unreleased 体例）",
        "# Changelog\n\n## [Unreleased] - 2026-12-04（x）\n内容\n",
        "skip",
    )
    case(
        "负例：零输入（索引标题在但两边皆空）",
        "# Changelog\n\n## 版本索引\n\n| 版本 | 日期 | 主题 |\n|---|---|---|\n",
        "fail",
        "零输入守卫",
    )
    case(
        "正例：Unreleased 不进索引不算漏",
        good + "\n## [Unreleased] - 2026-12-05（进行中）\n内容\n",
        "ok",
    )
    fails = 0
    for name, text, expect, substr in cases:
        status, problems = check_text(text, "sandbox")
        ok = status == expect and (
            substr is None or any(substr in p for p in problems)
        )
        print(("✅" if ok else "❌") + f" {name} → {status}")
        if not ok:
            fails += 1
            for p in problems:
                print("   " + p)
    # 真实仓库端到端：当前跟踪的 CHANGELOG 应全 ok/skip（修复后状态）
    root = Path(__file__).resolve().parent.parent
    real_fail = 0
    for f in tracked_changelogs(root):
        st, probs = check_text(f.read_text(encoding="utf-8"), str(f.relative_to(root)))
        if st == "fail":
            real_fail += 1
    if real_fail == 0:
        print("✅ 真实仓库端到端：跟踪的 CHANGELOG 无索引缺行")
    else:
        print(f"❌ 真实仓库端到端：{real_fail} 个文件不一致")
        fails += 1
    total = len(cases) + 1
    print(f"\n{'✅' if fails == 0 else '❌'} 自检 {total - fails}/{total}")
    return 0 if fails == 0 else 2


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()
    root = Path(__file__).resolve().parent.parent
    files = tracked_changelogs(root)
    if not files:
        print("❌ 未找到任何 git 跟踪的 CHANGELOG（零输入守卫，禁全绿）")
        return 1
    bad = 0
    checked = 0
    for f in files:
        st, probs = check_text(f.read_text(encoding="utf-8"), str(f.relative_to(root)))
        if st == "skip":
            continue
        checked += 1
        if st == "fail":
            bad += 1
            for p in probs:
                print("❌ " + p)
    if checked == 0:
        print("⚠️ 跟踪的 CHANGELOG 均无版本索引表，本判据无适用对象（非 FAIL）")
        return 0
    if bad:
        print(f"❌ CHANGELOG 索引一致性：{bad}/{checked} 个文件不一致")
        return 1
    print(f"✅ CHANGELOG 索引一致性：{checked}/{checked} 个文件正文↔索引对齐")
    return 0


if __name__ == "__main__":
    sys.exit(main())
