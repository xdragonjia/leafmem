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
  ensureEventLayerSchema(db);
}

/**
 * 事件层 schema（2026-12-04，B117）。
 *
 * 为什么需要：experience 占全库 65.8%（6,137/9,329），是「回忆我经历过的事」的主力数据，
 * 但同一事件被分片写入后没有任何机制缝回去——实测最大簇 38 片、共享 106 个实体、簇内零链接。
 * 98.6% 的日志正文自带 `[YYYY-MM-DD·标题]` 锚，可零 LLM 聚出 719 簇覆盖 2,278 条。
 *
 * 同构物（调研 42 来源）：Graphiti SagaNode + HasEpisodeEdge（nodes.py:798-941）；
 * LangChain ParentDocumentRetriever 的 parent_id 归属。
 *
 * 🔴 双时间戳：last_summarized_at（墙钟）与 last_summarized_frag_at（业务时间）分开存，
 * 历史回填时才能正确判断「哪些片段还没摘要」（Graphiti 同款设计）。
 */
function ensureEventLayerSchema(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS memory_events (" +
      "id TEXT PRIMARY KEY, " +
      "event_date TEXT NOT NULL, " +
      "title TEXT NOT NULL, " +
      "anchor_key TEXT NOT NULL UNIQUE, " +
      "summary TEXT, " +
      "outcome TEXT, " +
      "last_summarized_at TEXT, " +
      "last_summarized_frag_at TEXT, " +
      "created_at TEXT NOT NULL, " +
      "updated_at TEXT NOT NULL" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_memory_events_date ON memory_events(event_date);");
  // fragment_count 不存冗余计数（评审 P1-6：冗余计数会与真实行数漂移）——用 COUNT 派生。
  db.exec(
    "CREATE TABLE IF NOT EXISTS memory_event_fragments (" +
      "event_id TEXT NOT NULL, " +
      "memory_id TEXT NOT NULL, " +
      "seq INTEGER NOT NULL, " +
      "created_at TEXT NOT NULL, " +
      "PRIMARY KEY (event_id, memory_id), " +
      "FOREIGN KEY (event_id) REFERENCES memory_events(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (memory_id) REFERENCES memory_items(id) ON DELETE CASCADE" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_event_fragments_memory ON memory_event_fragments(memory_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_event_fragments_event ON memory_event_fragments(event_id, seq);");
  // 事件族/论元族边（与 entity_relations 分离，避免污染实体图统计）。
  // 三列 evidence/content_hash/origin 对齐关系层成果，保边剪枝与按通道重跑清理复用同型机制。
  db.exec(
    "CREATE TABLE IF NOT EXISTS event_relations (" +
      "id TEXT PRIMARY KEY, " +
      "source_event_id TEXT, " +
      "target_event_id TEXT, " +
      "source_entity_id TEXT, " +
      "target_entity_id TEXT, " +
      "relation TEXT NOT NULL, " +
      "memory_id TEXT, " +
      "confidence REAL NOT NULL, " +
      "evidence TEXT, " +
      "content_hash TEXT, " +
      "origin TEXT, " +
      "created_at TEXT NOT NULL, " +
      "FOREIGN KEY (source_event_id) REFERENCES memory_events(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (target_event_id) REFERENCES memory_events(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (source_entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (target_entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
      "FOREIGN KEY (memory_id) REFERENCES memory_items(id) ON DELETE CASCADE, " +
      "CHECK (relation IN ('followed','triggered_by','blocked_by','involves','produced','occurred_in'))" +
      ");",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_event_relations_source_event ON event_relations(source_event_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_event_relations_memory ON event_relations(memory_id);");
  migrateMemoryIdForeignKeys(db);
}

/**
 * 🔴 补 memory_id 外键（2026-12-04，评审 P1-2）。
 *
 * 根因：entity_relations.memory_id 与 entity_links.memory_id 建表时都没有 FK，
 * 删记忆时这两列不会级联清理 ⇒ 实测积累 966 条幽灵边（端点实体还在，撤销锚点已失效）。
 * 上一轮只做了数据清理没补约束，不补必复发（评审复测 entity_links 仍有 1 条幽灵）。
 *
 * SQLite 不支持 ALTER TABLE ADD CONSTRAINT ⇒ 建新表→拷贝→换名。
 * 幂等：已有 FK 则跳过；事务内进行，行数对账不平即回滚。
 */
function migrateMemoryIdForeignKeys(db: DatabaseSync): void {
  const needsFk = (table: string): boolean => {
    const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ from: string; table: string }>;
    return !fks.some((f) => f.from === "memory_id" && f.table === "memory_items");
  };
  // entity_relations：整表重建（列固定，含三列扩展）
  if (needsFk("entity_relations")) {
    const before = (db.prepare("SELECT COUNT(*) AS c FROM entity_relations").get() as { c: number }).c;
    db.exec("BEGIN;");
    try {
      db.exec(
        "CREATE TABLE entity_relations_new (" +
          "id TEXT PRIMARY KEY, source_entity_id TEXT NOT NULL, target_entity_id TEXT NOT NULL, " +
          "relation TEXT NOT NULL, memory_id TEXT, confidence REAL NOT NULL, created_at TEXT NOT NULL, " +
          "evidence TEXT, content_hash TEXT, origin TEXT, " +
          "FOREIGN KEY (source_entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
          "FOREIGN KEY (target_entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
          "FOREIGN KEY (memory_id) REFERENCES memory_items(id) ON DELETE CASCADE);",
      );
      // 丢弃不可溯源行：①幽灵 memory_id（指向已删记忆）②悬空端点（实体已删）。
      // 两者都无法参与遍历，且历史上因 python 侧 FK=OFF 积累过（1,798 悬空＋966 幽灵）。
      // 迁移必须能处理这类存量，否则整库开不了；丢弃量计入对账，不静默。
      db.exec(
        "INSERT INTO entity_relations_new SELECT id, source_entity_id, target_entity_id, relation, " +
          "memory_id, confidence, created_at, evidence, content_hash, origin FROM entity_relations " +
          "WHERE (memory_id IS NULL OR memory_id IN (SELECT id FROM memory_items)) " +
          "AND source_entity_id IN (SELECT id FROM entities) " +
          "AND target_entity_id IN (SELECT id FROM entities);",
      );
      // 对账：迁移后行数 == 源表中满足 FK 的行数（丢弃量＝不可溯源行，可解释）
      const kept = (db.prepare(
        "SELECT COUNT(*) AS c FROM entity_relations WHERE (memory_id IS NULL OR memory_id IN (SELECT id FROM memory_items)) " +
          "AND source_entity_id IN (SELECT id FROM entities) AND target_entity_id IN (SELECT id FROM entities)",
      ).get() as { c: number }).c;
      db.exec("DROP TABLE entity_relations;");
      db.exec("ALTER TABLE entity_relations_new RENAME TO entity_relations;");
      const after = (db.prepare("SELECT COUNT(*) AS c FROM entity_relations").get() as { c: number }).c;
      if (after !== kept) throw new Error(`entity_relations 迁移行数对账不平: 应留 ${kept} 实得 ${after}（原 ${before}）`);
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }
  // entity_links：复合主键表，同样重建
  if (needsFk("entity_links")) {
    db.exec("BEGIN;");
    try {
      db.exec(
        "CREATE TABLE entity_links_new (" +
          "entity_id TEXT NOT NULL, memory_id TEXT NOT NULL, relation TEXT NOT NULL, " +
          "confidence REAL NOT NULL, created_at TEXT NOT NULL, " +
          "PRIMARY KEY (entity_id, memory_id, relation), " +
          "FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE, " +
          "FOREIGN KEY (memory_id) REFERENCES memory_items(id) ON DELETE CASCADE);",
      );
      db.exec(
        "INSERT INTO entity_links_new SELECT entity_id, memory_id, relation, confidence, created_at " +
          "FROM entity_links WHERE memory_id IN (SELECT id FROM memory_items);",
      );
      db.exec("DROP TABLE entity_links;");
      db.exec("ALTER TABLE entity_links_new RENAME TO entity_links;");
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_links_memory ON entity_links(memory_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_source ON entity_relations(source_entity_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_target ON entity_relations(target_entity_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_entity_relations_memory ON entity_relations(memory_id);");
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
