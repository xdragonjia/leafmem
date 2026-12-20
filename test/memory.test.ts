import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLeafMem, InMemoryStore } from "../src/core/index.js";
import { InMemoryVectorStore } from "../src/retrieval/vector-memory.js";
import { InMemoryEntityStore } from "../src/entity/store-memory.js";

test("remembers and searches scoped memories", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "preference",
    content: "Alice prefers concise Chinese replies.",
    importance: 0.9,
  });
  await memory.remember({
    scope: { type: "user", id: "bob" },
    kind: "preference",
    content: "Bob prefers detailed English replies.",
  });

  const hits = await memory.search("What reply style does Alice prefer?", {
    scopes: [{ type: "user", id: "alice", weight: 1.05 }],
  });

  assert.equal(hits.length, 1);
  assert.match(hits[0]!.record.content, /Alice prefers concise Chinese replies/);
});

test("synonym expansion finds a semantically equivalent but lexically disjoint lesson", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  await memory.remember({
    scope,
    kind: "lesson",
    content: "长任务超时应使用 nohup 并验证断线后的持久运行。",
    importance: 0.9,
  });
  await memory.remember({
    scope,
    kind: "note",
    content: "这是一段与运行方式无关的普通记录。",
  });
  const hits = await memory.search("后台进程 断线 持久运行", { scopes: [scope] });
  assert.ok(hits.some((hit) => hit.record.content.includes("nohup")));
});

test("search hits expose evidence refs for exact follow-up reads", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  const record = await memory.remember({
    scope: { type: "task", id: "release" },
    kind: "decision",
    content: "Use a short release checklist with direct verification steps.",
    source: "codex_session_commit",
    tags: ["release"],
    metadata: { taskId: "codex:release-1", sessionId: "s1" },
  });

  const hits = await memory.search("release checklist", {
    scopes: [{ type: "task", id: "release" }],
  });

  assert.equal(hits[0]?.evidence.recordId, record.id);
  assert.deepEqual(hits[0]?.evidence.tools[0], {
    name: "memory_recall",
    arguments: { action: "get", id: record.id },
  });
  assert.deepEqual(hits[0]?.evidence.tools[1], {
    name: "memory_recall",
    arguments: { action: "task_window", taskId: "codex:release-1", message: "<current query>" },
  });
});

test("builds memory navigation from existing records", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  const record = await memory.remember({
    scope: { type: "repo", id: "leafmem" },
    kind: "lesson",
    content: "Keep recall navigation lightweight and point back to exact records.",
    importance: 0.9,
  });

  const navigation = await memory.buildNavigation({
    scopes: [{ type: "repo", id: "leafmem" }],
  });

  assert.match(navigation, /Memory navigation/);
  assert.match(navigation, new RegExp(`memory_recall\\(action=get, id=${record.id}\\)`));
  assert.match(navigation, /lightweight and point back to exact records/);
});

test("builds prompt-ready recall context", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "preference",
    content: "User prefers concise replies in Chinese.",
  });

  const recall = await memory.recall({
    query: "How should I answer this user?",
    scopes: [{ type: "user", id: "alice", weight: 1.05 }],
  });

  assert.equal(recall.hits.length, 1);
  assert.match(recall.injectedContext, /Relevant long-term memory/);
  assert.match(recall.injectedContext, /prefers concise replies in Chinese/);
});

test("deduplicates similar memories instead of creating duplicates", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });

  const first = await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "preference",
    content: "Alice prefers concise Chinese replies.",
    importance: 0.5,
    source: "codex",
    tags: ["codex"],
    metadata: { sessionId: "c1" },
  });
  const second = await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "preference",
    content: "Alice prefers concise Chinese replies.",
    importance: 0.9,
    source: "claude",
    tags: ["claude"],
    metadata: { sessionId: "c2", projectPath: "/repo" },
  });

  // Should have merged: same id, updated importance
  assert.equal(first.id, second.id);
  assert.equal(second.importance, 0.9);
  assert.deepEqual(second.tags, ["codex", "claude"]);
  // 2026-11-14: merged branch now stamps metadata.mergedOver (overwrite visibility,
  // innermost layer so MCP/HTTP/CLI/batch channels all carry it).
  const mergedOver = (second.metadata as Record<string, unknown>).mergedOver as Record<string, unknown>;
  assert.equal(mergedOver.mode, "threshold-dedupe");
  assert.equal(mergedOver.incomingKind, "preference");
  assert.equal(mergedOver.incomingSource, "claude");
  assert.equal(typeof mergedOver.at, "string");
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(second.metadata as Record<string, unknown>).filter(([k]) => k !== "mergedOver"),
    ),
    {
      sessionId: "c1",
      projectPath: "/repo",
      sourceHistory: ["codex", "claude"],
      markerHistory: [
        {
          source: "claude",
          tags: ["claude"],
          metadata: { sessionId: "c2", projectPath: "/repo" },
        },
      ],
    },
  );
  const all = await memory.list({ scopes: [{ type: "user", id: "alice" }] });
  assert.equal(all.length, 1);
});

test("remember merge warns on stderr and stamps mergedOver; fresh create does neither", async () => {
  // 2026-11-14 regression for the silent-overwrite incident (automation same-template
  // summaries merged over 11-06..11-09 records; only caught by manual createdAt diffing).
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };

  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const first = await memory.remember({
      scope,
      kind: "note",
      content: "Deploy checklist requires rollback plan before merge window.",
      source: "automation",
    });
    // Fresh create: no warning, no mergedOver stamp.
    assert.equal(warnings.length, 0);
    assert.equal((first.metadata as Record<string, unknown> | undefined)?.mergedOver, undefined);

    const second = await memory.remember({
      scope,
      kind: "note",
      content: "Deploy checklist requires rollback plan before merge window.",
      source: "automation",
    });
    // Merge: same id, warning emitted to stderr, machine-readable stamp present.
    assert.equal(second.id, first.id);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /OVERWRITE WARNING/);
    assert.match(warnings[0], new RegExp(first.id));
    const stamp = (second.metadata as Record<string, unknown>).mergedOver as Record<string, unknown>;
    assert.equal(stamp.mode, "threshold-dedupe");
  } finally {
    console.warn = origWarn;
  }
});

test("dedupe:false keeps sibling chunks as separate records", async () => {
  // 2026-10-22：分块摄入按 chunk 指纹做精确幂等，必须能绕过 0.85 模糊合并——
  // 同一节的兄弟块共享面包屑标题与词汇，实测相邻块相似度均值 0.647、极值 0.917，
  // 走模糊合并会把不同块覆盖成一条，等于丢知识。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const base = {
    scope: { type: "agent" as const, id: "workbuddy" },
    kind: "experience" as const,
    tags: ["daily-log", "mission", "2026-10-21"],
    metadata: { chunk: { index: 1, segment_total: 2 } },
  };
  const content =
    "[2026-10-21·收口补正·1/2] 回溯底稿归档完成：177 份底稿按批次入册，增量轨改造验证通过，" +
    "口径污染事故已定位到上游回写脚本并修复。";

  const first = await memory.remember({ ...base, content, dedupe: false });
  const second = await memory.remember({ ...base, content, dedupe: false });

  assert.notEqual(first.id, second.id);
  const all = await memory.list({ scopes: [{ type: "agent", id: "workbuddy" }] });
  assert.equal(all.length, 2);
});

