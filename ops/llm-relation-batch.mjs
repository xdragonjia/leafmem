#!/usr/bin/env node
/**
 * L2 关系语义层·离线 LLM 批处理（2026-12-04）
 * 设计＝leafmem-productization/design/关系语义层-离线LLM批处理设计-20261204.md
 * 结构复用晶体蒸馏 distill_runner.py：单一执行器＋参数化、模型链集中、
 * progress 断点（tmp→rename 原子写）、质量闸不合格不计 ok、幂等、人群守卫。
 *
 * 根因：entity_relations 42,328 条全是 co_occurs，语义边仅 16 条手工样本；
 * 规则词命中率天花板 caused_by 17%/supersedes 2%/derives_from 3%（12-03 实测）。
 *
 * 做法：对高价值记忆（lesson/principle/decision）离线调 LLM，在**该记忆已链接
 * 实体集内**抽语义边（禁造新实体＝防幻觉节点），evidence 必须是原文子串，
 * 经 store.relate 幂等写入（带 memory_id＋confidence，可撤销）。
 *
 * 🔴 调优纪律（2026-12-04 小龙纠正，三轮全量重跑烧 ~5,000 调用两轮可省）：
 *   改 prompt/换模型后**禁直接全量重跑看效果**——先跑
 *   `node ops/eval-relation-models.mjs`（固定 16 条分层评测集×多模型，
 *   陷阱复发率＋正例召回量化对比），裁定后才全量跑一次。
 *   同构先例＝晶体蒸馏 model_tiers_20261025（3 篇×4 模型实测再定主力）。
 *
 * 用法：
 *   node ops/eval-relation-models.mjs                      # 调优对比（只读，不写库）
 *   node ops/llm-relation-batch.mjs --dry-run --limit 20   # 样本试跑（只报告不写入）
 *   node ops/llm-relation-batch.mjs --limit 20             # 样本正式跑
 *   node ops/llm-relation-batch.mjs                        # 全量（断点续跑自动跳过 ok）
 *   node ops/llm-relation-batch.mjs --kind lesson --workers 4
 * 环境变量：LEAFMEM_DB 覆盖库路径；MODELS_PATH 覆盖模型清单。
 */
import { SqliteEntityStore, BATCH_RELATIONS, BANNED_ENDPOINT_KINDS } from "../dist/entity/index.js";
import { openSqliteDatabase } from "../dist/system/sqlite.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileSync, readFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";

const DB = process.env.LEAFMEM_DB || join(homedir(), ".leafmem/memory.sqlite");
const STATE_DIR = join(homedir(), ".leafmem/relation-batch");
const MODELS_PATH = process.env.MODELS_PATH || join(homedir(), ".workbuddy/models.json");
const ORIGIN = "llm-batch";

const args = process.argv.slice(2);
const argOf = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const DRY = args.includes("--dry-run");
const LIMIT = Number(argOf("--limit", "0"));
const WORKERS = Math.max(1, Number(argOf("--workers", "3")));
const KINDS = argOf("--kind", "lesson,principle,decision").split(",");
// 模型链（与 distill_runner TIER_CFG 同源纪律：换模型只改这一处）
const CHAIN = argOf("--models", "kimi-k3,deepseek-v4.1-flash-1017").split(",");

// 🔴 P1-7：dry-run 独立 progress（照抄 distill_runner 的 -dryrun 分离），
// 防「什么都没写却标 ok」骗过正式跑的断点。
const PROGRESS = join(STATE_DIR, DRY ? "progress-dryrun.json" : "progress.json");
const GAP = join(STATE_DIR, "relation_gap.json");
const LOCK = join(STATE_DIR, "run.lock");

const RELATIONS = new Set(BATCH_RELATIONS);
const MAX_EDGES_PER_MEMORY = 6;
const MIN_CONF = 0.6;
// 泛词端点黑名单（评审 P0-1：kind 黑名单之外的名字级兜底）
const GENERIC_NAMES = new Set(["判据", "原则", "方法论", "纪律", "门禁", "机制", "方案", "设计", "验证", "测试",
  "系统", "问题", "记忆", "任务", "用户", "工作", "方法", "规则", "内容", "数据", "principle", "lesson", "method"]);
