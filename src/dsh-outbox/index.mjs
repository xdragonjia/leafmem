/**
 * dsh-outbox — 副脑完成工作后无条件主动告知主脑（B236 协同加固，2026-12-12 小龙指示）
 *
 * 根因（当日两起事故）：
 *  ①R1 检查点 B 终验全过但 prompt 忘写 wb_wake 回投 → 主脑空转 1 小时（约定靠 prompt＝会忘）
 *  ②B149 忙时 UI 注入 sent:true 却静默丢弃（UI 通道＝会丢）
 * 小龙裁定：「副脑应该在完成工作后无条件的主动告知主脑；通讯机制仅依靠对话框写入太脆弱」。
 *
 * 设计（系统机制，不靠 prompt 约定）：
 *  - 监听官方 `agent/status`（global）：running→idle 即「一轮工作完成」，无条件写 outbox。
 *  - **文件是权威通道**：append-only JSONL 落 `~/.dsh/outbox/completions.jsonl`，
 *    含 sessionId/title/时刻/末条assistant摘要指针。主脑侧轮询/唤醒后读文件即可，不依赖 UI。
 *  - **UI 通知尽力而为**：spawn wb_wake --send（detached，不阻塞 turn 收尾）；失败只记
 *    notifyFailed，文件记录已在，主脑下次任何交互都能看到未读回执。
 *  - 防噪：只记「本轮有 assistant 产出」的完成（idle 无产出不记）；同会话 60s 去抖。
 *  - fail-open：任何异常不得影响宿主 turn。
 *
 * 主脑消费判据（配套 SOP）：收尾前/被唤醒后读 outbox 未读条目；「DSH完成≠主脑知道」由
 * 文件存在性机械可查，不再依赖任何一方记得发消息。
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'

// 🔴 F1 修复（DSH 评审）：cordis Fiber 按 inject 声明注入服务属性；不声明则 ctx.tools===undefined，
// 可选链注册静默 no-op（与 B236 绑定空值/B141 anon 同族「静默失败不可检出」）。对照 soul:29-30。
export const name = 'outbox'
export const inject = ['tools']

const OUTBOX = join(homedir(), '.dsh', 'outbox', 'completions.jsonl')
const WB_WAKE = join(homedir(), '.workbuddy', 'skills', 'workbuddy-dsh-bridge', 'scripts', 'wb_wake.mjs')

function lastAssistantDigest(session) {
  // 🔴 F2 修复（DSH 评审）：真实 Session 类**无 events/history 属性**（事件在私有 log），
  // 公开 API＝snapshotEvents()（dsh-session/src/index.ts:759）。原写法恒 null → 防噪闸吞掉全部记录。
  // 只取指针与短摘要，不搬运全文（文件通道记「去哪读」，真源仍是 session 卷）。
  try {
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e?.type === 'assistant/message') {
        return { eventIndex: i, digest: JSON.stringify(e.data ?? e).slice(0, 400) }
      }
    }
  } catch { /* fail-open */ }
  return null
}

