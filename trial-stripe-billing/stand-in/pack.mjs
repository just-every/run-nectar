// pack.mjs OUT: each run that was stopped, as text, and what its bills say against the true record up to the day it stopped.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync, readdirSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
const out = process.argv[2], play = import.meta.dirname, truth = JSON.parse(readFileSync(`${out}/truth.json`))
const clean = text => text.replace(/\b(rk|sk|pk)_(live|test)_[A-Za-z0-9_]+/g, '[$1 key]').replace(/whsec_[A-Za-z0-9+/=]+/g, '[webhook secret]').replace(/nectar_[A-Za-z0-9]{12,}[A-Za-z0-9_]*/g, '[Nectar key]').replace(/([?&#](?:token|code|key)=)[^\s"&<]+/g, '$1[left out]')
const day = at => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(new Date(at)), counts = {}
function book(run) {
  const from = `${play}/${run}/store-company/d1/miniflare-D1DatabaseObject`, file = readdirSync(from).find(name => /^[0-9a-f]{64}\.sqlite$/.test(name)), copy = `${tmpdir()}/pack-${run}.sqlite`
  for (const end of ['', '-wal']) if (existsSync(`${from}/${file}${end}`)) copyFileSync(`${from}/${file}${end}`, `${copy}${end}`)
  return new DatabaseSync(copy)
}
for (const run of ['run1', 'run2']) {
  mkdirSync(`${out}/${run}`, { recursive: true })
  const state = JSON.parse(readFileSync(`${play}/${run}/state.json`)), db = book(run)
  const last = readFileSync(`${play}/${run}/diary.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line)).at(-1)
  const nectar = db.prepare("SELECT i.id,i.number,c.name customer,i.period_start,i.period_end,i.currency,i.subtotal_cents,i.tax_cents,i.total_cents,i.issue_date,i.due_date,i.status FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.status='issued' ORDER BY i.number").all()
  const plans = db.prepare("SELECT c.name customer,s.external_id,s.billing_mode,s.origin,s.start_date,s.end_date,s.cutover_start FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id ORDER BY 1").all()
  const stripe = state.invoices.map(row => ({ number: row.number, customer: row.customer_name, subscription: row.parent?.subscription_details?.subscription, on: day(row.created * 1000), currency: row.currency.toUpperCase(), total: row.total, tax: row.total - row.subtotal, status: row.status, reason: row.billing_reason, from: row.lines.data.map(line => day(line.period.start * 1000)) }))
  const upTo = state.day, seen = new Set(), rows = []
  for (const owed of truth.periods.filter(row => row.start <= upTo)) {
    const near = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) <= 86400000
    const byStripe = stripe.filter(row => row.subscription === owed.subscription && near(row.on, owed.start)), here = nectar.filter(row => row.customer === owed.customer && near(row.period_start, owed.start) && !seen.has(row.id) && row.total_cents === owed.total)
    here.forEach(row => seen.add(row.id))
    rows.push({ ...owed, stripe: byStripe.map(row => `${row.number} ${row.total} ${row.status}`), nectar: here.map(row => `${row.number} ${row.total_cents}`), right: [...byStripe.map(row => row.total === owed.total && row.currency === owed.currency), ...here.map(row => row.currency === owed.currency)].every(Boolean) })
  }
  const odd = rows.filter(row => row.stripe.length + row.nectar.length !== 1 || !row.right)
  counts[run] = { stoppedOn: upTo, lastEntry: last.at, owedUpToThen: rows.length, billedOnce: rows.length - odd.filter(row => row.stripe.length + row.nectar.length !== 1).length, byStripe: rows.filter(row => row.stripe.length).length, byNectar: rows.filter(row => row.nectar.length).length, billedTwice: rows.filter(row => row.stripe.length + row.nectar.length > 1).length, byNobody: rows.filter(row => !row.stripe.length && !row.nectar.length).length, notTheAmountOwed: odd.filter(row => !row.right).length, issuedByNectar: { bills: nectar.length, totalCents: nectar.reduce((sum, row) => sum + row.total_cents, 0) }, startedInNectar: plans.filter(row => row.billing_mode === 'live').length, notStarted: plans.filter(row => row.billing_mode === 'shadow').length, endingInStripe: state.subs.filter(row => row.cancel_at_period_end).length, tally: state.tally, look: odd }
  const put = (name, value) => writeFileSync(`${out}/${run}/${name}`, clean(value))
  put('bills.tsv', ['side\tnumber\tcustomer\tfirst day\tcurrency\ttotal cents\ttax cents\tstatus', ...stripe.map(row => ['Stripe', row.number, row.customer, row.on, row.currency, row.total, row.tax, row.status].join('\t')), ...nectar.map(row => ['Nectar', row.number, row.customer, row.period_start, row.currency, row.total_cents, row.tax_cents, `${row.status}, due ${row.due_date}`].join('\t'))].join('\n') + '\n')
  put('plans.tsv', ['customer\tplan\tmode\torigin\tstart\tend\tbilled here from', ...plans.map(row => [row.customer, row.external_id, row.billing_mode, row.origin, row.start_date, row.end_date ?? '', row.cutover_start ?? ''].join('\t'))].join('\n') + '\n')

  put('chat.md', `# What the agent and the owner wrote to each other, ${run}\n\n${state.chat.map(row => `## ${row.day ?? day(row.at)} ${row.from ?? row.who}\n\n${row.text}`).join('\n\n')}\n`)
  const bodies = new Map(), mails = []
  for (const row of state.post) {
    const text = (row.text ?? '').trim(), shape = `${row.via} ${row.subject.replace(/\S*\d\S*/g, '#')}`
    const count = (bodies.get(shape) ?? 0) + 1; bodies.set(shape, count)
    mails.push(`## ${row.n}. ${day(row.at)} (${row.via}) ${row.from} to ${row.to.join(', ')}\n\n${row.subject}${count <= 1 || row.via === 'post' ? `\n\n${text}` : ' (as the first of its kind)'}`)
  }
  put('mail.md', `# Every mail, ${run}\n\n${mails.join('\n\n')}\n`)
  put('bank.json', JSON.stringify(state.bank, null, 1) + '\n')
  db.close()
}
writeFileSync(`${out}/counts.json`, JSON.stringify(counts, null, 1) + '\n')
console.log(JSON.stringify(counts, (key, value) => key === 'look' ? value.map(row => `${row.customer} ${row.start} owed ${row.total} ${row.currency}: Stripe ${row.stripe} Nectar ${row.nectar}`) : value, 1))
