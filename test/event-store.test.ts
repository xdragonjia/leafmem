import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqliteDatabase, ensureMemorySubsystemSchema } from "../src/system/sqlite.js";
import { SqliteEventStore } from "../src/event/store.js";

function freshDb() {
  const dir = mkdtempSync(join(tmpdir(), "leafmem-event-"));
  const db = openSqliteDatabase(join(dir, "e.sqlite"));
  ensureMemorySubsystemSchema(db);
  const now = new Date().toISOString();
  const ins = db.prepare(
    "INSERT INTO memory_items (id, scope_type, scope_id, kind, content, summary, confidence, importance, source, tags_json, created_at, updated_at) " +
      "VALUES (?, 'agent', 'workbuddy', 'experience', ?, ?, 0.9, 0.5, 'manual', '[]', ?, ?)",
  );
  return { db, addMemory: (id: string, summary: string) => ins.run(id, "正文", summary, now, now) };
}

describe("SqliteEventStore", () => {
  test("shards of same event attach to one event with business seq", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    for (const [id, n] of [["m1", 1], ["m2", 2], ["m3", 3]] as const) {
      addMemory(id, `[2026-10-25·公司画像吸收批·${n}/3]`);
      store.attach({ memoryId: id, summary: `[2026-10-25·公司画像吸收批·${n}/3]` });
    }
    const got = store.getEventForMemory("m2")!;
    assert.equal(got.event.fragmentCount, 3);
    assert.deepEqual(got.siblings.map((s) => s.memoryId), ["m1", "m3"]);
    // 业务序取分片号，非入库序
    const seqs = db.prepare("SELECT memory_id, seq FROM memory_event_fragments ORDER BY seq").all() as Array<{ memory_id: string; seq: number }>;
    assert.deepEqual(seqs.map((s) => [s.memory_id, s.seq]), [["m1", 1], ["m2", 2], ["m3", 3]]);
    db.close();
  });

  test("attach is idempotent", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "[2026-10-25·同一事件]");
    const a = store.attach({ memoryId: "m1", summary: "[2026-10-25·同一事件]" });
    const b = store.attach({ memoryId: "m1", summary: "[2026-10-25·同一事件]" });
    assert.equal(a, b);
    assert.equal(store.getEvent(a!)!.fragmentCount, 1);
    db.close();
  });

  // 🔴 B365 回归：无分片号片段重 attach 不得抬 seq（旧 bug＝nextSeq 覆写致全库膨胀）
  test("re-attach without fragmentNum keeps seq stable (B365)", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "[2026-10-25·无分片号事件]");
    addMemory("m2", "[2026-10-25·无分片号事件]");
    store.attach({ memoryId: "m1", summary: "[2026-10-25·无分片号事件]" });
    store.attach({ memoryId: "m2", summary: "[2026-10-25·无分片号事件]" });
    const before = db.prepare("SELECT memory_id, seq FROM memory_event_fragments ORDER BY seq").all() as Array<{ memory_id: string; seq: number }>;
    // 模拟 backfill 重跑 3 轮
    for (let i = 0; i < 3; i++) {
      store.attach({ memoryId: "m1", summary: "[2026-10-25·无分片号事件]" });
      store.attach({ memoryId: "m2", summary: "[2026-10-25·无分片号事件]" });
    }
    const after = db.prepare("SELECT memory_id, seq FROM memory_event_fragments ORDER BY seq").all() as Array<{ memory_id: string; seq: number }>;
    assert.deepEqual(after, before);
    assert.equal(store.getEventForMemory("m1")!.event.fragmentCount, 2);
    db.close();
  });

  test("no anchor returns null and creates nothing (negative)", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "普通经验没有锚");
    assert.equal(store.attach({ memoryId: "m1", summary: "普通经验没有锚" }), null);
    assert.equal(store.listEvents().length, 0);
    db.close();
  });

  test("detach prunes empty event (no orphans)", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "[2026-10-25·孤片事件]");
    const id = store.attach({ memoryId: "m1", summary: "[2026-10-25·孤片事件]" })!;
    store.detach("m1");
    assert.equal(store.getEvent(id), null, "空簇须即时清理");
    db.close();
  });

  test("deleting memory cascades fragments (FK)", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "[2026-10-25·级联事件]");
    addMemory("m2", "[2026-10-25·级联事件·2/2]");
    store.attach({ memoryId: "m1", summary: "[2026-10-25·级联事件]" });
    store.attach({ memoryId: "m2", summary: "[2026-10-25·级联事件·2/2]" });
    db.prepare("DELETE FROM memory_items WHERE id = 'm1'").run();
    const n = (db.prepare("SELECT COUNT(*) AS c FROM memory_event_fragments WHERE memory_id='m1'").get() as { c: number }).c;
    assert.equal(n, 0, "删记忆须级联删片段");
    db.close();
  });

  test("summary watermark moves forward (rolling)", () => {
    const { db, addMemory } = freshDb();
    const store = new SqliteEventStore(db);
    addMemory("m1", "[2026-10-25·滚动事件]");
    const id = store.attach({ memoryId: "m1", summary: "[2026-10-25·滚动事件]" })!;
    store.setSummary(id, "摘要一", "结论一", "2026-10-25T10:00:00Z");
    assert.equal(store.getEvent(id)!.summary, "摘要一");
    store.setSummary(id, "摘要二", undefined, "2026-10-25T12:00:00Z");
    const e = store.getEvent(id)!;
    assert.equal(e.summary, "摘要二");
    assert.equal(e.lastSummarizedFragAt, "2026-10-25T12:00:00Z");
    db.close();
  });
});

