// Brings the kept company back on a new machine: node restore.mjs COMPANY_FILE NEW_STATE_DIR (run with node 22, NODE_OPTIONS=--experimental-sqlite if it asks)
// It starts a fresh world once for its schema, keys and pairing, then puts the kept rows into its store. Phone codes are not kept: Ruth and the agent enrol again.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { brotliDecompressSync } from 'node:zlib'
const [file, dir] = process.argv.slice(2), CONTROL = process.env.CONTROL_PORT ?? '7000', PORT = process.env.WORLD_PORT ?? '4100'
if (existsSync(`${dir}/state.json`)) throw Error(`${dir} already holds a company`)
const { state, tables } = JSON.parse(brotliDecompressSync(Buffer.from(readFileSync(file, 'utf8'), 'base64')))
const door = (name, body = {}) => fetch(`http://127.0.0.1:${CONTROL}/${name}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const run = async work => {
  const child = spawn('node', [new URL('server.mjs', import.meta.url).pathname, dir], { env: { ...process.env, CONTROL_PORT: CONTROL, WORLD_PORT: PORT }, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve, reject) => { let log = ''; child.stdout.on('data', part => { log += part; if (log.includes('world ready')) resolve() }); child.once('exit', code => reject(Error(`world ended ${code}`))) })
  const gone = new Promise(resolve => child.once('exit', resolve)), answer = await work()
  await door('stop'); await gone
  return answer
}
console.log(await run(() => door('restore', { state })))
const folder = `${dir}/d1/d1/miniflare-D1DatabaseObject`, name = readdirSync(folder).find(file => /^[0-9a-f]{40,}\.sqlite$/.test(file))
const db = new DatabaseSync(`${folder}/${name}`)
db.exec('PRAGMA foreign_keys=OFF'); db.exec('BEGIN')
const triggers = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all()
for (const trigger of triggers) db.exec(`DROP TRIGGER "${trigger.name}"`)
for (const [table, { columns, rows }] of Object.entries(tables)) {
  db.exec(`DELETE FROM "${table}"`)
  const insert = db.prepare(`INSERT INTO "${table}"(${columns.map(column => `"${column}"`).join(',')}) VALUES(${columns.map(() => '?').join(',')})`)
  for (const row of rows) insert.run(...row)
}
// The agent's own sign-in, and the first run Ruth had finished.
const ruth = db.prepare("SELECT * FROM oa_operators WHERE role='owner'").get(), at = state.sim
const operator = { ...ruth, id: crypto.randomUUID(), email: 'agent@kowhaibooks.example.com', display_name: 'Office agent', role: 'member', version: 2, created_at: at, last_signin_at: at }
db.prepare(`INSERT INTO oa_operators(${Object.keys(operator).join(',')}) VALUES(${Object.keys(operator).map(() => '?').join(',')})`).run(...Object.values(operator))
db.prepare('INSERT OR IGNORE INTO oa_first_run(singleton,completed_by,completed_at) VALUES(1,?,?)').run(ruth.id, at)
for (const trigger of triggers) db.exec(trigger.sql)
db.exec('COMMIT'); db.close()
console.log('restored', Object.keys(tables).length, 'tables into', dir)
