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

// ── R4 覆盖率闸负例（O3 评审收编，2026-12-15，账本 r4-coverage-gate-20261215）──
// 闸语义：低档降渲染仅对有链接记录生效（无链接 band3/4 保持全文防真丢）；
// pinned 豁免；band2 fuzzy 恒降选读（有 get 指针可达）；Y1 双路径 linkedIds 单源。
import { formatRecallContext } from "../src/core/index.js";
import { formatRetrievalContext } from "../src/retrieval/manager.js";

const mkRec = (id: string, imp: number, tags: string[] = [], metadata: Record<string, unknown> = {}) => ({
  id, kind: "lesson" as const, scope: { type: "agent" as const, id: "workbuddy" },
  source: "manual", tags, metadata, importance: imp,
  content: "正文FULL".repeat(50), summary: "摘要SUM",
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
});
const ch = (r: ReturnType<typeof mkRec>) => ({ record: r, score: 0.9, evidence: undefined });
const rh = (r: ReturnType<typeof mkRec>) => ({ record: r, score: 0.9, source: "builtin", metadata: {}, snippet: "", path: "" });
const deg = (s: string) => s.includes("[选读·fuzzy]") ? "FUZZY" : s.includes("[索引·trace]") ? "TRACE" : s.includes("[索引·forgotten]") ? "FORGOT" : "FULL";

test("R4 coverage gate: unlinked band3/4 keeps FULL (no true-loss)", () => {
  for (const imp of [0.35, 0.2]) {
    const r = mkRec("unlinked-low", imp);
    const empty = new Set<string>();
    assert.equal(deg(formatRecallContext([ch(r)], 9000, empty)), "FULL");
    assert.equal(deg(formatRetrievalContext([rh(r)], 9000, empty)), "FULL");
  }
});

test("R4 coverage gate: linked band3/4 degrades to index", () => {
  const r3 = mkRec("linked-trace", 0.35);
  const r4 = mkRec("linked-forgot", 0.2);
  const lids = new Set(["linked-trace", "linked-forgot"]);
  assert.equal(deg(formatRecallContext([ch(r3)], 9000, lids)), "TRACE");
  assert.equal(deg(formatRetrievalContext([rh(r4)], 9000, lids)), "FORGOT");
});

test("R4 coverage gate: discrimination — fake linked flips unlinked to degraded", () => {
  const r = mkRec("neg", 0.35);
  assert.equal(deg(formatRecallContext([ch(r)], 9000, new Set())), "FULL");
  assert.equal(deg(formatRecallContext([ch(r)], 9000, new Set(["neg"]))), "TRACE"); // 闸真依赖供给
});

test("R4 coverage gate: pinned exempt all bands", () => {
  for (const imp of [0.5, 0.35, 0.2]) {
    const r = mkRec("pinned", imp, ["pinned"]);
    const lids = new Set(["pinned"]);
    assert.equal(deg(formatRecallContext([ch(r)], 9000, lids)), "FULL");
    assert.equal(deg(formatRetrievalContext([rh(r)], 9000, lids)), "FULL");
  }
});

test("R4 coverage gate: band2 fuzzy degrades regardless of links (select-read reachable)", () => {
  const r = mkRec("fuzzy", 0.5);
  assert.equal(deg(formatRecallContext([ch(r)], 9000, new Set())), "FUZZY");
  assert.equal(deg(formatRetrievalContext([rh(r)], 9000, new Set())), "FUZZY");
});

test("R4 Y1 single-source: metadata.hasLinks does NOT degrade (linkedIds supply only)", () => {
  const r = mkRec("m", 0.35, [], { hasLinks: true });
  const empty = new Set<string>();
  assert.equal(deg(formatRecallContext([ch(r)], 9000, empty)), "FULL");
  assert.equal(deg(formatRetrievalContext([rh(r)], 9000, empty)), "FULL");
});

test("R4 dual-path: 20-case matrix zero divergence", () => {
  const bands: [string, number][] = [["vivid", 0.9], ["clear", 0.7], ["fuzzy", 0.5], ["trace", 0.35], ["forgotten", 0.2]];
  let diverge = 0;
  for (const [, imp] of bands) for (const linked of [false, true]) for (const pinned of [false, true]) {
    const id = `x${imp}${linked}${pinned}`;
    const r = mkRec(id, imp, pinned ? ["pinned"] : []);
    const lids = linked ? new Set([id]) : new Set<string>();
    const c = deg(formatRecallContext([ch(r)], 9000, lids));
    const t = deg(formatRetrievalContext([rh(r)], 9000, lids));
    if (c !== t) diverge++;
  }
  assert.equal(diverge, 0);
});
