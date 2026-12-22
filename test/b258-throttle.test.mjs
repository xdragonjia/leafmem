#!/usr/bin/env node
// B258 投递节流闸测试（账本 b258-delivery-throttle-20261216，评审 dlg_42326220 M3 入仓）
// 修②纯函数 deliveryThrottleDecision＋tick 节流块（源码抽取法，与 r1-dedup.test.mjs 同构）
// 判据 5/6/7/10＋人群守卫（M3：条目须过 pd 过滤，前置断言 N_pending==14）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')
const pdg = src.match(/function pendingDeliveryGoals[\s\S]*?\n}/)[0]
const ttd = src.match(/function deliveryThrottleDecision[\s\S]*?\n}/)[0]
// tick 节流块抽取（B258 修②注释起至 else 分支闭合；剥外层 disabled-else 的一个闭合括号）
// 🔴 B320 tick 一体化后：锚点改用 B320 注释（writeTickTrace 前现在隔着 localThink 块，
// 原 lastIndexOf('}') 会切进 localThink 块内部致 SyntaxError）——直接切到 B320 块前。
const thStart = src.indexOf('// 🔴 B258 修②')
const thAnchor = src.indexOf('// 🔴 B320 tick 一体化：选题后本地模型接地短思考', thStart)
const thEnd = thAnchor > -1 ? thAnchor : src.indexOf('if (!writeTickTrace(cfg, record))', thStart)
const outer2 = src.lastIndexOf('}', thEnd - 1)      // if(sel.selected) 闭合
const outer1 = src.lastIndexOf('}', outer2 - 1)        // disabled-else 闭合（须剥）
const thBlock = src.slice(thStart, outer1).trimEnd()

const AF = Object.getPrototypeOf(async function () {}).constructor
let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

const td = fs.mkdtempSync(path.join(os.tmpdir(), 'b258-throttle-'))
const deliveryFile = path.join(td, 'soul-delivery.jsonl')
const now = Date.now()
const day = 86400 * 1000

// 纯函数真跑
const decide = new Function('pd', 'cfg', ttd + '\nreturn deliveryThrottleDecision(pd, cfg)')
const mkPd = (n) => ({ goals: new Set(Array.from({ length: n }, (_, i) => `g-${i}`)) })

// 判据6：N<14 正常投递（默认cap14）
check('判据6 N=13 不节流', decide(mkPd(13), {}).throttle === false)
check('判据6 N=0 不节流', decide(mkPd(0), {}).throttle === false)
// 判据5：N>=14 节流
check('判据5 N=14 节流（临界）', decide(mkPd(14), {}).throttle === true)
check('判据5 N=15 节流', decide(mkPd(15), {}).throttle === true)
// 判据10：cap=Infinity 回滚
check('判据10 cap=Infinity N=14 不节流', decide(mkPd(14), { deliveryBacklogCap: Infinity }).throttle === false)
// 自定义cap
check('自定义cap=5 N=5 节流', decide(mkPd(5), { deliveryBacklogCap: 5 }).throttle === true)
// pd缺省防御
check('pd undefined → n=0 不节流', decide(undefined, {}).throttle === false)

// pd 过滤口径＋人群守卫（M3：14 条须过 pd 过滤 intent非空/7天窗内/未consumed/未killed/goalId非空）
const entries = []
for (let i = 0; i < 14; i++) {
  entries.push(JSON.stringify({ key: `d1:g-${i}`, goalId: `g-${i}`, atMs: now - day, consumed: false, intent: '有效问题：这个机制为什么成立？' }))
}
// 干扰条：超窗/已消费/killed/intent空/goalId空——须不计入
entries.push(JSON.stringify({ key: 'd0:g-old', goalId: 'g-old', atMs: now - 8 * day, consumed: false, intent: 'x' }))
entries.push(JSON.stringify({ key: 'd1:g-done', goalId: 'g-done', atMs: now - day, consumed: true, intent: 'x' }))
entries.push(JSON.stringify({ key: 'd1:g-killed', goalId: 'g-killed', atMs: now - day, consumed: true, status: 'killed', intent: 'x' }))
entries.push(JSON.stringify({ key: 'd1:g-empty', goalId: 'g-empty', atMs: now - day, consumed: false, intent: '' }))
fs.writeFileSync(deliveryFile, entries.join('\n') + '\n')
const pdFn = new AF('cfg', 'readFileSync', 'homedir', 'join', pdg + '\nreturn pendingDeliveryGoals(cfg)')
const pdRes = await pdFn({ deliveryFile }, fs.readFileSync, os.homedir, path.join)
check('人群守卫 N_pending==14（干扰条不计入）', pdRes.goals.size === 14)
check('判据5 pd口径 N=14 节流', decide(pdRes, {}).throttle === true)

// 判据5/7：tick 节流块真跑（AsyncFunction eval，writeDelivery stub 计数）
const linesBefore = fs.readFileSync(deliveryFile, 'utf8').split('\n').filter(Boolean).length
let wdCalls = 0
const record = {}
const stats = {}
const tickCtx = {
  pd: pdRes, cfg: { deliveryFile }, record, stats,
  writeDelivery: () => { wdCalls++; return { ok: true, reason: 'delivered' } },
  sel: { selected: { id: 'g-new', intent: '新问题' } }, startedAt: now, materialMeta: [],
}
// 块内引用：pd/cfg/record/stats/writeDelivery/sel/startedAt/materialMeta
const tickFn = new Function('pd', 'cfg', 'record', 'stats', 'writeDelivery', 'sel', 'startedAt', 'materialMeta',
  'const deliveryThrottleDecision = ' + ttd.replace('function deliveryThrottleDecision', 'function') + '\n' +
  thBlock.replace('// 🔴 B258 修②', '//'))
