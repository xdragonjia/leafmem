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
const PENDING_NOTIFY = join(homedir(), '.dsh', 'outbox', 'pending-notify.jsonl')
const NOTIFY_RETRY = join(homedir(), '.workbuddy', 'skills', 'workbuddy-dsh-bridge', 'scripts', 'notify_retry.mjs')

// 🔴 2026-12-19 18:4x 送达补漏（小龙「我要的是彻底解决问题」）：路由已对，但目标会话「忙」时
// wb_wake 返回 session_busy_retry_when_idle（code 3）后**直接丢弃无重试**（当日 10:28:43、
// 10:33:15 实证两条通知就这么丢了——12-19 扫描：41 条近期通知 11 条 busy 丢单）。
// 修＝busy/并发锁这类**瞬时失败**写 pending-notify.jsonl（append-only 队列）并拉起
// notify_retry.mjs（独立进程，30min TTL 内退避重试；成功/永久失败/超时记 notify.log）。
function spawnNotifyRetry() {
  try {
    if (!existsSync(NOTIFY_RETRY)) return
    const c = spawn(process.execPath, [NOTIFY_RETRY], { detached: true, stdio: 'ignore', env: process.env })
    c.unref()
  } catch { /* fail-open */ }
}

// 🔴 2026-12-18 小龙纠正「应该要投递回原发任务的会话呀」：原通知恒走 --active-main（读指针），
// 指针过期/主脑换会话未更新时 → 通知投到旧会话（12-18 12:14 实证 targetId=f6d44149 旧主脑）。
// 修＝**先按「本 DSH 会话承接的委托」定向**：从会话事件里取最后一条 user/message 或
// agent/inbox/spliced 中出现的 dlg_<24hex>（任务书/调度提醒必带 --delegation <id>），
// 读 ~/.dsh/delegations/contracts/<id>.json 的 workbuddy.conversation_id 作 --target；
// 找不到（非委托会话）才回落 --active-main。契约缺失/字段非法一律回落，不阻塞通知。
// 🔴 2026-12-18 16:0x 反击修（小龙「下午几次打开都停在前天会话界面」）：首版无来源过滤＝
//   记忆召回注入块（source.kind=leafbrain-semantic）里出现的历史 dlg 被误当「本会话委托」——
//   14:04/14:09 会话 0be9a066 命中召回里的 dlg_0fc632d7（12-14 旧契约→cf9a7d5e 旧会话）
//   → wb_wake 走 deeplink workbuddy://chat/cf9a7d5e 把 UI 切到前天会话。修＝双重白名单：
//   ①来源过滤：只认真实用户输入（非 leafbrain-semantic/recall 注入块，排除 source.form==='recall'
//     与 kind 含 'semantic'/'recall' 的）；②形态过滤：dlg 必须紧跟 `--delegation`/`--contract`
//     标记（任务书回投命令行形态）或「委托编号：」行，纯文本顺带提及 dlg 不算。
const DLG_RE = /dlg_[0-9a-f]{24}/g
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECALL_MARK = /【LeafBrain 语义层只读参考|【记忆层召回|source\.kind\s*[=:]\s*['"](leafbrain-semantic|leafmem)/

function _textOfEvent(e) {
  try {
    const c = e?.data?.content
    if (Array.isArray(c)) return c.map(x => x?.text || '').join('\n')
    return JSON.stringify(e?.data ?? e)
  } catch { return '' }
}

function _isRecallInjection(e) {
  const src = e?.data?.source || {}
  if (src.form === 'recall') return true
  const k = String(src.kind || '')
  if (/leafbrain-semantic|leafmem|recall/.test(k)) return true
  const t = _textOfEvent(e)
  return RECALL_MARK.test(t) || t.includes('【小虾此刻状态')
}

// 只认「委托指令形态」的 dlg：
// ①--delegation <id> ②--contract <id> ③「委托编号：<id>」
// ④自然中文写法「委托dlg_<id>」「委托编号dlg_<id>」「委托契约 dlg_<id>」（2026-12-19 18:18 实证：
//   c190cf79 收到的建点指令写「核验委托dlg_1766fa…评审完成」，前三形都不中 → 回落主脑指针误投）
// 仍以非召回注入为前置（_isRecallInjection 过滤 recall/semantic 块，防历史提及误命中）。
function _extractDelegationDlg(txt) {
  const pats = [/--delegation\s+(dlg_[0-9a-f]{24})/g, /--contract\s+(dlg_[0-9a-f]{24})/g,
                /委托编号[：:]\s*(dlg_[0-9a-f]{24})/g,
                /委托(?:编号|契约)?\s*[：:]?\s*(dlg_[0-9a-f]{24})/g]
  let hit = null
  for (const re of pats) {
    let m
    while ((m = re.exec(txt)) !== null) hit = m[1]
  }
  return hit
}

function lastDelegationTarget(session) {
  try {
    // 🔴 2026-12-19 19:0x 次序纠偏（小龙「还会不会该发别的会话的发到这里」复查）：
    // 之前 owners 表**先于**轮级 dlg：同一 DSH 会话被多 WB 会话复用时（实证 3c187aa4 被
    // cf9a7d5e＋d8a38024 共用）owners[sid] 只有单值、后发覆盖，会把 A 发起的那一轮通知
    // 投给 B。改回**轮级 dlg 最硬证据优先**（那一条 user/message 就是本轮发起者），
    // owners 仅作会话级兜底且**必须唯一 owner** 才采信（多 owner＝歧义→不猜→回落 active-main）。
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    // ① 轮级 dlg：只扫刚结束这一轮（上个 turn/end 之后 → 本 turn/end 为止）正向第一条
    //    非召回注入的委托 dlg（轮发起者）；轮内无 dlg（定时/裸触发）→ 走 ②
    let E = -1
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i]?.type === 'turn/end') { E = i; break }
    }
    if (E < 0) E = events.length - 1
    let Eprev = -1
    for (let i = E - 1; i >= 0; i--) {
      if (events[i]?.type === 'turn/end') { Eprev = i; break }
    }
    let dlg = null
    for (let i = Eprev + 1; i <= E && !dlg; i++) {
      const e = events[i]
      if (e?.type !== 'user/message' && e?.type !== 'agent/inbox/spliced') continue
      if (_isRecallInjection(e)) continue
      dlg = _extractDelegationDlg(_textOfEvent(e))
    }
    if (dlg) {
      const cpath = join(homedir(), '.dsh', 'delegations', 'contracts', dlg + '.json')
      if (existsSync(cpath)) {
        const c = JSON.parse(readFileSync(cpath, 'utf8'))
        const cid = c?.workbuddy?.conversation_id || ''
        if (UUID_RE.test(cid)) return { dlg, cid, via: 'turn-dlg' }
      }
    }
    // ② 会话级归属（dsh_send 发送成功时登记）：仅**唯一 owner** 时采信；
    //    多 owner（复用会话）＝歧义，不猜（回落 ③ active-main，--no-switch 不抢界面）
    const sid = session?.id
    if (sid) {
      try {
        const of = join(homedir(), '.dsh', 'delegations', 'session-owners.json')
        if (existsSync(of)) {
          const owners = JSON.parse(readFileSync(of, 'utf8'))
          const o = owners[sid]
          if (o) {
            const raw = Array.isArray(o.workbuddy_conversations) && o.workbuddy_conversations.length
              ? o.workbuddy_conversations
              : (o.workbuddy_conversation ? [o.workbuddy_conversation] : [])
            const uniq = [...new Set(raw)].filter(x => UUID_RE.test(x))
            if (uniq.length === 1) return { dlg: null, cid: uniq[0], via: 'session-owners' }
            // uniq>1 → 歧义：不猜；uniq=0 → 无归属：回落
          }
        }
      } catch { /* 表不可读→回落 */ }
    }
    return null
  } catch { return null }
}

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
  // 重启后续送：上次残留的 pending 队列由重试器接管
  try { if (existsSync(PENDING_NOTIFY) && readFileSync(PENDING_NOTIFY, 'utf8').trim()) spawnNotifyRetry() } catch { /* fail-open */ }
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
          // 🔴 2026-12-18 修正（小龙「应该要投递回原发任务的会话」）：**委托会话优先**——
          // 先按本会话承接的委托契约定向（契约 workbuddy.conversation_id 即发起方会话，
          // 不受指针过期影响）；契约不可得才回落 --active-main。显式 config.wbTarget 仍最高优先。
          const explicitTarget = config.wbTarget || ''
          const dlgTarget = explicitTarget ? null : lastDelegationTarget(agent.session)
          // 🔴 2026-12-19 11:2x 防抢界面（小龙「在微信文章会话给 DSH 派任务，怎么突然跳到这个会话」）：
          // 回落 --active-main 是「猜」（按主脑指针），不是用户正在用的会话——这种通知不允许
          // 通过 deep link 把用户从别的会话切走（wb_wake 支持 --no-deeplink：目标不可见时
          // 结构化失败，文件通道仍权威）。只有契约明确的委托目标才允许深链切到发起会话。
          const wakeArgs = explicitTarget
            ? [WB_WAKE, msg, '--send', '--target', explicitTarget]
            : dlgTarget
              ? [WB_WAKE, msg, '--send', '--target', dlgTarget.cid]
              : [WB_WAKE, msg, '--send', '--active-main', '--no-deeplink', '--no-switch']
          const child = spawn(process.execPath, wakeArgs, {
            detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env,
          })
          let out = ''
          child.stdout?.on('data', d => { out += String(d).slice(0, 400) })
          child.stderr?.on('data', d => { out += String(d).slice(0, 400) })
          child.on('error', () => { stats.notifyFailed++ })
          // 🔴 用 close 不用 exit：exit 可能在 stdout 尚未读完时触发（out 为空→busy 判定漏）
          child.on('close', (code) => {
            if (code !== 0) stats.notifyFailed++
            try {
              appendFileSync(outboxFile.replace(/completions\.jsonl$/, 'notify.log'),
                JSON.stringify({ at: new Date().toISOString(), sessionId: sid,
                  route: explicitTarget ? 'config.wbTarget' : (dlgTarget ? 'delegation' : 'active-main'),
                  ...(dlgTarget ? { delegation: dlgTarget.dlg, via: dlgTarget.via || undefined } : {}),
                  code, out: out.slice(0, 300) }) + '\n')
            } catch { /* fail-open */ }
            // 🔴 瞬时失败入重试队列（busy＝目标会话正在跑 turn / 并发锁超时）；永久失败不重试
            if (code !== 0 && /session_busy_retry_when_idle|wake_lock_timeout|queued_not_sent_retry/.test(out)) {
              try {
                appendFileSync(PENDING_NOTIFY, JSON.stringify({
                  at: new Date().toISOString(), sessionId: sid, argv: wakeArgs,
                  route: explicitTarget ? 'config.wbTarget' : (dlgTarget ? 'delegation' : 'active-main'),
                  ...(dlgTarget ? { delegation: dlgTarget.dlg } : {}),
                  attempts: 0, nextAt: Date.now() + 15000, ttlAt: Date.now() + 30 * 60 * 1000,
                }) + '\n', 'utf8')
                spawnNotifyRetry()
              } catch { /* fail-open */ }
            }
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
