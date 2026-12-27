// 2026-12-07 B-261207-02: write-side guard against one-off operational/test
// instructions being inferred as durable preferences/decisions (turn_inference).
// Fixtures: archived pollution originals live in
//   ~/WorkBuddy/backups/02mem/leafmem-archive/polluted-preference-5-before-purge-20261207.json
//   ~/WorkBuddy/backups/02mem/leafmem-archive/leafmem-archive-20261207.json (7 purged 04:09)
// The inline copies below are the authoritative regression fixtures (records
// were deleted from the live store; do not depend on the DB for these).
import test from "node:test";
import assert from "node:assert/strict";

import { isOperationalInstruction, sanitizeCapturedText } from "../src/system/sanitize.ts";
import { inferMemoryProposals } from "../src/runtime/runtime.ts";
import { createLeafMem, InMemoryStore } from "../src/core/index.ts";
import { createMemoryRuntime } from "../src/runtime/index.ts";

// --- Positive fixtures: known pollution (must be rejected) -------------------
const POLLUTION = [
  // 7 purged 2026-12-07 04:09 (archive leafmem-archive-20261207.json)
  "请用 tools.schedule_create 建一次性定时任务（建完用 schedule_view 回读验证并回报 id/scheduledAtLocal）：title=「注入面验证-可删」 rrule=DTSTART;TZID=Asia/Shanghai:20261207T090000 换行 RRULE:FREQ=DAILY;COUNT=1 target=this_session",
  "实测任务：请用 schedule_create 创建一个一次性定时任务，验证「DSH 到点主动唤醒 WorkBuddy」全链。参数：title=「链3收敛巡检唤醒」；target=new_once；rrule 用一次性表达（COUNT=1）",
  "只读验收第二条，不改记忆、不改文件、不调用外部系统。请用一句中文回答：普通文字排版时，逗号的主要作用是什么？",
  "这是重载后的隔离验收，只读，不改记忆、不改文件、不调用外部系统。请用一句中文回答：人格复盘中的证据为什么需要可修正？不要调用写工具。",
  "测试你的Computer Use能力：请用cua工具（先applications列出可操作应用，授权WorkBuddy后screenshot观察），找到WorkBuddy应用窗口。",
  "只做一件事：直接调用工具 leafbrain_temporal_query，参数 {\"mode\":\"stats\"}。如果该工具不存在，原样回答「工具不存在」，不要用 run_code 或 bash 兜底。",
  "请用 leafbrain_temporal_query 工具（mode=stats）查一下时序层水位，然后再用 mode=search 查「巡察整改的满意度红线」，把两次结果原样告诉我。",
  // independent-review R1 decision-family one-off forms
  "这次改用 OpenAlex 检索，把今天的论文抓完就行",
  "我们决定这次先用旧版接口跑一遍，跑完切回新版",
  "let's use the staging database for this run and wipe it afterwards",
  // Chinese tool name (IMP2 \w was ASCII-only before v8)
  "请用飞书工具把这份文件上传到知识库，仅此一次",
  // hyphenated schedule variant under imperative
  "请用 schedule-view 查一下任务列表",
  // v9 fixtures (2026-12-14): real turn_inference rows created 12-08/12-09 that
  // slipped through the v8 guard — the imperative was anchored at line start and
  // DTSTART;TZID was not a strong signal. Live ids 11446d0a/8ba80fa3/3e82adbe/fd169ebf.
  "动态调速：第五批中途实测136/300、14s/件，预计完成05:55。请用schedule_edit把第五批完成检查任务（title含「第五批OCR完成检查」）触发时间从05:45改到06:00（DTSTART;TZID=Asia/Shanghai:20261209T060000），prompt不变。改后回读确认。",
  "微调：第二批中途检查实测155/300、17s/件，预计完成01:47。请用schedule_edit把第二批完成检查任务（title含「第二批OCR完成检查」）触发时间从01:40改到01:50（DTSTART;TZID=Asia/Shanghai:20261209T015000），prompt不变。改后回读确认scheduledAt。",
  "第六批已提前完成（08:0x DONE，300件）。请用schedule_edit把第六批完成检查任务（title含「第六批OCR完成检查」）触发时间从10:00提前到08:10（DTSTART;TZID=Asia/Shanghai:20261209T081000），prompt不变。改后回读确认。注：小龙驻公司至10日晚电脑常开，无通勤窗约束，唤醒可按实际完成时间随时排。",
  // >200 chars: weak signals are skipped by length, so this one must be caught by
  // a STRONG signal (DTSTART) — the length gate was the third miss factor.
  "动态调速：第六批中途实测60/300（OK22+K2路由38）、47s/件（件均4.4页+K2责任书多页，单页耗时量级正常非退化），预计完成09:57。请用schedule_edit把第六批完成检查任务（title含「第六批OCR完成检查」）触发时间从07:10改到10:00（DTSTART;TZID=Asia/Shanghai:20261209T100000），prompt不变。改后回读确认。另注：09:00后小龙到工位电脑开机，窗口无碍。",
  // v10 fixture (2026-12-28): live id fe11ca5f — greeting + 请用一句话 question stored
  // as a preference (bare 请用 cue, weak ONEOFF_ASK signal).
  "你好，小虾，请用一句话告诉我现在几点了。",
  // v10b: numbered mid-message imperative (enumerator between 。 and 请用)
  "verify-round 中期通报：1) 已过项 0.4.0。3) 请用 schedule_edit 把检查任务改到 06:00。",
  // NOTE: live id 24879569 (verify-round 中期通报…) is intentionally NOT in this list —
  // its stored content is only the normalized lead sentence (no operational shape);
  // the miss factor is the raw turn carrying 请用 mid-message, covered by the
  // raw-turn storage-loop test below.
];

