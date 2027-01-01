import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestContext } from "./server.js";
import { json, readBody } from "./server.js";
import { memoryContextFromQuery, mergeBodyContext } from "./scope-context.js";
import { openSqliteDatabase } from "../system/sqlite.js";
import { readFileSync, existsSync, openSync, fstatSync, readSync, closeSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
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
    // B304 任务4④（M5）：节奏图双源合并——selected 轮以 selection-index 为准
    //（每轮一行 <200B，引擎时钟，24h 无截断；trace 256KB 尾窗在高频日会少计），
    // skipped/error（第三态「跑了未产出」）与 rotation 标记从 trace 尾窗补充。
    // 🔴 不改 selection-index 写入语义（seq 是引擎席位时钟，补记全轮会改席位）。
    const indexFile = join(home, ".leafmem", "soul-selection-index.jsonl");
    const idxRes = readJsonl(indexFile, 2000); // ~200B/行，2000 行 ≈ 40 天，覆盖 24h 绰余
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const todayTicks = ticks.filter((t) => (t.atMs ?? 0) >= dayStart.getTime());
    const todayIdx = idxRes.rows.filter((r) => (r.atMs ?? 0) >= dayStart.getTime());
    const selectedIds = new Set<string>();
    let rotations = 0, deepens = 0, errors = 0, skipped = 0;
    for (const t of todayTicks) {
      if (t.outcome === "error") errors++;
      if (t.outcome === "skipped") skipped++;
      if (t.rotation?.reason === "saturated_rotate") rotations++;
      if (t.rotation?.reason === "deepen") deepens++;
    }
    for (const r of todayIdx) { if (r.id) selectedIds.add(r.id); }
    // 今日轮次＝selected（index 全量）＋skipped/error（trace 尾窗）；index 不可读时降级 trace selected
    const todaySelected = todayIdx.length || todayTicks.filter((t) => t.outcome === "selected").length;
    const last = ticks[ticks.length - 1] ?? null;
    // 节奏：近24h按2h聚合（12柱）。selected 计 index；ran_no_output＝trace skipped/error；
    // rotate/deepen 标记按 atMs join trace（两源时钟同源已实证对齐）。
    const buckets: { total: number; rotate: number; deepen: number; ranNoOutput: number }[] =
      Array.from({ length: 12 }, () => ({ total: 0, rotate: 0, deepen: 0, ranNoOutput: 0 }));
    const bucketOf = (ms: number): number | null => {
      const age = now - ms;
      if (age < 0 || age > 24 * 3600 * 1000) return null;
      return Math.min(11, Math.floor((24 * 3600 * 1000 - age) / (2 * 3600 * 1000)));
    };
    const idxAvailable = idxRes.rows.length > 0;
    for (const r of idxRes.rows) {
      const bi = bucketOf(r.atMs ?? 0);
      if (bi !== null) buckets[bi].total++;
    }
    const traceRot = new Map<number, any>();
    for (const t of ticks) { if (t.rotation?.reason) traceRot.set(t.atMs ?? 0, t.rotation); }
    for (const t of ticks) {
      const bi = bucketOf(t.atMs ?? 0);
      if (bi === null) continue;
      if (!idxAvailable && t.outcome === "selected") buckets[bi].total++; // 降级：index 缺失回退 trace
      if (t.outcome === "skipped" || t.outcome === "error") buckets[bi].ranNoOutput++;
      if (t.rotation?.reason === "saturated_rotate") buckets[bi].rotate++;
      if (t.rotation?.reason === "deepen") buckets[bi].deepen++;
    }
    // B314 连带（12-21）：排队待用 KPI 与插件 pendingDeliveryGoals 完全同口径——
    // ①killed 终态＝已否决非在途；②7 天窗（晨间读侧同窗，超窗条目永不被消费，
    // 计入＝KPI 虚高）；③intent 空＝晨间永跳过；④按 goalId 去重（同 goal 跨日重投
    // 只算一个在途）。原 !consumed 裸过滤三处口径漂移（12-21 实证 14 vs 真 12）。
    const pendingCutoff = now - 7 * 24 * 3600 * 1000;
    // 🔴 B321 修（2026-12-22 小龙截图抓出 16 vs 真 7）：append-tombstone 后同 goal 有
    // 「原始未消费行＋tombstone」多行——裸 !consumed 过滤物理行会把已结算 goal 的原始行
    // 重复计入（KPI 虚高）。须与插件 pendingDeliveryGoals 完全同口径：**先归并 per-goal
    // 最新 atMs 行，再判 consumed/killed**（index.mjs:220-234 同款）。
    const latestByGoal = new Map<string, any>();
    for (const d of delivery) {
      if (!d.goalId) continue;
      const prev = latestByGoal.get(d.goalId);
      if (!prev || (d.atMs ?? 0) >= (prev.atMs ?? 0)) latestByGoal.set(d.goalId, d);
    }
    const pendingGoalIds = new Set(
      [...latestByGoal.values()]
        .filter((d) => d.consumed !== true && d.status !== "killed"
          && String(d.intent ?? "").trim() && (d.atMs ?? 0) > pendingCutoff)
        .map((d) => d.goalId),
    );
    const pending = { length: pendingGoalIds.size };
    // B304 任务4⑤：认识产出段——读 learning thinking 手账（all 判据与 is_thinking_journal 同口径）
    // ＋wiki/understanding sidecar verification 状态。只读活源，诚实空态（当前仅 1 测试件）。
    const insights = (() => {
      const out: any[] = [];
      try {
        const jRoot = join(home, ".leafbrain", "learning", "journals");
        for (const dir of readdirSync(jRoot)) {
          if (!dir.startsWith("learn-")) continue;
          const cur = join(jRoot, dir, "current.json");
          if (!existsSync(cur)) continue;
          try {
            const d = JSON.parse(readFileSync(cur, "utf8"));
            const data = d?.data ?? {};
            // 与 is_thinking_journal 严格同口径：先滤非 dict 再 all（混入字符串源不整本误判）
            const src = (Array.isArray(data.sources) ? data.sources : []).filter((s: any) => s && typeof s === "object");
            if (!src.length || !src.every((s: any) => s.kind === "thinking")) continue;
            const jid = d.id ?? dir;
            // sidecar verification（单一真值）：wiki/understanding/<sha256(domain)[:16]>.json
            // note 匹配＝provenance 含 jid（真实 schema 实证 12-20）
            let verification = "unverified";
            const dom = data.domain ?? "";
            if (dom) {
              const sp = join(home, ".leafbrain", "wiki", "understanding",
                createHash("sha256").update(dom).digest("hex").slice(0, 16) + ".json");
              if (existsSync(sp)) {
                try {
                  const sd = JSON.parse(readFileSync(sp, "utf8"));
                  const note = (sd.thinking_notes ?? []).find((n: any) =>
                    Array.isArray(n.provenance) && n.provenance.includes(jid));
                  if (note?.verification) verification = note.verification;
                } catch { /* sidecar 坏文件按 unverified */ }
              }
            }
            out.push({
              jid, domain: dom,
              revision: (() => {
                // 句界截断（用户视角：半句截在词中间不可读）——200 字内找最后句读，
                // 找不到则 200 字＋省略号明示未完
                const s = String(data.revision ?? "");
                if (s.length <= 200) return s;
                const cut = s.slice(0, 200);
                const m = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("；"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
                return m > 60 ? cut.slice(0, m + 1) : cut + "…";
              })(),
              at: d.created ?? null,
              verification,
            });
          } catch { /* 坏手账跳过 */ }
        }
      } catch { /* learning 根不存在＝诚实空态 */ }
      out.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")));
      const weekAgo = now - 7 * 24 * 3600 * 1000;
      const inWeek = out.filter((x) => x.at && Date.parse(x.at) >= weekAgo);
      const cnt = (v: string, arr: any[]) => arr.filter((x) => x.verification === v).length;
      // 连续零 insight 天数（自最近一条起算；全无则 null＝从未产出，供给检查承载在晨间脚本）
      let zeroStreakDays: number | null = null;
      if (out.length && out[0].at) {
        zeroStreakDays = Math.floor((now - Date.parse(out[0].at)) / (24 * 3600 * 1000));
      }
      return {
        weekTotal: inWeek.length,
        weekConfirmed: cnt("confirmed", inWeek),
        weekRefuted: cnt("refuted", inWeek) + cnt("demoted", inWeek),
        weekObserving: inWeek.length - cnt("confirmed", inWeek) - cnt("refuted", inWeek) - cnt("demoted", inWeek),
        total: out.length,
        recent: out.slice(0, 3),
        zeroStreakDays,
      };
    })();
    json(res, 200, {
      running: !!last && (now - (last.atMs ?? 0)) < 40 * 60 * 1000,
      lastTickAt: last?.at ?? null,
      serverNow: now,
      traceTruncated: tickRes.truncated,
      traceWindowBytes: tickRes.windowBytes,
      rhythmSource: idxAvailable ? "selection-index" : "trace-fallback",
      metrics: {
        todayRounds: todaySelected + skipped + errors,
        todaySelected,
        selectedCount: selectedIds.size,
        rotations, deepens, errors, skipped,
        pendingDelivery: pending.length,
        candidateCount: last?.candidateCount ?? 0,
      },
      insights,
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
      // B304 任务4⑤：素材供给数并列（reflect-materials 脚本产物，任务1 落地后生效；
      // 文件不存在＝反思步未接线，诚实 null 区分「0 insight∧素材>0」与「0 insight∧素材=0」）
      supply: (() => {
        try {
          const sp = join(home, ".leafmem", "reflect-materials.json");
          if (!existsSync(sp)) return null;
          const s = JSON.parse(readFileSync(sp, "utf8"));
          return {
            generatedAt: s.generatedAt ?? null,
            itemCount: s.itemCount ?? (Array.isArray(s.items) ? s.items.length : 0),
            freshCount: s.freshCount ?? 0,
            staleCount: s.staleCount ?? 0,
            supplyCheckDue: !!s.supplyCheckDue,
          };
        } catch { return null; }
      })(),
      deliveryTotal: delivery.length,
      // 🔴 B321 修：列表按 key 归并最新态（tombstone 覆盖原始行），防同 goal 双行误导
      delivery: (() => {
        const byKey = new Map<string, any>();
        for (const d of delivery) {
          const k = d.key ?? d.goalId;
          if (!k) continue;
          const prev = byKey.get(k);
          if (!prev || (d.atMs ?? 0) >= (prev.atMs ?? 0)) byKey.set(k, d);
        }
        return [...byKey.values()].sort((a, b) => (b.atMs ?? 0) - (a.atMs ?? 0)).slice(0, 60);
      })().map((d) => ({
        key: d.key, goalId: d.goalId, domain: d.domain,
        intent: String(d.intent ?? "").slice(0, 160),
        consumed: !!d.consumed, status: d.status ?? (d.consumed ? "consumed" : "pending"),
        consumedBy: d.consumed_by ?? null,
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
      // 2026-12-31 Phase 18 T0: per-entity memory projection for the dark-mode
      // galaxy view (dust layer). Top-24 memories per returned entity by
      // importance/recency keeps the payload bounded (~7k rows at limit=400).
      // age_days drives dust orbit radius; importance drives dust brightness.
      let mems: Array<Record<string, unknown>> = [];
      try {
        mems = db
          .prepare(
            `WITH ranked AS (
               SELECT l.entity_id, m.id AS memory_id, m.kind, m.importance,
                      substr(coalesce(m.summary, m.content), 1, 120) AS summary,
                      CAST(julianday('now') - julianday(m.created_at) AS INTEGER) AS age_days,
                      ROW_NUMBER() OVER (
                        PARTITION BY l.entity_id
                        ORDER BY m.importance DESC, m.created_at DESC
                      ) AS rn
               FROM entity_links l
               JOIN memory_items m ON m.id = l.memory_id
               WHERE l.entity_id IN (SELECT id FROM entities ORDER BY
                 (SELECT COUNT(*) FROM entity_links x WHERE x.entity_id = entities.id) DESC LIMIT ?)
             )
             SELECT entity_id, memory_id, kind, importance, summary, MAX(age_days, 0) AS age_days
             FROM ranked WHERE rn <= 24`,
          )
          .all(limit) as Array<Record<string, unknown>>;
        // Same membership contract as edges: only memories anchored to returned nodes.
        mems = mems.filter((m) => ids.has(String(m.entity_id)));
      } catch { /* best-effort: galaxy degrades to no-dust mode */ }
      json(res, 200, { nodes, edges, mems, totalMemoryLinks });
    } catch {
      json(res, 200, { nodes: [], edges: [], mems: [], totalMemoryLinks: 0 });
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

  // GET /v1/graph/relation-memories?a=<entityId>&b=<entityId>&relation=<rel>
  // Phase 18b: 关系溯源——两实体在某关系下的全部出处记忆（详情面板 ×N 点击展开）。
  // co_occurs 按无序对匹配（共现无方向语义）；语义关系带方向（source→target）。
  if (path === "/v1/graph/relation-memories" && req.method === "GET") {
    const a = url.searchParams.get("a") ?? "";
    const b = url.searchParams.get("b") ?? "";
    const rel = url.searchParams.get("relation") ?? "";
    try {
      const storagePath = ctx.agents?.storagePath;
      if (!storagePath || !a || !b || !rel) {
        json(res, 200, { memories: [], total: 0 });
        return;
      }
      using db = openSqliteDatabase(storagePath);
      const unordered = rel === "co_occurs";
      const rows = db
        .prepare(
          `SELECT r.memory_id, r.confidence, r.evidence, r.created_at AS linked_at,
                  CASE WHEN r.source_entity_id = ? THEN 'out' ELSE 'in' END AS dir,
                  m.content, m.summary, m.kind AS memory_kind, m.importance,
                  m.created_at AS memory_created_at
           FROM entity_relations r
           LEFT JOIN memory_items m ON m.id = r.memory_id
           WHERE r.relation = ? AND (${unordered
             ? "(r.source_entity_id = ? AND r.target_entity_id = ?) OR (r.source_entity_id = ? AND r.target_entity_id = ?)"
             : "r.source_entity_id = ? AND r.target_entity_id = ?"})
           ORDER BY m.importance DESC, r.created_at DESC
           LIMIT 40`,
        )
        .all(...(unordered ? [a, rel, a, b, b, a] : [a, rel, a, b])) as Array<Record<string, unknown>>;
      json(res, 200, { memories: rows, total: rows.length });
    } catch {
      json(res, 200, { memories: [], total: 0 });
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
