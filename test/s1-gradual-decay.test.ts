import test from "node:test";
import assert from "node:assert/strict";
import { createLeafMem, InMemoryStore, clarityBandOf, stepDownImportance, stepUpImportance, scoreImportance, CLARITY_BANDS } from "../src/core/index.js";

// S1（2026-11-29）：SurfCore 吸收——渐进 decay / 复习回档 / 自动重要度。
// 机制出处：Mieksido/surfcore memory-card.js（MIT），R6 红线（demote not drop）不变。

test("clarity bands: five-step ladder mapping", () => {
  assert.equal(clarityBandOf(0.9), 0); // vivid
  assert.equal(clarityBandOf(0.7), 1); // clear
  assert.equal(clarityBandOf(0.5), 2); // fuzzy
  assert.equal(clarityBandOf(0.35), 3); // trace
  assert.equal(clarityBandOf(0.2), 4); // forgotten
  assert.equal(CLARITY_BANDS.length, 5);
});

test("stepDown: one band at a time, never below forgotten", () => {
  assert.equal(stepDownImportance(0.9), 0.65);
  assert.equal(stepDownImportance(0.65), 0.45);
  assert.equal(stepDownImportance(0.45), 0.3);
  assert.equal(stepDownImportance(0.3), 0.15);
  assert.equal(stepDownImportance(0.15), 0.15); // floor
});

test("stepUp: recall boost capped at clear, vivid/clear unchanged", () => {
  assert.equal(stepUpImportance(0.3), 0.45);
  assert.equal(stepUpImportance(0.15), 0.3);
  assert.equal(stepUpImportance(0.45), 0.65);
  assert.equal(stepUpImportance(0.65), 0.65); // cap
  assert.equal(stepUpImportance(0.9), 0.9); // vivid unchanged
});

test("scoreImportance: signals raise, short content lowers, explicit clamps", () => {
  const base = scoreImportance({ content: "一条普通的中等长度记忆内容用于测试基线分值" });
  assert.ok(base >= 0.4 && base <= 0.6, `base=${base}`);
  const feedback = scoreImportance({ content: "小龙明确纠正：这个做法错了，不要再犯，必须记住这条铁律", source: "user-feedback" });
  assert.ok(feedback > base, `feedback=${feedback} should exceed base=${base}`);
  const short = scoreImportance({ content: "嗯" });
  assert.ok(short < base, `short=${short}`);
  const principle = scoreImportance({ content: "这是一条足够长的原则记录内容用于测试_kind加权是否生效", kind: "principle" });
  assert.ok(principle > base);
  assert.ok(scoreImportance({ content: "x".repeat(50), source: "user-feedback" }) <= 0.95);
});

test("decay: gradual one-band demotion, pinned exempt, never deletes (R6)", async () => {
  let clock = new Date("2026-01-01T00:00:00Z");
  const memory = createLeafMem({ store: new InMemoryStore(), now: () => clock });
  const scope = { type: "agent" as const, id: "s1test" };
  const stale = await memory.remember({ scope, kind: "note", content: "一条很久以前且不再被想起的普通记忆内容", importance: 0.9 });
  const pinned = await memory.remember({ scope, kind: "note", content: "置顶的重要记忆永远不应被衰减处理", importance: 0.9, tags: ["pinned"] });
  // advance 200 days (> ageDays 180), no recall
  clock = new Date("2026-07-20T00:00:00Z");
  const result = await memory.decay({ scopes: [scope] });
  assert.equal(result.decayed.length, 1);
  assert.equal(result.decayed[0]!.id, stale.id);
  assert.equal(result.decayed[0]!.from, 0.9);
  assert.equal(result.decayed[0]!.to, 0.65); // one band, NOT 0.3
  // pinned untouched
  const all = await memory.search("置顶", { scopes: [scope] });
  const pinnedRec = all.find((h) => h.record.id === pinned.id);
  assert.equal(pinnedRec?.record.importance, 0.9);
  // R6: record still exists (demote not drop)
  const found = await memory.search("很久以前", { scopes: [scope] });
  assert.ok(found.some((h) => h.record.id === stale.id));
  // second decay run same day context: another 200 days → next band
  clock = new Date("2027-02-01T00:00:00Z");
  const r2 = await memory.decay({ scopes: [scope] });
  assert.equal(r2.decayed[0]?.to, 0.45);
});

