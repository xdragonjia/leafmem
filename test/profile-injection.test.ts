/**
 * B125 画像按节注入（2026-12-06）——formatProfileForInjection 判据 V1-V6。
 * 设计＝leafbrain-productization/design/注入面完善-B125B126-设计-20261206.md
 * 反模式守卫：零输入显式处理（V6）；负极性断言配人群守卫（V3 须先证原文含 §6）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatProfileForInjection, formatRecall } from "../src/active/manager.js";
import type { ActiveMemoryManagerOptions } from "../src/active/types.js";
import type { ActiveMemoryDocument, ActiveMemoryKind } from "../src/active/types.js";
import { normalizeScope, type MemoryScope } from "../src/core/types.js";

const REAL_PROFILE = [
  "# 用户画像（小龙 × 小虾）· 2026-10-21 重构",
  "> 维护纪律（调研方法论落地）：① 三层准入……⑤ 本文件只放\"改变今日行为\"的内容。",
  "",
  "## §1 身份与沟通（稳定事实）",
  "- 小龙（贾小龙）：昆仑数智运维 WorkBuddy 自动化生态。",
  "",
  "## §2 行为偏好（小龙明示/重复确认）",
  "- 排版主题轮换，禁长期固定。",
  "",
  "## §3 工作纪律·铁律级（违反即事故）",
  "- 技能加载：蒸馏/知识利用前必加载 knowledge-utilization。",
  "- 测试垃圾：收尾统一清除。",
  "",
  "## §4 工作纪律·约定级（路径/格式/流程）",
  "- 产出落点 outputs/项目。",
  "",
  "## §5 技术环境（事实）",
  "- macOS / zsh。",
  "",
  "## §6 活跃项目与剪枝日志（动态·每周剪枝）",
  "- 剪枝日志：2026-10-21 重构。",
].join("\n");

test("V1 剥噪：注入不含标题与维护纪律，含 §3 铁律首条", () => {
  const out = formatProfileForInjection(REAL_PROFILE, 2500);
  assert.ok(!out.includes("维护纪律"), "维护纪律块须剥离");
  assert.ok(!out.includes("# 用户画像"), "标题须剥离");
  assert.ok(out.includes("技能加载"), "§3 铁律首条须在位");
});

test("V2 §1 身份节在位", () => {
  const out = formatProfileForInjection(REAL_PROFILE, 2500);
  assert.ok(out.includes("昆仑数智"), "§1 身份须注入");
});

test("V3 §6 不注入（人群守卫：原文确含 §6）", () => {
  assert.ok(REAL_PROFILE.includes("## §6"), "前置：原文含 §6（防分母归零永真）");
  const out = formatProfileForInjection(REAL_PROFILE, 2500);
  assert.ok(!out.includes("活跃项目与剪枝日志"), "§6 动态项目不注入");
  assert.ok(!out.includes("剪枝日志"), "§6 内容不注入");
});

test("V4 整节收放：保留节与原文逐字一致（禁句中截断）", () => {
  const out = formatProfileForInjection(REAL_PROFILE, 2500);
  for (const sec of ["## §1", "## §2", "## §3", "## §4", "## §5"]) {
    const start = REAL_PROFILE.indexOf(sec);
    assert.ok(start >= 0, `原文含 ${sec}`);
    const next = REAL_PROFILE.indexOf("\n## ", start + 1);
    const body = REAL_PROFILE.slice(start, next === -1 ? undefined : next).trim();
    assert.ok(out.includes(body), `${sec} 节须整节逐字保留`);
  }
});

test("V5 负例：超预算按节丢弃＋§3 硬保留＋全文指针", () => {
  const big = REAL_PROFILE.replace(
    "## §2 行为偏好（小龙明示/重复确认）",
    "## §2 行为偏好（小龙明示/重复确认）\n" + "- 偏好长条目。".repeat(400),
  );
  const out = formatProfileForInjection(big, 2500);
  assert.ok(out.includes("技能加载"), "§3 硬保留（安全类不参与丢弃）");
  assert.ok(!out.includes("偏好长条目。".repeat(50)), "超预算 §2 须整节丢弃");
  assert.ok(out.includes("active_get"), "有丢弃必附全文指针");
});

test("V5b §3 单节超 cap 仍硬保留（允许超出，其余全丢）", () => {
  const big = REAL_PROFILE.replace(
    "## §3 工作纪律·铁律级（违反即事故）",
    "## §3 工作纪律·铁律级（违反即事故）\n" + "- 铁律长条目。".repeat(400),
  );
  const out = formatProfileForInjection(big, 2500);
  assert.ok(out.includes("铁律长条目"), "§3 超 cap 仍须进入");
  assert.ok(!out.includes("排版主题轮换"), "其余节全丢");
  assert.ok(out.includes("active_get"), "全文指针在位");
});

test("V6 自由格式降级：无 § 结构不抛异常、按 cap 限额", () => {
  const free = "用户喜欢简洁回答。\n".repeat(300);
  const out = formatProfileForInjection(free, 500);
  assert.ok(out.length <= 600, "降级路径仍受 cap 约束（含指针余量）");
  for (const line of out.split("\n")) {
    if (line.startsWith("（画像节选")) continue;
    assert.ok(line === "" || line === "用户喜欢简洁回答。", "降级路径禁半行截断");
  }
  assert.ok(out.length > 0, "非空输入不得为空输出");
  assert.equal(formatProfileForInjection("", 2500), "", "空输入返回空（零输入显式处理）");
});

test("V7u 单元级 formatRecall 集成：profile 块走新算法", async () => {
  const docs = new Map<string, ActiveMemoryDocument>();
  const scope: MemoryScope = normalizeScope({ type: "agent", id: "workbuddy" });
  const key = (k: ActiveMemoryKind) => `${k}`;
  docs.set(key("profile"), {
    kind: "profile", scope, content: REAL_PROFILE,
    updatedAt: new Date().toISOString(),
  } as ActiveMemoryDocument);
  const options: ActiveMemoryManagerOptions = {
    store: {
      get: async (kind) => docs.get(key(kind)) ?? null,
      put: async (doc) => { docs.set(key(doc.kind), doc); return doc; },
      delete: async (kind) => docs.delete(key(kind)),
    },
  } as unknown as ActiveMemoryManagerOptions;
  const { ActiveMemoryManager } = await import("../src/active/manager.js");
  const mgr = new ActiveMemoryManager(options);
  const out = await mgr.formatRecall(scope);
  assert.ok(out.includes("User profile:"), "profile 块在位");
  assert.ok(out.includes("技能加载"), "§3 经 formatRecall 到达");
  assert.ok(!out.includes("维护纪律"), "噪声经 formatRecall 剥离");
});