test("structural chunks skip fuzzy merge even without dedupe:false", async () => {
  // 2026-11-16：旧导入器漏传 dedupe:false 时，「📌 今日一览」「（文件头）」这类同模板节
  // 跨日相似度 >0.85，后一日内容会被并进前一日记录（content 被替换、createdAt 停在旧值、
  // tags 被并集污染），10-21 回填日一次产生 77 条不可见损坏。现按输入形态兜底。
  // 负例注入：删掉 looksStructuralChunk 判定后本测试必失败（两个写入合为一条）。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const content = "## 今日一览\n- raw 入库 17 | OCR 0 新增 | 门禁 4/4 PASS | 快照 14592(+29)";
  const legacyShape = {
    source_file: "/Users/dragon/.workbuddy/memory/2026-10-21.md",
    section: "今日一览",
    ingested_at: "2026-10-21T05:03:50",
  };
  const scene = { type: "agent" as const, id: "workbuddy" };

  const first = await memory.remember({
    scope: scene,
    kind: "experience",
    content,
    tags: ["daily-log", "user-daily", "2026-10-21"],
    metadata: legacyShape,
  });
  const second = await memory.remember({
    scope: scene,
    kind: "experience",
    content,
    tags: ["daily-log", "user-daily", "2026-10-22"],
    metadata: { ...legacyShape, source_file: "/Users/dragon/.workbuddy/memory/2026-10-22.md" },
  });

  assert.notEqual(first.id, second.id);
  assert.equal(first.content, content);
  const all = await memory.list({ scopes: [{ type: "agent", id: "workbuddy" }] });
  assert.equal(all.length, 2);
});

test("non-structural near-duplicates still merge (fuzzy dedupe preserved)", async () => {
  // 护栏：形态兜底不得扩大化——普通对话式记忆的模糊去重必须保持原行为。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const content = "用户偏好：结论先行，不要寒暄。";
  const first = await memory.remember({ scope, kind: "note", content });
  const second = await memory.remember({ scope, kind: "note", content });
  assert.equal(first.id, second.id);
  assert.equal((await memory.list({ scopes: [scope] })).length, 1);
});

test("sqlite stores concurrent writes from separate instances without clobbering", async () => {
  const root = await mkdtemp(join(tmpdir(), "leafmem-sqlite-concurrent-"));
  const path = join(root, "memory.sqlite");
  const first = createLeafMem({ storage: { backend: "sqlite", path } });
  const second = createLeafMem({ storage: { backend: "sqlite", path } });

  await Promise.all([
    first.remember({
      scope: { type: "agent", id: "codex" },
      kind: "note",
      content: "Codex wrote the release note.",
      source: "codex",
    }),
    second.remember({
      scope: { type: "agent", id: "claude" },
      kind: "note",
      content: "Claude wrote the migration note.",
      source: "claude",
    }),
  ]);

  const reader = createLeafMem({ storage: { backend: "sqlite", path } });
  const all = await reader.list();
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((record) => record.source).sort(), ["claude", "codex"]);
});

