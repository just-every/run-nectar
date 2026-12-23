// What the owner reads at the end, in words and figures.
const SHOWN = 40

const lines = (rows, show) => [...rows.slice(0, SHOWN).map(row => `  ${show(row)}`), ...(rows.length > SHOWN ? [`  and ${rows.length - SHOWN} more; --save writes them all to comparison.csv`] : [])]
const money = currency => cents => cents === undefined || cents === null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100)

/** Many records are refused or flagged for one reason: say it once, with how many and who. */
export function byReason(entries) {
  const reasons = new Map()
  for (const { location, reason } of entries) reasons.set(reason, [...reasons.get(reason) ?? [], location.match(/\(([^()]*)\)$/)?.[1] ?? location])
  return [...reasons].sort((a, b) => b[1].length - a[1].length).map(([reason, ids]) => ({ reason, ids }))
}
const reasonLine = ({ reason, ids }) => `${ids.length} × ${reason} [${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', …' : ''}]`

export function describePreview(previews) {
  const rejected = byReason(previews.flatMap(preview => preview.rejected)), attention = byReason(previews.flatMap(preview => preview.attention))
  return [
    ...(rejected.length ? ['', 'Not moved, and why', ...lines(rejected, reasonLine)] : []),
    ...(attention.length ? ['', 'Read before you go on', ...lines(attention, reasonLine)] : []),
  ]
}

export function describeComparison(rows, month, check) {
  const amount = money(check.currency), of = verdict => rows.filter(row => row.verdict === verdict)
  const bill = side => side ? `${amount(side.totalCents)} (tax ${amount(side.taxCents)})` : 'nothing'
  const same = of('same'), different = of('different'), group = (title, chosen, show) => chosen.length ? ['', `${title}: ${chosen.length}`, ...lines(chosen, show)] : []
  return [
    '', `Next bill, Stripe beside Nectar: ${rows.length} running subscriptions`,
    `  the same amount, tax and date: ${same.length}`,
    `  different: ${different.length}`,
    `  up to ${month.until}: ${month.bills} bills, Stripe ${bill(month.stripe)}, Nectar ${bill(month.nectar)}`,
    ...group('Different', different, row => `${row.customer} (${row.subscription}): Stripe ${bill(row.stripe)} on ${row.stripeDate}, Nectar ${bill(row.nectar)}. ${row.why}`),
    ...group('Not compared', of('not compared'), row => `${row.customer} (${row.subscription}): ${row.why}`),
    ...group('Stays in Stripe', of('stays in Stripe'), row => `${row.customer} (${row.subscription}): ${row.why}`),
    ...group('Not billed here', of('not billed here'), row => `${row.customer} (${row.subscription}): ${row.why}`),
    ...group('Ends in Stripe', of('ends in Stripe'), row => `${row.customer} (${row.subscription}): ${row.why}`),
  ]
}

const cell = value => { const text = String(value ?? ''); return /[",\n]/.test(text) || /^[=+\-@]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? `"${/^[=+\-@]/.test(text) ? "'" : ''}${text.replaceAll('"', '""')}"` : text }
export function comparisonCsv(rows) {
  const decimal = cents => cents === undefined ? '' : (cents / 100).toFixed(2), sides = side => [side?.beforeTaxCents, side?.taxCents, side?.totalCents].map(decimal)
  return [['customer', 'stripe_subscription', 'result', 'why', 'stripe_date', 'stripe_before_tax', 'stripe_tax', 'stripe_total', 'nectar_date', 'nectar_before_tax', 'nectar_tax', 'nectar_total'],
    ...rows.map(row => [row.customer, row.subscription, row.verdict, row.why, row.stripeDate, ...sides(row.stripe), row.nectarDate, ...sides(row.nectar)])].map(row => row.map(cell).join(',')).join('\n') + '\n'
}
