// One customer who left the company's newsletter: their bill, a failed card notice, the receipt and a win-back, each read
// where it leaves the Worker for the Business relay.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { saidStopElsewhere } from './business-relay.mjs'

/** `stripe` is the processor fake of the calling journey, `today` its local day, and `policy` a card recovery policy. */
export async function optedOutMail(h, owner, { stripe, today, instant, policy }) {
  const api = (path, body, status) => h.api(path, owner, body, status), { relay } = h
  const email = 'left-the-newsletter@example.test', ref = 'synthetic-nectar-opted-out', method = `${ref}-card`
  await saidStopElsewhere(h, email)
  const configure = async (kind, extra = {}) => {
    const { revision } = (await api('billing-notices')).settings.find(row => row.kind === kind)
    return { kind, sender: 'nectar', revision, confirm: true, ...extra }
  }
  await applyPolicy(h, owner, 'billing.notice.configure', await configure('invoice_issued'))
  await api('billing.notice.configure', await configure('payment_receipt', { language: 'en' }))

  // A subscription whose card fails on its first bill.
  stripe.customers.set(ref, { account: 1, method })
  stripe.rules.set(method, { code: 'stolen_card', recoverAt: Infinity })
  const product = (await api('product.create', { code: 'opted-out', name: 'Birch workspace' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '100', taxable: false })).id
  const customer = (await api('customer.create', { external_id: 'opted-out', name: 'Birch Studio', billing_email: email, language: 'en' })).id
  await api('collection.customer.bind', { customer, account_ref: 'synthetic-nectar-native-account-1', stripe_customer_ref: ref, confirm: true })
  const sub = (await api('subscription.create', { customer, start_date: '2026-10-01', price: [price], quantity: ['1'] })).id
  const read = () => api(`subscriptions/${sub}?include_state=true`)
  const { term } = await api('term.prepare', { subscription: sub, revision: (await read()).revision, term_start: '2026-10-01', months: 12, auto_renew: true, notice_days: 30, uplift_percent: '0' })
  await api('term.decide', { term, decision: 'approved', confirm_single: true })
  const run = await api('billrun.prepare', { period: '2026-10' })
  const invoice = (await api(`runs/${run.id}`)).invoices.find(row => row.subscription_id === sub).id
  const collection = await api('automatic.collection.prepare', { invoice, issue_date: today, enable_retries: true })
  const session = await api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  assert.equal((await h.raw(`/portal/automatic-collections/${collection.id}?session=${encodeURIComponent(session.token)}`, { body: { request: collection.id, basis_hash: collection.basis, accept: true } })).status, 200)
  await api('automatic.collection.decide', { request: collection.id, basis_hash: collection.basis, decision: 'approved', confirm: true, confirm_single: true })
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: today })
  const tick = async cron => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${instant}&cron=${encodeURIComponent(cron)}`)).status, 200)
  await tick('* * * * *')

  const series = await api('dunning.enroll', { invoice, policy, confirm: true })
  const failed = await api('dunning.mail.prepare', { series: series.id, step: 1, confirm: true })
  await api('dunning.mail.send', { delivery: failed.id, basis_hash: failed.basisHash, confirm: true })

  const { payment } = await api('payment.record', { customer, amount: '100', received_on: today, method: 'bank_transfer', reference: 'opted-out-paid' })
  await api('payment.allocate', { payment, invoice, amount: '100' })
  // At the relay's limit the receipt waits. One whose address changed meanwhile ends, and may be prepared again; the next
  // goes once by itself.
  const move = async billing_email => api('customer.update', { customer, revision: (await api(`customers/${customer}`)).revision, name: 'Birch Studio', billing_email, language: 'en' })
  const waits = async () => {
    const receipt = await api('billing.notice.prepare', { kind: 'payment_receipt', invoice, confirm: true })
    relay.limited.set(email, 60)
    assert.equal((await api('billing.notice.send', { notice: receipt.id, basis_hash: receipt.basis, confirm: true })).status, 'waiting')
    await tick('* * * * *')
    assert.equal(relay.calls.at(-1).status, 429)
    return receipt.id
  }
  const later = minutes => h.advanceClock(new Date(instant + minutes * 60_000).toISOString())
  const first = await waits()
  await move('moved-meanwhile@example.test')
  await later(1)
  await tick('* * * * *')
  await move(email)
  assert.notEqual(await waits(), first)
  await later(2)
  await Promise.all([tick('* * * * *'), tick('* * * * *')])
  await tick('* * * * *')

  // The offer to come back is news, so this person never sees it: Nectar asks the relay and does not write.
  const prior = (await api('retention')).policy
  const saved = await api('retention.policy.prepare', { ...prior, save_kind: 'discount', save_percent: 50, save_months: 2, winback_enabled: true, winback_days: 60, winback_percent: 30, winback_months: 3, enabled: true })
  await api('retention.policy.decide', { request: saved.request, decision: 'approved', confirm_single: true })
  await api('subscription.cancel', { subscription: sub, revision: (await read()).revision, mode: 'immediate', effective_date: today, reason: 'Synthetic end' })
  await tick('0 14 * * *')

  const theirs = relay.calls.filter(call => call.to === email)
  assert.deepEqual(theirs.map(call => [call.kind, call.status]), [['transactional', 202], ['transactional', 202], ['transactional', 429], ['transactional', 429], ['transactional', 202]])
  assert.ok(relay.list.asked.some(emails => emails.includes(email)))
  assert.equal((await api('retention')).offers.find(row => row.subscription_id === sub && row.kind === 'winback').mail_status, 'rejected')
}
