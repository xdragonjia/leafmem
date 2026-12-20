import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryEntityStore } from "../src/entity/store-memory.js";
import { RuleBasedEntityExtractor } from "../src/entity/extractor.js";

// ---------------------------------------------------------------------------
// InMemoryEntityStore
// ---------------------------------------------------------------------------

describe("InMemoryEntityStore", () => {
  let store: InMemoryEntityStore;

  beforeEach(() => {
    store = new InMemoryEntityStore();
  });

  it("creates and finds entity by name", async () => {
    const entity = await store.upsertEntity({
      name: "TypeScript",
      kind: "tech",
    });
    assert.ok(entity.id.startsWith("ent_"));
    assert.equal(entity.name, "TypeScript");

    const found = await store.findByName("typescript");
    assert.ok(found);
    assert.equal(found.id, entity.id);
  });

  it("upserts merge aliases", async () => {
    await store.upsertEntity({
      name: "TypeScript",
      kind: "tech",
      aliases: ["ts"],
    });
    await store.upsertEntity({
      name: "TypeScript",
      kind: "tech",
      aliases: ["typescript-lang"],
    });

    const found = await store.findByName("TypeScript");
    assert.ok(found);
    assert.ok(found.aliases.includes("ts"));
    assert.ok(found.aliases.includes("typescript-lang"));
  });

  it("finds entity by alias", async () => {
    await store.upsertEntity({
      name: "TypeScript",
      kind: "tech",
      aliases: ["ts"],
    });

    const found = await store.findByAlias("ts");
    assert.ok(found);
    assert.equal(found.name, "TypeScript");
  });

  it("links entity to memory", async () => {
    const entity = await store.upsertEntity({ name: "React", kind: "tech" });
    await store.link(entity.id, "mem_1", "mentions");
    await store.link(entity.id, "mem_2", "uses");

    const links = await store.getLinkedMemories(entity.id);
    assert.equal(links.length, 2);
    assert.equal(links[0]!.memoryId, "mem_1");
  });

  it("avoids duplicate links", async () => {
    const entity = await store.upsertEntity({ name: "Go", kind: "tech" });
    await store.link(entity.id, "mem_1", "mentions");
    await store.link(entity.id, "mem_1", "mentions"); // duplicate

    const links = await store.getLinkedMemories(entity.id);
    assert.equal(links.length, 1);
  });

  it("unlinks entity from memory", async () => {
    const entity = await store.upsertEntity({ name: "Python", kind: "tech" });
    await store.link(entity.id, "mem_1", "mentions");
    await store.unlink(entity.id, "mem_1");

    const links = await store.getLinkedMemories(entity.id);
    assert.equal(links.length, 0);
  });

  it("searches entities by name substring", async () => {
    await store.upsertEntity({ name: "TypeScript", kind: "tech" });
    await store.upsertEntity({ name: "JavaScript", kind: "tech" });
    await store.upsertEntity({ name: "Python", kind: "tech" });

    const results = await store.searchEntities("script");
    assert.equal(results.length, 2);
  });

  it("getLinkedEntities returns entities for a memory", async () => {
    const e1 = await store.upsertEntity({ name: "React", kind: "tech" });
    const e2 = await store.upsertEntity({ name: "Next.js", kind: "tech" });
    await store.link(e1.id, "mem_1", "uses");
    await store.link(e2.id, "mem_1", "uses");

    const linked = await store.getLinkedEntities("mem_1");
    assert.equal(linked.length, 2);
  });

  it("stores relations between entities", async () => {
    const react = await store.upsertEntity({ name: "React", kind: "tech" });
    const next = await store.upsertEntity({ name: "Next.js", kind: "tech" });

    await store.relate({
      sourceEntityId: react.id,
      targetEntityId: next.id,
      relation: "co_occurs",
      memoryId: "mem_1",
    });

    const relations = await store.getRelationsForEntity(react.id);
    assert.equal(relations.length, 1);
    assert.equal(relations[0]!.targetEntityId, next.id);

    await store.clearRelationsForMemory("mem_1");
    assert.equal((await store.getRelationsForEntity(react.id)).length, 0);
  });
});

