// Captures every Stripe list a move-in reads, each to its end, including the
// lists Stripe cuts short inside another object.
import { StripeRefusal } from './stripe.mjs'

/** File name in the capture, Stripe's list, and the name the restricted key's permission has in the Dashboard. */
export const LISTS = {
  customers: { path: '/v1/customers', permission: 'Customers' },
  products: { path: '/v1/products', permission: 'Products' },
  prices: { path: '/v1/prices', permission: 'Prices' },
  coupons: { path: '/v1/coupons', params: { 'expand[]': 'data.applies_to' }, permission: 'Coupons' },
  meters: { path: '/v1/billing/meters', permission: 'Billing meters' },
  subscriptions: { path: '/v1/subscriptions', params: { status: 'all', 'expand[]': 'data.discounts' }, permission: 'Subscriptions',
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

export async function capture(stripe, say, names = Object.keys(LISTS)) {
  const taken = await Promise.all(names.map(async name => {
    const { path, params, nested = [] } = LISTS[name]
    const rows = await stripe.list(path, params)
    for (const [field, source] of nested) for (const row of rows.filter(row => row[field]?.has_more)) {
      const [inner, more] = source(row)
      row[field] = { ...row[field], data: await stripe.list(inner, more, row[field]), has_more: false }
    }
    say(`  ${name}: ${rows.length}`)
    return [name, { object: 'list', url: path, has_more: false, data: rows }]
  }))
  return Object.fromEntries(taken)
}

export const manifestFor = (files, capturedAt, more = {}) => ({ source: 'stripe', captured_at: capturedAt, files: Object.fromEntries(Object.entries(files).map(([name, list]) => [name, { count: list.data.length, has_more: false }])), ...more })
