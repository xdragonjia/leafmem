#!/usr/bin/env node
// B264 tick 选材质量闸测试（账本 b264-material-quality-20261217；源码抽取法与 b258 同构）
// 判据＝设计§五：闸①回执排除/疑问放行 闸②年龄＋闭环降权 闸③BACKLOG回声；人群守卫＋真实池dry-run
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'dsh-soul', 'index.mjs')
const src = fs.readFileSync(SRC, 'utf8')
const ftt = src.match(/export function filterThoughtsForTick[\s\S]*?\n}/)[0].replace('export ', '')
const icl = src.match(/export function isClosedLesson[\s\S]*?\n}/)[0].replace('export ', '')
const filterThoughtsForTick = new Function(ftt + '\nreturn filterThoughtsForTick')()
const isClosedLesson = new Function(icl + '\nreturn isClosedLesson')()

let pass = 0, fail = 0
function check(name, cond) { if (cond) { pass++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

const now = Date.now()
const day = 86400 * 1000
const mk = (id, motivation, text, ageDays, hits = 1) => ({ id, motivation, text, createdAt: now - ageDays * day, hits })

// ── 闸① promise 回执排除（真实池 top6 形态，12-17 取证原句）──
const receipts = [
  mk('t1', 'promise', '下一步不变：评审回报（wb_wake 唤醒）→ READY 实施补丁 → J1-J10 验收 → 回执。', 3.7, 10),
  mk('t2', 'promise', '下一步：追问回报（wb_wake 唤醒）→ PASS 则账本 close（闸自然放行）。', 3.7, 9),
  mk('t3', 'promise', '**下一步安排**（BACKLOG 活项，owner 小虾）：明晨回读。', 2.0, 4),
]
const kept1 = filterThoughtsForTick(receipts, now)
check('闸① 三条真实回执形态全排除', kept1.length === 0)

// 疑问语气放行（B259 同构负例）
const questions = [
  mk('q1', 'promise', '要不要等 canary 跑完再裁 decay？下周复盘时定。', 1),
  mk('q2', 'question', '接下来等复审完成后，门禁判据要不要补消费侧验证？', 1),
]
check('闸① 疑问语气 promise/question 放行', filterThoughtsForTick(questions, now).length === 2)

// 真承诺非回执（无流程词）放行
const truePromise = [mk('p1', 'promise', '答应小龙下周把巡察文档库的分类规则整理成一页纸给他。', 1)]
check('闸① 真承诺（无流程词）放行', filterThoughtsForTick(truePromise, now).length === 1)

// ── 闸② 年龄闸 ──
const aged = [
  mk('a1', 'thought', '我突然想到一个改进点：晨间回合应该加战略对齐素材。', 8),
  mk('a2', 'thought', '本机的门禁与自动化中存在哪些到期自动放行通道，值得逐条查清。', 6),
  { id: 'a3', motivation: 'thought', text: '无时间戳的惦记条目保守不入素材池。', hits: 3 },
]
const kept2 = filterThoughtsForTick(aged, now)
check('闸② >7天排除＋无时间戳排除＋7天内保留', kept2.length === 1 && kept2[0].id === 'a2')

// ── 闸③ BACKLOG 回声 ──
const echoes = [
  mk('b1', 'promise', '待办 **B246**：Graphiti 时序层两项一次性裁定接力。', 1),
  mk('b2', 'promise', '待办 **B123**：十步方法论过程账本门禁真实运行观察。', 1),
]
check('闸③ BACKLOG 登记行回声排除', filterThoughtsForTick(echoes, now).length === 0)

// ── 排序：新鲜优先非热度 ──
const mix = [
  mk('old-hot', 'thought', '陈旧的巡检发现：连接度不等于因果这个原则值得再想想边界。', 5, 10),
  mk('new-cold', 'thought', '刚冒出的念头：fail-open 通道能否定义替代路径时长字段。', 0.5, 1),
]
const kept3 = filterThoughtsForTick(mix, now)
check('排序 createdAt 降序（新鲜优先于热度）', kept3[0].id === 'new-cold')

// ── 闸② isClosedLesson ──
check('闭环判定 f4df091d 原句（二跑全绿）', isClosedLesson('CI runner 里跑 shell 脚本必须用 bash——审计脚本改 bash 执行后二跑全绿') === true)
check('闭环判定 已修正', isClosedLesson('报告位置错误已修正，按 CLASSIFICATION_RULES.md 放入技能分析目录') === true)
check('开放问题不误判（待补）', isClosedLesson('该判据已固化但消费侧验证待补，须观察') === false)
check('开放问题不误判（纯开放）', isClosedLesson('为什么变异测试能发现断言弱点？如何设计变异算子？') === false)
check('无完成态标记不判闭环', isClosedLesson('这个门禁判据回头要补，下次记得验证消费侧。') === false)

// ── 降权语义（×0.3 后开放性教训上位）──
const scored = [
  { id: 'closed', content: '脚本改 bash 执行后二跑全绿', score: 0.9, ts: 1 },
  { id: 'open', content: '为什么披露制度差异会被误读成行为差异？', score: 0.5, ts: 2 },
]
const rescored = scored.map(r => isClosedLesson(r.content) ? { ...r, score: r.score * 0.3 } : r).sort((a, b) => b.score - a.score)
check('降权后开放问题上位 top1', rescored[0].id === 'open')

// ── 人群守卫＋空输入 ──
check('空输入返回空数组（不抛）', Array.isArray(filterThoughtsForTick([], now)) && filterThoughtsForTick([], now).length === 0)
check('null 输入返回空数组', filterThoughtsForTick(null, now).length === 0)
const allBad = filterThoughtsForTick([...receipts, ...echoes], now)
check('全滤空＝返回空（消费侧诚实为空，禁硬凑）', allBad.length === 0)

// ── 真实池 dry-run（存在才跑；CI 无池跳过并声明）──
const poolFile = path.join(process.env.HOME ?? '', '.leafmem', 'agent-service.json')
if (fs.existsSync(poolFile)) {
  try {
    const key = JSON.parse(fs.readFileSync(poolFile, 'utf8')).apiKey
    const res = await fetch('http://127.0.0.1:3377/v1/purpose/thoughts', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ scope: 'agent:workbuddy' }), signal: AbortSignal.timeout(8000),
    })
    const pool = (await res.json()).thoughts ?? []
    check('人群守卫：真实池 >50 条', pool.length > 50)
    const filtered = filterThoughtsForTick(pool, now)
    check('真实池滤后非空（禁全灭）', filtered.length > 0)
    const top6 = filtered.slice(0, 6)
    const receiptInTop = top6.filter(t => t.motivation === 'promise' && /(下一步|回报|wb_wake|账本|PASS|READY)/.test(t.text) && !/(吗|要不要|是否|[？?])/.test(t.text))
    check('真实池 top6 无 promise 回执（修前前6全是）', receiptInTop.length === 0)
    console.log(`INFO 真实池 ${pool.length} → 滤后 ${filtered.length}；top6 motivations: ${top6.map(t => t.motivation).join(',')}`)
  } catch (e) { console.log('SKIP 真实池 dry-run（服务不可达）:', String(e).slice(0, 80)) }
} else { console.log('SKIP 真实池 dry-run（无 agent-service.json，CI 环境）') }

console.log(`\n${pass}/${pass + fail} PASS` + (fail ? ` (${fail} FAIL)` : ''))
process.exit(fail ? 1 : 0)
