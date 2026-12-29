#!/usr/bin/env node
/**
 * 事件型语义升华（2026-12-04，B117 P5／L2）。
 *
 * 与知识型批处理（llm-relation-batch）的根本区别：**关系按端点类型分族**
 * （EKG survey 三族边／Graphiti 三分边）：
 *   - 论元族 event↔entity：involves / produced / occurred_in
 *   - 事件族 event↔event：followed / triggered_by / blocked_by
 * 知识型枚举（derives_from 等）对经历实测抽 0 边——schema 错位，不是数据没价值。
 *
 * 🔴 输入用「首尾片段包」而非全簇正文：最大簇 53,619 字符，全塞会触发
 * thinking 吃光预算（P4 实测 finish_reason=length）。首 3 尾 2 片足以判事件骨架。
 *
 * 🔴 调优纪律：先 --eval（固定评测集人工核）→ 裁定 → 才放量。
 *
 * 用法：
 *   node ops/event-relation-batch.mjs --eval            # 评测集试跑（只报告不写）
 *   node ops/event-relation-batch.mjs --limit 10        # 样本正式
 *   node ops/event-relation-batch.mjs                   # 增量（断点续跑）
 */
import { openSqliteDatabase, ensureMemorySubsystemSchema } from "../dist/system/sqlite.js";
import { SqliteEventStore } from "../dist/event/index.js";
import { BANNED_ENDPOINT_KINDS } from "../dist/entity/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE = join(homedir(), ".leafmem/event-layer");
const MODELS_PATH = process.env.MODELS_PATH || join(homedir(), ".workbuddy/models.json");
const EVENT_RELS = new Set(["followed", "triggered_by", "blocked_by", "involves", "produced", "occurred_in"]);
const ARG_RELS = new Set(["involves", "produced", "occurred_in"]);
const MAX_EDGES = 6;
const args = process.argv.slice(2);
const EVAL = args.includes("--eval");
const DRY = EVAL || args.includes("--dry-run");
const li = args.indexOf("--limit");
const LIMIT = li >= 0 ? Number(args[li + 1]) : Infinity;
const wi = args.indexOf("--workers");
const WORKERS = wi >= 0 ? Number(args[wi + 1]) : 3;

const models = JSON.parse(readFileSync(MODELS_PATH, "utf8"));
const CHAIN = ["kimi-k3", "deepseek-v4.1-flash-1017"].map((id) => models.find((m) => m.id === id)).filter(Boolean);

const SYSTEM_PROMPT = `你是事件图谱的关系抽取器。输入＝一次工作事件的片段包（首几片＋尾几片）＋该事件已关联的实体清单＋同日其他事件标题。
任务：抽取**事件性关系**，输出严格 JSON。

## 关系分两族，端点类型不可混用

**论元族（事件 → 实体，source 恒为 "EVENT"）**：
- involves：本次事件涉及/使用了该实体。🔴 **事件参与者**才算——文档内容里提到的人名/公司名不是事件参与者（例：整理某人的讲话稿，该人 ❌；某人参与讨论/裁定 ✅）
- produced：本次事件**新产出**了该实体（文件/报告/版本等产物）。🔴 修改/封装/引用/检查既有文件**不是** produced（例：「封装 xxx.py」是改造既有脚本 ❌；「已写入 SKILL.md」是新建 ✅）
- occurred_in：本次事件发生在该实体（项目/系统/环境）中

**事件族（事件 → 事件）**：仅当输入给了「同日其他事件」且能判断先后/因果时才用，source 恒为 "EVENT"，target 为对方事件 id：
- followed：本事件在该事件之后发生。🔴 evidence 必须是**陈述先后顺序的句子**（如「收口后第一次跑增量扫描」✅）；产物文件名/统计数字不是时序证据 ❌
- triggered_by：本事件由该事件触发
- blocked_by：本事件被该事件阻塞

## 硬规则
1. 论元族 target 只能用实体清单里的 id；事件族 target 只能用其他事件清单里的 id。source 一律写 "EVENT"。
2. evidence 必须是片段原文的**连续子串**（原样复制禁改写），且须直接陈述该关系。
3. **不是关系的情形一律不输出**：路径归属/部署方式/检查读取行为/操作顺序纪律/计划意向/同句共现。
4. 每条给 confidence 0.6–1.0。宁缺毋滥，每事件最多 ${MAX_EDGES} 条。
5. 只输出 JSON：{"relations":[{"source":"EVENT","target":"<id>","relation":"involves","evidence":"原文子串","confidence":0.8}]}，无则 {"relations":[]}。`;

const db = openSqliteDatabase(DB);
ensureMemorySubsystemSchema(db);
const store = new SqliteEventStore(db);

