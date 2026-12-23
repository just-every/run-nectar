// A New Zealand company that types in its payments days after the money came, and
// bills some customers in Australian dollars. The books show each bill as paid on
// the day the money came, at a month end too, and name each bill they do not hold.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { listedDoor } from '../../src/modules/agent-door/conformance/discovery.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { schemaErrors } from '../../src/modules/agent-door/conformance/schema.mjs'
import { pairedAgent } from './billing-summary.mjs'
import { harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'
import { pantryEdge, studio } from './sales-ledger.mjs'

/** The open bills of the books at the end of a day: customer, still owed, and the days since it was due. */
function openBills(book, day) {
  const entries = [...book.values()].filter(entry => entry.date <= day), settled = entries.flatMap(entry => entry.applied ?? [])
  return entries.filter(entry => entry.kind === 'invoice').map(bill => [bill.customer.name, bill.total - settled.filter(row => row.invoice === bill.id).reduce((sum, row) => sum + row.amount, 0),
    Math.max(0, (Date.parse(day) - Date.parse(bill.due)) / 86_400_000)]).filter(([, owed]) => owed).toSorted()
}

export async function paidLate() {
  const credential = randomUUID(), edge = pantryEdge(credential)
  Object.assign(edge.state, { currency: 'NZD', exchangeAccounts: [{ id: 'exchange', code: '4950', name: 'Exchange differences' }],
    incomeAccounts: [{ id: 'interest', code: '4900', name: 'Interest Received' }, { id: 'sales', code: '4000', name: 'Sales' }] })
  const h = await harness({ localTime: '2026-11-02T01:00:00Z', settings: { PANTRY_ORIGIN: 'https://pantry.example.test', PANTRY_INTEGRATION_TOKEN: credential }, pantryFetch: edge.fetch })
  try {
    assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
    const owner = await h.signIn(h.vars.OWNER_EMAIL), { api, customer, invoice, payment, allocate } = studio(h, owner)
    await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
    await api('business.configure', { legal_name: 'Synthetic Kowhai Studio Ltd', address: '1 Test St, Auckland', address_country: 'NZ', currency: 'NZD', timezone: 'Pacific/Auckland', invoice_prefix: 'KOW', payment_terms_days: 14 })
    await applyPolicy(h, owner, 'tax.declare', { tax_country: 'NZ', tax_mode: 'no_tax', tax_note: 'Synthetic: not registered' })
    await api('tax.review', { revision: (await api('business')).revision })
    // Two in the afternoon in Auckland.
    const at = day => h.advanceClock(`${day}T01:00:00Z`)

    // Every bill is due on 16 November.
    const bill = async (name, amount, currency = 'NZD') => { const id = await customer(name, currency); return { id, bill: await invoice(id, '2026-11-02', [amount, false]) } }
    const rimu = await bill('Rimu', '42320'), matai = await bill('Matai', '82934'), miro = await bill('Miro', '500')
    const kauri = await bill('Kauri', '1000', 'AUD'), totara = await bill('Totara', '14852.25', 'AUD')
    const number = async row => (await api(`invoices/${row.bill}`)).number

    // Rimu paid on the 16th and Miro on the 10th. Both are typed in on the 24th, and Miro's is not yet put on its bill.
    // The bank file has Kauri's Australian bill as 1,090.00 New Zealand dollars, also from the 16th.
    await at('2026-11-24')
    await allocate(await payment(rimu.id, '2026-11-16', '42320', 'RIMU'), rimu.bill, '42320')
    const early = await payment(miro.id, '2026-11-10', '500', 'MIRO')
    const agent = await pairedAgent(h, owner)
    await listedDoor(agent)
    const call = async (name, args, scope) => agent.tool(`nectar.${name}`, args, scope ? { token: await accessToken(agent, { scope }) } : {})
    const done = async (name, args, scope) => {
      const answer = await call(name, args, scope)
      assert.equal(errorCode(answer), null, `${name} ${JSON.stringify(answer.result ?? answer.body).slice(0, 900)}`)
      assert.deepEqual(schemaErrors(agent.listed.get(`nectar.${name}`).outputSchema, answer.result.structuredContent), [])
      return answer.result.structuredContent
    }
    const send = args => done('books.send', { ...args, idempotency_key: randomUUID() }, 'books:send'), check = () => done('books.check', { from: '2026-11-01', to: '2026-11-30' }, 'books:check')
    const file = { content: 'Date,Description,Amount\n16/11/2026,KAURI,1090.00' }
    const { questions: [line] } = await done('statement.record', { ...file, idempotency_key: randomUUID() })
    assert.equal((await done('statement.record', { ...file, answers: [{ line: line.line, bills: [{ number: await number(kauri), amount: 100000 }] }], idempotency_key: randomUUID() })).recorded.length, 1)

    // Nobody recorded a rate for either Australian bill. The agent has one for Kauri's, and is told in words what stays out.
    const first = await send({ exchangeAccountId: 'exchange', inBooks: [{ entry: `invoice:${kauri.bill}`, rate: '1.10', source: 'Synthetic published table for 2026-11-02' }] })
    assert.deepEqual([first.recorded, first.attention.map(row => [row.customer, row.amount, row.currency, row.code])], [7, [['Totara', 1485225, 'AUD', 'rate_needed']]], JSON.stringify(first))
    assert.ok(first.message.includes(`One bill in another currency is not in the books, because nobody has recorded a rate for the day of the bill: ${await number(totara)} (Totara, AUD 14852.25).`), first.message)
    // Sales went to the one account for sales. Nobody was asked whether they are interest.
    assert.deepEqual([...new Set(edge.posts.map(post => post.accounts.income))], ['sales'])

    // On the 24th, eight days after the bills were due, the books' own list has neither Rimu's nor Kauri's.
    assert.deepEqual(openBills(edge.book, '2026-11-16'), [['Matai', 8293400, 0], ['Miro', 50000, 0]])
    assert.deepEqual(openBills(edge.book, '2026-11-24'), [['Matai', 8293400, 8], ['Miro', 50000, 8]])

    // Matai paid on the last day of the month. It is typed in and matched in December, and so is Miro's match.
    await at('2026-12-02')
    const late = await payment(matai.id, '2026-11-30', '82934', 'MATAI')
    await at('2026-12-03')
    await allocate(late, matai.bill, '82934')
    await allocate(early, miro.bill, '500')
    assert.equal((await send({ inBooks: [{ entry: `invoice:${totara.bill}`, rate: '1.10', source: 'Synthetic published table for 2026-11-02' }] })).recorded, 3)
    assert.deepEqual(openBills(edge.book, '2026-11-10'), [['Kauri', 100000, 0], ['Matai', 8293400, 0], ['Rimu', 4232000, 0], ['Totara', 1485225, 0]], 'Miro was settled on the 10th')
    assert.deepEqual(openBills(edge.book, '2026-11-30'), [['Totara', 1485225, 14]])
    const month = await check(), [abroad] = month.currencies
    assert.deepEqual([month.agrees, month.figures.customersOwe.tool, month.figures.customersOwe.pantry, month.figures.money.pantry], [true, 0, 0, 4232000 + 8293400 + 50000], JSON.stringify(month))
    // Billed 15,852.25 at 1.10 is 17,437.48. Kauri's 1,090.00 settled 1,100.00 of it, a loss of 10.00.
    assert.deepEqual([abroad.customersOwe.tool, abroad.customersOwe.pantry, abroad.inBooks.billed.pantry, abroad.inBooks.exchangeGain], [1485225, 1485225, 1743748, -1000])
    console.log('Auckland: money typed in late counts from the day it came, in both currencies, and a bill left out is named')
  } finally { await h.close() }
}