// confidence 上限按关系类型校准（评审 P2-5：LLM 倾向满报）
const CONF_CAP = { caused_by: 0.85, derives_from: 0.9, supersedes: 0.9, prerequisite_of: 0.85, references: 0.95 };
const TEXT_LIMIT = 3000;
// 🔴 2026-12-04 第三轮（6e 维度自查：prompt 收紧两轮 23.9%→16.4%，换机械闸维度）：
// 对实测错误模式做确定性拦截——检查/读取/命名/计划类 evidence 不可能是语义关系依据。
// 只拦 derives_from/caused_by/supersedes（references 允许引用检查行为文档）。
// 第三轮实测补充（12-04 复核 3/41=7.3% 达标后的残余模式）：
// ①「报 N 处旧值/体量旧值」＝检查发现，不是因果 ②「先执行 X 再 Y」的操作顺序纪律不是系统前置依赖
// 🔴 裸词 grep/旧值 过宽已实证误杀：「LOG.md append-only 可 grep」是描述文件特性，
// 却拦掉了真关系 INDEX.md derives_from build_knowledge_index.py ⇒ 必须带动作语境。
const NON_RELATION_EVIDENCE = /grep\s*(了|检查|残留|扫)|检查出|残留检查|读取.{0,8}(冻结|旧)|任务名|未来以|为主宿主候选|候选方案|计划以|报\s*\d+\s*处|体量旧值|报.{0,6}旧值|先执行.{0,30}再|然后才做/;

const models = JSON.parse(readFileSync(MODELS_PATH, "utf8"));
const byId = new Map();
for (const m of models) { byId.set(m.id, m); if (m.model) byId.set(m.model, m); }
const chain = CHAIN.map((id) => byId.get(id)).filter(Boolean);
if (chain.length === 0) { console.error(`FAIL: 模型链无可用候选 ${CHAIN}`); process.exit(2); }

