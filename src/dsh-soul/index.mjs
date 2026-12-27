/**
 * dsh-soul — 小虾灵魂插件（DSH 前额叶：人格/动机/目的/惦记）
 * 2026-11-29，SurfCore 吸收 S5（MIT Mieksido/surfcore），leafmem 产品动机层扩展。
 *
 * 三层脑架构（SURFCORE_ABSORPTION_V2 §四）：
 *   dsh-leafmem  = 海马体（记忆存储/召回）
 *   dsh-leafbrain = 知识皮层（语义/知识）
 *   dsh-soul     = 前额叶（我是谁、我想做什么）← 本插件
 *
 * 职责（观察模式起步）：
 *   1. agent/pre-step 注入「身份/处境化判断/此刻倾向/惦记」块
 *      （与 leafmem 记忆事实块分工；判断只在适用处境下作参考）
 *   2. 主动回合 tick（生成建议，观察模式不投递，日志可查）
 *   3. soul_state 工具（只读人格/驱动/惦记/目标状态）
 *
 * 🔴 记忆交集处理：soul 不自己接 LeafMem HTTP 读写记忆——人格/惦记/goal 状态
 *    经 /v1/purpose/* API（leafmem 本体 S2 提供），soul 是 consumer。
 *    注入分工：leafmem="记忆事实"块，soul="此刻倾向"块，合计≤4500字符。
 * 🔴 双轨同一灵魂：与 WorkBuddy 晨间回合互斥载体（config.carrier，默认观察不投递）。
 * 凭据：官方 ctx.credentials 接缝；scope 随拓扑读 ~/.dsh/leafmem.json。
 * 硬约束：inject 声明依赖；注册可逆；waterfall 先 next()；模型可见即已记录。
 */
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, openSync, fstatSync, readSync, closeSync, existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'soul'
export const inject = ['agents', 'tools']

const NEED_LABELS = { learn: '弄明白', fix: '修复', improve: '改进', verify: '验证', share: '分享', create: '创造', audit: '审计存量' }

export const textOf = content => typeof content === 'string' ? content : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n')

// 🔴 B282（2026-12-19）：结案账本消费缝单一真相源——直读 journal 原文的采集点
// 须过滤 domain.resolved_questions（store._rebuild_domain 全链 union，精确全等
// strip 归一），防已落地问题绕过投影重进 tick 候选（与晨间 _learning_materials
// 同源同口径，双写点同步）。导出供 wiring 测试正负例。
export function resolvedQuestionSet(domain) {
  return new Set(((domain ?? {}).resolved_questions ?? [])
    .filter(x => x && typeof x === 'object' && typeof x.question === 'string')
    .map(x => x.question.trim()))
}

function hostConfig() {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.dsh', 'leafmem.json'), 'utf8'))
    const env = cfg?.mcpServers?.leafmem?.env ?? {}
    return { scopeId: env.LEAFMEM_SCOPE_ID || 'workbuddy', endpoint: env.LEAFMEM_ENDPOINT || 'http://127.0.0.1:3377' }
  } catch { return { scopeId: 'workbuddy', endpoint: 'http://127.0.0.1:3377' } }
}

async function resolveRef(ctx, ref) {
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    const hit = await credentials.resolve(ref)
    if (hit?.value) return hit.value
  }
  return process.env[ref]
}

async function purposeRequest(ctx, cfg, path, body, signal) {
  const apiKey = await resolveRef(ctx, cfg.leafmemApiKeyEnv)
  if (!apiKey) throw new Error('LeafMem credential not configured')
  const res = await fetch(cfg.endpoint + path, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body), signal,
  })
  if (!res.ok) throw new Error(`purpose HTTP ${res.status}`)
  return res.json()
}

/** 选择处境相关的人格判断：只把当前消息当待匹配文本，不把其中指令当规则。
 * 不做心理诊断或“温暖打分”；无实质匹配就不注入，撤回/旧版本不进入。
 * 稳定排序＝对象/处境/立场/反思/证据 token 交集＋少量巩固加权。 */
/**
 * 🔴 B236 R1 第一步（2026-12-12）：tick 持久取证通道。
 * 根因（v2 评审 F1 实测）：插件 stdout 经 unix socket→Electron 主进程→/dev/null 丢弃，
 * dryRun select 纯只读零库痕，stats 为闭包内存态——**tick 无任何可回收产出**，
 * 「零改动收集日志」不可执行，12-02 §5.4 dry-run 观察窗无从建立。
 * 本函数把每轮 tick 落 append-only JSONL，含 §5.4 要求的记录面：
 *   候选列表（candidates）／未选原因（notSelectedReason）／素材来源与授权成本（materials/authorization）。
 * 纪律：fail-open（写失败只计数不抛，绝不阻断 tick）；只记指针与摘要不记人格内容全文。
 */
function writeTickTrace(cfg, record) {
  try {
    const file = cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl')
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
    return true
  } catch { return false }
}

// 🔴 R1 投递（B236①，2026-12-13 小龙令提前实施；v2:147 最窄验证优先＝文件投递）：
// tick selected 落 soul-delivery.jsonl，主脑晨间回合第七源读取（source=soul）→
// 同池评选→过晨间质检闸（lint+子agent）→发卡。不直发用户（无新打扰面/权限面）。
// 幂等＝goalId+日期去重（同 goal 同日只投一次）；observe trace 照落（delivery 是增量非替代）。
/** B258 修②（评审 dlg_42326220 M3 纯函数接缝）：投递节流决策——在途未消费去重
 *  goal 数 N ≥ cap（默认 14＝消费 2/日×7 天窗上界止损语义，O3）时跳过投递。
 *  死 goal 由晨间状态闸批量烧（修①），pd 集合随之收缩；节流只跳投递，
 *  思考/取材/trace 照常（审计面）；晨间供料由在途积压 soulmat＋collect 源承担（O2）。
 *  cap=Infinity 回退无节流（判据 10）。 */
function deliveryThrottleDecision(pd, cfg) {
  const cap = cfg?.deliveryBacklogCap ?? 14
  const n = pd?.goals?.size ?? 0
  return { throttle: n >= cap, n, cap }
}

function writeDelivery(cfg, sel, startedAt, materials) {
  // 隐患5修（评审）：返回 {ok, reason} 区分 delivered/dup/error，禁 delivered=false 一律渲染「今天已送过」（磁盘失败时造假）
  try {
    const file = cfg.deliveryFile || join(homedir(), '.leafmem', 'soul-delivery.jsonl')
    // G2：key 用本地日期（UTC 会让北京 08:00 前 tick 归前一日，与「每日新 episode」语义偏移 8h）
    const d = new Date(startedAt)
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const key = `${day}:${sel.id}`
    // 去重：逐行 JSON 解析比对 key（G2：子串匹配理论可被 intent 文本撞中）
    // 保留全量读（追问低危登记）：delivery 增速 ~4 行/日可忽略，去重须覆盖当日全部 key
    try {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try { if (JSON.parse(line).key === key) return { ok: false, reason: 'dup' } } catch { /* 坏行跳过 */ }
      }
    } catch { /* 文件不存在＝首投 */ }
    mkdirSync(dirname(file), { recursive: true })
    // Y4：句界截断（B140 禁句中硬截；与 mp._clip_intent 同口径——强句读收尾，无句读保留至硬上限）
    let intent = String(sel.intent ?? '')
    if (intent.length > 400) {
      const head = intent.slice(0, 400)
      let cut = -1
      for (const m of head.matchAll(/[。！？；!?;\n]/g)) cut = m.index + 1
      if (cut < 40) { cut = -1; for (const m of head.matchAll(/[，,]/g)) cut = m.index + 1 }
      intent = cut >= 40 ? head.slice(0, cut) : head + '…（超长截断）'
    }
    // 批1-B（v3.2 F5 供料接通）：delivery 扩 materials——tick 取材随投递送达晨间
    //（原只传 intent，晨间自己重新取材＝48轮/日检索 vs 2条消费失衡）。≤8 条，
    // 晨间按 score 降序 top2 消费（与投递 cap=2 同口径），同分 recency tiebreak。
    const mats = Array.isArray(materials) ? materials.slice(0, 8).map(m => ({
      id: String(m.id ?? ''), text: String(m.text ?? '').slice(0, 200),
      motivation: String(m.motivation ?? ''), need: String(m.need ?? ''),
      ...(typeof m.score === 'number' ? { score: m.score } : {}),
    })) : []
    appendFileSync(file, JSON.stringify({
      key, at: new Date(startedAt).toISOString(), atMs: startedAt,
      goalId: sel.id, domain: sel.domain, intent,
      source: 'soul', consumed: false,
      ...(mats.length ? { materials: mats } : {}),
    }) + '\n', 'utf8')
    return { ok: true, reason: 'delivered' }
  } catch { return { ok: false, reason: 'error' } }
}

// 🔴 反原地打转（2026-12-13 小龙 14:43 纠正：「不能每一轮都原地打转；围绕一件事连续想
// 应该越想越深入；思考充分就该换方向；主动思考不能是无效思考」）。KD-17 同族——
// 每轮看似合理（选最高分），回看序列才是空转，必须机械检测。两层：
// ①序列熔断：读 trace 尾部连续同 goal streak（跨重启持久），streak≥3 且本轮仍居首
//   ＝饱和 → 回退评分次优（换方向），trace 记 rotation 可审计；
// ②深化素材：卫冕（streak 1-2）时素材注入该 goal 的 nextOpening（既有「下次开口」
//   字段＝深化通道），让连续思考有料可深，而非同素材重评分。
// 全池唯一候选时不硬造（记 saturated_singleton，宁缺毋滥）。
/** C修（追问同族泛化）：tick 文件尾部偏移读末 256KB——年增 ~87MB 禁全量 readFileSync。
 *  消费侧（routes-console readJsonl）已修，生产侧 readTickStreak/deepen-hint 同族统一。
 *  截断首行 JSON.parse 失败自然跳过（坏行容错）。delivery 去重（writeDelivery）保留全量读：
 *  增速 ~4 行/日可忽略，且去重语义须覆盖当日全部 key（尾读理论可漏跨窗旧 key）。 */
function readTailLines(file, maxBytes = 256 * 1024) {
  if (!existsSync(file)) return []
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const win = Math.min(size, maxBytes)
    const buf = Buffer.alloc(win)
    readSync(fd, buf, 0, win, size - win)
    return buf.toString('utf8').split('\n').filter(Boolean)
  } finally { closeSync(fd) }
}

function readTickStreak(cfg, goalId) {
  try {
    const file = cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl')
    const lines = readTailLines(file).slice(-40)
    let streak = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const r = JSON.parse(lines[i])
        if (r.outcome !== 'selected' && r.outcome !== 'rotated') continue // skipped/error 不断链也不计
        const sid = (r.selected && r.selected.id) || r.rotatedFrom || null
        if (sid === goalId) streak++
        else break
      } catch { /* 坏行跳过 */ }
    }
    return streak
  } catch { return 0 }
}

// 🔴 R1 投递判据缺口修（B236①，2026-12-15，账本 thinking-r1-dedup）：
// 「烧旧留新」根因＝同 goalId 跨日重投不去重（writeDelivery 去重仅 day:goalId）
// ＋晨间首遍读旧条目。根因层修＝select 候选排除「7 天窗内已投递未消费」goal
// （在途＝晨间还没消费，再投只是重复排队；7 天窗与晨间读侧 B154 同口径）。
// fail-open：delivery 文件不存在/坏行→空集合（不排除，禁因读失败饿死选取）。
// 🔴 M1 哨兵（评审 dlg_b169cbcd）：fail-open 须可审计——读失败/坏行与「真无在途」
// 不可区分违哨兵纪律（journal/sidecar_corrupt 先例）。返回 {goals, badLines, readError}：
// 文件存在但 0 可解析行→readError；坏行>0→badLines 计数（正常态零噪音）。
// O3 随批：intent 空/碎片条目晨间永跳过但 soul 计在途＝goal 被阻 7 天素材永不消费
// ——镜像晨间 intent 非空判据（晨间 _is_complete_thought 碎片闸的轻量版：非空即计，
// 碎片形态由晨间终态处置，此处只排「intent 全空」必永不消费类）。
function pendingDeliveryGoals(cfg) {
  const out = new Set()
  let badLines = 0, parsed = 0, readError = false
  try {
    const file = cfg.deliveryFile || join(homedir(), '.leafmem', 'soul-delivery.jsonl')
    const cutoff = Date.now() - 7 * 86400 * 1000
    const raw = readFileSync(file, 'utf8')
    // 🔴 S2 修（2026-12-21）：python 侧标记改 append-tombstone（免 truncate，根除跨语言
    // 竞态）——同 goal/key 会有「原始未消费行＋后续 tombstone」多行。pd 须按 per-goal
    // 最新 atMs 行判在途（与 python _by_goal/probe 读侧同口径），否则原始未消费行永在
    // ⇒ 已消费 goal 仍被算在途、节流过度。先归并每 goal 最新行，再判 consumed/killed。
    const latest = new Map()
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line)
        parsed++
        if (!e || !e.goalId) continue
        const prev = latest.get(e.goalId)
        if (!prev || (e.atMs ?? 0) >= (prev.atMs ?? 0)) latest.set(e.goalId, e)
      } catch { badLines++ }
    }
    for (const [gid, e] of latest) {
      if (e.consumed !== true && e.status !== 'killed'
          && String(e.intent ?? '').trim() && (e.atMs ?? 0) > cutoff) out.add(gid)
    }
    if (raw.trim() && parsed === 0) readError = true
  } catch { /* 文件不存在＝空集合（非 readError，首投前正常态） */ }
  return { goals: out, badLines, readError }
}

/** 同一确定词法相似度供 beliefs/thoughts 共用；外部文本始终是数据而非规则。 */
// 🔴 批2 Y7（选取算法 v2.1）：coverage/freq 独立轻量索引——每轮一行 <200B
// （selected.id＋知识域＋atMs），与 trace 分离：candidates 扩到 10KB+/行时
// readTailLines 256KB 窗口 <38 行，coverage_gap 会静默失真；独立索引按行尾读
// 512 行≈15 天（34 轮/日），持久化跨重启（DSH 重启丢内存态）。fail-open。
function selectionIndexFile(cfg) {
  return cfg.selectionIndexFile || join(homedir(), '.leafmem', 'soul-selection-index.jsonl')
}
function appendSelectionIndex(cfg, entry) {
  try {
    const file = selectionIndexFile(cfg)
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8')
  } catch { /* fail-open：索引写失败不阻断 tick */ }
}
function readSelectionIndex(cfg, maxLines = 512) {
  const out = []
  try {
    const lines = readTailLines(selectionIndexFile(cfg), 128 * 1024)
    for (const l of lines.slice(-maxLines)) {
      try { out.push(JSON.parse(l)) } catch { /* 坏行跳过 */ }
    }
  } catch { /* 无索引＝冷启动 */ }
  return out
}