// ---------------------------------------------------------------------------
// RuleBasedEntityExtractor
// ---------------------------------------------------------------------------

describe("RuleBasedEntityExtractor", () => {
  const extractor = new RuleBasedEntityExtractor();

  it("extracts known tech names", async () => {
    const entities = await extractor.extract("This project uses TypeScript and React");
    const names = entities.map((e) => e.name.toLowerCase());
    assert.ok(names.includes("typescript"));
    assert.ok(names.includes("react"));
  });

  it("extracts known tools", async () => {
    const entities = await extractor.extract("We use pnpm and eslint");
    const names = entities.map((e) => e.name.toLowerCase());
    assert.ok(names.includes("pnpm"));
    assert.ok(names.includes("eslint"));
  });

  it("extracts @mentions as person entities", async () => {
    // 🔴 2026-10-21 判据更新：person 须似人名形态（中文2-4字/首大写英文/小写单词）；
    //    连字符/下划线/驼峰/带数字形态不再建 person（namespace/噪声）
    const entities = await extractor.extract("Assigned to @alice and @王小明");
    const people = entities.filter((e) => e.kind === "person");
    assert.ok(people.length >= 2);
  });

  it("rejects noise mentions as person (2026-10-21 准确率修复)", async () => {
    const entities = await extractor.extract(
      "see @paraId @120s @2K @user_15d05850 @clawhub_yhongm @xdragonjia @GROUP @version"
    );
    const people = entities.filter((e) => e.kind === "person");
    assert.equal(people.length, 0);
    const ns = entities.filter((e) => e.kind === "namespace").map((e) => e.name);
    assert.ok(ns.includes("user_15d05850"));
    assert.ok(ns.includes("clawhub_yhongm"));
    assert.ok(ns.includes("xdragonjia"));
  });

  it("strict mode still extracts person-like mentions, blocks domain words", async () => {
    const strict = new RuleBasedEntityExtractor({ strict: true });
    const entities = await strict.extract("@李芳 提交了 @公司 报告与 @paraId");
    const people = entities.filter((e) => e.kind === "person").map((e) => e.name);
    assert.deepEqual(people, ["李芳"]);
  });

  it("short CJK vocab entries only match with @mention (子串误命中防护)", async () => {
    // 2 字 CJK 词表名在裸文本中不命中（"国王健康椅"不应抽出"王健"）；@形态命中
    const vocabDir = mkdtempSync(join(tmpdir(), "leafmem-vocab-"));
    const vocabPath = join(vocabDir, "vocab.json");
    writeFileSync(vocabPath, JSON.stringify({
      entities: { "王健": { kind: "person" }, "韩丽敏": { kind: "person" } },
    }));
    const ex = new RuleBasedEntityExtractor({ vocabPath });
    const bare = await ex.extract("新办公室买了国王健康椅");
    assert.equal(bare.filter((e) => e.name === "王健").length, 0);
    const mentioned = await ex.extract("找 @王健 核对");
    assert.ok(mentioned.some((e) => e.name === "王健" && e.kind === "person"));
    // ≥3 字名裸文本仍命中（权威人名主通道）
    const long3 = await ex.extract("由韩丽敏负责跟进");
    assert.ok(long3.some((e) => e.name === "韩丽敏"));
  });

  it("extracts quoted strings as project names", async () => {
    const entities = await extractor.extract('Working on "LeafMem" project');
    const projects = entities.filter((e) => e.kind === "project");
    assert.ok(projects.length >= 1);
    assert.equal(projects[0]!.name, "LeafMem");
  });

  it("returns empty for trivial input", async () => {
    const entities = await extractor.extract("ok");
    // May or may not find anything, but shouldn't crash
    assert.ok(Array.isArray(entities));
  });

  it("extracts PascalCase compound words", async () => {
    const entities = await extractor.extract("The TaskContextManager handles task state");
    const found = entities.find((e) => e.name === "TaskContextManager");
    assert.ok(found);
  });
});

