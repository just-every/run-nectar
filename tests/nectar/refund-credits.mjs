// A refund made in the processor reaches revenue once, through the credit a
// person issues for it. Taxed card invoices, real Worker and store; only the
// processor's network answers are synthetic.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'

const BASE = Date.parse('2026-10-22T12:00:00Z')
const NONE = { count: 0, amountCents: 0, beforeTaxCents: 0, taxCents: 0 }

export async function refundCreditFlow(h, owner, edge, deliverEvent) {
  let now = BASE
  const api = (path, body, status) => h.api(path, owner, body, status)
  const clock = async instant => { now = Date.parse(instant); await h.advanceClock(instant) }
  const seconds = () => now / 1000
  const deliver = event => deliverEvent(h, event, { delta: (now - BASE) / 1000 })
  await clock('2026-11-10T12:00:00Z')
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '8', tax_note: 'Synthetic refund credits' })
  await api('tax.review', { revision: (await api('business')).revision })
  await api('access.give', { email: 'refund-finance@example.test', name: 'Robin Finance', role: 'finance' })
  const finance = await h.signIn('refund-finance@example.test', { requested: true })
  const agent = { bearer: (await api('credential.issue', { name: 'Bookkeeping agent', scopes: ['prepare'] })).key }
  const customer = (await api('customer.create', { external_id: 'refund-credits', name: 'Heron Books', billing_email: 'ap@heron.example' })).id
  await api('collection.customer.bind', { customer, account_ref: edge.account, stripe_customer_ref: edge.customerRef, confirm: true })

  const paidInvoice = async tag => {
    const date = '2026-11-10'
    const { charge } = await api('charge.add', { customer, amount: '1000', description: tag, taxable: true, effective_date: date })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: date })
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: date })
    const source = edge.seed(id, 108000, tag)
    for (const object of [source.charge, source.transaction]) object.created = seconds()
    await deliver(edge.event(`paid-${tag}`, 'charge.succeeded', source.charge, seconds()))
    assert.equal((await api(`invoices/${id}`)).balanceCents, 0)
    return { id, source }
  }
  const refundOf = async ({ source }, id, amount, status = 'succeeded') => {
    const refund = { object: 'refund', id, charge: source.charge.id, payment_intent: source.intent.id, status, amount, currency: 'usd', created: seconds(), livemode: false, balance_transaction: `txn-${id}` }
    edge.objects.set(id, refund)
    edge.transactions.set(refund.balance_transaction, { object: 'balance_transaction', id: refund.balance_transaction, type: 'refund', source: id, amount: -amount, fee: 0, net: -amount, currency: 'usd', status: 'available', created: seconds(), available_on: seconds() })
    await deliver(edge.event(`event-${id}-${status}`, 'refund.created', refund, seconds()))
    return refund
  }
  const journal = (month, who = agent) => h.api(`revenue-journal?period=${month}`, who)
  const month = async period => {
    const [book, refunds, tax] = await Promise.all([journal(period), api(`reports/refunds?period=${period}`), api(`reports/tax?period=${period}`)])
    return { revenue: book.entries.find(row => row.account === 'recognized-revenue')?.creditCents ?? 0, refunds: refunds.totalCents, tax: tax.totalCents, open: book.refundsNotCredited ?? NONE }
  }
  const credit = (invoice, amount, more = {}, status) => api('credit.issue', { invoice, amount, reason: 'Goods returned', ...more }, status)

  const first = await paidInvoice('first'), late = await paidInvoice('late'), twins = await paidInvoice('twins')
  await clock('2026-11-20T12:00:00Z')

  // An unconfirmed refund changes and marks nothing, and cannot be credited.
  const refund = await refundOf(first, 'refund-first', 10000, 'pending')
  assert.deepEqual(await month('2026-11'), { revenue: 300000, refunds: 0, tax: 24000, open: NONE })
  assert.equal((await credit(first.id, '100.00', {}, 409)).error, 'exceeds_balance')
  assert.equal((await credit(first.id, '100.00', { refund: refund.id }, 404)).error, 'refund_not_found')

  // Confirmed: cash moves, revenue says it is not final, and an agent can read the request a person sends.
  refund.status = 'succeeded'
  await deliver(edge.event('event-first-confirmed', 'refund.updated', refund, seconds()))
  // A message read before that and saved after it still says pending; the refund stays confirmed.
  refund.status = 'pending'
  await deliver(edge.event('event-first-overtaken', 'refund.updated', refund, seconds()))
  refund.status = 'succeeded'
  const open = { count: 1, amountCents: -10000, beforeTaxCents: -9259, taxCents: -741 }
  assert.deepEqual(await month('2026-11'), { revenue: 300000, refunds: -10000, tax: 24000, open })
  const [listed] = (await journal('2026-11')).refunds
  assert.deepEqual([listed.reference, listed.date, listed.credited, listed.beforeTaxCents, listed.taxCents], [refund.id, '2026-11-20', false, -9259, -741])
  assert.match(await (await h.raw('/app/exports/revenue-journal.csv?period=2026-11', { cookie: owner })).text(), /refund-not-credited/)
  assert.match(await h.page('/app/revenue?period=2026-11', owner), /Revenue is not final/)
  assert.match(await h.page(`/app/invoices/${first.id}`, owner), /Refunds not credited yet/)
  await h.api('credit.issue', agent, { invoice: first.id, amount: '100.00', reason: 'Not mine to issue' }, 403)
  assert.deepEqual((await credit(first.id, '50.00', {}, 409)).detail.refundsNotCredited, [{ refund: refund.id, amountCents: 10000 }])

  // Two people at once issue one credit; the request the agent read then replays.
  const request = JSON.parse(listed.next.match(/\{.*\}/)[0])
  const answers = await Promise.all([1, 2].map(() => h.raw('/api/nectar/credit.issue', { cookie: owner, body: request })))
  assert.ok(answers.some(answer => answer.status === 200))
  assert.equal((await credit(first.id, '100.00', { refund: refund.id })).replayed, true)
  await credit(first.id, '100.00', {}, 409)
  assert.deepEqual(await month('2026-11'), { revenue: 290741, refunds: -10000, tax: 23259, open: NONE })
  const settled = await api(`invoices/${first.id}`)
  assert.deepEqual([settled.balanceCents, settled.credits.length], [0, 1])

  // Equal refunds are told apart by reference. Above the owner's limit a second person approves.
  await refundOf(twins, 'refund-twin-a', 54000)
  await refundOf(twins, 'refund-twin-b', 54000)
  assert.equal((await credit(twins.id, '540.00', {}, 409)).error, 'refund_required')
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '200.00' })
  assert.equal((await credit(twins.id, '540.00', { refund: 'refund-twin-a' }, 409)).error, 'second_approver_required')
  for (const reference of ['refund-twin-a', 'refund-twin-b']) {
    const prepared = await api('credit.prepare', { invoice: twins.id, amount: '540.00', refund: reference, reason: 'Order returned' })
    const waiting = (await h.api(`invoices/${twins.id}`, agent)).refunds.find(row => row.id === prepared.request)
    assert.deepEqual([waiting.status, waiting.delivery, waiting.mode], ['pending', 'sent', 'test'], 'The money already went back while its credit waits')
    await api('invoice.refund.execute', { refund: prepared.request, confirm: true }, 409)
    await api('credit.approve', { request: prepared.request }, 409)
    await h.api('credit.approve', finance, { request: prepared.request })
    await h.api('credit.approve', finance, { request: prepared.request }, 409)
  }
  assert.deepEqual(await month('2026-11'), { revenue: 190741, refunds: -118000, tax: 15259, open: NONE })

  // Credited after its month closed: that month stays byte for byte and the first open month carries it.
  await clock('2026-11-22T12:00:00Z')
  await refundOf(late, 'refund-late', 10000)
  await clock('2026-12-03T12:00:00Z')
  await api('revenue.close', { period: '2026-11' })
  const books = async () => Promise.all(['exports/revenue-journal', 'exports/revenue', 'exports/reports/tax', 'exports/reports/credits'].map(async path => {
    const answer = await h.raw(`/app/${path}.csv?period=2026-11`, { cookie: owner })
    assert.equal(answer.status, 200)
    return answer.text()
  }))
  const frozen = await books(), entries = (await journal('2026-11')).entries
  assert.deepEqual((await month('2026-12')).open, open)
  const issued = await credit(late.id, '100.00')
  assert.deepEqual(await books(), frozen)
  assert.deepEqual((await journal('2026-11')).entries, entries)
  const december = await journal('2026-12')
  assert.deepEqual(december.sources.filter(row => row.creditId === issued.credit).map(row => [row.period, row.adjustedFrom, row.amountCents]), [['2026-12', '2026-11', -9259], ['2026-12', '2026-11', -9259]])
  assert.deepEqual([december.refundsNotCredited, december.refunds.map(row => [row.reference, row.date, row.revenuePeriod, row.creditId])], [NONE, [['refund-late', '2026-11-22', '2026-12', issued.credit]]])
  assert.equal((await api('reports/refunds?period=2026-11')).totalCents, -128000)
  assert.equal((await api('reports/refunds?period=2026-12')).totalCents, 0)
  assert.deepEqual([(await api('reports/tax?period=2026-12')).totalCents, (await api('reports/credits?period=2026-12')).totalCents], [-741, 10000])

  // The processor fails a refund after its credit: the cash is gone from the report, the credit stays and says why.
  refund.status = 'failed'
  await deliver(edge.event('event-first-failed', 'refund.updated', refund, seconds()))
  assert.equal((await api('reports/refunds?period=2026-11')).totalCents, -118000)
  const failed = (await journal('2026-11')).refunds.find(row => row.reference === refund.id)
  assert.deepEqual([failed.credited, failed.blocked], [true, 'credited_refund_failed'])
  assert.deepEqual((await h.api(`invoices/${first.id}`, agent)).refunds.map(row => [row.delivery, row.cashAmountCents]), [['failed', 0]])
  assert.deepEqual((await journal('2026-11')).entries, entries)

  // Sent again for the same amount, the new refund takes over that credit instead of asking for a second.
  const again = await refundOf(first, 'refund-first-again', 10000)
  const retried = await journal('2026-12')
  assert.deepEqual([retried.refundsNotCredited, retried.refunds.find(row => row.reference === again.id).creditId], [NONE, failed.creditId])
  assert.equal((await credit(first.id, '100.00', { refund: again.id })).replayed, true)
  assert.equal((await api('reports/refunds?period=2026-12')).totalCents, -10000)

  // A card taken at the desk, refunded at the card company. Its report may come after the person's record, before it, or never.
  await clock('2027-01-05T12:00:00Z')
  const deskPaid = async (tag, reported = true) => {
    const { charge } = await api('charge.add', { customer, amount: '100', description: tag, taxable: true, effective_date: '2027-01-05' })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: '2027-01-05' })
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: '2027-01-05' })
    const { payment } = await api('payment.record', { customer, amount: '108', received_on: '2027-01-05', method: 'card_external', reference: `TERMINAL-${tag}` })
    await api('payment.allocate', { payment, invoice: id, amount: '108' })
    const source = reported ? edge.seed(id, 10800, tag) : null
    if (source) for (const object of [source.charge, source.transaction]) object.created = seconds()
    return { id, payment, source }
  }
  const returned = ({ id, payment }, reference, status) => api('payment.return', { payment, invoice: id, amount: '54', returned_on: '2027-01-05', reference, reason: 'Half a day cancelled' }, status)
  const reportedInPayout = async ({ source }, id) => {
    const made = { object: 'refund', id, charge: source.charge.id, payment_intent: source.intent.id, status: 'succeeded', amount: 5400, currency: 'usd', created: seconds(), livemode: false, balance_transaction: `txn-${id}` }
    const entry = (reference, type, of, net) => edge.transactions.set(reference, { object: 'balance_transaction', id: reference, type, source: of, amount: net, fee: 0, net, currency: 'usd', status: 'available', created: seconds(), available_on: seconds() })
    edge.objects.set(id, made)
    entry(made.balance_transaction, 'refund', id, -5400)
    const net = edge.transactions.get(source.transaction.id).net - 5400
    const payout = { object: 'payout', id: `payout-${id}`, status: 'paid', amount: net, currency: 'usd', automatic: true, livemode: false, balance_transaction: `txn-payout-${id}`, created: seconds(), arrival_date: seconds() }
    edge.objects.set(payout.id, payout)
    entry(payout.balance_transaction, 'payout', payout.id, -net)
    edge.payoutMembers.set(payout.id, [source.transaction.id, made.balance_transaction, payout.balance_transaction])
    await deliver(edge.event(`event-${payout.id}`, 'payout.paid', payout, seconds()))
  }
  const january = async () => { const { refunds, tax, open } = await month('2027-01'); return [refunds, tax, open.count] }
  const never = await deskPaid('never', false), after = await deskPaid('after'), before = await deskPaid('before')
  const cannotSend = await api('invoice.refund.preview', { invoice: never.id, amount: '54', destination: 'original' }, 409)
  assert.equal(cannotSend.error, 'verified_card_capture_required')
  assert.match(cannotSend.next, /refunds it at the card company.*Record a returned payment.*payment\.return.*refund reference/, 'the refusal names what does record this refund')
  const record = await returned(never, 'TERMINAL-R1')
  assert.deepEqual([record.status, record.taxCents, record.evidence.basis], ['completed', 400, 'person_record'])
  assert.match(record.creditNumber, /^PAY-CN-\d{6}$/, 'A prefix typed with its dash gives one dash')
  assert.equal((await returned(never, 'TERMINAL-R1')).id, record.id)
  assert.deepEqual(await january(), [-5400, 2000, 0])
  await returned(after, 're_after1')
  await reportedInPayout(after, 're_after1')
  assert.deepEqual(await january(), [-10800, 1600, 0], 'The card company’s later report is the same refund')
  await reportedInPayout(before, 're_before1')
  assert.deepEqual((await returned(before, 'TERMINAL-R3', 409)).detail.refundsNotCredited, [{ refund: 're_before1', amountCents: 5400 }])
  assert.equal((await credit(before.id, '54.00', { refund: 're_before1' })).taxCents, 400)
  assert.equal((await returned(before, 're_before1', 409)).error, 'refund_already_credited')
  assert.deepEqual(await january(), [-16200, 1200, 0])

  // Erasing the customer keeps each refund and its credit as one.
  const erasure = await api('erasure.request', { customer, reason: 'Synthetic erasure' })
  await api('erasure.verify', { request: erasure.id, reason: 'Synthetic identity check', evidence: { filename: 'identity.txt', type: 'text/plain', base64: Buffer.from('Synthetic').toString('base64') } })
  await api('erasure.approve', { request: erasure.id, confirm: true })
  assert.equal((await api('reports/refunds?period=2026-11')).totalCents, -118000)
  const kept = await journal('2026-11')
  assert.deepEqual([kept.refundsNotCredited, kept.refunds.length, kept.refunds.every(row => row.credited)], [NONE, 4, true])
  // Financial removal at the end of retention is not stopped by a refund and its credit naming each other.
  await clock('2034-06-01T12:00:00Z')
  assert.equal((await api('erasure.purge', {})).removed.length, 1)
  assert.ok(edge.calls.every(call => call.method === 'GET'), 'Crediting a refund sends no money')
}