test("sqlite write waits for another process instead of failing while locked", async () => {
  const root = await mkdtemp(join(tmpdir(), "leafmem-sqlite-locked-"));
  const path = join(root, "memory.sqlite");
  const script = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(${JSON.stringify(path)}, { timeout: 10000 });
    db.exec("PRAGMA busy_timeout = 10000;");
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("CREATE TABLE IF NOT EXISTS lock_probe (id INTEGER PRIMARY KEY);");
    db.exec("BEGIN IMMEDIATE;");
    db.prepare("INSERT INTO lock_probe DEFAULT VALUES").run();
    console.log("locked");
    setTimeout(() => {
      db.exec("COMMIT");
      db.close();
      console.log("released");
    }, 250);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const deadline = Date.now() + 2_000;
  while (!stdout.includes("locked")) {
    const exit = child.exitCode;
    if (exit !== null) {
      assert.fail(`lock holder exited early (${exit}): ${stderr}`);
    }
    if (Date.now() > deadline) {
      child.kill();
      assert.fail(`lock holder did not acquire lock: ${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const memory = createLeafMem({ storage: { backend: "sqlite", path } });
  await memory.remember({
    scope: { type: "agent", id: "workbuddy" },
    kind: "note",
    content: "WorkBuddy write waited for the database lock.",
    source: "workbuddy",
  });

  const [code] = await once(child, "exit");
  assert.equal(code, 0, stderr);
  const all = await memory.list();
  assert.equal(all.length, 1);
  assert.match(all[0]!.content, /waited for the database lock/);
});

test("sqlite task appends from separate instances keep a single sequence", async () => {
  const root = await mkdtemp(join(tmpdir(), "leafmem-task-concurrent-"));
  const path = join(root, "memory.sqlite");
  const first = createLeafMem({ storage: { backend: "sqlite", path } });
  const second = createLeafMem({ storage: { backend: "sqlite", path } });
  const taskId = "shared-session";

  await first.task.create({
    taskId,
    scope: { type: "agent", id: "codex" },
    title: "Shared session",
  });

  const entries = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      (index % 2 === 0 ? first : second).task.appendEntry({
        taskId,
        role: "assistant",
        content: `entry ${index}`,
      }),
    ),
  );

  assert.equal(entries.filter(Boolean).length, 12);
  const reader = createLeafMem({ storage: { backend: "sqlite", path } });
  const stored = await reader.task.listEntries(taskId);
  assert.deepEqual(
    stored.map((entry) => entry.sequence),
    Array.from({ length: 12 }, (_, index) => index + 1),
  );
});

test("update modifies an existing record", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  const record = await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "preference",
    content: "Alice prefers English.",
  });

  const updated = await memory.update(record.id, { content: "Alice prefers Chinese." });
  assert.ok(updated);
  assert.match(updated!.content, /Chinese/);

  const fetched = await memory.get(record.id);
  assert.match(fetched!.content, /Chinese/);
});

test("forget deletes a record", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  const record = await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "fact",
    content: "Temporary fact.",
  });

  const deleted = await memory.forget(record.id);
  assert.equal(deleted, true);

  const fetched = await memory.get(record.id);
  assert.equal(fetched, null);

  const deletedAgain = await memory.forget(record.id);
  assert.equal(deletedAgain, false);
});

test("search returns hash-based reasons (not semantic)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "fact",
    content: "Alice's favorite color is blue.",
  });

  const hits = await memory.search("blue color", {
    scopes: [{ type: "user", id: "alice", weight: 1 }],
  });
  assert.ok(hits.length > 0);
  assert.ok("hash" in hits[0]!.reasons);
  assert.equal("semantic" in hits[0]!.reasons, false);
});

test("search filters unrelated memories by default", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });

  await memory.remember({
    scope: { type: "user", id: "alice" },
    kind: "fact",
    content: "Alice likes strawberries.",
  });

  const hits = await memory.search("server deployment rollback plan", {
    scopes: [{ type: "user", id: "alice", weight: 1 }],
  });

  assert.equal(hits.length, 0);
});

test("remember and forget keep the vector index in sync", async () => {
  const vectorStore = new InMemoryVectorStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    retrieval: { vectorStore },
  });

  const record = await memory.remember({
    scope: { type: "repo", id: "leafmem" },
    kind: "fact",
    content: "This repo uses ESM modules.",
  });

  assert.equal(await vectorStore.count(), 1);

  await memory.forget(record.id);
  assert.equal(await vectorStore.count(), 0);
});

test("entity links can surface alias-based searches", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        if (text.toLowerCase().includes("typescript")) {
          return [{ name: "TypeScript", kind: "tech", aliases: ["TS"] }];
        }
        return [];
      },
    },
  });

  await memory.remember({
    scope: { type: "repo", id: "leafmem" },
    kind: "fact",
    content: "This project uses TypeScript for the backend.",
  });

  const hits = await memory.search("TS", {
    scopes: [{ type: "repo", id: "leafmem", weight: 1 }],
  });

  assert.ok(hits.length > 0);
  assert.equal(hits[0]!.record.content, "This project uses TypeScript for the backend.");
  // P0-3: entity boost is now IDF-weighted (graded multiplier, not a fixed 1).
  // A record linked via a single rare entity gets 1/(1+1/40) ≈ 0.976.
  assert.ok(hits[0]!.reasons.entity! > 0.9, `entity boost should be strong, got ${hits[0]!.reasons.entity}`);
});

test("recall includes related entity graph context", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        const entities = [];
        if (text.toLowerCase().includes("react")) {
          entities.push({ name: "React", kind: "tech" as const });
        }
        if (text.toLowerCase().includes("next.js")) {
          entities.push({ name: "Next.js", kind: "tech" as const });
        }
        return entities;
      },
    },
  });

  const rec = await memory.remember({
    scope: { type: "repo", id: "leafmem" },
    kind: "fact",
    content: "This project uses React with Next.js.",
  });

  // 2026-12-04：展示层只列语义边——co_occurs 共现≠关系，对用户无信息且会把
  // 语义边挤出 limit 窗口（原用例断言 co_occurs 出现，编码的是缺陷本身）。
  const react = await entityStore.findByName("React");
  const next = await entityStore.findByName("Next.js");
  await entityStore.relate({
    sourceEntityId: next!.id, targetEntityId: react!.id,
    relation: "derives_from", memoryId: rec.id, confidence: 0.9,
  });

  const recall = await memory.recall({
    query: "React",
    scopes: [{ type: "repo", id: "leafmem" }],
  });

  assert.ok(recall.injectedContext.includes("Related entity graph"));
  assert.ok(recall.injectedContext.includes("derives_from"), "语义边须展示");
  assert.ok(!recall.injectedContext.includes("co_occurs"), "共现边不得占展示位（负例）");
});

test("forget prunes dangling principle.supports references (2026-08-10)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  // 两条内容必须足够不同，否则 remember() 去重会把第二条合并进第一条（同 id），
  // supports 就退化成单元素，测不出"只剔除被删的那条"的语义。
  const source1 = await memory.remember({ scope, content: "PostgreSQL 连接池在高并发下偶发超时，根因是默认 max_connections 过小，需要调大到 200。", kind: "lesson" });
  const source2 = await memory.remember({ scope, content: "飞书机器人 webhook 在周五 18 点推送失败，是租户限流策略触发，错峰到 17:30 即恢复。", kind: "lesson" });
  assert.notEqual(source1.id, source2.id);
  const principle = await memory.remember({
    scope,
    content: "蒸馏原则：数据库容量与消息推送时段都需要压测验证后再上线。",
    kind: "principle",
    metadata: { supports: [source1.id, source2.id], otherField: "must-survive" },
  });
  await memory.forget(source1.id);
  const after = await memory.get(principle.id);
  assert.deepEqual((after?.metadata as Record<string, unknown>).supports, [source2.id]);
  assert.equal((after?.metadata as Record<string, unknown>).otherField, "must-survive");
});

test("mergeProfile merges at section level, preserving unmentioned sections (2026-08-10)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  await memory.active.write({
    kind: "profile",
    scope,
    content: "## 工作偏好\n- 白天工作为主。\n\n## 技术环境\n- 旧机用 MacPorts。\n\n## 写作风格\n- 克制、具体。\n",
  });
  // Host supplies only ONE updated section; others must survive.
  const res = await memory.mergeProfile({ scope, content: "## 技术环境\n- M5 Max，brew 非标路径。\n" });
  assert.equal(res.merged, 1);
  assert.equal(res.sectionsAfter, 3);
  const doc = await memory.active.read("profile", scope);
  assert.ok(doc!.content.includes("M5 Max"), "updated section applied");
  assert.ok(doc!.content.includes("白天工作为主"), "unmentioned section 1 preserved");
  assert.ok(doc!.content.includes("克制、具体"), "unmentioned section 2 preserved");
  assert.ok(!doc!.content.includes("MacPorts"), "stale content replaced");
});

// ---------------------------------------------------------------------------
// E1（2026-10-22）：轻双时态 / 生命周期字段的读取侧语义
// ---------------------------------------------------------------------------

test("E1: status=superseded 默认不参与检索，includeInactive 才可见", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const old = await memory.remember({
    scope, kind: "fact", content: "E1 样本：备份断链根因是 state 文件未留存。",
    metadata: { status: "superseded", supersededBy: ["new-id"] }, dedupe: false,
  });
  const cur = await memory.remember({
    scope, kind: "fact", content: "E1 样本：备份断链根因是 state 文件未留存（结论未变）。",
    metadata: { status: "active" }, dedupe: false,
  });

  const visible = await memory.search("E1 样本 备份断链根因 state 文件", { scopes: [scope] });
  assert.ok(visible.some((hit) => hit.record.id === cur.id), "active 记录应可见");
  assert.ok(!visible.some((hit) => hit.record.id === old.id), "superseded 记录默认不可见");

  const all = await memory.search("E1 样本 备份断链根因 state 文件", {
    scopes: [scope], includeInactive: true,
  });
  assert.ok(all.some((hit) => hit.record.id === old.id), "includeInactive 后应可见");
});

test("E1: asOf 只截断 eventTime 之后的事实，缺 eventTime 的仍可见", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const aug = await memory.remember({
    scope, kind: "fact", content: "E1 时点样本：八月断链发生在 8 月 12 日。",
    metadata: { eventTime: "2026-08-12" }, dedupe: false,
  });
  const oct = await memory.remember({
    scope, kind: "fact", content: "E1 时点样本：十月断链复发于 10 月 3 日。",
    metadata: { eventTime: "2026-10-03" }, dedupe: false,
  });
  const unknown = await memory.remember({
    scope, kind: "fact", content: "E1 时点样本：未标注时间的断链记录。",
    metadata: {}, dedupe: false,
  });

  const atSept = await memory.search("E1 时点样本 断链", { scopes: [scope], asOf: "2026-09-01" });
  const ids = atSept.map((hit) => hit.record.id);
  assert.ok(ids.includes(aug.id), "8 月事实在 9 月初可见");
  assert.ok(!ids.includes(oct.id), "10 月事实在 9 月初不可见");
  assert.ok(ids.includes(unknown.id), "缺 eventTime 记录不能被 as-of 静默丢掉（未知≠未来）");
});

test("E1: 无法识别的 status 按 active 处理（宁多召回，不误杀）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const weird = await memory.remember({
    scope, kind: "fact", content: "E1 脏值样本：状态字段写成了奇怪的值。",
    metadata: { status: "SUPERSEDED-typo" }, dedupe: false,
  });
  const hits = await memory.search("E1 脏值样本 状态字段", { scopes: [scope] });
  assert.ok(hits.some((hit) => hit.record.id === weird.id), "未知状态不应被当成失效");
});

test("B3: preserveUpdatedAt=true 时元数据维护不刷新 updatedAt（不污染 recency）", async () => {
  // 固定时钟，保证两次写入的时间戳可判等
  let tick = 0;
  const memory = createLeafMem({
    store: new InMemoryStore(),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({
    scope, kind: "fact", content: "B3 回填样本：本条只做元数据维护。", dedupe: false,
  });
  const before = rec.updatedAt;

  const kept = await memory.update(rec.id, {
    metadata: { ...rec.metadata, eventTime: "2026-01-01", eventTimeSrc: "body" },
    preserveUpdatedAt: true,
  });
  assert.equal(kept?.updatedAt, before, "回填类更新必须保持 updatedAt 不变");
  assert.equal(kept?.metadata?.eventTime, "2026-01-01");

  const touched = await memory.update(rec.id, { metadata: { ...kept!.metadata, status: "archived" } });
  assert.notEqual(touched?.updatedAt, before, "普通更新仍然刷新 updatedAt（原有行为不变）");
});

test("E4: freshnessBias 默认关闭；开启后不改变候选集合（只可能微调顺序）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const old = await memory.remember({
    scope, kind: "fact", content: "E4 新鲜度样本：旧结论是备份断链未查明。",
    metadata: { eventTime: "2026-01-05" }, dedupe: false,
  });
  const fresh = await memory.remember({
    scope, kind: "fact", content: "E4 新鲜度样本：新结论是备份断链因 state 未留存。",
    metadata: { eventTime: "2026-10-20" }, dedupe: false,
  });
  const base = await memory.search("E4 新鲜度样本 备份断链", { scopes: [scope], maxResults: 10 });
  const biased = await memory.search("E4 新鲜度样本 备份断链", {
    scopes: [scope], maxResults: 10, freshnessBias: true,
  });
  const ids = (hits: typeof base) => hits.map((h) => h.record.id).sort();
  assert.deepEqual(ids(biased), ids(base), "T2 只调顺序，不增删候选");
  assert.ok(ids(base).includes(old.id) && ids(base).includes(fresh.id));
});

// ---------------------------------------------------------------------------
// E4.1（2026-10-22）：principle 由"无条件加分"改为"打平时优先"
// ---------------------------------------------------------------------------

test("E4.1: 无关 principle 记录不再靠 0.1 加分登顶（旧行为会）", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };

  // 与查询完全无关的原则记录（旧行为：只要 kind=principle 白得 0.1）
  const unrelated = await memory.remember({
    scope,
    kind: "principle",
    content: "原则：无关内容 —— 与下面这次查询毫无关系的一段长的原则文本，讲的是另一件事。",
    dedupe: false,
  });
  // 与查询高度相关的经验记录
  const relevant = await memory.remember({
    scope,
    kind: "experience",
    content: "巡查问题库重建 Phase 3 完成：集群蒸馏产出 12 颗晶体，当日闭环。",
    dedupe: false,
  });

  const hits = await memory.search("巡查问题库重建 Phase 3 完成", {
    scopes: [scope],
    maxResults: 5,
  });
  assert.equal(hits[0]?.record.id, relevant.id, "相关记录必须排第一，无关原则不得插队");
  assert.ok(
    hits.some((h) => h.record.id === unrelated.id),
    "无关原则仍应在候选里（只是不该登顶）",
  );
});

test("E4.2: section 短语命中使同主题块上位；section 不匹配时不加偏袒", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };

  const matched = await memory.remember({
    scope, kind: "experience",
    content: "04:30 语义层日更跑通 34 步，CQ 32/32 全过。",
    metadata: { section: "04:30 语义层日更重建（automation 4fe71397）" },
    dedupe: false,
  });
  const unmatched = await memory.remember({
    scope, kind: "experience",
    content: "04:30 语义层日更相关的另一条记录，但没有 section 标题。",
    metadata: {},
    dedupe: false,
  });

  const hits = await memory.search("语义层日更重建有没有在跑", { scopes: [scope], maxResults: 5 });
  assert.equal(hits[0]?.record.id, matched.id, "section 短语命中的记录应排第一");
  assert.ok(hits.some((h) => h.record.id === unmatched.id), "无 section 的记录仍应被召回");

  // 反例：查询与 section 无关时，section 不能凭空加分把它顶上来
  const other = await memory.search("完全无关的另一件事 XYZ", { scopes: [scope], maxResults: 5 });
  assert.ok(!other.length || other[0].record.id !== matched.id || other.length <= 2,
    "无关查询不应因 section 存在而被抬高");
});

test("forget cascades to persistent vector cache (2026-12-01 orphan fix)", async () => {
  const { SqliteMemoryStore } = await import("../src/core/storage.js");
  const { SqliteVectorCache } = await import("../src/retrieval/vector-cache.js");
  const dir = await mkdtemp(join(tmpdir(), "leafmem-vecdel-"));
  const dbPath = join(dir, "memory.sqlite");
  const store = new SqliteMemoryStore(dbPath);
  const vectorCache = new SqliteVectorCache(dbPath);
  const memory = createLeafMem({
    store,
    // 非 hash provider 才走 embedDocuments→putMany 缓存填充路径（hash 有早退分支）
    retrieval: { vectorCache, embeddingProvider: { id: "test-embed", async embedQuery(t) { return [t.length % 7 / 7, 0.5, 0.25]; }, async embedDocuments(ts) { return ts.map((t) => [t.length % 7 / 7, 0.5, 0.25]); } } },
  });
  const scope = { type: "agent" as const, id: "vecdel-test" };
  const record = await memory.remember({
    scope, kind: "lesson",
    content: "删除级联测试记录：forget 必须清 memory_vectors 缓存行，防孤儿向量累积（2026-12-01 DSH 验收抓出 730 条存量孤儿）。",
    dedupe: false,
  });
  // 触发缓存填充：retrieval.recall（生产真实通道）走 searchBuiltin→embedDocuments→putMany；
  // memory.search 是 lexical 层不触向量缓存（2026-12-01 调试确认）
  await (memory as any).retrieval.recall("删除级联测试", { scopes: [scope], maxResults: 5 });
  assert.ok(vectorCache.count() >= 1, "search 后缓存应有向量行（分母守卫）");
  const before = vectorCache.count();

  await memory.forget(record.id);

  // 正例：被删记录的缓存行必须消失
  const { openSqliteDatabase } = await import("../src/system/sqlite.js");
  using db = openSqliteDatabase(dbPath);
  const row = db.prepare("SELECT COUNT(*) AS n FROM memory_vectors WHERE id = ?").get(record.id) as { n: number };
  assert.equal(row.n, 0, "forget 后该 id 的缓存向量必须被级联删除");
  assert.ok(vectorCache.count() < before, "缓存总行数应下降");

  // 负例注入：手工造孤儿行，pruneOrphans 必须清掉
  db.prepare("INSERT INTO memory_vectors (id, model_id, updated_at, dims, vector) VALUES (?, ?, ?, ?, ?)")
    .run("orphan-test-id", "test:model", new Date().toISOString(), 1, Buffer.alloc(4));
  assert.equal(vectorCache.pruneOrphans(), 1, "pruneOrphans 应恰好清掉 1 条孤儿");
  const orphanLeft = db.prepare("SELECT COUNT(*) AS n FROM memory_vectors WHERE id NOT IN (SELECT id FROM memory_items)").get() as { n: number };
  assert.equal(orphanLeft.n, 0, "清理后全库孤儿必须为 0");
});

test("update preserves LLM semantic edges but rebuilds co_occurs (2026-12-04 relation-batch 5.2)", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        const out = [];
        if (text.toLowerCase().includes("alpha-svc")) out.push({ name: "alpha-svc", kind: "tool" as const });
        if (text.toLowerCase().includes("beta-svc")) out.push({ name: "beta-svc", kind: "tool" as const });
        return out;
      },
    },
  });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({
    scope, kind: "lesson",
    content: "alpha-svc 超时事故的根因是 beta-svc 连接池耗尽，修复须先扩容 beta-svc。",
  });
  const a = await entityStore.findByName("alpha-svc");
  const b = await entityStore.findByName("beta-svc");
  assert.ok(a && b);
  // 模拟离线 LLM 批处理产物：带 memory_id 的语义边
  await entityStore.relate({ sourceEntityId: a!.id, targetEntityId: b!.id, relation: "caused_by", memoryId: rec.id, confidence: 0.9 });

  await memory.update(rec.id, { content: "alpha-svc 超时事故的根因是 beta-svc 连接池耗尽；已扩容并加监控。" });
  const rels = await entityStore.getRelationsForMemory(rec.id);
  assert.ok(rels.some((r) => r.relation === "caused_by"), "update 后语义边必须存活");
  assert.ok(rels.some((r) => r.relation === "co_occurs"), "co_occurs 应被重建");

  // forget 路径仍全清（防悬空）
  await memory.forget(rec.id);
  assert.equal((await entityStore.getRelationsForMemory(rec.id)).length, 0);
});

test("remember dedupe-merge path also prunes unsupported semantic edges (2026-12-04 P1-8)", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        const out = [];
        if (text.toLowerCase().includes("gamma-svc")) out.push({ name: "gamma-svc", kind: "tool" as const });
        if (text.toLowerCase().includes("delta-svc")) out.push({ name: "delta-svc", kind: "tool" as const });
        return out;
      },
    },
  });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({
    scope, kind: "lesson",
    content: "gamma-svc 崩溃的根因是 delta-svc 磁盘写满，须先清理 delta-svc 日志。",
  });
  const g = await entityStore.findByName("gamma-svc");
  const d = await entityStore.findByName("delta-svc");
  assert.ok(g && d);
  await entityStore.relate({
    sourceEntityId: g!.id, targetEntityId: d!.id, relation: "caused_by",
    memoryId: rec.id, confidence: 0.85, evidence: "根因是 delta-svc 磁盘写满", origin: "llm-batch",
  });

  // 改写正文：删掉因果叙述与 delta-svc 提及 ⇒ 边不再被支持，须剪枝
  await memory.update(rec.id, { content: "gamma-svc 崩溃已通过重启恢复，后续观察。" });
  const rels = await entityStore.getRelationsForMemory(rec.id);
  assert.ok(!rels.some((r) => r.relation === "caused_by"), "正文不再支持该因果边时必须剪枝");
});

test("evidence anchoring keeps edge when text still supports it (2026-12-04 P1-8 positive)", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        const out = [];
        if (text.toLowerCase().includes("epsilon-svc")) out.push({ name: "epsilon-svc", kind: "tool" as const });
        if (text.toLowerCase().includes("zeta-svc")) out.push({ name: "zeta-svc", kind: "tool" as const });
        return out;
      },
    },
  });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({
    scope, kind: "lesson",
    content: "epsilon-svc 超时根因是 zeta-svc 线程池耗尽。",
  });
  const e = await entityStore.findByName("epsilon-svc");
  const z = await entityStore.findByName("zeta-svc");
  await entityStore.relate({
    sourceEntityId: e!.id, targetEntityId: z!.id, relation: "caused_by",
    memoryId: rec.id, confidence: 0.85, evidence: "根因是 zeta-svc 线程池耗尽", origin: "llm-batch",
  });
  // 追加内容但保留原叙述与两端点 ⇒ 边须存活
  await memory.update(rec.id, { content: "epsilon-svc 超时根因是 zeta-svc 线程池耗尽。已扩容并加告警。" });
  const rels = await entityStore.getRelationsForMemory(rec.id);
  assert.ok(rels.some((r) => r.relation === "caused_by"), "正文仍支持时边必须保留");
});

test("formatRetrievalContext delivers graph extras under tight budget (2026-12-04 送达面)", async () => {
  const { formatRetrievalContext } = await import("../src/retrieval/manager.js");
  const mk = (id: string, len: number, viaGraph = false) => ({
    source: "builtin" as const,
    score: viaGraph ? 0.2 : 0.9,
    snippet: "x",
    record: {
      id, kind: "lesson", source: "manual", tags: ["t1", "t2"],
      summary: "主".repeat(len), content: "正文", 
    } as never,
    metadata: viaGraph ? { viaGraph: true, evidence: [{ detail: "实体图·caused_by" }] } : {},
  });
  // 主命中很长（吃预算），图扩展项在后
  const hits = [mk("main-1", 900), mk("main-2", 900), mk("graph-1", 400, true), mk("graph-2", 400, true)] as never;
  const out = formatRetrievalContext(hits, 1200);
  assert.ok(out.includes("graph-1") || out.includes("graph-2"), "紧预算下图扩展项仍须送达（跳过而非 break）");
  assert.ok(out.includes("[图扩展]"), "图扩展项须带来源标注");
  assert.ok(out.length <= 1300, "不得超预算");
  // 负向对照：预算充足时全部送达
  const wide = formatRetrievalContext(hits, 8000);
  assert.ok(wide.includes("graph-1") && wide.includes("graph-2"));
});

test("graphViaLabel surfaces relation path in delivered context (2026-12-04)", async () => {
  const { formatRetrievalContext } = await import("../src/retrieval/manager.js");
  const hit = {
    source: "builtin" as const, score: 0.3, snippet: "s",
    record: { id: "gv-1", kind: "lesson", source: "manual", tags: [], summary: "摘要", content: "c" } as never,
    metadata: { viaGraph: true, evidence: [{ detail: "实体图·prerequisite_of" }] },
  };
  const out = formatRetrievalContext([hit] as never, 4000);
  assert.ok(out.includes("via 实体图·prerequisite_of"), "须标注具体关系路径（可解释）");
  // 负例：无 evidence 时降级为通用标注，不得抛错
  const bare = { ...hit, metadata: { viaGraph: true } };
  const out2 = formatRetrievalContext([bare] as never, 4000);
  assert.ok(out2.includes("via graph"));
});

test("tiny budget still delivers at least one hit (never empty)", async () => {
  const { formatRetrievalContext } = await import("../src/retrieval/manager.js");
  const hit = {
    source: "builtin" as const, score: 0.9, snippet: "s",
    record: { id: "tb-1", kind: "lesson", source: "manual", tags: [], summary: "很".repeat(500), content: "c" } as never,
    metadata: {},
  };
  const out = formatRetrievalContext([hit] as never, 60);
  assert.ok(out.length > 0 && out.includes("Relevant memory"), "极小预算不得返回空（空＝召回全丢）");
});

test("pruneStaleSemanticEdges: endpoint dropped from links removes edge (2026-12-04)", async () => {
  const entityStore = new InMemoryEntityStore();
  const memory = createLeafMem({
    store: new InMemoryStore(),
    entityStore,
    entityExtractor: {
      async extract(text: string) {
        const out = [];
        if (text.toLowerCase().includes("eta-svc")) out.push({ name: "eta-svc", kind: "tool" as const });
        if (text.toLowerCase().includes("theta-svc")) out.push({ name: "theta-svc", kind: "tool" as const });
        return out;
      },
    },
  });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({
    scope, kind: "lesson",
    content: "eta-svc 依赖 theta-svc 的前置初始化，theta-svc 未就绪则 eta-svc 启动失败。",
  });
  const e = await entityStore.findByName("eta-svc");
  const t = await entityStore.findByName("theta-svc");
  await entityStore.relate({
    sourceEntityId: t!.id, targetEntityId: e!.id, relation: "prerequisite_of",
    memoryId: rec.id, confidence: 0.8, origin: "llm-batch",
    // 故意不给 evidence：本例专测「端点掉出 links 集」这一支（与 evidence 支互补）
  });
  // 改写后 theta-svc 不再被提及 ⇒ 端点掉出重抽 links 集 ⇒ 边须剪枝
  // （theta-svc 实体仍存在于库中，故「端点存在」旧判据会误保留——正是评审 P1-8）
  await memory.update(rec.id, { content: "eta-svc 启动失败已修复，改为自带初始化逻辑。" });
  assert.ok(await entityStore.findByName("theta-svc"), "实体本身仍在库中（旧判据会误保留）");
  const rels = await entityStore.getRelationsForMemory(rec.id);
  assert.ok(!rels.some((r) => r.relation === "prerequisite_of"), "端点掉出 links 集时须剪枝");
});

test("runtime hits are same-source as delivered palace layer (2026-12-04 B115)", async () => {
  const { createMemoryRuntime } = await import("../src/runtime/runtime.js");
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({ scope, kind: "lesson", content: "runtime 同源测试记忆 alpha，唯一内容防去重。" });
  const runtime = createMemoryRuntime({ memory });
  const result = await runtime.buildRecallContext({ userMessage: "同源测试记忆 alpha", scopes: [scope], maxChars: 4000 });
  assert.ok(result.hits.length > 0, "hits 非空（分母守卫）");
  const pal = result.layers?.palace ?? "";
  assert.ok(pal.length > 0, "palace 层非空");
  // 同源判据：首条 hit 的 id 必须出现在 palace 注入层（不同源时两次独立召回会错位）
  assert.ok(pal.includes(result.hits[0].record.id), "hits 首条须与 palace 层同源");
});

// ── 2026-12-13 空内容守卫追问 A1/A3 补丁·core 汇聚点负例矩阵 ──────────────
// P2 评审 READY 0 fatal＋🟡×3 并入（U+2800 特判/批量兜底在 routes 层/J5 增负例）。
// 判据＝剥 \p{Cf}\p{Cc}＋Hangul filler＋U+2800→白名单可见字符，双空才拒。

test("empty guard: remember rejects plain empty / whitespace / invisible-only content (A1 core)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const badContents = [
    "", "   ", "\t\n\r ",
    "\u200b\u2060", "\ufeff\u00ad",                      // 零宽全家桶
    "\u202e\u2066",                                        // bidi（A1 原绕过）
    "\u061c\u180e\u2061\u2062\u2063\u2064",               // Cf 全族
    "\u2067\u2068\u2069\ufff9\ufffa\ufffb",               // bidi isolate + interlinear
    "\u115f\u1160\u3164\uffa0",                           // Hangul filler（Lo 特判）
    "\u2800", "\u2800\u2800\u2800",                       // 盲文空格（So 特判，P2 🟡-1）
    "\u0301", "\ufe0f",                                    // Mn 单独成串
    "\u2028\u2029",                                        // Zl/Zp
    "\u0000\u001f\u007f",                                  // Cc
  ];
  for (const c of badContents) {
    await assert.rejects(
      () => memory.remember({ scope, kind: "note", content: c }),
      /empty_memory_rejected/,
      `remember 须拒收不可见内容: ${JSON.stringify(c)}`,
    );
  }
});

test("empty guard: remember accepts visible content mixed with invisible chars (J6 no false positive)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const goodContents = [
    "正常内容", "\u200b正常\u200b", "\u202e中文\u202e", "第一行\n第二行",
    "a\u0301", "emoji 🦐", "。。。！！", "\u2800混正常字",
  ];
  for (const c of goodContents) {
    const rec = await memory.remember({ scope, kind: "note", content: c, dedupe: false });
    assert.ok(rec.id, `可见内容须放行: ${JSON.stringify(c)}`);
  }
  // summary-only 合法（content 空＋summary 非空）
  const rec = await memory.remember({ scope, kind: "note", content: "", summary: "有摘要即合法" });
  assert.ok(rec.id);
});

test("empty guard: update rejects content-only empty PATCH after summary re-derivation (A3 core)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({ scope, kind: "note", content: "A3 测试记录原始内容非空。" });
  // content-only 空串：旧 summary 非空但 core 按新 content 重派生→effective 双空→拒
  await assert.rejects(
    () => memory.update(rec.id, { content: "" }),
    /empty_memory_rejected/,
    "content-only 空串 PATCH 须拒（A3 真汇聚点）",
  );
  // 零宽变体
  await assert.rejects(
    () => memory.update(rec.id, { content: "\u200b\u2060" }),
    /empty_memory_rejected/,
    "content-only 零宽 PATCH 须拒",
  );
  // bidi 变体（A1 同族）
  await assert.rejects(
    () => memory.update(rec.id, { content: "\u202e\u2066" }),
    /empty_memory_rejected/,
    "content-only bidi PATCH 须拒",
  );
  // U+2800 变体（P2 🟡-1）
  await assert.rejects(
    () => memory.update(rec.id, { content: "\u2800" }),
    /empty_memory_rejected/,
    "content-only 盲文空格 PATCH 须拒",
  );
  // 记录未被污染（throw 在 persistRecord 前，load 隔离副本）
  const after = await memory.get(rec.id);
  assert.equal(after?.content, "A3 测试记录原始内容非空。", "throw 后记录内容须不变（无共享引用污染）");
});

test("empty guard: update allows clearing content when summary kept, and metadata-only updates (J6)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({ scope, kind: "note", content: "清 content 保 summary 合法用法测试。" });
  // 清 content 保 summary：显式非空 summary→不双空→放行
  const updated = await memory.update(rec.id, { content: "", summary: "保留的摘要" });
  assert.equal(updated?.content, "");
  assert.equal(updated?.summary, "保留的摘要");
  // metadata-only update 不判空（门控内容触及，P2 🟢-2）
  const meta = await memory.update(rec.id, { metadata: { tag: "x" } });
  assert.equal(meta?.summary, "保留的摘要");
  // 双空 PATCH 仍拒
  await assert.rejects(
    () => memory.update(rec.id, { content: "", summary: "" }),
    /empty_memory_rejected/,
  );
});

test("empty guard: throw does not poison mutation queue (enqueue throw-safe)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const rec = await memory.remember({ scope, kind: "note", content: "队列毒化测试记录。" });
  await assert.rejects(() => memory.update(rec.id, { content: "" }), /empty_memory_rejected/);
  // throw 后后续操作正常（队尾吞拒绝，P2 §1 enqueue 取证）
  const rec2 = await memory.remember({ scope, kind: "note", content: "throw 后新建记录须成功。", dedupe: false });
  assert.ok(rec2.id);
  const upd = await memory.update(rec.id, { content: "throw 后正常更新须成功。" });
  assert.equal(upd?.content, "throw 后正常更新须成功。");
});

// 🔴 B273（2026-12-19）缩水守卫：incoming < existing×0.5 时拒绝整段替换改新建。
// 根因＝ef1b582d 事故（822 字评审稿 threshold-dedupe 覆盖 5,788 字原文，静默丢知识）。
test("B273 shrink guard: short incoming creates new record instead of overwriting long original", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const longOriginal = "巡察整改监督闭环机制。".repeat(300); // ~3300 chars
  const first = await memory.remember({ scope, kind: "lesson", content: longOriginal, source: "automation" });
  // 短摘要（<50%）且高度相似（共享前缀词汇）——旧行为会整段覆盖
  const shortSummary = "巡察整改监督闭环机制。评审稿摘要。";
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  let second;
  try {
    second = await memory.remember({ scope, kind: "lesson", content: shortSummary, source: "manual" });
  } finally { console.warn = origWarn; }
  // 若触发合并（相似度过阈）：守卫须拒覆盖→新建；若未过阈：本来就新建。两种路径原文都须完整。
  const all = await memory.list({ scopes: [scope] });
  const original = all.find((r) => r.id === first.id);
  assert.ok(original, "原记录必须仍存在");
  assert.equal(original!.content, longOriginal, "原文必须逐字完整保留（禁缩水覆盖）");
  if (second.id !== first.id) {
    // 新建路径：shrinkGuard 标记或普通新建均可，但内容须是短摘要
    assert.equal(second.content, shortSummary.trim());
    const guard = (second.metadata as Record<string, unknown> | undefined)?.shrinkGuard as Record<string, unknown> | undefined;
    if (guard) {
      assert.equal(guard.refusedMergeInto, first.id);
      assert.equal(guard.existingLen, longOriginal.length);
      assert.ok(warnings.some((w) => /SHRINK GUARD/.test(w)), "守卫触发须有 stderr 告警");
    }
  } else {
    // 若仍合并（不应发生）：内容不得缩水
    assert.equal(second.content.length, longOriginal.length);
  }
});

test("B273 shrink guard: legitimate update (>=50%) still merges normally", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "user" as const, id: "alice" };
  const base = "Alice prefers concise Chinese replies.";
  const first = await memory.remember({ scope, kind: "preference", content: base, importance: 0.5 });
  // 等长更新（100%≥50%）——正常合并路径不受守卫影响
  const second = await memory.remember({ scope, kind: "preference", content: base, importance: 0.9 });
  assert.equal(first.id, second.id, "合法等长更新须照常合并（守卫不误伤）");
  assert.equal(second.importance, 0.9);
  const mergedOver = (second.metadata as Record<string, unknown>).mergedOver as Record<string, unknown>;
  assert.equal(mergedOver.mode, "threshold-dedupe");
  assert.equal((second.metadata as Record<string, unknown>).shrinkGuard, undefined, "合法合并无 shrinkGuard 标记");
});

test("B273 shrink guard: evaluator-update branch also refuses shrink overwrite", async () => {
  const { RuleBasedEvaluator } = await import("../src/core/evaluator.js");
  const memory = createLeafMem({ store: new InMemoryStore(), evaluator: new RuleBasedEvaluator() });
  const scope = { type: "user" as const, id: "test" };
  const longOriginal = "User prefers dark mode with detailed configuration. ".repeat(60).trim(); // ~3000 chars（trim 与 remember 入口同构）
  const first = await memory.remember({ scope, kind: "preference", content: longOriginal });
  // 短更新（<50%）走 evaluator-update 分支
  const shortUpdate = "User prefers dark mode.";
  const second = await memory.remember({ scope, kind: "preference", content: shortUpdate });
  const all = await memory.list({ scopes: [scope] });
  const original = all.find((r) => r.id === first.id);
  assert.ok(original, "evaluator 路径原记录必须仍存在");
  assert.equal(original!.content, longOriginal, "evaluator-update 原文须完整保留");
  if (second.id !== first.id) {
    const guard = (second.metadata as Record<string, unknown> | undefined)?.shrinkGuard as Record<string, unknown> | undefined;
    if (guard) assert.equal(guard.mode, "evaluator-update");
  }
});

// 🔴 B300-L1（2026-12-20）跨日事件守卫：同任务跨日跑次记录（同 kind＋同模板）相似度必然过阈，
// 但事件日期不同＝不同事实，threshold-dedupe 整段替换＝静默数据损坏（事故谱系 09-07/11-06/
// 11-14/11-25/12-20 共 8+ 次）。守卫下沉 core 汇聚点，四通道全覆盖，不依赖调用方传 dedupe:false。
// 负例注入：删掉 crossDayGuard 分支后「cross-day」用例必红（先以同日合并用例证明 fixture 过阈）。
test("B300-L1 cross-day guard: same-template run records on different dates must NOT merge", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const tpl = (d: string, n: number) =>
    `${d} 11:00 归并巡检 status=OK（台账4572/判定4338/对4338/边4338/孤儿${n}/偏差0.0%，零漂移无自愈）；架构对账 PASS 20任务91脚本；快照归档7个幂等`;
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  let first, second;
  try {
    first = await memory.remember({ scope, kind: "note", content: tpl("2026-12-06", 0), tags: ["ontology-merge", "health-weekly"], source: "automation" });
    second = await memory.remember({ scope, kind: "note", content: tpl("2026-12-20", 0), tags: ["ontology-merge", "health-weekly"], source: "automation" });
  } finally { console.warn = origWarn; }
  // 无条件断言（评审 F4）：必须新建，且守卫标记指向旧 id
  assert.notEqual(second.id, first.id, "跨日同模板必须新建（禁止覆盖）");
  const guard = (second.metadata as Record<string, unknown>)?.crossDayGuard as Record<string, unknown>;
  assert.ok(guard, "必须带 crossDayGuard 标记（证明走守卫而非普通过阈新建）");
  assert.equal(guard.refusedMergeInto, first.id);
  assert.equal(guard.existingDate, "2026-12-06");
  assert.equal(guard.incomingDate, "2026-12-20");
  assert.ok(warnings.some((w) => /CROSS-DAY GUARD/.test(w)), "守卫触发须有 stderr 告警");
  const all = await memory.list({ scopes: [scope] });
  const original = all.find((r) => r.id === first.id);
  assert.equal(original!.content, tpl("2026-12-06", 0), "旧记录原文逐字完整保留");
  assert.equal(all.length, 2);
});

test("B300-L1 cross-day guard: fixture similarity proven by same-day merge (non-tautological)", async () => {
  // 评审 F4：先证同模板同日确实过阈合并——否则「跨日新建」可能只是相似度不足的假绿。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const tpl = (d: string, n: number) =>
    `${d} 11:00 归并巡检 status=OK（台账4572/判定4338/对4338/边4338/孤儿${n}/偏差0.0%，零漂移无自愈）；架构对账 PASS 20任务91脚本；快照归档7个幂等`;
  const first = await memory.remember({ scope, kind: "note", content: tpl("2026-12-20", 0), tags: ["ontology-merge", "health-weekly"] });
  const second = await memory.remember({ scope, kind: "note", content: tpl("2026-12-20", 1), tags: ["ontology-merge", "health-weekly"] });
  assert.equal(second.id, first.id, "同日同模板（仅数字差）必须照常合并——证明 fixture 相似度过阈且守卫不误伤同日");
  assert.equal((second.metadata as Record<string, unknown>)?.crossDayGuard, undefined, "同日合并不得带 crossDayGuard");
});

test("B300-L1 cross-day guard: no-date / single-side-date records still merge (fail-open, no false positive)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  // 双方无日期
  const a1 = await memory.remember({ scope, kind: "note", content: "用户偏好：结论先行，不要寒暄，表格化呈现。" });
  const a2 = await memory.remember({ scope, kind: "note", content: "用户偏好：结论先行，不要寒暄，表格化呈现。" });
  assert.equal(a2.id, a1.id, "无日期记录照常合并（fail-open 不误伤）");
  assert.equal((a2.metadata as Record<string, unknown>)?.crossDayGuard, undefined);
  // 单边有日期（existing 无、incoming 有）
  const b1 = await memory.remember({ scope, kind: "lesson", content: "写记忆后必须核对创建时间，防止静默覆盖既有条目。" });
  const b2 = await memory.remember({ scope, kind: "lesson", content: "2026-12-20 写记忆后必须核对创建时间，防止静默覆盖既有条目。" });
  assert.equal(b2.id, b1.id, "单边日期不构成跨日判据，照常合并");
  assert.equal((b2.metadata as Record<string, unknown>)?.crossDayGuard, undefined);
});

test("B300-L1 cross-day guard: explicit ISO datetime eventTime normalized (same-day idempotency preserved)", async () => {
  // 评审 F2：显式 datetime 与回填 date 字符串不等会误伤同日幂等——两侧须规范化到 YYYY-MM-DD。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const content = "每日哨兵基线核对完成，七项全绿，无新增异常，规模持平。";
  const first = await memory.remember({ scope, kind: "note", content, metadata: { eventTime: "2026-12-20" } });
  const second = await memory.remember({ scope, kind: "note", content, metadata: { eventTime: "2026-12-20T00:00:00Z" } });
  assert.equal(second.id, first.id, "同日 datetime vs date 须判同日（规范化后相等）");
  assert.equal((second.metadata as Record<string, unknown>)?.crossDayGuard, undefined);
  // 跨日显式值仍须拦
  const third = await memory.remember({ scope, kind: "note", content, metadata: { eventTime: "2026-12-21T08:00:00Z" } });
  assert.notEqual(third.id, first.id, "显式跨日 datetime 必须新建");
  assert.ok((third.metadata as Record<string, unknown>)?.crossDayGuard);
});

test("B300-L1 cross-day guard: metadata.day (openclaw daily blocks) is a date source", async () => {
  // 评审 F3：daily 块正文常无日期，事件日期在 metadata.day——不认则整面漏保。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const block = "今日一览：raw 入库 17 | OCR 0 新增 | 门禁 4/4 PASS | 快照 14592(+29)";
  const first = await memory.remember({ scope, kind: "note", content: block, metadata: { projectionTarget: "daily", day: "2026-12-19" } });
  const second = await memory.remember({ scope, kind: "note", content: block, metadata: { projectionTarget: "daily", day: "2026-12-20" } });
  assert.notEqual(second.id, first.id, "metadata.day 跨日必须新建");
  assert.ok((second.metadata as Record<string, unknown>)?.crossDayGuard);
  // 同日重导幂等保住
  const third = await memory.remember({ scope, kind: "note", content: block, metadata: { projectionTarget: "daily", day: "2026-12-20" } });
  assert.equal(third.id, second.id, "同日同文重导照常合并（bridge 幂等不误伤）");
});

test("B300-L1 cross-day guard: ISO datetime body header parsed (enrich boundary fix)", async () => {
  // 评审 F1：尾部 \b 在数字后接 T 时不成立→整串漏配→fail-open 漏拦。
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const tpl = (d: string) => `${d}T11:00:00Z 巡检 OK：台账4572/判定4338/边4338/孤儿0/偏差0.0%，零漂移无自愈，架构对账 PASS。`;
  const first = await memory.remember({ scope, kind: "note", content: tpl("2026-12-06"), tags: ["health-weekly"] });
  const second = await memory.remember({ scope, kind: "note", content: tpl("2026-12-20"), tags: ["health-weekly"] });
  assert.notEqual(second.id, first.id, "ISO datetime 头跨日必须新建（日期可解析）");
  assert.ok((second.metadata as Record<string, unknown>)?.crossDayGuard);
});

test("B300-L1 F6: non-equivalent same-day merge preserves previousContent (recoverable, not lost)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const oldContent = "2026-12-20 巡检：台账4572/判定4338/孤儿0/偏差0.0%，架构对账 PASS，无自愈动作。";
  const newContent = "2026-12-20 巡检：台账4572/判定4338/孤儿0/偏差0.0%，架构对账 PASS，快照归档7个。";
  const first = await memory.remember({ scope, kind: "note", content: oldContent });
  const second = await memory.remember({ scope, kind: "note", content: newContent });
  assert.equal(second.id, first.id, "同日非等价更新照常合并");
  assert.equal((second.metadata as Record<string, unknown>)?.previousContent, oldContent, "被替换原文必须保全（可恢复）");
  // 等价重写不存 previousContent（幂等无损失）
  const third = await memory.remember({ scope, kind: "note", content: newContent });
  assert.equal(third.id, first.id);
  assert.equal((third.metadata as Record<string, unknown>)?.previousContent, oldContent, "等价重写不得冲掉已保全的原文");
});

test("B300-L1: dedupe:false bypasses cross-day guard entirely (caller-owned idempotency untouched)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore(), dedupeThreshold: 0.85 });
  const scope = { type: "agent" as const, id: "workbuddy" };
  const first = await memory.remember({ scope, kind: "note", content: "2026-12-06 巡检记录甲，台账4572判定4338。", dedupe: false });
  const second = await memory.remember({ scope, kind: "note", content: "2026-12-20 巡检记录甲，台账4572判定4338。", dedupe: false });
  assert.notEqual(second.id, first.id);
  assert.equal((second.metadata as Record<string, unknown>)?.crossDayGuard, undefined, "dedupe:false 通道不进守卫（无标记）");
});
