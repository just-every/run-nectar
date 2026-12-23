// One January for the British company of sales-ledger.mjs, sent to a new set of
// books: a part-paid bill, a bad debt and part of it back, a plan upgraded in the
// middle of the month, a payment returned with the plan ended that day, and a
// copy of a paid invoice. Every expected figure is worked out by hand, in pence.
import assert from 'node:assert/strict'
import { applyPolicy } from './policy-helper.mjs'
import { totp } from './mfa.mjs'

const january = { from: '2027-01-01', to: '2027-01-31' }

// Date, kind, customer, change in what is owed, VAT on a sale or its credit.
const LEDGER = [
  ['2027-01-01', 'invoice', 'Cedar', 3720, 620],
  ['2027-01-01', 'invoice', 'Dogwood', 6000, 1000],
  ['2027-01-04', 'invoice', 'Alder', 120000, 20000],
  ['2027-01-04', 'invoice', 'Bramble', 36000, 6000],
  ['2027-01-04', 'invoice', 'Fir', 12000, 2000],
  ['2027-01-05', 'payment', 'Cedar', -3720, null],
  ['2027-01-05', 'payment', 'Dogwood', -6000, null],
  ['2027-01-05', 'payment', 'Fir', -12000, null],
  // Alder pays 500.00 of 1,200.00.
  ['2027-01-08', 'payment', 'Alder', -50000, null],
  // 31.00 to 62.00 a month with 16 of 31 days left: 16.00 and its VAT.
  ['2027-01-16', 'invoice', 'Cedar', 1920, 320],
  ['2027-01-18', 'refund', 'Dogwood', 6000, null],
  ['2027-01-18', 'credit', 'Dogwood', -6000, 1000],
  ['2027-01-20', 'bad_debt', 'Bramble', -36000, null],
  ['2027-01-25', 'payment', 'Bramble', -12000, null],
  ['2027-01-25', 'recovery', 'Bramble', 12000, null],
  ['2027-01-25', 'application', 'Bramble', 0, null],
  // Alder pays 40.00 too much and has it back on 28 January, recorded on 1 February. No sale changes.
  ['2027-01-26', 'payment', 'Alder', -4000, null],
  ['2027-01-28', 'refund', 'Alder', 4000, null],
  // 30.00 went back on 29 January. The owner records it on 1 February, and it stays January's.
  ['2027-01-29', 'refund', 'Fir', 3000, null],
  ['2027-01-29', 'credit', 'Fir', -3000, 500],
]
// Owed: Alder 700.00 and Cedar 19.20. VAT: 299.40 on six invoices less 15.00 on two credits.
// Money: 877.20 received less 130.00 returned. The VAT inside the write-off (60.00, then
// 20.00 back) is not a line on any sale, so the books' VAT on sales does not include it.
const FIGURES = { customersOwe: 71920, taxOnSales: 28440, sales: 142200, money: 74720 }