// ---------------------------------------------------------------------------
// keepSemantic（2026-12-04，关系批处理设计 5.2）：update 重抽保语义边
// ---------------------------------------------------------------------------

describe("clearRelationsForMemory keepSemantic", () => {
  it("InMemory: keeps semantic edges with live endpoints, drops co_occurs and dangling", async () => {
    const store = new InMemoryEntityStore();
    const a = await store.upsertEntity({ name: "alpha-svc", kind: "tool" });
    const b = await store.upsertEntity({ name: "beta-svc", kind: "tool" });
    await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "caused_by", memoryId: "m1", confidence: 0.9 });
    await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "co_occurs", memoryId: "m1", confidence: 0.5 });
    // 悬空语义边（端点不存在）：直接构造不可能经 relate（无外键校验的内存版允许），
    // 用假 id 模拟治理删实体后的残留。
    await store.relate({ sourceEntityId: a.id, targetEntityId: "ent_gone", relation: "references", memoryId: "m1", confidence: 0.9 });

    await store.clearRelationsForMemory("m1", { keepSemantic: true });
    const rels = await store.getRelationsForMemory("m1");
    assert.equal(rels.length, 1, "只应保留端点存活的语义边");
    assert.equal(rels[0]!.relation, "caused_by");

    // forget 路径（无 options）：全清
    await store.clearRelationsForMemory("m1");
    assert.equal((await store.getRelationsForMemory("m1")).length, 0);
  });
});

// ---------------------------------------------------------------------------
// 2026-12-04 关系语义层：新增 API 直接覆盖（原 6 个新函数测试引用为 0）
// ---------------------------------------------------------------------------

describe("relation batch APIs", () => {
  it("clearRelationsByOrigin only clears own channel, keeps manual and co_occurs", async () => {
    const store = new InMemoryEntityStore();
    const a = await store.upsertEntity({ name: "svc-a", kind: "tool" });
    const b = await store.upsertEntity({ name: "svc-b", kind: "tool" });
    const c = await store.upsertEntity({ name: "svc-c", kind: "tool" });
    await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "caused_by", memoryId: "m1", origin: "llm-batch" });
    await store.relate({ sourceEntityId: a.id, targetEntityId: c.id, relation: "references", memoryId: "m1" }); // manual (origin undefined)
    await store.relate({ sourceEntityId: b.id, targetEntityId: c.id, relation: "co_occurs", memoryId: "m1", origin: "llm-batch" });

    const n = await store.clearRelationsByOrigin("m1", "llm-batch");
    assert.equal(n, 1, "只清本通道的语义边");
    const left = await store.getRelationsForMemory("m1");
    assert.equal(left.length, 2);
    assert.ok(left.some((r) => r.relation === "references"), "手工边（origin 空）不得被清");
    assert.ok(left.some((r) => r.relation === "co_occurs"), "co_occurs 不得被清");
    // 负例：不存在的通道零删除
    assert.equal(await store.clearRelationsByOrigin("m1", "nonexistent"), 0);
  });

  it("removeRelation deletes exactly one edge", async () => {
    const store = new InMemoryEntityStore();
    const a = await store.upsertEntity({ name: "x-svc", kind: "tool" });
    const b = await store.upsertEntity({ name: "y-svc", kind: "tool" });
    const r1 = await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "caused_by", memoryId: "m2" });
    await store.relate({ sourceEntityId: b.id, targetEntityId: a.id, relation: "references", memoryId: "m2" });
    await store.removeRelation(r1.id);
    const left = await store.getRelationsForMemory("m2");
    assert.equal(left.length, 1);
    assert.equal(left[0]!.relation, "references");
  });

  it("relate is idempotent and backfills evidence on existing edge", async () => {
    const store = new InMemoryEntityStore();
    const a = await store.upsertEntity({ name: "p-svc", kind: "tool" });
    const b = await store.upsertEntity({ name: "q-svc", kind: "tool" });
    const first = await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "derives_from", memoryId: "m3" });
    const again = await store.relate({
      sourceEntityId: a.id, targetEntityId: b.id, relation: "derives_from", memoryId: "m3",
      evidence: "派生自 q-svc", contentHash: "abc123", origin: "llm-batch",
    });
    assert.equal(again.id, first.id, "幂等：不新建行");
    assert.equal(again.evidence, "派生自 q-svc", "老边补齐 evidence 锚");
    assert.equal(again.origin, "llm-batch");
    assert.equal((await store.getRelationsForMemory("m3")).length, 1);
  });
});

