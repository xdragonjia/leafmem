#!/usr/bin/env node
// R1 投递判据缺口修测试（账本 thinking-r1-dedup-20261215）
// 根因层：pendingDeliveryGoals 在途集合＋scoredCandidates 排除/回落
// 读侧层：morning_purpose soul 遍历 atMs 降序（最新优先）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')
const pdg = src.match(/function pendingDeliveryGoals[\s\S]*?\n}/)[0]
// 排除块抽取（scoredCandidates 构造后到 sort 前）
const exStart = src.indexOf('// 🔴 R1 在途排除')
const exEnd = src.indexOf('scoredCandidates.sort', exStart)
const exBlock = src.slice(exStart, exEnd)

const AF = Object.getPrototypeOf(async function () {}).constructor
let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

const td = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-dedup-'))
const deliveryFile = path.join(td, 'soul-delivery.jsonl')
const now = Date.now()
const day = 86400 * 1000

// 载体：g-pending 在途（昨日投递未消费）／g-old 超 7 天窗／g-done 已消费／g-killed 已 KILL／坏行
fs.writeFileSync(deliveryFile, [
  JSON.stringify({ key: 'd1:g-pending', goalId: 'g-pending', atMs: now - day, consumed: false, intent: 'x' }),
  JSON.stringify({ key: 'd0:g-old', goalId: 'g-old', atMs: now - 8 * day, consumed: false, intent: 'x' }),
  JSON.stringify({ key: 'd1:g-done', goalId: 'g-done', atMs: now - day, consumed: true, intent: 'x' }),
  JSON.stringify({ key: 'd1:g-killed', goalId: 'g-killed', atMs: now - day, consumed: true, status: 'killed', intent: 'x' }),
  '{bad json',
].join('\n') + '\n')

const fn = new AF('cfg', 'readFileSync', 'homedir', 'join', pdg + '\nreturn pendingDeliveryGoals(cfg)')
const pdRes = await fn({ deliveryFile }, fs.readFileSync, os.homedir, path.join)
const pending = pdRes.goals

check('P1 在途 goal 入集合', pending.has('g-pending'))
check('P2 超 7 天窗不入', !pending.has('g-old'))
check('P3 已消费不入', !pending.has('g-done'))
check('P4 killed 不入', !pending.has('g-killed'))
check('P5 坏行容错（集合 size=1）', pending.size === 1)

// 文件不存在＝空集合（fail-open）
const pd2 = await fn({ deliveryFile: path.join(td, 'nope.jsonl') }, fs.readFileSync, os.homedir, path.join)
check('P6 文件不存在空集合', pd2.goals.size === 0 && !pd2.readError)
// M1 哨兵：全坏行文件→readError；部分坏行→badLines 计数
const badFile = path.join(td, 'bad.jsonl')
fs.writeFileSync(badFile, '{bad1\n{bad2\n')
const pdBad = await fn({ deliveryFile: badFile }, fs.readFileSync, os.homedir, path.join)
check('P7 全坏行 readError 哨兵', pdBad.readError === true && pdBad.goals.size === 0)
fs.writeFileSync(badFile, JSON.stringify({ key: 'd1:g-p', goalId: 'g-p', atMs: now - day, consumed: false, intent: 'x' }) + '\n{bad\n')
const pdMix = await fn({ deliveryFile: badFile }, fs.readFileSync, os.homedir, path.join)
check('P8 部分坏行 badLines 计数', pdMix.badLines === 1 && pdMix.goals.has('g-p') && !pdMix.readError)
// O3：intent 空条目不计在途（晨间永跳过类）
fs.writeFileSync(badFile, JSON.stringify({ key: 'd1:g-empty', goalId: 'g-empty', atMs: now - day, consumed: false, intent: '' }) + '\n')
const pdEmpty = await fn({ deliveryFile: badFile }, fs.readFileSync, os.homedir, path.join)
check('P9 intent 空不计在途（O3）', !pdEmpty.goals.has('g-empty'))

