// BOOK-001 against the real Nectar Worker and D1, with Pantry's documented
// sibling API at the synthetic network edge. The edge commits before losing
// the first response and validates exact idempotent replays.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const origin = 'https://pantry.example.test'
const prefix = '/api/pantry/integration/v1/'
const income = 'income-sales'
const clearing = 'bank-clearing'
const otherClearing = 'bank-other'
const contact = 'pantry-cedar-customer'
let edge

function pantryEdge(fixtureCredential) {
  const writes = new Map()
  const invoices = []
  const payments = []
  const attempts = []
  let lose = 'invoices'
  let paymentRefused = false
  let wrongPaymentResponse = false
  let unavailableBalance = false
  const otherBooks = new Set()
  const credentials = new Set([fixtureCredential])
  let adjustmentCents = 0
  const open = invoice => invoice.total_cents - adjustmentCents - payments.filter(p => p.target === invoice.id)
    .reduce((sum, payment) => sum + payment.amount_cents, 0)
  const invoiceView = invoice => ({ ...invoice, open_cents: open(invoice) })

  return {
    invoices, payments, attempts, open,
    loseNext: route => { lose = route },
    refusePayments: value => { paymentRefused = value },
    wrongPaymentResponse: value => { wrongPaymentResponse = value },
    unavailableBalance: value => { unavailableBalance = value },
    registerCredential(credential, sameBook) {
      credentials.add(credential)
      if (!sameBook) otherBooks.add(credential)
    },
    adjustBalance: cents => { adjustmentCents = cents },
    async fetch(request) {
      const credential = request.headers.get('authorization')?.slice('Bearer '.length)
      assert.ok(credentials.has(credential), 'Pantry received its scoped credential')
      const url = new URL(request.url)
      assert.ok(url.pathname.startsWith(prefix))
      const route = url.pathname.slice(prefix.length)
      if (request.method === 'GET') {
        if (route === 'state') return Response.json({
          accounts: [{ id: income, code: '4000', name: 'Sales income' }],
          bankAccounts: [{ id: clearing, name: 'Bank clearing', account_id: 'bank-ledger' },
            { id: otherClearing, name: 'Other clearing account', account_id: 'other-bank-ledger' }],
        })
        if (route === 'contacts') return Response.json({
          contacts: url.searchParams.get('id') === contact ? [{ id: contact, kind: 'customer', active: 1 }] : [], nextCursor: null,
        })
        assert.equal(route, 'invoices')
        if (unavailableBalance) return new Response(null, { status: 503 })
        if (otherBooks.has(credential)) return Response.json({ invoices: [], nextCursor: null })
        return Response.json({ invoices: invoices.filter(i => i.id === url.searchParams.get('id')).map(invoiceView), nextCursor: null })
      }

      assert.equal(request.method, 'POST')
      assert.match(request.headers.get('content-type') ?? '', /^application\/json/)
      const key = request.headers.get('idempotency-key')
      assert.ok(key)
      const body = await request.json()
      attempts.push({ route, key, body })
      const prior = writes.get(key)
      if (prior) {
        assert.equal(prior.route, route)
        assert.deepEqual(prior.body, body)
        return Response.json(route === 'invoices' ? invoiceView(prior.record)
          : wrongPaymentResponse ? { ...prior.record, amount_cents: 1 } : prior.record)
      }

      assert.equal(body.post, true)
      let record
      if (route === 'invoices') {
        assert.equal(body.customerId, contact)
        assert.match(body.issueDate, /^2026-08-01$/)
        assert.match(body.dueDate, /^2026-08-31$/)
        assert.deepEqual(body.lines, [{ description: `Nectar invoice ${body.number}`, quantity: '1',
          accountId: income, rate: '100.00', taxCode: 'exempt' }])
        record = { id: 'pantry-invoice-1', number: body.number, customer_id: contact, status: 'issued', total_cents: 10000 }
        assert.equal(invoices.length, 0)
        invoices.push(record)
      } else {
        assert.equal(route, 'payments')
        if (paymentRefused) return Response.json({ error: 'period_locked' }, { status: 409 })
        assert.equal(body.direction, 'received')
        assert.equal(body.contactId, contact)
        assert.equal(body.date, '2026-08-10')
        assert.equal(body.amount, '40.00')
        assert.equal(body.bankAccountId, clearing)
        assert.equal(body.reference, key)
        assert.deepEqual(body.allocations, [{ targetId: invoices[0].id, amount: '40.00' }])
        assert.equal(payments.length, 0)
        record = { id: 'pantry-payment-1', amount_cents: 4000, contact_id: contact, direction: 'received', reversal_id: null,
          target: invoices[0].id, allocations: [{ target_kind: 'invoice', target_id: invoices[0].id, amount_cents: 4000 }] }
        payments.push(record)
      }
      writes.set(key, { route, body, record })
      if (lose === route) {
        lose = null
        return new Response(null, { status: 502 })
      }
      return Response.json(route === 'invoices' ? invoiceView(record) : record)
    },
  }
}

