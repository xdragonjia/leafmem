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

async function serviceRequest(ctx, config, path, body, signal, method = 'POST') {
  const apiKey = await resolveRef(ctx, config.leafmemApiKeyEnv)
  if (!apiKey) throw new Error('LeafMem service credential is not configured')
  const response = await fetch(config.endpoint + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: method === 'GET' ? undefined : JSON.stringify(body), signal,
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
  const stats = { recallAttempts: 0, recallInjected: 0, recallEmpty: 0, recallFailures: 0, captures: 0, captureFailures: 0, recallCacheHits: 0 }
  const seen = new Set()
  /* 🔴 O2（2026-12-28 dsh-jarvis Phase7 T5）：同 query 短 TTL 结果缓存——语音重发/驱动
     BUSY 误报重发同文本（L 报告 turn77 实录）每轮白付 ~2.4s recall。缓存键＝scope+query
     全文；TTL 45s（记忆写入低频，45s 内新记忆晚一轮可见可接受；fail-open 语义不变）。
     只缓存成功响应（含空注入——空结果同样贵）；失败不缓存。上限 32 条防膨胀。
     config.recallCacheTtlMs=0 可关。 */
  const recallCache = new Map()
  const recallCacheTtl = config.recallCacheTtlMs ?? 45000
  const cacheGet = (q) => {
    if (!recallCacheTtl) return null
    const hit = recallCache.get(q)
    if (!hit) return null
    if (Date.now() - hit.at > recallCacheTtl) { recallCache.delete(q); return null }
    return hit.value
  }
  const cachePut = (q, value) => {
    if (!recallCacheTtl) return
    recallCache.set(q, { at: Date.now(), value })
    if (recallCache.size > 32) recallCache.delete(recallCache.keys().next().value)
  }
  const captured = new Set()
  const turnUsers = new Map()

  ctx.on('agent/pre-step', async ({ agent, signal, messages }, next) => {
    // 🔴 O1 并行预取（2026-12-28 dsh-jarvis prestep 提速）：入口先发起 recall（不 await），
    //    await next() 期间下游 leafbrain/soul 的取数与本 fetch 并行；next 后再收结果注入。
    //    waterfall 语义已实证（cordis 4.3.0 lib＋真三插件 handler 仿真）：next() 前发异步
    //    请求合法，注入顺序/否决/幂等不变。query 取自 payload.messages（claimed 用户批，
    //    与 next() 后 decision.messages 的用户消息同源——agent-loop preStep 实证）。
    const claimedLatest = [...messages].reverse().find(m => m.source.kind === 'user')
    let prefetch = null
    if (claimedLatest && !seen.has(claimedLatest.id) && !signal.aborted) {
      const q = textOf(claimedLatest.content)
      const cached = cacheGet(q)
      if (cached) {
        stats.recallCacheHits++
        prefetch = Promise.resolve(cached)   // O2 缓存命中：零网络零等待
      } else {
        const timer = AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000)
        stats.recallAttempts++
        prefetch = serviceRequest(ctx, cfg, '/v1/recall', {
          context: { anyScope: { type: 'agent', id: scopeId } },
          message: q, maxChars: config.leafmemMaxChars ?? 4500,
        }, AbortSignal.any([signal, timer])).then(v => { cachePut(q, v); return v })
      }
      prefetch.catch(() => {})  // reject/abort/seen-mismatch 路径不产生 unhandled rejection
    }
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
    try {
      // 预取命中同一消息则复用；否则（下游改写消息等罕见情形）按原语义现查，保守不丢注入。
      const usePrefetch = prefetch && claimedLatest && claimedLatest.id === latest.id
      if (!usePrefetch) stats.recallAttempts++
      const cachedFallback = usePrefetch ? null : cacheGet(query)
      if (cachedFallback) stats.recallCacheHits++
      const memory = await (usePrefetch
        ? prefetch
        : cachedFallback
          ? Promise.resolve(cachedFallback)
          : serviceRequest(ctx, cfg, '/v1/recall', {
              context: { anyScope: { type: 'agent', id: scopeId } },
              message: query, maxChars: config.leafmemMaxChars ?? 4500,
            }, AbortSignal.any([signal, AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000)])).then(v => { cachePut(query, v); return v }))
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

  // 🔴 写入工具（2026-12-01 小龙授权「给 DSH leafmem 写入能力」）。
  // 安全设计＝机械守卫在插件层，不靠模型自觉：
  // ① scope 硬绑定拓扑（字符串 agent:<scopeId>，禁模型传 scope——防错池）
  // ② remember 是破坏性覆盖（0.85 阈值合并）：写后 GET 核 createdAt/mergedOver，
  //    合并发生即回执显式警告（B89 教训：调用方无法从记录本身分辨 created/merged）
  // ③ kind 白名单＋content 100–6000 字符＋原子性提示；禁 delete（破坏面不开）
  // ④ source 固定 manual＋metadata.writer=dsh（溯源可审计）
  const WRITE_KINDS = ['lesson', 'preference', 'decision', 'note', 'experience', 'principle']
  ctx.tools.register(defineTool({
    name: 'leafmem_memory_remember',
    description: `Write ONE durable memory into shared LeafMem (${scope}). Use for durable facts/lessons/decisions/preferences — NOT transient chat or running logs. Content must be a self-contained atomic record (conclusion first, then context; 100-6000 chars; no dangling pronouns). WARNING: remember may MERGE into a similar existing record (destructive overwrite). The tool response reports merged=true with the original createdAt when that happens — if the merge was unintended, write the new lesson as a separate record with a different kind or rephrase. Before writing a same-topic update, recall first and prefer leafmem_memory_update on the existing id.`,
    parameters: {
      content: { type: 'string', required: true, description: 'Self-contained atomic memory, 100-6000 chars, conclusion first' },
      kind: { type: 'string', required: true, description: 'One of: lesson | preference | decision | note | experience | principle' },
      summary: { type: 'string', description: 'One-line summary (optional but recommended)' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Flat string tags (optional)' },
      importance: { type: 'number', description: '0-1 (default 0.5)' },
      confidence: { type: 'number', description: '0-1 (default 0.7)' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args) {
      if (!WRITE_KINDS.includes(args.kind)) throw new Error(`kind must be one of ${WRITE_KINDS.join('|')}`)
      const content = String(args.content ?? '').trim()
      if (content.length < 100) throw new Error('content too short (<100 chars): write a self-contained atomic record, not a fragment')
      if (content.length > 6000) throw new Error(`content too long (${content.length}>6000): split into smaller atomic records`)
      const created = await serviceRequest(ctx, cfg, `/v1/memories?scope=${encodeURIComponent(scope)}`, {
        scope,
        kind: args.kind,
        content,
        summary: args.summary,
        tags: Array.isArray(args.tags) ? args.tags.filter(t => typeof t === 'string') : undefined,
        importance: typeof args.importance === 'number' ? args.importance : undefined,
        confidence: typeof args.confidence === 'number' ? args.confidence : undefined,
        source: 'manual',
        metadata: { writer: 'dsh', writtenAt: new Date().toISOString() },
      }, AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000))
      // 写后核（B89 纪律）：GET 回读，分辨 created vs merged
      let merged = false, createdAt = created.createdAt
      try {
        const readback = await serviceRequest(ctx, cfg, `/v1/memories/${created.id}?scope=${encodeURIComponent(scope)}`, null, AbortSignal.timeout(10000), 'GET')
        createdAt = readback.createdAt
        merged = Boolean(readback.metadata?.mergedOver) && (Date.now() - Date.parse(readback.createdAt)) > 60000
      } catch { /* 回读失败不阻塞写入回执，但标注 */ }
      // 🔴 2026-12-01 修：warning: undefined 使工具返回值非 lossless JSON（DSH 层拒收
      //    → 写入成功但调用方收到 ToolCallError）。仅在合并时挂字段，正常路径不得有 undefined 键。
      const receipt = { id: created.id, scope, kind: args.kind, createdAt, merged };
      if (merged) receipt.warning = 'MERGED into an existing record (destructive overwrite). If unintended, re-write as a separate record with different kind/phrasing.';
      return receipt;
    },
  }))

  ctx.tools.register(defineTool({
    name: 'leafmem_memory_update',
    description: `Update an EXISTING LeafMem memory by id in ${scope} (prefer this over remember when correcting/extending a known record — avoids destructive merge). Get the id via leafmem_memory_recall first. Only provided fields change; content replacement is explicit and intentional here.`,
    parameters: {
      id: { type: 'string', required: true, description: 'Memory record id (from recall)' },
      content: { type: 'string', description: 'New full content (replaces old; 100-6000 chars)' },
      summary: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      importance: { type: 'number' },
      confidence: { type: 'number' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute(args) {
      const patch = {}
      if (args.content !== undefined) {
        const c = String(args.content).trim()
        if (c.length < 100 || c.length > 6000) throw new Error('content must be 100-6000 chars')
        patch.content = c
      }
      if (args.summary !== undefined) patch.summary = args.summary
      if (Array.isArray(args.tags)) patch.tags = args.tags.filter(t => typeof t === 'string')
      if (typeof args.importance === 'number') patch.importance = args.importance
      if (typeof args.confidence === 'number') patch.confidence = args.confidence
      if (Object.keys(patch).length === 0) throw new Error('no fields to update')
      patch.metadata = { lastEditor: 'dsh', editedAt: new Date().toISOString() }
      const updated = await serviceRequest(ctx, cfg, `/v1/memories/${args.id}?scope=${encodeURIComponent(scope)}`, patch, AbortSignal.timeout(config.leafmemTimeoutMs ?? 20000), 'PATCH')
      return { id: updated.id, scope, updatedAt: updated.updatedAt, createdAt: updated.createdAt }
    },
  }))

  process.stdout.write(`LEAFMEM_PLUGIN_ACTIVATED scope=${scope} endpoint=${endpoint} tools=recall,remember,update\n`)
}