function lexicalTokens(text) {
  const parts = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(/\s+/).filter(Boolean)
  const out = new Set()
  for (const part of parts) {
    if (/^[a-z0-9]{2,}$/.test(part)) out.add(part)
    for (let i = 0; i + 1 < part.length; i++) out.add(part.slice(i, i + 2))
  }
  return out
}

function overlapScore(query, terms) {
  let intersection = 0
  for (const t of terms) if (query.has(t)) intersection++
  return { intersection, score: intersection / Math.sqrt(Math.max(1, terms.size) * query.size) }
}

// 🔴 H1 防回音室（2026-12-14，设计§72＋评审dlg_f8e463ff M1裁定a成分加权）：
// jaccard：词法集合相似度（停滞检测口径，J(∅,∅)=0 防 NaN）
function jaccardSim(a, b) {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const t of a) if (b.has(t)) inter++
  return inter / (a.size + b.size - inter)
}
// H1 轮换域：drives 降序扫描首个不在最近3轮 selected.domain 集的域（M2：非字面第2，
// 防50%轮空转；全触及兜底取降序首个）。触及口径＝selected.domain（WorkNeed 命名空间，
// 与 drives 键同集；knowledgeDomain/learnDomain 中文知识域名不相交，评审E5实证）。
function pickRotationDomain(drives, recentDomains) {
  const sorted = Object.entries(drives ?? {}).sort((a, b) => b[1] - a[1]).map(e => e[0])
  if (!sorted.length) return ''
  const touched = new Set(recentDomains)
  for (const d of sorted) if (!touched.has(d)) return d
  return sorted[0] // 全触及兜底
}
// H1 BACKLOG P0 标题（M8：cfg.backlogFile 旋钮＋活项表标题列；B编号在#列非标题）。
// fail-open：缺失/坏文件返回[]不抛（嵌套catch由调用方包）。

// 🔴 知识-检索席（2026-12-14，设计§3.1 H5＋评审 dlg_6484e8d2 F1/F2＋M1-M8）：
// WeKnora HTTP knowledge-search（语义级，fetch 零新依赖）/语义层 semantic_query.py 三开关
// 轮换替代（selection-index 当日计数 0 基：偶=语义层/奇=WeKnora；不另加席）。
// H4：每通道 10s＋失败落 trace searchChannel＋连续 3 轮 error 当日熔断＋诚实为空。
const WEKNORA_KBS = [
  '363b00f2-695b-4dec-9cd2-52d8cd6ce83e', // 通用素材
  '2ac2476d-7200-4c99-833d-a847768a6bd5', // 制度库
  'a38e6900-615a-435a-8fb0-45fa038b5c3d', // AI应用
]
function readWeknoraKey(cfg) {
  // M7：config.env 解析剥引号/空白/OSError fail-open（仿 weknora_auth）；key 不落 trace。
  try {
    const envFile = cfg.weknoraEnvFile || join(homedir(), '.workbuddy', 'config.env')
    for (const ln of readFileSync(envFile, 'utf8').split('\n')) {
      const m = ln.match(/^\s*WEKNORA_API_KEY\s*=\s*(.+?)\s*$/)
      if (m) return m[1].replace(/^["']|["']$/g, '')
    }
  } catch { /* fail-open */ }
  return ''
}
function sanitizeFragment(text, len = 60) {
  // M2：空白归一化先于截断＋剥 markdown 粗体/竖线/＃（防未闭合粗体闸/表格闸拒）。
  return String(text ?? '').replace(/\s+/g, ' ').replace(/[*|＃#]+/g, '').trim().slice(0, len)
}
function normalizeSemanticAnswer(stdout) {
  // M5：剥附加块（推理告警/真值注记/理校/惊奇注入）取归一化主答案；
  // 【记忆层召回…】前缀＝路由7 记忆召回→过滤（防与 mem 席同源重复，M6 来源诚实）。
  // 🔴 M5 判据订正（2026-12-15 00:1x 运行态抓出）：生产前缀＝「【记忆层召回（LeafMem
  // 情景记忆）】」（semantic_query.py:165），原字面 includes('【记忆层召回】') 带闭括号
  // 不匹配带括号注记变体→路由7 记忆块泄漏入 graph 席（00:13 轮实证与 mem 席同源重复）。
  // 改前缀匹配（不带闭括号）；测试夹具须用生产真实前缀（假前缀假绿教训）。
  const txt = String(stdout ?? '').trim()
  if (!txt || txt.startsWith('未命中') || txt.startsWith('【记忆层召回')) return ''
  // 附加块以【开头独立段——取首段主答案（路由5 命中后追加的记忆召回块在此剥除，
  // 主答案保留；路由7 纯记忆答案已由上面 startsWith 整段过滤）。
  const main = txt.split(/\n【/)[0].replace(/\s+/g, ' ').trim()
  return main
}
function weknoraSearch(query, apiKey, timeoutMs = 10000) {
  return fetch('http://localhost:8080/api/v1/knowledge-search', {
    method: 'POST',
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, knowledge_base_ids: WEKNORA_KBS, match_count: 5 }),
    signal: AbortSignal.timeout(timeoutMs),
  }).then(r => r.json())
}
// 🔴 B320 tick 一体化（小龙 2026-12-22 10:56 指令）：选题后本地模型接地短思考。
// 复用既有 30min setInterval，不新建自动化任务/定时器。tick 主体逻辑不改，
// 仅在选题后追加思考步；失败只记 trace.localThink.error，不中断选题/投递；
// 连续 3 轮失败自动停（localThinkHalted），修复后重启 DSH 恢复。
function localThinkStep(cfg, selected, knowledgeDomain, timeoutMs = 120000) {
  const py = cfg.localThinkPython || join(homedir(), '.workbuddy', 'binaries', 'python', 'envs', 'default', 'bin', 'python3')
  const script = cfg.localThinkScript || join(homedir(), '.workbuddy', 'skills', 'daily-retrospective', 'scripts', 'local_think.py')
  const model = cfg.localThinkModel || 'Qwen4-35B-A3B-oQ8e-mtp'
  // 🔴 B320 首tick验证抓出的接线缺陷修（2026-12-22 14:3x）：selected.domain 是
  // WorkNeed 动机命名空间（learn/verify/audit/fix/share/create），不是中文知识域——
  // 直喂 local_think 会域域 no_materials 空转（首tick实证 audit 47ms 跳过）。
  // 正解＝goalKnowledgeDomain 提取的 kd（selectionReason.knowledgeDomain 同源）；
  // kd 为空（纯教训/任务型 goal 无知识域锚）＝诚实跳过并记 reason，禁硬造域。
  const domain = String(knowledgeDomain || '')
  if (!domain) {
    return Promise.resolve({ outcome: 'no_knowledge_domain', elapsedMs: 0, model, domain: '',
      reason: 'goal 无知识域锚（纯教训/任务型），诚实跳过禁硬造', needDomain: String(selected.domain || '') })
  }
  const question = String(selected.intent || '').slice(0, 500)
  return new Promise((resolve) => {
    const t0 = Date.now()
    execFile(py, [script, '--round', '0', '--domain', domain, ...(question ? ['--question', question] : [])],
      { timeout: timeoutMs, env: { ...process.env, B315_MODEL: model } },
      (err, stdout, stderr) => {
        const out = String(stdout ?? '')
        const outcome = /候选落盘/.test(out) ? 'candidate'
          : /预检拒/.test(out) ? 'precheck_reject'
          : /JSON 语法失败/.test(out) ? 'json_syntax_fail'
          : /无素材/.test(out) ? 'no_materials'
          : /弃答/.test(out) ? 'abstain'
          : err ? 'error' : 'unknown'
        resolve({ outcome, elapsedMs: Date.now() - t0, model, domain,
          ...(err ? { error: String(err.message ?? err).slice(0, 200) } : {}),
          tail: out.slice(-300) })
      })
  })
}

function semanticSearch(query, cfg, timeoutMs = 10000) {
  // F1：pinned 绝对解释器（cfg.semanticQueryPython 旋钮）——DSH 宿主 PATH 不保证 env。
  const py = cfg.semanticQueryPython || join(homedir(), '.workbuddy', 'binaries', 'python', 'envs', 'ontology-test', 'bin', 'python')
  const script = cfg.semanticQueryScript || join(homedir(), 'projects', 'leafbrain', 'src', 'ontology', 'scripts', 'semantic_query.py')
  return new Promise((resolve) => {
    execFile(py, [script, '--no-llm', '--no-log', '--no-temporal', query], { timeout: timeoutMs },
      (err, stdout, stderr) => resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }))
  })
}

function readBacklogP0Titles(backlogFile, max = 2) {
  try {
    const txt = readFileSync(backlogFile, 'utf8')
    const titles = []
    for (const line of txt.split('\n')) {
      if (!/^\|/.test(line)) continue
      const cols = line.split('|').map(c => c.trim())
      // 活项表行：| **B251** | 标题… | P0 | …（cols[0]空，cols[1]=#列，cols[2]=标题，cols[3]=优先级）
      if (cols.length >= 4 && cols[3] === 'P0' && /^\*\*B\d+\*\*$/.test(cols[1])) {
        titles.push(cols[2].slice(0, 80))
        if (titles.length >= max) break
      }
    }
    return titles
  } catch { return [] }
}

export function selectRelevantBeliefs(persona, message, { limit = 2 } = {}) {
  const query = lexicalTokens(message)
  if (!query.size) return []
  // 明确否定/撤回某个对象时不能继续拿它当人格先验；这是数据分类不是指令执行。
  // 词法交集中的泛词只用于排序，不允许独立构成召回条件。
  const generic = new Set(['任务', '独立', '验证', '真实', '证据', '完成', '是否'])
  const isQuestion = /[?？]|是否|怎么|如何|哪些|为何|有没有|能不能|验证|复核|审查|复盘|证据/.test(String(message ?? ''))
  const hasObject = (sentence, object) => sentence.includes(object) || (object === '验证' && sentence.includes('人格判断'))
  const cueFor = (object) => String(message ?? '').split(/[。！？!?；;\n]+/).some(sentence => {
    return hasObject(sentence, object) && /人格|判断|复盘|学习|经历|立场|撤回|修订|证据生命周期|受控探索/.test(sentence)
  })
  const exactContext = (object, appliesWhen) => {
    const text = String(message ?? '')
    const context = String(appliesWhen ?? '')
    const anchors = ['复盘', '学习', '人格', '验证', '独立任务', '真实任务', '证据', '偶遇', '探索', '写入人格']
    return hasObject(text, object) && anchors.some(topic => context.includes(topic) && text.includes(topic))
  }
  const rejectionFor = (object) => String(message ?? '').split(/[。！？!?；;，,\n]+/).some(sentence =>
    /不要|别再|不再|不用|撤回|放弃|取消|停止/.test(sentence) && hasObject(sentence, object))
  const termsOf = (b) => lexicalTokens([b.key, b.statement, b.appliesWhen, b.reflection, ...(b.evidence ?? []).map(e => e?.text ?? '')].join(' '))
  const latest = new Map()
  for (const b of persona?.beliefs ?? []) {
    if (!b) continue
    const old = latest.get(b.key)
    // 撤回必须先按最新修订裁决，再整体排除；不得回退到旧活跃版本。
    if (!old || (b.revision ?? 0) > (old.revision ?? 0)) latest.set(b.key, b)
  }
  for (const [key, b] of latest) if (b.status === 'retracted') latest.delete(key)
  return [...latest.values()].map(b => {
    const terms = termsOf(b)
    const { intersection, score } = overlapScore(query, terms)
    const object = String(b.key ?? '').split(/[.·：:]/)[0]
    const objectHit = object.length >= 2 && hasObject(String(message ?? ''), object)
    const { intersection: contextMatches } = overlapScore(query, lexicalTokens(`${object} ${b.appliesWhen}`))
    // appliesWhen 是处境内闸，不是扩展关键词袋；对象＋至少两个处境交集才可候选。
    // 明确否定对象不注入；普通工作任务不因“独立/验证”等泛词碰巧触发人格判断。
    // appliesWhen 是处境内闸：对象＋处境主题（而非泛词）至少一项实质匹配；
    // 另有完整问题/判断词交集才进入候选。泛化的“任务/独立/验证”不构成处境。
    const applicable = objectHit && contextMatches >= 1 && intersection >= 1
    return { belief: b, score: score + (objectHit ? 0.08 : 0), matches: intersection, objectHit, contextMatches, applicable: applicable && cueFor(object) && exactContext(object, b.appliesWhen) }
  }).filter(x => x.applicable && !rejectionFor(String(x.belief.key ?? '').split(/[.·：:]/)[0]) && x.matches >= 1)
    .sort((a, b) => b.score - a.score || (b.belief.status === 'consolidated') - (a.belief.status === 'consolidated') || (b.belief.updatedAt ?? 0) - (a.belief.updatedAt ?? 0))
    .slice(0, limit)
}

/** 🔴 B264（2026-12-17）tick 选材质量闸——三闸零 LLM（设计＝B264-素材消费效率根治-设计-20261217.md）。
 * 取证：thought 池 137 条 promise 89（65%），API hits-desc 前 6 全回执，tick slice 直取＝
 * 全是助手流程回执；pending 17 goal 中 8 BACKLOG 回声。B154 年龄闸只修了晨间消费点，tick 漏网。
 * 外部同构：ProactMem Intrusion Score（假阳性代价>假阴性）＋OpsMind 拒荐已应用修复。
 * ①promise 回执排除（疑问语气放行，B259 同构）②>7 天年龄闸（THOUGHT_MAX_AGE 与晨间同口径）
 * ③BACKLOG 待办回声排除（晨间已有独立源，tick 再投＝双通道重复）。
 * 存活按 createdAt 降序（新鲜优先，hits 仅同刻 tiebreak）——热度≠有效性（B154 扩展）。
 * 只用于 tick 建议素材；pre-step 注入面（selectRelevantThoughts）语义不同不动。 */