// --- Negative fixtures: genuine preferences (must pass) ----------------------
const GENUINE = [
  "请用中文回复",
  "以后用新版卡片",
  "我更喜欢表格回答",
  "please reply in Chinese",
  "以后发周报用 lark-cli",
  "不要用夸张的词",
  "以后用 feishu-cli 发消息",
  "以后用 schedule-view 看任务，别手工查库",
  // v9 negative control: durable preference about scheduling must still pass even
  // though the imperative anchor was relaxed (relaxation must not over-block).
  "以后调整自动化任务时间统一用 schedule_edit 改，别新建任务",
  "改用飞书多维表格存问题清单",
  // independent-review Y4: format-object imperative is a real preference
  "请用 Markdown 格式输出，我更喜欢结构清晰的回答",
  // durable context + snake_case tool mention is a real preference
  "以后用 send_message 工具发消息，别手动发",
  "以后每次都用 leafbrain_temporal_query 查时序",
  // kept live preferences (archive originals, ids 5d1965ab/981ef338/6a1bd385)
  "新版卡片效果更好，以后用新版的吧",
  "不要体现“小虾”，最后就是”今日观察“就行，另外注意纪检巡察审计是比较严肃的场合，不要用”颇有意趣“这种不严肃的词汇。",
];

test("guard: all known pollution fixtures are rejected", () => {
  for (const text of POLLUTION) {
    assert.equal(isOperationalInstruction(text), true, `should reject: ${text.slice(0, 40)}`);
  }
});

test("guard: genuine preference phrasings pass (no false positives)", () => {
  for (const text of GENUINE) {
    assert.equal(isOperationalInstruction(text), false, `should pass: ${text.slice(0, 40)}`);
  }
});

test("guard: empty/non-string input is safe", () => {
  assert.equal(isOperationalInstruction(""), false);
  assert.equal(isOperationalInstruction(undefined as unknown as string), false);
});

test("guard function rejects the operational instruction the rule cue matches", () => {
  // The bare 请用 cue still produces a proposal at extraction level; the guard
  // is applied at the runtime storage loop (single point, review Y4). Verify
  // both halves: cue fires, guard rejects.
  const text =
    "请用 tools.schedule_create 建一次性定时任务，title=「注入面验证-可删」 rrule=DTSTART;TZID=Asia/Shanghai:20261207T090000";
  const proposals = inferMemoryProposals({ userMessage: text });
  assert.ok(proposals.some((p) => p.kind === "preference"));
  assert.equal(isOperationalInstruction(text), true);
});

test("rule extractor: genuine 请用 preference still captured", () => {
  const proposals = inferMemoryProposals({ userMessage: "请用中文回复" });
  assert.ok(proposals.some((p) => p.kind === "preference"));
});

