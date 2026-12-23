// Two months of one British studio across every way money reaches a bill: an
// offer signed in another tool and billed in two stages, both paid by transfer
// under the same reference, one first put on the wrong stage, overlapping
// statements, seats added on the renewal day, and books kept in Pantry.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { paidLate } from './books-paid-late.mjs'
import { publishPrice } from './price-helper.mjs'
import { britishCompany, pantryEdge } from './sales-ledger.mjs'
import { AFTER_DECEMBER, AFTER_NOVEMBER, DECEMBER, HARBOR, MATCHED_LATER, NOVEMBER } from './studio-two-months-ledger.mjs'

let edge

export function harnessOptions() {
  const credential = randomUUID()
  edge = pantryEdge(credential)
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-studio-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-10-20T09:00:00Z', settings: { PANTRY_ORIGIN: 'https://pantry.example.test', PANTRY_INTEGRATION_TOKEN: credential }, pantryFetch: edge.fetch }
}

const STAGES = ['offer-rebrand/1/1', 'offer-rebrand/1/2']
const statement = (...rows) => ['Date,Description,Paid out,Paid in,Balance', ...rows].join('\r\n')
const NOVEMBER_LINES = ['04/11/2026,MARLOW BAKERY REBRAND,,1800.00,1800.00', '05/11/2026,TERN ARCHITECTS SEATS,,120.00,1920.00', '05/11/2026,BANK CHARGES,5.00,,1915.00']
const owedChange = entry => ({ invoice: entry.total, payment: -entry.amount, application: 0 })[entry.kind]
const vat = entry => entry.lines ? entry.lines.reduce((sum, line) => sum + (line.tax?.amount ?? 0), 0) : null
const sorted = rows => rows.map(row => JSON.stringify(row)).toSorted()
const ledgerRows = entries => sorted(entries.filter(entry => entry.currency === 'GBP').map(entry => [entry.date, entry.kind, entry.customer.name, owedChange(entry), vat(entry)]))
const held = () => ledgerRows([...edge.book.values()])