export async function britishMonth(h, owner, { api, customer, invoice, payment, allocate, on }, edge, { call, content, effect }) {
  await on('2027-01-01')
  Object.assign(edge.state, { booksStart: january.from })
  edge.book.clear()
  await api('access.give', { email: 'finance@example.test', name: 'Synthetic Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const policy = await api('lifecycle.policy', { credit_unused: true, reactivation_days: 30, proration_policy: 'invoice_now' })
  await h.api('policy.decide', finance, { request: policy.request, decision: 'approved' })

  const monthly = async (code, amount) => (await api('price.create', { product: (await api('product.create', { code, name: `Plan ${code}` })).id, kind: 'flat', unit_amount: amount, interval_unit: 'month', billing_timing: 'advance' })).id
  const small = await monthly('small', '31.00'), large = await monthly('large', '62.00'), studioPlan = await monthly('studio', '50.00')
  const [alder, bramble, cedar, dogwood, fir] = [await customer('Alder'), await customer('Bramble'), await customer('Cedar'), await customer('Dogwood'), await customer('Fir')]
  const subscribe = async (who, price) => (await api('subscription.create', { customer: who, start_date: january.from, price: [price] })).id
  const upgraded = await subscribe(cedar, small), leaving = await subscribe(dogwood, studioPlan)
  const plans = {}
  for (const row of (await api(`runs/${(await api('billrun.prepare', { period: '2027-01' })).id}`)).invoices) {
    if (![cedar, dogwood].includes(row.customer_id)) continue
    await api('invoice.approve', { invoice: row.id, acknowledge: true })
    await api('invoice.finalise', { invoice: row.id, issue_date: january.from })
    plans[row.customer_id] = row.id
  }

  await on('2027-01-04')
  const partPaid = await invoice(alder, '2027-01-04', ['1000']), badDebt = await invoice(bramble, '2027-01-04', ['300']), copied = await invoice(fir, '2027-01-04', ['100'])
  await on('2027-01-05')
  await allocate(await payment(cedar, '2027-01-05', '37.20', 'CEDAR-1'), plans[cedar], '37.20')
  const returned = await payment(dogwood, '2027-01-05', '60', 'DOGWOOD-1')
  await allocate(returned, plans[dogwood], '60')
  const partBack = await payment(fir, '2027-01-05', '120', 'FIR-1')
  await allocate(partBack, copied, '120')
  await on('2027-01-08')
  await allocate(await payment(alder, '2027-01-08', '500', 'ALDER-1'), partPaid, '500')

  await on('2027-01-16')
  const item = (await api(`subscriptions/${upgraded}`)).items[0].id
  const { change } = await api('plan.change.prepare', { subscription: upgraded, item, price: large, mode: 'immediate' })
  await h.api('plan.change.decide', finance, { change, decision: 'approved' })

  // Money goes back by bank and the plan ends the same day, with no second credit.
  await on('2027-01-18')
  await api('payment.return', { payment: returned, amount: '60', returned_on: '2027-01-18', reason: 'Work not wanted', reference: 'DOGWOOD-BACK' })
  const ended = await api('subscription.cancel', { subscription: leaving, revision: (await api(`subscriptions/${leaving}`)).revision, mode: 'immediate', reason: 'Refunded and leaving' })
  assert.deepEqual([ended.endDate, ended.returned.map(row => [row.invoice, row.totalCents])], ['2027-01-18', [[plans[dogwood], 6000]]])
  assert.equal((await api(`invoices/${plans[dogwood]}`)).credits.length, 1)

  await on('2027-01-20')
  const written = await api('writeoff.issue', { invoice: badDebt, amount: '360', reason: 'Synthetic studio closed' })
  await on('2027-01-25')
  const late = await payment(bramble, '2027-01-25', '120', 'BRAMBLE-1')
  const recovered = await api('writeoff.recover', { write_off: written.writeOff, payment: late, amount: '120' })
  assert.deepEqual([written.currency, written.taxCents, recovered.taxCents], ['GBP', 6000, 2000])
  await on('2027-01-26')
  const tooMuch = await payment(alder, '2027-01-26', '40', 'ALDER-2')
  await on('2027-02-01')
  const sendBack = { customer: alder, payment: tooMuch, amount: '40', reason: 'Paid by mistake', reference: 'ALDER-BACK' }
  assert.equal((await api('balance.return', { ...sendBack, returned_on: '2027-01-25' }, 400)).error, 'invalid_returned_on')
  await api('balance.return', { ...sendBack, returned_on: '2027-01-28' })
  assert.equal((await api('payment.return', { payment: partBack, amount: '30', returned_on: '2027-01-29', reason: 'Site down two days', reference: 'FIR-BACK' })).creditDate, '2027-01-29')

  const { entries } = content(await call('entries', january))
  const vat = entry => entry.lines ? entry.lines.reduce((total, line) => total + line.tax.amount, 0) : null
  const rows = list => list.map(row => JSON.stringify(row)).toSorted()
  assert.deepEqual(rows(entries.map(entry => [entry.date, entry.kind, entry.customer.name, effect(entry), vat(entry)])), rows(LEDGER))
  assert.ok(entries.every(entry => entry.currency === 'GBP'))
  const balances = await Promise.all(entries.filter(entry => entry.kind === 'invoice').map(async entry => (await api(entry.id.replace('invoice:', 'invoices/'))).balanceCents))
  assert.equal(balances.reduce((total, value) => total + value, 0), FIGURES.customersOwe, 'Nectar’s own balances agree with the hand ledger')

  const sent = content(await call('send'))
  assert.deepEqual([sent.recorded, sent.already, sent.attention, sent.other, sent.more, edge.book.size], [LEDGER.length, 0, [], [], false, LEDGER.length])
  const checked = content(await call('check', january))
  assert.deepEqual([checked.agrees, checked.differences], [true, []])
  for (const [name, expected] of Object.entries(FIGURES)) assert.deepEqual([checked.figures[name].tool, checked.figures[name].pantry], [expected, expected], name)

  // A copy of a paid invoice mails the customer and adds nothing to the books.
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse('2027-02-01T18:00:00Z')) })
  await applyPolicy(h, owner, 'billing.notice.configure', { kind: 'invoice_issued', sender: 'nectar', archive_email: '', confirm: 'yes',
    revision: (await api('billing-notices')).settings.find(row => row.kind === 'invoice_issued').revision })
  const clerk = { bearer: (await api('credential.issue', { name: 'Billing clerk', scopes: ['prepare'] })).key }
  const asked = await h.api('proposal.create', clerk, { kind: 'amendment', title: 'Copy of a paid invoice', payload: { invoice_copy: true, invoice: copied } })
  const before = h.mails.length, posted = edge.posts.length
  await api('proposal.decide', { proposal: asked.id, decision: 'approved' })
  assert.deepEqual(h.mails.slice(before).map(mail => [mail.to, /^Paid invoice /.test(mail.subject)]), [[['fir@example.test'], true]])
  const again = content(await call('send'))
  assert.deepEqual([again.recorded, again.already, edge.posts.length, edge.book.size], [0, LEDGER.length, posted, LEDGER.length], 'a second send sends nothing')
}
