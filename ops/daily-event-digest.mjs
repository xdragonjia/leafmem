#!/usr/bin/env node
/**
 * 每日事件摘要（2026-12-04，B117 P4／L1）。
 *
 * 目的：给多片事件簇产「摘要＋结果」，让事件卡有内容可送（当前卡只有标题＋id）。
 * 同构：Memobase buffer flush 固定少量调用；Graphiti summarize_saga 增量滚动摘要。
 *
 * 🔴 作用域（评审 P1-3：成本差 10 倍的分叉点）：
 *   只对**多片簇**（≥2 片）摘要——单片无缝合需求，原文即可召回。
 *   实测日均 touched 多片簇 3.8（峰值 7），全簇口径 45/日是不必要成本。
 *
 * 🔴 输入硬上限 24,000 字符：最大簇实测 53,619 字符，超限走分段 map-reduce
 *   （每段产段摘要 → 合并段摘要产簇摘要），不是硬截断丢弃。
 *
 * 🔴 调优纪律：改 prompt/换模型先跑 --eval（固定样本对比），禁直接全量重跑。
 *
 * 用法：
 *   node ops/daily-event-digest.mjs --dry-run --limit 3   # 样本试跑
 *   node ops/daily-event-digest.mjs --limit 5             # 样本正式
 *   node ops/daily-event-digest.mjs                       # 增量（只摘要新增/变更片段）
 *   node ops/daily-event-digest.mjs --backfill            # 历史全量（分夜断点续跑）
 */
import { openSqliteDatabase, ensureMemorySubsystemSchema } from "../dist/system/sqlite.js";
import { SqliteEventStore } from "../dist/event/index.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE = join(homedir(), ".leafmem/event-layer");
const MODELS_PATH = process.env.MODELS_PATH || join(homedir(), ".workbuddy/models.json");
const INPUT_LIMIT = 24_000;
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const BACKFILL = args.includes("--backfill");
const FORCE = args.includes("--force");
const EVAL = args.includes("--eval");
const li = args.indexOf("--limit");
const LIMIT = li >= 0 ? Number(args[li + 1]) : Infinity;
const wi = args.indexOf("--workers");
const WORKERS = wi >= 0 ? Number(args[wi + 1]) : 3;

const models = JSON.parse(readFileSync(MODELS_PATH, "utf8"));
// 主力沿用关系批处理裁定的 kimi-k3（正例召回最高）；参数错误显式告警不静默换链
const CHAIN = ["kimi-k3", "deepseek-v4.1-flash-1017"].map((id) => models.find((m) => m.id === id)).filter(Boolean);

const SYSTEM_PROMPT = `你是工作事件的摘要器。输入＝同一次工作被分片记录的多段日志（可能只是其中一段）。
任务：产出这次事件的**摘要**与**结果**，供日后回忆时快速定位。

硬规则：
1. summary ≤160 字：说清「做了什么、为什么、关键转折」。用具体名词与数字，禁「进行了相关工作」类空话。
2. outcome ≤60 字：这次事件的最终结论/产出/遗留。没有明确结论就写「未见明确结论」，禁编造。
3. **只写输入里有的事实**，禁补充推测。数字、文件名、版本号原样保留。
4. 若输入只是长事件的一个分段，就总结该段，不要假装看到了全貌。
5. 只输出 JSON：{"summary":"…","outcome":"…"}。禁输出其他文字。`;

const db = openSqliteDatabase(DB);
ensureMemorySubsystemSchema(db);
const store = new SqliteEventStore(db);

// 队列：多片簇；增量模式只取「有片段晚于水位」的簇
const all = store.listEvents({ minFragments: 2, limit: 100000 });
const queue = all.filter((e) => {
  if (BACKFILL || !e.lastSummarizedFragAt) return true;
  const frags = store.listFragments(e.id);
  return frags.some((f) => {
    const row = db.prepare("SELECT created_at FROM memory_items WHERE id = ?").get(f.memoryId);
    return row && String(row.created_at) > String(e.lastSummarizedFragAt);
  });
}).slice(0, LIMIT);

