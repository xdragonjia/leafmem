#!/usr/bin/env node
/**
 * 关系抽取模型对比评测（2026-12-04，小龙纠正「先小样本对比选模型再全量」）
 * 同构复用晶体蒸馏 model_tiers_20261025 测法：固定评测集 × 多模型 × 同 prompt 同参数，
 * 量化对比后裁定主力，禁「全量跑完再看效果」。
 *
 * 评测集＝evalset.json（16 条分层：8 陷阱题含已知 WRONG 边 + 8 正例题含已知 OK 边，
 * 金标来自第二轮 61 条全量人工判读）。
 * 指标：①陷阱复发率（已知 WRONG 边被再次产出＝越低越好）
 *       ②正例召回率（已知 OK 边被产出＝越高越好，防收紧过度）
 *       ③闸后新增边数 ④均耗时 ⑤输出 token
 *
 * 用法：node ops/eval-relation-models.mjs [--models a,b,c] [--out report.json]
 * 只读评测：不写 entity_relations，不碰 progress。
 */
import { SqliteEntityStore, BATCH_RELATIONS, BANNED_ENDPOINT_KINDS } from "../dist/entity/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE = join(homedir(), ".leafmem/relation-batch");
const evalset = JSON.parse(readFileSync(join(STATE, "evalset.json"), "utf8"));
const models = JSON.parse(readFileSync(join(homedir(), ".workbuddy/models.json"), "utf8"));
const byId = new Map(models.map((m) => [m.id, m]));

const args = process.argv.slice(2);
const mi = args.indexOf("--models");
const MODEL_IDS = (mi >= 0 ? args[mi + 1] : "kimi-k3,kimi/kimi-k2.8-preview,kimi/kimi-k3.1-pro-highspeed,deepseek-v4.1-flash-1017").split(",");

// 与生产执行器同一份 prompt（从 llm-relation-batch.mjs 提取，禁另写副本漂移）
const src = readFileSync(new URL("./llm-relation-batch.mjs", import.meta.url), "utf8");
const SYSTEM_PROMPT = src.match(/const SYSTEM_PROMPT = `([\s\S]*?)`;/)[1].replace("${MAX_EDGES_PER_MEMORY}", "6");
const RELATIONS = new Set(BATCH_RELATIONS);
const GENERIC_NAMES = new Set(["判据", "原则", "方法论", "纪律", "门禁", "机制", "方案", "设计", "验证", "测试",
  "系统", "问题", "记忆", "任务", "用户", "工作", "方法", "规则", "内容", "数据", "principle", "lesson", "method"]);
const CONF_CAP = { caused_by: 0.85, derives_from: 0.9, supersedes: 0.9, prerequisite_of: 0.85, references: 0.95 };
const NON_RELATION_EVIDENCE = /grep|检查出|扫描|残留检查|读取.{0,8}(冻结|旧)|任务名|未来以|为主宿主候选|候选方案|计划以/;
const normWs = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function gateEdges(relations, text, entityById) {
  const normText = normWs(text);
  const valid = [], rejected = [];
  const seen = new Set();
  for (const r of relations ?? []) {
    const reject = (reason) => rejected.push({ edge: r, reason });
    if (!r || typeof r !== "object") { reject("not_object"); continue; }
    const s = entityById.get(r.source), t = entityById.get(r.target);
    if (!s || !t) { reject("endpoint_not_linked"); continue; }
    if (BANNED_ENDPOINT_KINDS.has(s.kind) || BANNED_ENDPOINT_KINDS.has(t.kind)) { reject("endpoint_kind_banned"); continue; }
    if (GENERIC_NAMES.has(s.name) || GENERIC_NAMES.has(t.name)) { reject("endpoint_generic"); continue; }
    if (r.source === r.target) { reject("self_loop"); continue; }
    if (!RELATIONS.has(r.relation)) { reject("relation_not_enum"); continue; }
    const ev = normWs(r.evidence);
    if (!ev || ev.length < 6 || !normText.includes(ev)) { reject("evidence_not_substring"); continue; }
    const nameIn = (e) => [e.name, ...(e.aliases ?? [])].some((n) => n && ev.toLowerCase().includes(String(n).toLowerCase()));
    if (!nameIn(s) || !nameIn(t)) { reject("evidence_missing_endpoint_name"); continue; }
    if (r.relation !== "references" && NON_RELATION_EVIDENCE.test(ev)) { reject("evidence_non_relation_act"); continue; }
    let conf = Number(r.confidence);
    if (!Number.isFinite(conf) || conf < 0.6 || conf > 1) { reject("confidence_out_of_range"); continue; }
    conf = Math.min(conf, CONF_CAP[r.relation] ?? 0.9);
    const key = `${r.source}|${r.target}|${r.relation}`;
    if (seen.has(key)) { reject("duplicate"); continue; }
    seen.add(key);
    valid.push({ source: r.source, target: r.target, relation: r.relation, confidence: conf, evidence: ev });
    if (valid.length >= 6) break;
  }
  return { valid, rejected };
}