function packFor(eventId) {
  const frags = store.listFragments(eventId);
  const rows = frags.map((f) => {
    const r = db.prepare("SELECT summary, substr(content,1,600) AS c FROM memory_items WHERE id=?").get(f.memoryId);
    return { seq: f.seq, memoryId: f.memoryId, summary: r?.summary ?? "", head: r?.c ?? "" };
  });
  const pick = rows.length <= 5 ? rows : [...rows.slice(0, 3), ...rows.slice(-2)];
  const text = pick.map((p) => `[片${p.seq}] ${p.summary}\n${p.head}`).join("\n");
  // 实体清单：簇内片段链接的实体（去重，取前 12）
  const ents = db.prepare(
    `SELECT DISTINCT e.id, e.name, e.kind FROM entities e
     JOIN entity_links l ON l.entity_id = e.id
     JOIN memory_event_fragments f ON f.memory_id = l.memory_id
     WHERE f.event_id = ? LIMIT 12`,
  ).all(eventId);
  // 同日其他事件（事件族候选）
  const ev = store.getEvent(eventId);
  const others = db.prepare(
    "SELECT id, title FROM memory_events WHERE event_date = ? AND id != ? LIMIT 6",
  ).all(ev.eventDate, eventId);
  return { ev, pick, text, ents, others, hash: createHash("sha256").update(text).digest("hex").slice(0, 16) };
}

function gate(relations, ctx) {
  const normText = ctx.text.replace(/\s+/g, " ").trim();
  const entById = new Map(ctx.ents.map((e) => [e.id, e]));
  const otherIds = new Set(ctx.others.map((o) => o.id));
  const valid = [], rejected = [];
  const seen = new Set();
  for (const r of relations ?? []) {
    const rej = (reason) => rejected.push({ r, reason });
    if (!r || r.source !== "EVENT") { rej("source_not_event"); continue; }
    if (!EVENT_RELS.has(r.relation)) { rej("relation_not_enum"); continue; }
    const isArg = ARG_RELS.has(r.relation);
    if (isArg) {
      const e = entById.get(r.target);
      if (!e) { rej("target_not_linked"); continue; }
      if (BANNED_ENDPOINT_KINDS.has(e.kind)) { rej("endpoint_kind_banned"); continue; }
    } else if (!otherIds.has(r.target)) { rej("target_event_unknown"); continue; }
    const ev = String(r.evidence ?? "").replace(/\s+/g, " ").trim();
    if (!ev || ev.length < 6 || !normText.includes(ev)) { rej("evidence_not_substring"); continue; }
    // 🔴 followed 证据须是时序陈述（2026-12-04 放量抽查抓出「门禁实测首版污染」
    // 非时序句却产 followed 边）——prompt 要求必须落机械闸，否则只是建议。
    if (r.relation === "followed" && !/之后|后第一次|随后|接着|收口后|完成后|继|承接|次日|其后|上一轮|上轮|首版|第二轮|晚于|验收后|修复后|评审后|续[一二三四五六七八九十\\d]|后补|补齐|后指出/.test(ev)) {
      rej("followed_evidence_not_temporal"); continue;
    }
    let conf = Number(r.confidence);
    if (!Number.isFinite(conf) || conf < 0.6 || conf > 1) { rej("confidence_out_of_range"); continue; }
    conf = Math.min(conf, 0.9);
    const key = `${r.target}|${r.relation}`;
    if (seen.has(key)) { rej("duplicate"); continue; }
    seen.add(key);
    valid.push({ ...r, confidence: conf, evidence: ev });
    if (valid.length >= MAX_EDGES) break;
  }
  return { valid, rejected };
}

