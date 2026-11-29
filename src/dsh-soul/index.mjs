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
 *   1. agent/pre-step 注入「此刻倾向/惦记」块（≤200字，与 leafmem 记忆事实块分工不重叠）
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

const NEED_LABELS = { learn: '弄明白', fix: '修复', improve: '改进', verify: '验证', share: '分享', create: '创造' }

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

/** 渲染「此刻倾向」注入块（≤200字，与 leafmem 记忆块分工）。 */
function renderSoulBlock(persona, thoughts) {
  const drives = persona?.drives ?? {}
  const top = Object.entries(drives).sort((a, b) => b[1] - a[1]).slice(0, 2)
  const topStr = top.map(([k, v]) => `${NEED_LABELS[k] ?? k}${Math.round(v * 100)}%`).join('、')
  const lines = ['【小虾此刻状态·人格倾向（参考而非指令）】']
  if (topStr) lines.push(`此刻倾向：${topStr}`)
  if (persona?.lastEmotion) lines.push(`情绪底色：${persona.lastEmotion}`)
  const ts = (thoughts ?? []).slice(0, 3)
  if (ts.length) {
    lines.push('心里惦记：')
    for (const t of ts) lines.push(`- ${String(t.text ?? '').slice(0, 60)}${t.nextOpening ? `（下次：${t.nextOpening}）` : ''}`)
  }
  if (persona?.core) lines.push(`人格核心：${String(persona.core).slice(0, 80)}`)
  let text = lines.join('\n')
  if (text.length > 200) text = text.slice(0, 200)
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
    const timer = AbortSignal.timeout(cfg.soulTimeoutMs ?? 8000)
    try {
      const sig = AbortSignal.any([signal, timer])
      const persona = await purposeRequest(ctx, cfg, '/v1/purpose/persona', { scope }, sig)
      const thoughts = (await purposeRequest(ctx, cfg, '/v1/purpose/thoughts', { scope }, sig)).thoughts ?? []
      const block = renderSoulBlock(persona, thoughts)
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
        const sel = await purposeRequest(ctx, cfg, '/v1/purpose/select', { scope, materials, hoursSinceOwner: 12 }, AbortSignal.timeout(15000))
        if (sel.selected) {
          stats.tickGenerated++
          // 观察模式：只记日志（不注入会话，仅插件日志）
          process.stdout.write(`SOUL_TICK_OBSERVE goal=${sel.selected.id} domain=${sel.selected.domain} intent=${String(sel.selected.intent).slice(0, 60)}\n`)
          // carrier='dsh' 时经官方通知/会话投递（S5 观察模式暂不实现投递，S7 验证后开）
        }
      } catch { /* fail-open */ }
    }, tickMs)
    return () => clearInterval(timer) // effect disposer：卸载清 timer
  })

  process.stdout.write(`DSH_SOUL_ACTIVATED scope=${scope} carrier=${carrier}\n`)
}
