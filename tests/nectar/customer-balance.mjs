// INV-006 through public doors: an overpayment and a goodwill credit sit on the
// customer's balance ledger, apply to the next invoice, and the cash remainder
// is returned; GOV-002's limit governs grants and returns; RPT-002 balance
// reports, source drill-through, CSV and scheduled snapshots equal the ledger.
import assert from 'node:assert/strict'
import { applyPolicy, reviewer } from './policy-helper.mjs'
import { csvRows } from './financial-reports.mjs'

export const harnessOptions = () => ({ localTime: '2026-11-03T20:00:00Z' })

export async function customerBalanceFlow(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const people = {}
  for (const role of ['finance', 'accountant', 'collections']) { await api('access.give', { email: `balance-${role}@example.test`, name: `Bea ${role}`, role }); people[role] = await h.signIn(`balance-${role}@example.test`, { requested: true }) }
  const agent = { bearer: (await api('credential.issue', { name: 'Balance agent', scopes: ['prepare'] })).key }
  const customer = (await api('customer.create', { external_id: 'INV006', name: 'Brightwater Systems', billing_email: 'ap@brightwater.example' })).id
  const product = (await api('product.create', { code: 'inv006-platform', name: 'Balance platform' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '1000.00', taxable: false })).id
  await api('subscription.create', { customer, start_date: '2026-09-01', anchor_day: '1', price: [price] })
  const run = await api('billrun.prepare', { period: '2026-09' })
  const draft = (await api(`runs/${run.id}`)).invoices.find(row => row.customer_id === customer)
  await api('invoice.approve', { invoice: draft.id, acknowledge: true }); await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-10-01' })
  const first = draft.id
  const pay = async (amount, reference) => { await api('payment.record', { customer, amount, received_on: '2026-11-02', method: 'bank_transfer', reference }); return (await api('payments')).find(row => row.reference === reference).id }
  let announced
  const manual = async (amount, description) => {
    const charge = (await api('charge.add', { customer, amount, description, taxable: false, effective_date: '2026-10-15' })).charge
    const id = (await api('invoice.manual', { customer, charges: [charge], service_date: '2026-10-15' })).id
    announced = (await api(`invoices/${id}`)).automaticCredit
    await api('invoice.approve', { invoice: id, acknowledge: true }); await api('invoice.finalise', { invoice: id, issue_date: '2026-11-03' })
    return id
  }
  const balance = () => api(`customers/${customer}/balance`)
  // The ledger balances and RPT-002 equals it: balance report, each source's components, and the CSV.
  const parity = async expected => {
    const view = await balance(), report = await api(`reports/credit-balances?customer=${customer}`)
    assert.deepEqual([view.cashCents, view.goodwillCents, view.totalCents], expected)
    assert.equal(report.totalCents, view.totalCents, 'the balance report equals the credit ledger')
    for (const entry of report.entries.filter(row => row.sourceKind === 'customer_balance')) {
      const source = await api(`reports/credit-balances/${entry.invoiceId}?customer=${customer}`)
      assert.equal(source.components.reduce((n, c) => n + c.amountCents, 0), entry.amountCents, 'source drill-through ties to its entry')
    }
    const credits = { receipt: 0, goodwill: 0, debits: 0 }
    for (const row of view.ledger) { if (['receipt', 'goodwill'].includes(row.kind)) credits[row.kind] += row.amountCents; else credits.debits += row.amountCents }
    assert.equal(credits.receipt + credits.goodwill - credits.debits, view.cashCents + view.goodwillCents, 'the balance ledger balances')
    const rows = csvRows(await (await h.raw(`/app/exports/reports/credit-balances.csv?customer=${customer}`, { cookie: owner })).text())
    const total = Number(rows.find(row => row.source === 'TOTAL').amount)
    assert.equal(Math.round(total * 100), view.totalCents, 'the CSV total equals the credit ledger')
    assert.equal(Math.round(rows.filter(row => row.source !== 'TOTAL').reduce((n, row) => n + Number(row.amount), 0) * 100), view.totalCents, 'the CSV rows sum to the total')
    return view
  }

  // A $200 wire overpayment and a $100 goodwill credit.
  const wire = await pay('1200.00', 'INV006-WIRE')
  await api('payment.allocate', { payment: wire, invoice: first, amount: '1000.00' })
  assert.match(await h.page(`/app/invoices/${first}`, owner), /<\/h1><span class="tag[^"]*">Paid<\/span>/, 'A bill paid in full says so beside its number')
  assert.match(await h.page('/app/receivables', owner), /Money not on a bill yet[^]*?INV006-WIRE[^]*?200\.00[^]*?Ageing on/, 'the receivables page names money that no bill has taken')
  await parity([20000, 0, 20000])
  for (const who of [people.accountant, people.collections, agent]) for (const [action, body] of [['balance.goodwill', { customer, amount: '100', reason: 'x' }], ['balance.return', { customer, payment: wire, amount: '10', reason: 'x', reference: 'r' }], ['balance.prepare', { kind: 'goodwill', customer, amount: '1', reason: 'x' }], ['balance.approve', { request: 'none' }], ['balance.apply', { invoice: first }]]) await h.api(action, who, body, 403)
  await h.api('balance.goodwill', undefined, {}, 401)
  await api('balance.goodwill', { customer, amount: '0', reason: 'x' }, 400)
  await api('balance.goodwill', { customer, amount: '100.00', reason: 'Goodwill for the onboarding delay' })
  await parity([20000, 10000, 30000])

  // Both apply to the next invoice automatically; the cash remainder is refundable.
  // The owner turns that on beside the credit it is about, and the limit stays as it was.
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1000.00', support_limit: '25.00' })
  const [, offered] = (await h.page(`/app/customers/${customer}`, owner)).match(/<form[^>]*action="\/app\/do\/credit\.policy"[^>]*>([^]*?)<\/form>/)
  const previous = await api('policies/current')
  const pressed = new URLSearchParams([...offered.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]))
  assert.match((await h.raw('/app/do/credit.policy', { cookie: owner, form: pressed })).headers.get('location'), /^\/app\/settings/)
  assert.equal(pressed.get('balance_application'), 'automatic')
  assert.deepEqual(await api('policies/current'), previous, 'The form only requests a change')
  const asked = (await api('policies')).find(row => row.kind === 'credit' && row.status === 'pending')
  assert.ok((await h.page('/app/settings', owner)).includes(asked.id))
  await h.api('policy.decide', await reviewer(h, owner, asked.singleAllowed), { request: asked.id, decision: 'approved', confirm_single: asked.singleAllowed })
  const settled = await api('policies/current')
  assert.deepEqual([settled.balanceApplication, settled.creditLimitCents, settled.supportLimitCents], ['automatic', previous.creditLimitCents, previous.supportLimitCents], 'both limits stay')
  assert.match(await h.page(`/app/customers/${customer}`, owner), /name="balance_application" value="manual"/)
  const second = await manual('250.00', 'Workshop')
  const applied = await api(`invoices/${second}`)
  assert.deepEqual([applied.total_cents, applied.balanceCents, applied.creditedCents, applied.paidCents], [25000, 0, 10000, 15000], 'goodwill first, then cash, fully applied')
  assert.deepEqual([announced.usedCents, announced.leftDueCents], [applied.creditedCents + applied.paidCents, applied.balanceCents], 'the draft said what issue would use')
  assert.equal(applied.creditedCents + applied.paidCents + applied.balanceCents, applied.total_cents)
  await parity([5000, 0, 5000])
  await api('balance.return', { customer, payment: wire, amount: '60.00', reason: 'More than remains', reference: 'WIRE-OUT-0' }, 409)
  await api('balance.return', { customer, payment: wire, amount: '50.00', reason: 'Return the remaining overpayment', reference: 'WIRE-OUT-1' })
  await parity([0, 0, 0])
  // The same transfer typed again on the bill this payment also paid is still one transfer.
  assert.equal((await api('payment.return', { payment: wire, invoice: first, amount: '50.00', returned_on: '2026-11-03', reason: 'Typed again', reference: 'WIRE-OUT-1' }, 409)).error, 'return_reference_exists')
  assert.deepEqual((await api(`invoices/${first}`)).credits, [])
  assert.equal((await api('payments')).find(row => row.id === wire).unallocated_cents, 0)
  // Leaving with the data: the parts of each exported payment add up to what the customer paid.
  const exported = async payment => csvRows(await h.page('/app/exports/payments.csv', owner)).find(row => row.payment_id === payment)
  const amounts = text => JSON.parse(text).reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0), mine = await exported(wire)
  assert.deepEqual(JSON.parse(mine.refunds_json).map(row => [row.kind, row.amount, row.reference]), [['return', '50.00', 'WIRE-OUT-1']])
  assert.equal(amounts(mine.invoices_json) + amounts(mine.refunds_json) + Math.round(Number(mine.unallocated) * 100), Math.round(Number(mine.amount) * 100))

  // GOV-002 on the balance doors: a $1,500 return needs a second person; $900 needs one.
  const big = await pay('1500.00', 'INV006-BIG')
  assert.equal((await exported(big)).unallocated, '1500.00', 'money held for the customer is named')
  await h.api('balance.return', people.finance, { customer, payment: big, amount: '1500.00', reason: 'Direct', reference: 'W2' }, 409)
  await api('balance.return', { customer, payment: big, amount: '1500.00', reason: 'Owner direct', reference: 'W2' }, 409)
  const request = (await h.api('balance.prepare', people.finance, { kind: 'return', customer, payment: big, amount: '1500.00', reason: 'Return the duplicate wire', reference: 'WIRE-OUT-2', returned_on: '2026-11-02' })).request
  assert.equal((await h.api('balance.approve', people.finance, { request }, 409)).error, 'second_approver_required')
  for (const who of [people.accountant, people.collections, agent]) await h.api('balance.approve', who, { request }, 403)
  await parity([150000, 0, 150000])
  // The money left on 2 November, as the first person said. Whoever approves a day later does not move it.
  assert.deepEqual((await api('balance.approve', { request, returned_on: '2026-11-03' }, 409)).detail, { returnedOn: '2026-11-02' })
  await h.submit('balance.approve', owner, { request }, `/app/customers/${customer}`)
  await parity([0, 0, 0])
  const left = (await balance()).ledger.find(row => row.returnedOn)
  assert.deepEqual([left.amountCents, left.returnedOn, new Date(left.at).toISOString()], [150000, '2026-11-02', '2026-11-02T08:00:00.000Z'], 'Los Angeles midnight of that day')
  assert.equal((await api('balance.approve', { request }, 409)).error, 'balance_request_already_executed')
  const record = (await balance()).requests.find(row => row.id === request)
  assert.deepEqual([record.approval, record.preparedBy, record.approvedBy], ['two-person', 'balance-finance@example.test', 'owner@example.test'])
  const audit = JSON.parse((await api('audit')).find(row => row.action === 'balance.return' && row.subject === request).detail)
  assert.deepEqual([audit.preparedBy, audit.approvedBy], ['balance-finance@example.test', 'owner@example.test'], 'audit records both people')
  const nine = await pay('900.00', 'INV006-NINE')
  await h.submit('balance.return', people.finance, { customer, payment: nine, amount: '900.00', reason: 'Small return', reference: 'WIRE-OUT-3' }, `/app/customers/${customer}`)
  await parity([0, 0, 0])
  // One return for each payment and bank reference: sent twice at once, or approved after it was recorded.
  // Whichever of them saves first, and whether the others read before or inside its write, each says why it was refused.
  const together = body => Promise.all([0, 1, 2, 3].map(async () => {
    const response = await h.raw('/api/nectar/balance.return', { cookie: owner, body })
    return [response.status, (await response.json()).error]
  }))
  const once = [[200, undefined], ...Array(3).fill([409, 'return_reference_exists'])]
  for (let round = 0; round < 8; round++) assert.deepEqual((await together({ customer, payment: await pay('10.00', `INV006-RACE-${round}`), amount: '10.00', reason: 'Sent back', reference: `WIRE-OUT-RACE-${round}` })).sort(), once)
  await parity([0, 0, 0])
  const twice = await pay('300.00', 'INV006-TWICE')
  const sendBack = { customer, payment: twice, amount: '100.00', reason: 'Sent back', reference: 'WIRE-OUT-TWICE' }
  const waiting = (await h.api('balance.prepare', people.finance, { kind: 'return', ...sendBack })).request
  assert.deepEqual((await together(sendBack)).sort(), once)
  for (const [action, body] of [['balance.return', sendBack], ['balance.prepare', { kind: 'return', ...sendBack }], ['balance.approve', { request: waiting }]]) {
    assert.equal((await api(action, body, 409)).error, 'return_reference_exists')
  }
  await parity([20000, 0, 20000])
  // Another transfer has its own reference.
  await api('balance.return', { ...sendBack, amount: '200.00', reference: 'WIRE-OUT-TWICE-2' })
  await parity([0, 0, 0])
  // A changed policy leaves a saved request stale and moves nothing.
  const stale = await pay('1200.00', 'INV006-STALE')
  const pending = (await h.api('balance.prepare', people.finance, { kind: 'return', customer, payment: stale, amount: '1100.00', reason: 'Prepared before the policy changed', reference: 'WIRE-OUT-4' })).request
  await applyPolicy(h, owner, 'credit.policy', { two_person_above: '1200.00', balance_application: 'manual' })
  assert.equal((await api('balance.approve', { request: pending }, 409)).error, 'balance_request_stale')
  await parity([120000, 0, 120000])

  // Manual policy: the balance waits until an approver applies it.
  const third = await manual('80.00', 'Manual application')
  assert.deepEqual([announced, (await api(`invoices/${third}`)).balanceCents], [null, 8000])
  assert.match(await h.page(`/app/invoices/${third}`, owner), /Use this credit: \$80\.00/)
  assert.deepEqual(await api('balance.apply', { invoice: third }), { id: third, appliedCents: 8000 })
  assert.doesNotMatch(await h.page(`/app/invoices/${third}`, owner), /Use this credit/)
  assert.equal((await api(`invoices/${third}`)).balanceCents, 0)
  await api('balance.apply', { invoice: third }, 409)
  await parity([112000, 0, 112000])

  // Scheduled snapshots freeze the same balance and its sources.
  await api('report.schedule', { enabled: true, day: 5 })
  const tick = await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse('2026-11-05T20:00:00Z')}&cron=${encodeURIComponent('0 14 * * *')}`)
  assert.equal(tick.status, 200)
  const delivery = await api(`report-deliveries/${(await api('report-schedule')).deliveries[0].id}`)
  const frozen = delivery.reports.find(row => row.metric === 'credit-balances')
  assert.equal(frozen.totalCents, (await api('reports/credit-balances')).totalCents, 'the scheduled snapshot equals the balance report')
  assert.ok(delivery.sourceEvidence.some(source => source.metric === 'credit-balances' && source.detail.sourceKind === 'customer_balance'), 'frozen source evidence names the customer balance')
  assert.match(await h.page(`/app/customers/${customer}`, owner), /Credit balance/)
  console.log('INV-006 customer credit balance, application, returns and RPT-002 parity passed')
  return { customer }
}