test("runtime storage loop: turn_inference operational preference is not stored", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const result = await runtime.captureTurn({
    userMessage: "请用 tools.schedule_create 建一次性定时任务 rrule=DTSTART;TZID=Asia/Shanghai:20261207T090000 target=this_session",
  });
  assert.equal(result.stored.filter((r) => r.kind === "preference").length, 0);
});

test("runtime storage loop: pre-computed proposals are guarded too (service path)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const result = await runtime.captureTurn({
    userMessage: "请用 tools.schedule_edit 修改任务 schedule-54867943-b010-45cf-9396-e79eed94fbc1 的 prompt",
    proposals: [
      {
        kind: "preference",
        content: "请用 tools.schedule_edit 修改任务 schedule-54867943-b010-45cf-9396-e79eed94fbc1 的 prompt",
        summary: "x",
        confidence: 0.82,
        importance: 0.8,
        source: "turn_inference",
        tags: ["preference"],
      },
    ],
  });
  assert.equal(result.stored.length, 0);
});

test("runtime storage loop: explicit remember is exempt (promotion channel)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const result = await runtime.captureTurn({
    userMessage: "记住：请用 tools.schedule_create 建任务时一律先 date 取时间再算时间戳",
  });
  assert.ok(result.stored.length >= 1);
});

test("runtime storage loop: manual/agent distillation channel is not guarded", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const result = await runtime.captureTurn({
    userMessage: "调度裁定记录",
    proposals: [
      {
        kind: "decision",
        content: "KD-38 通道策略决策：quant-trading 自动化默认走 ws_direct.py 直连，rrule=每日 09:30，宿主 MCP 仅作降级。",
        summary: "x",
        confidence: 0.9,
        importance: 0.85,
        source: "manual",
        tags: ["decision"],
      },
    ],
  });
  assert.equal(result.stored.length, 1);
});

// --- sanitize: teammate-message tag stripping (keep body) --------------------
test("sanitize: teammate-message tags stripped, body kept", () => {
  const out = sanitizeCapturedText(
    '<teammate-message teammate_id="ref-lib" summary="§5.43 落盘">【ref-lib → team-lead】承你此前转来的报备，两项须报。</teammate-message>',
  );
  assert.ok(!out.includes("<teammate-message"));
  assert.ok(out.includes("两项须报"));
});

test("sanitize: empty teammate shell yields nothing substantive", () => {
  const out = sanitizeCapturedText(
    '<teammate-message teammate_id="general-purpose-6" summary="全书编校终校报告：5类"></teammate-message>',
  );
  assert.equal(out.trim(), "");
});

test("sanitize: mere mention of the tag name in discussion is preserved", () => {
  const out = sanitizeCapturedText("我们在讨论 teammate-message 这个标签的剥除策略，正文没有完整块。");
  assert.ok(out.includes("剥除策略"));
});
// v10 (2026-12-28): the heuristic cue fired on a raw turn whose operational part
// sat mid-message; the stored preference was only the lead sentence. Guarding the
// proposal content alone cannot see it — the raw turn must be consulted too.
test("runtime storage loop: raw-turn 请用 one-off never stores a derived preference", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const raw =
    "verify-round 中期通报＋协调请求： 1) 已过项：0.4.0-rc.1。3) 请用 schedule_edit 把下一步排到 09:00 DTSTART;TZID=Asia/Shanghai:20261227T090000。";
  const result = await runtime.captureTurn({
    userMessage: raw,
    proposals: [
      {
        kind: "preference",
        content: "verify-round 中期通报＋协调请求： 1) 已过项：0.4.0-rc.1。",
        summary: "x",
        confidence: 0.82,
        importance: 0.8,
        source: "turn_inference",
        tags: ["preference"],
      },
    ],
  });
  assert.equal(result.stored.filter((r) => r.kind === "preference").length, 0);
});

test("runtime storage loop: genuine mid-turn preference still stored", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "agent", id: "workbuddy" }],
  });
  const result = await runtime.captureTurn({
    userMessage: "以后用 lark-cli 发周报，别手动",
  });
  assert.ok(result.stored.some((r) => r.kind === "preference"));
});