describe("relation enums (single source of truth)", () => {
  it("isSemanticRelation accepts semantic, rejects co_occurs and weak", async () => {
    const { isSemanticRelation, SEMANTIC_RELATIONS, BOOST_RELATIONS, BATCH_RELATIONS, BANNED_ENDPOINT_KINDS } =
      await import("../src/entity/types.js");
    for (const r of SEMANTIC_RELATIONS) assert.ok(isSemanticRelation(r), `${r} 须为语义关系`);
    assert.ok(!isSemanticRelation("co_occurs"), "共现不是语义关系（负例）");
    assert.ok(!isSemanticRelation("same_topic"), "弱信号不算语义关系（负例）");
    assert.ok(!isSemanticRelation("bogus_relation"), "未知值拒绝（负例）");
    // supersedes 在语义集但不在 boost 集（与 E1/E3 取代降权语义一致）
    assert.ok((SEMANTIC_RELATIONS as readonly string[]).includes("supersedes"));
    assert.ok(!(BOOST_RELATIONS as readonly string[]).includes("supersedes"));
    // 批处理枚举不含预留项 projects_to
    assert.ok(!(BATCH_RELATIONS as readonly string[]).includes("projects_to"));
    assert.ok(BANNED_ENDPOINT_KINDS.has("topic"));
    assert.ok(!BANNED_ENDPOINT_KINDS.has("tool"));
  });
});

// ---------------------------------------------------------------------------
// SqliteEntityStore：生产实现的 keepSemantic / 迁移 / 通道清理（内存版过≠SQLite 版过）
// ---------------------------------------------------------------------------


/** 造真实 memory_items 行（B117 起 memory_id 有 FK，假 id 会被正确拒绝）。 */
async function seedMemory(dbPath: string, id: string): Promise<void> {
  const { openSqliteDatabase } = await import("../src/system/sqlite.js");
  const db = openSqliteDatabase(dbPath);
  const now = new Date().toISOString();
  db.prepare(
    "INSERT OR IGNORE INTO memory_items (id, scope_type, scope_id, kind, content, summary, confidence, importance, source, tags_json, created_at, updated_at) " +
      "VALUES (?, 'agent', 'workbuddy', 'lesson', '正文', NULL, 0.9, 0.5, 'manual', '[]', ?, ?)",
  ).run(id, now, now);
  db.close();
}

