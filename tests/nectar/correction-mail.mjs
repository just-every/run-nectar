// What a customer reads when a bill is corrected: their invoice, their money, in
// their currency. Revenue recognition and run-rate effects stay with the approver.
import assert from 'node:assert/strict'
import { saidStopElsewhere } from './business-relay.mjs'
import { applyPolicy } from './policy-helper.mjs'

const INTERNAL = /recogni[sz]|revenue|run rate|MRR|ARR|liability|Replay|fingerprint|nectar-|\/app\//i
export const harnessOptions = () => ({ localTime: '2026-05-04T18:00:00Z' })
const CURRENCIES = ['GBP', 'EUR', 'USD']
// Approving one of these changes what the other was worked out from, so each has its own customer.
const ROLES = ['amendment', 'usage']

/** One customer per currency with an issued invoice, and every kind of correction waiting for a person. */
export async function waitingCorrections(h, owner) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Synthetic correction mail' })
  await api('tax.review', { revision: (await api('business')).revision })
  const meter = (await api('meter.create', { code: 'mail-events', name: 'Events', unit_label: 'events' })).id
  const firms = {}
  for (const currency of CURRENCIES) {
    const price = []
    for (const [kind, unit_amount] of [['seat', '100'], ['unit', '1']]) {
      const product = (await api('product.create', { code: `mail-${kind}-${currency.toLowerCase()}`, name: `Desk ${kind}` })).id
      price.push((await api('price.create', { product, kind, unit_amount, currency, taxable: true, ...(kind === 'unit' ? { meter } : {}) })).id)
    }
    for (const role of ROLES) {
      const email = `${role}@${currency.toLowerCase()}.example.test`, external = `MAIL-${currency}-${role}`
      const customer = (await api('customer.create', { external_id: external, name: `Client ${currency} ${role}`, billing_email: email, currency })).id
      const subscription = (await api('subscription.create', { customer, start_date: '2026-04-01', anchor_day: '1', price, quantity: ['10', '1'] })).id
      firms[external] = { currency, role, customer, subscription, email, external }
    }
  }
  const event = (firm, id, quantity, day) => ({ event_id: `${firm.external}-${id}`, customer: firm.external, meter: 'mail-events', quantity, occurred_at: `${day}T12:00:00-07:00` })
  await api('usage.submit', { events: Object.values(firms).flatMap(firm => [event(firm, 'april', '20', '2026-04-10'), event(firm, 'may', '30', '2026-05-02')]) })
  const run = await api('billrun.prepare', { period: '2026-04' })
  for (const draft of (await api(`runs/${run.id}`)).invoices) {
    await api('invoice.approve', { invoice: draft.id, acknowledge: true })
    await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-05-01' })
    Object.values(firms).find(firm => firm.customer === draft.customer_id).invoice = await api(`invoices/${draft.id}`)
  }
  const propose = async (kind, title, payload, evidence) => (await api('proposal.create', { kind, title, payload, ...(evidence ? { evidence } : {}) })).id
  for (const firm of Object.values(firms)) {
    const { invoice } = firm, line = invoice.lines.find(row => row.kind === 'seat')
    const credit = reason => propose('amendment', reason, { invoice_credit: true, invoice: invoice.id, amount: '180.00', reason, explanation: 'Two desks were billed after they closed.',
      subject: `Credit for ${invoice.number}`, body: 'We billed two desks after they closed. Sorry about that.',
      citations: [{ line_id: line.id, source: `/app/invoices/${invoice.id}/lines/${line.id}`, quote: line.description }] })
    firm.waiting = { credit: await credit('Two closed desks'), refused: await credit('Not agreed'),
      [firm.role]: firm.role === 'amendment'
        ? await propose('amendment', 'Ten percent off', { subscription: firm.subscription, kind: 'discount_percent', value: '10', effective_from: '2026-05-01', note: 'Agreed' }, { clauses: [{ quote: 'Ten percent off from May.', reference: 'Section 2' }] })
        : await propose('usage_correction', 'Half the May count', { void: [{ event_id: `${firm.external}-may`, reason: 'Counted twice' }], add: [event(firm, 'may-right', '15', '2026-05-02')] }, { sources: ['Gateway export for May'] }) }
  }
  return firms
}

