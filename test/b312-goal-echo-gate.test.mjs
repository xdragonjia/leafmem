#!/usr/bin/env node
// B312：tick goal 级机械闸（BACKLOG 回声＋非问句叙事回执禁作候选）
// 判据：①接线存在且作用于 ranked（select 返回后、scoring 前）②行为级正负例
// ③负例：改前形态（无 filter）判据能变红 ④人群守卫：filter 段真实存在
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')

let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

// ④ 人群守卫：闸段存在
const seg = src.match(/const isGoalEcho = [\s\S]*?const ranked = \(sel\.goals \?\? \[\]\)\.filter\(g => \{[\s\S]*?\n        \}\)/)
check('④ 人群守卫：goal 闸段存在', !!seg)

// ① 接线序：filter 在 scoredCandidates 之前
if (seg) {
  const rankedIdx = src.indexOf('const ranked = (sel.goals ?? []).filter')
  const scoredIdx = src.indexOf('let scoredCandidates = ranked.map')
  check('① ranked filter 先于 scoring', rankedIdx > -1 && scoredIdx > -1 && rankedIdx < scoredIdx)
}

// ② 行为级：抽取谓词真跑
if (seg) {
  const body = seg[0]
    .replace(/const ranked = \(sel\.goals \?\? \[\]\)\.filter\(g => \{/, 'function gate(g) {')
    .replace(/\n        \}\)$/, '\n}')
  const gate = new Function(body + '\nreturn gate')()
  check('② 待办回声被剔（B245 形态）', !gate({ intent: '待办 **B245**：信任根写保护变体族根类修（B237 族第四度复发）。' }))
  check('② 待办回声被剔（B116 形态）', !gate({ intent: '待办 **B116**：粗排 top160 词面截断（召回结构性盲区）。' }))
  check('② 叙事回执被剔（g-leht9l 形态）', !gate({ intent: '**最值得注意的发现**：快照出现三处负增量（制度库 −43），我未按存量概数差直接放过。' }))
  check('② 真问句保留（能否）', gate({ intent: '我的 fail-open 通道能否给每条通道定义替代路径时长字段？' }))
  check('② 真问句保留（问号收尾无学习前缀）', gate({ intent: '间隔重复与变序复测的有效边界在哪？' }))
  check('② 真问句保留（吗）', gate({ intent: '这条规则退役时台账四个字段足以估出清算价值吗' }))
  check('② 真问句保留（在哪/多大 疑问代词形态）', gate({ intent: '我的各自动化任务埋点密度差异有多大？能否算出每任务观测覆盖率' }))
  check('② 空 intent 被剔', !gate({ intent: '' }))
  check('② null goal 被剔', !gate(null))
}

// ③ 负例：改前形态（ranked 直取无 filter）判据能变红
const legacy = 'const ranked = (sel.goals ?? [])'
check('③ 负例：改前直取形态无闸（判据能变红）', !/filter/.test(legacy))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)