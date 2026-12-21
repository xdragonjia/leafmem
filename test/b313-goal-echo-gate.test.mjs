#!/usr/bin/env node
// B313：tick goal 级机械闸（BACKLOG 回声＋非问句叙事回执禁作候选）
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

// ② 行为级：抽取谓词真跑（正判据版）
let gate = null
if (seg) {
  const body = seg[0]
    .replace(/const ranked = \(sel\.goals \?\? \[\]\)\.filter\(g => \{/, 'function gate(g) {')
    .replace(/\n        \}\)$/, '\n}')
  gate = new Function(body + '\nreturn gate')()
  check('② 待办回声被剔（B245 形态）', !gate({ intent: '待办 **B245**：信任根写保护变体族根类修。' }))
  check('② 流程回执被剔（下一步安排+等回报）', !gate({ intent: '下一步安排：等评审回报后补账本，验收 PASS 即 close。' }))
  check('② 机器词回执被剔', !gate({ intent: '验收 PASS，close 本项。' }))
  // 🔴 M2 回归：fix/audit 通道不得饿死（B304 明文保留发卡）
  check('② M2 指令型 fix 保留', gate({ intent: '请把门禁复核机制每条标注到达时间，并机械筛出晚于处置窗口的条目' }))
  check('② M1 陈述式真待办保留（g-5uw1i8 生产形态）', gate({ intent: '**但取证发现一个缺口**：周裁定条款没写「merge 前备份＋renames 映射落盘」——下周自动化跑未必记得。' }))
  check('② 真问句保留（能否）', gate({ intent: '我的 fail-open 通道能否给每条通道定义替代路径时长字段？' }))
  check('② 真问句保留（由谁…还是…选择问）', gate({ intent: '门禁语境下「恢复事件」由谁判定——下轮全绿、还是连续 N 次全绿。' }))
  // 🔴 N-M1 回归：词界＋好奇豁免（close⊂fail-closed 子串 bug 与机器词硬杀）
  check('② N-M1 fail-closed 不被 close 子串误杀（g-l81hx9 生产形态）', gate({ intent: '我的 fail-open 通道能否给每条通道定义替代路径时长字段，把它作为强制 fail-closed 的举证推翻条件？' }))
  check('② N-M1 机器词＋好奇标记放行（g-29et5e 生产形态）', gate({ intent: '帮我确认一下：BACKLOG.md 里有没有 B777 这个待办？' }))
  check('② N-M1 机器词无好奇仍剔', !gate({ intent: '验收 PASS，close 本项。' }))
  // 两侧同源：py 有而 node 首版漏搬的判据
  check('② 同源 A2 等待结构剔', !gate({ intent: '要不要现在销项？下一步等评审回报' }))
  check('② 同源 明日步骤头剔', !gate({ intent: '明日把补丁交付给主脑，然后收工' }))
  check('② 空 intent 被剔', !gate({ intent: '' }))
  check('② null goal 被剔', !gate(null))
}

// ③ 负例（S3 修：原为字符串重言式）——真跑「改前形态」函数，证明它放行本应被剔的回执
const legacyGate = (g) => {
  const it = String(g?.intent ?? '').trim()
  const isEcho = /^待办\s*\*\*B\d+/.test(it)
  const hasQ = /[？?]|吗|是否|能否|如何|为什么/.test(it)
  if (isEcho) return false
  if (!hasQ) return false
  return true
}
check('③ 负例：改前否定式闸饿死指令型 fix（现判据已修）',
  !legacyGate({ intent: '请把门禁复核机制每条标注到达时间' }) && gate && gate({ intent: '请把门禁复核机制每条标注到达时间' }))
check('③ 负例：改前闸误杀陈述式真待办（现判据已修）',
  !legacyGate({ intent: '**但取证发现一个缺口**：周裁定条款没写「merge 前备份」——下周未必记得。' })
  && gate && gate({ intent: '**但取证发现一个缺口**：周裁定条款没写「merge 前备份」——下周未必记得。' }))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)