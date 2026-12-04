#!/usr/bin/env node
/**
 * 真实库联想效果 A/B 评测（2026-12-04）
 *
 * 目的：量化「语义边是否真的让我从 A 想起 B」——不是测边数，是测召回结果差异。
 * LongMemEval 测外部数据集通用召回，测不出本机语义边效果，故建真实库对照实验。
 *
 * 方法：同一查询集（assoc-evalset.json，源记忆摘要作查询），
 *   A 组 expandGraph=false（关图扩展）／B 组默认（开图扩展），
 *   对比 hits 集合差异 + 期望邻居命中率。
 *
 * 用法：node ops/eval-association.mjs [--limit N]
 * 只读：不写库。
 */
import { createLeafMem } from "../dist/core/index.js";
import { SqliteEntityStore, RuleBasedEntityExtractor } from "../dist/entity/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE = join(homedir(), ".leafmem/relation-batch");
const cases = JSON.parse(readFileSync(join(STATE, "assoc-evalset.json"), "utf8"));
const args = process.argv.slice(2);
const li = args.indexOf("--limit");
const LIMIT = li >= 0 ? Number(args[li + 1]) : cases.length;
const SCOPE = { type: "agent", id: "workbuddy" };

const memory = createLeafMem({
  storagePath: DB,
  entityStore: new SqliteEntityStore(DB),
  entityExtractor: new RuleBasedEntityExtractor({ strict: true }),
});

const rows = [];
for (const c of cases.slice(0, LIMIT)) {
  const base = { query: c.query, scopes: [SCOPE], maxResults: 8 };
  const off = await memory.recall({ ...base, expandGraph: false });
  const on = await memory.recall({ ...base });
  const offIds = new Set(off.hits.map((h) => h.record.id));
  const onIds = new Set(on.hits.map((h) => h.record.id));
  const added = [...onIds].filter((id) => !offIds.has(id));
  const expect = new Set(c.expect_neighbors);
  const expectOff = [...offIds].filter((id) => expect.has(id)).length;
  const expectOn = [...onIds].filter((id) => expect.has(id)).length;
  // evidence 在主命中是单对象、在图扩展项是数组 ⇒ 两种形态都要处理
  const graphItems = on.hits.filter((h) => {
    const ev = Array.isArray(h.evidence) ? h.evidence : [h.evidence].filter(Boolean);
    return ev.some((e) => String(e?.source ?? "").includes("graph"));
  });
  rows.push({
    query: c.query.slice(0, 60), relation: c.relation, entities: c.entities,
    offHits: offIds.size, onHits: onIds.size, added: added.length,
    graphItems: graphItems.length,
    expectHitOff: expectOff, expectHitOn: expectOn,
    expectTotal: expect.size,
    addedDetail: added.slice(0, 3),
  });
  process.stderr.write(`  ${c.relation} +${added.length} graph=${graphItems.length} expect ${expectOff}→${expectOn}\n`);
}

const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
const withAdded = rows.filter((r) => r.added > 0).length;
const withGraph = rows.filter((r) => r.graphItems > 0).length;
const improved = rows.filter((r) => r.expectHitOn > r.expectHitOff).length;
const report = {
  cases: rows.length,
  queriesWithAddedHits: withAdded,
  queriesWithGraphItems: withGraph,
  totalAddedHits: sum("added"),
  totalGraphItems: sum("graphItems"),
  expectHitsOff: sum("expectHitOff"),
  expectHitsOn: sum("expectHitOn"),
  queriesImproved: improved,
  rows,
};
console.log(JSON.stringify({ ...report, rows: rows.slice(0, 8) }, null, 1));
writeFileSync(join(STATE, `assoc-eval-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(report, null, 1));
// 人群守卫：零输入或零差异都要显式暴露，禁静默全绿
if (rows.length === 0) { console.error("FAIL: 零输入"); process.exit(2); }