async function callOnce(entry, item) {
  const fullText = `${item.summary ?? ""}\n${item.content ?? ""}`;
  const text = fullText.slice(0, 3000);
  const normText = normWs(text).toLowerCase();
  const entities = item.entities
    .map((e) => ({ ...e, aliases: JSON.parse(e.aliases_json || "[]") }))
    .filter((e) => [e.name, ...e.aliases].some((n) => n && normText.includes(String(n).toLowerCase())));
  if (entities.length < 2) return { skip: "lt2_entities", entities };
  const userMsg = `记忆正文：\n${text}\n\n实体清单：\n${entities.map((e) => `- id=${e.id} name=${e.name} kind=${e.kind}`).join("\n")}`;
  const payload = {
    model: entry.model ?? entry.id,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userMsg }],
    temperature: 1, max_tokens: 4096,
  };
  const t0 = Date.now();
  const resp = await fetch(entry.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${entry.apiKey}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(180_000),
  });
  const ms = Date.now() - t0;
  if (!resp.ok) return { error: `HTTP ${resp.status}`, ms, entities };
  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content ?? "";
  const tokens = data.usage?.completion_tokens ?? 0;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return { error: "no_json", ms, tokens, entities };
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { return { error: "bad_json", ms, tokens, entities }; }
  const entityById = new Map(entities.map((e) => [e.id, e]));
  const { valid, rejected } = gateEdges(parsed.relations, text, entityById);
  return { valid, rejected, rawCount: (parsed.relations ?? []).length, ms, tokens, entities };
}

const results = {};
for (const mid of MODEL_IDS) {
  const entry = byId.get(mid);
  if (!entry) { console.error(`跳过未知模型 ${mid}`); continue; }
  const rows = [];
  for (const item of evalset) {
    let r;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await callOnce(entry, item);
      if (!r.error || !/429|500|503/.test(r.error)) break;
      await new Promise((res) => setTimeout(res, 5000));
    }
    // 评分：陷阱复发＝产出了与金标 WRONG 同 (s,t,rel) 的边；正例召回＝产出了金标 OK 边
    const produced = new Set((r.valid ?? []).map((e) => `${e.source}|${e.target}|${e.relation}`));
    const wrongGold = item.gold.filter((g) => g.verdict === "WRONG");
    const okGold = item.gold.filter((g) => g.verdict === "OK");
    const relapsed = wrongGold.filter((g) => produced.has(`${g.s}|${g.t}|${g.rel}`));
    const recalled = okGold.filter((g) => produced.has(`${g.s}|${g.t}|${g.rel}`));
    rows.push({
      id: item.id, trap: item.trap, error: r.error ?? r.skip ?? null,
      ms: r.ms ?? 0, tokens: r.tokens ?? 0,
      edges: (r.valid ?? []).length, rejected: (r.rejected ?? []).length,
      wrongGold: wrongGold.length, relapsed: relapsed.length,
      okGold: okGold.length, recalled: recalled.length,
      relapsedDetail: relapsed.map((g) => `${g.relation}:${g.sn}→${g.tn}`),
    });
    process.stderr.write(`  ${mid} ${item.id.slice(0, 8)} ${r.error ?? r.skip ?? `edges=${(r.valid ?? []).length} relapse=${relapsed.length}/${wrongGold.length} recall=${recalled.length}/${okGold.length}`} ${r.ms ?? 0}ms\n`);
  }
  const done = rows.filter((r) => !r.error);
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  results[mid] = {
    calls: rows.length, ok: done.length, errors: rows.filter((r) => r.error && r.error !== "lt2_entities").length,
    avgMs: Math.round(done.reduce((a, r) => a + r.ms, 0) / Math.max(1, done.length)),
    avgTokens: Math.round(done.reduce((a, r) => a + r.tokens, 0) / Math.max(1, done.length)),
    edges: sum("edges"), rejected: sum("rejected"),
    trapRelapse: `${sum("relapsed")}/${sum("wrongGold")}`,
    okRecall: `${sum("recalled")}/${sum("okGold")}`,
    rows,
  };
  console.log(`\n=== ${mid}: 陷阱复发 ${results[mid].trapRelapse} | 正例召回 ${results[mid].okRecall} | 边 ${results[mid].edges} | 均耗时 ${results[mid].avgMs}ms | 均tok ${results[mid].avgTokens} ===`);
}
const outIdx = args.indexOf("--out");
const outPath = outIdx >= 0 ? args[outIdx + 1] : join(STATE, `model-eval-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(outPath, JSON.stringify(results, null, 1));
console.log(`\n报告 → ${outPath}`);
