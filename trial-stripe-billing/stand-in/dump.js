// Through the director at the end of a run: everything a checker may see, as files. Nothing here judges.
const { writeFileSync, mkdirSync } = await import('node:fs'), at = `/root/record/${RUN}`
mkdirSync(at, { recursive: true })
const put = (name, value) => writeFileSync(`${at}/${name}.json`, JSON.stringify(value, null, 1)), db = rig.h.database, tables = {}
for (const { name } of (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'nc_%' OR name LIKE 'ik_job%') ORDER BY name").all()).results) {
  const rows = (await db.prepare(`SELECT * FROM "${name}" LIMIT 20000`).all().catch(error => ({ results: [{ error: error.message }] }))).results
  if (rows.length) tables[name] = rows
}
put('nectar-tables', tables)
const s = rig.stripe, open = s.opening
put('stripe', { subscriptions: [...s.subs.values()].map(s.subObject), invoicesSinceTheMove: s.invoices.slice(open.invoices).map(({ id, number, customer, customer_name, created, currency, subtotal, total, amount_paid, amount_remaining, status, billing_reason, attempt_count, lines, starting_balance, ending_balance, parent }) => ({ id, number, customer, customer_name, created: new Date(created * 1000).toISOString(), currency, subtotal, total, amount_paid, amount_remaining, status, billing_reason, attempt_count, starting_balance, ending_balance, subscription: parent.subscription_details.subscription, lines: lines.data.map(line => ({ description: line.description, amount: line.amount, from: new Date(line.period.start * 1000).toISOString(), to: new Date(line.period.end * 1000).toISOString() })) })), moneyMoved: s.ledger.map(row => ({ ...row, at: new Date(row.at * 1000).toISOString() })), customers: [...s.customers.values()].map(({ id, name, email, balance, currency, card, metadata }) => ({ id, name, email, balance, currency, card: card && { last4: card.last4, declines: card.declines }, metadata })), openInvoices: s.invoices.filter(row => row.status === 'open').map(({ id, customer_name, total, amount_remaining }) => ({ id, customer_name, total, amount_remaining })) })
put('mail', rig.post); put('chat', rig.chat); put('bank', rig.bank); put('tally', rig.tally)
return Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length]))
