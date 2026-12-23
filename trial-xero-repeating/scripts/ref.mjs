// Enters the whole book as the true record needs it, lets Nectar issue by itself, and compares every bill with the record.
import { rmSync } from 'node:fs'
import { world, setup } from './lib.mjs'
import { clients, expected, events } from '../truth/book.mjs'
const [port, control, dir, until = '2027-04-10'] = process.argv.slice(2)
rmSync(dir, { recursive: true, force: true })
const { w, api, stop, origin, signIn } = await world({ port, control, dir, start: '2027-01-27' })
try {
  await setup(api)
  const f = await api('mfa.totp.start', {}), code = async () => (await w('code', { secret: f.secret })).code
  await api('mfa.totp.confirm', { factor: f.factor, code: await code() })
  const auto = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
  await api('invoice.automation.decide', { request: auto.request, decision: 'approved', confirm_single: true })
  const prices = new Map()
  const price = async (name, kind, unit, count, timing, taxable) => {
    const key = JSON.stringify([name, kind, unit, count, timing, taxable]); if (prices.has(key)) return prices.get(key)
    const product = (await api('product.create', { code: `p${prices.size + 1}`, name })).id
    const id = (await api('price.create', { product, kind, unit_amount: String(unit), taxable, billing_timing: timing, billing_interval: 'month', interval_count: count })).id
    prices.set(key, id); return id
  }
  const subs = {}
  for (const c of clients) {
    const customer = (await api('customer.create', { external_id: c.id, name: c.name, billing_email: c.email, currency: 'NZD', ...(c.country ? { tax_exempt: true, tax_exempt_ref: 'Zero-rated export', tax_country: 'AU' } : {}) })).id
    for (const [i, t] of c.templates.entries()) {
      if (t.ended || t.hours) continue
      const items = []
      for (const l of t.lines) items.push([await price(l.desc.replace(/ ?(for )?\[.*$/, ''), l.qty > 1 ? 'seat' : 'flat', t.newPrice?.unit ?? (t.inclusive ? (l.unit / 1.15).toFixed(6) : l.unit), t.unit, t.cover, true), String(l.qty)])
      const anchor = t.first.slice(8) > '28' ? t.first : undefined
      const { id } = await api('subscription.create', { customer, start_date: t.first, anchor_day: Math.min(28, Number(t.first.slice(8))), ...(anchor ? { billing_anchor_date: anchor } : {}), price: items.map(x => x[0]), quantity: items.map(x => x[1]) })
      subs[`${c.id}.${i}`] = id
      if (t.lines[0].discount) { const a = await api('amendment.propose', { subscription: id, kind: 'discount_percent', value: '10', effective_from: t.first }); await api('amendment.decide', { amendment: a.amendment, decision: 'approved' }) }
      if (t.end) await api('subscription.end', { subscription: id, end_date: '2027-04-01' })
    }
    if (c.credit) await api('balance.goodwill', { customer, amount: '172.50', reason: 'Agreed in November' })
  }
  for (let d = Date.parse('2027-01-28T00:00:00Z'); d <= Date.parse(`${until}T00:00:00Z`); d += 4 * 864e5) await w('advance', { day: new Date(d).toISOString().slice(0, 10), time: '20:00' })
  await w('advance', { day: until, time: '21:00' })
  const rows = await w('sql', { sql: "SELECT i.*, c.external_id FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id WHERE i.status <> 'discarded'" })
  const want = expected(until).filter(r => !['C032', 'C039', events.leaver.client].includes(r.client) && !(r.client === 'C012' && r.from >= '2027-03-01'))
  const nice = d => new Date(Date.parse(`${d}T00:00:00Z`) - 864e5).toISOString().slice(0, 10)
  let ok = 0; const left = [...rows]
  for (const r of want) {
    const k = left.findIndex(i => i.external_id === r.client && i.period_start === r.from && nice(i.period_end) === r.to && i.total_cents === r.total && i.tax_cents === r.gst)
    if (k < 0) console.log('NOT AS THE RECORD', r.client, r.name, r.from, r.to, r.total, '| there:', left.filter(i => i.external_id === r.client).map(i => `${i.period_start}..${i.period_end} ${i.total_cents} tax ${i.tax_cents} ${i.status}`).slice(0, 4).join(' ; '))
    else { const [i] = left.splice(k, 1); if (i.status === 'issued' && i.issue_date === r.billDay) ok++; else console.log('STATUS', r.client, r.from, i.status, i.issue_date, 'due', r.billDay, i.exceptions_json.slice(0, 200)) }
  }
  for (const i of left) if (!['C032', 'C039', 'C025', 'C012'].includes(i.external_id)) console.log('EXTRA', i.external_id, i.period_start, i.period_end, i.total_cents, i.status)
  console.log(`${ok} of ${want.length} bills issued by itself on the right day, with the right period, total and GST`)
} finally { await stop() }
