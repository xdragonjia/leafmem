import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLeafMem } from "../src/core/memory.js";
import { LeafMemPlatformService } from "../src/platform/service.js";
import { InMemoryInspectEventStore } from "../src/inspect/store.js";
import { ProjectStore } from "../src/auth/project.js";
import { createLeafMemServer } from "../src/http/server.js";
import type { LeafMem } from "../src/core/memory.js";

// 🔴 2026-12-15（CI run 49407643526 实证，flaky 修）：10001 条 seed 后紧随的
// `GET /v1/stats?scope=all` 偶发 TypeError('fetch failed')——大 seed 期间 HTTP
// 长连接空闲超限被服务端半关，客户端复用旧 socket 出现竞态（本地快插 6s 空闲
// 无法稳定复现，CI 慢机常态触发）。仅对幂等方法（GET/HEAD/OPTIONS）的传输层
// 失败重试一次；POST 等不重试，避免重复写入污染断言。
async function fetchIdempotent(url: string, init: RequestInit = {}, retries = 1): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const method = (init.method ?? "GET").toUpperCase();
    const idempotent = method === "GET" || method === "HEAD" || method === "OPTIONS";
    if (retries > 0 && idempotent && err instanceof TypeError && /fetch failed/i.test(err.message)) {
      return fetchIdempotent(url, init, retries - 1);
    }
    throw err;
  }
}

