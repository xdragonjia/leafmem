import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY_TIMEOUT_MS = 10_000;
const initializedFiles = new Set<string>();

export function openSqliteDatabase(filePath: string): DatabaseSync {
  const resolvedPath = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const db = new DatabaseSync(resolvedPath, { timeout: SQLITE_BUSY_TIMEOUT_MS });
  db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  db.exec("PRAGMA foreign_keys = ON;");
  if (!initializedFiles.has(resolvedPath)) {
    db.exec("PRAGMA journal_mode = WAL;");
    ensureMemorySubsystemSchema(db);
    initializedFiles.add(resolvedPath);
  }
  return db;
}

// 2026-08-12 storage unification: task-family timestamps were epoch ms INTEGER
// while the memory family used ISO 8601 UTC TEXT. New rows are ISO everywhere;
// legacy integer rows are migrated on open (idempotent, cheap at this scale).
// ORDER BY on these columns is only well-defined once the encoding is uniform.
function migrateTaskTimestampsToIso(db: DatabaseSync): void {
  const targets: Array<[string, string[]]> = [
    ["task_context", ["created_at", "updated_at"]],
    ["task_context_entries", ["created_at"]],
    ["task_context_state", ["updated_at"]],
    ["task_context_bookmarks", ["created_at"]],
  ];
  for (const [table, cols] of targets) {
    for (const col of cols) {
      const rows = db
        .prepare(`SELECT rowid AS rid, ${col} AS v FROM ${table} WHERE typeof(${col}) = 'integer'`)
        .all() as Array<{ rid: number; v: unknown }>;
      for (const row of rows) {
        db
          .prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`)
          .run(new Date(Number(row.v)).toISOString(), row.rid);
      }
    }
  }
}

/**
 * 2026-12-04：entity_relations 增 evidence/content_hash/origin 三列（幂等）。
 * 用途＝边的原文锚定（update 后校验 evidence 是否仍在正文）＋失效标记＋重跑按通道清理。
 */
function migrateEntityRelationColumns(db: DatabaseSync): void {
  const cols = db.prepare("PRAGMA table_info(entity_relations)").all() as Array<{ name: string }>;
  const have = new Set(cols.map((c) => c.name));
  for (const col of ["evidence", "content_hash", "origin"]) {
    if (!have.has(col)) db.exec(`ALTER TABLE entity_relations ADD COLUMN ${col} TEXT;`);
  }
}

export function ensureMemorySubsystemSchema(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS memory_items (" +
      "id TEXT PRIMARY KEY, " +
      "scope_type TEXT NOT NULL, " +
      "scope_id TEXT NOT NULL, " +
      "scope_weight REAL, " +
      "kind TEXT NOT NULL, " +
      "content TEXT NOT NULL, " +
      "summary TEXT, " +
      "confidence REAL NOT NULL, " +
      "importance REAL NOT NULL, " +
      "source TEXT NOT NULL, " +
      "tags_json TEXT NOT NULL, " +
      "metadata_json TEXT, " +
      "created_at TEXT NOT NULL, " +
      "updated_at TEXT NOT NULL" +
      ");",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_memory_items_scope " +
      "ON memory_items(scope_type, scope_id, updated_at DESC);",
  );
  db.exec(
    "CREATE VIRTUAL TABLE IF NOT EXISTS memory_items_fts USING fts5(" +
      "id UNINDEXED, " +
      "kind, " +
      "content, " +
      "summary, " +
      "tags, " +
      "scope" +
      ");",
  );

  db.exec(
    "CREATE TABLE IF NOT EXISTS active_documents (" +
      "kind TEXT NOT NULL, " +
      "scope_type TEXT NOT NULL, " +
      "scope_id TEXT NOT NULL, " +
      "content TEXT NOT NULL, " +
      "metadata_json TEXT, " +
      "updated_at TEXT NOT NULL, " +
      "PRIMARY KEY (kind, scope_type, scope_id)" +
      ");",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_active_documents_scope " +
      "ON active_documents(scope_type, scope_id, kind);",
  );

  db.exec(
    "CREATE TABLE IF NOT EXISTS task_context (" +
      "task_id TEXT PRIMARY KEY, " +
      "scope_type TEXT NOT NULL, " +
      "scope_id TEXT NOT NULL, " +
      "title TEXT NOT NULL, " +
      "status TEXT NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      "updated_at TEXT NOT NULL" +
      ");",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS task_context_entries (" +
      "id TEXT PRIMARY KEY, " +
      "task_id TEXT NOT NULL, " +
      "sequence INTEGER NOT NULL, " +
      "role TEXT NOT NULL, " +
      "content TEXT NOT NULL, " +
      "summary TEXT, " +
      "token_count INTEGER NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      "metadata_json TEXT, " +
      "summarized INTEGER NOT NULL DEFAULT 0, " +
      "FOREIGN KEY (task_id) REFERENCES task_context(task_id) ON DELETE CASCADE" +
      ");",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_task_context_entries_task_seq " +
      "ON task_context_entries(task_id, sequence);",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS task_context_state (" +
      "task_id TEXT PRIMARY KEY, " +
      "rolling_summary TEXT, " +
      "updated_at TEXT NOT NULL, " +
      "FOREIGN KEY (task_id) REFERENCES task_context(task_id) ON DELETE CASCADE" +
      ");",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS task_context_bookmarks (" +
      "id TEXT PRIMARY KEY, " +
      "task_id TEXT NOT NULL, " +
      "kind TEXT NOT NULL, " +
      "content TEXT NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      "metadata_json TEXT, " +
      "FOREIGN KEY (task_id) REFERENCES task_context(task_id) ON DELETE CASCADE" +
      ");",
  );

  migrateTaskTimestampsToIso(db);

  db.exec(
    "CREATE TABLE IF NOT EXISTS entities (" +
      "id TEXT PRIMARY KEY, " +
      "name TEXT NOT NULL, " +
      "name_key TEXT NOT NULL UNIQUE, " +
      "aliases_json TEXT NOT NULL, " +
      "kind TEXT NOT NULL, " +
      "metadata_json TEXT, " +
      "created_at TEXT NOT NULL, " +
      "updated_at TEXT NOT NULL" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_entities_kind ON entities(kind);");
  db.exec(
    "CREATE TABLE IF NOT EXISTS entity_links (" +
      "entity_id TEXT NOT NULL, " +
      "memory_id TEXT NOT NULL, " +
      "relation TEXT NOT NULL, " +
      "confidence REAL NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      "PRIMARY KEY (entity_id, memory_id, relation), " +
      "FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_links_memory ON entity_links(memory_id);");
  db.exec(
    "CREATE TABLE IF NOT EXISTS entity_relations (" +
      "id TEXT PRIMARY KEY, " +
      "source_entity_id TEXT NOT NULL, " +
      "target_entity_id TEXT NOT NULL, " +
      "relation TEXT NOT NULL, " +
      "memory_id TEXT, " +
      "confidence REAL NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      // 2026-12-04（关系批处理）：evidence 原文依据＋content_hash 失效锚＋origin 产出通道。
      // 老库经下方 migrateEntityRelationColumns 幂等补列。
      "evidence TEXT, " +
      "content_hash TEXT, " +
      "origin TEXT, " +
      "FOREIGN KEY (source_entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (target_entity_id) REFERENCES entities(id) ON DELETE CASCADE" +
      ");",
  );
  migrateEntityRelationColumns(db);
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_source ON entity_relations(source_entity_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_target ON entity_relations(target_entity_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_memory ON entity_relations(memory_id);");
  // 🔴 2026-10-21 A-MEM 借鉴：记忆间链接表（Zettelkasten 式）。entity_links 是
  // 记忆-实体链接，此表是记忆-记忆链接（同主题/因果/取代前体），召回命中一条时
  // 扩展其链接邻居（预组织高上下文子集，减 RAG 噪声）。规则建链零 LLM 成本，
  // LLM 判断建链/演化归每周维护（与知识系统协同，防写时 LLM 成本爆炸）。
  db.exec(
    "CREATE TABLE IF NOT EXISTS memory_links (" +
      "source_id TEXT NOT NULL, " +
      "target_id TEXT NOT NULL, " +
      "relation TEXT NOT NULL, " +
      "confidence REAL NOT NULL DEFAULT 0.5, " +
      "created_at TEXT NOT NULL, " +
      "PRIMARY KEY (source_id, target_id, relation), " +
      "FOREIGN KEY (source_id) REFERENCES memory_items(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (target_id) REFERENCES memory_items(id) ON DELETE CASCADE" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_memory_links_source ON memory_links(source_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_memory_links_target ON memory_links(target_id);");
}

export function parseJsonObject(
  value: string | null | undefined,
): Record<string, unknown> | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function parseJsonStringArray(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}
