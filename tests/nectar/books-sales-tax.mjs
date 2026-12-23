// How the synthetic Pantry of sales-ledger.mjs holds tax: it knows British VAT by
// itself, and a US bill only under a sales tax code that the call names.
import assert from 'node:assert/strict'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { applyPolicy } from './policy-helper.mjs'

/** What Pantry answers instead of recording this bill, or null when its tax is in order. */
export function taxRefusal(entry, accounts, codes) {
  for (const { net, tax, parts = 1 } of entry.lines ?? []) if (tax) {
    if (tax.country === 'US') {
      const code = codes.find(row => row.id === accounts?.salesTax)
      if (!code || Number(code.rate) !== Number(tax.rate)) return 'This bill carries US sales tax, and accounts.salesTax names no active sales tax code in Pantry.'
    } else assert.deepEqual([tax.country, tax.name, tax.treatment, tax.rate], ['GB', 'VAT', 'standard', '20'])
    assert.ok(Math.abs(tax.amount - net * Number(tax.rate) / 100) <= 5 * parts, 'tax follows its rate')
  }
  return null
}

const code = (id, name, rate, state) => ({ id, name, country: 'US', tax: 'sales tax', treatment: 'standard', rate, state })

/** A US company that charges sales tax gets its bills into the books through its agent, with nothing saved by a person. */
export async function salesTaxMonth(h, owner, { api, customer, invoice, on }, edge, { call, content }) {
  await on('2027-01-21')
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'WI', tax_mode: 'flat_rate', tax_rate: '8', tax_note: 'Synthetic reviewed rate' })
  await api('tax.review', { revision: (await api('business')).revision })
  const maple = await customer('Maple', 'USD'), sentTo = () => edge.posts.at(-1).accounts.salesTax
  await invoice(maple, '2027-01-21', ['240'])
  // No code at 8%: Pantry's own refusal reaches the agent.
  edge.state.taxCodes = [code('illinois', 'Illinois', '6.25', 'IL')]
  const refused = content(await call('send')).attention.find(row => row.customer === 'Maple')
  assert.match(refused.message, /names no active sales tax code/)
  // Two codes at 8%: the agent is asked, and told between which.
  edge.state.taxCodes.push(code('wisconsin', 'Wisconsin', '8', 'WI'), code('county', 'County', '8.00', 'WI'))
  const choose = await call('send')
  assert.equal(errorCode(choose), 'books_choose_account')
  assert.match(JSON.stringify(choose.result), /salesTaxCodeId.*wisconsin.*county/s)
  assert.doesNotMatch(JSON.stringify(choose.result), /illinois/)
  assert.equal(errorCode(await call('send', { salesTaxCodeId: 'nowhere' })), 'books_account_unknown')
  const chosen = content(await call('send', { salesTaxCodeId: 'county' }))
  assert.deepEqual([chosen.recorded, chosen.attention.filter(row => row.customer === 'Maple'), sentTo()], [1, [], 'county'])
  // One code at 8% needs no question.
  edge.state.taxCodes.pop()
  await invoice(maple, '2027-01-21', ['480'])
  assert.deepEqual([content(await call('send')).recorded, sentTo()], [1, 'wisconsin'])
}
