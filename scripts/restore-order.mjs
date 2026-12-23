// Put a database export in an order an empty database takes. Cloudflare writes
// each table followed by its rows, and D1 refuses a row whose table refers to
// one that does not exist yet. The copy creates every table first, then holds
// the rows, then the indexes and triggers. No statement is changed.
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const MOST = 100_000 // bytes D1 takes in one statement

/** Whole statements, reading quotes and comments as SQLite does. */
function statements(sql) {
  const found = [], token = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|--[^\n]*|\/\*[\s\S]*?\*\/|;/g
  let start = 0
  for (const match of sql.matchAll(token)) if (match[0] === ';') {
    found.push(sql.slice(start, match.index + 1).trim())
    start = match.index + 1
  }
  if (sql.slice(start).trim()) throw new Error('The export ends in the middle of a statement. Take it again.')
  return found
}

export function restoreOrder(sql) {
  // Triggers hold semicolons of their own and stand after the last row.
  const last = sql.search(/^CREATE (?:UNIQUE INDEX|INDEX|TRIGGER|VIEW)\b/m), end = last < 0 ? sql.length : last
  if (/^CREATE TABLE\b/m.test(sql.slice(end))) throw new Error('A table stands after the first index or trigger. This file was not changed.')
  const all = statements(sql.slice(0, end)), pragmas = all.filter(s => /^PRAGMA\b/.test(s)), tables = all.filter(s => /^CREATE TABLE\b/.test(s))
  const rows = all.filter(s => !pragmas.includes(s) && !tables.includes(s))
  if (!tables.length) throw new Error('This file creates no table. Give the file that wrangler d1 export wrote.')
  const long = rows.filter(s => Buffer.byteLength(s) > MOST).map(s => s.slice(0, 80).split(' (')[0])
  return { sql: [...pragmas, ...tables, ...rows].join('\n') + '\n' + sql.slice(end), tables: tables.length, rows: rows.filter(s => s.startsWith('INSERT')).length, long }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to || from === to) throw new Error('Usage: node scripts/restore-order.mjs exports/DATE.sql exports/DATE-restore.sql')
  const result = restoreOrder(await readFile(from, 'utf8'))
  await writeFile(to, result.sql, { flag: 'wx', mode: 0o600 })
  console.log(`${to}: ${result.tables} tables, ${result.rows} rows`)
  for (const row of result.long) console.log(`Longer than the ${MOST} bytes D1 takes in one statement: ${row}`)
}