export async function studioTwoMonthsFlow(h, owner) {
  const { api, customer, invoice, on } = await britishCompany(h, owner)
  await api('access.give', { email: 'finance@example.test', name: 'Synthetic Finance', role: 'finance' })
  const finance = await h.signIn('finance@example.test', { requested: true })
  const tern = await customer('Tern')
  const price = (await publishPrice(h, owner, { product: (await api('product.create', { code: 'seats', name: 'Portal seats' })).id, kind: 'seat', unit_amount: '20', interval_unit: 'month', billing_timing: 'advance' })).id
  const subscription = (await api('subscription.create', { customer: tern, start_date: '2026-11-01', price: [price], quantity: ['5'] })).id
  const { revision, items } = await api(`subscriptions/${subscription}`)
  const { term } = await api('term.prepare', { subscription, revision, term_start: '2026-11-01', months: 1, auto_renew: true, notice_days: 7, uplift_percent: '0' })
  await h.api('term.decide', finance, { term, decision: 'approved' })

  const seatBill = async period => {
    const run = (await api('billrun.prepare', { period })).id
    const [row, ...rest] = (await api(`runs/${run}`)).invoices.filter(found => found.customer_id === tern)
    assert.deepEqual(rest, [])
    await api('invoice.approve', { invoice: row.id, acknowledge: true })
    await api('invoice.finalise', { invoice: row.id, issue_date: `${period}-${period === '2026-11' ? '02' : '01'}` })
    return api(`invoices/${row.id}`)
  }
  const daily = async instant => assert.equal((await h.raw(`/cdn-cgi/local/scheduled?time=${Date.parse(instant)}&cron=${encodeURIComponent('0 14 * * *')}`)).status, 200)

  await on('2026-11-02')
  const novemberSeats = await seatBill('2026-11')
  assert.equal(novemberSeats.total_cents, 12000)

  // The offer tool bills both stages with its own credential. A person approves.
  const offerTool = { bearer: (await api('credential.issue', { name: 'Offer tool', scopes: ['prepare'] })).key }
  const stage = (number, due) => ({ reference: STAGES[number - 1], source: { agreement: 'offer-rebrand', revision: 1, stage: `Stage ${number}`, title: 'Bakery rebrand', signed_on: '2026-10-28' },
    customer: { external_id: 'marlow', name: 'Marlow Bakery Ltd', billing_email: 'accounts@marlow.example.test' }, currency: 'GBP',
    lines: [{ description: `Rebrand stage ${number}`, amount: '1500.00', taxable: true }], tax: { label: 'VAT', rate: '20', amount: '300.00' }, total: '1800.00', due_date: due })
  const proposed = (await h.api('bills.propose', offerTool, { bills: [stage(1, '2026-11-09'), stage(2, '2026-12-09')] })).results
  assert.deepEqual(proposed.map(row => [row.status, row.total_cents, row.tax_cents]), [['pending', 180000, 30000], ['pending', 180000, 30000]], JSON.stringify(proposed))
  const bills = []
  for (const row of proposed) bills.push(await api(`invoices/${(await api('proposal.decide', { proposal: row.proposal, decision: 'approved' })).invoice}`))
  const [deposit, completion] = bills
  const readBack = async since => {
    const answer = await h.api(`billed?since=${since}`, offerTool)
    return { next: answer.next_since, bills: Object.fromEntries(answer.billed.map(row => [row.reference, [row.status, row.balance_cents, row.payments.map(paid => [paid.amount_cents, paid.received_on, paid.reference.replace(/[0-9a-f]{8}$/, '#')])]])) }
  }
  const stagesNow = async () => (await h.api(`billed?${STAGES.map(reference => `reference=${encodeURIComponent(reference)}`).join('&')}`, offerTool)).billed
  const unpaid = await readBack(0)
  assert.deepEqual(unpaid.bills, { [STAGES[0]]: ['issued', 180000, []], [STAGES[1]]: ['issued', 180000, []] })

  const agent = await pairedAgent(h, owner)
  const call = async (name, args, scope) => agent.tool(`nectar.${name}`, name === 'books.check' || name === 'books.entries' || name === 'statement.match' ? args : { ...args, idempotency_key: randomUUID() }, scope ? { token: await accessToken(agent, { scope }) } : {})
  const done = async (name, args, scope) => { const answer = await call(name, args, scope); assert.equal(errorCode(answer), null, `${name} ${JSON.stringify(answer.result ?? answer.body).slice(0, 900)}`); return answer.result.structuredContent }
  const books = (name, args) => done(`books.${name}`, args, `books:${name}`)

  // Week one of November. Marlow's transfer fits either stage, so it is asked, and answered wrongly.
  await on('2026-11-06')
  const first = { content: statement(...NOVEMBER_LINES) }
  const read = await done('statement.record', first)
  assert.deepEqual(read.recorded.map(line => line.pays.map(pay => [pay.number, pay.amount])), [[[novemberSeats.number, 12000]]])
  assert.deepEqual(read.questions.map(line => line.candidates.map(candidate => candidate.pays[0].number)), [[deposit.number, completion.number]])
  assert.deepEqual(read.notCustomerMoney.map(line => line.amount), [-500])
  const answered = await done('statement.record', { ...first, answers: [{ line: read.questions[0].line, bills: [{ number: completion.number }] }] })
  const wrong = answered.recorded[0].payments[0]
  const onWrong = await readBack(unpaid.next)
  assert.deepEqual(onWrong.bills, { [STAGES[1]]: ['issued', 0, [[180000, '2026-11-04', 'MARLOW BAKERY REBRAND · #']]] })

  // A send the books turn away whole takes nothing, so the mistake can still be put right.
  edge.turnNextAway()
  assert.equal(errorCode(await call('books.send', {}, 'books:send')), 'pantry_http_409')
  assert.equal(edge.book.size, 0)

  const moved = await done('payment.move', { payment: wrong, to: [{ number: deposit.number }], reason: 'It was the deposit' })
  assert.deepEqual([moved.moved, moved.from[0].number, moved.to[0].number], [true, completion.number, deposit.number])
  const afterMove = await readBack(onWrong.next)
  assert.deepEqual(afterMove.bills, { [STAGES[0]]: ['issued', 0, [[180000, '2026-11-04', 'MARLOW BAKERY REBRAND · #']]], [STAGES[1]]: ['issued', 180000, []] }, 'the offer tool hears of both bills')

  // Three more seats from the day the monthly term renews.
  await on('2026-11-20')
  const change = await h.api('proposal.create', offerTool, { kind: 'amendment', title: 'Three more seats', payload: { subscription_change: true, subscription, item: items[0].id, quantity: 8, effective_date: '2026-12-01' } })
  await api('proposal.decide', { proposal: change.id, decision: 'approved' })

  // November goes to the books.
  await on('2026-11-30')
  const november = await books('send', {})
  assert.deepEqual([november.recorded, november.attention, november.other], [NOVEMBER.length, [], []], JSON.stringify(november))
  assert.deepEqual(held(), sorted(NOVEMBER))
  // The books see the same bank file. Each transfer carries the bank's own words and day, so its line is found there.
  assert.deepEqual([...edge.book.values()].filter(entry => entry.kind === 'payment').map(entry => `${entry.date} ${entry.reference}`).toSorted(), ['2026-11-04 MARLOW BAKERY REBRAND', '2026-11-05 TERN ARCHITECTS SEATS'])
  const checkedNovember = await books('check', { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual([checkedNovember.agrees, checkedNovember.differences], [true, []], JSON.stringify(checkedNovember))
  for (const [name, expected] of Object.entries(AFTER_NOVEMBER)) assert.deepEqual([checkedNovember.figures[name].tool, checkedNovember.figures[name].pantry], [expected, expected], name)

  // A payment the books hold stays where it is, for the agent and for a person.
  const cursor = (await readBack(afterMove.next)).next, moves = async () => (await h.database.prepare('SELECT COUNT(*) n FROM nc_payment_moves').first()).n
  const late = await call('payment.move', { payment: wrong, to: [{ number: completion.number }], reason: 'Second thoughts' })
  assert.equal(errorCode(late), 'payment_in_company_books', JSON.stringify(late.result ?? late.body))
  assert.equal((await h.api('payment.move', owner, { payment: wrong, from: deposit.id, invoice: completion.number, reason: 'Second thoughts' }, 409)).error, 'payment_in_company_books')
  assert.deepEqual([(await readBack(cursor)).bills, await moves(), (await api(`invoices/${deposit.id}`)).balanceCents, (await api(`invoices/${completion.id}`)).balanceCents], [{}, 1, 0, 180000])

  // December: the renewal bills eight seats once.
  await on('2026-12-01')
  await daily('2026-12-01T18:00:00Z')
  const decemberSeats = await seatBill('2026-12')
  assert.equal(decemberSeats.total_cents, 19200)
  const harbor = await customer('Harbor', 'USD'), dollars = await invoice(harbor, '2026-12-01', ['300', false])
  const dollarNumber = (await api(`invoices/${dollars}`)).number

  // The December export starts again in November. Marlow and Tern use the same words as last month.
  await on('2026-12-04')
  const second = { content: statement(...NOVEMBER_LINES, '02/12/2026,TERN ARCHITECTS SEATS,,192.00,2107.00', '03/12/2026,MARLOW BAKERY REBRAND,,1800.00,3907.00', `03/12/2026,HARBOR GOODS ${dollarNumber},,240.00,4147.00`) }
  const overlapped = await done('statement.record', second)
  assert.deepEqual(overlapped.recorded.map(line => line.pays.map(pay => [pay.number, pay.amount])), [[[decemberSeats.number, 19200]], [[completion.number, 180000]]])
  assert.equal(overlapped.alreadyRecorded.length, 2)
  assert.deepEqual(overlapped.questions.map(line => [line.amount, (line.candidates ?? []).flatMap(candidate => candidate.pays)]), [[HARBOR.arrived, []]], 'pounds that name a dollar bill are asked about')
  assert.equal((await api(`invoices/${dollars}`)).balanceCents, 30000, 'and never touch it')

  // Typing either December transfer by hand is refused as the same money.
  for (const [id, amount, date, words] of [[deposit.customer_id, '1800.00', '2026-12-03', 'MARLOW BAKERY REBRAND'], [tern, '192.00', '2026-12-02', 'TERN ARCHITECTS SEATS']]) {
    const refused = await api('payment.record', { customer: id, amount, received_on: date, method: 'bank_transfer', reference: words }, 409)
    assert.deepEqual([refused.error, refused.detail.repeat], ['payment_reference_exists', true], JSON.stringify(refused))
  }
  const references = (await h.database.prepare("SELECT reference FROM nc_payments ORDER BY received_on").all()).results.map(row => row.reference)
  assert.deepEqual(references.map(value => value.replace(/[0-9a-f]{8}$/, '#')), ['MARLOW BAKERY REBRAND · #', 'TERN ARCHITECTS SEATS · #', 'TERN ARCHITECTS SEATS · #', 'MARLOW BAKERY REBRAND · #'])
  assert.equal(new Set(references).size, 4)
  assert.deepEqual((await stagesNow()).map(row => [row.reference, row.balance_cents, row.payments.map(paid => paid.received_on)]).toSorted(), [[STAGES[0], 0, ['2026-11-04']], [STAGES[1], 0, ['2026-12-03']]])

  // Both months in the books. A later send adds only December; this older Pantry takes no dollars.
  await on('2027-01-04')
  const december = await books('send', {})
  assert.deepEqual([december.recorded, december.already, december.attention.map(row => [row.customer, row.code]), december.other], [DECEMBER.length, NOVEMBER.length, [['Harbor', 'other_currency']], []], JSON.stringify(december))
  assert.deepEqual(held(), sorted([...NOVEMBER, ...DECEMBER]))
  assert.ok([...edge.book.values()].every(entry => entry.currency === 'GBP'))
  const both = { from: '2026-11-01', to: '2026-12-31' }
  const { entries } = await books('entries', both)
  assert.deepEqual(ledgerRows(entries), sorted([...NOVEMBER, ...DECEMBER, ...MATCHED_LATER]))
  const checked = await books('check', both)
  assert.deepEqual([checked.agrees, checked.differences, checked.outsideBooks.map(row => [row.customer, row.amount, row.currency])], [true, [], [['Harbor', 30000, 'USD']]], JSON.stringify(checked))
  for (const [name, expected] of Object.entries(AFTER_DECEMBER)) assert.deepEqual([checked.figures[name].tool, checked.figures[name].pantry], [expected, expected], name)
  const again = await books('send', {})
  assert.deepEqual([again.recorded, edge.book.size], [0, NOVEMBER.length + DECEMBER.length], 'sending again records nothing')

  // Pantry is updated. Harbor's advice says the transfer paid the bill, and the agent supplies a published rate for its day.
  edge.state.exchangeAccounts = [{ id: 'sales', code: '4000', name: 'Sales' }, { id: 'exchange', code: '4950', name: 'Exchange differences' }]
  const paid = await done('statement.record', { ...second, answers: [{ line: overlapped.questions[0].line, bills: [{ number: dollarNumber, amount: 30000 }] }] })
  assert.deepEqual([paid.recorded.length, (await api(`invoices/${dollars}`)).balanceCents], [1, 0])
  const asked = await books('send', {})
  assert.deepEqual([asked.recorded, asked.attention.map(row => [row.id.split(':')[0], row.code])], [0, [['invoice', 'rate_needed'], ['payment', 'waits_for']]], 'no rate is invented')
  const priced = { inBooks: [{ entry: `invoice:${dollars}`, rate: HARBOR.rate, source: 'Synthetic published table for 2026-12-01' }] }
  const choose = await call('books.send', priced, 'books:send')
  assert.equal(errorCode(choose), 'books_choose_account')
  assert.match(JSON.stringify(choose.result ?? choose.body), /exchangeAccountId.*4950 Exchange differences.*4000 Sales/, 'the likely account comes first')
  assert.equal((await books('send', { ...priced, exchangeAccountId: 'exchange' })).recorded, 2)
  const abroad = await books('check', both), [usd] = abroad.currencies
  assert.deepEqual([abroad.agrees, abroad.differences, abroad.outsideBooks, abroad.currencies.length], [true, [], [], 1], JSON.stringify(abroad))
  assert.deepEqual([usd.currency, usd.customersOwe.pantry, usd.inBooks.billed.pantry, usd.inBooks.money.pantry, usd.inBooks.customersOwe, usd.inBooks.exchangeGain], ['USD', 0, HARBOR.billed, HARBOR.arrived, 0, HARBOR.gained])
  assert.equal([...edge.book.values()].find(entry => entry.kind === 'payment' && entry.currency === 'USD').date, '2026-12-03', 'on the day the money came')
  assert.deepEqual([(await books('send', {})).recorded, abroad.figures.customersOwe.pantry], [0, AFTER_DECEMBER.customersOwe])

  // Part of Harbor's money goes back. Its credit note waits with it for the pounds that left, so the books never show the paid bill as owed.
  await api('payment.return', { payment: paid.recorded[0].payments[0], amount: '50', returned_on: '2026-12-04', reference: 'HARBOR-BACK', reason: 'One hour fewer' })
  const { recorded, attention: [refund, credit] } = await books('send', {})
  assert.deepEqual([recorded, refund.kind, refund.code, credit.kind, credit.code], [0, 'refund', 'amount_needed', 'credit', 'waits_for'])
  assert.equal((await books('send', { inBooks: [{ entry: refund.id, amount: 3950 }], exchangeAccountId: 'exchange' })).recorded, 2)
  assert.deepEqual([...edge.book.values()].slice(-2).map(entry => [entry.kind, entry.date]), [['refund', '2026-12-04'], ['credit', '2026-12-04']])

  // The December payment has now left for the books too.
  const last = await call('payment.move', { payment: overlapped.recorded[1].payments[0], customer: deposit.customer_id, reason: 'Keep it as credit' })
  assert.equal(errorCode(last), 'payment_in_company_books', JSON.stringify(last.result ?? last.body))
  console.log('Studio: two months matched a hand-made ledger, and the books hold each payment once.')
  await paidLate()
}