describe("event card delivery (P0-3 budget coordination)", () => {
  test("card survives tight budget by degrading, not dropping", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-card-"));
    const dbPath = join(dir, "c.sqlite");
    const memory = createLeafMem({ storagePath: dbPath });
    const scope = { type: "agent" as const, id: "workbuddy" };
    // 造 20 片同事件（UUID 索引长度远超 400 预算，正是实测失败场景）
    for (let i = 1; i <= 20; i++) {
      await memory.remember({
        scope, kind: "experience",
        summary: `[2026-10-25·大簇事件测试·${i}/20]`,
        content: `片段${i}独立记录：` + Array.from({length: 40}, (_, k) => `词${i}_${k}`).join(" "),
      });
    }
    const r = await memory.recall({ query: "大簇事件测试", scopes: [scope], maxResults: 8, maxChars: 400 });
    const card = r.layers?.event ?? "";
    assert.ok(card.length > 0, "紧预算下事件卡不得为空（原实现首卡即 break 返回空）");
    assert.ok(card.includes("同一事件"), "须标明同一事件");
    // 簇规模取决于去重后实际存活片数；只要列不下就必须给数量与取全入口
    const ev = memory.getEventFragments(r.hits[0]!.record.id);
    const total = ev?.fragments.length ?? 0;
    const listed = (card.match(/[0-9a-f]{8}-[0-9a-f]{4}/g) ?? []).length;
    if (total - 1 > listed) {
      assert.ok(/另 \d+ 片/.test(card), "列不下须给剩余数量");
      assert.ok(card.includes("action=event"), "取全入口须可执行");
    }
    assert.ok(total >= 2, "本例须为多片簇（分母守卫）");
  });

  test("action=event entry really returns all fragments", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-getall-"));
    const memory = createLeafMem({ storagePath: join(dir, "g.sqlite") });
    const scope = { type: "agent" as const, id: "workbuddy" };
    for (let i = 1; i <= 5; i++) {
      await memory.remember({
        scope, kind: "experience",
        summary: `[2026-11-01·取全测试·${i}/5]`, content: `取全${i}：` + Array.from({length: 40}, (_, k) => `x${i}_${k}`).join(" "),
      });
    }
    const r = await memory.recall({ query: "取全测试", scopes: [scope], maxResults: 8 });
    const got = memory.getEventFragments(r.hits[0]!.record.id);
    assert.equal(got?.fragments.length, 5, "承诺的取全入口必须真返回全簇");
  });

  test("single-fragment memory produces no card (negative)", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-single-"));
    const memory = createLeafMem({ storagePath: join(dir, "s2.sqlite") });
    const scope = { type: "agent" as const, id: "workbuddy" };
    await memory.remember({ scope, kind: "experience", summary: "[2026-11-02·单片事件]", content: "单片事件内容" });
    const r = await memory.recall({ query: "单片事件", scopes: [scope], maxResults: 8 });
    assert.equal(r.layers?.event ?? "", "", "单片无需缝合，不得产卡");
  });
});

describe("event card relevance gate (noise control)", () => {
  test("stopword 2-grams do not count as overlap (negative)", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-gate-"));
    const memory = createLeafMem({ storagePath: join(dir, "gate.sqlite") });
    const rec = { summary: "AI原生企业怎么定义与公文写作规范", content: "正文" } as never;
    // 「怎么」是通用疑问词，不得算主题重叠
    const n = (memory as unknown as { queryOverlapCount(q: string, r: unknown): number })
      .queryOverlapCount("今天天气怎么样", rec);
    assert.equal(n, 0, "停用词 2-gram 不得计入");
  });

  test("real topic words count; single coincidence is below threshold", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-gate2-"));
    const memory = createLeafMem({ storagePath: join(dir, "g2.sqlite") });
    const fn = (memory as unknown as { queryOverlapCount(q: string, r: unknown): number }).queryOverlapCount.bind(memory);
    const rec1 = { summary: "公司画像吸收批 OCR 65件发文消化", content: "" } as never;
    assert.ok(fn("公司画像吸收批 OCR 65件发文消化", rec1) >= 2, "真主题须多词重叠");
    const rec2 = { summary: "纪检审计部推荐小龙为超级个体", content: "" } as never;
    assert.ok(fn("推荐一部电影", rec2) < 2, "单词撞车不得判相关");
  });
});

