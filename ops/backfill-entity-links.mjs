#!/usr/bin/env node
/**
 * L1 索引覆盖回填（2026-12-03，设计＝leafmem-productization/design/记忆全量利用-召回架构重构设计-20261203.md）
 *
 * 根因：9,219 条记忆中 lesson 22% / decision 20% / principle 20% 无任何实体链接
 * ＝「存了但召不回」的孤岛（HippoRAG 论文错误归因 48% 来自种子缺失，本机同型）。
 *
 * 做法（全部经官方 store API，禁直写 SQLite）：
 *   ①现有 extractor（strict 词表）重跑；
 *   ②兜底：tags 高频专名 / 【】标题专名 / 路径与技能名；
 *   ③仍无命中 → 登记 entity_gap.json（不静默跳过）。
 * 人群守卫：处理条数 >0 且孤岛数必须下降，否则 exit 2。
 *
 * 用法：node ops/backfill-entity-links.mjs [--dry-run] [--limit N] [--kind lesson,principle,decision]
 */
import { SqliteEntityStore, RuleBasedEntityExtractor } from "../dist/entity/index.js";
import { openSqliteDatabase } from "../dist/system/sqlite.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileSync, readFileSync, existsSync } from "node:fs";

const DB = join(homedir(), ".leafmem/memory.sqlite");
const GAP = join(homedir(), ".leafmem/entity_gap.json");
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const limitIdx = args.indexOf("--limit");
const LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) : 0;
const kindIdx = args.indexOf("--kind");
const KINDS = (kindIdx >= 0 ? args[kindIdx + 1] : "lesson,principle,decision,thought,goal,identity,note,preference,experience").split(",");

// 通用词黑名单（防把「教训/系统/问题」这类词建成实体）
const GENERIC = new Set(["教训", "系统", "问题", "记忆", "任务", "用户", "小龙", "小虾", "纪律", "门禁", "设计", "方案", "验证", "测试",
  "daily-log", "user-daily", "mission", "manual", "hist-backfill", "2026", "工作", "方法", "机制", "规则", "内容", "数据"]);

