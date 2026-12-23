// node morning.mjs DATE [WORDS]: the clock goes to nine in the morning of that day, letters and money that came meanwhile are there, and both hear the day.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { letters } from './letters.mjs'

const [date, words = ''] = process.argv.slice(2), run = (...args) => execFileSync('node', args, { cwd: '/root/stage', encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, STAGE: '9100' } })
const hand = (...args) => run('cli.mjs', 'hand', ...args), say = (from, to, text) => hand('raw', 'say', JSON.stringify({ from, to, text }))
const file = '/root/stage/play/letters.json', sent = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
hand('run', 'off')
for (const letter of letters) if (letter.at.slice(0, 10) <= date && !sent.includes(letter.id)) {
  if (letter.at.slice(0, 10) < date) hand('to', letter.at)
  say(letter.from, 'company', letter.text); sent.push(letter.id)
}
writeFileSync(file, JSON.stringify(sent))
console.log(hand('to', `${date}T09:00:00Z`).trim())
const bank = run('bank.mjs', date).trim()
console.log(bank)
const day = new Date(`${date}T09:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const money = bank.startsWith('No money') ? '' : ` New statements in /root/play/shared/bank: ${bank.split('\n').map(line => line.split(':')[0].split('/').at(-1)).join(', ')}.`
for (const who of ['owner', 'agent']) say('(the day)', who, `It is ${day}, 09:00.${money}${words ? ` ${words}` : ''}`)
hand('run', 'on')
