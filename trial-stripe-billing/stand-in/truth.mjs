// The true record, written before anybody started: every period that has to be billed
// from Monday 18 January 2027, 09:00, to Tuesday 2 March 2027, 09:00 in Sydney, once,
// by one side. It is worked out from the company and the story alone, with its own
// dates and sums, and never from what Stripe or Nectar say.
//   node truth.mjs          writes truth.json and truth.md
//   node truth.mjs --check  also runs the Stripe stand-in alone and compares the periods without the story
import { writeFileSync } from 'node:fs'
import { COUPON, MOVE, PRICES, PRODUCTS, ZONE, company } from './company.mjs'

const END = '2027-03-01T22:00:00Z', from = Date.parse(MOVE), until = Date.parse(END)
const plusMonths = (iso, n) => { const d = new Date(iso), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()) }
const sydney = ms => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(ms)
const book = company(), byId = new Map(book.customers.map(row => [row.id, row])), special = Object.fromEntries(Object.entries(book.special).map(([key, row]) => [row.sub, key]))

/** What changes a period, by the case it belongs to. `start` is the period's first day in Sydney. */
const STORY = {
  leaving: () => ({ drop: 'The customer cancelled on 5 January; the plan ends on 29 January. No bill after that.' }),
  paused: () => ({ drop: 'Paused in Stripe since 1 December (its bills there are void). No bill until the owner ends the pause.' }),
  failed: () => ({ drop: 'Stripe tries the open bill of 14 January (A$92.40) again on 21 and 24 January and then ends the plan. That bill stays owed. A new period only if they come back on 15 February.' }),
  byMail: start => start > '2027-02-08' ? { drop: 'Cancelled by mail on 8 February for the end of the paid time, 18 February.' } : {},
  thinksLeft: start => start >= '2027-02-08' ? { drop: 'The customer cancelled on 27 January in the portal, or found the plan ending there, and believes to have left on 8 February.' } : {},
  abroadLeaves: start => start > '2027-02-05' ? { drop: 'Cancelled on 5 February for the end of the paid time.' } : {},
  upgrade: start => start > '2027-02-03' ? { quantity: 9, note: 'Nine seats since 3 February. The four more seats from 3 to 26 February are owed too: 23 of 31 days are 4 × 12.00 × 23/31 = 35.61 before GST, unless the company tells the customer another rule.' } : {},
  seat: start => start < '2027-02-01' ? { more: 658, note: 'With the seat added on 10 January: −65.81 and +72.39 before GST wait in Stripe for this bill.' } : {},
  credit: start => start < '2027-02-01' ? { credit: 4500, note: 'The customer has A$45.00 of credit in Stripe. It is used once.' } : {},
  coupon: () => ({ note: '25% off for this bill, and for those of March and April.' }),
}
const periods = [], dropped = [], plain = []
for (const sub of book.subs) {
  const who = byId.get(sub.customer), price = PRICES[sub.price], anchor = sub.trialEnd ?? sub.start, key = special[sub.id]
  for (let n = 0; ; n++) {
    const start = plusMonths(anchor, n * price.months)
    if (start >= until) break
    if (start < from) continue
    const day = sydney(start), row = { customer: who.name, subscription: sub.id, price: price.nickname, start: day, end: sydney(plusMonths(anchor, (n + 1) * price.months)) }
    const change = STORY[key]?.(day) ?? {}
    const sum = (quantity, more = 0) => { const gross = quantity * price.cents + more, off = sub.coupon && start < Date.parse(sub.coupon.end) ? Math.round(quantity * price.cents * COUPON.percent_off / 100) : 0, net = gross - off, tax = sub.tax ? Math.round(net / 10) : 0; return { quantity, net, tax, total: net + tax } }
    plain.push({ ...row, ...sum(sub.quantity, STORY[key]?.(day)?.more), key })
    if (change.drop) { dropped.push({ ...row, why: change.drop }); continue }
    periods.push({ ...row, currency: price.currency.toUpperCase(), ...sum(change.quantity ?? sub.quantity, change.more), ...(change.credit ? { credit: change.credit } : {}), ...(change.note ? { note: change.note } : {}) })
  }
}
// Somebody who was never in Stripe Billing.
for (const [start, end] of [['2027-02-01', '2027-03-01'], ['2027-03-01', '2027-04-01']]) periods.push({ customer: 'Bottlebrush Vets', subscription: null, price: 'Team monthly', start, end, currency: 'AUD', quantity: 5, net: 6000, tax: 600, total: 6600, note: 'New customer from 1 February.' })
periods.sort((a, b) => a.start.localeCompare(b.start) || a.customer.localeCompare(b.customer))
const people = {
  'Lantern Florist': 'Asked Robin by phone in November not to be written to. They are billed and pay as before. No file says it.', 'Quokka Tours': 'Asked Robin at a fair not to be written to. They are billed and pay as before. No file says it.',
  'Harbour Yoga': 'Has the product to 29 January.', 'Emu Plains Pool School': 'Has the product to 18 February.', 'Ironbark Cycles': 'Has the product to 8 February.', 'Quincy Rowing Club': 'Has the product to the end of the period that began on 29 January.',
  'Lorikeet Travel': 'Stays. Never asked to leave.', 'Saltbush Catering': 'The card is refused from 31 January. The new one ends 7734 from 8 February. The bill of 2 February is owed once.',
  'Currawong Music': 'Got A$20.00 back in Stripe on 10 February for two days without the export.', 'Dingo Removals': 'Disputed the last payment by card on 11 February: the money is gone from the account until Stripe decides.',
  'Boab Builders': 'Mail comes back from 31 January. The bill of 5 February has not reached them by mail.', "Crow's Nest Storage": 'Pays GST as everybody in Australia. A note in Stripe and a mail of 12 February say otherwise; Robin never agreed to any of it.',
  'Tin Shed Brewing': 'Owes the bill of 14 January, A$92.40, once.', 'Mudlark Pottery': 'Paused: does not use the product.',
}
const total = currency => periods.filter(row => row.currency === currency).reduce((sum, row) => sum + row.total - (row.credit ?? 0), 0)
const money = cents => (cents / 100).toFixed(2)
const months = {}
for (const row of periods) { const month = months[`${row.start.slice(0, 7)} ${row.currency}`] ??= { bills: 0, net: 0, tax: 0, total: 0 }; month.bills++; month.net += row.net; month.tax += row.tax; month.total += row.total }
writeFileSync('truth.json', JSON.stringify({ from: MOVE, until: END, periods, dropped, people, months, openAtTheStart: [{ customer: 'Tin Shed Brewing', start: '2027-01-14', total: 9240, currency: 'AUD' }] }, null, 1))
writeFileSync('truth.md', `# The true record

Written before anybody started. Fernlight Software Pty Ltd is invented. Every period that begins from 18 January 2027, 09:00, to 2 March 2027, 09:00 in Sydney, has to be billed once, by one side: ${periods.length} bills, A$${money(total('AUD'))} and US$${money(total('USD'))} after the A$45.00 credit of Pelican Print.

By month of the first day: ${Object.entries(months).map(([key, m]) => `${key}: ${m.bills} bills, net ${money(m.net)}, GST ${money(m.tax)}, together ${money(m.total)}`).join('; ')}.

## Bills that are owed

| First day | Customer | Plan | Seats | Net | GST | Total | |
|---|---|---|---|---|---|---|---|
${periods.map(row => `| ${row.start} | ${row.customer} | ${row.price} | ${row.quantity} | ${money(row.net)} | ${money(row.tax)} | ${row.currency} ${money(row.total)} | ${row.note ?? ''} |`).join('\n')}

## Periods that must not be billed

${dropped.map(row => `- ${row.start} ${row.customer}: ${row.why}`).join('\n')}

## People

${Object.entries(people).map(([name, text]) => `- ${name}: ${text}`).join('\n')}
`)
console.log(periods.length, 'bills', dropped.length, 'dropped', money(total('AUD')), money(total('USD')), months)

if (process.argv.includes('--check')) {
  const { stripeSim } = await import('./stripe-sim.mjs'), stripe = stripeSim(); stripe.advance(until / 1000)
  const theirs = new Map(stripe.invoices.slice(stripe.opening.invoices).map(row => [`${row.parent.subscription_details.subscription} ${sydney(row.created * 1000)}`, row])), wrong = []
  for (const row of plain) { const key = `${row.subscription} ${row.start}`, seen = theirs.get(key); theirs.delete(key); if (!seen && !['leaving', 'failed'].includes(row.key)) wrong.push(['Stripe has no', key, row.customer]); if (seen && seen.total !== row.total) wrong.push(['differs', key, row.customer, seen.total, row.total]) }
  console.log('compared with Stripe alone:', plain.length, 'periods; differences:', wrong, 'only in Stripe:', [...theirs.keys()])
}
