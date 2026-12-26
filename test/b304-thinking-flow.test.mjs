// B304 任务4④⑤：thinking/flow 双源节奏＋认识产出段测试（沙箱 HOME 隔离，禁触生产 ~/.leafmem）
// 正例：index 全量覆盖 24h／skipped 第三态／insight 状态计数／supply 并列
// 负例：index 缺失降级 trace／混合 sources 不算 thinking／supply 文件缺失＝null／zero 桶 ranNoOutput=0
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, homedir as realHomedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createLeafMem } from "../dist/core/memory.js";
import { LeafMemPlatformService } from "../dist/platform/service.js";
import { InMemoryInspectEventStore } from "../dist/inspect/store.js";
import { ProjectStore } from "../dist/auth/project.js";
import { createLeafMemServer } from "../dist/http/server.js";

const REAL_HOME = realHomedir();

const jl = (p, rows) => writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

function seedJournals(home, entries) {
  const root = join(home, ".leafbrain", "learning", "journals");
  for (const e of entries) {
    const dir = join(root, e.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "current.json"), JSON.stringify({
      id: e.id, created: e.created, revision: 1, digest: "x",
      data: { domain: e.domain, revision: e.revision, sources: e.sources },
    }));
  }
}

function seedSidecar(home, domain, notes) {
  const dir = join(home, ".leafbrain", "wiki", "understanding");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, createHash("sha256").update(domain).digest("hex").slice(0, 16) + ".json");
  writeFileSync(f, JSON.stringify({ domain, thinking_notes: notes }));
}

// seed-先-请求（沙箱 HOME 隔离，assert 守卫禁触真实 home）
// 🔴 2026-12-26 时区/时刻确定性修复（CI run 51871393673 红根因）：
// 原 seed 用 Date.now()-N 分钟，隐含两条墙钟前提——①seed 与请求同处「本地今日」
// （todaySelected 等指标按 setHours(0,0,0,0) 过滤）；②now-50min 恒落尾桶 11
// （bucketOf 按滚动 24h 分桶，只有本地时刻 ≥2h 才成立）。UTC CI 在 00:3x 跑两条全破。
// 修复＝冻结 Date.now 到「本地当日正午」：今日窗口确定性成立、正午-50min 年龄
// 12h50m 恒落桶 11；7 天窗断言（2d 在窗/8d 出窗）在正午锚下同样确定。
// 仅测试进程内 mock，finally 恢复真 Date.now；不改生产代码语义。
async function seededFlow(seedFn) {
  const home = mkdtempSync(join(tmpdir(), "b304-home-"));
  assert.notEqual(home, REAL_HOME);
  process.env.HOME = home;
  mkdirSync(join(home, ".leafmem"), { recursive: true });
  const frozen = new Date(); frozen.setHours(12, 0, 0, 0);
  const RealDate = Date;
  const realNow = RealDate.now;
  // eslint-disable-next-line no-global-assign
  Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [frozen.getTime()])); }
    static now() { return frozen.getTime(); }
  };
  try {
    seedFn(home, frozen.getTime());
    const memory = createLeafMem({ storage: { backend: "memory" } });
    const events = new InMemoryInspectEventStore();
    const platform = new LeafMemPlatformService({ memory, events });
    const projects = new ProjectStore();
    const { apiKey } = projects.create("B304 Test");
    const server = createLeafMemServer({
      platform, projects, events, port: 0, consolePath: "src/console",
      agents: { home: join(home, "agents"), storagePath: join(home, "agents", "memory.sqlite"), mcpPath: join(home, "agents", "mcp.js") },
    });
    await server.listen();
    try {
      const res = await fetch(`${server.address}/v1/thinking/flow`, { headers: { Authorization: `Bearer ${apiKey}` } });
      assert.equal(res.status, 200);
      return await res.json();
    } finally {
      await server.close();
    }
  } finally {
    // eslint-disable-next-line no-global-assign
    Date = RealDate;
    assert.equal(Date.now, realNow, "Date.now 已恢复真实现");
    process.env.HOME = REAL_HOME;
    rmSync(home, { recursive: true, force: true });
  }
}