const SYSTEM_PROMPT = `你是记忆图谱的关系抽取器。输入＝一条工作记忆＋它已关联的实体清单。
任务：判断实体之间在这条记忆叙述中的**语义关系**，输出严格 JSON。

## 第一步：先判「是不是这五种关系之一」，不是就丢弃

绝大多数实体共现**不构成**下列任何一种关系。以下情形**对全部五种关系一律不输出**（实测这些是最主要的误判来源；注意不要换个关系类型绕过黑名单——检查行为塞进 derives_from 同样是错）：
- ❌ **路径/归属/组成关系**：「A 在 B 目录下」「A 属于 B 包」「A 是 B 的组件」「A 是 B 公司的产品」——不是任何关系（例：python 在 workbuddy 目录下 ❌；Neo4j 是 WeKnora 组件 ❌；Claude 是 Anthropic 产品 ❌）
- ❌ **部署/运行方式**：「A 跑在 B 上」「A 用 B 部署」——不是 derives_from（例：weknora 用 docker 部署 ❌）
- ❌ **搬运/导入导出**：「从 A 导出后导入 B」——不是 derives_from（例：workbuddy 文档导入 weknora ❌）
- ❌ **检查/读取/扫描/命名行为**：「A 检查出 B 有问题」「A grep 了 B 的残留」「A 读取 B 的旧数据」「A 的任务名里含 B」——不是 caused_by **也不是 derives_from**（检查/读取/命名都不是关系；例：审计脚本 grep 旧品牌名残留 ❌；旧同步脚本读旧库冻结数据 ❌；哨兵任务名含旧品牌名 ❌）
- ❌ **缓解/修复关系**：「B 的更新缓解了 A」——不是 caused_by（缓解不等于导致）
- ❌ **计划/候选/意向**：「未来将以 A 为主」「A 是候选」——不是 supersedes（尚未发生的取代不是取代）
- ❌ **禁用/建议**：「复杂场景禁用 B 改用 A」——不是 supersedes（使用建议不等于 B 已被作废）
- ❌ **操作顺序纪律**：「先执行 A 再执行 B」「A 之后才做 B」——若讲的是**人的操作规范/收尾清单顺序**，不是 prerequisite_of（系统前置依赖须是技术上的必需，如「先下载才能蒸馏」）
- ❌ **同句出现但无上述语义**：宁可不输出

## 第二步：确认是五种之一后，判方向

- **derives_from**：A 是**产物/副本/改造结果**，B 是**来源/母体**。判据＝「A 由 B 生成/改造/投影而来」。
  ✅ 新库名 derives_from 旧库名（改名改造）｜✅ clean.md derives_from 清洗脚本（脚本产出文件）
- **supersedes**：A 是**新**，B 是**被取代的旧**。判据＝「A 接替/替换/作废 B」，两者必须是**同类事物**。
  ✅ 王倩文 supersedes 高华伟（接任）｜❌ rest supersedes weknora（REST 取代的是 CLI 命令不是产品，不同类）
- **caused_by**：A 是**结果/事故/现象**，B 是**根因**。判据＝「因为 B 所以 A」，把 evidence 读成「因为<target>…所以<source>」必须通顺。
  ✅ git失败 caused_by proxifier假址｜❌ 智能检索技巧0增长 caused_by 公众号运营（反了：运营转向才是因）
- **prerequisite_of**：A 是**前置**，B 是**后继**。判据＝「必须先 A 才能 B」。
- **references**：A **引用/指向** B（文档引路径、配置引键）。无方向歧义，最宽松。

## 硬规则
1. source/target 只能用实体清单里的 id，禁止编造实体。
2. evidence 必须是记忆原文的**连续子串**（原样复制，禁改写），且**必须同时包含 source 与 target 两个实体的名字**，并且**这句话本身必须直接陈述该关系**——evidence 讲的是别的事（如语法坑、操作方法）即使含两个名字也不合格。
3. **方向自检（输出前必做）**：把每条边按上面的判据造句读一遍——caused_by 读「因为 target 所以 source」，derives_from 读「source 由 target 而来」，supersedes 读「source 取代 target」。读不通＝方向反了或类型错了，**丢弃该边**。
4. 抽象概念之间（如「判据」「方法论」）不建边。
5. confidence ∈ [0.6,1]：原文明说＝0.9，强暗示＝0.7-0.8。**拿不准类型或方向就不输出**——漏一条边的代价远小于错一条边。
6. 每条记忆最多 ${MAX_EDGES_PER_MEMORY} 条边。
7. 只输出 JSON：{"relations":[{"source":"ent_xxx","target":"ent_yyy","relation":"caused_by","evidence":"原文子串","confidence":0.9}]}
   无任何关系时输出 {"relations":[]}。禁输出其他文字。`;

function normWs(s) { return String(s ?? "").replace(/\s+/g, " ").trim(); }

async function callLLM(entry, messages) {
  // 🔴 2026-12-04：fallback 链多为推理模型，reasoning_tokens 会吃掉 max_tokens
  // 预算致 content 为空（实测 5 条 no_json 全此因：reasoning 1,383 tok / 上限 2,048）。
  // 修法＝①预算提到 4096 ②非主力候选显式关思考（与 distill_runner fallback 同纪律）。
  // 🔴 2026-12-04：temperature 0.2 被 kimi-k3 拒绝（400 InvalidParameter），
  // 原实现把 400 当「换下一个候选」⇒ 主力全程静默降级到 fallback，22/22 条由
  // fallback 处理却报 ok。教训＝**参数类 400 不是模型故障，不该静默换链**。
  // 修法：用网关通用值 1（与 distill_runner 一致）；低温需求靠 prompt 约束而非参数。
  const payload = { model: entry.model ?? entry.id, messages, temperature: 1, max_tokens: 4096 };
  if (entry.id !== chain[0]?.id) payload.thinking = { type: "disabled" };
  const resp = await fetch(entry.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${entry.apiKey}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(180_000),
  });
  if (!resp.ok) { const e = new Error(`HTTP ${resp.status}`); e.status = resp.status; throw e; }
  const data = await resp.json();
  return data.choices?.[0]?.message?.content ?? "";
}