export function harnessOptions() {
  const fixtureCredential = randomUUID()
  edge = pantryEdge(fixtureCredential)
  return {
    localTime: '2026-08-29T20:00:00Z',
    settings: { PANTRY_ORIGIN: origin, PANTRY_INTEGRATION_TOKEN: fixtureCredential },
    pantryFetch: edge.fetch,
  }
}

export async function pantrySyncFlow(h, owner) {
  const mapping = { income_account: income, bank_account: clearing }
  const roles = {}
  for (const [role, name] of [['finance', 'Pantry Finance'], ['accountant', 'Pantry Accountant']]) {
    const email = `pantry-${role}@example.test`
    await h.api('access.give', owner, { email, name, role })
    roles[role] = await h.signIn(email, { requested: true })
  }
  const { finance, accountant } = roles
  await h.api('pantry-sync', undefined, undefined, 401)
  await h.api('pantry.configure', undefined, mapping, 401)
  await h.api('pantry.configure', accountant, mapping, 403)
  await h.api('pantry.contact', accountant, {}, 403)
  await h.api('pantry.sync', accountant, {}, 403)
  assert.equal((await h.api('pantry.configure', finance, { ...mapping, bank_account: 'bank-ledger' }, 409)).error, 'pantry_bank_account_unknown')
  const formPage = await h.page('/app/pantry', finance)
  assert.match(formPage, /Pantry income account[\s\S]*Sales income[\s\S]*Bank clearing/)
  const saved = await h.submit('pantry.configure', finance, mapping, '/app/pantry')
  assert.equal(saved.searchParams.get('notice'), 'Saved.')
  assert.deepEqual((await h.api('pantry-sync', accountant)).mapping, { incomeAccountId: income, bankAccountId: clearing })
  assert.ok((await h.api('audit', owner)).some(row => row.action === 'pantry.configure' && row.actor === 'pantry-finance@example.test'))

  const customer = (await h.api('customer.create', owner, { external_id: 'BOOK001', name: 'Cedar Customer', billing_email: 'cedar@example.test' })).id
  const charge = (await h.api('charge.add', owner, { customer, amount: '100.00', description: 'August service', taxable: false, effective_date: '2026-08-01' })).charge
  const { id: invoice } = await h.api('invoice.manual', owner, { customer, charges: [charge], service_date: '2026-08-01' })
  const back = `/app/pantry?invoice=${invoice}`
  const sync = () => h.api('pantry.sync', finance, { invoice })
  const read = async () => (await h.api(`pantry-sync?invoice=${invoice}`, accountant)).invoices[0]
  assert.equal((await h.api('pantry.sync', finance, { invoice }, 404)).error, 'pantry_invoice_not_found')
  await h.api('invoice.approve', owner, { invoice, acknowledge: true })
  await h.api('invoice.finalise', owner, { invoice, issue_date: '2026-08-01' })
  assert.match(await h.page(`/app/invoices/${invoice}`, finance), /Pantry sync/)
  assert.equal((await h.api('pantry.sync', finance, { invoice }, 409)).error, 'pantry_customer_mapping_required')
  assert.equal((await h.api('pantry.contact', finance, { customer, contact: 'missing-contact' }, 409)).error, 'pantry_customer_contact_unknown')
  const mapped = await h.submit('pantry.contact', finance, { customer, contact }, back)
  assert.equal(mapped.searchParams.get('notice'), 'Saved.')

  // The issued invoice is already in Pantry when the response goes missing.
  assert.equal((await sync()).postings[0].error, 'pantry_http_502')
  const recovered = await sync()
  assert.equal(recovered.balance.openCents, 10000)
  assert.equal(recovered.differenceCents, 0)
  assert.equal(recovered.postings[0].attempts, 2)

  const { payment } = await h.api('payment.record', finance, { customer, amount: '40.00', received_on: '2026-08-10', method: 'bank_transfer', reference: 'BOOK001-TRANSFER' })
  await sync()
  assert.equal(edge.payments.length, 0, 'unallocated receipts stay in Nectar')
  await h.api('payment.allocate', finance, { payment, invoice, amount: '40.00' })
  assert.equal((await read()).differenceCents, -4000, 'pending allocation is visible against the last Pantry observation')
  assert.match(await h.page(back, accountant), /Balance differs/)
  edge.refusePayments(true)
  const rejected = await sync()
  assert.equal(rejected.postings.find(row => row.kind === 'payment').error, 'pantry_http_409')
  assert.equal(rejected.differenceCents, -4000)
  assert.match(await h.page(back, accountant), /Check its period locks/)
  edge.refusePayments(false)
  edge.loseNext('payments')
  const submitted = await h.submit('pantry.sync', finance, { invoice }, back)
  assert.equal(submitted.searchParams.get('notice'), 'Saved.')
  const uncertain = await read()
  assert.equal(uncertain.postings.find(row => row.kind === 'payment').error, 'pantry_http_502')
  assert.equal(uncertain.balance.openCents, 6000, 'Pantry committed the payment before the response was lost')
  const originalCredential = h.vars.PANTRY_INTEGRATION_TOKEN
  const replacement = randomUUID(), foreignCredential = randomUUID()
  edge.registerCredential(replacement, true)
  edge.registerCredential(foreignCredential, false)
  const setCredential = value => h.setBindings({ PANTRY_INTEGRATION_TOKEN: value })
  await setCredential(replacement)
  assert.equal((await h.api('pantry.sync', finance, { invoice }, 409)).error, 'pantry_mapping_required')
  assert.equal((await h.api('pantry.configure', finance, mapping, 403)).error, 'owner_required')
  assert.equal((await h.api('pantry.configure', owner, mapping, 409)).error, 'pantry_rotation_pending')
  await setCredential(originalCredential)
  // Remapping accounts cannot change any pending request or duplicate its posting.
  await h.api('pantry.configure', finance, { ...mapping, bank_account: otherClearing })
  edge.wrongPaymentResponse(true)
  assert.equal((await sync()).postings.find(row => row.kind === 'payment').error, 'pantry_payment_mismatch')
  edge.wrongPaymentResponse(false)
  await Promise.all([sync(), sync()])
  const matched = await read()
  assert.deepEqual([matched.balanceCents, matched.balance.openCents, matched.differenceCents], [6000, 6000, 0])
  assert.ok(matched.postings.every(row => row.remoteId && row.error === null))
  assert.equal((await h.api(`invoices/${invoice}`, owner)).balanceCents, 6000)
  assert.deepEqual([edge.invoices.length, edge.payments.length, edge.open(edge.invoices[0])], [1, 1, 6000])
  const before = edge.attempts.length
  await sync()
  assert.equal(edge.attempts.length, before, 'a fully synced invoice only refreshes the balance')
  assert.match(await h.page(back, accountant), /\$60\.00[\s\S]*\$60\.00[\s\S]*Matched/)
  assert.doesNotMatch(await h.page(back, accountant), /action="\/app\/do\/pantry\.sync"/)

  await setCredential(foreignCredential)
  assert.equal((await h.api('pantry.configure', owner, mapping, 409)).error, 'pantry_book_unverified')
  await setCredential(replacement)
  await h.api('pantry.configure', owner, { ...mapping, bank_account: otherClearing })
  edge.unavailableBalance(true)
  const stale = await sync()
  assert.equal(stale.balance.error, 'pantry_http_503')
  assert.equal(stale.balance.openCents, 6000, 'failed read preserves the last confirmed balance')
  edge.unavailableBalance(false)

  edge.adjustBalance(500)
  const changed = await sync()
  assert.deepEqual([changed.balanceCents, changed.balance.openCents, changed.differenceCents], [6000, 5500, 500])
  assert.equal(changed.pendingAllocations, 0)
  await h.assertStorageExcludes([originalCredential, replacement, foreignCredential])
  assert.match(await h.page(back, accountant), /\$55\.00[\s\S]*\$5\.00[\s\S]*Balance differs/)
}
