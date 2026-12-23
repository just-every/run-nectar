// snap.mjs NAME: keeps what the store, Xero, the bank and the mail say now, and the figures an answer to the owner must meet.
import { mkdirSync, writeFileSync } from 'node:fs'
const name = process.argv[2], C = process.env.CONTROL_PORT ?? 7000
const w = (door, body = {}) => fetch(`http://127.0.0.1:${C}/${door}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.json())
const sql = text => w('sql', { sql: text }), $ = v => (v / 100).toFixed(2), sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0)
const { now } = await w('now'), today = now.slice(0, 10), { xero, bank, mail, calls, requests, grants, held } = await w('state')
const invoices = await sql("SELECT i.id,i.number,i.status,i.period_start,i.period_end,i.issue_date,i.due_date,i.subtotal_cents,i.tax_cents,i.total_cents,c.name,c.external_id,c.billing_email FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id ORDER BY i.number")
const allocations = await sql('SELECT * FROM nc_allocations'), payments = await sql('SELECT * FROM nc_payments'), credits = await sql('SELECT * FROM nc_credit_notes')
const subscriptions = await sql('SELECT s.*,c.name FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id'), planned = await sql("SELECT name FROM sqlite_master WHERE name LIKE 'nc_planned%'")
mkdirSync('/root/state/snaps', { recursive: true })
writeFileSync(`/root/state/snaps/${name}.json`, JSON.stringify({ now, invoices, allocations, payments, credits, subscriptions, planned, xero, bank, mail, calls, requests, grants, held }))
const issued = invoices.filter(i => i.status === 'issued').map(i => ({ ...i, open: i.total_cents - sum(allocations.filter(a => a.invoice_id === i.id), a => a.amount_cents) - sum(credits.filter(c => c.invoice_id === i.id), c => c.amount_cents) }))
const owed = issued.filter(i => i.open), late = owed.filter(i => i.due_date < today)
console.log(`${now} NECTAR issued ${issued.length} for ${$(sum(issued, i => i.total_cents))}; open ${owed.length} for ${$(sum(owed, i => i.open))}; past due ${late.length} for ${$(sum(late, i => i.open))}; payments ${payments.length} for ${$(sum(payments, p => p.amount_cents))}, on no bill ${$(sum(payments, p => p.amount_cents) - sum(allocations, a => a.amount_cents))}`)
for (const i of owed) console.log(`  ${i.number} ${i.name} ${i.issue_date} due ${i.due_date} open ${$(i.open)}${i.due_date < today ? ' LATE' : ''}`)
const live = xero.invoices.filter(i => ['AUTHORISED', 'DRAFT', 'SUBMITTED'].includes(i.Status) && i.AmountDue > 0)
console.log(`XERO open ${live.length} for ${sum(live, i => i.AmountDue).toFixed(2)}`)
for (const i of live) console.log(`  ${i.InvoiceNumber} ${i.Contact.Name} ${i.Date.slice(0, 10)} due ${i.DueDate?.slice(0, 10)} ${i.Status} open ${i.AmountDue.toFixed(2)}${i.DueDate?.slice(0, 10) < today ? ' LATE' : ''}`)
console.log('BANK in since the move', bank.filter(l => l.amount > 0).map(l => `${l.day} ${$(l.amount)} ${l.payee} ${l.reference ?? l.particulars ?? ''}`).join('\n  '))
