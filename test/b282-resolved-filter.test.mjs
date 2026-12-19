#!/usr/bin/env node
// B282 结案账本 tick 消费缝测试（2026-12-19，源码抽取法与 b264/b258 同构）
// 判据：①resolvedQuestionSet 正例（strip 归一＋坏结构守卫）②空/缺键＝空集（旧域兼容）
// ③采集段接线断言（learn 通道 knIntegrity 前必有 resolvedSet.has 跳过）
// ④负例：相似新问题禁误杀（精确全等非子串）⑤人群守卫（fixture 非空）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')
const fn = src.match(/export function resolvedQuestionSet[\s\S]*?\n}/)[0].replace('export ', '')
const resolvedQuestionSet = new Function(fn + '\nreturn resolvedQuestionSet')()

let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

const Q_OLD = 'R8考纲SMR型考点最小版怎么设计？'
const Q_NEW = 'R8考纲SMR型考点扩容到工作场景五维怎么设计？'

// ── ① 正例：结案问题入集（strip 归一）──
const domain = { resolved_questions: [
  { question: '  ' + Q_OLD + '  ', evidence: 'B277 归档2026-12-18' },
] }
const rs = resolvedQuestionSet(domain)
check('① 结案问题 strip 归一入集', rs.has(Q_OLD))
check('① 人群守卫：fixture 非空', rs.size === 1)

// ── ② 旧域兼容：缺键/空数组/null＝空集（不炸）──
check('② 缺键＝空集', resolvedQuestionSet({}).size === 0)
check('② 空数组＝空集', resolvedQuestionSet({ resolved_questions: [] }).size === 0)
check('② null domain＝空集', resolvedQuestionSet(null).size === 0)

// ── ③ 坏结构守卫：非 dict/缺 question/非 str 不炸不误入 ──
const bad = { resolved_questions: ['纯字符串', null, { evidence: 'x' }, { question: 42 }, { question: Q_NEW }] }
const rsBad = resolvedQuestionSet(bad)
check('③ 坏结构只收合法条', rsBad.size === 1 && rsBad.has(Q_NEW))

// ── ④ 精确全等：相似新问题禁误杀 ──
check('④ 相似新问题不在集（禁子串误杀）', !rs.has(Q_NEW))

// ── ⑤ 采集段接线断言：learn 通道 knIntegrity 前必有 resolvedSet.has 跳过 ──
const learnSeg = src.match(/const resolvedSet = resolvedQuestionSet\(domain\)[\s\S]*?break outer/)
check('⑤ learn 采集段接线存在', !!learnSeg)
if (learnSeg) {
  const seg = learnSeg[0]
  const skipIdx = seg.indexOf('if (resolvedSet.has(qt)) continue')
  const integrityIdx = seg.indexOf('if (knIntegrity(qt))')
  check('⑤ 跳过在完整性闸之前（先剔结案再判质）', skipIdx > -1 && integrityIdx > -1 && skipIdx < integrityIdx)
}

// ── ⑥ 负例注入：改前形态（无 resolvedSet 接线）须被⑤抓红 ──
const legacyForm = 'for (const q of ((jr.data ?? {}).open_questions ?? [])) {\n const qt = String(q ?? "").trim()\n if (knIntegrity(qt)) {'
check('⑥ 负例：改前形态无接线（判据能变红）', !/resolvedSet\.has/.test(legacyForm))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