test("decay: targetImportance floor respected (backward compat)", async () => {
  let clock = new Date("2026-01-01T00:00:00Z");
  const memory = createLeafMem({ store: new InMemoryStore(), now: () => clock });
  const scope = { type: "agent" as const, id: "s1floor" };
  const rec = await memory.remember({ scope, kind: "note", content: "测试地板兼容的旧契约记忆内容足够长", importance: 0.5 });
  clock = new Date("2026-07-20T00:00:00Z");
  // stepDown(0.5)=0.3, target=0.4 → to=max(0.3,0.4)=0.4 (floor wins)
  const r = await memory.decay({ scopes: [scope], targetImportance: 0.4 });
  assert.equal(r.decayed[0]?.to, 0.4);
  assert.equal(rec.id, r.decayed[0]?.id);
});

test("recall-boost: decayed record recalled after >7d rises one band", async () => {
  let clock = new Date("2026-01-01T00:00:00Z");
  const memory = createLeafMem({ store: new InMemoryStore(), now: () => clock });
  const scope = { type: "agent" as const, id: "s1boost" };
  const rec = await memory.remember({ scope, kind: "lesson", content: "独特词汇兹巴鲁协议用于精确召回测试的记忆", importance: 0.9 });
  clock = new Date("2026-07-20T00:00:00Z");
  await memory.decay({ scopes: [scope] }); // 0.9 → 0.65
  // 10 days later, recall it (>7d since decay)
  clock = new Date("2026-07-30T00:00:00Z");
  await memory.recall({ query: "兹巴鲁协议", scopes: [scope] });
  // recordRecallCounts is async fire-and-forget; wait a tick
  await new Promise((r) => setTimeout(r, 100));
  const hits = await memory.search("兹巴鲁协议", { scopes: [scope] });
  const after = hits.find((h) => h.record.id === rec.id);
  assert.equal(after?.record.importance, 0.65); // clear is cap: 0.65 band=1 → no boost (already clear)
  // decay twice to fuzzy then boost should raise to clear
  clock = new Date("2027-02-01T00:00:00Z");
  await memory.decay({ scopes: [scope] }); // 0.65 → 0.45
  clock = new Date("2027-02-10T00:00:00Z");
  await memory.recall({ query: "兹巴鲁协议", scopes: [scope] });
  await new Promise((r) => setTimeout(r, 100));
  const hits2 = await memory.search("兹巴鲁协议", { scopes: [scope] });
  const after2 = hits2.find((h) => h.record.id === rec.id);
  assert.equal(after2?.record.importance, 0.65); // fuzzy 0.45 → clear 0.65
  const changelog = (after2?.record.metadata?.changelog ?? []) as { action?: string }[];
  assert.ok(changelog.some((c) => c.action === "recall-boost"));
});

test("remember: auto importance when not explicit, explicit wins", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "s1auto" };
  const auto = await memory.remember({ scope, kind: "note", content: "嗯", source: "manual" });
  assert.ok(auto.importance < 0.5, `short auto=${auto.importance}`);
  const explicit = await memory.remember({ scope, kind: "note", content: "嗯", importance: 0.8 });
  assert.equal(explicit.importance, 0.8); // explicit overrides scoring
  const feedback = await memory.remember({ scope, kind: "lesson", content: "小龙明确纠正这个错误做法，铁律必须记住不要再犯第二次", source: "user-feedback" });
  assert.ok(feedback.importance > 0.6, `feedback=${feedback.importance}`);
});
