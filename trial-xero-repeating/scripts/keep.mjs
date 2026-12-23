// Keeps the played company as one compressed text file, without keys, sign-ins or link tokens: node keep.mjs FILE [CONTROL_PORT]
import { writeFileSync } from 'node:fs'
import { brotliCompressSync, constants } from 'node:zlib'
const [file, port = 7000] = process.argv.slice(2)
const post = async (path, body = {}) => (await fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST', body: JSON.stringify(body) })).json()
// Left out: what holds a key or a sign-in, and run logs that nothing reads back.
const LEFT_OUT = /mfa|session|sign_in|agent_keys|_authority$|privacy|guard|job_dispatches|job_executions|automation_preview|assurance_runs/
const KEPT_ANYWAY = /billing_notice_authority/
const tables = {}
for (const { name } of await post('sql', { sql: "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nc_%' ORDER BY name" })) {
  if (LEFT_OUT.test(name) && !KEPT_ANYWAY.test(name)) continue
  const rows = await post('sql', { sql: `SELECT * FROM ${name}` })
  if (Array.isArray(rows) && rows.length) tables[name] = { columns: Object.keys(rows[0]), rows: rows.map(row => Object.values(row)) }
}
const clean = text => text.replace(/([?&#]?(?:token|key|t)=)[\w.~-]{16,}/g, '$1left-out').replace(/(\/(?:pay|portal|i|view|bill)\/)[\w.~-]{24,}/g, '$1left-out')
const { state, now } = await post('keep')
const text = clean(JSON.stringify({ now, state, tables }))
writeFileSync(file, brotliCompressSync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: text.length } }).toString('base64').replace(/(.{120})/g, '$1\n') + '\n')
console.log(Object.entries(tables).map(([name, t]) => `${name} ${JSON.stringify(t.rows).length}`).sort((a, b) => b.split(' ')[1] - a.split(' ')[1]).slice(0, 12).join(', '), '| raw', text.length)
