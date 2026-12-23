// A customer who joined through a payment link takes the company's own id, so a
// later bill under that id reaches this customer and adds no second one.
import assert from 'node:assert/strict'

export async function joinedReference(h, owner, prepare, customer) {
  const own = (path, body, code) => h.api(path, owner, body, code), read = async () => (await own('customers')).find(row => row.id === customer)
  const before = await own('customers')
  assert.match((await read()).external_id, /^PL-/)
  const page = () => h.page(`/app/customers/${customer}`, owner)
  assert.match(await page(), /Your own customer ID/)
  await h.api('customer.reference', prepare, { customer, external_id: 'C09' }, 403)
  const taken = before.find(row => row.id !== customer).external_id
  assert.equal((await own('customer.reference', { customer, external_id: taken }, 409)).error, 'external_id_in_use')
  assert.equal((await own('customer.reference', { customer, external_id: 'two words' }, 400)).error, 'invalid_external_id')

  assert.deepEqual(await own('customer.reference', { customer, external_id: 'C09' }), { id: customer, external_id: 'C09' })
  assert.deepEqual(await own('customer.reference', { customer, external_id: 'C09' }), { id: customer, external_id: 'C09' }, 'the same call again changes nothing')
  const fixed = await own('customer.reference', { customer, external_id: 'C10' }, 409)
  assert.equal(fixed.error, 'external_id_fixed'); assert.match(fixed.next, /already has it/)
  assert.doesNotMatch(await page(), /Your own customer ID/)

  // The agent bills the customer by the company's id: it is the one who joined.
  const { id: proposal, impact } = await h.api('proposal.create', prepare, { kind: 'amendment', title: 'Extra hours', payload: { one_off_invoice: true, reference: 'EXTRA-C09',
    customer: 'C09', lines: [{ description: 'Extra hours', amount: '10.00', taxable: false }], due_date: '2026-12-01' } })
  assert.equal(impact.invoice.customer.id, customer)
  assert.equal((await own('customers')).length, before.length)
  await h.api('proposal.withdraw', prepare, { proposal })
}