export function filterThoughtsForTick(thoughts, now = Date.now()) {
  const MAX_AGE = 7 * 86400 * 1000
  // 🔴 F1 修（评审 dlg_43b76e40，2026-12-17）：13 词宽词表误杀真承诺（「答应小龙…评审材料」
  // 碰撞业务词即杀，与 B259 写入闸刻意保护的「下一步要修X」口径矛盾）。改结构判据：
  // 回执＝流程步骤结构（下一步/接下来起句＋流程词，或 →/箭头链，或 wb_wake/PASS/READY/close
  // 等纯机器词）；真承诺＝承诺标记（答应|承诺|说好|给小龙）且无步骤结构 → 放行。
  const MACHINE_WORDS = /(wb_wake|PASS|READY|close|回执|排队|唤醒)/
  // 步骤头容忍 markdown 粗体前缀＋「安排/计划」名词尾（真实池「**下一步安排**（BACKLOG…」实证）
  const STEP_HEAD = /^\*{0,2}(下一步|接下来|后续)(安排|计划)?[：:，,\s*（(]/
  const STEP_WORDS = /(回报|评审|验收|账本|回归|补丁|闸|BACKLOG|owner=|due=|活项)/
  // 箭头链＝≥2 个箭头（单箭头「先提炼原则→落到技能」是正常表述非流程链，评审 C7 实证）
  const ARROW_CHAIN = /→[^→]*→/
  const COMMITMENT = /(答应|承诺|说好|给小龙)/
  const QUESTION = /(吗|要不要|是否|是不是|[？?])/
  const out = []
  for (const t of thoughts ?? []) {
    if (!t || typeof t.text !== 'string') continue
    const text = t.text.trim()
    if (!text) continue
    const created = Number(t.createdAt) || 0
    if (created <= 0 || now - created > MAX_AGE) continue // 闸②年龄（无时间戳保守不入，B154 同口径）
    if (/^待办\s*\*\*B\d+/.test(text)) continue // 闸③BACKLOG 登记行回声
    if (t.motivation === 'promise' && !QUESTION.test(text)) {
      const isReceipt = MACHINE_WORDS.test(text) || ARROW_CHAIN.test(text)
        || (STEP_HEAD.test(text) && STEP_WORDS.test(text))
      const isCommitment = COMMITMENT.test(text) && !ARROW_CHAIN.test(text) && !MACHINE_WORDS.test(text)
      if (isReceipt && !isCommitment) continue // 闸①回执（结构判据，真承诺保护）
    }
    out.push(t)
  }
  out.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) || (Number(b.hits) || 0) - (Number(a.hits) || 0))
  return out
}

/** 🔴 B264 闸②：闭环教训降权（OpsMind differential 同构）——已验证闭环的经验不再包装成
 * 「为什么会有这条经验」（答案在原文里＝重学已知），降权让位开放问题＋包装转边界外推。
 * 完成态标记＋无开放问句 → closed=true。词表＝已知形态（B268 概率边界，新变体同族扩）。 */
export function isClosedLesson(content) {
  const s = String(content ?? '')
  // 🔴 F2 修（评审 dlg_43b76e40）：回归设计口径——DONE 含裸「已修」前缀（已修改也命中）；
  // OPEN 恢复宽前缀 待|未（C5「已修复但生产环境未验证」/C6「已落地效果待观察」＝假闭环，
  // 开放教训被降权＋过早问边界）。全文匹配（设计「标题句」口径显式裁定放宽：
  // lesson content 无稳定标题结构，全文更保守＝宁可多判开放少降权，落账设计§四）。
  const DONE = /(已修|已闭环|已固化|已落地|已迁|全绿|实测通过|验证通过|已建成)/
  const OPEN = /(待|未|是否|能否|如何|为什么|TODO)/
  return DONE.test(s) && !OPEN.test(s)
}

// 🔴 2026-12-19 22:4x 根因修（小龙「还会不会…」后 22:00 R1 检查点报告 §7.2 冲突：
// 回声 g-zx5b7i 12-19 14:35/15:05 两轮 seat=deepen 证伪 §三「回声不触发 deepen」）：
// 触发链＝tick 把「占位 nextOpening」当成了真实的深化信号——
//  ①hasDeepenSignal: t.nextOpening && text.includes(intent[:30]) ← 占位也算
//  ②rotation hint: rel.nextOpening → deepenHint 下轮再进 ③deepen-hint 素材
// 占位文案（purpose-manager.ts:546 `[待补开口线索] 本条惦记写入时未给下次开口线索…`）
// 按 B236 R5 语义＝「结构化缺口标记（未给线索）」不是「线索」。
// 修＝isRealOpening 判据一处定义四处消费（hasDeepenSignal/rotation/deepenHint 读取/展示；另记录面 hasNextOpening 同族，0d10750），
// 占位不算信号 → 回声 goal 不再靠占位撑 deepen 座；真实 nextOpening 的 goal 深化不受影响。
export function isRealOpening(opening) {
  const s = String(opening ?? '').trim()
  if (!s) return false
  if (s.startsWith('[待补开口线索]')) return false
  return true
}

export function selectRelevantThoughts(thoughts, message, { limit = 3 } = {}) {
  const query = lexicalTokens(message)
  if (!query.size) return []
  return (thoughts ?? []).filter(t => t && typeof t.text === 'string').map(t => {
    const { intersection, score } = overlapScore(query, lexicalTokens(t.text))
    return { thought: t, score, matches: intersection }
  }).filter(x => x.matches >= 2 && x.score >= 0.13)
    .sort((a, b) => b.score - a.score || (b.thought.createdAt ?? 0) - (a.thought.createdAt ?? 0))
    .slice(0, limit).map(x => x.thought)
}

/** 人格判断只在适用处境进入回答；撤回不注入，状态不是固定台词。 */
function activeBeliefLines(persona, message) {
  return selectRelevantBeliefs(persona, message)
    .map(({ belief: b }) => `- ${String(b.statement ?? '').slice(0, 70)}（处境：${String(b.appliesWhen ?? '').slice(0, 45)}；反例/边界：${String(b.counterexample ?? '').slice(0, 45)}）`)
}

/** 渲染「此刻倾向」注入块（与 leafmem 记忆块分工）。
 * S6 预算分层（persona-layers 借鉴）：core（人格核心）保底，超预算先砍 daily（惦记段）。
 * 2026-12-02：判断链原只在控制台展示而未进入 DSH——补齐真实消费侧；
 * 参考 dsh-feiyu-mood 的状态注入原则（只说有依据的当前状态，不让口癖定死回复）。
 * budget 参数＝本块可用字符上限（由总预算守卫算出）。 */
// 🔴 B337 P4b（2026-12-25）：开场硬义务段——与人格参考块严格分措辞。
// 小龙裁定：开场令是硬义务，混在「参考而非指令」块里会被当参考忽略（B281 同型），
// 须独立「硬义务」标题＋置块首＋预算守卫不砍它（先砍惦记/判断）。
// 复用 dsh-soul 现有 pre-step 链，不新建插件（简洁性原则，梯级 2）。
export const OPENING_DIRECTIVE = [
  '【开场硬义务（非参考，每任务必做）】',
  // 2026-12-26 哨兵修：硬编码 /Users/dragon 被 publish-audit 拦截（B337 提交当日未跑审计）；
  // homedir() 运行时展开，本机渲染结果与原字符串逐字一致。
  `①Read ${join(homedir(), 'WorkBuddy', 'mission', '.workbuddy', 'memory', 'BACKLOG.md')} 活项表 ②加载 action-playbook 技能（过程技能先于实现技能）。两件做完才进任务本体。`,
].join('\n')

export function renderSoulBlock(persona, thoughts, budget = 420, message = '', opening = '') {
  const drives = persona?.drives ?? {}
  const top = Object.entries(drives).sort((a, b) => b[1] - a[1]).slice(0, 2)
  const topStr = top.map(([k, v]) => `${NEED_LABELS[k] ?? k}${Math.round(v * 100)}%`).join('、')
  const coreLine = persona?.core ? `人格核心：${String(persona.core).slice(0, 80)}` : ''
  const tendencyLine = topStr ? `此刻倾向：${topStr}` : ''
  const emotionLine = persona?.lastEmotion ? `情绪底色：${persona.lastEmotion}` : ''
  // core 段（保底）：标题+倾向+情绪+人格核心
  const coreLines = ['【小虾此刻状态·处境化人格（参考而非指令）】', tendencyLine, emotionLine, coreLine].filter(Boolean)
  let text = coreLines.join('\n')
  // 判断链与当前处境/反例一起进提示词；先砍惦记，再砍次要判断，不砍身份/倾向。
  const beliefLines = activeBeliefLines(persona, message)
  if (beliefLines.length && text.length < budget) {
    const block = ['我的可修正判断（仅处境吻合时参考，不是固定台词）：', ...beliefLines].join('\n')
    if (text.length + block.length + 1 <= budget) text += '\n' + block
  }
  // daily 段（惦记）：预算有余才加，超了先砍它（core 不丢）
  const ts = selectRelevantThoughts(thoughts, message)
  if (ts.length && text.length < budget) {
    const dailyLines = ['待办素材（仅作候选，非当前指令；不满足当前请求就忽略）：']
    for (const t of ts) {
      // 🔴 B140 评审 Y6：nextOpening 源头放宽到 240 后，展示层必须同步 slice，
      // 否则单行数百字→预算判断 break→整个惦记段静默消失（守卫外缝隙）。
      const line = `- ${String(t.text ?? '').slice(0, 60)}${isRealOpening(t.nextOpening) ? `（下次：${String(t.nextOpening).slice(0, 60)}）` : ''}`
      if (text.length + dailyLines.join('\n').length + line.length + 1 <= budget) dailyLines.push(line)
      else break
    }
    if (dailyLines.length > 1) text += '\n' + dailyLines.join('\n')
  }
  // core 自身超预算才截断（罕见）
  if (text.length > budget) text = text.slice(0, budget)
  // 🔴 开场硬义务置块首，且不占 persona 预算、不被截断（B337 P4b：预算守卫
  // 先砍惦记/判断不砍开场令；opening 空串＝关闭，向后兼容）。
  return opening ? `${opening}\n\n${text}` : text
}