describe("event relations (P5)", () => {
  test("listRelations returns argument edges with names; card shows them", async () => {
    const { createLeafMem } = await import("../src/core/memory.js");
    const { openSqliteDatabase, ensureMemorySubsystemSchema } = await import("../src/system/sqlite.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-p5-"));
    const dbPath = join(dir, "p5.sqlite");
    const memory = createLeafMem({ storagePath: dbPath });
    const scope = { type: "agent" as const, id: "workbuddy" };
    for (let i = 1; i <= 3; i++) {
      await memory.remember({
        scope, kind: "experience",
        summary: `[2026-12-01·P5关系测试·${i}/3]`,
        content: `P5关系测试片段${i}：` + Array.from({ length: 30 }, (_, k) => `t${i}_${k}`).join(" "),
      });
    }
    const r = await memory.recall({ query: "P5关系测试", scopes: [scope], maxResults: 8 });
    const got = memory.getEventFragments(r.hits[0]!.record.id) as { event: { id: string } };
    const db = openSqliteDatabase(dbPath);
    ensureMemorySubsystemSchema(db);
    // 造实体＋论元边
    db.prepare("INSERT INTO entities (id,name,name_key,aliases_json,kind,created_at,updated_at) VALUES ('ent_t1','测试工具','测试工具','[]','tool','2026-12-01','2026-12-01')").run();
    db.prepare("INSERT INTO event_relations (id,source_event_id,target_entity_id,relation,confidence,evidence,origin,created_at) VALUES ('er_t1',?,'ent_t1','involves',0.8,'P5关系测试片段','llm-event-batch','2026-12-01')").run(got.event.id);
    db.close();
    const rels = memory.eventStore!.listRelations(got.event.id);
    assert.equal(rels.length, 1);
    assert.equal(rels[0]!.targetName, "测试工具");
    const r2 = await memory.recall({ query: "P5关系测试", scopes: [scope], maxResults: 8 });
    assert.ok((r2.layers?.event ?? "").includes("涉及:测试工具"), "事件卡须消费关系边");
  });

  test("event_relations CHECK rejects knowledge-type relations (negative)", async () => {
    const { openSqliteDatabase, ensureMemorySubsystemSchema } = await import("../src/system/sqlite.js");
    const dir = mkdtempSync(join(tmpdir(), "leafmem-p5neg-"));
    const db = openSqliteDatabase(join(dir, "n.sqlite"));
    ensureMemorySubsystemSchema(db);
    assert.throws(() => {
      db.prepare("INSERT INTO event_relations (id,relation,confidence,created_at) VALUES ('x','derives_from',0.8,'2026-12-01')").run();
    }, /CHECK/, "知识型枚举不得进事件关系表");
    db.close();
  });
});

describe("nightly maintenance entry (ownership wiring)", () => {
  test("script exists, syntax-valid, and runs 4 steps in order", async () => {
    const { execFileSync } = await import("node:child_process");
    const { readFileSync } = await import("node:fs");
    const path = new URL("../ops/nightly-maintenance.sh", import.meta.url).pathname;
    // zsh 语法检查仅在本机有 zsh 时跑（CI ubuntu 无 zsh）；顺序/路径判据跨平台必跑
    try { execFileSync("/bin/zsh", ["-n", path]); } catch (e) {
      if ((e as { code?: string }).code !== "ENOENT") throw e;
    }
    const s = readFileSync(path, "utf8");
    // 只核执行行（# 开头是注释，注释顺序不代表执行顺序）
    const execLines = s.split("\n").filter((l) => !l.trim().startsWith("#"));
    const body = execLines.join("\n");
    const order = ["backfill-event-anchors", "build-memory-links", "daily-event-digest", "event-relation-batch"];
    let last = -1;
    for (const step of order) {
      const i = body.indexOf(step);
      assert.ok(i > last, `四步顺序须为 锚→建链→摘要→关系（${step} 位置错）`);
      last = i;
    }
    // 产品化判据：不得依赖 ~/WorkBuddy 本机路径
    assert.ok(!s.includes("WorkBuddy/scripts"), "单入口须用产品内实现，禁本机路径");
  });
});