describe("SqliteEntityStore relation semantics", () => {
  it("migration adds evidence/content_hash/origin idempotently on legacy schema", async () => {
    const { openSqliteDatabase } = await import("../src/system/sqlite.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-relmig-"));
    const dbPath = join(dir, "legacy.sqlite");
    // 先造老 schema（无三列），模拟存量库
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(dbPath);
    raw.exec(
      "CREATE TABLE entity_relations (id TEXT PRIMARY KEY, source_entity_id TEXT NOT NULL, " +
      "target_entity_id TEXT NOT NULL, relation TEXT NOT NULL, memory_id TEXT, " +
      "confidence REAL NOT NULL, created_at TEXT NOT NULL);",
    );
    // 🔴 2026-12-04：memory_id 现有 FK（B117 补），测试须造真实 memory_items 行，
    // 否则迁移会按设计丢弃幽灵行（这正是 966 幽灵边的清理语义）。
    raw.exec(
      "CREATE TABLE memory_items (id TEXT PRIMARY KEY, scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, " +
      "kind TEXT NOT NULL, content TEXT NOT NULL, summary TEXT, confidence REAL NOT NULL, " +
      "importance REAL NOT NULL, source TEXT NOT NULL, tags_json TEXT NOT NULL, " +
      "created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
    );
    raw.exec(
      "INSERT INTO memory_items VALUES ('m1','agent','workbuddy','lesson','正文',NULL,0.9,0.5,'manual','[]','2026-01-01','2026-01-01');",
    );
    raw.exec(
      "CREATE TABLE entities (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, " +
      "aliases_json TEXT NOT NULL, kind TEXT NOT NULL, metadata_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
    );
    for (const id of ["e1", "e2"]) {
      raw.exec(`INSERT INTO entities VALUES ('${id}','n${id}','n${id}','[]','tool',NULL,'2026-01-01','2026-01-01')`);
    }
    raw.exec("INSERT INTO entity_relations VALUES ('r_old','e1','e2','caused_by','m1',0.9,'2026-01-01')");
    raw.close();

    using db = openSqliteDatabase(dbPath); // 触发迁移
    const cols = (db.prepare("PRAGMA table_info(entity_relations)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const c of ["evidence", "content_hash", "origin"]) assert.ok(cols.includes(c), `迁移须补 ${c} 列`);
    const old = db.prepare("SELECT * FROM entity_relations WHERE id='r_old'").get() as Record<string, unknown>;
    assert.equal(old.relation, "caused_by", "存量行不得丢失");
    assert.equal(old.evidence, null);
    // 幂等：再开一次不报错、不重复加列
    using db2 = openSqliteDatabase(dbPath);
    const cols2 = (db2.prepare("PRAGMA table_info(entity_relations)").all() as Array<{ name: string }>).map((c) => c.name);
    assert.equal(cols2.filter((c) => c === "evidence").length, 1, "迁移须幂等");
  });

  it("keepSemantic keeps live-endpoint semantic edges, drops co_occurs and dangling", async () => {
    const { SqliteEntityStore } = await import("../src/entity/store-sqlite.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-relstore-"));
    const dbPath = join(dir, "s.sqlite");
    const store = new SqliteEntityStore(dbPath);
    await seedMemory(dbPath, "sm1");
    const a = await store.upsertEntity({ name: "sq-a", kind: "tool" });
    const b = await store.upsertEntity({ name: "sq-b", kind: "tool" });
    await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "caused_by", memoryId: "sm1", confidence: 0.9 });
    await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "co_occurs", memoryId: "sm1", confidence: 0.5 });

    await store.clearRelationsForMemory("sm1", { keepSemantic: true });
    let rels = await store.getRelationsForMemory("sm1");
    assert.equal(rels.length, 1);
    assert.equal(rels[0]!.relation, "caused_by");

    // forget 路径全清
    await store.clearRelationsForMemory("sm1");
    assert.equal((await store.getRelationsForMemory("sm1")).length, 0);
  });

  it("clearRelationsByOrigin and removeRelation work on SQLite", async () => {
    const { SqliteEntityStore } = await import("../src/entity/store-sqlite.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-relorigin-"));
    const dbPath = join(dir, "o.sqlite");
    const store = new SqliteEntityStore(dbPath);
    await seedMemory(dbPath, "sm2");
    const a = await store.upsertEntity({ name: "so-a", kind: "tool" });
    const b = await store.upsertEntity({ name: "so-b", kind: "tool" });
    const c = await store.upsertEntity({ name: "so-c", kind: "tool" });
    const batch = await store.relate({ sourceEntityId: a.id, targetEntityId: b.id, relation: "caused_by", memoryId: "sm2", origin: "llm-batch", evidence: "ev", contentHash: "h1" });
    await store.relate({ sourceEntityId: a.id, targetEntityId: c.id, relation: "references", memoryId: "sm2" });
    assert.equal(batch.evidence, "ev");
    assert.equal(batch.contentHash, "h1");
    assert.equal(await store.clearRelationsByOrigin("sm2", "llm-batch"), 1);
    const left = await store.getRelationsForMemory("sm2");
    assert.equal(left.length, 1);
    assert.equal(left[0]!.relation, "references");
    await store.removeRelation(left[0]!.id);
    assert.equal((await store.getRelationsForMemory("sm2")).length, 0);
  });
});