async function callOnce(entry, userMsg) {
  const payload = {
    model: entry.model ?? entry.id,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userMsg }],
    temperature: 1, max_tokens: 8192, // 🔴 thinking 预算共享，1024 会致 content 恒空（P4 实测）
  };
  if (entry.id !== CHAIN[0]?.id) payload.thinking = { type: "disabled" };
  const resp = await fetch(entry.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${entry.apiKey}` },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(180_000),
  });
  if (!resp.ok) { const e = new Error(`HTTP ${resp.status}`); e.status = resp.status; throw e; }
  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content ?? "";
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) { const e = new Error("empty_content"); e.emptyContent = true; throw e; }
  return JSON.parse(m[0]);
}

async function extract(ctx) {
  const userMsg =
    `事件：${ctx.ev.eventDate} ${ctx.ev.title}（共 ${ctx.ev.fragmentCount} 片，以下为首尾片段）\n${ctx.text}\n\n` +
    `实体清单：\n${ctx.ents.map((e) => `- id=${e.id} name=${e.name} kind=${e.kind}`).join("\n")}\n\n` +
    `同日其他事件：\n${ctx.others.length ? ctx.others.map((o) => `- id=${o.id} ${o.title.slice(0, 50)}`).join("\n") : "（无）"}`;
  let lastErr, text = userMsg;
  for (const entry of CHAIN) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const parsed = await callOnce(entry, text);
        return { ...gate(parsed.relations, ctx), model: entry.id, rawCount: (parsed.relations ?? []).length };
      } catch (ex) {
        lastErr = `${entry.id} ${ex.message}`;
        if (ex.emptyContent) { text = text.slice(0, Math.max(2000, Math.floor(text.length / 2))); continue; }
        if (ex.status === 400 || ex.status === 422) break;
        if (ex.status && ![429, 500, 503].includes(ex.status)) break;
        await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      }
    }
  }
  throw new Error(lastErr ?? "all failed");
}

// 队列
let queue;
if (EVAL) {
  const evalset = JSON.parse(readFileSync(join(STATE, "p5-evalset.json"), "utf8"));
  queue = evalset.map((c) => c.event_id);
} else {
  queue = store.listEvents({ minFragments: 3, limit: 100000 }).map((e) => e.id).slice(0, LIMIT);
}
const PROGRESS = join(STATE, `p5-progress${DRY ? "-eval" : ""}.json`);
const progress = existsSync(PROGRESS) ? JSON.parse(readFileSync(PROGRESS, "utf8")) : {};

let ok = 0, failed = 0, skipped = 0, edges = 0, rejected = 0;
const modelUse = {};
const samples = [];
const q = [...queue];
async function worker() {
  while (q.length) {
    const eid = q.shift();
    const ctx = packFor(eid);
    if (!DRY && progress[eid]?.hash === ctx.hash && progress[eid]?.status === "ok") { skipped++; continue; }
    try {
      const r = await extract(ctx);
      modelUse[r.model] = (modelUse[r.model] ?? 0) + 1;
      edges += r.valid.length; rejected += r.rejected.length;
      if (!DRY && r.valid.length) {
        const now = new Date().toISOString();
        const ins = db.prepare(
          "INSERT OR IGNORE INTO event_relations (id, source_event_id, target_event_id, source_entity_id, target_entity_id, relation, memory_id, confidence, evidence, content_hash, origin, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        );
        for (const v of r.valid) {
          const isArg = ARG_RELS.has(v.relation);
          ins.run(
            `er_${createHash("sha256").update(`${eid}|${v.target}|${v.relation}`).digest("hex").slice(0, 12)}`,
            eid, isArg ? null : v.target, null, isArg ? v.target : null,
            v.relation, ctx.pick[0]?.memoryId ?? null, v.confidence, v.evidence, ctx.hash, "llm-event-batch", now,
          );
        }
      }
      progress[eid] = { status: "ok", hash: ctx.hash, edges: r.valid.length, model: r.model };
      if (!DRY) writeFileSync(PROGRESS, JSON.stringify(progress, null, 1));
      ok++;
      if (samples.length < 8) samples.push({
        event: ctx.ev.title.slice(0, 30),
        edges: r.valid.map((v) => {
          const name = ctx.ents.find((e) => e.id === v.target)?.name
            ?? ctx.others.find((o) => o.id === v.target)?.title ?? v.target;
          return { rel: v.relation, target: String(name).slice(0, 30), evidence: v.evidence.slice(0, 100), conf: v.confidence };
        }),
        rejected: r.rejected.map((x) => x.reason),
      });
      process.stderr.write(`  ✓ ${ctx.ev.title.slice(0, 26)} edges=${r.valid.length} rej=${r.rejected.length}\n`);
    } catch (ex) {
      failed++;
      progress[eid] = { status: "failed", hash: ctx.hash, error: String(ex.message ?? ex) };
      if (!DRY) writeFileSync(PROGRESS, JSON.stringify(progress, null, 1));
      process.stderr.write(`  ✗ ${ctx.ev.title.slice(0, 26)} ${ex.message}\n`);
    }
  }
}
mkdirSync(STATE, { recursive: true });
// 🔴 进程锁（2026-12-04 实测双进程同写 progress 竞态覆盖）：同脚本单实例，
// 锁带 pid，持有者已死则接管（防崩溃残留锁死）。
const LOCK = join(STATE, PROGRESS.split("/").pop() + ".lock");
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, "utf8"));
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) { console.error(`FAIL: 另一实例 pid=${pid} 在跑，本实例退出（防 progress 竞态）`); process.exit(2); }
}
writeFileSync(LOCK, String(process.pid));
process.on("exit", () => { try { if (Number(readFileSync(LOCK,"utf8"))===process.pid) unlinkSync(LOCK); } catch {} });
await Promise.all(Array.from({ length: Math.min(WORKERS, q.length || 1) }, worker));
const totalInDb = db.prepare("SELECT COUNT(*) AS c FROM event_relations").get().c;
db.close();
const report = { eval: EVAL, queue: queue.length, ok, skipped, failed, edges, rejected, modelUse, totalInDb, samples };
writeFileSync(join(STATE, `p5-report${EVAL ? "-eval" : ""}-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
// 🔴 B365：全 skip（hash 未变）＝正常幂等，非零成功异常。
if (queue.length > 0 && ok === 0 && skipped < queue.length) { console.error("FAIL: 有队列零成功"); process.exit(2); }
process.exit(0);