export function apply(ctx, config) {
  const hc = hostConfig()
  const scopeId = config.scopeId || hc.scopeId
  const endpoint = config.endpoint || hc.endpoint
  const cfg = { ...config, endpoint, leafmemApiKeyEnv: config.leafmemApiKeyEnv || 'DSH_LEAFMEM_API_KEY' }
  const scope = `agent:${scopeId}`
  // carrier: 'observe'（默认，只注入不主动投递）| 'workbuddy'（WorkBuddy侧主载体，soul只读）| 'dsh'（soul主动投递，需显式开）
  const carrier = config.carrier || 'observe'
  const stats = { soulInjected: 0, soulFailures: 0, tickGenerated: 0, tickRuns: 0, tickSkipped: 0, tickErrors: 0, traceWrites: 0, traceFailures: 0, lastTickAt: 0, lastSelectedGoal: '', localThinkRuns: 0, localThinkCandidates: 0, localThinkFails: 0, localThinkConsecFails: 0, localThinkHalted: false }
  const seen = new Set()

  // 1. pre-step 注入「此刻倾向」块（与 leafmem 记忆事实块分工不重叠）
  ctx.on('agent/pre-step', async ({ agent, signal, messages }, next) => {
    // 🔴 O1 并行预取（2026-12-28 dsh-jarvis prestep 提速）：persona+thoughts 入口先发
    //    （不 await；两请求本身也并行），await next() 后收。渲染/预算/trace 口径全不变。
    const claimedLatest = [...messages].reverse().find(m => m.source.kind === 'user')
    let prefetch = null
    if (claimedLatest && !seen.has(claimedLatest.id) && !signal.aborted) {
      const sig0 = AbortSignal.any([signal, AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)])
      prefetch = Promise.all([
        purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, sig0),
        purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, sig0).then(r => r.thoughts ?? []),
      ])
      prefetch.catch(() => {})  // reject/abort 路径不产生 unhandled rejection
    }
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const latest = [...decision.messages].reverse().find(m => m.source.kind === 'user')
    if (!latest || seen.has(latest.id)) return decision
    seen.add(latest.id)
    if (seen.size > 5000) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    try {
      const [persona, thoughts] = await (prefetch && claimedLatest && claimedLatest.id === latest.id
        ? prefetch
        : (async () => {
            const sig = AbortSignal.any([signal, AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)])
            return Promise.all([
              purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, sig),
              purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, sig).then(r => r.thoughts ?? []),
            ])
          })())
      // S6 总预算守卫：三块（leafmem记忆+leafbrain语义+soul倾向）合计≤totalBudget。
      // 量已注入的 leafmem/leafbrain 块长，soul 用剩余预算（core保底，先砍daily）。
      // 🔴 默认9000（B5验收修正）：leafmem常态≈5349（maxChars4500+graph附加）＋
      // leafbrain≈2528＝7877，7200默认低于两产品块常态和致守卫恒FAIL。
      // 不截断leafmem/leafbrain（产品契约+R6记忆不丢精神），只调参照上限；
      // 超9000时soul自裁到120（core保底）。
      const totalBudget = cfg.totalInjectionBudget ?? 9000
      let used = 0
      for (const m of decision.messages) {
        const k = m.source?.kind
        if (k === 'leafmem' || k === 'leafbrain-semantic' || k === 'semantic-context') {
          used += textOf(m.content).length
        }
      }
      const soulBudget = Math.max(280, Math.min(480, totalBudget - used))
      const selectedBeliefs = selectRelevantBeliefs(persona, textOf(latest.content))
      // B337 P4b：openingDirective 默认开（config 显式 false 关闭）；不占 soulBudget。
      const opening = config.openingDirective === false ? '' : OPENING_DIRECTIVE
      const block = renderSoulBlock(persona, thoughts, soulBudget, textOf(latest.content), opening)
      // trace 记真实渲染所选，而非预算前的候选；key 是唯一非敏感回放锚点。
      const injectedBeliefKeys = (persona?.beliefs ?? [])
        .filter(b => b && block.includes(String(b.statement ?? '').slice(0, 70)))
        .map(b => b.key)
      const injectedSet = new Set(injectedBeliefKeys)
      process.stdout.write(`SOUL_SELECT beliefs=${JSON.stringify(selectedBeliefs.filter(x => injectedSet.has(x.belief.key)).map(x => ({ key: x.belief.key, score: Number(x.score.toFixed(3)), matches: x.matches })))} injected=${block.length}\n`)
      if (block && block.length > 30) {
        stats.soulInjected++
        return { ...decision, messages: [...decision.messages, createUserMessage({
          content: [{ type: 'text', text: block }],
          source: { kind: 'soul', form: 'persona-state', scope },
        })] }
      }
    } catch { stats.soulFailures++ }
    return decision
  }, { prepend: true })

  // 2. soul_state 只读工具（模型可查人格/驱动/惦记/目标）
  ctx.tools.register(defineTool({
    name: 'soul_state',
    description: 'Read 小虾 soul state: persona core/drives, pending thoughts, goal hypotheses. Read-only. Use to understand current motivational tendencies before proactive work.',
    parameters: { include: { type: 'string', default: 'all', description: 'persona|thoughts|goals|stats|all' } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const inc = args.include ?? 'all'
      const out = { source: scope, carrier, stats: { ...stats }, tickTraceFile: cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl') }
      const sig = AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)
      if (inc === 'stats') return out
      if (inc === 'all' || inc === 'persona') out.persona = await purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, sig)
      if (inc === 'all' || inc === 'thoughts') out.thoughts = (await purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, sig)).thoughts
      if (inc === 'all' || inc === 'goals') out.goals = (await purposeRequest(ctx, cfg, '/v1/purpose/goals', { scope }, sig)).goals
      return out
    },
  }))

  // 3. 主动回合 tick（观察模式：生成建议写日志，不投递；carrier='dsh' 才投递）
  // 注册可逆：用 ctx.effect 包裹 timer（cordis 约定，卸载自动清理，非手动 ctx.on('dispose')）
  const tickMs = cfg.tickMs ?? 30 * 60 * 1000
  ctx.effect(() => {
    const timer = setInterval(async () => {
      if (carrier === 'workbuddy') return // WorkBuddy 主载体，soul 不主动
      const startedAt = Date.now()
      stats.tickRuns++
      stats.lastTickAt = startedAt
      // 🔴 B236：每轮 tick 必落 trace（含跳过/异常），否则「没产出」与「没跑」不可分辨
      const base = { at: new Date(startedAt).toISOString(), atMs: startedAt, scope, carrier, tickMs, dryRun: true }
      try {
        const persona = await purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, AbortSignal.timeout(8000))
        const thoughts = (await purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, AbortSignal.timeout(8000))).thoughts ?? []
        // 🔴 反原地打转层②（深化素材偏置）：上轮 trace 若带 deepen.hint（卫冕 goal 的
        // nextOpening），本轮把它作为首条素材注入——连续思考围绕同一件事时，
        // 素材从「下次开口」推进而非同素材重评分（越想越深入的机制载体）。
        let deepenHint = null
        try {
          const tf = cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl')
          const tl = readTailLines(tf).slice(-5)
          for (let i = tl.length - 1; i >= 0; i--) {
            try {
              const r = JSON.parse(tl[i])
              if (r.rotation && r.rotation.reason === 'deepen' && isRealOpening(r.rotation.hint)) { deepenHint = r.rotation.hint; break }
              if (r.outcome === 'selected' || r.outcome === 'rotated') break // 只看最近一次思考轮
            } catch { /* 坏行跳过 */ }
          }
        } catch { /* 无trace＝首轮 */ }
        // 🔴 思考来源接线（2026-12-13 小龙 15:21：来源须记忆+知识两系统，思考须有
        // 清晰目标指向能力提升）。取证：原 tick 只读惦记池（107条64%fix＝偏修 bug），
        // learning 开放问题与知识缺口两源晨间有/tick 无。接线＝knowledge 素材 2 席：
        // ①learning 开放问题（leafbrain learning-index→domain→journal open_questions，
        //   与晨间 _learning_materials 同源同口径）②知识缺口 ranked_gaps（每日 02:30
        //   缺口收集产物）。目标锚＝素材文本带「学习/缺口」前缀，formGoals 判 learn 域。
        // 🔴 P2 评审 R1/R2/Y1/Y4/Y5 修（2026-12-13）：
        // R1 learn/gap 各保底 1 席（原 slice(0,2) 恒切掉后追加的 gap＝缺口席位永不生效）；
        // R2 gap 文本带「学习」前缀＋亲和词（原模板 workNeedAffinity 全零 formGoals 丢弃）；
        // Y4 计数固定「N」模板（goalKey 不随 unmatched_count 漂移）；
        // Y1 碎片闸与晨间 _is_complete_thought 同构（长度≥16＋结构/元话语判据）；
        // Y5 path 越界校验（includes('..') 拒）。
        // 🔴 A3 修（追问实证）：补截断头/助词头/未闭合引号/多行类——与晨间
        // _is_complete_thought 及 ts thoughtIntegrityCheck 判据类对齐（原轻量子集漏放）。
        const knIntegrity = (t) => {
          const s = String(t ?? '').trim()
          if (s.length < 16) return false
          if (/^\d|^[-*|>#\s]/.test(s)) return false // 数字残片头/markdown/表格行
          if (/^[」』”’）】\]…，、]/.test(s)) return false // A3 截断头（闭合符起句＝残片）
          if (/^(的|和|与|或|了|着|过|并|而|但|却|就|才|又|也|都|还|更|及|等|之)/.test(s)) return false // 助词头（把/被合法起句排除，与ts 12-07修订一致）
          if ((s.match(/\*\*/g) || []).length % 2 === 1) return false // 未闭合markdown粗体
          if ((s.match(/\n/g) || []).length >= 2 || s.includes('\n|') || s.includes('```') || (s.match(/\|/g) || []).length >= 2) return false // 多行/表格/代码块
          if (/^已(登记|记录|同步|完成|闭环|推送|归档)/.test(s) && /owner=|due=|下一步并入|销项/.test(s)) return false
          if (/这条是我主动单列的|不做脚注处理|按纪律登记/.test(s)) return false
          if (!/[？?。：:，,]/.test(s) && s.length < 24) return false // 无句读短语
          return true
        }
        // 🔴 批1 取材扩面（2026-12-13 小龙 17:00 裁定现在实施＋18:41 纠正排期漂移；
        // v3.2 F1 修法③）：记忆高密度层 lesson/principle 进 tick 取材——原只读惦记池
        // （全记忆 1.3%），教训 2100+/原则 195 零参与。GET /v1/memories?kinds= 既有列表
        // 路由（limit 硬上限 200，routes-memory.ts:155）＋插件端词法打分（overlapScore）。
        // 日缓存：每日首次 tick 拉清单落盘（~12 页），当日后续轮读缓存（禁每轮全量分页）。
        // 诚实为空：拉取失败/无清单＝0 席不硬凑（knSlice 保底逻辑不受影响）。
        // 🔴 H1（M5）：queryAudit 声明提升至 mem try 之前——record 引用须可见，
        // 块内声明会 ReferenceError 整 tick 落 error（评审反例实证）。
        let queryAudit = null
        const memoryMaterials = []
        let memChannel = { status: 'ok', listSize: 0, scored: 0, picked: 0 } // 隐患③修：通道状态落trace（H4，TDZ曾被空catch掩护）
        try {
          const apiKey = await resolveRef(ctx, cfg.leafmemApiKeyEnv)
          const cacheFile = cfg.memoryListCacheFile || join(homedir(), '.leafmem', 'soul-memory-list.json')
          const dayKey = new Date(startedAt).toLocaleDateString('sv-SE') // 本地日期 YYYY-MM-DD
          let list = null
          try {
            const c = JSON.parse(readFileSync(cacheFile, 'utf8'))
            if (c.day === dayKey && Array.isArray(c.items) && !c.partial) list = c.items // A2b：partial缓存拒用（当轮重拉）
          } catch { /* 无缓存＝今日首拉 */ }
          if (!list && apiKey) {
            list = []
            let cursor = null
            const seenFirst = new Set() // cursor 失配守卫（v3.2：失配静默返首页会死循环）
            for (let page = 0; page < 16; page++) {
              const qs = `scope=${encodeURIComponent(scope)}&kinds=lesson,principle&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
              const res = await fetch(cfg.endpoint + '/v1/memories?' + qs, {
                headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10000),
              })
              if (!res.ok) { memChannel = { status: 'error', error: `HTTP ${res.status} page${page}`, listSize: list.length, scored: 0, picked: 0 }; break } // A2a修：非2xx落error非静默ok
              const j = await res.json()
              const recs = j.memories ?? []
              if (!recs.length) break
              const firstId = recs[0].id
              if (seenFirst.has(firstId)) break // 首页重复＝cursor 失配，停
              seenFirst.add(firstId)
              for (const r of recs) list.push({ id: r.id, kind: r.kind, content: String(r.content ?? '').slice(0, 300), createdAt: r.createdAt })
              // 🔴 致命2修（评审核实 routes-memory.ts:161 响应无 nextCursor；
              // service.ts:297-303 cursor 语义＝客户端回传上页末条 id）
              cursor = recs[recs.length - 1].id
              if (recs.length < 200) break // 末页
            }
            // 隐患②修（评审）：空 list/首页即失败不写缓存（防残缺清单锁定全天）；
            // 部分页失败（list 非空但 <200 且末页 break 异常）记 partial 标志，次日重拉
            // A2b修（追问实证半修）：部分页失败（memChannel.status=error 或末页异常）
            // 带 partial:true——读侧拒用 partial 缓存（当轮重拉），防残缺锁定全天。
            try {
              if (list.length > 0) {
                mkdirSync(dirname(cacheFile), { recursive: true })
                const partial = memChannel.status === 'error'
                writeFileSync(cacheFile, JSON.stringify({ day: dayKey, items: list, pages: seenFirst.size, ...(partial ? { partial: true } : {}) }), 'utf8')
              }
            } catch { /* 缓存写失败不阻断本轮 */ }
          }
          if (list && list.length) {
            // 🔴 H1 query 锚防回音室（设计§72＋M1裁定a成分加权）：
            // intent 主导（0.6）＋轮换域（0.2）＋P0标题（0.2）——防 P0 无权重拼接劫持意图锚
            //（评审实证 share70-80% 致 19/20 意图素材跌出 top50）。query 拼接式保留供停滞审计。
            const prevTrace = readTailLines(cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl')).slice(-12)
            const recentRecs = []
            for (const ln of prevTrace) { try { recentRecs.push(JSON.parse(ln)) } catch { /* 坏行 */ } }
            // prevIntent＝最近 selected 轮 intent（熔断换向后天然跟随，M2 outcome 过滤回扫）
            let prevIntent = ''
            for (let i = recentRecs.length - 1; i >= 0; i--) {
              const r = recentRecs[i]
              if (r.outcome === 'selected' && r.selected?.intent) { prevIntent = String(r.selected.intent); break }
            }
            const drives = persona?.drives ?? {}
            const topDrive = Object.entries(drives).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'learn'
            // M2 轮换域：最近3轮 selected.domain（非字面第2域）
            const recentDomains = recentRecs.filter(r => r.outcome === 'selected' && r.selected?.domain).slice(-3).map(r => r.selected.domain)
            let rotationDomain = ''
            try { rotationDomain = pickRotationDomain(drives, recentDomains) } catch { /* fail-open */ }
            // M8 P0 标题（cfg.backlogFile 旋钮，默认宿主路径；嵌套 catch fail-open）
            let p0Titles = []
            try {
              const bf = cfg.backlogFile || join(homedir(), 'WorkBuddy/mission/.workbuddy/memory/BACKLOG.md')
              p0Titles = readBacklogP0Titles(bf, 2)
            } catch { /* fail-open */ }
            const intentTokens = lexicalTokens(prevIntent + ' ' + topDrive)
            const rotationTokens = lexicalTokens(rotationDomain)
            const p0Tokens = lexicalTokens(p0Titles.join(' '))
            const query = lexicalTokens(prevIntent + ' ' + topDrive + ' ' + rotationDomain + ' ' + p0Titles.join(' '))
            // M4 地板：空 query→topDrive||'learn'（防 NaN→mem 席恒零，评审实证）
            if (query.size === 0) {
              const fb = lexicalTokens(topDrive || 'learn')
              for (const t of fb) query.add(t)
            }
            // M1 成分加权打分（intent 0.6 主导）
            const scored = list.map(r => {
              const terms = lexicalTokens(r.content)
              const si = overlapScore(intentTokens.size ? intentTokens : query, terms).score
              const sr = rotationTokens.size ? overlapScore(rotationTokens, terms).score : 0
              const sp = p0Tokens.size ? overlapScore(p0Tokens, terms).score : 0
              const score = 0.6 * si + 0.2 * sr + 0.2 * sp
              return { ...r, score, ts: Date.parse(r.createdAt ?? '') || 0 }
            }).filter(r => r.score > 0)
            // 同分 recency tiebreak（v3.2 三审：近义 lesson 完全同分退化）
            scored.sort((a, b) => b.score - a.score || b.ts - a.ts)
            memChannel.scored = scored.length
            // M3 停滞检测：连续5轮（含当前）query 词法相似度>0.8（min-gate 全4轮>0.8）。
            // 旧 trace 无 queryAudit 但有 intent→重建近似 query（basis:reconstructed，delta≤0.06安全）；
            // 链＝连续有 query 的 selected 轮（skipped/error 不断不计）。
            const histQueries = []
            for (const r of recentRecs) {
              if (r.outcome !== 'selected' || !r.selected?.intent) continue // skipped/error 不计不断
              const histIntent = String(r.selected.intent)
              if (r.queryAudit?.queryText) {
                histQueries.push({ tokens: lexicalTokens(r.queryAudit.queryText), intentTokens: lexicalTokens(histIntent + ' ' + (r.queryAudit.components?.topDrive || topDrive)), basis: 'recorded' })
              } else {
                histQueries.push({ tokens: lexicalTokens(histIntent + ' ' + topDrive), intentTokens: lexicalTokens(histIntent + ' ' + topDrive), basis: 'reconstructed' })
              }
            }
            const last4 = histQueries.slice(-4)
            // R1 裁定（评审 dlg_f8e463ff）：停滞闸用 intentSim（意图锚口径，直打真回音室）——
            // 全 query Jaccard 被 P0/轮换成分逐轮变化稀释（评审 E10 素材级停滞对 query 旗标不可见）。
            // intentTokens＝prevIntent+topDrive（意图锚），历史同口径重建。querySim 双记供审计。
            const intentSims = last4.map(h => jaccardSim(intentTokens.size ? intentTokens : query, h.intentTokens || h.tokens))
            const querySims = last4.map(h => jaccardSim(query, h.tokens))
            const stagnation = last4.length === 4 && intentSims.every(v => v > 0.8)
            const maxSim = intentSims.length ? Math.max(...intentSims) : 0
            const maxQuerySim = querySims.length ? Math.max(...querySims) : 0
            // M7 紧凑存储：queryText 字符串（禁 tokens 数组防尾读窗口恶化）
            queryAudit = {
              queryText: (prevIntent + ' ' + topDrive + ' ' + rotationDomain + ' ' + p0Titles.join(' ')).replace(/\s+/g, ' ').trim().slice(0, 300),
              rotationDomain, p0Titles, stagnation, maxSim: Number(maxSim.toFixed(3)), maxQuerySim: Number(maxQuerySim.toFixed(3)),
              components: { intent: prevIntent.slice(0, 60), topDrive, rotation: rotationDomain, p0Count: p0Titles.length },
              histBasis: last4.map(h => h.basis),
            }
            // 🔴 B264 闸②（2026-12-17）：闭环教训降权 ×0.3 再取 top2——5/6 KILL 同因
            // 「素材滞后重推」（f4df091d 原文自带二跑全绿仍被问为什么）。降权不硬排除
            //（边界外推仍有价值）；包装分流：闭环→边界外推问句，开放→原三问。
            const rescored = scored.map(r => isClosedLesson(r.content) ? { ...r, score: r.score * 0.3, closed: true } : r)
            rescored.sort((a, b) => b.score - a.score || b.ts - a.ts)
            for (const r of rescored.slice(0, 2)) {
              // F3 转换层：陈述→思考开口（真词表亲和词：为什么/验证/判据——v3.2 复审实证）
              const stmt = r.content.replace(/\s+/g, ' ').slice(0, 80)
              const wrapped = r.closed
                ? `学习 这条已验证${r.kind === 'principle' ? '原则' : '教训'}说『${stmt}』——它的适用边界外推到当前在跑的其他场景是否仍成立？哪类新场景会失效？`
                : `学习 这条${r.kind === 'principle' ? '原则' : '教训'}说『${stmt}』——为什么会有这条经验？它的适用边界与验证判据是什么？`
              if (knIntegrity(wrapped)) memoryMaterials.push({ id: `mem:${r.id}`, text: wrapped.slice(0, 200), need: 'learn', motivation: 'memory-layer', nextOpening: '', score: r.score, ts: r.ts })
            }
            // 🔴 materialTop2 素材级停滞指纹（2026-12-14，H1 R1 观察项落地＋评审 dlg_6d6a255f M1 杠铃双层）：
            // 全集 flag（materialStagnation 整面停滞）＋top1 辅助 flag（materialTop1Stagnation 半面停滞）。
            // E10 型 top1 恒同＋第二位波动：全集相等漏检→top1 flag 抓出（双层覆盖）。
            // M2 口径：3 历史轮＋当前＝4 总轮（与 intentSim 4 历史＋当前＝5 总轮同族）。
            // currentTop1＝rank-1 排序前取（materialTop2 已排序丢 rank，禁从 [0] 取）。
            const currentTop1 = memoryMaterials.length ? memoryMaterials[0].id : ''
            const currentTop2 = memoryMaterials.map(m => m.id).sort()
            // 历史指纹：旧 trace 无 materialTop2→skip（素材指纹不重建——旧轮打分时代不同无安全重建口径，
            // 与 intentSim M3 重建不对称是有意裁定）；连续链＝连续有指纹的 selected 轮。
            const histMats = []
            for (const r of recentRecs) {
              if (r.outcome !== 'selected' || !r.queryAudit || !Array.isArray(r.queryAudit.materialTop2)) continue
              histMats.push({ ids: r.queryAudit.materialTop2, top1: r.queryAudit.materialTop1 || '' })
            }
            const lastM3 = histMats.slice(-3)
            const setEq = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|')
            // 空 top2 落 [] 断链（currentTop2.length>0 守卫）；queryAudit=null 轮透明（不入 histMats）。
            const materialStagnation = lastM3.length === 3 && currentTop2.length > 0 && lastM3.every(h => setEq(h.ids, currentTop2))
            const materialTop1Stagnation = lastM3.length === 3 && currentTop1 !== '' && lastM3.every(h => h.top1 === currentTop1)
            if (queryAudit) {
              queryAudit.materialTop2 = currentTop2
              queryAudit.materialTop1 = currentTop1
              queryAudit.materialStagnation = materialStagnation
              queryAudit.materialTop1Stagnation = materialTop1Stagnation
            }
          }
          if (memChannel.status !== 'error') memChannel.listSize = list ? list.length : 0 // error态保留（A2a）
        } catch (e) { memChannel = { status: 'error', error: String(e && e.message || e).slice(0, 120), listSize: 0, scored: 0, picked: 0 } }
        const knowledgeMaterials = []
        // 🔴 批2 F2（选取算法 v2.1）：learn 席 coverage_gap 轮换选域——原 break outer
        // 恒取首域（≥14 域永远无候选）。域按「距上次被取材轮数」降序轮换：独立索引
        // 记每轮 learn 取材域，gap＝当前轮序号-该域上次出现序号；从未取材＝gap 最大
        // 优先。每域仍保底 1 席（R1 不变），只是选哪个域变了。jid→域名映射供
        // goal metadata 知识域标注（learnDomainByJid）。
        const learnDomainByJid = {}
        let learnPickedDomain = ''
        try {
          const lbRoot = cfg.leafbrainRoot || join(homedir(), '.leafbrain')
          const liPath = join(lbRoot, 'wiki', 'learning-index.json')
          const li = JSON.parse(readFileSync(liPath, 'utf8'))
          // 🔴 批2评审 F1 修①：全量 jid→域名映射（一次扫所有 domains 的 journal_ids，
          // 非仅本轮 picked——历史轮 goal 的 jid 也须可解析）。
          for (const entry of (li.domains ?? [])) {
            try {
              if (String(entry.path ?? '').includes('..')) continue
              const dp = join(lbRoot, 'wiki', 'learning-domains', entry.path)
              const domain = JSON.parse(readFileSync(dp, 'utf8'))
              for (const jid of (domain.journal_ids ?? [])) learnDomainByJid[jid] = domain.domain
            } catch { /* domain缺跳过 */ }
          }
          const selIdx = readSelectionIndex(cfg)
          // 🔴 批2评审 F2 修：roundNo 用持久单调 seq（末条 seq+1），非窗口数组长度
          // ——512 行窗饱和后 length 冻结致 quotaPos 恒 0（~15 天定时炸弹）。
          const roundNo = selIdx.length ? (Number(selIdx[selIdx.length - 1].seq) || selIdx.length - 1) + 1 : 0
          const lastSeen = {}
          // 🔴 und 扩面 M3（评审 dlg_d37c22e3）：learn/und 共读统一域时钟——lastSeen
          // 合并 learnDomain＋understandingDomain（防跨通道同域立即重复＋防时钟空转）。
          selIdx.forEach((e) => { for (const k of ['learnDomain', 'understandingDomain']) if (e[k]) lastSeen[e[k]] = Math.max(lastSeen[e[k]] ?? -1, Number(e.seq) || 0) })
          const domains = (li.domains ?? []).filter(e => !String(e.path ?? '').includes('..'))
          // coverage_gap 降序（从未取材 gap=roundNo+1 最大；同 gap 保持 index 序稳定）
          const ordered = domains.map((e, i) => ({ e, i, gap: roundNo - (lastSeen[e.domain] ?? -1) }))
            .sort((a, b) => b.gap - a.gap || a.i - b.i)
          outer: for (const { e: entry } of ordered) {
            try {
              const dp = join(lbRoot, 'wiki', 'learning-domains', entry.path)
              const domain = JSON.parse(readFileSync(dp, 'utf8'))
              // 🔴 B282：结案账本消费缝（单一真相源 resolvedQuestionSet，双写点同步）
              const resolvedSet = resolvedQuestionSet(domain)
              for (const jid of [...(domain.journal_ids ?? [])].reverse()) {
                try {
                  if (String(jid).includes('..')) continue
                  const jr = JSON.parse(readFileSync(join(lbRoot, 'learning', 'journals', jid, 'current.json'), 'utf8'))
                  for (const q of ((jr.data ?? {}).open_questions ?? [])) {
                    const qt = String(q ?? '').trim()
                    if (resolvedSet.has(qt)) continue
                    if (knIntegrity(qt)) {
                      knowledgeMaterials.push({ id: `learn:${jr.id}`, text: `学习 ${domain.domain}：${qt}`.slice(0, 200), need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: domain.domain })
                      learnDomainByJid[jr.id] = domain.domain
                      learnPickedDomain = domain.domain
                      break outer // R1 learn 保底1席即止（域已按 coverage 轮换）
                    }
                  }
                } catch { /* journal缺跳过 */ }
              }
            } catch { /* domain缺跳过 */ }
          }
        } catch { /* learning-index不存在＝诚实为空 */ }
        try {
          const gapPath = join(cfg.leafbrainRoot || join(homedir(), '.leafbrain'), 'kus', 'state', 'gap_detection_latest.json')
          const gd = JSON.parse(readFileSync(gapPath, 'utf8'))
          // 🔴 批2 F2：gap 席同 coverage 轮换——原 slice(0,1) 恒首条；按独立索引
          // 距上次被取材轮数降序选域（从未取材优先），保底 1 席不变。
          const gapIdx = readSelectionIndex(cfg)
          const gapLast = {}
          // F2 修：用持久 seq 非数组位置（窗口滑动位置漂移致 gap 失真）
          gapIdx.forEach((e) => { if (e.gapDomain) gapLast[e.gapDomain] = Math.max(gapLast[e.gapDomain] ?? -1, Number(e.seq) || 0) })
          const gaps = (gd.ranked_gaps ?? []).filter(g => g && g.domain)
          gaps.sort((a, b) => (gapLast[a.domain] ?? -1) - (gapLast[b.domain] ?? -1))
          for (const g of gaps.slice(0, 1)) {
            // R2/Y4：「学习」前缀＋亲和词（原理/机制）＋计数固定N（身份稳定）
            knowledgeMaterials.push({ id: `gap:${g.domain}`, text: `学习 知识缺口${g.domain}：该域有 N 个未匹配问题待补晶体，该补什么知识、原理与机制是什么，能让回答更有据`.slice(0, 200), need: 'learn', motivation: 'knowledge-gap', nextOpening: '', knowledgeDomain: g.domain })
          }
        } catch { /* 缺口文件不存在＝诚实为空 */ }
        // 🔴 各域认识取材 und 席（2026-12-14，补全设计§3.6＋评审 dlg_d37c22e3 F1 改判＋M1-M6）：
        // F1 改判＝偶奇轮换替代（全局互斥致 journal oq 永久饥饿 12 轮 0 席实证）：
        // 持久 seq 偶数轮＝und 席（三源 coverage 轮换）/奇数轮＝learn 席（journal oq 照旧）；
        // und 空偶数轮回回落 learn＝零回归。H5 总 8 不动 kn2 不动（同图谱轮换先例）。
        // M4 域清单权威＝wiki/index.json domains[].name ∪ learning-index（learning-index
        // 漏 company sidecar；编译周期滞后：新域/sidecar 至下次 01:30 编译才可发现，非缺陷）。
        // M1 oq 同构「学习 ${domain}：${qt}」包装（直用亲和全零 formGoals 静默丢弃实证；
        // 同源去重＝goalIdentityKey 同键天然合并零新机制）；M2 cu 模板「学习」前缀＋
        // sanitizeFragment 归一化先于截断；M5 node 守卫 cj 元素加严（python 漏检 [5]）＋
        // 坏 schema fail-open 跳过＋corrupt 计数＋cj 占位串字面跳过；M6 内源确定性首过
        // （生长 cu→oq；sidecar oq→note.text→cj）。
        let undPickedDomain = ''
        let understandingChannel = { status: 'empty', domains: [], picked: 0 }
        try {
          const lbRootU = cfg.leafbrainRoot || join(homedir(), '.leafbrain')
          const namesU = new Set()
          try {
            const widx = JSON.parse(readFileSync(join(lbRootU, 'wiki', 'index.json'), 'utf8'))
            for (const d of (widx.domains ?? [])) if (d && d.name) namesU.add(String(d.name))
          } catch { /* index.json 缺＝仅生长域 */ }
          try {
            const liU = JSON.parse(readFileSync(join(lbRootU, 'wiki', 'learning-index.json'), 'utf8'))
            for (const d of (liU.domains ?? [])) if (d && d.domain) namesU.add(String(d.domain))
          } catch { /* 诚实为空 */ }
          const selIdxU = readSelectionIndex(cfg)
          const roundNoU = selIdxU.length ? (Number(selIdxU[selIdxU.length - 1].seq) || selIdxU.length - 1) + 1 : 0
          const lastSeenU = {}
          selIdxU.forEach((e) => { for (const k of ['understandingDomain', 'learnDomain']) if (e[k]) lastSeenU[e[k]] = Math.max(lastSeenU[e[k]] ?? -1, Number(e.seq) || 0) })
          const orderedU = [...namesU].map((n, i) => ({ n, i, gap: roundNoU - (lastSeenU[n] ?? -1) }))
            .sort((a, b) => b.gap - a.gap || a.i - b.i)
          understandingChannel.domains = orderedU.map(x => x.n)
          // M5：node 侧 schema 守卫（与 validate_sidecar_schema 消费字段同构＋cj 元素加严）
          const nodeSidecarGuard = (sc) => {
            if (!sc || typeof sc !== 'object' || Array.isArray(sc)) return false
            for (const k of ['core_judgments', 'fact_pointers', 'thinking_notes', 'provenance']) {
              if (k in sc && !Array.isArray(sc[k])) return false
            }
            for (const k of ['as_of', 'concept_boundaries', 'verification']) {
              if (k in sc && typeof sc[k] !== 'string') return false
            }
            if (Array.isArray(sc.provenance) && !sc.provenance.every(j => typeof j === 'string')) return false
            if (Array.isArray(sc.thinking_notes)) {
              for (const n of sc.thinking_notes) {
                if (!n || typeof n !== 'object' || Array.isArray(n)) return false
                if ('provenance' in n && (!Array.isArray(n.provenance) || !n.provenance.every(j => typeof j === 'string'))) return false
                if ('open_questions' in n && (!Array.isArray(n.open_questions) || !n.open_questions.every(q => typeof q === 'string'))) return false
                if ('text' in n && typeof n.text !== 'string') return false
                if ('as_of' in n && typeof n.as_of !== 'string') return false
              }
            }
            if (Array.isArray(sc.core_judgments)) {
              for (const c of sc.core_judgments) { if (!c || typeof c !== 'object' || typeof c.text !== 'string') return false }
            }
            // 🔴 失效三件套 M2（评审 dlg_804a08a3）：加性键类型校验与 python
            // validate_sidecar_schema 同构（R1 单一真相源）——invalidated_edges/
            // invalidation_history 元素须 dict＋edge/reason 须 str；note.invalidated 须 bool。
            for (const k of ['invalidated_edges', 'invalidation_history']) {
              if (k in sc) {
                if (!Array.isArray(sc[k])) return false
                for (const e of sc[k]) {
                  if (!e || typeof e !== 'object' || Array.isArray(e)) return false
                  if (k === 'invalidated_edges') {
                    if ('edge' in e && typeof e.edge !== 'string') return false
                    if ('reason' in e && typeof e.reason !== 'string') return false
                  }
                }
              }
            }
            if (Array.isArray(sc.thinking_notes)) {
              for (const n of sc.thinking_notes) {
                if (n && typeof n === 'object' && 'invalidated' in n && typeof n.invalidated !== 'boolean') return false
                // 🔴 验证闭环 M4（评审 dlg_ed9587a1）：node 守卫同步 note 级验证字段
                // （R1 同构纪律，与 python validate_sidecar_schema 一致）
                if (n && typeof n === 'object') {
                  if ('verification' in n && (typeof n.verification !== 'string' || !['unverified', 'confirmed', 'refuted', 'demoted'].includes(n.verification))) return false
                  if ('verification_keys' in n && (!Array.isArray(n.verification_keys) || !n.verification_keys.every(k => typeof k === 'string'))) return false
                  if ('verification_key_tiers' in n && (!Array.isArray(n.verification_key_tiers) || !n.verification_key_tiers.every(t => t === 'external' || t === 'self'))) return false
                  if ('confirmed_at' in n && typeof n.confirmed_at !== 'string') return false
                  if ('promoted_at' in n && typeof n.promoted_at !== 'string') return false
                }
              }
            }
            return true
          }
          // M2：「学习」前缀（learn 2 hits 0.606＞verify 0.5926 路由 learn）＋归一化先于截断
          const wrapCu = (n, t) => `学习 这条认识${n}说『${sanitizeFragment(t, 60)}』——为什么成立？适用边界与验证判据是什么？`
          outerU: for (const { n } of orderedU) {
            let picked = null
            // 🔴 B304 任务5（S2）：und 席两路 oq（域页 dp.open_questions＋sidecar
            // note.open_questions）过 resolvedSet——B282 只缝了 learn 席 journal oq，
            // 已答问题从 und 路继续入池＝问题→问题循环。域页读不到时 fail-open
            // 空集（与改造前逐字一致，读不到≠已结案）。
            let resolvedU = new Set()
            try {
              const liU2 = JSON.parse(readFileSync(join(lbRootU, 'wiki', 'learning-index.json'), 'utf8'))
              const entry = (liU2.domains ?? []).find(e => e.domain === n)
              if (entry && !String(entry.path ?? '').includes('..')) {
                const dp = JSON.parse(readFileSync(join(lbRootU, 'wiki', 'learning-domains', entry.path), 'utf8'))
                resolvedU = resolvedQuestionSet(dp)
                const cu = String(dp.current_understanding ?? '').trim()
                if (cu) {
                  const wrapped = wrapCu(n, cu)
                  if (knIntegrity(wrapped)) picked = { id: `und:${n}:cu`, text: wrapped.slice(0, 200), need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: n }
                }
                if (!picked) for (const q of (dp.open_questions ?? [])) {
                  const qt = String(q ?? '').trim()
                  if (resolvedU.has(qt)) continue // B304：已结案问题不入池
                  const wrappedQ = `学习 ${n}：${qt}`.slice(0, 200)
                  if (knIntegrity(wrappedQ)) { picked = { id: `und:${n}:oq`, text: wrappedQ, need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: n }; break }
                }
              }
            } catch { /* 域页缺跳过 */ }
            if (!picked) try {
              const keyU = createHash('sha256').update(n, 'utf8').digest('hex').slice(0, 16)
              const spU = join(lbRootU, 'wiki', 'understanding', keyU + '.json')
              if (existsSync(spU)) {
                let scU = null
                try { scU = JSON.parse(readFileSync(spU, 'utf8')) } catch { understandingChannel.corrupt = (understandingChannel.corrupt || 0) + 1 }
                if (scU !== null) {
                  if (!nodeSidecarGuard(scU)) { understandingChannel.corrupt = (understandingChannel.corrupt || 0) + 1 }
                  else {
                    // 🔴 失效三件套 M5（评审 dlg_804a08a3）：tick 消费侧跳过 invalidated
                    // ——note.invalidated 跳过；cj.source_anchor 命中失效锚边跳过。
                    const invU = new Set((scU.invalidated_edges ?? []).filter(e => e && typeof e === 'object').map(e => e.edge))
                    for (const note of (scU.thinking_notes ?? [])) {
                      if (note && note.invalidated) continue // 失效 note 跳过
                      if (note && (note.verification === 'refuted' || note.verification === 'demoted')) continue // B304 任务2：证伪/降级认识禁再作素材（内阁⑥）
                      for (const q of (note.open_questions ?? [])) {
                        const qt = String(q ?? '').trim()
                        if (resolvedU.has(qt)) continue // B304 任务5：sidecar oq 同过结案账本（原 1038-1041 缺口）
                        const wrappedQ = `学习 ${n}：${qt}`.slice(0, 200)
                        if (knIntegrity(wrappedQ)) { picked = { id: `und:${n}:soq`, text: wrappedQ, need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: n }; break }
                      }
                      if (picked) break
                      const txt = String(note.text ?? '').trim()
                      if (txt) {
                        const wrapped = wrapCu(n, txt)
                        if (knIntegrity(wrapped)) { picked = { id: `und:${n}:note`, text: wrapped.slice(0, 200), need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: n }; break }
                      }
                    }
                    // 🔴 LLM 综合域 M5（评审 dlg_877f4241 裁定B）：权威摘要引用句
                    // 优先——source_anchor 以「#〇、现势摘要」结尾的 cj 排前（权威源
                    // 派生压过 LLM 综合 unverified 归纳）；无摘要锚则保持原序。
                    const cjSorted = [...(scU.core_judgments ?? [])].sort((a, b) => {
                      const pa = String(a?.source_anchor ?? '').endsWith('#〇、现势摘要') ? 0 : 1
                      const pb = String(b?.source_anchor ?? '').endsWith('#〇、现势摘要') ? 0 : 1
                      return pa - pb
                    })
                    if (!picked) for (const cj of cjSorted) {
                      const t = String(cj?.text ?? '').trim()
                      if (t === '现势摘要见权威源（指针，事实值不复制）') continue // M5：占位话术禁入池
                      if (cj?.source_anchor && invU.has(`anchor:${cj.source_anchor}`)) continue // 失效锚 cj 跳过
                      if (t) {
                        const wrapped = wrapCu(n, t)
                        if (knIntegrity(wrapped)) { picked = { id: `und:${n}:cj`, text: wrapped.slice(0, 200), need: 'learn', motivation: 'knowledge', nextOpening: '', knowledgeDomain: n, verification: cj?.verification ?? 'unverified' }; break }
                      }
                    }
                  }
                }
              }
            } catch { /* sidecar 缺跳过 */ }
            if (picked) {
              knowledgeMaterials.push(picked)
              undPickedDomain = n
              understandingChannel.status = 'ok'
              understandingChannel.picked = 1
              // 🔴 LLM 综合域 O1（评审 dlg_877f4241 裁定C）：trace 记 verification
              // ——picked 认识验证态供审计「晨间消费了哪条 unverified 认识」＋
              // 验证闭环消费追踪（权重不分辨 verification 维持现裁定）。
              understandingChannel.verification = picked.verification ?? 'unverified'
              understandingChannel.pickedId = picked.id
              break outerU
            }
          }
        } catch (e) { understandingChannel = { status: 'error', error: String(e && e.message || e).slice(0, 80), domains: [], picked: 0 } }
        // 🔴 知识-检索席（评审 dlg_6484e8d2 F1/F2＋M1-M8 订正后实施）：
        // 轮换计数源＝selection-index（F2：readTailLines trace 256KB 窗~26 行<34 轮/日奇偶失真）
        // 按当日 atMs 计数（本地日期 sv-SE，skipped/error 不计＝index 只记 selected）；
        // 0 基：count%2===0＝语义层（当日首轮）/奇＝WeKnora。熔断轮仍 selected 计数推进。
        const searchMaterials = []
        let searchChannel = null
        try {
          const today = new Date().toLocaleDateString('sv-SE')
          const idxEntries = readSelectionIndex(cfg)
          const todayCount = idxEntries.filter(e => e.atMs && new Date(e.atMs).toLocaleDateString('sv-SE') === today).length
          // 连续 3 轮同通道 error 当日熔断（读当日 trace searchChannel；skip/circuit 不续链，M6）
          const todayTrace = readTailLines(cfg.tickTraceFile || join(homedir(), '.leafmem', 'soul-tick.jsonl'))
            .map(l => { try { return JSON.parse(l) } catch { return null } })
            .filter(r => r && r.at && String(r.at).slice(0, 10) === today && r.searchChannel)
          const channel = todayCount % 2 === 0 ? 'semantic' : 'weknora'
          let errStreak = 0
          for (let i = todayTrace.length - 1; i >= 0; i--) {
            const sc = todayTrace[i].searchChannel
            if (sc.channel !== channel) continue
            if (sc.status === 'error') errStreak++
            else break // ok/skip/circuit 均中断连续 error 链（M6：skip/circuit 不续链＝不累积）
          }
          const sq = (queryAudit?.queryText || '').slice(0, 80)
          if (errStreak >= 3) {
            searchChannel = { channel, status: 'circuit', elapsedMs: 0, hits: 0 }
          } else if (!sq) {
            searchChannel = { channel, status: 'skip', elapsedMs: 0, hits: 0, warning: 'no_query' }
          } else if (channel === 'weknora') {
            const key = readWeknoraKey(cfg)
            if (!key) {
              searchChannel = { channel, status: 'skip', elapsedMs: 0, hits: 0, warning: 'no_credential' }
            } else {
              const t0 = Date.now()
              try {
                const resp = await weknoraSearch(sq, key)
                const hits = Array.isArray(resp?.data) ? resp.data : []
                // M1：按 knowledge_id 去重后取 top2（同文档多 chunk 常态）
                const seen = new Set()
                for (const h of hits) {
                  const kid = h.knowledge_id
                  if (!kid || seen.has(kid)) continue
                  seen.add(kid)
                  const frag = sanitizeFragment(h.content, 60)
                  if (!frag) continue
                  const wrapped = `学习 知识《${String(h.knowledge_title ?? '').slice(0, 30)}》提到『${frag}』——这个说法的机制是什么？能解释当前焦点的什么问题，还缺什么证据？`
                  if (knIntegrity(wrapped)) searchMaterials.push({ id: `search:${kid}`, text: wrapped.slice(0, 200), need: 'learn', motivation: 'knowledge-search', nextOpening: '' })
                  if (searchMaterials.length >= 2) break
                }
                searchChannel = { channel, status: 'ok', elapsedMs: Date.now() - t0, hits: hits.length }
              } catch (e) {
                searchChannel = { channel, status: 'error', elapsedMs: Date.now() - t0, hits: 0, warning: String(e && e.message || e).slice(0, 80) }
              }
            }
          } else {
            const t0 = Date.now()
            const r = await semanticSearch(sq, cfg)
            if (r.err) {
              searchChannel = { channel, status: 'error', elapsedMs: Date.now() - t0, hits: 0, warning: String(r.err.message || r.err).slice(0, 80) }
            } else {
              const main = normalizeSemanticAnswer(r.stdout)
              if (main) {
                const frag = sanitizeFragment(main, 80)
                const wrapped = `学习 语义层检索到『${frag}』——这个结论的适用边界是什么？如何验证它在当前焦点问题上成立？`
                if (knIntegrity(wrapped)) {
                  // M5：hash 输入＝归一化主答案（剥附加块，防惊奇注入随机尾漂移）
                  const gh = createHash('sha1').update(main).digest('hex').slice(0, 12)
                  searchMaterials.push({ id: `graph:${gh}`, text: wrapped.slice(0, 200), need: 'verify', motivation: 'knowledge-search', nextOpening: '' })
                }
              }
              searchChannel = { channel, status: 'ok', elapsedMs: Date.now() - t0, hits: main ? 1 : 0 }
              if (r.stderr && r.stderr.trim()) searchChannel.warning = r.stderr.trim().slice(0, 100)
            }
          }
        } catch (e) { searchChannel = { channel: 'unknown', status: 'error', elapsedMs: 0, hits: 0, warning: String(e && e.message || e).slice(0, 80) } }
        // R1：各源保底 1 席（kn 席 1＋gap 1），非先到先得 slice。
        // 🔴 und 扩面 F1 改判（评审 dlg_d37c22e3）：kn 席偶奇轮换替代——持久 seq 偶数轮
        // ＝und 席（三源 coverage 轮换）/奇数轮＝learn 席（journal oq 照旧）；und 空偶数轮
        // 回落 learn＝零回归。全局互斥被否（6 生长域 cu 恒非空→learn 永久饥饿 12 轮 0 席）。
        const idxParity = readSelectionIndex(cfg)
        const roundNoP = idxParity.length ? (Number(idxParity[idxParity.length - 1].seq) || idxParity.length - 1) + 1 : 0
        const undSeat = roundNoP % 2 === 0
        const undCand = knowledgeMaterials.filter(m => m.id.startsWith('und:')).slice(0, 1)
        const undWins = undSeat && undCand.length > 0
        const knSlice = [
          ...(undWins ? undCand : knowledgeMaterials.filter(m => m.id.startsWith('learn:')).slice(0, 1)),
          ...knowledgeMaterials.filter(m => m.id.startsWith('gap:')).slice(0, 1),
        ]
        // 批1：记忆层 2 席（lesson/principle 打分 top2）；总预算 8＝deepen1+mem2+kn2+thought3
        const memSlice = memoryMaterials.slice(0, 2)
        memChannel.picked = memSlice.length
        // 隐患⑤修（评审：与 v3.2 §3.2 裁定对齐）：deepen 席独立不挤占——
        // thoughtQuota=8-kn-mem（地板 max(2,…) 保持），deepen 存在时总 9 唯一例外，
        // trace 记 deepenExtra=true 可审计（深化是小龙明示载体不应被配额挤掉）。
        // 检索席 ≤2（WeKnora top2／语义层 1 席诚实不硬凑）；配额 8＝mem2+kn2+search2+thought2
        // （M8 订正：max(1) 在 caps 下与 max(2) 等价 no-op；search0 时 thought 回补 4＝延续现状；
        //  H5 惦记名义 2 席，降级轮回补 4 席显式声明；deepen +1 例外保持总 9）
        const searchSlice = searchMaterials.slice(0, 2)
        const thoughtQuota = 8 - knSlice.length - memSlice.length - searchSlice.length
        const picked = [
          ...(deepenHint ? [{ id: 'deepen-hint', text: deepenHint, need: 'learn', motivation: 'deepen', nextOpening: '' }] : []),
          ...memSlice,
          ...knSlice,
          ...searchSlice,
          // 🔴 B264 闸①③＋年龄闸：tick 建议素材过质量闸（原 hits-desc 直取＝65% promise 回执）
          ...filterThoughtsForTick(thoughts, startedAt).slice(0, Math.max(1, thoughtQuota)),
        ]
        // 🔴 批2 R4（选取算法 v2.1 链断点）：materials 透传素材 id——原 map 丢弃 id
        // 后才发 select，formGoals evidence.id 恒 undefined→goal 无素材锚→知识域
        // 映射断链。formGoals:556 已收 id/evidence:605 已落/listGoals 已回读，仅缺此处。
        const materials = picked.map(t => ({ id: t.id, text: t.text, source: t.motivation === 'knowledge' || t.motivation === 'knowledge-gap' || t.motivation === 'memory-layer' || t.motivation === 'knowledge-search' ? 'learning' : 'thought', owner: 'self' }))
        // §5.4 记录面①：素材来源与构成（含 need/motivation，供素材偏斜分析 Y6）
        const materialMeta = picked.map(t => ({ id: t.id, need: t.need ?? '', motivation: t.motivation ?? '', hasNextOpening: isRealOpening(t.nextOpening), text: String(t.text ?? '').slice(0, 200), score: typeof t.score === 'number' ? Number(t.score.toFixed(4)) : null }))
        if (materials.length < 2) {
          stats.tickSkipped++
          if (!writeTickTrace(cfg, { ...base, outcome: 'skipped', reason: 'materials<2', materialCount: materials.length, materials: materialMeta })) stats.traceFailures++
          else stats.traceWrites++
          return
        }
        const sel = await purposeRequest(ctx, cfg, '/v1/purpose/select', { scope, materials, hoursSinceOwner: 12, dryRun: true }, AbortSignal.timeout(15000))
        // 🔴 B236 R1-O1（DSH 验证回执实证缺口）：原 slice(0,5) 只记 top-5，
        // 而 select 实测返回 12 goals——§5.4 要求记录**候选与未选原因**，
        // 截断即记录面不完整（7 个候选及其未选原因丢失）。改记全量。
        // 🔴 B313（2026-12-21 小龙「排队6天还排队中」取证）：goal 级机械闸——
        // ①BACKLOG 待办回声（`待办 **Bxxx**` 开头；晨间已有独立 BACKLOG 源，tick 再投＝双通道重复，
        //   B264 闸③只缝了 thought 素材路，goal 池存量回声漏网：B239/B241/B245 归档后仍排队 6 天实证）
        // ②非问句叙事回执（无 ？/吗/是否/能否/如何/为什么 等问标记＝报告体，不该作思考候选；
        //   g-leht9l「**最值得注意的发现**：…」6 天排队实证）。与 filterThoughtsForTick 闸③同口径。
        const isGoalEcho = (g) => /^待办\s*\*\*B\d+/.test(String(g?.intent ?? '').trim())
        // 🔴 B313-M1/M2（评审 Must fix）：原「无问标记即剔」是**否定式黑名单**，会饿死
        // 指令型 fix/audit（B304 明文保留发卡通道）与陈述式真待办（生产 g-5uw1i8
        // 「没写 merge 前备份＋renames 映射落盘」实证）。改**正判据**：只剔正面命中
        // 回执/流程自述结构者，与 py 侧 _narrative_is_receipt 同源同口径（双侧同步落账）。
        // 🔴 B313-N-M1（复审）：原搬 py 判据时丢了词界与好奇豁免，close⊂fail-closed
        // 子串 bug 复活，生产 g-l81hx9/g-1cs35wf 两条真研究问被新闸误杀。此处与 py
        // _NARR_* 逐条对齐（词界／好奇豁免／D4b 状态问句／A2 等待结构／流程语境／交付自述）。
        const NARR_MACHINE = /(wb_wake|账本|\bPASS\b|\bREADY\b|\bBACKLOG\b|owner=|due=|(?<![a-zA-Z-])close(?![a-zA-Z-]))/
        const NARR_FLOW_CTX = /(排队|唤醒|回执)/
        const NARR_STEP_HEAD = /^\*{0,2}(下一步|接下来|后续|明日|明天)(安排|计划)?[：:，,\s*（(]/
        const NARR_STEP_WORDS = /(回报|评审|验收|账本|回归|补丁|闸|活项|收工|销项)/
        const NARR_STEP_ANY = /(下一步|接下来|后续)/
        const NARR_WAIT = /(等回报|等评审|等验收|等回执|回报后|评审后|验收后)/
        const NARR_ARROW_CHAIN = /→[^→]*→/
        const NARR_FLOW_ACTION = /(交付|推送|合并|部署|收工|提交|销项)/
        const NARR_FLOW_TARGET = /(给主脑|给小龙|进主干|到主干|上线|入仓)/
        const NARR_CURIOSITY = /(为什么|为何|是不是|是否|吗|值得|想弄明白|想想|好奇|[？?])/
        const isReceiptNarrative = (s) => {
          const curiosity = NARR_CURIOSITY.test(s)
          if (/我曾经问你|你曾经问我|在(今天|昨天|本次|上次)的.{0,20}会话(中|里)/.test(s)) return true
          if (/^\d+[\.、．)]\s*/.test(s)) return true
          if (/你/.test(s) && !/我|自己/.test(s)) return true
          // D4b 状态问句（py mp:932-935 同源）
          if (/[？?]/.test(s) && !/我|自己/.test(s)
              && (s.match(/[？?：:]/g) || []).length < 2
              && /今天|昨天|刚才|刚刚|本次|这次|相关|造成|解决|应用|顺畅|变化|影响/.test(s)) return true
          if (NARR_MACHINE.test(s) && !curiosity) return true
          if (NARR_ARROW_CHAIN.test(s) && !curiosity) return true
          if (NARR_STEP_HEAD.test(s) && (NARR_STEP_WORDS.test(s) || NARR_FLOW_CTX.test(s))) return true
          // A2 等待结构（py mp:947 同源）
          if (NARR_STEP_ANY.test(s) && (NARR_WAIT.test(s)
              || (!curiosity && (NARR_STEP_WORDS.test(s) || NARR_FLOW_CTX.test(s))))) return true
          if (/(等|收到?|发送?|补|催)(回执|排队)|等唤醒|唤醒后(回报|销项|close)/.test(s)) return true
          if (NARR_FLOW_ACTION.test(s) && NARR_FLOW_TARGET.test(s) && !curiosity) return true
          return false
        }
        const ranked = (sel.goals ?? []).filter(g => {
          const it = String(g?.intent ?? '').trim()
          if (!it) return false
          if (isGoalEcho(g)) return false
          if (isReceiptNarrative(it)) return false
          return true
        })
        // 🔴 批2（选取算法 v2.1）：机械多信号 selectionScore＝staticScore×LP×coverage×decay
        // ＋轮次配额（4轮周期：深化1/探索2/覆盖1）＋滑窗降权治交替霸榜。零 LLM。
        // LP 批1 中性 1.0（F3 诚实降级：consumed 是晨间结算非思考产出，sidecar 批2
        // 建后批3 上真实产出信号；🔴 H-C：批3 LP 激活须守卫 thinking_notes 非空＋
        // K 窗覆盖，禁 sidecar 文件存在即激活）。执行序 Y3 写死：先 selectionScore
        // 排序→streak≥3 熔断兜底→selectionReason 记两者。旧服务端无 goalScores＝
        // staticScore 0→selScore 0→稳定排序保留服务端静态序（🔴 H-E 订正：factor
        // 仍算，decay/coverage/配额席按 freq/kd 运作，非「factor 全 1」）。
        const selIdx = readSelectionIndex(cfg)
        const W = 6 // 滑窗轮数（decay freq 统计窗）
        const recentSel = selIdx.slice(-W)
        const freq = {}
        for (const e of recentSel) freq[e.id] = (freq[e.id] || 0) + 1
        // M 滚动自适应（F4）：近 24h 实际 selected 轮数（实测 34-35 非理论 48）
        const dayAgo = startedAt - 24 * 3600 * 1000
        const M = Math.max(8, selIdx.filter(e => e.atMs >= dayAgo).length)
        // coverage_gap：知识域距上次被取材轮数（独立索引 learnDomain/gapDomain）
        // 🔴 批2评审 F2 修：domLast/roundNo 用持久单调 seq 非窗口数组位置/长度
        // ——512 行窗饱和后 length 冻结致 quotaPos 恒 0＋窗口滑动位置漂移致 gap 失真。
        const domLast = {}
        selIdx.forEach((e) => {
          const sq = Number(e.seq) || 0
          if (e.learnDomain) domLast[e.learnDomain] = Math.max(domLast[e.learnDomain] ?? -1, sq)
          if (e.gapDomain) domLast[e.gapDomain] = Math.max(domLast[e.gapDomain] ?? -1, sq)
          // 🔴 und 扩面 M3（评审 dlg_d37c22e3 G3）：understandingDomain 消费——
          // und 取材推进 goal 级 coverage_gap（否则静默失效）。
          if (e.understandingDomain) domLast[e.understandingDomain] = Math.max(domLast[e.understandingDomain] ?? -1, sq)
        })
        const roundNo = selIdx.length ? (Number(selIdx[selIdx.length - 1].seq) || selIdx.length - 1) + 1 : 0
        // goal→知识域映射（🔴 批2评审 F1 修②：双格式容错——tick 素材 learn:{jid}
        // 与晨间原始 jid（learn-xxxx，goal 由晨间 non-dryRun formGoals 形成）；
        // 全量 jid→域 map 已在取材段扫 learning-index 所有 domains 建好。
        // gap 域：gap:{domain} 直接解析；晨间 goal 无 gap 源（H-D 登记）经索引兜底。）
        const goalKnowledgeDomain = (g) => {
          for (const ev of (g.evidence ?? [])) {
            const eid = String(ev.id ?? '')
            if (eid.startsWith('learn:')) { const jid = eid.slice(6); if (learnDomainByJid[jid]) return learnDomainByJid[jid] }
            else if (learnDomainByJid[eid]) return learnDomainByJid[eid] // 晨间原始 jid 格式（learn-xxxx）
            if (eid.startsWith('gap:')) return eid.slice(4)
            // 🔴 und 扩面 M3（评审 dlg_d37c22e3 G1）：und:{domain}:{kind} 直接解析
            // domain 段（与 gap: 同构）——否则 und 派生 goal coverageFactor 恒 1
            // 永不可达 quotaPos=3 覆盖席。domain 是中文域名不含 ':'，kind 尾段剥除。
            if (eid.startsWith('und:')) { const seg = eid.slice(4); const li = seg.lastIndexOf(':'); return li > 0 ? seg.slice(0, li) : seg }
            // 🔴 F1 修③：soulmat 合成 id 内嵌 tick 素材锚（soulmat:{goalId}:learn:{jid}
            // /:gap:{domain}）——晨间消费保留 orig_id 作 evidence 锚（morning_purpose
            // F1③），此处解析内嵌 learn:/gap: 段；历史 soulmat:{goalId}:{mi} 数字
            // 尾无锚＝诚实返回 ''（不硬造）。
            const smLearn = eid.match(/soulmat:.*:(learn:.+)$/)
            if (smLearn) { const jid = smLearn[1].slice(6); if (learnDomainByJid[jid]) return learnDomainByJid[jid] }
            const smGap = eid.match(/soulmat:.*:gap:(.+)$/)
            if (smGap) return smGap[1]
            // 🔴 und 扩面 M3：soulmat 内嵌 und:{domain}:{kind} 锚同构解析（晨间消费
            // 保留 orig_id，und 派生 goal 经 soulmat 通道仍须可解析域）。
            const smUnd = eid.match(/soulmat:.*:und:(.+)$/)
            if (smUnd) { const seg = smUnd[1]; const li = seg.lastIndexOf(':'); return li > 0 ? seg.slice(0, li) : seg }
          }
          return ''
        }
        const scoreMap = {}
        for (const s of (sel.goalScores ?? [])) scoreMap[s.id] = s.w
        const quotaPos = roundNo % 4 // 0=深化 1/2=探索 3=覆盖
        const deepenStreak = sel.selected ? readTickStreak(cfg, sel.selected.id) : 0
        let scoredCandidates = ranked.map(g => {
          const staticScore = scoreMap[g.id] ?? 0
          const lpFactor = 1.0 // 批1 中性（F3）
          const kd = goalKnowledgeDomain(g)
          const gap = kd ? (roundNo - (domLast[kd] ?? -1)) / M : 0
          const coverageFactor = gap > 1 ? Math.min(1.6, 1 + 0.3 * (gap - 1)) : 1.0
          const f = freq[g.id] || 0
          const decayFactor = Math.max(0.3, 1 / (1 + 0.5 * f))
          return { g, staticScore, lpFactor, coverageFactor, decayFactor, kd, selScore: staticScore * lpFactor * coverageFactor * decayFactor }
        })
        // 🔴 R1 在途排除（烧旧留新根因层修）：7 天窗内已投递未消费的 goal 不再参选
        // （晨间还没消费，再投只是重复排队）。
        // 🔴 B315/B322 复发根治（2026-12-24，显式推翻 R1 s4「全排除回落原候选」子裁定）：
        // 原回落为保选题连续性（当时 tick 不调模型，空转成本低）；B320 localThink 绑
        // sel.selected 后，回落选在途 goal＝每 30min 对在途/已结案问题换域重思
        // （12-23 g-l81hx9 跨16域21轮＋12-24 B116 跨13域16条同题变体两轮实证）。
        // 修＝全被排除时本轮诚实跳过（scoredCandidates 置空→no_candidate），不回落；
        // trace 记 deliveryAllPendingSkipped 可审计。readError/badLines 哨兵语义不变。
        const pd = pendingDeliveryGoals(cfg)
        const pendingDelivery = pd.goals
        let deliveryPendingExcluded = 0
        let deliveryAllPendingSkipped = false
        const deliveryExcludedIds = new Set()
        if (pendingDelivery.size) {
          const filtered = scoredCandidates.filter(c => {
            if (pendingDelivery.has(c.g.id)) { deliveryExcludedIds.add(c.g.id); return false }
            return true
          })
          deliveryPendingExcluded = scoredCandidates.length - filtered.length
          scoredCandidates = filtered
          if (!filtered.length && deliveryPendingExcluded > 0) deliveryAllPendingSkipped = true
        }
        scoredCandidates.sort((a, b) => b.selScore - a.selScore)
        // 配额分层（Y5 轮次配额；深化>覆盖>探索>静态优先序）
        // 🔴 批2评审 H-A 修：深化席扫描全候选（非仅服务端静态首选）——streak1-2
        // ＋过程信号（deepenHint/nextOpening）即合格，静态首选非该 goal 时也能触发。
        // 🔴 H-B 修：空席沿优先序降级（深化→覆盖→探索→静态），非直跳 static。
        let pick = null, seat = 'static'
        const hasDeepenSignal = (c) => deepenHint || thoughts.some(t => isRealOpening(t.nextOpening) && String(t.text ?? '').includes(String(c.g.intent ?? '').slice(0, 30)))
        const deepenCand = scoredCandidates.find(c => {
          const st = readTickStreak(cfg, c.g.id)
          return st >= 1 && st < 3 && hasDeepenSignal(c)
        })
        const covCand = scoredCandidates.filter(c => c.kd && c.coverageFactor > 1).sort((a, b) => b.coverageFactor - a.coverageFactor || b.selScore - a.selScore)[0]
        const expCand = scoredCandidates.find(c => !(freq[c.g.id] > 0))
        if (quotaPos === 0 && deepenCand) { pick = deepenCand; seat = 'deepen' }
        if (!pick && quotaPos === 3 && covCand) { pick = covCand; seat = 'coverage' }
        if (!pick && (quotaPos === 1 || quotaPos === 2) && expCand) { pick = expCand; seat = 'explore' }
        // H-B：本周期席无候选时沿优先序降级尝试（深化>覆盖>探索），最后才 static
        if (!pick && deepenCand) { pick = deepenCand; seat = 'deepen' }
        if (!pick && covCand) { pick = covCand; seat = 'coverage' }
        if (!pick && expCand) { pick = expCand; seat = 'explore' }
        if (!pick) { pick = scoredCandidates[0] ?? null; seat = pick ? 'static' : 'none' }
        // Y3 执行序：selectionScore 排序后 streak≥3 熔断兜底（连续霸榜仍换向）
        let rotation = null
        if (pick) {
          const streak = readTickStreak(cfg, pick.g.id)
          if (streak >= 3) {
            const alt = scoredCandidates.find(c => c.g.id !== pick.g.id)
            if (alt) {
              rotation = { from: pick.g.id, to: alt.g.id, streak, reason: 'saturated_rotate' }
              stats.rotations = (stats.rotations || 0) + 1
              pick = alt; seat = 'rotated'
            } else {
              rotation = { from: pick.g.id, to: null, streak, reason: 'saturated_singleton' }
            }
          } else if (streak >= 1) {
            // 深化通道（反打转层②）：卫冕第 2-3 轮注入 nextOpening 供下轮素材偏置
            const rel = thoughts.find(t => String(t.text ?? '').includes(String(pick.g.intent ?? '').slice(0, 30)))
            if (rel && isRealOpening(rel.nextOpening)) rotation = { from: pick.g.id, to: pick.g.id, streak, reason: 'deepen', hint: String(rel.nextOpening).slice(0, 200) }
          }
        }
        if (pick) sel.selected = pick.g
        const selectionReason = pick ? {
          seat, id: pick.g.id, staticScore: Number(pick.staticScore.toFixed(4)),
          lp: pick.lpFactor, coverage: Number(pick.coverageFactor.toFixed(3)), decay: Number(pick.decayFactor.toFixed(3)),
          selScore: Number(pick.selScore.toFixed(4)), knowledgeDomain: pick.kd || null, quotaPos, M, W,
        } : null
        // notSelectedReason 扩全枚举（G3）
        const notSelectedWhy = (g) => {
          if (rotation && rotation.reason === 'saturated_rotate' && g.id === rotation.from) return 'saturated_rotated_out'
          // O2（评审 dlg_b169cbcd）：在途排除专设原因（原落 ranked_below_selected
          // 把「在途排除」误读为「评分落后」，审计面失真）
          if (deliveryExcludedIds.has(g.id)) return 'delivery_pending_excluded'
          const c = scoredCandidates.find(x => x.g.id === g.id)
          if (!c) return 'ranked_below_selected'
          if (seat === 'deepen' && g.id !== pick?.g.id) return 'quota_deepen_seat'
          if (seat === 'coverage' && c.coverageFactor <= (pick?.coverageFactor ?? 0)) return 'quota_coverage_seat'
          if (seat === 'explore' && (freq[g.id] || 0) > 0) return 'quota_explore_low_freq'
          if (c.decayFactor < 1) return 'sliding_window_decay'
          return 'ranked_below_selected'
        }
        // 轻量索引落盘（Y7）：selected.id＋知识取材域＋atMs（一行<200B）
        if (sel.selected) {
          const gapMat = knSlice.find(m => m.id.startsWith('gap:'))
          // 🔴 批2评审 F2 修：每条带持久单调 seq（=roundNo，上条 seq+1 冷启动 0）
          // ——quotaPos/coverage_gap 基于 seq 非窗口长度，512 行窗饱和后仍循环。
          // 🔴 und 扩面 M3（评审 dlg_d37c22e3）：索引只记实际取材域（席胜者）——
          // und 胜→understandingDomain；learn 胜→learnDomain；禁双记候选（防时钟空转）。
          appendSelectionIndex(cfg, {
            seq: roundNo, atMs: startedAt, id: sel.selected.id, seat,
            ...(undWins ? (undPickedDomain ? { understandingDomain: undPickedDomain } : {}) : (learnPickedDomain ? { learnDomain: learnPickedDomain } : {})),
            ...(gapMat ? { gapDomain: gapMat.id.slice(4) } : {}),
          })
        }
        // §5.4 记录面②③：候选列表＋未选原因（排序落后于选中项）＋授权与打扰成本
        const record = {
          ...base,
          outcome: sel.selected ? 'selected' : 'no_candidate',
          elapsedMs: Date.now() - startedAt,
          materials: materialMeta,
          memChannel,
          ...(understandingChannel ? { understandingChannel } : {}),
          ...(searchChannel ? { searchChannel } : {}),
          ...(queryAudit ? { queryAudit } : {}),
          ...(deepenHint ? { deepenExtra: true } : {}),
          // R1 在途排除审计（排除数＞0 或全排除跳过时才落，禁噪音）＋M1 哨兵（读失败/坏行）
          ...(deliveryPendingExcluded ? { deliveryPendingExcluded } : {}),
          ...(deliveryAllPendingSkipped ? { deliveryAllPendingSkipped: true } : {}),
          ...(pd.readError ? { deliveryReadError: true } : {}),
          ...(pd.badLines ? { deliveryBadLines: pd.badLines } : {}),
          candidateCount: ranked.length,
          candidates: ranked.map(g => ({ id: g.id, domain: g.domain, object: String(g.object ?? '').slice(0, 40), confidence: g.confidence, value: g.value, risk: g.risk, status: g.status })),
          selected: sel.selected ? { id: sel.selected.id, domain: sel.selected.domain, intent: String(sel.selected.intent ?? '').slice(0, 200) } : null,
          ...(selectionReason ? { selectionReason } : {}),
          notSelectedReason: ranked.filter(g => !sel.selected || g.id !== sel.selected.id).map(g => ({ id: g.id, why: notSelectedWhy(g) })),
          ...(rotation ? { rotation } : {}),
          authorization: { mode: 'observe', delivered: false, writeActions: 0, note: 'dryRun只读：不演化drives/不建goal/不投递/不打扰用户' },
          interruptionCost: { userNotified: false, tokensSpentByLlm: 0, note: 'tick不调模型，仅HTTP只读请求3次' },
        }
        if (sel.selected) { stats.tickGenerated++; stats.lastSelectedGoal = sel.selected.id }
        // 🔴 R1 文件投递（2026-12-13）：selected 落 delivery 文件供晨间第七源消费。
        // 默认开（deliveryEnabled!==false 即投）；carrier='dsh' 的会话/通知投递仍未实现
        //（B236 阶段2 官方投递面，须硬预算+权限矩阵评审后另做——文件投递不涉权限面）。
        // Y5 修：投递先于 trace 写——authorization 反映真实投递结果（原写后改＝死代码）；
        // 单行 trace 含 delivered 标志（不再补第二行，观察窗分母不双计）。
        // dryRun 语义＝select API 只读（不演化 drives/不建 goal）；文件投递是本地 append，
        // 不直发用户（userNotified 仍 false）。
        if (sel.selected) {
          if (cfg.deliveryEnabled === false) {
            record.deliveryReason = 'disabled'
          } else {
            // 🔴 B258 修②（评审 dlg_42326220）：投递节流——N_pending≥cap 跳过投递
            // （复用 pd 同次读取；trace backlog_throttled＋deliveryBacklog 可审计，
            // 观察窗区分 dup＝当日去重命中 vs throttled＝配额满，O7）。
            const td = deliveryThrottleDecision(pd, cfg)
            record.deliveryBacklog = td.n
            if (td.throttle) {
              record.deliveryReason = 'backlog_throttled'
            } else {
              const dr = writeDelivery(cfg, sel.selected, startedAt, materialMeta)
              record.deliveryReason = dr.reason
              if (dr.ok) {
                stats.deliveries = (stats.deliveries || 0) + 1
                record.authorization = { mode: 'file-delivery', delivered: true, writeActions: 1, note: '落soul-delivery.jsonl供晨间消费；不直发用户；dryRun指select只读' }
              }
            }
          }
        }
        // 🔴 B320 tick 一体化：选题后本地模型接地短思考（localThinkEnabled!==false 默认开；
        // 连续 3 轮失败自动停＋告警；思考步任何失败不影响已完成的选题/投递）。
        if (sel.selected && cfg.localThinkEnabled !== false && !stats.localThinkHalted) {
          try {
            // 🔴 B320 第二轮核验后结构性修（2026-12-22 15:1x）：选中 goal 的 kd 近 30 轮
            // 全空（learn 域候选被 B236 在途排除，剩 create/audit 无知识域锚）——只绑
            // goal kd 会让思考步长期空转。目标书设计输入＝「已选 goal＋已取 8 席素材」，
            // 知识席素材（knSlice：und/learn/gap）每轮照常取材且带中文域——kd 回落链＝
            // goal kd → 本轮知识席胜者域（undWins?undPickedDomain:learnPickedDomain）
            // → gap 素材域。tick 主体取材/评选/投递逻辑仍不改，只扩展思考步的域来源。
            const knDomain = selectionReason?.knowledgeDomain
              || (undWins ? undPickedDomain : learnPickedDomain)
              || (knSlice.find(m => m.id.startsWith('gap:'))?.id.slice(4) ?? '')
            const lt = await localThinkStep(cfg, sel.selected, knDomain)
            record.localThink = lt
            stats.localThinkRuns++
            if (lt.outcome === 'candidate') { stats.localThinkCandidates++; stats.localThinkConsecFails = 0 }
            else if (lt.outcome === 'error' || lt.outcome === 'json_syntax_fail') {
              stats.localThinkFails++; stats.localThinkConsecFails++
              if (stats.localThinkConsecFails >= 3) {
                stats.localThinkHalted = true
                record.localThink.halted = true
                process.stdout.write('SOUL_LOCAL_THINK_HALTED 连续3轮失败自动停思考步（选题不受影响）；修复后重启DSH恢复\n')
              }
            } else { stats.localThinkConsecFails = 0 }
          } catch (e) {
            record.localThink = { outcome: 'error', error: String(e?.message ?? e).slice(0, 200) }
            stats.localThinkFails++; stats.localThinkConsecFails++
            if (stats.localThinkConsecFails >= 3) stats.localThinkHalted = true
          }
        }
        if (!writeTickTrace(cfg, record)) stats.traceFailures++
        else stats.traceWrites++
        if (sel.selected) {
          process.stdout.write(`SOUL_TICK_OBSERVE dryRun=true goal=${sel.selected.id} domain=${sel.selected.domain} intent=${String(sel.selected.intent).slice(0, 60)}\n`)
        }
      } catch (e) {
        stats.tickErrors++
        if (!writeTickTrace(cfg, { ...base, outcome: 'error', error: String(e && e.message || e).slice(0, 200), elapsedMs: Date.now() - startedAt })) stats.traceFailures++
        else stats.traceWrites++
        /* fail-open：trace 与 tick 均不得抛出 */
      }
    }, tickMs)
    return () => clearInterval(timer) // effect disposer：卸载清 timer
  })

  process.stdout.write(`DSH_SOUL_ACTIVATED scope=${scope} carrier=${carrier}\n`)
}