describe("annotate mode + type-family guard (B117 P3)", () => {
  // 🔴 2026-12-20 B137：文件形态资产直接落 asset 终态（原 provisional→unverified
  //    会被治理侧 NOISE_FILE_RE 判噪声删除、次日 annotate 重建 ⇒ 删-建振荡）。
  it("annotate admits file-shaped assets as terminal asset (B137 anti-oscillation)", async () => {
    const { RuleBasedEntityExtractor } = await import("../src/entity/extractor.js");
    const ex = new RuleBasedEntityExtractor({ strict: true, annotate: true, vocabPath: "/nonexistent.json" });
    const got = await ex.extract("修复了 backfill_event_anchors.py 与 eval-event-layer.mjs 两个脚本");
    const assets = got.filter((e) => e.kind === "asset");
    assert.ok(assets.length >= 1, "词表外文件形态资产须保留（不阻断）");
    assert.ok(assets.every((e) => !e.provisional), "文件形态须落终态 asset，不走 provisional（B137）");
  });

  it("B137 negative control: governance noise regex must NOT match terminal asset extraction path", async () => {
    // 治理侧 curate.NOISE_FILE_RE 只删 unverified/archived；本测试证明抽取产物
    // 不再是 unverified ⇒ 振荡前提（同实体每日删-建）在源头消除。
    const { RuleBasedEntityExtractor } = await import("../src/entity/extractor.js");
    const ex = new RuleBasedEntityExtractor({ strict: true, annotate: true, vocabPath: "/nonexistent.json" });
    const got = await ex.extract("更新了 routes.md 与 trusted-writers.json 两个文件");
    const fileShaped = got.filter((e) => /\.(md|json)$/.test(e.name));
    assert.ok(fileShaped.length >= 1);
    assert.ok(fileShaped.every((e) => e.kind === "asset" && !e.provisional),
      "文件形态不得落 unverified/provisional（否则次日被 purge_noise 删除重建）");
  });

  it("strict without annotate still drops them (negative control)", async () => {
    const { RuleBasedEntityExtractor } = await import("../src/entity/extractor.js");
    const ex = new RuleBasedEntityExtractor({ strict: true, annotate: false, vocabPath: "/nonexistent.json" });
    const got = await ex.extract("修复了 backfill_event_anchors.py 脚本");
    assert.equal(got.filter((e) => e.provisional).length, 0, "关闭 annotate 须维持旧行为");
  });

  it("annotate does not admit bare generic words (noise guard)", async () => {
    const { RuleBasedEntityExtractor } = await import("../src/entity/extractor.js");
    const ex = new RuleBasedEntityExtractor({ strict: true, annotate: true, vocabPath: "/nonexistent.json" });
    const got = await ex.extract("我们要坚持原则和方法论，做好判据与门禁");
    assert.equal(got.filter((e) => e.provisional).length, 0, "泛词不得进 provisional");
  });

  it("type-family guard rejects person×tool merge", async () => {
    const { kindsMergeable } = await import("../src/entity/types.js");
    assert.equal(kindsMergeable("person", "tool"), false);
    assert.equal(kindsMergeable("person", "asset"), false);
    assert.equal(kindsMergeable("tool", "asset"), true, "同族可合并");
    assert.equal(kindsMergeable("unverified", "person"), true, "过渡态放行");
  });

  it("store refuses cross-family merge and keeps original", async () => {
    const store = new InMemoryEntityStore();
    const p = await store.upsertEntity({ name: "Python", kind: "person" });
    const again = await store.upsertEntity({ name: "Python", kind: "tech" });
    assert.equal(again.id, p.id);
    assert.equal(again.kind, "person", "跨族合并须拒绝，保留原 kind");
  });
});