describe("Console API routes", () => {
  let apiKey: string;
  let projectId: string;
  let baseUrl: string;
  let close: () => Promise<void>;
  let agentHome: string;
  let memory: LeafMem;
  let agentMemoryId: string;

  beforeEach(async () => {
    memory = createLeafMem({ storage: { backend: "memory" } });
    const events = new InMemoryInspectEventStore();
    const platform = new LeafMemPlatformService({ memory, events });
    const projects = new ProjectStore();
    const { apiKey: key, project } = projects.create("Console Test");
    apiKey = key;
    projectId = project.id;
    agentHome = await mkdtemp(join(tmpdir(), "leafmem-console-agents-"));

    // 2026-08-16: port 0 lets the OS assign a free port — random fixed ports
    // collided under parallel test files (flaky export.count assertion in CI).
    const server = createLeafMemServer({
      platform,
      projects,
      events,
      port: 0,
      consolePath: "src/console",
      agents: {
        home: agentHome,
        storagePath: join(agentHome, "memory.sqlite"),
        mcpPath: join(agentHome, "leafmem-mcp.js"),
      },
    });
    await server.listen();
    baseUrl = server.address;
    close = server.close;

    // Seed data via HTTP (so projectId is bound by auth)
    await apiFetch("/v1/memories", {
      method: "POST",
      body: JSON.stringify({ kind: "fact", content: "TypeScript is used for this project", tags: ["tech"] }),
    });
    await apiFetch("/v1/memories", {
      method: "POST",
      body: JSON.stringify({ kind: "preference", content: "User prefers dark mode", tags: ["ui"] }),
    });
    const agentRecord = await memory.remember({
      scope: { type: "agent", id: "kunlunxiaozhi" },
      kind: "note",
      content: "昆仑小智 imported session remembers shared console visibility",
      source: "kunlunxiaozhi_session_import",
      tags: ["kunlunxiaozhi", "session"],
    });
    agentMemoryId = agentRecord.id;
    // Seed a host-independent user-scope memory (2026-08-10): shared view must include it.
    await memory.remember({
      scope: { type: "user", id: "dragon" },
      kind: "preference",
      content: "User-level preference shared across all hosts",
      tags: ["user", "preference"],
    });
  });

  afterEach(async () => {
    await close();
    await rm(agentHome, { recursive: true, force: true });
  });

  async function apiFetch(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${apiKey}`);
    headers.set("Content-Type", "application/json");
    return fetchIdempotent(`${baseUrl}${path}`, { ...options, headers });
  }

  it("GET /v1/stats returns aggregated statistics", async () => {
    const res = await apiFetch("/v1/stats");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.totalMemories, 2);
    const kinds = data.kinds as Record<string, number>;
    assert.ok(kinds.fact >= 1);
    assert.ok(kinds.preference >= 1);
  });

  it("GET /v1/stats?view=shared includes agent-scoped memories", async () => {
    const res = await apiFetch("/v1/stats?view=shared");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.totalMemories, 4);
    const scopes = data.scopes as Record<string, number>;
    assert.equal(scopes["agent:kunlunxiaozhi"], 1);
    assert.equal(scopes["user:dragon"], 1);
  });

  it("GET /v1/memories keeps project-only default and supports shared view", async () => {
    const projectRes = await apiFetch("/v1/memories?limit=10");
    assert.equal(projectRes.status, 200);
    const projectData = (await projectRes.json()) as Record<string, unknown>;
    assert.equal((projectData.memories as unknown[]).length, 2);

    const sharedRes = await apiFetch("/v1/memories?view=shared&limit=10");
    assert.equal(sharedRes.status, 200);
    const sharedData = (await sharedRes.json()) as Record<string, unknown>;
    const memories = sharedData.memories as Array<Record<string, unknown>>;
    assert.equal(memories.length, 4);
    assert.ok(memories.some((record) => (record.scope as Record<string, unknown>).id === "kunlunxiaozhi"));
    assert.ok(memories.some((record) => (record.scope as Record<string, unknown>).id === "dragon"));
  });

  it("GET /v1/scopes enumerates scopes with content (2026-08-10)", async () => {
    const res = await apiFetch("/v1/scopes");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const scopes = data.scopes as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(scopes));
    assert.ok(scopes.some((sc) => sc.scope === "agent:kunlunxiaozhi"));
    assert.ok(scopes.some((sc) => sc.scope === "user:dragon"));
  });

  it("GET /v1/memories?scope=all returns all scopes unfiltered", async () => {
    const res = await apiFetch("/v1/memories?scope=all&limit=50");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const memories = data.memories as Array<Record<string, unknown>>;
    assert.equal(memories.length, 4); // 2 project + 1 agent + 1 user
    const scopeTypes = new Set(memories.map((m) => (m.scope as Record<string, unknown>).type));
    assert.ok(scopeTypes.has("user"));
    assert.ok(scopeTypes.has("agent"));
  });

  // 🔴 2026-12-14 硬上限截断根治回归（小龙截图抓「记忆总数钉死10000/浏览钉死5000」）：
  // 修前负例基线＝stats 被 limit 10_000 截断、export 被 Math.min(limit,5000) 截断。
  // 用 5001 条 seed 越过 export 旧 cap（stats 旧 cap 10_000 同族，判据同构）。
  it("GET /v1/stats aggregates全量 without hard-cap truncation (2026-12-14)", async () => {
    for (let i = 0; i < 10001; i++) {
      await memory.remember({
        scope: { type: "agent", id: "workbuddy" },
        kind: "note",
        content: `cap-regression seed ${i} ${Math.random().toString(36).slice(2)}`,
        dedupe: false,
      });
    }
    const res = await apiFetch("/v1/stats?scope=all");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    // beforeEach 4 条 + 10001 seed；修前此处＝10000 静默截断
    assert.equal(data.totalMemories, 10005);
    const kinds = data.kinds as Record<string, number>;
    assert.equal(kinds.note, 10002); // 1 既有 agent note + 10001 seed
  });

  it("GET /v1/memories/export defaults to全量 (2026-12-14)", async () => {
    for (let i = 0; i < 5001; i++) {
      await memory.remember({
        scope: { type: "agent", id: "workbuddy" },
        kind: "note",
        content: `cap-regression export seed ${i} ${Math.random().toString(36).slice(2)}`,
        dedupe: false,
      });
    }
    const res = await apiFetch("/v1/memories/export?scope=all");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.count, 5005); // 修前＝5000 静默截断
    assert.equal((data.memories as unknown[]).length, 5005);
    assert.equal(data.totalCount, 5005);
    assert.equal(data.truncated, false); // 全量导出不得标截断
  });

  it("GET /v1/memories/export explicit limit still capped at 5000 (2026-12-14)", async () => {
    for (let i = 0; i < 5001; i++) {
      await memory.remember({
        scope: { type: "agent", id: "workbuddy" },
        kind: "note",
        content: `cap-regression explicit seed ${i} ${Math.random().toString(36).slice(2)}`,
        dedupe: false,
      });
    }
    const res = await apiFetch("/v1/memories/export?scope=all&limit=99999");
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.count, 5000); // 显式 limit 护既有小页调用方，cap 不变
    assert.equal(data.totalCount, 5005); // 🔴 截断可观测性：真值须下发
    assert.equal(data.truncated, true); // 🔴 命中 cap 须如实标截断（修前无此字段）
    const small = await apiFetch("/v1/memories/export?scope=all&limit=7");
    const smallData = (await small.json()) as Record<string, unknown>;
    assert.equal(smallData.count, 7); // 小 limit 原样尊重
    assert.equal(smallData.truncated, true);
    assert.equal(smallData.totalCount, 5005);
  });

  it("countMemories SQL COUNT 与 list 口径同源（2026-12-14）", async () => {
    // 混合 scope seed：精确 scope 与通配 scope 的计数须与 list 过滤完全一致
    for (let i = 0; i < 30; i++) {
      await memory.remember({
        scope: { type: i % 2 === 0 ? "agent" : "user", id: i % 2 === 0 ? "workbuddy" : "dragon" },
        kind: "note",
        content: `count-parity seed ${i} ${Math.random().toString(36).slice(2)}`,
        dedupe: false,
      });
    }
    const cases: Array<{ scopes?: Array<{ type: string; id: string }> }> = [
      {}, // 不限
      { scopes: [{ type: "agent", id: "workbuddy" }] }, // 精确
      { scopes: [{ type: "user", id: "*" }] }, // 通配
      { scopes: [{ type: "agent", id: "workbuddy" }, { type: "user", id: "dragon" }] }, // 并集
    ];
    for (const c of cases) {
      const listed = (await memory.list(c as any)).length;
      const counted = await memory.count(c as any);
      assert.equal(counted, listed, `scope 口径分裂: ${JSON.stringify(c)}`);
    }
    // 🔴 生产路径真覆盖：SQLite 后端 countItems SQL 与 list 过滤口径同源
    // （内存后端只测退化分支；生产＝sqlite，须真跑 SQL 路径）
    const sqlRoot = await mkdtemp(join(tmpdir(), "leafmem-count-parity-"));
    try {
      const sqlMem = createLeafMem({ storage: { backend: "sqlite", path: join(sqlRoot, "memory.sqlite") } });
      for (let i = 0; i < 30; i++) {
        await sqlMem.remember({
          scope: { type: i % 2 === 0 ? "agent" : "user", id: i % 2 === 0 ? "workbuddy" : "dragon" },
          kind: "note",
          content: `count-parity sqlite seed ${i} ${Math.random().toString(36).slice(2)}`,
          dedupe: false,
        });
      }
      for (const c of cases) {
        const listed = (await sqlMem.list(c as any)).length;
        const counted = await sqlMem.count(c as any);
        assert.equal(counted, listed, `sqlite scope 口径分裂: ${JSON.stringify(c)}`);
      }
      assert.equal(await sqlMem.count({}), 30); // 人群守卫：非空输入
      // 🔴 评审🟡-1/🟡-2 修：混大小写 scope 行须与 list 同口径（core scopeKey toLowerCase）
      await sqlMem.remember({ scope: { type: "agent", id: "WorkBuddy" }, kind: "note", content: "mixed-case scope row A", dedupe: false });
      await sqlMem.remember({ scope: { type: "agent", id: "workbuddy" }, kind: "note", content: "mixed-case scope row B", dedupe: false });
      const mixed = { scopes: [{ type: "agent", id: "workbuddy" }] };
      assert.equal(await sqlMem.count(mixed as any), (await sqlMem.list(mixed as any)).length, "混大小写 count 与 list 口径分裂");
      assert.equal(await sqlMem.count(mixed as any), 17); // 15 偶数 agent + 2 混大小写
    } finally {
      await rm(sqlRoot, { recursive: true, force: true });
    }
  });

  it("GET /v1/scopes enumerates全量 counts without hard-cap (2026-12-14)", async () => {
    for (let i = 0; i < 10001; i++) {
      await memory.remember({
        scope: { type: "agent", id: "workbuddy" },
        kind: "note",
        content: `cap-regression scopes seed ${i} ${Math.random().toString(36).slice(2)}`,
        dedupe: false,
      });
    }
    const res = await apiFetch("/v1/scopes");
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.total, 10005); // 修前＝10000 静默截断
    const scopes = data.scopes as Array<Record<string, unknown>>;
    const wb = scopes.find((s) => s.scope === "agent:workbuddy");
    assert.equal(wb?.count, 10001);
  });

  it("GET /v1/memories?scope=user:dragon filters to that scope only", async () => {
    const res = await apiFetch("/v1/memories?scope=user:dragon&limit=50");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const memories = data.memories as Array<Record<string, unknown>>;
    assert.equal(memories.length, 1);
    assert.equal((memories[0]!.scope as Record<string, unknown>).id, "dragon");
  });

  it("GET /v1/governance?scope=all aggregates instead of emptying (2026-08-10)", async () => {
    // Seed a principle + a recallCount so governance has non-zero content.
    await memory.remember({
      scope: { type: "agent", id: "kunlunxiaozhi" },
      kind: "principle",
      content: "Distilled principle for governance snapshot test",
      metadata: { recallCount: 3, supports: [] },
    });
    const res = await apiFetch("/v1/governance?scope=all");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const stats = data.stats as Record<string, number>;
    assert.ok(stats.principleCount >= 1, "principles must be visible under scope=all");
    assert.ok(stats.totalRecallCount >= 3, "recall counts must be aggregated under scope=all");
  });

  it("GET /v1/events returns paginated events", async () => {
    const res = await apiFetch("/v1/events?limit=10");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const events = data.events as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(events));
    // We wrote 2 memories → 2 memory_written events
    assert.ok(events.length >= 2);
    assert.equal(events[0].type, "memory_written");
  });

  it("GET /v1/events filters by type", async () => {
    const res = await apiFetch("/v1/events?type=memory_deleted");
    const data = (await res.json()) as Record<string, unknown>;
    const events = data.events as unknown[];
    assert.equal(events.length, 0);
  });

  it("POST /v1/inspect/recall returns layered recall", async () => {
    const res = await apiFetch("/v1/inspect/recall", {
      method: "POST",
      body: JSON.stringify({ message: "What tech is used?" }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.ok("injectedContext" in data);
  });

  it("POST /v1/inspect/recall?view=shared can recall agent-scoped memories", async () => {
    const res = await apiFetch("/v1/inspect/recall?view=shared", {
      method: "POST",
      body: JSON.stringify({ message: "shared console visibility" }),
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    const hits = data.hits as Array<Record<string, unknown>>;
    assert.ok(hits.some((hit) => ((hit.record as Record<string, unknown>).scope as Record<string, unknown>).id === "kunlunxiaozhi"));
  });

  it("DELETE /v1/memories/:id?view=shared does not delete agent-scoped memories with a project key", async () => {
    const missing = await apiFetch(`/v1/memories/${agentMemoryId}`, { method: "DELETE" });
    assert.equal(missing.status, 404);

    const deleted = await apiFetch(`/v1/memories/${agentMemoryId}?view=shared`, { method: "DELETE" });
    assert.equal(deleted.status, 404);
    assert.ok(await memory.get(agentMemoryId));
  });

  it("PATCH /v1/memories/:id?view=shared does not update agent-scoped memories with a project key", async () => {
    const updated = await apiFetch(`/v1/memories/${agentMemoryId}?view=shared`, {
      method: "PATCH",
      body: JSON.stringify({ content: "Project key should not update this." }),
    });
    assert.equal(updated.status, 404);
    const record = await memory.get(agentMemoryId);
    assert.match(record?.content ?? "", /shared console visibility/);
  });

  it("GET /v1/agents/status returns local agent setup state", async () => {
    const res = await apiFetch("/v1/agents/status");
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(data.storagePath, join(agentHome, "memory.sqlite"));
    const agents = data.agents as Array<Record<string, unknown>>;
    assert.equal(agents.length, 3); // 2026-11-29 三宿主（+dsh）
    const wb = agents.find((agent) => agent.agent === "workbuddy");
    assert.ok(wb);
    assert.equal((wb.sessions as Record<string, unknown>).rootExists, false);
  });

  it("GET /console serves the console HTML", async () => {
    const res = await fetch(`${baseUrl}/console`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("LeafMem Console"));
    assert.ok(html.includes("记忆拓扑"));
  });

  it("GET /console/ also serves index.html", async () => {
    const res = await fetch(`${baseUrl}/console/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("LeafMem Console"));
  });

  // 2026-12-31 Phase 18 T0: /v1/graph mems projection contract (galaxy dust layer).
  it("GET /v1/graph returns mems projection anchored to returned nodes", async () => {
    const res = await apiFetch("/v1/graph?limit=400");
    assert.equal(res.status, 200);
    const d = (await res.json()) as {
      nodes: Array<{ id: string }>;
      edges: unknown[];
      mems: Array<{ entity_id: string; kind: string; importance: number; age_days: number }>;
      totalMemoryLinks: number;
    };
    assert.ok(Array.isArray(d.mems), "mems must be an array (empty ok, absent not)");
    const ids = new Set(d.nodes.map((n) => n.id));
    for (const m of d.mems) {
      assert.ok(ids.has(m.entity_id), "mems membership: only returned nodes");
      assert.ok(typeof m.kind === "string" && m.kind.length > 0);
      assert.ok(typeof m.importance === "number");
      assert.ok(Number.isInteger(m.age_days) && m.age_days >= 0, "age_days non-negative integer");
    }
    // per-entity cap 24 (payload bound)
    const per = new Map<string, number>();
    for (const m of d.mems) per.set(m.entity_id, (per.get(m.entity_id) ?? 0) + 1);
    for (const [, c] of per) assert.ok(c <= 24, "per-entity memory cap 24");
  });

  it("GET /v1/graph mems carry memory_id + summary for dust click-through (Phase 18b)", async () => {
    const res = await apiFetch("/v1/graph?limit=50");
    assert.equal(res.status, 200);
    const d = (await res.json()) as { mems: Array<{ memory_id?: string; summary?: string }> };
    if (d.mems.length) {
      for (const m of d.mems) {
        assert.ok(typeof m.memory_id === "string" && m.memory_id.length > 0, "memory_id required for drawer click-through");
        assert.ok(typeof m.summary === "string", "summary required for dust hover tooltip");
      }
    }
  });

  it("GET /v1/graph/relation-memories returns provenance rows for a real pair (Phase 18b)", async () => {
    const g = (await (await apiFetch("/v1/graph?limit=50")).json()) as {
      edges: Array<{ source_entity_id: string; target_entity_id: string; relation: string }>;
    };
    const pair = g.edges.find((e) => e.relation === "co_occurs");
    if (!pair) return; // empty db: nothing to trace
    const res = await apiFetch(`/v1/graph/relation-memories?a=${pair.source_entity_id}&b=${pair.target_entity_id}&relation=co_occurs`);
    assert.equal(res.status, 200);
    const d = (await res.json()) as { memories: Array<{ memory_id: string; content?: string }>; total: number };
    assert.ok(d.total > 0, "co_occurs edge must trace back to at least one memory");
    assert.ok(d.memories.every((m) => typeof m.memory_id === "string"));
    // reversed order must work for unordered co_occurs
    const rev = (await (await apiFetch(`/v1/graph/relation-memories?a=${pair.target_entity_id}&b=${pair.source_entity_id}&relation=co_occurs`)).json()) as { total: number };
    assert.equal(rev.total, d.total, "co_occurs is unordered");
    // missing params -> empty, not crash
    const bad = await apiFetch("/v1/graph/relation-memories?a=x");
    assert.equal(bad.status, 200);
    assert.equal(((await bad.json()) as { total: number }).total, 0);
  });

  // 2026-12-02 帮助文档信息架构回归（README 重排：动机层归编 1.8＋附录 A-D）：
  // ① console TOC 判据必须收 h3（level<=2 会让 1.8 等 22 个子节从目录静默消失）；
  // ② README 章节骨架断言（人群守卫≥25 个 h2/h3，防扫描面归零永真）。
  it("help doc: console TOC includes h3 and README chapter skeleton is numbered", async () => {
    const { readFile } = await import("node:fs/promises");
    const consoleHtml = await readFile("src/console/index.html", "utf8");
    assert.ok(consoleHtml.includes("if (level <= 3) toc +="), "console TOC 须收 h3（1.8 动机层等子节目录可见）");
    const readme = await readFile("README.md", "utf8");
    const heads = [...readme.matchAll(/^(#{2,3})\s+(.+)$/gm)];
    assert.ok(heads.length >= 25, `人群守卫：h2/h3 应≥25，实际 ${heads.length}`);
    const h2 = heads.filter((m) => m[1].length === 2).map((m) => m[2]);
    for (const need of ["一、系统介绍", "二、安装与升级", "三、使用说明", "四、基准测试",
                        "附录 A · 文档索引", "附录 B · 包入口", "附录 C · 能力边界", "附录 D · 许可"]) {
      assert.ok(h2.some((x) => x.includes(need)), `README 缺章节：${need}`);
    }
    assert.ok(heads.some((m) => m[1].length === 3 && m[2].includes("1.8 动机层")), "动机层须为系统介绍子节 1.8");
    assert.ok(!/^## .*动机层/m.test(readme), "动机层禁再以无编号 h2 追加章存在");
  });

  // 2026-12-02 动机层行为解释与重叠回归（小龙截图：惦记 ID 换行压正文、文档角标压代码）。
  it("purpose console: stable thought columns, doc-code label clearance, behavior explanation", async () => {
    const { readFile } = await import("node:fs/promises");
    const html = await readFile("src/console/index.html", "utf8");
    assert.ok(html.includes("class=\"p-id\""), "长 UUID 须用短码 span，完整值保留 title");
    assert.ok(html.includes(".p-id{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis"), "短码本身须裁剪，不能靠元素框判无重叠");
    assert.ok(html.includes("padding:28px 14px 12px"), "代码首行须避开右上角语言角标");
    for (const text of ["这些状态怎样影响小虾", "发生了一件事", "进入下一次行为", "用结果修正", "drives 不是情绪或人格强度"]) {
      assert.ok(html.includes(text), `缺行为解释：${text}`);
    }
    assert.ok(html.includes("const activeBeliefs = beliefs.filter(b => b.status !== 'retracted')"), "撤回判断不得作为人格展示");
    assert.ok(html.includes("b.status === 'consolidated'"), "状态枚举须与后端一致，不是不存在的 verified");
    const readme = await readFile("README.md", "utf8");
    assert.ok(readme.includes("不是情绪或人格强度"));
    assert.ok(readme.includes("建议卡片**而非自动行动"));
  });

  // 2026-12-03 动机层两表三轮回归（小龙：翻页整页闪刷 / 目标意图截断 / 加粗不一致）。
  it("purpose console: local pagination, full intent text, weight consistency with thoughts", async () => {
    const { readFile } = await import("node:fs/promises");
    const html = await readFile("src/console/index.html", "utf8");
    // ① 局部翻页：purposeGo 只重绘 tbody＋pager；pager 按钮禁接全局 renderPage
    assert.ok(html.includes("function purposeGo(key, page)"), "须有局部翻页函数 purposeGo");
    assert.ok(html.includes('id="purposeGoalsBody"') && html.includes('id="purposeThoughtsBody"'), "两表 tbody 须有局部重绘锚点");
    assert.ok(html.includes("onclick=\"purposeGo('${key}'"), "翻页按钮须走 purposeGo 而非 renderPage");
    assert.ok(html.includes("pagerHtml('goalsPage', gs.length)") && html.includes("pagerHtml('thoughtsPage', ts.length)"), "两表须各挂独立 pager");
    const pagerBlock = html.slice(html.indexOf("const pagerHtml"), html.indexOf("state.__purposePage"));
    assert.ok(pagerBlock.length > 100, "人群守卫：pagerHtml 段须真实存在");
    assert.ok(!pagerBlock.includes("renderPage()"), "动机层 pager 禁接全局 renderPage（整页闪刷回归）");
    // ② 全文显示：目标意图完整渲染，禁硬截断/两行钳制
    assert.ok(html.includes("esc(clean(g.intent || g.object))"), "目标列须渲染完整 intent");
    assert.ok(!html.includes("trunc(obj, 64)") && !html.includes("trunc(intent, 96)"), "禁恢复硬截断丢字");
    assert.ok(!html.includes(".p-clamp") && !html.includes("p-expandable"), "动机层禁恢复两行钳制/点击展开（小龙裁定直接全文；记忆浏览 .cell-preview 不在辖域）");
    // ③ 字重一致：目标正文与惦记同字重（CRAP 重复），禁 600 强调残留
    assert.ok(!/\.p-goal-obj\{[^}]*font-weight/.test(html), "目标正文禁加粗——与惦记同类同构");
    // dist 与 src 同步（服务读 dist，改 src 不同步＝假生效）
    const dist = await readFile("dist/console/index.html", "utf8");
    assert.equal(dist, html, "dist/console 须与 src 同步，否则线上仍是旧页");
  });
});