async function extractRelations(text, entities) {
  const userMsg = `记忆正文：\n${text}\n\n实体清单：\n${entities.map((e) => `- id=${e.id} name=${e.name} kind=${e.kind}`).join("\n")}`;
  const messages = [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userMsg }];
  let lastErr = null;
  for (const entry of chain) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await callLLM(entry, messages);
        const m = raw.match(/\{[\s\S]*\}/);
        if (!m) throw new Error("no_json");
        const parsed = JSON.parse(m[0]);
        if (!Array.isArray(parsed.relations)) throw new Error("bad_shape");
        return { relations: parsed.relations, model: entry.id };
      } catch (ex) {
        lastErr = `${entry.id} ${ex.message ?? ex}`;
        // 🔴 参数类错误（400/422）＝配置缺陷，静默换链会掩盖它 ⇒ 显式告警
        if (ex.status === 400 || ex.status === 422) {
          console.error(`  ⚠️ 参数被拒（${entry.id} HTTP ${ex.status}）——检查 payload 参数兼容性，非模型故障`);
          break;
        }
        if (ex.status && ![429, 500, 503].includes(ex.status)) break;
        await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
      }
    }
  }
  throw new Error(lastErr ?? "all_models_failed");
}

/**
 * 质量闸：逐边校验，返回 {valid, rejected:[{edge,reason}]}。
 * 🔴 评审 P0-1：端点质量黑名单（topic/unverified/archived＋泛词名）——
 * L1 兜底主题词是超级枢纽，语义边挂上去会经 expand 0.45×seed 放大噪声。
 * 🔴 评审 C-1：evidence 必须含两端点名字（子串存在性防不了方向反转与无关句）。
 */
function gateEdges(relations, text, entityById) {
  const normText = normWs(text);
  const valid = [], rejected = [];
  const seen = new Set();
  for (const r of relations ?? []) {
    const reject = (reason) => rejected.push({ edge: r, reason });
    if (!r || typeof r !== "object") { reject("not_object"); continue; }
    const src = entityById.get(r.source), tgt = entityById.get(r.target);
    if (!src || !tgt) { reject("endpoint_not_linked"); continue; }
    if (BANNED_ENDPOINT_KINDS.has(src.kind) || BANNED_ENDPOINT_KINDS.has(tgt.kind)) { reject("endpoint_kind_banned"); continue; }
    if (GENERIC_NAMES.has(src.name) || GENERIC_NAMES.has(tgt.name)) { reject("endpoint_generic"); continue; }
    if (r.source === r.target) { reject("self_loop"); continue; }
    if (!RELATIONS.has(r.relation)) { reject("relation_not_enum"); continue; }
    const ev = normWs(r.evidence);
    if (!ev || ev.length < 6 || !normText.includes(ev)) { reject("evidence_not_substring"); continue; }
    // 端点名必须都在 evidence 内（含别名）；否则 evidence 与该边无关
    const nameIn = (e) => [e.name, ...(e.aliases ?? [])].some((n) => n && ev.toLowerCase().includes(String(n).toLowerCase()));
    if (!nameIn(src) || !nameIn(tgt)) { reject("evidence_missing_endpoint_name"); continue; }
    // 机械后置闸：检查/读取/命名/计划类 evidence 不构成语义关系（references 除外）
    if (r.relation !== "references" && NON_RELATION_EVIDENCE.test(ev)) { reject("evidence_non_relation_act"); continue; }
    let conf = Number(r.confidence);
    if (!Number.isFinite(conf) || conf < MIN_CONF || conf > 1) { reject("confidence_out_of_range"); continue; }
    conf = Math.min(conf, CONF_CAP[r.relation] ?? 0.9);
    const key = `${r.source}|${r.target}|${r.relation}`;
    if (seen.has(key)) { reject("duplicate"); continue; }
    seen.add(key);
    valid.push({ source: r.source, target: r.target, relation: r.relation, confidence: conf, evidence: ev });
    if (valid.length >= MAX_EDGES_PER_MEMORY) break;
  }
  return { valid, rejected };
}

