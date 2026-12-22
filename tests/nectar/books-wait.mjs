// A held request to send to the books waits for the company's time, not the few
// minutes its key lasts. The built Worker's clock is moved forward; nothing here waits.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { autonomousPolicy, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'

const day = 86_400_000
const policy = { ...autonomousPolicy(), rules: [{ id: 'hold', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P30D' }] }

/** Starts after britishMonth: the books hold everything, and `call` sends through the agent door. */
export async function booksLongWait(h, { agent, call }, studio, edge) {
  agent.now = () => Date.now()
  let books = studio(h, await h.signIn('owner@example.test'))
  const rowan = await books.customer('Rowan')
  let receipts = 0
  // Each new receipt is the same size, so only its identity tells two batches apart.
  const unsent = () => books.payment(rowan, '2027-02-01', '5', `ROWAN-${++receipts}`)

  // Every call carries a newly minted key with a consent of its own, so a later call is always a later key.
  const send = (held, claims) => call('send', {}, { key: held?.key, requestState: held?.result.requestState, claims: { consent: randomUUID(), ...claims } })
  const hold = async claims => {
    const key = randomUUID(), held = await call('send', {}, { key, claims: { consent: randomUUID(), ...claims } })
    assert.equal(held.result?.resultType, 'input_required', JSON.stringify(held.result ?? held.body))
    return { ...held, key }
  }
  const outcome = approval => approval.code ? `${approval.state} ${approval.code}` : approval.state
  const view = async held => (await agent.personJson('/agents/api/approvals/' + held.result._meta[APPROVAL].id)).approval
  const answer = async (held, action = 'approve') => {
    const { body } = await agent.decideApproval(held, action)
    return body.approval ? outcome(body.approval) : body.code
  }
  const collect = async held => {
    const next = await send(held)
    if (errorCode(next)) return errorCode(next)
    if (next.result.resultType === 'input_required') return 'waiting'
    return next.result._meta['com.runeditrun/receipt'].decision_id === held.decision.id ? `its receipt, ${next.result.structuredContent.recorded} recorded` : 'another receipt'
  }
  const sentSince = (posts, size) => [edge.posts.length - posts, edge.book.size - size]

  await unsent()
  await agent.adopt(policy)
  const seen = {}, posts = edge.posts.length, size = edge.book.size

  const refused = await hold()
  seen.no = [await answer(refused, 'reject'), await collect(refused), ...sentSince(posts, size)]

  const jti = randomUUID(), iat = seconds(), exp = iat + 300
  const keyed = await hold({ jti, iat, exp })
  const { privateKey, kid, issuer, installationId } = agent.signer
  const revocation = await signJws(privateKey, kid, 'rer-agent-access-revocation+jwt', {
    iss: issuer, aud: h.origin, business: agent.business, installation_id: installationId, token_id: jti, token_exp: exp, iat, exp: iat + 60,
  })
  assert.equal((await h.raw('/api/rer/agent-access/revoke', { body: { revocation } })).status, 200)
  seen['revoked key'] = [outcome(await view(keyed)), await answer(keyed), await collect(keyed), ...sentSince(posts, size)]

  const month = await hold()
  seen['days to answer'] = Math.round((Date.parse((await view(month)).expires_at) - Date.now()) / day)
  const offset = 29 * day
  agent.now = () => Date.now() + offset
  await h.setBindings({ CLOCK_OFFSET_MS: String(offset) })
  agent.person.cookie = await h.signIn(agent.person.email)
  books = studio(h, await h.signIn('owner@example.test'))
  const waited = await collect(month)
  // The second of two yeses at once may find the first still sending.
  const both = await Promise.all([answer(month), answer(month)])
  assert.ok(both.includes('executed') && both.every(state => state === 'executed' || state === 'executing'), both.join())
  seen['after 29 days'] = [waited, await answer(month), await collect(month), await collect(month), ...sentSince(posts, size)]

  // Stop closes a waiting send, and lifting it does not reopen the request.
  await unsent()
  await agent.adopt(policy)
  const stopped = await hold(), stoppedAt = [edge.posts.length, edge.book.size]
  await agent.adopt(policy, { paused: true })
  seen.stop = [outcome(await view(stopped)), await answer(stopped), ...sentSince(...stoppedAt)]
  await agent.adopt(policy)
  seen['stop lifted'] = [await answer(stopped), await collect(stopped), ...sentSince(...stoppedAt)]

  // A person sends the batch that was shown, then an equal new one collects. The old yes is not for it.
  const shown = await hold()
  const byHand = await h.raw('/app/pantry/send', { cookie: await h.signIn('owner@example.test'), form: new URLSearchParams({}) })
  assert.equal(byHand.status, 200)
  await unsent()
  const changedAt = [edge.posts.length, edge.book.size]
  seen['another batch of the same size'] = [await answer(shown), await collect(shown), ...sentSince(...changedAt)]

  const closed = 'refused approval_authority_lost'
  assert.deepEqual(seen, {
    no: ['rejected', 'approval_rejected', 0, 0],
    'revoked key': [closed, closed, 'approval_authority_lost', 0, 0],
    'days to answer': 30,
    'after 29 days': ['waiting', 'executed', 'its receipt, 1 recorded', 'its receipt, 1 recorded', 1, 1],
    stop: [closed, closed, 0, 0],
    'stop lifted': [closed, 'approval_authority_lost', 0, 0],
    'another batch of the same size': ['refused approval_evidence_changed', 'approval_evidence_changed', 0, 0],
  })
  await agent.adopt(autonomousPolicy())
  console.log('Held send to the books: sent once after 29 days on a double yes; No, Stop and a revoked key sent nothing')
}
