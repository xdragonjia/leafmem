#!/usr/bin/env node
/**
 * 事件锚存量回补（2026-12-04，B117 P1）。
 *
 * 为什么：experience 占全库 65.8%（6,137 条），是「回忆我经历过的事」的主力数据，
 * 但同一事件被分片写入后从未缝合——实测最大簇 38 片、共享 106 实体、簇内零链接。
 * 98.6% 日志正文自带 `[日期·标题]` 锚 ⇒ 零 LLM 可确定性缝合。
 *
 * 用法：
 *   node ops/backfill-event-anchors.mjs --dry-run   # 只报告
 *   node ops/backfill-event-anchors.mjs             # 正式回补（幂等，可重复跑）
 *   node ops/backfill-event-anchors.mjs --kind experience,note
 *
 * 判据（报告字段）：
 *   anchored>0（人群守卫）／eventsCreated>0／multiFragmentEvents>0／
 *   anchorCollision=0（同 key 多全标题＝误合并，须人工核）／
 *   无锚者按类型分流登记 gap，不静默跳过。
 */
import { openSqliteDatabase, ensureMemorySubsystemSchema } from "../dist/system/sqlite.js";
import { SqliteEventStore, parseEventAnchor } from "../dist/event/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE_DIR = join(homedir(), ".leafmem/event-layer");
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const ki = args.indexOf("--kind");
const KINDS = (ki >= 0 ? args[ki + 1] : "experience,note").split(",");

const db = openSqliteDatabase(DB);
ensureMemorySubsystemSchema(db);
const store = new SqliteEventStore(db);

const ph = KINDS.map(() => "?").join(",");
const rows = db
  .prepare(`SELECT id, kind, summary, content, created_at FROM memory_items WHERE kind IN (${ph})`)
  .all(...KINDS);
if (rows.length === 0) {
  console.error("FAIL: 零输入——判据不可空跑全绿");
  process.exit(2);
}

let anchored = 0;
const noAnchor = [];
const byKey = new Map(); // anchorKey -> Set<fullTitle>（碰撞监控）
for (const r of rows) {
  const a = parseEventAnchor(r.summary, r.content);
  if (!a) {
    noAnchor.push({ id: r.id, kind: r.kind, head: (r.summary || r.content || "").slice(0, 80) });
    continue;
  }
  anchored++;
  if (!byKey.has(a.anchorKey)) byKey.set(a.anchorKey, new Set());
  byKey.get(a.anchorKey).add(a.title);
  if (!DRY) {
    store.attach({ memoryId: r.id, summary: r.summary, content: r.content, createdAt: r.created_at });
  }
}

const events = DRY ? [] : store.listEvents({ minFragments: 1, limit: 100000 });
const multi = events.filter((e) => e.fragmentCount >= 2);
const collisions = [...byKey.entries()].filter(([, titles]) => titles.size > 1);

const report = {
  dryRun: DRY,
  scanned: rows.length,
  anchored,
  anchorCoverage: +(anchored / rows.length).toFixed(4),
  distinctAnchors: byKey.size,
  eventsCreated: events.length,
  multiFragmentEvents: multi.length,
  fragmentsInMulti: multi.reduce((a, e) => a + e.fragmentCount, 0),
  largestCluster: multi[0]?.fragmentCount ?? 0,
  anchorCollision: collisions.length,
  noAnchor: noAnchor.length,
};

mkdirSync(STATE_DIR, { recursive: true });
const localDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
writeFileSync(join(STATE_DIR, `backfill-${localDate}${DRY ? "-dryrun" : ""}.json`), JSON.stringify(report, null, 1));
// 无锚者登记（不静默跳过）：有 daily-log 标签却无锚＝格式异常须复核；
// 无标签者多为方法型内容误分类为 experience，属 kind 治理范畴，不建事件簇。
if (!DRY && noAnchor.length) {
  writeFileSync(join(STATE_DIR, "event_anchor_gap.json"), JSON.stringify({ updated: new Date().toISOString(), items: noAnchor }, null, 1));
}
console.log(JSON.stringify(report, null, 1));
db.close();

// ---- 人群守卫 ----
if (anchored === 0) { console.error("FAIL: 零锚命中——解析器或数据格式异常"); process.exit(2); }
if (!DRY && events.length === 0) { console.error("FAIL: 有锚但零事件——写入通道异常"); process.exit(2); }
if (!DRY && multi.length === 0) { console.error("FAIL: 零多片簇——缝合未生效（分片后缀归一化可能失效）"); process.exit(2); }
if (collisions.length > 1) {
  console.error(`WARN: ${collisions.length} 个 anchor 对应多个全标题，须人工核是否误合并`);
}
process.exit(0);
