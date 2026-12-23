// chat.mjs RUN [FROM-LINE]: the talk, presses and refusals of a run, in order, short.
import { readFileSync } from 'node:fs'
const [run, from = 0, wide = 1500] = process.argv.slice(2)
readFileSync(`/root/play/${run}/diary.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line)).forEach((row, n) => {
  if (n < Number(from)) return
  const text = row.kind === 'chat' ? `${row.from}: ${row.text.slice(0, wide)}` : row.kind === 'tool' ? `${row.name} ${row.code ?? 'ok'} ${JSON.stringify(row.args).slice(0, 160)}${row.code ? ` => ${JSON.stringify(row.answer).slice(0, 300)}` : ''}` : row.kind === 'api' ? `${row.path} ${row.status} ${JSON.stringify(row.body ?? '').slice(0, 160)}${row.status >= 400 ? ` => ${row.answer.slice(0, 300)}` : ''}` : row.kind === 'press' ? `${row.path} [${row.label}]` : row.n ? `#${row.n} ${row.via} ${row.from} → ${row.to}: ${row.subject}` : JSON.stringify({ ...row, at: undefined, day: undefined, kind: undefined }).slice(0, 260)
  console.log(`${n} ${row.day} ${row.n ? 'mail' : row.kind} ${text}`)
})
