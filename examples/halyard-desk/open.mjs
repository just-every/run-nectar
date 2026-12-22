// Opens a disposable installation with Halyard Desk's book as it stood on the
// morning of Monday 30 November 2026. Everything goes through the public
// doors, as the owner. The only fakes are the mail and card networks.
import assert from 'node:assert/strict'
import { harness } from '../../tests/nectar/harness.mjs'
import { applyPolicy } from '../../tests/nectar/policy-helper.mjs'
import { pairedAgent } from '../../tests/nectar/billing-summary.mjs'
import { prepaidRefundEdge } from '../../tests/nectar/prepaid-refunds.mjs'
import { listedDoor } from '../../src/modules/agent-door/conformance/discovery.mjs'
import { company, customers, plans } from './book.mjs'

export async function openBook(serverDirectory = 'dist/server') {
  const cards = prepaidRefundEdge()
  const h = await harness({ serverDirectory, localTime: '2026-10-01T15:00:00Z', stripeFetch: cards.fetch, stripeSecret: 'synthetic-nectar-1' })
  try {
    assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Robin Vale' } })).status, 303)
    const owner = await h.signIn(h.vars.OWNER_EMAIL)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    const api = (path, body, status) => h.api(path, owner, body, status)
    await api('business.configure', company)
    await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CO', tax_mode: 'no_tax', tax_note: 'Invented company, no tax' })
    await api('tax.review', { revision: (await api('business')).revision })
    await applyPolicy(h, owner, 'credit.policy', { two_person_above: '500' })
    const prices = {}
    for (const { code, name, ...price } of plans) {
      const { id: product } = await api('product.create', { code, name })
      prices[code] = (await api('price.create', { product, ...price, taxable: false })).id
    }
    const ids = {}
    for (const row of customers) {
      const { id } = await api('customer.create', { external_id: row.account, name: row.name, billing_email: row.email })
      const sub = await api('subscription.create', { customer: id, start_date: row.start, anchor_day: 1, price: [prices[row.plan]], quantity: [String(row.seats)] })
      ids[row.account] = { id, subscription: sub.id }
    }
    // Two accounts pay by saved card. The card network below is synthetic.
    await h.advanceClock('2026-11-01T14:00:00Z')
    const card = { 'HD-06': 1, 'HD-12': 3 }
    for (const [account, n] of Object.entries(card)) await api('collection.customer.bind', { customer: ids[account].id,
      account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: `synthetic-nectar-native-customer-${n}`, confirm: true })
    // The owner's standing instruction: issue clean invoices at 06:00.
    const policy = await api('invoice.automation.prepare', { enabled: true, hour: 6 })
    await api('invoice.automation.decide', { request: policy.request, decision: 'approved', confirm_single: true })
    const tick = async time => {
      await h.advanceClock(time)
      const r = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(time)}&cron=${encodeURIComponent('* * * * *')}`)
      assert.equal(r.status, 200, await r.text())
    }
    await tick('2026-11-01T14:00:00Z')
    const october = (await api('invoices')).data
    assert.equal(october.length, 28)
    // Everyone paid October by transfer except Juniper Vets, still owing.
    await h.advanceClock('2026-11-12T18:00:00Z')
    for (const row of customers.filter(row => row.start === '2026-10-01' && row.account !== 'HD-10')) {
      const invoice = october.find(i => i.customer_id === ids[row.account].id)
      const amount = (invoice.total_cents / 100).toFixed(2)
      const { payment } = await api('payment.record', { customer: invoice.customer_id, amount, received_on: '2026-11-12', method: 'bank_transfer', reference: `ACH-1112-${row.account}` })
      await api('payment.allocate', { payment, invoice: invoice.id, amount })
    }
    const { key } = await api('credential.issue', { name: 'Billing agent', scopes: ['prepare'] })
    await h.advanceClock('2026-11-30T15:00:00Z')
    const door = await pairedAgent(h, owner)
    await listedDoor(door)
    return { h, owner, cards, tick, key, door, ids, prices }
  } catch (error) { await h.close(); throw error }
}
