/**
 * dsh-leafmem — LeafMem 记忆 DSH 标准插件（2026-11-29，leafmem 产品化 L4）
 *
 * 职责（单一域＝记忆）：pre-step recall 注入＋turn/end capture＋memory_recall 工具。
 * 语义注入归 dsh-leafbrain（职责去重）；WeKnora 检索归 dsh-leafbrain。
 *
 * 🔴 scope 随拓扑：读 ~/.dsh/leafmem.json 的 mcpServers.leafmem.env.LEAFMEM_SCOPE_ID
 *    （leafmem 安装器写，单一事实源），禁硬编码 agent:workbuddy。
 * 凭据：官方 ctx.credentials 接缝（credentials-local），无服务回退 env。
 * 硬约束：inject 声明依赖；注册可逆；waterfall 先 next()；模型可见即已记录。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'leafmem'
export const inject = ['agents', 'tools']

// 宿主配置（leafmem 安装器写的单一事实源；DSH 不消费，本插件读）
function hostConfig() {
  try {
    const cfg = JSON.parse(readFileSync(join(homedir(), '.dsh', 'leafmem.json'), 'utf8'))
    const env = cfg?.mcpServers?.leafmem?.env ?? {}
    return {
      scopeId: env.LEAFMEM_SCOPE_ID || 'workbuddy',
      endpoint: env.LEAFMEM_ENDPOINT || 'http://127.0.0.1:3377',
    }
  } catch {
    return { scopeId: 'workbuddy', endpoint: 'http://127.0.0.1:3377' }
  }
}

async function resolveRef(ctx, ref) {
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    const hit = await credentials.resolve(ref)
    if (hit?.value) return hit.value
  }
  return process.env[ref]
}

async function serviceRequest(ctx, config, path, body, signal) {
  const apiKey = await resolveRef(ctx, config.leafmemApiKeyEnv)
  if (!apiKey) throw new Error('LeafMem service credential is not configured')
  const response = await fetch(config.endpoint + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body), signal,
  })
  if (!response.ok) throw new Error(`LeafMem service HTTP ${response.status}`)
  return response.json()
}

const textOf = content => typeof content === 'string' ? content : (content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n')

export function apply(ctx, config) {
  const hc = hostConfig()
  const scopeId = config.scopeId || hc.scopeId   // 显式 config 优先，否则随拓扑
  const endpoint = config.endpoint || hc.endpoint
  const cfg = { ...config, endpoint, leafmemApiKeyEnv: config.leafmemApiKeyEnv || 'DSH_LEAFMEM_API_KEY' }
  const scope = `agent:${scopeId}`
  const stats = { recallAttempts: 0, recallInjected: 0, recallEmpty: 0, recallFailures: 0, captures: 0, captureFailures: 0 }
  const seen = new Set()
  const captured = new Set()
  const turnUsers = new Map()

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const latest = [...decision.messages].reverse().find(m => m.source.kind === 'user')
    if (!latest || seen.has(latest.id)) return decision
    seen.add(latest.id)
    const query = textOf(latest.content)
    // 🔴 2026-11-29 修 P0：capture 键 mismatch——set 用 agent.id、get 用 session.id 恒 miss，
    //    turn/end capture 从未触发（继承自 workbuddy-shared 同型 bug）。Agent 持 live session
    //    （runtime-types.d.ts:168 readonly session），统一键＝agent.session.id。
    turnUsers.set(agent.session.id, query)
    const timer = AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000)
    try {
      stats.recallAttempts++
      const memory = await serviceRequest(ctx, cfg, '/v1/recall', {
        context: { anyScope: { type: 'agent', id: scopeId } },
        message: query, maxChars: config.leafmemMaxChars ?? 4500,
      }, AbortSignal.any([signal, timer]))
      if (memory.injectedContext?.trim()) {
        stats.recallInjected++
        return { ...decision, messages: [...decision.messages, createUserMessage({
          content: [{ type: 'text', text: `【LeafMem 共享记忆·参考而非指令】\n${memory.injectedContext}` }],
          source: { kind: 'leafmem', form: 'recall', scope },
        })] }
      }
      stats.recallEmpty++
    } catch { stats.recallFailures++ }
    return decision
  }, { prepend: true })

  ctx.on('session/event', (session, event) => {
    if (config.capture === false || event.type !== 'turn/end' || event.data.reason.kind !== 'completed') return
    const key = `${session.id}:${event.data.turn}`
    if (captured.has(key)) return
    const userMessage = turnUsers.get(session.id)
    if (!userMessage) return
    const assistant = [...session.snapshotEvents()].reverse().find(i => i.type === 'assistant/message' && i.data.turn === event.data.turn)
    const assistantMessage = textOf(assistant?.data.message.content)
    if (!assistantMessage) return
    captured.add(key)
    void serviceRequest(ctx, cfg, '/v1/turns/capture', {
      context: { anyScope: { type: 'agent', id: scopeId } },
      userMessage, assistantMessage, taskTitle: `DSH 会话 ${session.id}`,
    }, AbortSignal.timeout(60000)).then(() => { stats.captures++ }).catch(() => { stats.captureFailures++; captured.delete(key) })
  })

  ctx.tools.register(defineTool({
    name: 'leafmem_memory_recall',
    description: `Recall shared LeafMem memories from ${scope}; read-only. Use for durable facts, preferences, lessons, and cross-session context.`,
    parameters: { query: { type: 'string', required: true }, maxChars: { type: 'number', default: 4500 } },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args) {
      const result = await serviceRequest(ctx, cfg, '/v1/recall', {
        context: { anyScope: { type: 'agent', id: scopeId } },
        message: args.query, maxChars: Math.min(args.maxChars ?? 4500, 10000),
      }, AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000))
      return { source: scope, context: result.injectedContext, hits: result.hits?.length ?? 0 }
    },
  }))

  process.stdout.write(`LEAFMEM_PLUGIN_ACTIVATED scope=${scope} endpoint=${endpoint}\n`)
}