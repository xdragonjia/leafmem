#!/usr/bin/env node
/**
 * 事件层效果 A/B 评测（2026-12-04，B117）。
 *
 * 目的：量化「事件缝合是否真的让我从一片想起整件事」——不是测簇数，是测召回结果差异。
 * 上轮教训：过程指标（簇数/覆盖率）达标 ≠ 效果达成，必须开关对照。
 *
 * 判据：
 *   ①同簇兄弟命中率：关事件层 vs 开事件层，命中片段所属簇的其他片是否进入召回视野
 *     （视野＝hits ∪ 事件卡列出的 id ∪ action=event 可取全簇）
 *   ②事件卡送达率：多片簇查询必须产出事件卡且进入注入层
 *   ③噪声对照：无关查询不得产事件卡
 *
 * 用法：node ops/eval-event-layer.mjs
 */
import { createLeafMem } from "../dist/core/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE = join(homedir(), ".leafmem/event-layer");
const CASES = join(STATE, "eval-cases.json");
if (!existsSync(CASES)) { console.error("FAIL: 缺评测集，先建 eval-cases.json"); process.exit(2); }
const cases = JSON.parse(readFileSync(CASES, "utf8"));
if (cases.length === 0) { console.error("FAIL: 零输入"); process.exit(2); }

const memory = createLeafMem({ storagePath: DB });
const scope = { type: "agent", id: "workbuddy" };
const rows = [];

for (const c of cases) {
  const off = await memory.recall({ query: c.query, scopes: [scope], maxResults: 8, expandGraph: false });
  const on = await memory.recall({ query: c.query, scopes: [scope], maxResults: 8 });
  const cluster = memory.getEventFragments(c.event_id);
  const clusterIds = new Set((cluster?.fragments ?? []).map((f) => f.id));
  const offIds = new Set(off.hits.map((h) => h.record.id));
  const onIds = new Set(on.hits.map((h) => h.record.id));
  const card = on.layers?.event ?? "";
  // 事件卡列出的 id（可 get）＋取全入口存在性
  const cardIds = new Set((card.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []));
  const hasFetchAll = card.includes("action=event");
  const offSibling = [...offIds].filter((id) => clusterIds.has(id)).length;
  const onSibling = [...onIds].filter((id) => clusterIds.has(id)).length;
  // 可达视野：hits ∪ 卡片 id（取全入口存在时视为整簇可达）
  const reachable = hasFetchAll ? clusterIds.size : new Set([...onIds, ...cardIds].filter((id) => clusterIds.has(id))).size;
  rows.push({
    title: c.title.slice(0, 40), clusterSize: clusterIds.size,
    offHits: offIds.size, onHits: onIds.size,
    siblingOff: offSibling, siblingOn: onSibling,
    cardDelivered: card.length > 0, cardIds: cardIds.size, hasFetchAll, reachable,
  });
  process.stderr.write(`  ${c.title.slice(0, 26)} 簇${clusterIds.size} 卡=${card.length > 0} 可达${reachable}\n`);
}

// 噪声对照
const noise = [];
for (const q of ["今天天气怎么样", "红烧肉怎么做", "推荐一部电影"]) {
  const r = await memory.recall({ query: q, scopes: [scope], maxResults: 8 });
  noise.push({ query: q, card: (r.layers?.event ?? "").length > 0 });
}

const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
const report = {
  cases: rows.length,
  cardsDelivered: rows.filter((r) => r.cardDelivered).length,
  fetchAllAvailable: rows.filter((r) => r.hasFetchAll).length,
  siblingHitsOff: sum("siblingOff"), siblingHitsOn: sum("siblingOn"),
  reachableTotal: sum("reachable"), clusterTotal: sum("clusterSize"),
  noiseCards: noise.filter((n) => n.card).length,
  rows, noise,
};
const localDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
writeFileSync(join(STATE, `eval-${localDate}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, rows: rows.slice(0, 4) }, null, 1));

// 人群守卫 + 效果判据
if (report.cardsDelivered === 0) { console.error("FAIL: 多片簇查询零事件卡——缝合未送达"); process.exit(2); }
if (report.reachableTotal <= report.siblingHitsOff) {
  console.error("FAIL: 事件层未扩大可达视野——无效果"); process.exit(2);
}
if (report.noiseCards > 0) { console.error("FAIL: 无关查询产出事件卡——噪声"); process.exit(2); }
process.exit(0);
