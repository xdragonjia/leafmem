import type { DatabaseSync } from "node:sqlite";
import { parseEventAnchor, eventIdFromAnchor, type EventAnchor } from "./anchor.js";

export interface EventFragment {
  memoryId: string;
  seq: number;
  createdAt: string;
}

export interface MemoryEvent {
  id: string;
  eventDate: string;
  title: string;
  anchorKey: string;
  summary?: string;
  outcome?: string;
  lastSummarizedAt?: string;
  lastSummarizedFragAt?: string;
  createdAt: string;
  updatedAt: string;
  fragmentCount: number;
}

/**
 * 事件层存储（2026-12-04，B117）。
 *
 * 职责：把分片写入的同源经历缝回「同一事件」。零 LLM——锚来自正文结构。
 * 召回时命中任一片 → 取事件卡（摘要＋兄弟 id 索引），不塞全文
 * （实测最大簇 38 片合计 47,223 字符，注入预算仅 4,000）。
 */
export class SqliteEventStore {
  constructor(private readonly db: DatabaseSync) {}

  /** 幂等挂接：解析锚 → upsert 事件 → 挂片段。返回事件 id（无锚返回 null）。 */
  attach(input: { memoryId: string; summary?: string | null; content?: string | null; createdAt?: string }): string | null {
    const anchor = parseEventAnchor(input.summary, input.content);
    if (!anchor) return null;
    const now = new Date().toISOString();
    const id = eventIdFromAnchor(anchor.anchorKey);
    this.db
      .prepare(
        "INSERT INTO memory_events (id, event_date, title, anchor_key, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
      )
      .run(id, anchor.date, anchor.title, anchor.anchorKey, now, now);
    // 🔴 2026-12-29 B363 幂等修：已存在的片段保留原 seq，禁 nextSeq 覆写。
    // 旧行为＝无分片号者每次 attach 都取 MAX(seq)+1 并 ON CONFLICT 覆写 ⇒
    // backfill 每重跑一次全库 seq 膨胀一轮（实测 44 片簇 MAX 冲到 760），
    // 下游 relations 的 packFor hash 含 seq ⇒ 每日 ~140 簇被误判「内容变了」
    // 重抽 LLM（20-30min），且 05:46/06:28 两次 backfill 后 hash 再漂移 ⇒ 永不收敛。
    // 修法：先查既有行，存在即原样返回（seq/created_at 都不动）；仅新片段分配 seq。
    const existing = this.db
      .prepare("SELECT seq FROM memory_event_fragments WHERE event_id = ? AND memory_id = ?")
      .get(id, input.memoryId) as { seq: number } | undefined;
    if (existing) return id;
    // seq 优先业务序（标题分片号），无分片号才退入库序
    const seq = anchor.fragmentNum ?? this.nextSeq(id);
    this.db
      .prepare(
        "INSERT INTO memory_event_fragments (event_id, memory_id, seq, created_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(event_id, memory_id) DO NOTHING",
      )
      .run(id, input.memoryId, seq, input.createdAt ?? now);
    return id;
  }