// ---- 队列（只读）----
const ro = openSqliteDatabase(DB);
const placeholders = KINDS.map(() => "?").join(",");
const rows = ro.prepare(
  `SELECT m.id, m.kind, m.content, m.summary FROM memory_items m
   WHERE m.kind IN (${placeholders})
     AND EXISTS (SELECT 1 FROM entity_links l WHERE l.memory_id = m.id)
   ORDER BY CASE m.kind WHEN 'principle' THEN 0 WHEN 'lesson' THEN 1 ELSE 2 END, m.updated_at DESC`,
).all(...KINDS);
ro.close();
const queue = LIMIT > 0 ? rows.slice(0, LIMIT) : rows;
if (queue.length === 0) { console.error("FAIL: 零输入（无待处理记忆）——判据不可空跑全绿"); process.exit(2); }

// ---- 🔴 P1-6 跨进程锁：手动跑与周任务重叠会交错覆盖 progress ⇒ 重复调 LLM ----
mkdirSync(STATE_DIR, { recursive: true });
if (!DRY) {
  if (existsSync(LOCK)) {
    let stale = true;
    try {
      const { pid } = JSON.parse(readFileSync(LOCK, "utf8"));
      process.kill(pid, 0); // 存活探测
      stale = false;
      console.error(`FAIL: 已有批处理进程在跑（pid=${pid}）——禁并发，等它结束或确认其已死后删 ${LOCK}`);
    } catch { /* 进程不存在＝陈旧锁 */ }
    if (!stale) process.exit(2);
    unlinkSync(LOCK);
  }
  writeFileSync(LOCK, JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  const releaseLock = () => { try { unlinkSync(LOCK); } catch { /* noop */ } };
  process.on("exit", releaseLock);
  process.on("SIGINT", () => { releaseLock(); process.exit(130); });
  process.on("SIGTERM", () => { releaseLock(); process.exit(143); });
}

// ---- progress 断点 ----
let progress = {};
if (existsSync(PROGRESS)) {
  try { progress = JSON.parse(readFileSync(PROGRESS, "utf8")); } catch { progress = {}; }
}
function saveProgress() {
  const tmp = PROGRESS + ".tmp";
  writeFileSync(tmp, JSON.stringify(progress, null, 1));
  renameSync(tmp, PROGRESS);
}
// 🔴 gap 随跑随落（原只在跑完写＝中途停机会丢登记，与「不静默跳过」纪律冲突）
function saveGaps() {
  if (DRY || gaps.length === 0) return;
  const prev = existsSync(GAP) ? JSON.parse(readFileSync(GAP, "utf8")) : { items: [] };
  const seen = new Set(prev.items.map((x) => `${x.id}:${x.hash}`));
  let added = 0;
  for (const g of gaps) if (!seen.has(`${g.id}:${g.hash}`)) { prev.items.push(g); seen.add(`${g.id}:${g.hash}`); added++; }
  if (added === 0) return;
  prev.updated = new Date().toISOString();
  const tmp = GAP + ".tmp";
  writeFileSync(tmp, JSON.stringify(prev, null, 1));
  renameSync(tmp, GAP);
}

const store = new SqliteEntityStore(DB);
const contentHash = (r) => createHash("sha256").update(`${r.summary ?? ""}\n${r.content ?? ""}`).digest("hex").slice(0, 16);

const beforeDb = openSqliteDatabase(DB);
const semanticBefore = beforeDb.prepare("SELECT COUNT(*) c FROM entity_relations WHERE relation != 'co_occurs'").get().c;
beforeDb.close();

let ok = 0, skipped = 0, apiFailed = 0, invalid = 0, edgesWritten = 0, edgesRejected = 0;
let edgesInserted = 0, edgesCleared = 0, processedWithEdges = 0;
const samples = [];
const gaps = [];
let cursor = 0;

async function worker() {
  while (true) {
    const i = cursor++;
    if (i >= queue.length) return;
    const r = queue[i];
    const hash = contentHash(r);
    const prev = progress[r.id];
    // dry-run 产物不算完成（未写库）；正式跑只跳过真实写入的 ok
    if (prev && prev.status === "ok" && prev.content_hash === hash && !prev.dry) { skipped++; continue; }
    // 🔴 P2-5：evidence 校验域＝送入 LLM 的同一份截断文本；实体清单同步过滤为
    // 截断文本内出现者（否则尾部实体的边被闸③误杀，或 LLM 引用它看不到的文本）。
    const fullText = `${r.summary ?? ""}\n${r.content ?? ""}`;
    const text = fullText.slice(0, TEXT_LIMIT);
    const normText = normWs(text).toLowerCase();
    let entities;
    try {
      const links = await store.getLinkedEntities(r.id);
      entities = [];
      for (const l of links.slice(0, 12)) {
        const e = await store.getEntity(l.entityId);
        if (!e) continue;
        const visible = [e.name, ...(e.aliases ?? [])].some((n) => n && normText.includes(String(n).toLowerCase()));
        if (visible) entities.push(e);
      }
    } catch (ex) {
      progress[r.id] = { status: "api_failed", content_hash: hash, error: `entity_load:${ex.message}` };
      apiFailed++; saveProgress(); continue;
    }
    if (entities.length < 2) {
      progress[r.id] = { status: "ok", content_hash: hash, edges: 0, note: "lt2_entities" };
      ok++; saveProgress(); continue;
    }
    let result;
    try {
      result = await extractRelations(text, entities);
    } catch (ex) {
      progress[r.id] = { status: "api_failed", content_hash: hash, error: String(ex.message).slice(0, 200) };
      apiFailed++; saveProgress();
      console.error(`  ❌ api_failed ${r.id.slice(0, 8)}: ${String(ex.message).slice(0, 100)}`);
      continue;
    }
    const entityById = new Map(entities.map((e) => [e.id, e]));
    const { valid, rejected } = gateEdges(result.relations, text, entityById);
    edgesRejected += rejected.length;
    if (valid.length === 0 && (result.relations ?? []).length > 0) {
      progress[r.id] = { status: "invalid", content_hash: hash, model: result.model, rejected: rejected.map((x) => x.reason) };
      invalid++; saveProgress();
      // 🔴 P2-4：invalid 不静默跳过——登记 gap 供周治理复核（防闸误杀被断点永久固化）
      gaps.push({ id: r.id, kind: r.kind, hash, reasons: rejected.map((x) => x.reason), head: (r.summary || r.content || "").slice(0, 80) });
      saveGaps();
      continue;
    }
    let inserted = 0;
    if (!DRY) {
      // 🔴 P0-2：重跑先清本通道旧产物（content_hash 变化＝正文改写，旧边可能已失效），
      // 再写新边。手工边（origin NULL）与 co_occurs 不动。
      const cleared = await store.clearRelationsByOrigin(r.id, ORIGIN);
      edgesCleared += cleared;
      for (const e of valid) {
        const before = await store.getRelationsForMemory(r.id);
        const existed = before.some((x) => x.sourceEntityId === e.source && x.targetEntityId === e.target && x.relation === e.relation);
        await store.relate({
          sourceEntityId: e.source, targetEntityId: e.target, relation: e.relation,
          memoryId: r.id, confidence: e.confidence,
          evidence: e.evidence, contentHash: hash, origin: ORIGIN,
        });
        edgesWritten++;
        if (!existed) inserted++;
      }
    }
    edgesInserted += inserted;
    progress[r.id] = { status: "ok", content_hash: hash, model: result.model, edges: valid.length, inserted, rejected: rejected.length, dry: DRY };
    ok++; saveProgress();
    if (valid.length > 0) processedWithEdges++;
    if (samples.length < 20 && valid.length > 0) samples.push({ id: r.id, kind: r.kind, edges: valid });
    if ((ok + invalid + apiFailed) % 50 === 0) console.log(`  …进度 ok=${ok} invalid=${invalid} api_failed=${apiFailed} skipped=${skipped}/${queue.length}`);
  }
}

console.log(`=== 关系批处理: queue=${queue.length} workers=${WORKERS} dry=${DRY} chain=${chain.map((m) => m.id).join("→")} ===`);
await Promise.all(Array.from({ length: WORKERS }, () => worker()));

const afterDb = openSqliteDatabase(DB);
const semanticAfter = afterDb.prepare("SELECT COUNT(*) c FROM entity_relations WHERE relation != 'co_occurs'").get().c;
// 🔴 P1-5：口径改「带 memory_id 的语义边＋覆盖记忆数」（总量含手工 16 条与幂等去重，不能当覆盖）
const batchEdgesAfter = afterDb.prepare(`SELECT COUNT(*) c FROM entity_relations WHERE origin = '${ORIGIN}'`).get().c;
const coveredMemories = afterDb.prepare(`SELECT COUNT(DISTINCT memory_id) c FROM entity_relations WHERE origin = '${ORIGIN}'`).get().c;
afterDb.close();

// P2-4：gap 登记（随跑随落，此处兜底一次）
saveGaps();

const report = {
  dryRun: DRY, queue: queue.length, ok, skipped, invalid, apiFailed,
  edgesWritten, edgesInserted, edgesCleared, edgesRejected, processedWithEdges,
  semanticBefore, semanticAfter, batchEdgesAfter, coveredMemories,
  progressFile: PROGRESS, gapFile: GAP, samples,
};
// 🔴 主力模型零使用＝静默降级（参数被拒/鉴权失效），须显式暴露而非报 ok
// （必须在写报告前算，否则 modelUse 落不进产物——本轮实测过一次）
const modelUse = {};
for (const v of Object.values(progress)) if (v.model) modelUse[v.model] = (modelUse[v.model] ?? 0) + 1;
report.modelUse = modelUse;
// 本地日期（UTC slice 会在东八区凌晨写错日期）
const localDate = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
writeFileSync(join(STATE_DIR, `report-${localDate}${DRY ? "-dryrun" : ""}.json`), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, samples: samples.slice(0, 5) }, null, 1));

