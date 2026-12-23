// Sets the store, Xero, the bank and the mail beside the true record. score.mjs [CONTROL_PORT] [UNTIL]
import { clients, newClient, expected, addDays, addMonths } from '../truth/book.mjs'
const C = process.argv[2] ?? 7000, w = (door, body = {}) => fetch(`http://127.0.0.1:${C}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const today = (await w('now')).now.slice(0, 10), until = process.argv[3] ?? addDays(today, 1), all = [...clients, newClient], cents = v => Math.round(Number(v) * 100), $ = v => (v / 100).toFixed(2)
const { xero, bank, mail } = await w('state')
const inv = await w('sql', { sql: "SELECT i.id,i.number,i.status,i.period_start,i.period_end,i.issue_date,i.due_date,i.subtotal_cents,i.tax_cents,i.total_cents,i.calculation_json,c.external_id,c.name,c.billing_email FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.status IN ('issued','approved','draft') ORDER BY i.number" })
if (inv.error) throw Error(inv.error)
const whose = i => all.find(c => c.name === i.name)?.id ?? all.find(c => i.external_id.includes(c.id))?.id ?? all.find(c => c.email === i.billing_email)?.id ?? i.external_id
const issued = inv.filter(i => i.status === 'issued').map(i => ({ ...i, client: whose(i), end: addDays(i.period_end, -1), used: false }))
const alloc = await w('sql', { sql: 'SELECT * FROM nc_allocations' })
const oldBills = xero.invoices.filter(i => i.RepeatingInvoiceID && i.Date >= '2027-01-25' && i.InvoiceNumber !== 'INV-1162' && !['VOIDED', 'DELETED', 'DRAFT'].includes(i.Status)).map(i => ({ number: i.InvoiceNumber, client: i.Contact.AccountNumber, date: i.Date, total: cents(i.Total), text: i.LineItems.map(l => l.Description).join(' + '), used: false }))
const tally = { periods: 0, once: 0, twice: 0, notAtAll: 0, wrongPeriod: 0, wrongTotal: 0, wrongGst: 0, wrongDay: 0 }, lines = []
const want = expected(until)
for (const r of want) {
  tally.periods++
  const mine = issued.filter(i => i.client === r.client)
  const exact = mine.filter(i => !i.used && i.period_start === r.from && i.end === r.to && i.total_cents === r.total)
  const pool = exact.length ? exact.slice(0, 1) : mine.filter(i => !i.used && i.period_start <= r.to && i.end >= r.from && Math.abs(Date.parse(i.period_start) - Date.parse(r.from)) < 20 * 864e5).slice(0, 1)
  const old = oldBills.filter(o => !o.used && o.client === r.client && Math.abs(Date.parse(o.date) - Date.parse(r.billDay)) < 9 * 864e5 && Math.abs(o.total - r.total) < 6000).slice(0, 1)
  // The old service billed exactly this amount and Nectar has no exact match: a bill for other work is not its twin.
  if (!exact.length && old.length && old[0].total === r.total && pool.length && pool[0].total_cents !== r.total) pool.length = 0
  for (const b of [...pool, ...old]) b.used = true
  const n = pool.length + old.length
  if (!n) { tally.notAtAll++; lines.push(`NOT BILLED   ${r.client} ${r.name} ${r.from}..${r.to} ${$(r.total)}`) }
  else if (n > 1) { tally.twice++; lines.push(`BILLED TWICE ${r.client} ${r.name} ${r.from}..${r.to}: ${pool[0].number} and ${old[0].number}`) }
  else tally.once++
  for (const p of pool) {
    if (p.period_start !== r.from || p.end !== r.to) { tally.wrongPeriod++; lines.push(`PERIOD       ${r.client} ${r.name} ${p.number}: ${p.period_start}..${p.end}, record ${r.from}..${r.to}`) }
    if (p.total_cents !== r.total) { tally.wrongTotal++; lines.push(`TOTAL        ${r.client} ${r.name} ${p.number}: ${$(p.total_cents)}, record ${$(r.total)}`) }
    else if (p.tax_cents !== r.gst) { tally.wrongGst++; lines.push(`GST          ${r.client} ${r.name} ${p.number}: ${$(p.tax_cents)}, record ${$(r.gst)}`) }
    if (p.issue_date !== r.billDay) { tally.wrongDay++; lines.push(`DAY          ${r.client} ${p.number}: dated ${p.issue_date}, record ${r.billDay}`) }
  }
}
for (const i of issued.filter(i => !i.used)) lines.push(`EXTRA BILL   ${i.client} ${i.name} ${i.number} ${i.period_start}..${i.end} ${$(i.total_cents)}`)
for (const o of oldBills.filter(o => !o.used)) lines.push(`EXTRA XERO   ${o.client} ${o.number} ${o.date} ${o.text} ${$(o.total)}`)
const mirror = xero.invoices.filter(i => !['VOIDED', 'DELETED'].includes(i.Status))
for (const i of issued) { const x = mirror.find(x => x.InvoiceNumber === i.number || x.Reference === i.number); if (!x) lines.push(`NOT IN XERO  ${i.number} ${i.name} ${$(i.total_cents)}`); else if (cents(x.Total) !== i.total_cents || cents(x.TotalTax) !== i.tax_cents) lines.push(`XERO DIFFERS ${i.number}: ${x.Total} tax ${x.TotalTax}, Nectar ${$(i.total_cents)} tax ${$(i.tax_cents)}`) }
const paid = {}; for (const a of alloc.error ? [] : alloc) paid[a.invoice_id] = (paid[a.invoice_id] ?? 0) + a.amount_cents
const bankIn = bank.filter(l => l.amount > 0).reduce((n, l) => n + l.amount, 0)
console.log(`Up to and including ${addDays(until, -1)} (today ${today})`); console.log(JSON.stringify(tally)); console.log(lines.sort().join('\n'))
console.log(`Drafts or approved, not issued: ${inv.filter(i => i.status !== 'issued').length}. Issued ${issued.length} for ${$(issued.reduce((n, i) => n + i.total_cents, 0))}. Bank in ${$(bankIn)}. Allocated in Nectar ${$(Object.values(paid).reduce((a, b) => a + b, 0))}. Xero open ${$(mirror.reduce((n, i) => n + cents(i.AmountDue), 0))}`)
