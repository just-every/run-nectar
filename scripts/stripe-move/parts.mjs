// Cuts one Stripe Billing capture into parts that each move in on their own.
// Every part repeats the whole catalogue and holds a group of customers with
// everything that belongs to them, so no record refers to one in another part.
const CATALOGUE = ['products', 'prices', 'coupons', 'meters']
const OWNED = ['customers', 'subscriptions', 'invoices', 'credit_notes', 'payments', 'refunds', 'disputes', 'subscription_events']

const idOf = value => typeof value === 'string' ? value : typeof value?.id === 'string' ? value.id : ''
const bytesOf = value => Buffer.byteLength(JSON.stringify(value))

/** Prices sold by the seat: a subscription in some other part may be the one that shows it. */
export function seatPrices(subscriptions) {
  const seats = new Set()
  for (const subscription of subscriptions) for (const item of subscription.items?.data ?? []) if ((item.quantity ?? 1) !== 1) seats.add(idOf(item.price))
  return [...seats].sort()
}

/** The customers each record names, its own and those of the records it refers to. */
function ownership(rows) {
  const invoices = new Map(rows.invoices.map(row => [row.id, row])), subscriptions = new Map(rows.subscriptions.map(row => [row.id, row]))
  const charges = new Map(), byIntent = new Map()
  const paid = (key, invoice) => { if (key) byIntent.set(key, [...byIntent.get(key) ?? [], invoice]) }
  for (const invoice of rows.invoices) {
    const keys = new Set([idOf(invoice.payment_intent), idOf(invoice.charge), ...(invoice.payments?.data ?? []).flatMap(row => [idOf(row.payment?.payment_intent), idOf(row.payment?.charge)])])
    for (const key of keys) paid(key, invoice)
  }
  for (const charge of rows.payments) { charges.set(charge.id, charge); if (idOf(charge.payment_intent)) charges.set(idOf(charge.payment_intent), charge) }
  const ofInvoice = invoice => invoice ? [idOf(invoice.customer), idOf(subscriptions.get(idOf(invoice.subscription ?? invoice.parent?.subscription_details?.subscription))?.customer)] : []
  const ofCharge = charge => charge ? [idOf(charge.customer), ...ofInvoice(invoices.get(idOf(charge.invoice))), ...[idOf(charge.payment_intent), charge.id].flatMap(key => byIntent.get(key) ?? []).flatMap(ofInvoice)] : []
  const reversal = row => [idOf(row.customer), ...ofCharge(charges.get(idOf(row.charge)) ?? charges.get(idOf(row.payment_intent)) ?? (typeof row.charge === 'object' ? row.charge : null))]
  return {
    customers: row => [row.id],
    subscriptions: row => [idOf(row.customer)],
    invoices: ofInvoice,
    credit_notes: row => [idOf(row.customer), ...ofInvoice(invoices.get(idOf(row.invoice)))],
    payments: ofCharge,
    refunds: reversal,
    disputes: reversal,
    subscription_events: row => [idOf(row.data?.object?.customer), idOf(subscriptions.get(idOf(row.data?.object))?.customer), ...ofInvoice(invoices.get(idOf(row.data?.object?.latest_invoice)))],
  }
}

/** Customers in the order they were captured; those that share a record are one group. */
function groups(rows) {
  const parent = new Map(), owners = ownership(rows)
  const root = id => {
    if (!parent.has(id)) parent.set(id, id)
    let at = id
    while (parent.get(at) !== at) at = parent.get(at)
    for (let next = id; next !== at;) { const after = parent.get(next); parent.set(next, at); next = after }
    return at
  }
  const placed = []
  for (const name of OWNED) rows[name].forEach((row, index) => {
    // A record that names nobody still travels, so its refusal is still shown.
    const [first = '', ...others] = owners[name](row).filter(Boolean)
    for (const other of others) parent.set(root(other), root(first))
    placed.push({ name, row, index, owner: first })
  })
  const found = new Map()
  for (const { name, row, index, owner } of placed) {
    const key = root(owner), group = found.get(key) ?? { customer: owner, rows: {}, bytes: {} }
    ;(group.rows[name] ??= []).push({ row, index })
    group.bytes[name] = (group.bytes[name] ?? 0) + bytesOf(row) + 1
    found.set(key, group)
  }
  return [...found.values()]
}

/**
 * `files` is { customers: { object: 'list', data: [...] }, ... }. No list a part
 * owns is longer than `invoicesPerPart`, and none is larger than `bytesPerFile`
 * once written with JSON.stringify. A group is never cut: one customer with more
 * invoices than that is a part of its own, and one too large for a file is refused.
 */
export function splitCapture(files, { invoicesPerPart, bytesPerFile }) {
  if (!(invoicesPerPart >= 1) || !(bytesPerFile >= 1)) throw new Error('splitCapture needs invoicesPerPart and bytesPerFile, both at least 1')
  const rows = Object.fromEntries(OWNED.map(name => [name, files[name]?.data ?? []]))
  const envelope = Object.fromEntries(OWNED.filter(name => files[name]).map(name => [name, bytesOf({ ...files[name], data: [] })]))
  for (const name of CATALOGUE) if (files[name] && bytesOf(files[name]) > bytesPerFile) throw new Error(`${name} is larger than ${bytesPerFile} bytes, and every part needs all of it`)
  const parts = []
  let open = null
  for (const group of groups(rows)) {
    const names = Object.keys(group.rows)
    const large = names.find(name => envelope[name] + group.bytes[name] > bytesPerFile)
    if (large) throw new Error(`The ${large} of ${group.customer || 'records that name no customer'} alone are larger than ${bytesPerFile} bytes`)
    const fits = open && names.every(name => (open.rows[name]?.length ?? 0) + group.rows[name].length <= invoicesPerPart && envelope[name] + (open.bytes[name] ?? 0) + group.bytes[name] <= bytesPerFile)
    if (!fits) parts.push(open = { rows: {}, bytes: {} })
    for (const name of names) {
      ;(open.rows[name] ??= []).push(...group.rows[name])
      open.bytes[name] = (open.bytes[name] ?? 0) + group.bytes[name]
    }
  }
  if (!parts.length) parts.push({ rows: {}, bytes: {} })
  const catalogue = Object.fromEntries(CATALOGUE.filter(name => files[name]).map(name => [name, files[name]]))
  const manifestExtra = { seat_prices: seatPrices(rows.subscriptions) }, digits = String(parts.length).length
  return parts.map((part, number) => ({
    name: `part-${String(number + 1).padStart(digits, '0')}`,
    files: { ...catalogue, ...Object.fromEntries(OWNED.filter(name => files[name]).map(name => [name, { ...files[name], data: (part.rows[name] ?? []).sort((a, b) => a.index - b.index).map(entry => entry.row) }])) },
    manifestExtra,
  }))
}
