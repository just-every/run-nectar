// Captures every Stripe list a move-in reads, each to its end, including the
// lists Stripe cuts short inside another object.
import { StripeRefusal } from './stripe.mjs'

/** File name in the capture, Stripe's list, and the name the restricted key's permission has in the Dashboard. */
export const LISTS = {
  customers: { path: '/v1/customers', permission: 'Customers' },
  products: { path: '/v1/products', permission: 'Products' },
  // Stripe lists prices still on sale. Customers go on paying the archived ones.
  prices: { path: '/v1/prices', each: [{ active: true }, { active: false }], permission: 'Prices' },
  coupons: { path: '/v1/coupons', params: { 'expand[]': 'data.applies_to' }, permission: 'Coupons' },
  meters: { path: '/v1/billing/meters', permission: 'Billing meters' },
  subscriptions: { path: '/v1/subscriptions', params: { status: 'all', 'expand[]': 'data.discounts.source.coupon' }, permission: 'Subscriptions',
    nested: [['items', row => ['/v1/subscription_items', { subscription: row.id }]]] },
  invoices: { path: '/v1/invoices', params: { 'expand[]': 'data.payments' }, permission: 'Invoices',
    nested: [['lines', row => [`/v1/invoices/${row.id}/lines`]], ['payments', row => ['/v1/invoice_payments', { invoice: row.id }]]] },
  credit_notes: { path: '/v1/credit_notes', permission: 'Credit notes', nested: [['lines', row => [`/v1/credit_notes/${row.id}/lines`]]] },
  payments: { path: '/v1/charges', permission: 'Charges and refunds' },
  refunds: { path: '/v1/refunds', permission: 'Charges and refunds' },
  disputes: { path: '/v1/disputes', permission: 'Disputes' },
}

/** Asks each list for one row, so that every missing permission is named at once. */
export async function missingPermissions(stripe) {
  const answers = await Promise.all(Object.values(LISTS).map(async ({ path, permission }) => {
    try { await stripe.read(path, { limit: 1 }) }
    catch (error) {
      if (error instanceof StripeRefusal && error.status === 403) return `${permission}: Read. ${error.message}`
      throw error
    }
  }))
  return answers.filter(Boolean)
}

/** A deleted plan or coupon is gone from Stripe's lists and lives on inside each subscription that uses it. */
function addDeleted(files, say) {
  const held = {
    prices: files.subscriptions.data.flatMap(row => row.items?.data ?? []).map(item => item.price),
    coupons: files.subscriptions.data.flatMap(row => row.discounts ?? []).map(discount => discount?.source?.coupon),
  }
  for (const [name, values] of Object.entries(held)) {
    const listed = new Set(files[name].data.map(row => row.id)), missing = new Map(values.filter(value => value?.id && !listed.has(value.id)).map(value => [value.id, value]))
    files[name].data.push(...missing.values())
    if (missing.size) say(`  ${name}: ${missing.size} more, deleted in Stripe and still used by a subscription`)
  }
}

export async function capture(stripe, say, names = Object.keys(LISTS)) {
  const taken = await Promise.all(names.map(async name => {
    const { path, params, each = [params], nested = [] } = LISTS[name]
    const rows = (await Promise.all(each.map(only => stripe.list(path, only)))).flat()
    for (const [field, source] of nested) for (const row of rows.filter(row => row[field]?.has_more)) {
      const [inner, more] = source(row)
      row[field] = { ...row[field], data: await stripe.list(inner, more, row[field]), has_more: false }
    }
    say(`  ${name}: ${rows.length}`)
    return [name, { object: 'list', url: path, has_more: false, data: rows }]
  }))
  const files = Object.fromEntries(taken)
  if (files.subscriptions && files.prices && files.coupons) addDeleted(files, say)
  return files
}

export const manifestFor = (files, capturedAt, more = {}) => ({ source: 'stripe', captured_at: capturedAt, files: Object.fromEntries(Object.entries(files).map(([name, list]) => [name, { count: list.data.length, has_more: false }])), ...more })
