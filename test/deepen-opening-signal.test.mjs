#!/usr/bin/env node
// isRealOpening 判据测试（2026-12-19 22:4x 根因修：占位 nextOpening 被当成真实深化信号）
// 背景：R1 观察窗终点分析 §7.2 冲突——回声 goal g-zx5b7i 12-19 14:35/15:05 两轮 seat=deepen
// 证伪「回声不触发 deepen」。根因＝deepen 信号三处（hasDeepenSignal / rotation hint / deepenHint）
// 都只判 t.nextOpening 真值，而占位文案 `[待补开口线索]…`（purpose-manager B236 R5 缺口标记）
// 也是非空字符串 → 「没给线索」被当成「有线索」。
// 修＝isRealOpening 一处定义四/五处用；本测试＝负例（占位不算）+ 正例（真线索照常算）+ 回归（旧池）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')
const m = src.match(/export function isRealOpening[\s\S]*?\n}/)
if (!m) { console.log('FAIL isRealOpening 缺失'); process.exit(1) }
const isRealOpening = new Function(m[0].replace('export ', '') + '\nreturn isRealOpening')()

let pass = 0, fail = 0
const check = (name, cond) => { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

const PLACEHOLDER = '[待补开口线索] 本条惦记写入时未给下次开口线索；捡起时先回答它本身提出的问题或确认其是否仍成立。'

// 负例：占位（真实池实证文案）不算真实开口线索
check('占位文案 → false', isRealOpening(PLACEHOLDER) === false)
check('placeholder 截断前缀 → false', isRealOpening('[待补开口线索]') === false)
check('空串 → false', isRealOpening('') === false)
check('纯空白 → false', isRealOpening('   \n ') === false)
check('null → false', isRealOpening(null) === false)
check('undefined → false', isRealOpening(undefined) === false)

// 正例：真实开口线索照常算（保留 B236 深化机制本意）
check('真实手账线索 → true', isRealOpening('手账 learn-4df2e8abef194d4e 推断3与开放问题2') === true)
check('真实下次开口 → true', isRealOpening('下次 R8 考纲修订时先读 learn-c7b7f50dd1101206 开放问题1') === true)
check('含「待补」但非占位前缀 → true（只看结构化标记）', isRealOpening('待补一条口子：先查 L2 边现状') === true)

// 源码级回归：三处消费点都已改用 isRealOpening（防只改一处）
const uses = (src.match(/isRealOpening\(/g) || []).length
check('消费点使用数 ≥5（helper 定义1+调用4处以上）', uses >= 5)
check('hasDeepenSignal 用 isRealOpening', /hasDeepenSignal = \(c\) => deepenHint \|\| thoughts\.some\(t => isRealOpening\(t\.nextOpening\)/.test(src))
check('deepenHint 读取用 isRealOpening', /reason === 'deepen' && isRealOpening\(r\.rotation\.hint\)/.test(src))
check('rotation hint 生成用 isRealOpening', /if \(rel && isRealOpening\(rel\.nextOpening\)\) rotation =/.test(src))

// 反例：修复前写法（t.nextOpening 真值判定）对占位会误判 true——证明判据有分辨力
const oldWay = (o) => !!o
check('旧写法对占位误判 true（负例分辨力）', oldWay(PLACEHOLDER) === true && isRealOpening(PLACEHOLDER) === false)

// 🔴 评审重大-2 修（2026-12-19 23:3x）：跨文件字符串契约钉死——
// isRealOpening 前缀（index.mjs）与占位生成文案（purpose-manager.ts:546）是两处硬编码同一标记，
// 若日后改占位文案（全角括号/换标记词）isRealOpening 会静默 fail-open＝本次事故镜像复发。
// 断言两侧源码都含同一标记，漂移即红。
const PM = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'core', 'purpose-manager.ts')
const pmSrc = fs.readFileSync(PM, 'utf8')
const MARK = '[待补开口线索]'
check('契约：purpose-manager 占位生成含标记', pmSrc.includes(MARK))
// SF1（r18 验收 self_fix）：锚定 isRealOpening 函数体而非整文件 includes——
// index.mjs 注释亦含标记，整文件匹配在「只改判据前缀、注释保留」时假绿（注释影子）。
check('契约：isRealOpening 判据含同一标记（函数体锚定）', m[0].includes(MARK))
check('契约：本测试 PLACEHOLDER 与生成文案前缀一致', PLACEHOLDER.startsWith(MARK))

console.log(`\n${pass}/${pass + fail} PASS` + (fail ? ` (${fail} FAIL)` : ''))
process.exit(fail ? 1 : 0)
