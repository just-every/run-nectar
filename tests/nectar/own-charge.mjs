// Stripe announces a charge Nectar asked for itself, before Nectar has saved the answer.
import assert from 'node:assert/strict'

export async function ownChargeFlow(h, owner, edge, { deliver, customer }) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const native = edge.recovery.native, noon = Date.parse('2026-10-22T12:00:00Z')
  const clock = minutes => h.advanceClock(new Date(noon + minutes * 60000).toISOString())
  const failures = async () => (await api('processor-events')).events.filter(row => row.status === 'failed').length
  const bill = async () => {
    const { charge } = await api('charge.add', { customer, amount: '70', description: 'Onboarding', taxable: false, effective_date: '2026-10-22' })
    const { id } = await api('invoice.manual', { customer, charges: [charge], service_date: '2026-10-22' })
    await api('invoice.approve', { invoice: id, acknowledge: true })
    await api('invoice.finalise', { invoice: id, issue_date: '2026-10-22' })
    return id
  }
  const money = async invoice => {
    const row = await api(`invoices/${invoice}`)
    return [row.balanceCents, row.paidCents, row.allocations.length]
  }
  /** Stripe's messages arrive while Nectar still waits for its answer, which may never come. */
  const announced = async (lost, confirm) => {
    const messages = []
    native.capturedAt(new Date(noon).toISOString())
    native.whenCharged(async (intent, charge) => {
      if (lost) native.losePayment()
      edge.objects.set(charge.id, charge)
      messages.push(edge.event(`${intent.id}-announced`, 'payment_intent.succeeded', intent), edge.event(`${charge.id}-announced`, 'charge.succeeded', charge))
      for (const message of messages) assert.equal((await deliver(message, { status: 409 })).error, 'processor_collection_in_progress')
    })
    return { answer: await confirm(), messages }
  }
  const prepare = invoice => api('collection.prepare', { invoice })
  const ways = {
    'one yes': async (invoice, lost) => {
      const prepared = await prepare(invoice)
      return announced(lost, () => api('collection.confirm', prepared.instructions.confirm))
    },
    'a second yes after Stripe turned the first request away': async (invoice, lost) => {
      const prepared = await prepare(invoice)
      native.turnAway((method, path) => method === 'POST' && path === '/payment_intents')
      const unsent = await api('collection.confirm', prepared.instructions.confirm)
      native.turnAway(null)
      assert.deepEqual([unsent.status, unsent.error_code], ['uncertain', 'native_payment_not_sent'])
      return announced(lost, () => api('collection.confirm', unsent.instructions.confirm))
    },
    'a second yes for the new card after the bank refused the first': async (invoice, lost) => {
      const prepared = await prepare(invoice), saved = native.customers.get(edge.recovery.customerRef)
      native.refuseNext('card_declined', 'expired_card')
      const refused = await api('collection.confirm', prepared.instructions.confirm)
      assert.equal(refused.status, 'declined')
      saved.method += '-new'; native.newCards.add(saved.method)
      const review = await api('collection.recovery.prepare', refused.instructions.prepareNewCard)
      return announced(lost, () => api('collection.recovery.confirm', review.instructions.reconfirm))
    },
  }
  const before = await failures()
  for (const [way, charge] of Object.entries(ways)) {
    await clock(0)
    const paid = await bill(), first = await charge(paid, false)
    assert.equal(first.answer.status, 'collected', `${way}: the charge settles although its message came first`)
    for (const message of first.messages) assert.equal((await deliver(message)).replayed, false)
    assert.deepEqual(await money(paid), [0, 7000, 1], way)

    // The answer never arrives. The message, sent again, records the money; the charge then settles with that payment.
    const unsure = await bill(), second = await charge(unsure, true)
    assert.equal(second.answer.status, 'uncertain')
    assert.deepEqual(await money(unsure), [7000, 0, 0])
    await clock(11)
    await Promise.all(second.messages.map(message => deliver(message, { delta: 660 })))
    assert.deepEqual(await money(unsure), [0, 7000, 1], `${way}: money taken is recorded without anybody asking`)
    const settled = await api('collection.reconcile', { request: second.answer.id })
    assert.deepEqual([settled.status, settled.payment_id], ['collected', (await api(`invoices/${unsure}`)).allocations[0].payment_id], way)
    assert.deepEqual(await money(unsure), [0, 7000, 1], `${way}: one charge is one payment`)
  }
  assert.equal(await failures(), before, 'Nothing failed, so nobody is alerted')
  await clock(0)
}