// thBlock 是 if(sel.selected){...} 外层——直接 eval
tickFn(tickCtx.pd, tickCtx.cfg, record, stats, tickCtx.writeDelivery, tickCtx.sel, now, [])
check('判据5 节流轮 deliveryReason=backlog_throttled', record.deliveryReason === 'backlog_throttled')
check('判据5 节流轮 deliveryBacklog=14 可审计', record.deliveryBacklog === 14)
check('判据5 节流轮 writeDelivery 零调用', wdCalls === 0)
const linesAfter = fs.readFileSync(deliveryFile, 'utf8').split('\n').filter(Boolean).length
check('判据5 节流轮文件行数不变', linesBefore === linesAfter)

// 判据6/7：N=13 正常投递＋思考不跳（record 仍有 selected 上下文）
const pd13 = { goals: new Set(Array.from({ length: 13 }, (_, i) => `g-${i}`)) }
const record2 = {}
tickFn(pd13, { deliveryFile }, record2, {}, tickCtx.writeDelivery, tickCtx.sel, now, [])
check('判据6 N=13 writeDelivery 真调用', wdCalls === 1)
check('判据6 N=13 deliveryReason=delivered', record2.deliveryReason === 'delivered')
check('判据7 节流不跳思考（selected 仍在上下文，trace 由外层写）', tickCtx.sel.selected.id === 'g-new')

// 判据10：cap=Infinity tick 真跑
const record3 = {}
tickFn(pdRes, { deliveryFile, deliveryBacklogCap: Infinity }, record3, {}, tickCtx.writeDelivery, tickCtx.sel, now, [])
check('判据10 cap=Infinity N=14 仍投递', wdCalls === 2 && record3.deliveryReason === 'delivered')


// ── B258 F2（实施复审 dlg_f784ea8a）：pd 收缩跨语言合成（py 烧→node pd，接缝守卫）──
// 终态 goal 烧后 pd 集合须收缩＋节流翻转（M1 算术回归：per-key 烧则 N 卡 cap 不翻转）
// 🔴 2026-12-17 CI 红修复：本段依赖宿主技能脚本 morning_purpose.py（不在仓库内）；CI 宿主无该技能
// ⇒ 与 r1-dedup.test.mjs 同口径：无技能宿主显式 SKIP（打印 SKIP 行，不静默通过）
const MP_PY = path.join(os.homedir(), '.workbuddy', 'skills', 'daily-retrospective', 'scripts', 'morning_purpose.py')
if (!fs.existsSync(MP_PY)) {
  console.log('SKIP F2 pd-shrink cross-language test (morning_purpose skill not on this host)')
} else {
  const tdX = fs.mkdtempSync(path.join(os.tmpdir(), 'b258-pd-shrink-'))
  const dlX = path.join(tdX, 'soul-delivery.jsonl')
  const entriesX = []
  // 4 goal：g-dead 终态×跨日 3 条＋3 活跃（cap=4 临界）
  for (let i = 0; i < 3; i++) entriesX.push({ key: `d${i}:g-dead`, goalId: 'g-dead', atMs: now - i * day, consumed: false, intent: '死goal问题：机制为什么成立？' })
  for (const g of ['g-a', 'g-b', 'g-c']) entriesX.push({ key: `d0:${g}`, goalId: g, atMs: now, consumed: false, intent: '活goal问题：适用边界与验证判据是什么？' })
  fs.writeFileSync(dlX, entriesX.map(e => JSON.stringify(e)).join('\n') + '\n')
  const pdX1 = await pdFn({ deliveryFile: dlX }, fs.readFileSync, os.homedir, path.join)
  check('F2 前置 N=4（人群守卫）', pdX1.goals.size === 4)
  check('F2 前置 cap=4 节流', decide(pdX1, { deliveryBacklogCap: 4 }).throttle === true)
  // py 烧 g-dead 全部跨日条（_mark_soul_keys_killed 正式通道）
  const pyScript = `
import sys, json
sys.path.insert(0, ${JSON.stringify(path.join(os.homedir(), '.workbuddy', 'skills', 'daily-retrospective', 'scripts'))})
import morning_purpose as mp
from pathlib import Path
mp.SOUL_DELIVERY = Path(${JSON.stringify(dlX)})
keys = [json.loads(l)['key'] for l in mp.SOUL_DELIVERY.read_text().splitlines() if l.strip() and json.loads(l).get('goalId') == 'g-dead']
mp._mark_soul_keys_killed(keys, status='killed', kill_reason='goal_terminal')
print('BURNED=' + str(len(keys)))
`
  const { execFileSync } = await import('node:child_process')
  const outX = execFileSync('python3', ['-c', pyScript], { encoding: 'utf8' })
  check('F2 py 烧 3 条', outX.includes('BURNED=3'))
  const pdX2 = await pdFn({ deliveryFile: dlX }, fs.readFileSync, os.homedir, path.join)
  check('F2 烧后 pd 收缩 4→3', pdX2.goals.size === 3 && !pdX2.goals.has('g-dead'))
  check('F2 烧后节流翻转 false（M1 算术回归）', decide(pdX2, { deliveryBacklogCap: 4 }).throttle === false)
  fs.rmSync(tdX, { recursive: true, force: true })
}

fs.rmSync(td, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} PASS`)
process.exit(fail === 0 ? 0 : 1)