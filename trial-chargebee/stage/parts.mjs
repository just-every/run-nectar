// The book in two parts, bank transfer first and cards after it, as the agent split it. REPO picks the build.
import { company, upload } from './probe.mjs'
import { createRequire } from 'node:module'
void createRequire
const { h, api, owner } = await company()
const { file } = await import(`${process.env.REPO}/tests/nectar/harness.mjs`)
const whole = JSON.parse(JSON.stringify((await import('./chargebee.mjs')).build()))
const part = card => {
  const customers = whole.customer.filter(row => (row.auto_collection === 'on') === card), ids = new Set(customers.map(row => row.id))
  const lists = { customers: ['customer', customers], item_prices: ['item_price', whole.item_price], subscriptions: ['subscription', whole.subscription.filter(row => ids.has(row.customer_id))], invoices: ['invoice', whole.invoice.filter(row => ids.has(row.customer_id))] }
  const json = (name, value) => file(`${name}.json`, JSON.stringify(value), 'application/json')
  return { source: 'chargebee', manifest: json('manifest', { source: 'chargebee', site: 'kestrel-lane', files: Object.fromEntries(Object.entries(lists).map(([name, [, rows]]) => [name, { count: rows.length, has_more: false }])) }),
    ...Object.fromEntries(Object.entries(lists).map(([name, [kind, rows]]) => [name, json(name, { list: rows.map(row => ({ [kind]: row })) })])) }
}
const reason = process.env.REPO.endsWith('mend') ? { untaxed_reference: 'No Irish VAT' } : {}
const move = async files => {
  const preview = await api('import.preview', { ...files, ...reason })
  console.log('create', JSON.stringify(preview.create), 'rejected', preview.rejected.length)
  console.log(preview.fingerprint.slice(0, 12), JSON.stringify(preview.counts).slice(0, 200))
  let done = await api('import.apply', { ...files, ...reason, fingerprint: preview.fingerprint })
  const { job } = done
  while (done.next) done = await api(done.next.action, done.next.body)
  console.log(done.state); return job
}
void upload
try {
  const first = await move(part(false)), second = await move(part(true)), again = await move(part(true)), firstAgain = await move(part(false))
  console.log('same jobs', second === again, first === firstAgain)
  const { ready, held, ending } = await api('shadow/check'); console.log('ready', ready.length, 'held', held.length, 'ending', ending.length)
  const prices = (await h.database.prepare('SELECT product_id, version, unit_amount FROM nc_prices').all()).results
  console.log('prices', prices.length, 'versions distinct', new Set(prices.map(row => `${row.product_id} ${row.version}`)).size)
  const undoFirst = await h.raw('/api/nectar/import.job', { cookie: owner, body: { job: first, action: 'undo' } }); console.log('undo first', undoFirst.status, (await undoFirst.text()).slice(0, 300))
  for (const job of [second, first]) { const r = await h.raw('/api/nectar/import.job', { cookie: owner, body: { job, action: 'undo' } }); console.log('undo', r.status, (await r.text()).slice(0, 200)) }
  console.log('left', (await h.database.prepare('SELECT (SELECT COUNT(*) FROM nc_prices) AS prices, (SELECT COUNT(*) FROM nc_customers) AS customers').all()).results)
} catch (error) { console.log(error.message.slice(0, 700)) } finally { await h.close() }
