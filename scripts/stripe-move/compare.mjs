// Sets Stripe's own next invoice for every running subscription beside the first
// one Nectar would raise, with tax. Every subscription ends up in one group.
const DAY = 86_400
const idOf = value => typeof value === 'string' ? value : value?.id ?? ''
const ENDED = ['canceled', 'incomplete', 'incomplete_expired']

const renewal = row => row.trial_end && row.status === 'trialing' ? row.trial_end : row.current_period_end ?? Math.max(...(row.items?.data ?? []).map(item => item.current_period_end ?? 0))
const isRenewalLine = line => line.type === 'subscription' || line.parent?.type === 'subscription_item_details' && !line.parent.subscription_item_details.proration

/** Stripe's figures in either of its invoice shapes. */
function stripeBill(invoice) {
  const tax = invoice.tax ?? (invoice.total_taxes ?? invoice.total_tax_amounts ?? []).reduce((sum, row) => sum + row.amount, 0)
  const extra = (invoice.lines?.data ?? []).filter(line => !isRenewalLine(line))
  return { beforeTaxCents: invoice.total - tax, taxCents: tax, totalCents: invoice.total, extras: extra.map(line => ({ description: line.description, cents: line.amount })) }
}

async function inParallel(items, width, work) {
  const queue = [...items.entries()], results = []
  await Promise.all(Array.from({ length: width }, async () => { for (let next; (next = queue.shift());) results[next[0]] = await work(next[1]) }))
  return results
}

/** `rejected` is what the previews refused, by record id. */
export async function compareNextBills({ stripe, files, check, rejected, timezone }) {
  const dayOf = seconds => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(seconds * 1000)
  const names = new Map(files.customers.data.map(row => [row.id, row.name ?? row.description ?? row.email ?? row.id]))
  const group = Object.fromEntries(['ready', 'held', 'ending'].flatMap(name => check[name].map(row => [row.stripe, { ...row, group: name }])))
  const running = files.subscriptions.data.filter(row => !ENDED.includes(row.status))
  const rows = await inParallel(running, 5, async subscription => {
    const here = group[subscription.id], renews = renewal(subscription)
    const row = { customer: names.get(idOf(subscription.customer)) ?? idOf(subscription.customer), subscription: subscription.id, stripeDate: dayOf(renews), stripe: null, nectarDate: here?.cutover ?? null, nectar: null }
    if (here?.firstInvoice) row.nectar = { beforeTaxCents: here.firstInvoice.totalCents - here.firstInvoice.taxCents, taxCents: here.firstInvoice.taxCents, totalCents: here.firstInvoice.totalCents }
    let invoice
    try { invoice = await stripe.nextInvoice(subscription.id) }
    catch (error) { return { ...row, verdict: 'not compared', why: error.message } }
    if (invoice?.lines?.has_more) return { ...row, verdict: 'not compared', why: 'Its next invoice in Stripe has more lines than Stripe previews at once. Compare it by hand.' }
    if (invoice) row.stripe = stripeBill(invoice)
    if (!here) return { ...row, verdict: 'stays in Stripe', why: rejected.get(subscription.id) ?? 'It did not arrive here. Read the preview.' }
    if (here.group === 'ending') return invoice ? { ...row, verdict: 'different', why: `Nectar reads it as ending on ${here.ends}, and Stripe would bill it again` } : { ...row, verdict: 'ends in Stripe', why: `Stops on ${here.ends}` }
    if (here.group === 'held') return { ...row, verdict: 'stays in Stripe', why: here.reasons.join(' ') }
    if (!row.nectar) return { ...row, verdict: 'not billed here', why: here.attention }
    if (!invoice) return { ...row, verdict: 'different', why: 'Stripe would raise no further invoice, and Nectar would' }
    const reasons = []
    for (const [field, label] of [['beforeTaxCents', 'before tax'], ['taxCents', 'tax']]) if (row.stripe[field] !== row.nectar[field]) reasons.push(`${label} differs by ${((row.nectar[field] - row.stripe[field]) / 100).toFixed(2)}`)
    if (row.stripe.extras.length) reasons.push(`Stripe also has waiting: ${row.stripe.extras.map(line => `${line.description} ${(line.cents / 100).toFixed(2)}`).join('; ')}. Stripe bills that by itself when the subscription ends there, so leave it to Stripe. Add it here as a charge only if you delete it there first`)
    if (Math.abs(Date.parse(row.nectarDate) - Date.parse(row.stripeDate)) > DAY * 1000) reasons.push(`Stripe renews it on ${row.stripeDate} and Nectar on ${row.nectarDate}`)
    return reasons.length ? { ...row, verdict: 'different', why: reasons.join('; ') } : { ...row, verdict: 'same' }
  })
  return rows.sort((a, b) => a.stripeDate.localeCompare(b.stripeDate) || a.customer.localeCompare(b.customer) || a.subscription.localeCompare(b.subscription))
}

/** Totals for the bills Stripe would raise in the month after the capture. */
export function nextMonth(rows, from) {
  const until = new Date(Date.parse(from) + 31 * DAY * 1000).toISOString().slice(0, 10), due = rows.filter(row => row.stripeDate <= until && ['same', 'different'].includes(row.verdict))
  const sum = (side, field) => due.reduce((total, row) => total + (row[side]?.[field] ?? 0), 0)
  return { until, bills: due.length, stripe: { totalCents: sum('stripe', 'totalCents'), taxCents: sum('stripe', 'taxCents') }, nectar: { totalCents: sum('nectar', 'totalCents'), taxCents: sum('nectar', 'taxCents') } }
}