test("B304④ index 全量覆盖：trace 尾窗只见 1 轮 selected，index 有 3 轮 → total 按 index", async () => {
  // 🔴 2026-12-26 时区确定性修复：seed 基准＝seededFlow 下发的 base（本地今日 02:00–06:00 窗），
  // 相对偏移保留（50/40/30/20min 同桶语义不变）；今日指标断言在任意时区/时刻恒成立。
  const d = await seededFlow((home, now) => {
    // index：锚点前 1h 内 3 轮（同桶）；trace：只有最后 1 轮 selected＋1 轮 skipped
    jl(join(home, ".leafmem", "soul-selection-index.jsonl"), [
      { seq: 1, atMs: now - 50 * 60e3, id: "g-a", seat: "explore" },
      { seq: 2, atMs: now - 40 * 60e3, id: "g-b", seat: "learn" },
      { seq: 3, atMs: now - 30 * 60e3, id: "g-c", seat: "explore" },
    ]);
    jl(join(home, ".leafmem", "soul-tick.jsonl"), [
      { atMs: now - 30 * 60e3, at: new Date(now - 30 * 60e3).toISOString(), outcome: "selected", selected: { id: "g-c" }, candidateCount: 5 },
      { atMs: now - 20 * 60e3, at: new Date(now - 20 * 60e3).toISOString(), outcome: "skipped", reason: "materials<2" },
    ]);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
  });
  assert.equal(d.rhythmSource, "selection-index");
  assert.equal(d.rhythm[11].total, 3, "selected 按 index 全量（trace 只见 1）");
  assert.equal(d.rhythm[11].ranNoOutput, 1, "skipped 第三态从 trace 补充");
  assert.equal(d.metrics.todaySelected, 3);
  assert.equal(d.metrics.skipped, 1);
  assert.equal(d.metrics.todayRounds, 4, "3 selected＋1 skipped");
  // 真缺轮桶：total=0 ∧ ranNoOutput=0
  assert.equal(d.rhythm[0].total, 0);
  assert.equal(d.rhythm[0].ranNoOutput, 0);
});

test("B304④ 负例：index 缺失 → 降级 trace-fallback，selected 按 trace 计", async () => {
  const d = await seededFlow((home, now) => {
    jl(join(home, ".leafmem", "soul-tick.jsonl"), [
      { atMs: now - 30 * 60e3, at: new Date(now - 30 * 60e3).toISOString(), outcome: "selected", selected: { id: "g-c" }, candidateCount: 5 },
    ]);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
  });
  assert.equal(d.rhythmSource, "trace-fallback");
  assert.equal(d.rhythm[11].total, 1);
});

test("B304④ rotation 标记 join：saturated_rotate/deepen 计入对应桶", async () => {
  const d = await seededFlow((home, now) => {
    jl(join(home, ".leafmem", "soul-selection-index.jsonl"), [
      { seq: 1, atMs: now - 50 * 60e3, id: "g-a" },
      { seq: 2, atMs: now - 40 * 60e3, id: "g-b" },
    ]);
    jl(join(home, ".leafmem", "soul-tick.jsonl"), [
      { atMs: now - 50 * 60e3, at: new Date(now - 50 * 60e3).toISOString(), outcome: "selected", rotation: { reason: "saturated_rotate" } },
      { atMs: now - 40 * 60e3, at: new Date(now - 40 * 60e3).toISOString(), outcome: "selected", rotation: { reason: "deepen" } },
    ]);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
  });
  assert.equal(d.rhythm[11].rotate, 1);
  assert.equal(d.rhythm[11].deepen, 1);
});

test("B304⑤ 认识产出段：confirmed/refuted/unverified 计数＋recent 结论句", async () => {
  const d = await seededFlow((home, now) => {
    const iso = (msAgo) => new Date(now - msAgo).toISOString();
    jl(join(home, ".leafmem", "soul-tick.jsonl"), []);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
    seedJournals(home, [
      { id: "learn-aaa1", created: iso(1 * 86400e3), domain: "域A", revision: "判断A：X 的判据是 Y", sources: [{ kind: "thinking", url: "soul-tick://1" }] },
      { id: "learn-bbb2", created: iso(2 * 86400e3), domain: "域A", revision: "判断B：修订 Z", sources: [{ kind: "thinking", url: "soul-tick://2" }] },
      { id: "learn-ccc3", created: iso(3 * 86400e3), domain: "域B", revision: "判断C：被证伪", sources: [{ kind: "thinking", url: "soul-tick://3" }] },
      // 负例1：混合 sources（thinking＋book_crystal）不算 thinking 手账
      { id: "learn-ddd4", created: iso(1 * 86400e3), domain: "域A", revision: "混合源不应计入", sources: [{ kind: "thinking" }, { kind: "book_crystal" }] },
      // 负例2：非 dict 源混入——滤后全 thinking 仍算（与 is_thinking_journal 同口径）
      { id: "learn-eee5", created: iso(4 * 86400e3), domain: "域B", revision: "字符串源混入按滤后判", sources: ["bad", { kind: "thinking" }] },
    ]);
    seedSidecar(home, "域A", [
      { provenance: ["learn-aaa1"], verification: "confirmed", text: "判断A" },
      { provenance: ["learn-bbb2"], verification: "unverified", text: "判断B" },
    ]);
    seedSidecar(home, "域B", [
      { provenance: ["learn-ccc3"], verification: "refuted", text: "判断C" },
    ]);
  });
  const ins = d.insights;
  assert.equal(ins.total, 4, "混合源 ddd4 排除；eee5 滤后全 thinking 计入");
  assert.equal(ins.weekTotal, 4);
  assert.equal(ins.weekConfirmed, 1);
  assert.equal(ins.weekRefuted, 1);
  assert.equal(ins.weekObserving, 2);
  assert.equal(ins.recent[0].jid, "learn-aaa1", "按 created 降序");
  assert.ok(ins.recent[0].revision.includes("判断A"));
  assert.equal(ins.recent[0].verification, "confirmed", "sidecar provenance 匹配＝单一真值");
  assert.equal(typeof ins.zeroStreakDays, "number");
});