export function apply(ctx, config = {}) {
  const outboxFile = config.outboxFile || OUTBOX
  const debounceMs = config.debounceMs ?? 60_000
  const notify = config.notify !== false // 默认尽力通知；可关
  const lastStatus = new Map()   // agentId -> 'running'|'idle'
  const lastEmit = new Map()     // sessionId -> ts
  const lastFingerprint = new Map() // sessionId -> assistantEventIndex（防同一产出重复报，不丢新轮）
  const stats = { completions: 0, writeFailures: 0, notifyAttempts: 0, notifyFailed: 0 }

  ctx.on('agent/status', ({ agent, status }) => {
    try {
      const prev = lastStatus.get(agent.id)
      lastStatus.set(agent.id, status)
      if (!(prev === 'running' && status === 'idle')) return
      const sid = agent.session?.id
      if (!sid) return
      const now = Date.now()

      const digest = lastAssistantDigest(agent.session)
      // 🔴 F4 修复：「无条件回报」要求失败轮（无 assistant 产出）也报，否则主脑永远等不到失败通知。
      // 防噪改为：无产出且该会话从未有过产出 → 不记（纯空转）；有过产出则记 no_output（可能是失败轮）。
      const fp = digest?.eventIndex ?? -1
      if (digest && lastFingerprint.get(sid) === fp) return // 同一产出重复 idle 事件，非新完成
      if (digest) lastFingerprint.set(sid, fp)
      const hadOutput = digest != null || lastEmit.has(sid)
      if (!hadOutput) return
      lastEmit.set(sid, now)
      const record = {
        at: new Date(now).toISOString(), atMs: now,
        sessionId: sid, agentId: agent.id,
        title: config.sessionTitle || agent.session?.title || sid,
        kind: digest ? 'turn-complete' : 'turn-complete-no-output',
        assistantEventIndex: digest?.eventIndex ?? -1,
        digest: digest?.digest ?? '(本轮无assistant产出，可能是失败/中断轮)',
      }
      try {
        mkdirSync(dirname(outboxFile), { recursive: true })
        appendFileSync(outboxFile, JSON.stringify(record) + '\n', 'utf8')
        stats.completions++
      } catch { stats.writeFailures++; return }
      if (notify && existsSync(WB_WAKE)) {
        stats.notifyAttempts++
        try {
          const msg = `【副脑完成回报】DSH 会话「${record.title || sid}」一轮工作已完成（${record.at}）。产物指针与摘要在 ~/.dsh/outbox/completions.jsonl 末条；请读取并接续。`
          // 🔴 F3 修复：wb_wake 无 --target/--delegation 必然 exit 2 target_required（脚本L67-69）；
          // stdio ignore＋只计 spawn error ⇒ notifyFailed 恒 0＝stats 说谎。改：给 target＋收退出码。
          // 🔴 2026-12-12 小龙令「指针应动态」：默认走 --active-main 读动态主脑指针
          // （~/.workbuddy/memory/active-main-session.json，主脑换会话只更新指针文件）；
          // config.wbTarget 显式配置时仍用固定 target（兼容旧任务），但默认不再写死旧会话。
          const explicitTarget = config.wbTarget || ''
          const wakeArgs = explicitTarget
            ? [WB_WAKE, msg, '--send', '--target', explicitTarget]
            : [WB_WAKE, msg, '--send', '--active-main']
          const child = spawn(process.execPath, wakeArgs, {
            detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env,
          })
          let out = ''
          child.stdout?.on('data', d => { out += String(d).slice(0, 400) })
          child.stderr?.on('data', d => { out += String(d).slice(0, 400) })
          child.on('error', () => { stats.notifyFailed++ })
          child.on('exit', (code) => {
            if (code !== 0) stats.notifyFailed++
            try {
              appendFileSync(outboxFile.replace(/completions\.jsonl$/, 'notify.log'),
                JSON.stringify({ at: new Date().toISOString(), sessionId: sid, code, out: out.slice(0, 300) }) + '\n')
            } catch { /* fail-open */ }
          })
          child.unref()
        } catch { stats.notifyFailed++ }
      }
    } catch { /* fail-open：绝不影响宿主 */ }
  }, { global: true })

  // 🔴 F1 配套：禁可选链静默——注册失败必须可见
  const toolsSvc = ctx.tools ?? ctx.get?.('tools')
  if (!toolsSvc?.register) {
    process.stderr.write('DSH_OUTBOX_ERROR tools service unavailable; outbox_status NOT registered\n')
  } else toolsSvc.register({
    name: 'outbox_status',
    description: 'Read dsh-outbox stats and file path (read-only). 副脑完成回报通道状态。',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
    async execute() {
      let lines = 0
      try { if (existsSync(outboxFile)) lines = readFileSync(outboxFile, 'utf8').trim().split('\n').filter(Boolean).length } catch { /* ignore */ }
      return { outboxFile, lines, stats: { ...stats } }
    },
  })

  process.stdout.write(`DSH_OUTBOX_ACTIVATED file=${outboxFile} notify=${notify}\n`)
}
