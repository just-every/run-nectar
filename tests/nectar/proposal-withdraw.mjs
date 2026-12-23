// An agent takes back a plan of bills that nobody has decided. Runs inside the
// planned-bills part of the first-customer journey, before its own plan is approved.
import assert from 'node:assert/strict'

export async function withdrawnPlan({ h, api, agent, propose }, sale) {
  const spare = sale.map(bill => ({ ...bill, reference: bill.reference.replace('offer-shop', 'offer-spare'), source: { ...bill.source, agreement: 'offer-spare' } }))
  const [{ proposal }] = await propose(spare), waiting = async () => (await api('proposals')).filter(row => row.status === 'pending').length, before = await waiting()
  // Only the one that asked can take it back. Another agent and the owner have their own ways.
  const other = { bearer: (await api('credential.issue', { name: 'Another agent', scopes: ['prepare'] })).key }
  const refused = await h.api('proposal.withdraw', other, { proposal }, 403)
  assert.equal(refused.error, 'proposal_prepared_by_other'); assert.match(refused.next, /rejects it at \/app\/proposals/)
  await api('proposal.withdraw', { proposal }, 403)
  assert.equal(await waiting(), before)

  assert.deepEqual(await h.api('proposal.withdraw', agent, { proposal, note: 'The customer chose another offer' }), { id: proposal, status: 'rejected', withdrawn: 4 })
  assert.equal(await waiting(), before - 1, 'the whole plan leaves the owner’s list')
  assert.match((await api(`proposals/${proposal}`)).decision_note, /^Withdrawn: The customer chose/)
  assert.match((await propose(spare))[0].next, /^This bill was taken back before a person decided it\. To propose it again, add replaces/)
  assert.equal((await api('proposal.decide', { proposal, decision: 'approved' }, 409)).error, 'already_decided')
  assert.equal((await h.api('proposal.withdraw', agent, { proposal }, 409)).error, 'already_decided')
}
