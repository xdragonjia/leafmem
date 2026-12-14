import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestContext } from "./server.js";
import { json, readBody } from "./server.js";
import { memoryContextFromQuery, mergeBodyContext } from "./scope-context.js";
import { openSqliteDatabase } from "../system/sqlite.js";
import { readFileSync, existsSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

/**
 * Routes for the Console control plane:
 * GET  /v1/stats         — dashboard overview
 * GET  /v1/governance    — governance snapshot (profile/principles/recall/entity stats)
 * GET  /v1/events        — paginated event log
 * POST /v1/inspect/recall — full recall inspection with layers
 */
export async function handleConsoleRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RequestContext,
  path: string,
  url: URL,
): Promise<void> {
  // GET /v1/docs (2026-08-09): serve the README markdown for the console
  // "帮助文档" page. Resolved relative to this file so it works both from
  // src/http (dev) and dist/http (npm package).
  if (path === "/v1/docs" && req.method === "GET") {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const readme = readFileSync(join(here, "..", "..", "README.md"), "utf8");
      json(res, 200, { markdown: readme });
    } catch {
      json(res, 200, { markdown: "# LeafMem\n\n帮助文档暂不可用。" });
    }
    return;
  }

  // GET /v1/thinking/flow (2026-12-13): 主动思考可见性页数据通道。
  // 读 DSH soul 插件的 tick trace（~/.leafmem/soul-tick.jsonl）与投递队列
  // （~/.leafmem/soul-delivery.jsonl），装配「本轮思考流 + 节奏 + 投递队列 + 指标」。
  // 只读、活源、诚实空态：文件不存在＝副脑未运转，返回 running:false 而非假数据。
  if (path === "/v1/thinking/flow" && req.method === "GET") {
    const home = homedir();
    const tickFile = join(home, ".leafmem", "soul-tick.jsonl");
    const deliveryFile = join(home, ".leafmem", "soul-delivery.jsonl");
    // 隐患3修（评审）：尾部偏移读末 256KB，禁全量 readFileSync（tick 年增 ~87MB，
    // 工作台每次 system_view 也打此口）。256KB ≈ 50 行 tick，足够 tail 200 内的日聚合；
    // 首行可能截断→JSON.parse 失败自然跳过（坏行容错）。
    // B修（追问实证：360KB 负例静默少计 18 轮）：返回 rows＋truncated/windowBytes，
    // size>win 时如实下发截断标志，前端标注统计窗口口径（禁静默少计）。
    const readJsonl = (p: string, tail: number): { rows: any[]; truncated: boolean; windowBytes: number } => {
      if (!existsSync(p)) return { rows: [], truncated: false, windowBytes: 0 };
      try {
        const fd = openSync(p, "r");
        try {
          const size = fstatSync(fd).size;
          const win = Math.min(size, 256 * 1024);
          const buf = Buffer.alloc(win);
          readSync(fd, buf, 0, win, size - win);
          const lines = buf.toString("utf8").split("\n").filter(Boolean);
          const out: any[] = [];
          for (const l of lines.slice(-tail)) { try { out.push(JSON.parse(l)); } catch { /* 坏行/截断首行跳过 */ } }
          return { rows: out, truncated: size > win || lines.length > tail, windowBytes: win };
        } finally { closeSync(fd); }
      } catch { return { rows: [], truncated: false, windowBytes: 0 }; }
    };
    const tickRes = readJsonl(tickFile, 200);
    const ticks = tickRes.rows;
    const delivery = readJsonl(deliveryFile, 200).rows;
    const now = Date.now();
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const todayTicks = ticks.filter((t) => (t.atMs ?? 0) >= dayStart.getTime());
    const selectedIds = new Set<string>();
    let rotations = 0, deepens = 0, errors = 0, skipped = 0;
    for (const t of todayTicks) {
      if (t.outcome === "error") errors++;
      if (t.outcome === "skipped") skipped++;
      if (t.selected?.id) selectedIds.add(t.selected.id);
      if (t.rotation?.reason === "saturated_rotate") rotations++;
      if (t.rotation?.reason === "deepen") deepens++;
    }
    const last = ticks[ticks.length - 1] ?? null;
    // 节奏：近24h按2h聚合（12柱），换向/深化轮标记
    const buckets: { total: number; rotate: number; deepen: number }[] =
      Array.from({ length: 12 }, () => ({ total: 0, rotate: 0, deepen: 0 }));
    for (const t of ticks) {
      const age = now - (t.atMs ?? 0);
      if (age < 0 || age > 24 * 3600 * 1000) continue;
      const bi = Math.min(11, Math.floor((24 * 3600 * 1000 - age) / (2 * 3600 * 1000)));
      buckets[bi].total++;
      if (t.rotation?.reason === "saturated_rotate") buckets[bi].rotate++;
      if (t.rotation?.reason === "deepen") buckets[bi].deepen++;
    }
    const pending = delivery.filter((d) => !d.consumed);
    json(res, 200, {
      running: !!last && (now - (last.atMs ?? 0)) < 40 * 60 * 1000,
      lastTickAt: last?.at ?? null,
      serverNow: now,
      traceTruncated: tickRes.truncated,
      traceWindowBytes: tickRes.windowBytes,
      metrics: {
        todayRounds: todayTicks.length,
        selectedCount: selectedIds.size,
        rotations, deepens, errors, skipped,
        pendingDelivery: pending.length,
        candidateCount: last?.candidateCount ?? 0,
      },
      lastFlow: last ? {
        at: last.at,
        materials: (last.materials ?? []).map((m: any) => ({ id: m.id, need: m.need, motivation: m.motivation })),
        candidateCount: last.candidateCount ?? 0,
        selected: last.selected ?? null,
        rotation: last.rotation ?? null,
        authorization: last.authorization ?? null,
        deliveryReason: last.deliveryReason ?? null,
        outcome: last.outcome,
      } : null,
      rhythm: buckets,
      rhythmMax: Math.max(1, ...buckets.map((b) => b.total)),
      deliveryTotal: delivery.length,
      delivery: delivery.slice(-60).reverse().map((d) => ({
        key: d.key, goalId: d.goalId, domain: d.domain,
        intent: String(d.intent ?? "").slice(0, 160),
        consumed: !!d.consumed, status: d.status ?? (d.consumed ? "consumed" : "pending"),
        at: d.at, backfill: !!d.backfill,
      })),
    });
    return;
  }

  // GET /v1/scopes (2026-08-10): enumerate distinct scopes that actually have
  // content, so the console scope selector can be dynamic instead of hardcoded.
  if (path === "/v1/scopes" && req.method === "GET") {
    // 🔴 2026-12-14 硬上限截断根治：10_000 截断使 scope 计数在库超万条后失真
    // （小龙截图抓仪表盘钉死 10000）。0＝不限，全量枚举（与 governance 同口径）。
    const records = await ctx.platform.listAllMemories(0);
    const counts = new Map<string, number>();
    for (const record of records) {
      const key = `${record.scope.type}:${record.scope.id}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const scopes = [...counts.entries()]
      .map(([scope, count]) => {
        const [type, ...idParts] = scope.split(":");
        return { type, id: idParts.join(":"), scope, count };
      })
      .sort((a, b) => b.count - a.count);
    json(res, 200, { scopes, total: records.length });
    return;
  }

  // GET /v1/stats
  if (path === "/v1/stats" && req.method === "GET") {
    // 🔴 2026-12-14 硬上限截断根治：原 limit 10_000 后以 memories.length 当总数，
    // 库超万条后「记忆总数」与 kind/source 分布永久钉死 10000（静默截断）。
    // 聚合须全量（不传 limit＝不限），与 /v1/governance 全量聚合同口径。
    const memories = await ctx.platform.listMemories({
      context: memoryContextFromQuery(ctx.projectId, url),
    });

    // Aggregate by kind
    const kindCounts: Record<string, number> = {};
    const scopeCounts: Record<string, number> = {};
    const sourceCounts: Record<string, number> = {};
    let newest: string | null = null;
    let oldest: string | null = null;

    for (const record of memories) {
      kindCounts[record.kind] = (kindCounts[record.kind] ?? 0) + 1;
      const scopeKey = `${record.scope.type}:${record.scope.id}`;
      scopeCounts[scopeKey] = (scopeCounts[scopeKey] ?? 0) + 1;
      sourceCounts[record.source] = (sourceCounts[record.source] ?? 0) + 1;

      if (!newest || record.updatedAt > newest) newest = record.updatedAt;
      if (!oldest || record.createdAt < oldest) oldest = record.createdAt;
    }

    // Cheap operational extras (2026-08-08): task-context rows and active
    // documents live in the same SQLite file; read counts directly.
    let taskCount = 0, activeDocCount = 0;
    try {
      if (ctx.agents?.storagePath) {
        using db = openSqliteDatabase(ctx.agents.storagePath);
        taskCount = Number(
          (db.prepare("SELECT COUNT(*) AS c FROM task_context").get() as { c?: number } | undefined)?.c ?? 0,
        );
        activeDocCount = Number(
          (db.prepare("SELECT COUNT(*) AS c FROM active_documents").get() as { c?: number } | undefined)?.c ?? 0,
        );
      }
    } catch { /* counts are best-effort */ }
    json(res, 200, {
      totalMemories: memories.length,
      kinds: kindCounts,
      scopes: scopeCounts,
      sources: sourceCounts,
      newestMemory: newest,
      oldestMemory: oldest,
      recentEvents: (ctx.events?.recent({ limit: 10 }).events ?? []).length,
      taskCount,
      activeDocCount,
    });
    return;
  }

  // GET /v1/governance (Console Plan-A, 2026-08-07): read-only snapshot of
  // profile / distilled principles / recall usage / entity stats.
  if (path === "/v1/governance" && req.method === "GET") {
    const snapshot = await ctx.platform.getGovernanceSnapshot({
      context: memoryContextFromQuery(ctx.projectId, url),
    });
    json(res, 200, snapshot);
    return;
  }

  // DELETE /v1/tasks?id= (2026-08-12): console surfaces task removal to the
  // data owner (two-step confirm on the client). Cascade relies on the FK
  // ON DELETE CASCADE definitions + foreign_keys pragma in openSqliteDatabase.
  if (path === "/v1/tasks" && req.method === "DELETE") {
    const id = url.searchParams.get("id") ?? "";
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath || !id) {
        json(res, 200, { deleted: false });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      db.prepare("DELETE FROM task_context WHERE task_id = ?").run(id);
      json(res, 200, { deleted: true });
    } catch {
      json(res, 200, { deleted: false });
    }
    return;
  }

  // GET /v1/tasks (2026-08-09): paginated task_context listing. Tasks are the
  // agent's working state (transcript + rolling summary), distinct from memory
  // records; the console tasks page is their landing.
  if (path === "/v1/tasks" && req.method === "GET") {
    const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "50", 10), 200);
    const offset = Math.max(parseInt(url.searchParams.get("offset") ?? "0", 10), 0);
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath) {
        json(res, 200, { tasks: [], total: 0 });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      const total = Number(
        (db.prepare("SELECT COUNT(*) AS c FROM task_context").get() as { c?: number } | undefined)?.c ?? 0,
      );
      // 2026-08-12: include rolling_summary (SessionStart warm-up injection and
      // the console task list both need it; summary lives in task_context_state).
      const tasks = db
        .prepare(
          `SELECT t.task_id, t.scope_type, t.scope_id, t.title, t.status, t.created_at, t.updated_at,
                  s.rolling_summary
           FROM task_context t
           LEFT JOIN task_context_state s ON s.task_id = t.task_id
           ORDER BY t.updated_at DESC
           LIMIT ? OFFSET ?`,
        )
        .all(limit, offset) as Array<Record<string, unknown>>;
      json(res, 200, { tasks, total });
    } catch {
      json(res, 200, { tasks: [], total: 0 });
    }
    return;
  }

  // GET /v1/tasks/detail?id= — task working state: meta + rolling summary +
  // transcript entries (task_context_state / task_context_entries).
  if (path === "/v1/tasks/detail" && req.method === "GET") {
    const id = url.searchParams.get("id") ?? "";
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath || !id) {
        json(res, 200, { task: null, rollingSummary: "", entries: [] });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      const task = db
        .prepare(
          `SELECT task_id, scope_type, scope_id, title, status, created_at, updated_at
           FROM task_context WHERE task_id = ?`,
        )
        .get(id) as Record<string, unknown> | undefined;
      const state = db
        .prepare("SELECT rolling_summary FROM task_context_state WHERE task_id = ?")
        .get(id) as { rolling_summary?: string } | undefined;
      const entries = db
        .prepare(
          `SELECT sequence, role, content, summary, created_at
           FROM task_context_entries WHERE task_id = ?
           ORDER BY sequence ASC LIMIT 100`,
        )
        .all(id) as Array<Record<string, unknown>>;
      json(res, 200, { task: task ?? null, rollingSummary: state?.rolling_summary ?? "", entries });
    } catch {
      json(res, 200, { task: null, rollingSummary: "", entries: [] });
    }
    return;
  }

  // GET /v1/events (enhanced with pagination & type filter)
  // GET /v1/graph (2026-08-08): lightweight entity knowledge-graph payload.
  // Nodes = entities, edges = entity_relations. No external graph DB needed:
  // the SQLite tables already hold a small graph (tens of nodes), rendered
  // client-side with a canvas force layout.
  if (path === "/v1/graph" && req.method === "GET") {
    const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "300", 10), 800);
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath) {
        json(res, 200, { nodes: [], edges: [] });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      const nodes = db
        .prepare(
          `SELECT e.id, e.name, e.kind,
                  (SELECT COUNT(*) FROM entity_links l WHERE l.entity_id = e.id) AS link_count
           FROM entities e
           ORDER BY link_count DESC
           LIMIT ?`,
        )
        .all(limit) as Array<Record<string, unknown>>;
      const ids = new Set(nodes.map((n) => String(n.id)));
      // 2026-09-03: aggregate per-memory relation rows into one edge per entity
      // pair (weight = co-occurrence count). Raw rows made the force graph a
      // hairball (2707 rows vs 712 real pairs) and inflated node degrees that
      // drive edge widths.
      const edges = (
        db
          .prepare(
            `SELECT source_entity_id, target_entity_id, relation,
                    COUNT(*) AS weight, MAX(confidence) AS confidence
             FROM entity_relations
             GROUP BY source_entity_id, target_entity_id, relation`,
          )
          .all() as Array<Record<string, unknown>>
      ).filter(
        (e) => ids.has(String(e.source_entity_id)) && ids.has(String(e.target_entity_id)),
      );
      let totalMemoryLinks = 0;
      try {
        using db2 = openSqliteDatabase(storagePath);
        totalMemoryLinks = Number(
          (db2.prepare("SELECT COUNT(*) AS c FROM entity_links").get() as { c?: number } | undefined)?.c ?? 0,
        );
      } catch { /* best-effort */ }
      json(res, 200, { nodes, edges, totalMemoryLinks });
    } catch {
      json(res, 200, { nodes: [], edges: [], totalMemoryLinks: 0 });
    }
    return;
  }

  // GET /v1/graph/entity?id= — entity detail: linked memories + relations.
  if (path === "/v1/graph/entity" && req.method === "GET") {
    const id = url.searchParams.get("id") ?? "";
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath || !id) {
        json(res, 200, { entity: null, memories: [], relations: [] });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      const entity = db
        .prepare("SELECT id, name, kind, aliases_json FROM entities WHERE id = ?")
        .get(id) as Record<string, unknown> | undefined;
      const memories = db
        .prepare(
          `SELECT l.relation, l.confidence, m.id AS memory_id, m.content, m.kind AS memory_kind
           FROM entity_links l
           LEFT JOIN memory_items m ON m.id = l.memory_id
           WHERE l.entity_id = ?
           ORDER BY l.confidence DESC
           LIMIT 60`,
        )
        .all(id) as Array<Record<string, unknown>>;
      // 2026-09-03: aggregate per-memory relation rows by the other entity —
      // raw rows rendered as endless "co_occurs claude / co_occurs git …"
      // duplicates in the detail panel (they were per-memory, not true dups).
      const relations = db
        .prepare(
          `SELECT r.relation, e.id AS other_id, e.name AS other_name, e.kind AS other_kind,
                  CASE WHEN r.source_entity_id = ? THEN 'out' ELSE 'in' END AS dir,
                  COUNT(*) AS co_count, MAX(r.confidence) AS confidence
           FROM entity_relations r
           JOIN entities e ON e.id = CASE WHEN r.source_entity_id = ? THEN r.target_entity_id ELSE r.source_entity_id END
           WHERE r.source_entity_id = ? OR r.target_entity_id = ?
           GROUP BY other_id, r.relation, dir
           ORDER BY co_count DESC, confidence DESC
           LIMIT 60`,
        )
        .all(id, id, id, id) as Array<Record<string, unknown>>;
      json(res, 200, { entity: entity ?? null, memories, relations });
    } catch {
      json(res, 200, { entity: null, memories: [], relations: [] });
    }
    return;
  }

  if (path === "/v1/events" && req.method === "GET") {
    const limit = parseInt(url.searchParams.get("limit") ?? "50", 10);
    const offset = parseInt(url.searchParams.get("offset") ?? "0", 10);
    const type = url.searchParams.get("type") ?? undefined;
    const result = ctx.events?.recent({
      limit: Math.min(limit, 200),
      offset,
      type: type as any,
    }) ?? { events: [], total: 0 };
    json(res, 200, { events: result.events, total: result.total });
    return;
  }

  // POST /v1/inspect/recall
  if (path === "/v1/inspect/recall" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    const context = mergeBodyContext(memoryContextFromQuery(ctx.projectId, url), body.context);

    const result = await ctx.platform.inspectRecall({
      context,
      message: (body.message as string) ?? "",
      recentMessages: body.recentMessages as string[] | undefined,
      toolContext: body.toolContext as string | undefined,
      maxChars: body.maxChars as number | undefined,
      inspect: true,
    });

    json(res, 200, result);
    return;
  }

  json(res, 404, { error: "Not found" });
}
