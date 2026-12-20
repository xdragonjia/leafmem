#!/usr/bin/env node
/**
 * backfill-vectors.mjs — D-02 修（2026-12-20 系统审计）：memory_items 无向量条目一次性回填。
 *
 * 根因：向量是 recall 时惰性回填（manager.ts 三级查找），从未进过粗排池 top-160 的记录
 * 永无向量（394/11840=3.3%，最老 2026-06-19 kepa 迁移批）⇒ 语义近义查询结构性召不回。
 * 本脚本与生产完全同构：同 buildSearchText 口径（dist/retrieval/manager.js 提取）、
 * 同 modelId（openai:BAAI/bge-m3:etv2-pattern）、同 SqliteVectorCache.putMany 落盘、
 * 同 SiliconFlow 端点（launchd plist env）。幂等：只补缺失，重跑第二次 missing=0。
 *
 * 用法：node ops/backfill-vectors.mjs [--dry-run] [--batch 64] [--limit N]
 * 附带：--prune-orphans 清理孤儿向量（forget 级联未清的已删记录残留）。
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const DIST = join(homedir(), "projects/leafmem/dist");
const { SqliteVectorCache } = require(join(DIST, "retrieval/vector-cache.js"));

const DRY = process.argv.includes("--dry-run");
const PRUNE = process.argv.includes("--prune-orphans");
const batchArg = process.argv.indexOf("--batch");
const BATCH = batchArg > 0 ? Number(process.argv[batchArg + 1]) : 64;
const limitArg = process.argv.indexOf("--limit");
const LIMIT = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;

// 🔴 与 manager.ts buildSearchText 逐字同口径（dist 产物为权威，禁手抄漂移）
const mgrSrc = readFileSync(join(DIST, "retrieval/manager.js"), "utf8");
const fnMatch = mgrSrc.match(/function buildSearchText\(record\) \{[\s\S]*?\n\}/);
if (!fnMatch) throw new Error("dist manager.js 未找到 buildSearchText（结构漂移，禁继续）");
const buildSearchText = new Function(`${fnMatch[0]}; return buildSearchText;`)();

// 生产 env（launchd plist 同源）
const plist = readFileSync(join(homedir(), "Library/LaunchAgents/com.leafmem.agent.plist"), "utf8");
const envOf = (key) => {
  const m = plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return m ? m[1] : undefined;
};
const API_KEY = envOf("OPENAI_API_KEY");
const BASE_URL = envOf("LEAFMEM_EMBEDDINGS_BASE_URL") || "https://api.siliconflow.cn";
const MODEL = envOf("LEAFMEM_EMBEDDINGS_MODEL") || "BAAI/bge-m3";
const MODEL_ID = `openai:${MODEL}:etv2-pattern`; // manager.ts 同构
if (!API_KEY) throw new Error("plist 无 OPENAI_API_KEY");

const cfg = JSON.parse(readFileSync(join(homedir(), ".leafmem/agent-service.json"), "utf8"));
const db = new DatabaseSync(cfg.storagePath, { readOnly: DRY && !PRUNE, timeout: 10000 });

// 缺失清单（人群守卫：items 总数必须 > 10000，空库/断链不得报绿）
const totalItems = db.prepare("SELECT COUNT(*) c FROM memory_items WHERE scope_type='agent' AND scope_id='workbuddy'").get().c;
if (totalItems < 10000) throw new Error(`人群守卫：items 仅 ${totalItems}（<10000），疑断链`);
const missing = db.prepare(`
  SELECT i.id, i.kind, i.summary, i.content, i.tags_json, i.metadata_json, i.updated_at
  FROM memory_items i
  WHERE i.scope_type='agent' AND i.scope_id='workbuddy'
    AND NOT EXISTS (SELECT 1 FROM memory_vectors v WHERE v.id=i.id AND v.model_id=? AND v.updated_at=i.updated_at)
  ORDER BY i.created_at ASC
`).all(MODEL_ID).slice(0, LIMIT === Infinity ? undefined : LIMIT);
console.log(`items=${totalItems} 缺向量=${missing.length} modelId=${MODEL_ID} dry=${DRY}`);
if (missing.length === 0) {
  console.log("✅ 无缺失（幂等重跑合法结果）");
}

const cache = new SqliteVectorCache(cfg.storagePath);
let done = 0, failed = 0;
for (let i = 0; i < missing.length && !DRY; i += BATCH) {
  const slice = missing.slice(i, i + BATCH);
  const texts = slice.map((r) => buildSearchText({
    kind: r.kind, summary: r.summary, content: r.content,
    tags: JSON.parse(r.tags_json || "[]"), metadata: JSON.parse(r.metadata_json || "{}"),
  }));
  const resp = await fetch(`${BASE_URL}/v1/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({ model: MODEL, input: texts }),
  });
  if (!resp.ok) { console.error(`批 ${i} HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`); failed += slice.length; continue; }
  const data = await resp.json();
  const entries = [];
  for (let k = 0; k < slice.length; k++) {
    const vec = data.data?.[k]?.embedding;
    if (!vec || vec.length === 0) { failed++; continue; }
    entries.push({ id: slice[k].id, updatedAt: slice[k].updated_at, modelId: MODEL_ID, vector: vec });
  }
  cache.putMany(entries);
  done += entries.length;
  console.log(`批 ${i}-${i + slice.length}: 写入 ${entries.length}（累计 ${done}）`);
}

if (PRUNE && !DRY) {
  const orphans = db.prepare("SELECT v.id FROM memory_vectors v WHERE NOT EXISTS (SELECT 1 FROM memory_items i WHERE i.id=v.id)").all();
  const del = db.prepare("DELETE FROM memory_vectors WHERE id=?");
  for (const o of orphans) del.run(o.id);
  console.log(`孤儿向量清理: ${orphans.length}`);
}

// 终验（独立只读连接重算，禁写侧自证）
db.close();
const db2 = new DatabaseSync(cfg.storagePath, { readOnly: true, timeout: 10000 });
const remain = db2.prepare(`
  SELECT COUNT(*) c FROM memory_items i
  WHERE i.scope_type='agent' AND i.scope_id='workbuddy'
    AND NOT EXISTS (SELECT 1 FROM memory_vectors v WHERE v.id=i.id AND v.model_id=? AND v.updated_at=i.updated_at)
`).get(MODEL_ID).c;
const orphanAfter = db2.prepare("SELECT COUNT(*) c FROM memory_vectors v WHERE NOT EXISTS (SELECT 1 FROM memory_items i WHERE i.id=v.id)").get().c;
db2.close();
console.log(`终验: 仍缺=${remain} 孤儿=${orphanAfter} 本次写入=${done} 失败=${failed}`);
process.exit(DRY ? 0 : (failed > 0 ? 1 : 0));