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
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'soul'
export const inject = ['agents', 'tools']

const NEED_LABELS = { learn: '弄明白', fix: '修复', improve: '改进', verify: '验证', share: '分享', create: '创造', audit: '审计存量' }

export const textOf = content => typeof content === 'string' ? content : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n')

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
/** 同一确定词法相似度供 beliefs/thoughts 共用；外部文本始终是数据而非规则。 */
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
export function renderSoulBlock(persona, thoughts, budget = 420, message = '') {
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
      const line = `- ${String(t.text ?? '').slice(0, 60)}${t.nextOpening ? `（下次：${String(t.nextOpening).slice(0, 60)}）` : ''}`
      if (text.length + dailyLines.join('\n').length + line.length + 1 <= budget) dailyLines.push(line)
      else break
    }
    if (dailyLines.length > 1) text += '\n' + dailyLines.join('\n')
  }
  // core 自身超预算才截断（罕见）
  if (text.length > budget) text = text.slice(0, budget)
  return text
}

export function apply(ctx, config) {
  const hc = hostConfig()
  const scopeId = config.scopeId || hc.scopeId
  const endpoint = config.endpoint || hc.endpoint
  const cfg = { ...config, endpoint, leafmemApiKeyEnv: config.leafmemApiKeyEnv || 'DSH_LEAFMEM_API_KEY' }
  const scope = `agent:${scopeId}`
  // carrier: 'observe'（默认，只注入不主动投递）| 'workbuddy'（WorkBuddy侧主载体，soul只读）| 'dsh'（soul主动投递，需显式开）
  const carrier = config.carrier || 'observe'
  const stats = { soulInjected: 0, soulFailures: 0, tickGenerated: 0 }
  const seen = new Set()

  // 1. pre-step 注入「此刻倾向」块（与 leafmem 记忆事实块分工不重叠）
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const latest = [...decision.messages].reverse().find(m => m.source.kind === 'user')
    if (!latest || seen.has(latest.id)) return decision
    seen.add(latest.id)
    if (seen.size > 5000) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    const timer = AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)
    try {
      const sig = AbortSignal.any([signal, timer])
      const persona = await purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, sig)
      const thoughts = (await purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, sig)).thoughts ?? []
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
      const block = renderSoulBlock(persona, thoughts, soulBudget, textOf(latest.content))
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
    parameters: { include: { type: 'string', default: 'all', description: 'persona|thoughts|goals|all' } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args, exec) {
      const inc = args.include ?? 'all'
      const out = { source: scope, carrier }
      const sig = AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)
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
      try {
        const persona = await purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, AbortSignal.timeout(8000))
        const thoughts = (await purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, AbortSignal.timeout(8000))).thoughts ?? []
        const materials = thoughts.slice(0, 6).map(t => ({ text: t.text, source: 'thought', owner: 'self' }))
        if (materials.length < 2) return
        const sel = await purposeRequest(ctx, cfg, '/v1/purpose/select', { scope, materials, hoursSinceOwner: 12, dryRun: true }, AbortSignal.timeout(15000))
        if (sel.selected) {
          stats.tickGenerated++
          // 观察模式：只记日志（不注入会话，仅插件日志）
          process.stdout.write(`SOUL_TICK_OBSERVE dryRun=true goal=${sel.selected.id} domain=${sel.selected.domain} intent=${String(sel.selected.intent).slice(0, 60)}\n`)
          // carrier='dsh' 时经官方通知/会话投递（S5 观察模式暂不实现投递，S7 验证后开）
        }
      } catch { /* fail-open */ }
    }, tickMs)
    return () => clearInterval(timer) // effect disposer：卸载清 timer
  })

  process.stdout.write(`DSH_SOUL_ACTIVATED scope=${scope} carrier=${carrier}\n`)
}
