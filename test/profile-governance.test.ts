/**
 * B127 二期判据（2026-12-06）：W2 写入治理 / W3 总预算＋B115 不变量 / W4 指纹。
 * 设计＝leafbrain-productization/design/注入面二期-B127四子项-设计-20261206.md（v2 评审修订版）
 * W1（意图守卫）在 leafbrain 侧 Python 回归脚本验（29 条真实消息）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { profileGovernanceWarnings, parseProfileSections } from "../src/core/memory.js";

// ── W2 写入侧治理 ──────────────────────────────────────────────
test("W2a 单节>2000 → section_oversize 告警", () => {
  const secs = parseProfileSections("## §2 行为偏好\n" + "- 长条目。".repeat(500)).sections;
  const w = profileGovernanceWarnings(secs, "x".repeat(3000), new Date());
  assert.ok(w.some((x) => x.code === "section_oversize" && x.section.includes("§2")));
});

test("W2b 干净画像正例 → warnings 空（构造干净样本，评审：真实画像§6有旧条目不能当正例）", () => {
  const clean = "## §1 身份\n- 小龙。\n\n## §6 活跃项目\n- [" + new Date().toISOString().slice(0, 10) + "] 当前项目";
  const secs = parseProfileSections(clean).sections;
  const w = profileGovernanceWarnings(secs, clean, new Date());
  assert.deepEqual(w, []);
});

test("W2c §6 行首日期>30天 → section6_stale；剪枝日志行留档不算", () => {
  const content = "## §6 活跃项目与剪枝日志\n- [2026-10-21] 旧项目条目\n- 剪枝日志：2026-10-21 重构（留档）";
  const secs = parseProfileSections(content).sections;
  const w = profileGovernanceWarnings(secs, content, new Date("2026-12-06"));
  const stale = w.filter((x) => x.code === "section6_stale");
  assert.equal(stale.length, 1);
  assert.ok(stale[0].detail.includes("1 条"), "剪枝日志行不应计入活跃条目");
});

test("W2c2 §1-§5 的制度日期不触发 §6 告警（作用域守卫）", () => {
  const content = "## §1 身份\n- 沟通风格 [2026-09-15 小龙定]\n\n## §6 活跃项目\n- 无日期条目";
  const secs = parseProfileSections(content).sections;
  const w = profileGovernanceWarnings(secs, content, new Date("2026-12-06"));
  assert.ok(!w.some((x) => x.code === "section6_stale"), "§1 日期不得误报");
});

test("W2d 总长>6000 → profile_oversize", () => {
  const content = "## §1 身份\n" + "- 条目。".repeat(1500);
  const secs = parseProfileSections(content).sections;
  const w = profileGovernanceWarnings(secs, content, new Date());
  assert.ok(w.some((x) => x.code === "profile_oversize"));
});