function fallbackEntities(record, vocabKeys) {
  const out = new Map();
  const text = `${record.summary ?? ""}\n${record.content ?? ""}`;
  // ① tags 中的专名（含连字符/英文/≥3字中文），且已在词表或形如资产名
  let tags = [];
  try { tags = JSON.parse(record.tags_json || "[]"); } catch { /* noop */ }
  for (const t of tags) {
    const s = String(t).trim();
    if (!s || GENERIC.has(s) || /^\d{4}(-\d{2})?/.test(s)) continue;
    const looksAsset = /[a-z][a-z0-9]*[-_.][a-z0-9]/i.test(s) || /\.(md|py|ts|json|sh)$/i.test(s);
    if (looksAsset || vocabKeys.has(s.toLowerCase())) out.set(s.toLowerCase(), { name: s, kind: looksAsset ? "asset" : "project" });
  }
  // ② 【标题】中的专名（取前 40 字内的资产样 token）
  const m = text.match(/【(.{4,60}?)】/);
  if (m) {
    for (const tok of m[1].match(/[A-Za-z][A-Za-z0-9_.\-]{2,}/g) ?? []) {
      if (!GENERIC.has(tok)) out.set(tok.toLowerCase(), { name: tok, kind: "asset" });
    }
  }
  // ③ 路径/文件名/技能名
  for (const tok of text.match(/[A-Za-z0-9_\-]+\.(?:md|py|ts|mjs|json|sh)\b/g) ?? []) {
    out.set(tok.toLowerCase(), { name: tok, kind: "asset" });
  }
  for (const tok of text.match(/`([a-z][a-z0-9]+(?:-[a-z0-9]+)+)`/g) ?? []) {
    const s = tok.replace(/`/g, "");
    if (!GENERIC.has(s)) out.set(s.toLowerCase(), { name: s, kind: "tool" });
  }
  // ④ 主题概念兜底（2026-12-03 第二轮）：剩余孤岛的 tags 多为中文主题词（方案评审/内阁团/创作纪律），
  //    内容是「做法/概念」而非命名资产——概念同样是合法索引入口（HippoRAG 节点含概念）。
  //    仅当前三步零命中时启用，每条最多 3 个主题实体，全局复用同名节点防爆炸。
  if (out.size === 0) {
    for (const t of tags) {
      const s = String(t).trim();
      if (!s || GENERIC.has(s) || /^\d/.test(s)) continue;
      if (s.length < 2 || s.length > 12) continue;
      if (/^[a-z]{1,4}$/i.test(s)) continue; // 极短英文通用词（api/bug/sql）跳过
      out.set(`topic:${s.toLowerCase()}`, { name: s, kind: "topic" });
      if (out.size >= 3) break;
    }
  }
  return [...out.values()].slice(0, 8); // 每条最多补 8 个，防实体爆炸
}

const store = new SqliteEntityStore(DB);
const extractor = new RuleBasedEntityExtractor({ strict: true });
const db = openSqliteDatabase(DB);
const vocabKeys = new Set();
try {
  const v = JSON.parse(readFileSync(join(homedir(), ".leafmem/entity-vocab.json"), "utf8"));
  for (const k of Object.keys(v.entities ?? {})) vocabKeys.add(k.toLowerCase());
} catch { /* noop */ }

const placeholders = KINDS.map(() => "?").join(",");
const rows = db.prepare(
  `SELECT id, kind, content, summary, tags_json FROM memory_items
   WHERE kind IN (${placeholders}) AND id NOT IN (SELECT memory_id FROM entity_links)
   ORDER BY CASE kind WHEN 'principle' THEN 0 WHEN 'lesson' THEN 1 WHEN 'decision' THEN 2 ELSE 3 END`,
).all(...KINDS);
const targets = LIMIT > 0 ? rows.slice(0, LIMIT) : rows;

const before = db.prepare(
  `SELECT COUNT(*) c FROM memory_items WHERE kind IN (${placeholders}) AND id NOT IN (SELECT memory_id FROM entity_links)`,
).get(...KINDS).c;

let linked = 0, stillGap = 0, newEntities = 0;
const gaps = [];
for (const r of targets) {
  const text = `${r.summary ?? ""}\n${r.content ?? ""}`;
  let ents = [];
  try { ents = await extractor.extract(text); } catch { ents = []; }
  if (ents.length === 0) ents = fallbackEntities(r, vocabKeys);
  if (ents.length === 0) { stillGap++; gaps.push({ id: r.id, kind: r.kind, head: (r.summary || r.content || "").slice(0, 80) }); continue; }
  if (!DRY) {
    for (const e of ents) {
      const stored = await store.upsertEntity({ name: e.name, kind: e.kind ?? "project", metadata: { source: "backfill-L1-20261203" } });
      await store.link(stored.id, r.id, "mentions", 0.8);
      newEntities++;
    }
  }
  linked++;
}
const after = DRY ? before : db.prepare(
  `SELECT COUNT(*) c FROM memory_items WHERE kind IN (${placeholders}) AND id NOT IN (SELECT memory_id FROM entity_links)`,
).get(...KINDS).c;
db.close();

if (!DRY && gaps.length) {
  const prev = existsSync(GAP) ? JSON.parse(readFileSync(GAP, "utf8")) : { items: [] };
  const seen = new Set(prev.items.map((x) => x.id));
  for (const g of gaps) if (!seen.has(g.id)) prev.items.push(g);
  prev.updated = new Date().toISOString();
  writeFileSync(GAP, JSON.stringify(prev, null, 1));
}

const report = { dryRun: DRY, targets: targets.length, linked, stillGap, entityLinksWritten: newEntities, orphansBefore: before, orphansAfter: after, gapFile: GAP };
console.log(JSON.stringify(report, null, 1));
// 人群守卫
if (targets.length === 0) { console.error("FAIL: 零输入（无待处理孤岛）——判据不可空跑全绿"); process.exit(2); }
if (!DRY && linked > 0 && after >= before) { console.error("FAIL: 处理了记忆但孤岛数未下降"); process.exit(2); }
process.exit(0);