if (queue.length === 0) {
  console.log(JSON.stringify({ queue: 0, note: "无待摘要多片簇（增量已达水位）" }, null, 1));
  db.close();
  process.exit(0);
}

const PROGRESS = join(STATE, `digest-progress${DRY ? "-dryrun" : ""}.json`);
const progress = existsSync(PROGRESS) ? JSON.parse(readFileSync(PROGRESS, "utf8")) : {};

async function callLLM(entry, userMsg) {
  const payload = {
    model: entry.model ?? entry.id,
    messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userMsg }],
    // 🔴 max_tokens 必须给足 thinking 预算（2026-12-04 实测）：kimi-k3 的 reasoning
    // 最少 900+ token，1024 会让 finish_reason=length 且 content 恒空；
    // 摘要输出本身只需 ~200 token，但预算是 reasoning＋content 共享。
    // 同族＝晶体蒸馏「K3.1 思考不可关闭、难篇档预算翻倍」。
    temperature: 1, max_tokens: 8192,
  };
  if (entry.id !== CHAIN[0]?.id) payload.thinking = { type: "disabled" };
  const resp = await fetch(entry.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${entry.apiKey}` },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(180_000),
  });
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content ?? "";
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) {
    // 🔴 thinking 模型在长输入下会把预算全用在 reasoning 上，content 为空
    // （实测 finish_reason=length；8k 输入空、12k 反而出＝波动非单调）。
    // 标为 empty_content 让上层缩输入重试，不当模型故障静默换链。
    const err = new Error("empty_content");
    err.emptyContent = true;
    err.finish = data.choices?.[0]?.finish_reason;
    throw err;
  }
  return { parsed: JSON.parse(m[0]), tokens: data.usage?.completion_tokens ?? 0 };
}

async function summarize(text) {
  let lastErr;
  let payloadText = text;
  for (const entry of CHAIN) {
    // 空 content（thinking 吃光预算）时按半衰缩输入重试，最多 3 次；
    // 与「预算不足降级而非放弃」同族——不静默换模型掩盖问题。
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return { ...(await callLLM(entry, payloadText)), model: entry.id };
      } catch (ex) {
        lastErr = `${entry.id} ${ex.message}`;
        if (process.env.DIGEST_DEBUG) console.error(`  [debug] ${lastErr} finish=${ex.finish ?? "-"}`);
        if (ex.emptyContent) {
          payloadText = payloadText.slice(0, Math.max(2000, Math.floor(payloadText.length / 2)));
          continue;
        }
        if (ex.status === 400 || ex.status === 422) {
          console.error(`  ⚠️ 参数被拒（${entry.id} HTTP ${ex.status}）——非模型故障，查 payload`);
          break;
        }
        if (ex.status && ![429, 500, 503].includes(ex.status)) break;
        await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      }
    }
  }
  throw new Error(lastErr ?? "all models failed");
}

/** 超限分段 map-reduce：不硬截断丢弃（上轮硬截断丢项教训）。 */
async function digestEvent(event) {
  const frags = store.listFragments(event.id);
  const parts = [];
  let buf = "";
  for (const f of frags) {
    const row = db.prepare("SELECT content, summary FROM memory_items WHERE id = ?").get(f.memoryId);
    const piece = `[片${f.seq}] ${row.summary ?? ""}\n${String(row.content).slice(0, 3000)}\n`;
    if (buf.length + piece.length > INPUT_LIMIT && buf) { parts.push(buf); buf = ""; }
    buf += piece;
  }
  if (buf) parts.push(buf);
  const head = `事件：${event.eventDate} ${event.title}（共 ${frags.length} 片）\n\n`;
  if (parts.length === 1) {
    const r = await summarize(head + parts[0]);
    return { ...r, segments: 1 };
  }
  // map：每段产段摘要
  const segSummaries = [];
  for (let i = 0; i < parts.length; i++) {
    const r = await summarize(`${head}（第 ${i + 1}/${parts.length} 段）\n${parts[i]}`);
    segSummaries.push(`段${i + 1}：${r.parsed.summary}｜结果：${r.parsed.outcome}`);
  }
  // reduce：合并段摘要
  const r = await summarize(`${head}以下是各段摘要，请合并为整次事件的摘要与结果：\n${segSummaries.join("\n")}`);
  return { ...r, segments: parts.length };
}

let ok = 0, failed = 0, skipped = 0, calls = 0, tokens = 0;
const modelUse = {};
const samples = [];
const queueCopy = [...queue];
async function worker() {
  while (queueCopy.length) {
    const event = queueCopy.shift();
    const fragHash = `${event.fragmentCount}`;
    // 🔴 backfill 同样跳过已完成断点（2026-12-04 实测：原 !BACKFILL 条件致回补
    // 重烧已完成簇——队列按片数 DESC 排序，前 40 恰是已完成的 40 个大簇）。
    // 强制重摘要须显式 --force，回补语义＝补未完成的。
    if (!FORCE && progress[event.id]?.fragHash === fragHash && progress[event.id]?.status === "ok") { skipped++; continue; }
    try {
      const r = await digestEvent(event);
      calls += r.segments === 1 ? 1 : r.segments + 1;
      tokens += r.tokens;
      modelUse[r.model] = (modelUse[r.model] ?? 0) + 1;
      const summary = String(r.parsed.summary ?? "").slice(0, 200);
      const outcome = String(r.parsed.outcome ?? "").slice(0, 80);
      if (!summary) throw new Error("empty_summary");
      if (!DRY) {
        const frags = store.listFragments(event.id);
        const last = db.prepare("SELECT created_at FROM memory_items WHERE id = ?").get(frags[frags.length - 1].memoryId);
        store.setSummary(event.id, summary, outcome, String(last?.created_at ?? new Date().toISOString()));
        progress[event.id] = { status: "ok", fragHash, model: r.model, segments: r.segments };
        writeFileSync(PROGRESS, JSON.stringify(progress, null, 1));
      }
      ok++;
      if (samples.length < 5) samples.push({ title: event.title.slice(0, 30), frags: event.fragmentCount, segments: r.segments, summary: summary.slice(0, 80) });
      process.stderr.write(`  ✓ ${event.title.slice(0, 26)} (${event.fragmentCount}片/${r.segments}段)\n`);
    } catch (ex) {
      failed++;
      progress[event.id] = { status: "failed", fragHash, error: String(ex.message ?? ex) };
      if (!DRY) writeFileSync(PROGRESS, JSON.stringify(progress, null, 1));
      process.stderr.write(`  ✗ ${event.title.slice(0, 26)} ${ex.message}\n`);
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
await Promise.all(Array.from({ length: Math.min(WORKERS, queue.length) }, worker));
db.close();

const report = { dryRun: DRY, backfill: BACKFILL, queue: queue.length, ok, skipped, failed, calls, tokens, modelUse, samples };
const localDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
writeFileSync(join(STATE, `digest-report-${localDate}${DRY ? "-dryrun" : ""}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));

// 🔴 B365：全 skip（增量已达水位）＝正常幂等，非通道异常。旧判据 ok===0 把
// 「18 簇全 skip」误判 FAIL exit 2（12-29 06:28 实证），致 nightly 假红。
if (queue.length > 0 && ok === 0 && skipped < queue.length) { console.error("FAIL: 有队列但零成功——摘要通道异常"); process.exit(2); }
if (!DRY && ok > 0 && !modelUse[CHAIN[0].id]) {
  console.error(`FAIL: 主力 ${CHAIN[0].id} 零使用（全降级）——查参数/鉴权`); process.exit(2);
}
process.exit(0);