// 排除块行为（注入 scoredCandidates/pendingDelivery）
// 🔴 B315/B322 复发根治（2026-12-24）：E2 语义翻转——全排除不再回落（原回落致 localThink
// 对在途 goal 每 30min 换域重思，12-23 g-l81hx9 21轮＋12-24 B116 16条两轮实证），
// 改为本轮诚实跳过（候选置空→no_candidate＋deliveryAllPendingSkipped 审计）。
function runExclude(cands, pend) {
  const f = new Function('scoredCandidates', 'pendingDelivery', `
    ${exBlock.replace('const pd = pendingDeliveryGoals(cfg)', '').replace('const pendingDelivery = pd.goals', '')}
    return { scoredCandidates, deliveryPendingExcluded, deliveryAllPendingSkipped }
  `)
  return f(cands, pend)
}
const cands = [{ g: { id: 'g-pending' }, selScore: 0.9 }, { g: { id: 'g-fresh' }, selScore: 0.5 }]
const r1 = runExclude(cands.map(c => ({ ...c })), new Set(['g-pending']))
check('E1 在途候选被排除', r1.scoredCandidates.length === 1 && r1.scoredCandidates[0].g.id === 'g-fresh' && r1.deliveryPendingExcluded === 1)
const r2 = runExclude([{ g: { id: 'g-pending' }, selScore: 0.9 }], new Set(['g-pending']))
check('E2 全排除诚实跳过不回落（B315复发根治）', r2.scoredCandidates.length === 0 && r2.deliveryAllPendingSkipped === true && r2.deliveryPendingExcluded === 1)
// E2b 负例对照：部分排除时不触发跳过标记（有活候选照常选）
check('E2b 部分排除不标跳过', r1.deliveryAllPendingSkipped === false)
const r3 = runExclude(cands.map(c => ({ ...c })), new Set())
check('E3 空集合零影响', r3.scoredCandidates.length === 2 && r3.deliveryPendingExcluded === 0 && !r3.deliveryAllPendingSkipped)
// E4 源码层：旧回落字段不得残留（防消费面双语义）
check('E4 旧 deliveryPendingFallback 字段已全清', !src.includes('deliveryPendingFallback'))

// 读侧层：morning_purpose soul 遍历 atMs 降序（源码断言＋真跑 collect）
const MP = path.join(os.homedir(), '.workbuddy', 'skills', 'daily-retrospective', 'scripts', 'morning_purpose.py')
if (!fs.existsSync(MP)) { console.log('SKIP morning reader tests (skill not on this host)'); console.log(`\n${pass}/${pass} PASS (reader skipped)`); process.exit(fail ? 1 : 0) }
const mpSrc = fs.readFileSync(MP, 'utf8')
check('M1 读侧 per-goal 去重＋FIFO 在位（M2 修）', mpSrc.includes('_by_goal[g] = e') && mpSrc.includes('sorted(_by_goal.values(), key=lambda e: e.get("atMs", 0))'))