  private nextSeq(eventId: string): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM memory_event_fragments WHERE event_id = ?")
      .get(eventId) as { n: number };
    return row.n;
  }

  /** 记忆脱离事件（update 改锚 / forget）；空簇即时清理防孤儿。 */
  detach(memoryId: string): void {
    const rows = this.db
      .prepare("SELECT event_id FROM memory_event_fragments WHERE memory_id = ?")
      .all(memoryId) as Array<{ event_id: string }>;
    this.db.prepare("DELETE FROM memory_event_fragments WHERE memory_id = ?").run(memoryId);
    for (const { event_id } of rows) this.pruneIfEmpty(event_id);
  }

  private pruneIfEmpty(eventId: string): void {
    const { c } = this.db
      .prepare("SELECT COUNT(*) AS c FROM memory_event_fragments WHERE event_id = ?")
      .get(eventId) as { c: number };
    if (c === 0) this.db.prepare("DELETE FROM memory_events WHERE id = ?").run(eventId);
  }

  /** 取某记忆所属事件（含兄弟片段 id，供召回事件卡用）。 */
  getEventForMemory(memoryId: string): { event: MemoryEvent; siblings: EventFragment[] } | null {
    const link = this.db
      .prepare("SELECT event_id FROM memory_event_fragments WHERE memory_id = ? LIMIT 1")
      .get(memoryId) as { event_id: string } | undefined;
    if (!link) return null;
    const event = this.getEvent(link.event_id);
    if (!event) return null;
    const siblings = this.db
      .prepare(
        "SELECT memory_id, seq, created_at FROM memory_event_fragments " +
          "WHERE event_id = ? AND memory_id != ? ORDER BY seq, created_at",
      )
      .all(link.event_id, memoryId) as Array<{ memory_id: string; seq: number; created_at: string }>;
    return {
      event,
      siblings: siblings.map((s) => ({ memoryId: s.memory_id, seq: s.seq, createdAt: s.created_at })),
    };
  }

  getEvent(eventId: string): MemoryEvent | null {
    const r = this.db.prepare("SELECT * FROM memory_events WHERE id = ?").get(eventId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    const { c } = this.db
      .prepare("SELECT COUNT(*) AS c FROM memory_event_fragments WHERE event_id = ?")
      .get(eventId) as { c: number };
    return {
      id: String(r.id),
      eventDate: String(r.event_date),
      title: String(r.title),
      anchorKey: String(r.anchor_key),
      summary: (r.summary as string) ?? undefined,
      outcome: (r.outcome as string) ?? undefined,
      lastSummarizedAt: (r.last_summarized_at as string) ?? undefined,
      lastSummarizedFragAt: (r.last_summarized_frag_at as string) ?? undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      fragmentCount: c,
    };
  }

  /** L1 摘要回写（滚动：只前移业务时间水位，不重摘已摘要片段）。 */
  setSummary(eventId: string, summary: string, outcome: string | undefined, fragWatermark: string): void {
    this.db
      .prepare(
        "UPDATE memory_events SET summary = ?, outcome = ?, last_summarized_at = ?, " +
          "last_summarized_frag_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(summary, outcome ?? null, new Date().toISOString(), fragWatermark, new Date().toISOString(), eventId);
  }

  /** 全簇片段（含摘要），供 action=event 取全用。 */
  listFragments(eventId: string): Array<{ memoryId: string; seq: number; summary: string }> {
    const rows = this.db
      .prepare(
        "SELECT f.memory_id, f.seq, COALESCE(m.summary, substr(m.content, 1, 120)) AS s " +
          "FROM memory_event_fragments f JOIN memory_items m ON m.id = f.memory_id " +
          "WHERE f.event_id = ? ORDER BY f.seq, f.created_at",
      )
      .all(eventId) as Array<{ memory_id: string; seq: number; s: string }>;
    return rows.map((r) => ({ memoryId: r.memory_id, seq: r.seq, summary: r.s }));
  }

  /** 事件关系（P5 消费侧）：本事件的论元/事件族边，供事件卡展示。 */
  listRelations(eventId: string): Array<{ relation: string; targetName: string; evidence: string }> {
    const rows = this.db
      .prepare(
        "SELECT r.relation, COALESCE(e.name, ev.title) AS tn, r.evidence FROM event_relations r " +
          "LEFT JOIN entities e ON e.id = r.target_entity_id " +
          "LEFT JOIN memory_events ev ON ev.id = r.target_event_id " +
          "WHERE r.source_event_id = ? ORDER BY r.confidence DESC LIMIT 4",
      )
      .all(eventId) as Array<{ relation: string; tn: string; evidence: string }>;
    return rows.map((r) => ({ relation: r.relation, targetName: r.tn ?? "", evidence: r.evidence ?? "" }));
  }

  listEvents(opts: { minFragments?: number; limit?: number } = {}): MemoryEvent[] {
    const rows = this.db
      .prepare(
        "SELECT e.id FROM memory_events e " +
          "JOIN memory_event_fragments f ON f.event_id = e.id " +
          "GROUP BY e.id HAVING COUNT(*) >= ? ORDER BY COUNT(*) DESC LIMIT ?",
      )
      .all(opts.minFragments ?? 1, opts.limit ?? 1000) as Array<{ id: string }>;
    return rows.map((r) => this.getEvent(r.id)!).filter(Boolean);
  }
}

/**
 * 按调用打开连接的访问器（与 core 的 `using db = openSqliteDatabase(...)` 生命周期一致）。
 * 长驻连接会在 WAL 下与其他写入方争锁，故不持有。
 */
export class EventStoreAccessor {
  constructor(private readonly filePath: string, private readonly open: (p: string) => DatabaseSync) {}

  private with<T>(fn: (s: SqliteEventStore, db: DatabaseSync) => T): T {
    const db = this.open(this.filePath);
    try {
      return fn(new SqliteEventStore(db), db);
    } finally {
      db.close();
    }
  }

  attach(input: { memoryId: string; summary?: string | null; content?: string | null; createdAt?: string }): string | null {
    return this.with((s) => s.attach(input));
  }
  detach(memoryId: string): void {
    this.with((s) => s.detach(memoryId));
  }
  getEventForMemory(memoryId: string): { event: MemoryEvent; siblings: EventFragment[] } | null {
    return this.with((s) => s.getEventForMemory(memoryId));
  }
  getEvent(eventId: string): MemoryEvent | null {
    return this.with((s) => s.getEvent(eventId));
  }
  setSummary(eventId: string, summary: string, outcome: string | undefined, fragWatermark: string): void {
    this.with((s) => s.setSummary(eventId, summary, outcome, fragWatermark));
  }
  listEvents(opts: { minFragments?: number; limit?: number } = {}): MemoryEvent[] {
    return this.with((s) => s.listEvents(opts));
  }
  listFragments(eventId: string): Array<{ memoryId: string; seq: number; summary: string }> {
    return this.with((s) => s.listFragments(eventId));
  }
  listRelations(eventId: string): Array<{ relation: string; targetName: string; evidence: string }> {
    return this.with((s) => s.listRelations(eventId));
  }
}

export { parseEventAnchor, eventIdFromAnchor, type EventAnchor };