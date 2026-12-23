// node new.mjs [SECONDS]: what was said in both plays since the last look; waits up to SECONDS for something new, then for a quiet moment.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const file = '/root/stage/seen.json', seen = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { 1: 99, 2: 1 }
const plays = { 1: '/root/stage/play', 2: '/root/stage2/play' }, until = Date.now() + Number(process.argv[2] ?? 0) * 1000
const rows = play => existsSync(`${play}/talk.jsonl`) ? readFileSync(`${play}/talk.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
const count = () => Object.values(plays).reduce((sum, play) => sum + rows(play).length, 0), told = () => Object.values(seen).reduce((a, b) => a + b, 0)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
while (count() <= told() && Date.now() < until) await sleep(500)
for (let before = -1; before !== count() && Date.now() < until;) { before = count(); await sleep(3000) }
for (const [name, play] of Object.entries(plays)) {
  const all = rows(play)
  for (const row of all.slice(seen[name])) if (!(row.from === '(the day)' && row.to === 'agent')) console.log(`[${name}] #${row.n} ${row.at.slice(0, 16)} ${row.from} > ${row.to}: ${row.text.slice(0, 2600)}\n`)
  seen[name] = all.length
}
writeFileSync(file, JSON.stringify(seen))
console.log(new Date().toISOString())
