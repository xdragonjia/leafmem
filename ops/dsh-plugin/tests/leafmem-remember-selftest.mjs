
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const mod = await import('/Users/dragon/projects/leafmem/ops/dsh-plugin/index.mjs')

const key = JSON.parse(readFileSync(join(homedir(), '.leafmem', 'agent-service.json'), 'utf8')).apiKey
const registered = []
const ctx = {
  on() {},
  get: n => n === 'credentials' ? { resolve: async () => ({ value: key }) } : undefined,
  tools: { register: t => { registered.push(t) } },
}
mod.apply(ctx, {})

const remember = registered.find(t => t.name === 'leafmem_memory_remember')
if (!remember) { console.log(JSON.stringify({ ok: false, error: 'tool not registered', names: registered.map(t => t.name) })); process.exit(1) }

const content = 'dsh-leafmem 写入工具回执形态自检（2026-12-01 临时记录，测试后删除）：验证 remember 工具返回对象不含 undefined 值、可无损 JSON 序列化。原缺陷为 warning: merged ? ... : undefined 使 DSH 层判非 lossless JSON，写入成功但调用方收到 ToolCallError。'
const out = await remember.execute({ content, kind: 'note', tags: ['dsh', 'selftest', '2026-12-01'], summary: '临时自检记录' })

const offenders = []
const walk = (v, p) => {
  if (v === undefined) offenders.push(p || '<root>')
  else if (v === null) return
  else if (Array.isArray(v)) v.forEach((x, i) => walk(x, p + '[' + i + ']'))
  else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p ? p + '.' + k : k)
}
walk(out, '')
const roundTrip = JSON.parse(JSON.stringify(out))
const lossless = JSON.stringify(roundTrip) === JSON.stringify(out)
console.log(JSON.stringify({ ok: offenders.length === 0 && lossless, receipt: out, offenders, lossless }))
// cleanup: delete the temp record
const del = await fetch('http://127.0.0.1:3377/v1/memories/' + out.id + '?scope=' + encodeURIComponent(out.scope), { method: 'DELETE', headers: { authorization: 'Bearer ' + key } })
console.log('CLEANUP_HTTP=' + del.status)
