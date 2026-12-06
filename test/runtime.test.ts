import test from "node:test";
import assert from "node:assert/strict";
import { createLeafMem, InMemoryStore } from "../src/core/index.js";
import { LlmMemoryProposalExtractor, createMemoryRuntime } from "../src/runtime/index.js";

test("captures explicit remember requests", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "user", id: "alice", weight: 1.05 }],
  });

  const capture = await runtime.captureTurn({
    userMessage: "Remember that I prefer concise Chinese replies.",
  });

  assert.equal(capture.stored.length, 2);
  const hits = await memory.search("language preference", {
    scopes: [{ type: "user", id: "alice", weight: 1.05 }],
  });
  assert.ok(hits.length >= 1);
});

test("trims follow-up questions from remembered preferences", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "user", id: "alice" }],
  });

  await runtime.captureTurn({
    userMessage:
      "Remember that I prefer numbered lists and quiet shells. What reply style should you use for me?",
  });

  const hits = await memory.search("numbered lists quiet shells", {
    scopes: [{ type: "user", id: "alice" }],
    maxResults: 10,
    minScore: 0,
  });
  const contents = hits.map((hit) => hit.record.content);

  assert.ok(contents.includes("I prefer numbered lists and quiet shells."));
  assert.ok(
    contents.every((content) => !content.includes("What reply style should you use for me?")),
  );
});

test("builds recall context through the runtime layer", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "task", id: "leafmem", weight: 1 }],
  });

  await runtime.captureReflection({
    summary: "We decided LeafMem should favor easy adapter APIs over host-specific internals.",
  });

  const recall = await runtime.buildRecallContext({
    userMessage: "What was the main API goal again?",
  });

  assert.match(recall.injectedContext, /easy adapter APIs/);
  assert.match(recall.navigationContext ?? "", /Memory navigation/);
  assert.match(recall.stableContext ?? "", /memory_recall/);
  assert.match(recall.dynamicContext ?? "", /easy adapter APIs/);
  assert.equal(recall.layers?.navigation, recall.navigationContext);
});

test("optional LLM proposal extractor can capture structured memories", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const runtime = createMemoryRuntime({
    memory,
    defaultScopes: [{ type: "user", id: "alice" }],
    proposalExtractor: new LlmMemoryProposalExtractor(async () => ({
      ok: true,
      text: JSON.stringify([
        {
          kind: "preference",
          content: "Alice prefers terse status updates.",
          tags: ["style"],
        },
      ]),
    })),
  });

  const result = await runtime.captureTurn({
    userMessage: "For future updates, keep it terse.",
  });

  assert.equal(result.stored.length, 1);
  assert.equal(result.stored[0]!.content, "Alice prefers terse status updates.");
});

// ── B127-W3/W4（2026-12-06）：总预算＋B115 不变量＋§3 指纹 ──────────────────
test("W3a 富输入正常轮：profile 硬保留＋hits 在位（total<cap）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  await memory.active.write({
    kind: "profile", scope,
    content: "# 画像\n> 维护纪律噪声\n\n## §3 工作纪律·铁律级\n- 技能加载铁律。\n\n## §1 身份\n- 小龙。",
  });
  await memory.remember({ content: "巡察立行立改须巡察办审批单独建台账", scope, kind: "lesson" });
  const runtime = createMemoryRuntime({ memory, defaultScopes: [scope], maxTotalChars: 12000 });
  const recall = await runtime.buildRecallContext({ userMessage: "立行立改审批", scopes: [scope] });
  assert.ok(recall.injectedContext.includes("技能加载铁律"), "profile §3 硬保留");
  assert.ok(!recall.injectedContext.includes("维护纪律噪声"), "噪声剥离（B125）");
  assert.ok(recall.hits.length >= 1, "富输入 hits 在位");
});

test("W3b 负例：cap 压到 palace 被丢 ⇒ hits 同步清空（B115 不变量）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  await memory.active.write({
    kind: "profile", scope,
    content: "## §3 工作纪律·铁律级\n- 铁律条目。",
  });
  for (let i = 0; i < 8; i++) {
    await memory.remember({ content: `巡察整改评估条目${i}：四查十二看阶段评估全面评估督导评估回头看虚假整改六把关`, scope, kind: "lesson" });
  }
  // cap=120：profile(~40) 硬保留后余量不足以容纳 palace 层（评审：判据必须真走到丢弃分支）
  const runtime = createMemoryRuntime({ memory, defaultScopes: [scope], maxTotalChars: 120 });
  const recall = await runtime.buildRecallContext({ userMessage: "巡察整改评估", scopes: [scope] });
  assert.ok(recall.injectedContext.includes("铁律条目"), "profile 硬保留");
  const palaceDropped = !recall.layers?.palace && !recall.layers?.retrieval;
  assert.ok(palaceDropped, "W3b 前置：cap=120 必须真把 palace/retrieval 压丢（防判据空转）");
  if (palaceDropped) {
    assert.equal(recall.hits.length, 0, "丢 palace/retrieval ⇒ hits 必须同步清空（B115 不变量）");
  } else {
    // palace 保留时 hits 须在位（同源）
    assert.ok(recall.hits.length >= 1);
  }
});

test("W3c 极小 cap=100：profile 块仍硬保留（允许超，铁律不截）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  await memory.active.write({ kind: "profile", scope, content: "## §3 工作纪律·铁律级\n- 铁律长条目。".repeat(20) });
  await memory.remember({ content: "测试记忆条目", scope, kind: "lesson" });
  const runtime = createMemoryRuntime({ memory, defaultScopes: [scope], maxTotalChars: 100 });
  const recall = await runtime.buildRecallContext({ userMessage: "测试", scopes: [scope] });
  assert.ok(recall.injectedContext.includes("铁律长条目"), "极小 cap 下 profile 硬保留不截");
});

test("B129-V5 context 双 scope 去重：同内容只注一遍，不同内容都在", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const s1 = { type: "agent" as const, id: "workbuddy" };
  const s2 = { type: "project" as const, id: "proj_dedup" };
  await memory.active.write({ kind: "context", scope: s1, content: "user: 测试问题\nassistant: 测试回答" });
  await memory.active.write({ kind: "context", scope: s2, content: "user: 测试问题\nassistant: 测试回答" });
  const runtime = createMemoryRuntime({ memory, defaultScopes: [s1, s2] });
  const recall = await runtime.buildRecallContext({ userMessage: "测试", scopes: [s1, s2] });
  const ctxCount = (recall.injectedContext.match(/Active context:/g) || []).length;
  assert.equal(ctxCount, 1, "双 scope 同内容 context 只注一遍");
  await memory.active.write({ kind: "context", scope: s2, content: "user: 不同问题\nassistant: 不同回答" });
  const r2 = await runtime.buildRecallContext({ userMessage: "测试2", scopes: [s1, s2] });
  const c2 = (r2.injectedContext.match(/Active context:/g) || []).length;
  assert.equal(c2, 2, "不同内容两份都在");
});
