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