/** A person decides each one; the mail that leaves is read as the customer gets it. */
export async function decideCorrections(h, owner, firms) {
  const api = (path, body, status) => h.api(path, owner, body, status)
  const sent = firm => h.mails.filter(mail => [mail.to].flat().includes(firm.email))
  const read = {}
  for (const firm of Object.values(firms)) {
    const { currency, invoice, waiting } = firm
    for (const kind of ['credit', firm.role]) {
      const before = await api(`proposals/${waiting[kind]}`), page = await h.page(`/app/proposals/${waiting[kind]}`, owner)
      assert.equal(before.stale, false, `${currency} ${kind} can be decided`)
      assert.match(page, /For the approver, not in the mail/)
      assert.match(page, /Recognition policy/)
      if (kind !== 'credit') assert.match(page.slice(page.indexOf('id="decide"')), new RegExp(`Approving also mails the explanation above to ${firm.email}`), 'beside Approve stands who gets the mail')
      if (currency !== 'USD') assert.doesNotMatch(page, /\$\d|USD/, `${currency} ${kind} is reviewed in its own currency`)
      const shown = kind === 'credit' ? before.impact.mail.body : before.payload.noticeDrafts[0].body, count = sent(firm).length
      await api('proposal.decide', { proposal: waiting[kind], decision: 'approved' })
      assert.equal(sent(firm).length, count + 1)
      const mail = sent(firm).at(-1)
      assert.equal(mail.text, shown, 'The approver read exactly what was sent')
      assert.doesNotMatch(mail.text + mail.html, INTERNAL)
      assert.deepEqual([...new Set(mail.text.match(/\b[A-Z]{3}(?= \d)/g))], [currency])
      const after = await api(`proposals/${waiting[kind]}`), record = kind === 'credit' ? after.correctionMail : after.customerMessages[0]
      assert.match(record.citations_json, /Recognition policy/, 'The record keeps the revenue sources')
      read[`${currency} ${kind}`] = mail.text
    }
    assert.equal(read[`${currency} credit`], ['We billed two desks after they closed. Sorry about that.', '', `Credit note for invoice ${invoice.number}: ${currency} 180.00.`,
      `Credit note total ${currency} 180.00: ${currency} 163.64 before tax and ${currency} 16.36 tax.`, 'Reason: Two closed desks', `Still owed on invoice ${invoice.number} after this credit: ${currency} 942.00.`].join('\n'))
    const [credit] = (await api(`invoices/${invoice.id}`)).credits
    assert.deepEqual([credit.currency ?? 'USD', credit.amount_cents, credit.tax_cents], [currency, 18000, 1636])
    await api('proposal.decide', { proposal: waiting.refused, decision: 'rejected' })
  }
  return read
}

/** Both told another tool to stop. The letters about a credit and about usage stay here and the money moves all the same.
 * New terms of the subscription they hold are no letter. */
async function correctionsAfterAStop(h, owner, amended, counted) {
  const api = (path, body, status) => h.api(path, owner, body, status), said = [amended, counted].map(firm => firm.email)
  await saidStopElsewhere(h, ...said)
  const decide = async (kind, title, payload, evidence) => {
    const { id } = await api('proposal.create', { kind, title, payload, ...(evidence ? { evidence } : {}) })
    await api('proposal.decide', { proposal: id, decision: 'approved' })
    return api(`proposals/${id}`)
  }
  const { invoice } = counted, line = invoice.lines.find(row => row.kind === 'seat'), reason = 'One more closed desk'
  const credited = await decide('amendment', reason, { invoice_credit: true, invoice: invoice.id, amount: '90.00', reason, explanation: 'One more desk was billed after it closed.',
    subject: `Credit for ${invoice.number}`, body: 'We billed one more desk after it closed.', citations: [{ line_id: line.id, source: `/app/invoices/${invoice.id}/lines/${line.id}`, quote: line.description }] })
  const usage = await decide('usage_correction', 'One more event', { void: [], add: [{ event_id: `${counted.external}-late`, customer: counted.external, meter: 'mail-events', quantity: '5', occurred_at: '2026-05-03T12:00:00-07:00' }] }, { sources: ['Gateway export'] })
  const terms = await decide('amendment', 'Five percent more off', { subscription: amended.subscription, kind: 'discount_percent', value: '5', effective_from: '2026-06-01', note: 'Agreed' }, { clauses: [{ quote: 'Five percent more off from June.', reference: 'Letter' }] })
  assert.deepEqual([credited.correctionMail.status, usage.customerMessages[0].status, terms.customerMessages[0].status], ['failed', 'rejected', 'accepted'])
  assert.deepEqual(h.relay.calls.map(sent => [sent.to, sent.kind]), [[amended.email, 'transactional']])
  assert.deepEqual((await api(`invoices/${invoice.id}`)).credits.map(row => row.amount_cents).sort((a, b) => a - b), [9000, 18000])
}

export async function correctionMailFlow(h, owner) {
  const firms = await waitingCorrections(h, owner), read = await decideCorrections(h, owner, firms)
  assert.match(read['GBP credit'], /GBP 180\.00/)
  assert.equal(Object.keys(read).length, 9)
  // An agreed price is told to the customer by the name of what they buy, never by Nectar's own ID.
  const { subscription } = firms['MAIL-GBP-amendment'], [seat] = (await h.api(`subscriptions/${subscription}`, owner)).items
  const agreed = await h.api('proposal.create', owner, { kind: 'amendment', title: 'Agreed price', payload: { subscription, kind: 'price_override', price: seat.price_id, value: '90', effective_from: '2026-06-01', note: 'Agreed' }, evidence: { clauses: [{ quote: 'GBP 90.00 a desk from June.', reference: 'Letter' }] } })
  const told = (await h.api(`proposals/${agreed.id}`, owner)).payload.noticeDrafts[0].body
  assert.match(told, /Agreed price: GBP 90\.00 for Desk seat/)
  assert.ok(!told.includes(seat.price_id))
  await h.api('proposal.decide', owner, { proposal: agreed.id, decision: 'rejected' })
  await correctionsAfterAStop(h, owner, firms['MAIL-USD-amendment'], firms['MAIL-USD-usage'])
  console.log('Correction mail: credit notes, amendments and usage corrections in GBP, EUR and USD carry the customer’s own figures and nothing internal')
}
