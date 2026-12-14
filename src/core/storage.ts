import { openSqliteDatabase, parseJsonObject, parseJsonStringArray } from "../system/sqlite.js";
import type { MemoryRecord, MemoryStore } from "./types.js";

function cloneRecords(records: MemoryRecord[]): MemoryRecord[] {
  return records.map((record) => ({
    ...record,
    scope: { ...record.scope },
    tags: [...record.tags],
    metadata: record.metadata ? { ...record.metadata } : undefined,
  }));
}

type MemoryItemRow = {
  id: string;
  scope_type: string;
  scope_id: string;
  scope_weight: number | null;
  kind: string;
  content: string;
  summary: string | null;
  confidence: number;
  importance: number;
  source: string;
  tags_json: string;
  metadata_json: string | null;
  created_at: string;
  updated_at: string;
};

export class SqliteMemoryStore implements MemoryStore {
  constructor(private readonly filePath: string) {}

  /** 真实库路径（事件层等派生存储须与之同库，禁用默认路径另建空库）。 */
  get path(): string {
    return this.filePath;
  }

  async load(): Promise<MemoryRecord[]> {
    using db = openSqliteDatabase(this.filePath);
    const rows = db
      .prepare(
        "SELECT id, scope_type, scope_id, scope_weight, kind, content, summary, confidence, importance, source, " +
          "tags_json, metadata_json, created_at, updated_at FROM memory_items ORDER BY created_at ASC",
      )
      .all() as MemoryItemRow[];
    return rows.map((row) => ({
      id: row.id,
      scope: {
        type: row.scope_type as MemoryRecord["scope"]["type"],
        id: row.scope_id,
        weight: row.scope_weight ?? undefined,
      },
      kind: row.kind,
      content: row.content,
      summary: row.summary ?? undefined,
      confidence: Number(row.confidence),
      importance: Number(row.importance),
      source: row.source,
      tags: parseJsonStringArray(row.tags_json),
      metadata: parseJsonObject(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  /** 🔴 2026-12-14：SQL COUNT 全量计数（不加载正文）。scopes 空＝不限；
   *  匹配语义与 core matchesRequestedScopes 同源：精确 type:id 或同 type 通配 id="*"。
   *  🔴 评审-1 修：core scopeKey 统一 toLowerCase（types.ts scopeKey），SQL 比较须
   *  LOWER() 同口径，否则混大小写 scope 行 list 命中而 count 漏计（totalCount 撒谎）。 */
  countItems(scopes?: MemoryRecord["scope"][]): number {
    using db = openSqliteDatabase(this.filePath);
    if (!scopes || scopes.length === 0) {
      return Number((db.prepare("SELECT COUNT(*) AS c FROM memory_items").get() as { c: number }).c);
    }
    const clauses: string[] = [];
    const params: string[] = [];
    for (const sc of scopes) {
      if (sc.id === "*") {
        clauses.push("(LOWER(scope_type) = LOWER(?))");
        params.push(sc.type);
      } else {
        clauses.push("(LOWER(scope_type) = LOWER(?) AND LOWER(scope_id) = LOWER(?))");
        params.push(sc.type, sc.id);
      }
    }
    const sql = `SELECT COUNT(*) AS c FROM memory_items WHERE ${clauses.join(" OR ")}`;
    return Number((db.prepare(sql).get(...params) as { c: number }).c);
  }

  async save(records: MemoryRecord[]): Promise<void> {
    using db = openSqliteDatabase(this.filePath);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("DELETE FROM memory_items_fts");
      db.exec("DELETE FROM memory_items");
      const insertMemory = db.prepare(
        "INSERT INTO memory_items (" +
          "id, scope_type, scope_id, scope_weight, kind, content, summary, confidence, importance, source, tags_json, metadata_json, created_at, updated_at" +
          ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const insertFts = db.prepare(
        "INSERT INTO memory_items_fts (id, kind, content, summary, tags, scope) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const record of records) {
        insertMemory.run(
          record.id,
          record.scope.type,
          record.scope.id,
          record.scope.weight ?? null,
          record.kind,
          record.content,
          record.summary ?? null,
          record.confidence,
          record.importance,
          record.source,
          JSON.stringify(record.tags),
          record.metadata ? JSON.stringify(record.metadata) : null,
          record.createdAt,
          record.updatedAt,
        );
        insertFts.run(
          record.id,
          record.kind,
          record.content,
          record.summary ?? "",
          record.tags.join(" "),
          `${record.scope.type}:${record.scope.id}`,
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async upsert(record: MemoryRecord): Promise<void> {
    using db = openSqliteDatabase(this.filePath);
    db.exec("BEGIN IMMEDIATE");
    try {
      db
        .prepare(
          "INSERT INTO memory_items (" +
            "id, scope_type, scope_id, scope_weight, kind, content, summary, confidence, importance, source, tags_json, metadata_json, created_at, updated_at" +
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET " +
            "scope_type = excluded.scope_type, scope_id = excluded.scope_id, scope_weight = excluded.scope_weight, " +
            "kind = excluded.kind, content = excluded.content, summary = excluded.summary, " +
            "confidence = excluded.confidence, importance = excluded.importance, source = excluded.source, " +
            "tags_json = excluded.tags_json, metadata_json = excluded.metadata_json, updated_at = excluded.updated_at",
        )
        .run(
          record.id,
          record.scope.type,
          record.scope.id,
          record.scope.weight ?? null,
          record.kind,
          record.content,
          record.summary ?? null,
          record.confidence,
          record.importance,
          record.source,
          JSON.stringify(record.tags),
          record.metadata ? JSON.stringify(record.metadata) : null,
          record.createdAt,
          record.updatedAt,
        );
      db.prepare("DELETE FROM memory_items_fts WHERE id = ?").run(record.id);
      db
        .prepare("INSERT INTO memory_items_fts (id, kind, content, summary, tags, scope) VALUES (?, ?, ?, ?, ?, ?)")
        .run(
          record.id,
          record.kind,
          record.content,
          record.summary ?? "",
          record.tags.join(" "),
          `${record.scope.type}:${record.scope.id}`,
        );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  async delete(id: string): Promise<void> {
    using db = openSqliteDatabase(this.filePath);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM memory_items_fts WHERE id = ?").run(id);
      db.prepare("DELETE FROM memory_items WHERE id = ?").run(id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  /** 🔴 2026-10-21 A-MEM：memory_links 双向邻居查询（表不存在时返回空，向后兼容旧库）。 */
  async linkedNeighborIds(ids: string[], limit: number): Promise<string[]> {
    if (ids.length === 0 || limit <= 0) return [];
    using db = openSqliteDatabase(this.filePath);
    try {
      const placeholders = ids.map(() => "?").join(",");
      const rows = db.prepare(
        `SELECT target_id AS nid FROM memory_links WHERE source_id IN (${placeholders})
         UNION
         SELECT source_id AS nid FROM memory_links WHERE target_id IN (${placeholders})
         LIMIT ?`,
      ).all(...ids, ...ids, limit) as { nid: string }[];
      return rows.map((r) => r.nid).filter((nid) => !ids.includes(nid));
    } catch {
      return [];
    }
  }

  /** 🔴 B236 R4（2026-12-12）：哪些 id 有链接（覆盖率闸供给方——低档降渲染仅对有链接记录生效）。 */
  async idsWithLinks(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    using db = openSqliteDatabase(this.filePath);
    try {
      const ph = ids.map(() => "?").join(",");
      const rows = db.prepare(
        `SELECT source_id AS id FROM memory_links WHERE source_id IN (${ph})
         UNION SELECT target_id AS id FROM memory_links WHERE target_id IN (${ph})`,
      ).all(...ids, ...ids) as { id: string }[];
      return new Set(rows.map((r) => r.id));
    } catch {
      return new Set();
    }
  }

  /** 🔴 2026-10-21 A-MEM：写记忆间链接（INSERT OR IGNORE 幂等）。 */
  async addLink(sourceId: string, targetId: string, relation: string, confidence: number): Promise<void> {
    using db = openSqliteDatabase(this.filePath);
    try {
      db.prepare(
        "INSERT OR IGNORE INTO memory_links (source_id, target_id, relation, confidence, created_at) VALUES (?,?,?,?,?)",
      ).run(sourceId, targetId, relation, confidence, new Date().toISOString());
    } catch {
      // fail-open：旧库无表时静默（链接是增强不是必需）
    }
  }
}

export class InMemoryStore implements MemoryStore {
  private records: MemoryRecord[] = [];

  async load(): Promise<MemoryRecord[]> {
    return cloneRecords(this.records);
  }

  async save(records: MemoryRecord[]): Promise<void> {
    this.records = cloneRecords(records);
  }

  async upsert(record: MemoryRecord): Promise<void> {
    const index = this.records.findIndex((entry) => entry.id === record.id);
    const next = cloneRecords([record])[0]!;
    if (index === -1) {
      this.records.push(next);
    } else {
      this.records[index] = next;
    }
  }

  async delete(id: string): Promise<void> {
    this.records = this.records.filter((record) => record.id !== id);
  }
}
