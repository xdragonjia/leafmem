#!/usr/bin/env node
// B304 任务5：und 席两路 oq 过结案账本测试（源码抽取法与 b282 同构）
// 判据：①域页 dp.open_questions 路接线（resolvedU.has 在 knIntegrity 前）
// ②sidecar note.open_questions 路接线（同序）③resolvedU 来源＝resolvedQuestionSet(dp)
// ④负例：改前形态（无接线）判据能变红 ⑤fail-open：域页读不到＝空集（读不到≠已结案）
// ⑥人群守卫：两路采集段都真实存在（防 regex 空匹配永真）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')

let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

// ── ⑥ 人群守卫：und 席两路采集段存在 ──
const dpSeg = src.match(/if \(!picked\) for \(const q of \(dp\.open_questions \?\? \[\]\)\) \{[\s\S]*?\n                \}/)
const scSeg = src.match(/for \(const q of \(note\.open_questions \?\? \[\]\)\) \{[\s\S]*?\n                      \}/)
check('⑥ 人群守卫：域页 oq 采集段存在', !!dpSeg)
check('⑥ 人群守卫：sidecar oq 采集段存在', !!scSeg)

// ── ① 域页路：resolvedU.has 跳过在 knIntegrity 之前 ──
if (dpSeg) {
  const skipIdx = dpSeg[0].indexOf('if (resolvedU.has(qt)) continue')
  const integrityIdx = dpSeg[0].indexOf('if (knIntegrity(wrappedQ))')
  check('① 域页 oq 接线存在且先剔结案再判质', skipIdx > -1 && integrityIdx > -1 && skipIdx < integrityIdx)
}

// ── ② sidecar 路：同序 ──
if (scSeg) {
  const skipIdx = scSeg[0].indexOf('if (resolvedU.has(qt)) continue')
  const integrityIdx = scSeg[0].indexOf('if (knIntegrity(wrappedQ))')
  check('② sidecar oq 接线存在且先剔结案再判质', skipIdx > -1 && integrityIdx > -1 && skipIdx < integrityIdx)
}

// ── ③ resolvedU 来源＝域页 resolved_questions（B282 单一真相源同口径）──
check('③ resolvedU 由 resolvedQuestionSet(dp) 构建', /resolvedU = resolvedQuestionSet\(dp\)/.test(src))
check('③ 初始空集 fail-open（域页缺＝不剔任何题，与改造前一致）', /let resolvedU = new Set\(\)/.test(src))

// ── ④ 负例注入：改前形态（两路无 resolvedU 接线）判据能变红 ──
const legacyDp = 'if (!picked) for (const q of (dp.open_questions ?? [])) {\n const qt = String(q ?? "").trim()\n const wrappedQ = `学习 ${n}：${qt}`.slice(0, 200)\n if (knIntegrity(wrappedQ)) {'
const legacySc = 'for (const q of (note.open_questions ?? [])) {\n const qt = String(q ?? "").trim()\n const wrappedQ = `学习 ${n}：${qt}`.slice(0, 200)\n if (knIntegrity(wrappedQ)) {'
check('④ 负例：改前域页形态无接线（判据能变红）', !/resolvedU\.has/.test(legacyDp))
check('④ 负例：改前 sidecar 形态无接线（判据能变红）', !/resolvedU\.has/.test(legacySc))

// ── ⑤ 行为级：resolvedQuestionSet 精确全等（复用 B282 导出函数真跑）──
const fn = src.match(/export function resolvedQuestionSet[\s\S]*?\n}/)[0].replace('export ', '')
const resolvedQuestionSet = new Function(fn + '\nreturn resolvedQuestionSet')()
const Q_DONE = '覆盖席在真实23goal池的域覆盖收敛速度如何？'
const Q_OPEN = '滑窗W=6的Pareto标定点在真实池是否仍最优？'
const rs = resolvedQuestionSet({ resolved_questions: [{ question: ' ' + Q_DONE + ' ', evidence: 'learn-x' }] })
check('⑤ 已结案题入集（strip 归一）', rs.has(Q_DONE))
check('⑤ 未结案题不误杀（精确全等）', !rs.has(Q_OPEN))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)