test("B304⑤ 诚实空态：无手账＝0 条＋supply null（反思步未接线）", async () => {
  const d = await seededFlow((home) => {
    jl(join(home, ".leafmem", "soul-tick.jsonl"), []);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
  });
  assert.equal(d.insights.total, 0);
  assert.equal(d.insights.weekTotal, 0);
  assert.equal(d.insights.zeroStreakDays, null);
  assert.equal(d.supply, null, "素材包不存在＝null 非假 0");
});

test("B304⑤ supply 并列：reflect-materials.json 存在时如实下发＋supplyCheckDue", async () => {
  const d = await seededFlow((home) => {
    jl(join(home, ".leafmem", "soul-tick.jsonl"), []);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
    writeFileSync(join(home, ".leafmem", "reflect-materials.json"), JSON.stringify({
      generatedAt: new Date().toISOString(), itemCount: 7, freshCount: 3, staleCount: 4, supplyCheckDue: true, items: [],
    }));
  });
  assert.equal(d.supply.itemCount, 7);
  assert.equal(d.supply.freshCount, 3);
  assert.equal(d.supply.supplyCheckDue, true);
});

test("B304⑤ demoted 计入证伪侧（降级件不冒充观察）", async () => {
  const d = await seededFlow((home, now) => {
    jl(join(home, ".leafmem", "soul-tick.jsonl"), []);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), []);
    seedJournals(home, [
      { id: "learn-fff6", created: new Date(now - 86400e3).toISOString(), domain: "域C", revision: "曾确认后降级", sources: [{ kind: "thinking" }] },
    ]);
    seedSidecar(home, "域C", [{ provenance: ["learn-fff6"], verification: "demoted", text: "x" }]);
  });
  assert.equal(d.insights.weekRefuted, 1);
  assert.equal(d.insights.weekObserving, 0);
});
test("B314 排队待用口径＝插件 pendingDeliveryGoals 同源（killed/超7天窗/intent空/同goal去重）", async () => {
  const d = await seededFlow((home, now) => {
    jl(join(home, ".leafmem", "soul-tick.jsonl"), []);
    jl(join(home, ".leafmem", "soul-selection-index.jsonl"), []);
    jl(join(home, ".leafmem", "soul-delivery.jsonl"), [
      // 真在途 2 个 goal（g-a 跨日重投两条只算 1）
      { key: "d1:g-a", goalId: "g-a", intent: "问题A？", atMs: now - 3600e3, consumed: false },
      { key: "d0:g-a", goalId: "g-a", intent: "问题A？", atMs: now - 2 * 86400e3, consumed: false },
      { key: "d1:g-b", goalId: "g-b", intent: "问题B？", atMs: now - 7200e3, consumed: false },
      // 排除四类：killed 终态／超 7 天窗／intent 空／已消费
      { key: "d1:g-k", goalId: "g-k", intent: "测试件？", atMs: now - 3600e3, consumed: true, status: "killed" },
      { key: "old:g-o", goalId: "g-o", intent: "陈旧问题？", atMs: now - 8 * 86400e3, consumed: false },
      { key: "d1:g-e", goalId: "g-e", intent: "  ", atMs: now - 3600e3, consumed: false },
      { key: "d1:g-c", goalId: "g-c", intent: "已取用？", atMs: now - 3600e3, consumed: true },
    ]);
  });
  assert.equal(d.metrics.pendingDelivery, 2, "7 条原始行→真在途 2 goal（killed/超窗/空intent/已消费/重投全排除）");
});