// 真跑 collect_materials（隔离 HOME＋SOUL_DELIVERY）验证最新优先
const td2 = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-mp-'))
const dl2 = path.join(td2, 'soul-delivery.jsonl')
// 三条未消费：旧（3天前）/中（2天前）/新（1小时前）——cap2 须取新＋中
fs.writeFileSync(dl2, [
  JSON.stringify({ key: 'd3:g-a', goalId: 'g-a', atMs: now - 3 * day, consumed: false, intent: '旧投递问题：这个机制为什么成立？适用边界与验证判据是什么？', domain: 'learn', materials: [] }),
  // 同 goal 新旧重复对：d2（g-b 旧 2 天前）在前＋d0（g-b 最新 1.5 天前）在后
  // ＝**生产追加序**（O1-new 修：keep-first 变异在此序下烧旧＝原缺陷复发须红；
  // 原夹具新前旧后 keep-first 碰巧绿＝盲区）。去重须按 atMs 留最新非文件序。
  JSON.stringify({ key: 'd2:g-b', goalId: 'g-b', atMs: now - 2 * day, consumed: false, intent: '中投递问题：适用边界是什么？在什么条件下会失效需要重新验证？', domain: 'learn', materials: [] }),
  JSON.stringify({ key: 'd0:g-b', goalId: 'g-b', atMs: now - 1.5 * day, consumed: false, intent: '中投递问题重投：适用边界是什么？新增反例后判据是否仍成立？', domain: 'learn', materials: [] }),
  JSON.stringify({ key: 'd1:g-c', goalId: 'g-c', atMs: now - 3600 * 1000, consumed: false, intent: '新投递问题：验证判据怎么写才可机械判定而不是留给临场判断？', domain: 'learn', materials: [] }),
].join('\n') + '\n')
const py = `
import sys, os, json
os.environ['MORNING_SOUL_DELIVERY'] = ${JSON.stringify(dl2)}
sys.path.insert(0, ${JSON.stringify(path.dirname(MP))})
import morning_purpose as mp
from pathlib import Path
from datetime import datetime
# 隔离：模块级路径常量 patch（禁触生产 state/draft）＋API 依赖 stub
mp.STATE_FILE = Path(${JSON.stringify(td2)}) / 'state.json'
mp.DRAFT_DIR = Path(${JSON.stringify(td2)})
mp.BACKLOG = Path(${JSON.stringify(td2)}) / 'backlog.md'
mp.AUDIT_QUEUE = Path(${JSON.stringify(td2)}) / 'queue.jsonl'
mp.SOUL_DELIVERY = Path(${JSON.stringify(dl2)})
mp.api_key = lambda: 'test-key'
mp.collect_materials = lambda key: []
# select stub：回传 soul 素材形成的 goals（evidence.id 锚 soul:{goalId}）
def _post(path, body, key=None, **kw):
    if path == '/v1/purpose/goals':
        # B258 状态闸依赖：回传活跃 goal 池（g-a/g-b/g-c hypothesis）
        return {'goals': [{'id': g, 'status': 'hypothesis'} for g in ('g-a', 'g-b', 'g-c')]}
    if path == '/v1/purpose/select':
        goals = []
        for m in body.get('materials', []):
            if m.get('source') == 'soul':
                goals.append({'id': m['id'].split(':', 1)[1], 'intent': m['text'], 'owner': 'self',
                              'goalKey': 'k-' + m['id'], 'evidence': [{'id': m['id'], 'text': m['text']}],
                              'confidence': 0.6, 'value': 0.6, 'risk': 0.1, 'urgency': 0.2})
        return {'goals': goals, 'drives': {}}
    return {}
mp.post = _post
# 2026-12-17：本用例此前未传 --force，22:30-08:00 安静时段 stage_draft 直接跳过（打印「安静时段跳过」→ 无草稿）
# ⇒ 凌晨跑 npm test 必红（时点依赖假红）。--force 是脚本既定的测试豁免（只绕安静时段/间隔，每日上限不豁免）。
sys.argv.append('--force')
mp.stage_draft()
drafts = sorted(Path(${JSON.stringify(td2)}).glob('morning-draft-*.json'))
if not drafts:
    print('[]'); sys.exit(0)
d = json.loads(drafts[-1].read_text())
soul_keys = [c.get('soulKey') for c in d.get('candidates', []) if c.get('soulKey')]
print('SOULKEYS=' + json.dumps(soul_keys, ensure_ascii=False))
`
try {
  const out = execFileSync('python3', ['-c', py], { encoding: 'utf8', env: { ...process.env, HOME: td2 } })
  const line = out.split('\n').find(l => l.startsWith('SOULKEYS='))
  const keys = JSON.parse(line.slice('SOULKEYS='.length))
  // M2 修后语义：per-goal 去重（g-b 留最新 d0）＋不同 goal FIFO 升序（g-a 最旧先取）
// cap2＝g-a（d3）＋g-b 最新（d0）；g-c 最新但 FIFO 排后不取；g-b 旧版 d2 被去重不取
check('M2 per-goal 去重＋FIFO（g-a 旧不同 goal 窗内被消费＋g-b 烧最新）',
  keys.includes('d3:g-a') && keys.includes('d0:g-b') && !keys.includes('d2:g-b') && !keys.includes('d1:g-c'))
} catch (e) {
  check('M2 per-goal 去重＋FIFO（真跑）', false)
  console.log('  err:', String(e.stderr || e).slice(0, 300))
}

fs.rmSync(td, { recursive: true, force: true })
fs.rmSync(td2, { recursive: true, force: true })
console.log(`\n${pass}/${pass + fail} PASS`)
process.exit(fail ? 1 : 0)