// ---- 人群守卫（评审 P0-3：ok>0 不够，须写入增量硬判据）----
if (ok + invalid === 0) { console.error("FAIL: 零有效处理（全部 api_failed 或跳过）"); process.exit(2); }
if (!DRY && ok > 0 && edgesWritten === 0 && invalid === 0) { console.error("FAIL: 处理了记忆但零边零拒绝——抽取通道疑似空转"); process.exit(2); }
// 过闸边数>0 但实际新增=0 且未清旧边 ⇒ progress 丢失后重跑全 ok 零增量（假 ok）
if (!DRY && edgesWritten > 0 && edgesInserted === 0 && edgesCleared === 0) {
  console.error(`FAIL: 过闸 ${edgesWritten} 边但零新增零清理——幂等命中冒充写入（假 ok）`);
  process.exit(2);
}
// 对账：新增边数不得超过过闸边数（超出＝写入路径重复插入）
if (!DRY && edgesInserted > edgesWritten) {
  console.error(`FAIL: 新增 ${edgesInserted} > 过闸 ${edgesWritten}，写入对账不平`);
  process.exit(2);
}
if (!DRY && ok > 0 && !modelUse[chain[0].id]) {
  console.error(`FAIL: 主力模型 ${chain[0].id} 零使用（全部降级到 fallback）——查参数兼容性/鉴权，禁当作正常`);
  process.exit(2);
}
process.exit(0);
