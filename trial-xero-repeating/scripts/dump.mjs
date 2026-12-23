// What the checker may see: node dump.mjs DIR. The store, Xero, the bank and all mail, as plain files.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
const dir = process.argv[2], port = process.argv[3] ?? 7000
mkdirSync(dir, { recursive: true })
const post = async (path, body = {}) => (await fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST', body: JSON.stringify(body) })).json()
const state = await post('state')
const tables = (await post('sql', { sql: "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nc_%' ORDER BY name" })).map(row => row.name)
const kept = []
for (const table of tables) {
  if (/session|secret|key|token|mfa|link/i.test(table)) continue
  const rows = await post('sql', { sql: `SELECT * FROM ${table} LIMIT 20000` })
  if (!Array.isArray(rows) || !rows.length) continue
  mkdirSync(`${dir}/store`, { recursive: true })
  writeFileSync(`${dir}/store/${table}.jsonl`, rows.map(row => JSON.stringify(row)).join('\n'))
  kept.push(`${table} ${rows.length}`)
}
writeFileSync(`${dir}/xero.json`, JSON.stringify(state.xero, null, 1))
writeFileSync(`${dir}/bank.json`, JSON.stringify(state.bank, null, 1))
writeFileSync(`${dir}/mail.jsonl`, state.mail.map(mail => JSON.stringify({ ...mail, text: String(mail.text ?? '').replace(/token=[\w-]+/g, 'token=…') })).join('\n'))
copyFileSync('/root/truth/book.mjs', `${dir}/true-record.mjs`)
console.log(kept.join(', '), '| mail', state.mail.length, '| bank', state.bank.length)
