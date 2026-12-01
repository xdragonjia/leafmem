
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const mod = await import('/Users/dragon/projects/leafmem/ops/dsh-plugin/index.mjs')
const cfg = JSON.parse(readFileSync(join(homedir(), '.leafmem', 'agent-service.json'), 'utf8'))
const key = cfg.apiKey
const base = 'http://' + (cfg.host || '127.0.0.1') + ':' + (cfg.port || 3377)
const registered = []
const ctx = { on() {}, get: n => n === 'credentials' ? { resolve: async () => ({ value: key }) } : undefined, tools: { register: t => registered.push(t) } }
mod.apply(ctx, {})
const remember = registered.find(t => t.name === 'leafmem_memory_remember')
const update = registered.find(t => t.name === 'leafmem_memory_update')
const walk = (v, p, acc) => { if (v === undefined) acc.push(p); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p ? p + '.' + k : k, acc) }
const check = o => { const acc = []; walk(o, '', acc); return { ok: acc.length === 0, offenders: acc } }

const created = await remember.execute({ content: 'dsh-leafmem update 工具验收临时记录（2026-12-01，测试后删除）：用于验证 update 工具返回 {id, scope, updatedAt, createdAt} 且可无损 JSON 序列化。', kind: 'note', tags: ['dsh', 'selftest', '2026-12-01'], summary: '临时 update 验收' })
const upd = await update.execute({ id: created.id, content: 'dsh-leafmem update 工具验收临时记录（2026-12-01 已编辑，测试后删除）：验证 update 返回 {id, scope, updatedAt, createdAt}，可无损 JSON 序列化，且不触发 remember 的合并语义。', summary: '临时 update 验收（已编辑）' })
const c1 = check(created), c2 = check(upd)
const del = await fetch(base + '/v1/memories/' + created.id + '?scope=' + encodeURIComponent(created.scope), { method: 'DELETE', headers: { authorization: 'Bearer ' + key } })
const gone = await fetch(base + '/v1/memories/' + created.id + '?scope=' + encodeURIComponent(created.scope), { headers: { authorization: 'Bearer ' + key } })
console.log(JSON.stringify({ remember: created, rememberCheck: c1, update: upd, updateCheck: c2, deleteHttp: del.status, afterDeleteGet: gone.status }, null, 1))
