import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessToken, autonomousPolicy, heldPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { auditRows } from '../../src/modules/agent-door/conformance/audit-rows.mjs'
import { errorCode } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { heldRead, holdPolicy, providerRestriction } from './billing-link-lifetime.mjs'
import { billingAdmin } from './billing-link-admin.mjs'
import { summaryAgent } from './billing-summary.mjs'

export const businessTimezone = 'UTC'
export function harnessOptions() {
  const persistence = mkdtempSync(join(tmpdir(), 'nectar-delegation-'))
  process.once('exit', () => rmSync(persistence, { recursive: true, force: true }))
  return { persistence, localTime: '2026-11-21T00:00:00Z' }
}

const summary = 'nectar.billing.summary', detail = 'nectar.collections.detail', received = 'nectar.money.received'
const preview = 'nectar.invoice.preview', revenue = 'nectar.revenue.month'
const delivery = 'nectar.reminder.delivery', due = 'nectar.reminder.due'
const recovery = 'nectar.reminder.recovery', retention = 'nectar.retention.month'
const jobs = 'nectar.jobs.cost'
const trials = 'nectar.trials.outcomes', switched = 'nectar.switch.preview'
const plan = 'nectar.reminder.plan', refunds = 'nectar.refund.status'
const emailed = 'nectar.invoice.delivery', card = 'nectar.customer.card', planned = 'nectar.bills.planned', cards = 'nectar.cards.attention', back = 'nectar.money.taken_back'
const window = { from: '2026-11-01T00:00:00Z', to: '2026-11-20T00:00:00Z', asOf: '2026-11-20T00:00:00Z' }

export async function delegatedReadsFlow(h, owner) {
  const { agent } = await summaryAgent(h, owner)
  const api = (path, body) => h.api(path, owner, body)
  const period = '2026-09'
  const { id: customer } = await api('customer.create', { external_id: 'private-account', name: 'Synthetic', billing_email: 'private@example.test' })
  const { id: product } = await api('product.create', { code: 'billing', name: 'Synthetic service' })
  const { id: price } = await api('price.create', { product, kind: 'flat', unit_amount: '30.00', taxable: false })
  const { id: subscription } = await api('subscription.create', { customer, start_date: period + '-01', anchor_day: 1, price: [price] })
  const run = await api('billrun.prepare', { period })
  const invoice = (await api('runs/' + run.id)).invoices[0].id
  await api('invoice.approve', { invoice, acknowledge: true })
  await api('invoice.finalise', { invoice, issue_date: '2026-10-01' })
  await api('proposal.create', { kind: 'amendment', title: 'Synthetic later bill', payload: { one_off_invoice: true, reference: 'LATER-1', customer, lines: [{ description: 'Workshop', amount: '30.00', taxable: false }], service_date: '2026-12-01', due_date: '2026-12-15' } })
  const { id: trial } = await api('subscription.create', { customer, start_date: '2026-10-01', price: [price],
    trial_payment: 'none', trial_end: '2026-11-01' })
  await api('trial.resolve', { subscription: trial })
  const args = { [jobs]: { from: '2026-09-01', to: '2026-10-01', currency: 'USD', useNectarPrepaid: true }, [trials]: { from: '2026-11-01', to: '2026-11-02' }, [switched]: {}, [summary]: { ...window, metric: 'confirmed_collections' }, [detail]: window, [received]: { from: '2026-11-01', to: '2026-11-20' }, [recovery]: window,
    [preview]: { subscription, period }, [revenue]: { period }, [retention]: { period }, [due]: { limit: 1 }, [plan]: { customer }, [card]: { customer }, [cards]: {}, [back]: {}, [delivery]: { invoice, stage: 1 }, [refunds]: { invoice }, [emailed]: { invoice }, [planned]: { customer } }
  const tools = Object.keys(args).sort()
  const custom = await api('role.define', { name: 'Ledger', capabilities: ['read.invoices', 'read.payments', 'read.reports'] })
  async function sponsor(role, businessRole = 'member') {
    const email = role + '@example.test', sub = randomUUID(), name = 'Synthetic ' + role
    const { id } = await api('access.give', { email, name, role, ...(role === 'custom' ? { custom_role: custom.id } : {}) })
    const cookie = await h.signIn(email, { requested: true })
    assert.equal((await h.api('me', cookie)).role, role)
    const { operator } = await (await h.raw('/auth/session', { cookie })).json()
    assert.equal(operator.role, 'member')
    const member = { id: sub, email, name, role: businessRole, invite: 1 }
    const claims = { sub, email, act: { sub: randomUUID(), name: 'Synthetic agent' }, consent: randomUUID() }
    return { id, operatorId: operator.id, member, cookie, claims, token: await accessToken(agent, claims) }
  }
  const accountant = await sponsor('accountant'), finance = await sponsor('finance')
  const collections = await sponsor('collections'), sales = await sponsor('sales', 'admin'), ledger = await sponsor('custom')
  const promoted = await h.raw('/auth/operator/role', { cookie: owner, body: { operatorId: sales.operatorId, role: 'admin' } })
  assert.equal(promoted.status, 200)
  sales.cookie = await h.signIn(sales.member.email)
  assert.equal((await h.api('me', sales.cookie)).role, 'sales')
  const staff = [accountant, finance, collections, sales, ledger]
  const roster = staff.map(person => person.member)
  const settings = async (rev, team, extra = {}, status = 200) => {
    const { issuer, installationId, kid, privateKey } = agent.signer, iat = seconds()
    const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
      v: 1, iss: issuer, aud: h.origin, sub: installationId, business: agent.business, email: agent.person.email,
      owner_id: agent.person.sub, jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team, ...extra,
    })
    assert.equal((await h.raw('/api/rer/business-settings', { body: { settings } })).status, status)
  }
  const call = (who, tool, options) => agent.tool(tool, args[tool], { token: who.token, ...options })
  // Hosted Business supplies the owner subject and a separate executor, with team=null.
  const original = { token: await accessToken(agent, { scope: 'read.reports' }) }
  const listed = await agent.mcp('tools/list', {}, original)
  assert.deepEqual(listed.result.tools.map(tool => tool.name), [summary])
  assert.equal(listed.result.tools[0].annotations.readOnlyHint, true)
  for (const tool of tools) {
    assert.equal((await agent.tool(tool, args[tool])).status, 200)
    assert.equal((await call(original, tool)).status, tool === summary ? 200 : 403)
    assert.equal((await call(accountant, tool)).status, 401)
  }
  assert.doesNotMatch(await h.page('/app/access', owner), /action="[^"]*billing-link"/)
  await settings(2, roster, { sub: randomUUID() }, 403)
  await settings(2, roster.map(({ id, ...rest }) => rest))
  assert.equal((await call(accountant, revenue)).status, 401)
  await settings(3, roster)
  for (const tool of tools) assert.equal((await call(accountant, tool)).status, 401)
  assert.equal((await agent.mcp('tools/list', {}, { token: accountant.token })).status, 401)
  const admin = billingAdmin(h, owner)
  await admin.verify(staff, agent)
  const snapshot = async () => ({
    runs: await api('runs'), invoice: await api('invoices/' + invoice), notices: await api('notices'),
    reports: (await h.database.prepare('SELECT * FROM nc_company_number_reports').all()).results,
    mails: h.mails.length,
  })
  const before = await snapshot()
  const ownerRead = async tool => {
    const answer = await agent.tool(tool, args[tool])
    assert.equal(errorCode(answer), null)
    if (tool === jobs) assert.equal(answer.result.structuredContent.earned.reason, 'no_recorded_drawdown')
    else if (tool === recovery) {
      const { available, coverage, totals } = answer.result.structuredContent
      assert.deepEqual([available, coverage, totals], [false, 'no_source', null])
    } else if (tool === switched) assert.match(answer.result.structuredContent.headline, /no Stripe records have been brought into Nectar/)
    else assert.equal(answer.result.structuredContent.available, true)
    return answer.result.structuredContent
  }
  const expected = {}
  for (const tool of tools) expected[tool] = await ownerRead(tool)
  assert.equal(expected[trials].totals.endedUnpaid, 1)
  assert.equal(expected[revenue].recognizedCents, 3000)
  assert.equal(expected[retention].newMrrCents, 3000)
  assert.equal(expected[retention].netRetention.value, null)
  assert.deepEqual(expected[delivery], { available: true, status: 'no_record', followUp: 'none' })
  assert.equal(expected[plan].balanceCents, 3000)
  assert.deepEqual(expected[due].invoices, [{ customer, invoice, dueDate: '2026-10-31', currency: 'USD', daysOverdue: 21,
    balanceCents: 3000, stage: 15, recordedStage: null, next: 'review_plan', hold: null, promisedThrough: null }])
  assert.equal(expected[preview].invoices[0].totalCents, 3000)
  assert.equal(expected[card].state, 'none')
  assert.deepEqual([expected[cards].attention, expected[cards].changed], [[], []])
  assert.deepEqual([expected[back].items, expected[back].more, expected[back].stripeReports], [[], false, false], 'An empty list says that no Stripe webhook could have filled it')
  assert.deepEqual(expected[refunds].requests, [])
  assert.deepEqual([expected[emailed].status, expected[emailed].sends], ['not_emailed', []])
  assert.deepEqual(expected[planned].bills.map(bill => [bill.reference, bill.status, bill.issueOn, bill.totalCents]), [['LATER-1', 'awaiting_approval', '2026-12-01', 3000]])
  for (const tool of [summary, detail]) assert.deepEqual(expected[tool].amounts, [])
  const checkBase = async () => {
    await h.restart(undefined, process.env.NECTAR_DELEGATION_BASE)
    for (const tool of tools) {
      assert.equal((await call(accountant, tool)).status, 401)
      if (tool === summary) assert.deepEqual(await ownerRead(tool), expected[tool])
      else {
        const absent = await agent.tool(tool, args[tool])
        assert.deepEqual([absent.status, errorCode(absent)], [400, 'tool_not_found'])
      }
    }
    await h.restart(undefined, 'dist/server')
  }
  if (process.env.NECTAR_DELEGATION_BASE) await checkBase()
  // Reading signed bills back needs invoices and payments.
  // Full read also lends the two books reads, statement matching and the check of a move. Sending to the
  // books needs a person who may approve. Matching reads customers, bills and
  // payments; recording a line, moving a payment or bringing a card payment also needs receivables, and
  // preparing a bill needs a person who may prepare one in Nectar. Mailing a bill
  // needs a person who may approve, and a reminder one who handles receivables.
  const bills = ['nectar.bill.correct', 'nectar.bills.propose'], billed = 'nectar.bills.read', mail = 'nectar.invoice.send', remind = 'nectar.reminder.send'
  const match = 'nectar.statement.match', recording = ['nectar.card_payments.propose', 'nectar.payment.move', 'nectar.statement.record']
  const fullReads = [billed, 'nectar.books.check', 'nectar.books.entries', match, 'nectar.move.check'], bookSend = 'nectar.books.send'
  const check = async (who, permitted, others = permitted === tools ? fullReads : []) => {
    const listed = await agent.mcp('tools/list', {}, { token: who.token })
    assert.equal(listed.status, 200)
    assert.deepEqual(listed.result.tools.map(tool => tool.name), [...permitted, ...others].toSorted())
    for (const tool of tools) {
      const answer = await call(who, tool)
      if (permitted.includes(tool)) {
        assert.equal(answer.status, 200)
        assert.deepEqual(answer.result.structuredContent, expected[tool], tool)
        assert.doesNotMatch(JSON.stringify(answer.result.structuredContent), /@|private|synthetic|recipient/i)
      } else {
        assert.deepEqual([answer.status, errorCode(answer)], [403, 'insufficient_scope'], tool)
        assert.equal(answer.result, undefined)
      }
    }
  }
  await check(accountant, tools)
  if (process.env.NECTAR_DELEGATION_BASE) {
    for (const tool of tools) console.log('Synthetic accountant', tool, JSON.stringify(args[tool]), 'v0.1.15 401 -> linked 200', JSON.stringify(expected[tool]))
  }
  await check(finance, tools, [...fullReads, bookSend, ...bills, mail, remind, ...recording])
  await check(collections, [due, plan, delivery, refunds, emailed, card, cards, back, received, planned], [billed, match, remind, ...recording])
  await check(sales, [])
  await check(ledger, [summary, detail, received, revenue, retention, refunds], [billed])

  const grant = async (who, scope, changes = {}) => ({ token: await accessToken(agent, { ...who.claims, scope, ...changes }) })
  const single = await grant(accountant, 'read.revenue_month')
  for (const tool of tools) {
    const scoped = await grant(accountant, agent.listed.get(tool)._meta['com.runeditrun/scope'])
    await check(scoped, tool === recovery ? [] : [tool])
  }
  const joined = 'read.reminder_recovery read.reminder_delivery read.collection_detail'
  await check(await grant(accountant, joined), [recovery, delivery, detail])
  await check(await grant(accountant, 'read.reminder_delivery read.collection_detail'), [delivery, detail])
  await check(await grant(collections, joined), [delivery])
  await check(await grant(ledger, joined), [detail])
  await check(await grant(accountant, 'read.reports read.customers read.subscriptions read.invoices read.payments'), [summary])
  for (const [name, input] of [['nectar.setup.status', {}], ['nectar.customer.billing', { customer }]]) {
    assert.equal((await agent.tool(name, input, { token: accountant.token })).status, 403)
  }
  assert.equal((await call(accountant, revenue, await grant(accountant, 'read.revenue_month', { email: sales.claims.email }))).status, 401)
  assert.equal((await call(accountant, revenue, await grant(accountant, 'read.revenue_month', { sub: randomUUID() }))).status, 401)
  assert.equal((await call(accountant, revenue, await grant(accountant, 'read.revenue_month', { consent: '' }))).status, 401)
  assert.equal(errorCode(await agent.tool('nectar.invoice.approve', { invoice }, single)), 'tool_not_found')
  await h.api('invoice.refund.execute', { bearer: accountant.token }, { invoice, confirm: true }, 401)

  const policy = autonomousPolicy()
  policy.rules.push({ id: 'owner-check', class: 'sensitive', do: 'review' })
  policy.reviewers = ['role:owner']
  await agent.adopt(policy)
  const reviewed = await call(single, revenue)
  assert.deepEqual(reviewed.result.structuredContent, expected[revenue])
  assert.equal(reviewed.decision.disposition, 'review')
  const review = reviewed.result._meta['com.runeditrun/review']
  await h.restart()
  const reviews = (await agent.personJson('/agents/api/reviews')).reviews
  assert.ok(reviews.some(row => row.id === review.id && row.tool === revenue && row.decision_id === reviewed.decision.id))
  for (const path of ['reviews', 'audit', 'state']) {
    assert.equal((await h.raw('/agents/api/' + path, { cookie: accountant.cookie })).status, 401)
  }
  const audit = (await auditRows(agent, { agents: [accountant.claims.act.sub] })).rows.find(row => row.id === reviewed.decision.id)
  assert.deepEqual([audit.sponsor.id, audit.review.id, audit.scopes, audit.outcome], [accountant.operatorId, review.id, ['read.revenue_month'], 'done'])
  assert.equal((await call(sales, revenue)).status, 403)
  assert.deepEqual((await agent.personJson('/agents/api/reviews')).reviews, reviews)

  // The same signed grant loses authority on both a pending and a completed read.
  await agent.adopt(holdPolicy)
  await heldRead(h, agent, call, grant, finance, admin, expected[revenue])
  const held = await call(ledger, detail)
  const pending = await call(ledger, summary)
  for (const answer of [held, pending]) {
    assert.equal(answer.result.resultType, 'input_required')
    assert.equal(answer.result.structuredContent, undefined)
  }
  assert.equal((await agent.decideApproval(held)).body.approval.state, 'executed')
  const resume = () => call(ledger, detail, { requestState: held.result.requestState })
  assert.deepEqual((await resume()).result.structuredContent, expected[detail])
  await api('role.update', { role: custom.id, revision: 1, capabilities: ['read.reports'] })
  const refused = (await agent.decideApproval(pending)).body.approval
  assert.deepEqual([refused.state, refused.code], ['refused', 'insufficient_scope'])
  assert.equal((await resume()).status, 403)
  await agent.adopt(autonomousPolicy())
  await h.restart()
  await check(ledger, [revenue, retention])
  const normalized = 'reports/normalized-mrr?period=' + period
  assert.equal((await h.api(normalized, ledger.cookie)).totalCents, expected[retention].closingMrrCents)
  await api('role.update', { role: custom.id, revision: 2, capabilities: ['read.invoices', 'read.reports'] })
  await check(ledger, [revenue, retention])
  await api('role.update', { role: custom.id, revision: 3, capabilities: custom.capabilities })
  await check(ledger, [summary, detail, received, revenue, retention, refunds], [billed])
  // Native invoice/customer reads alone do not open the cadence and task doors.
  const records = ['read.customers', 'read.invoices']
  let revision = 4
  for (const [capabilities, permitted, statements = []] of [
    [records, [emailed, planned]], [['receivables', 'read.invoices'], []], [['receivables', 'read.customers'], []],
    [[...records, 'receivables'], [delivery, emailed, planned]], [[...records, 'read.payments'], [plan, refunds, emailed, card, cards, back, received, planned], [billed, match]],
    [['read.invoices', 'read.payments', 'receivables'], [refunds, received], [billed]], [['read.customers', 'read.payments', 'receivables'], [card, cards, received]],
    [[...records, 'read.payments', 'receivables'], [received, due, plan, delivery, refunds, emailed, card, cards, back, planned], [billed, match, remind, ...recording]],
    [[...records, 'read.payments', 'read.reports'], [summary, detail, received, revenue, retention, plan, refunds, emailed, card, cards, back, planned], [billed, match]],
    [[...records, 'read.payments', 'read.reports', 'receivables'], [summary, detail, received, revenue, retention, due, plan, delivery, refunds, recovery, emailed, card, cards, back, planned], [billed, match, remind, ...recording]],
    [custom.capabilities, [summary, detail, received, revenue, retention, refunds], [billed]],
  ]) {
    await api('role.update', { role: custom.id, revision: revision++, capabilities })
    await check(ledger, permitted, statements)
    await h.api(normalized, ledger.cookie, undefined, permitted.includes(retention) ? 200 : 403)
  }
  const families = [...records, 'read.subscriptions', 'read.payments', 'read.reports']
  const limited = await grant(ledger, 'read.trial_outcomes')
  await api('role.update', { role: custom.id, revision: revision++, capabilities: families })
  await agent.adopt(heldPolicy())
  for (const reader of [limited, await grant(accountant, 'read.trial_outcomes')]) {
    const unavailable = await call(reader, trials)
    assert.equal(errorCode(unavailable), 'trial_approver_unavailable')
    assert.equal(unavailable.result.requestState, undefined)
  }
  const authorized = await grant(finance, 'read.trial_outcomes')
  const trialHold = await call(authorized, trials)
  assert.equal(trialHold.result.resultType, 'input_required')
  const path = '/agents/api/approvals/' + trialHold.result._meta['com.runeditrun/approval'].id
  assert.equal((await h.raw(path, { cookie: owner })).status, 403)
  const { approval: { revision: policyRevision, summary_sha256 } } = await (await h.raw(path, { cookie: finance.cookie })).json()
  const decision = await h.raw(path + '/approve', { cookie: finance.cookie, body: { revision: policyRevision, summary_sha256 } })
  assert.equal((await decision.json()).approval.state, 'executed')
  assert.deepEqual((await call(authorized, trials, { requestState: trialHold.result.requestState })).result.structuredContent, expected[trials])
  await agent.adopt(autonomousPolicy())
  for (const missing of families) {
    await api('role.update', { role: custom.id, revision: revision++, capabilities: families })
    await check(limited, [trials])
    await agent.adopt(holdPolicy)
    const heldTrial = await call(limited, trials), pendingTrial = await call(limited, trials)
    assert.equal((await agent.decideApproval(heldTrial)).body.approval.state, 'executed')
    const resumeTrial = () => call(limited, trials, { requestState: heldTrial.result.requestState })
    assert.deepEqual((await resumeTrial()).result.structuredContent, expected[trials])
    await api('role.update', { role: custom.id, revision: revision++, capabilities: families.filter(f => f !== missing) })
    assert.equal((await agent.decideApproval(pendingTrial)).body.approval.code, 'insufficient_scope', missing)
    assert.equal((await resumeTrial()).status, 403, missing)
    await check(limited, [])
    await agent.adopt(autonomousPolicy())
  }
  await api('role.update', { role: custom.id, revision: revision++, capabilities: custom.capabilities })
  if (process.env.NECTAR_DELEGATION_BASE) {
    await checkBase()
    await check(accountant, tools)
  }
  assert.deepEqual(await snapshot(), before, 'no invoice, reporting, notice or mail effects')

  await agent.adopt(holdPolicy)
  const delegated = await grant(accountant, 'read.retention_month')
  const granted = await call(delegated, retention), unlinked = await call(delegated, retention)
  assert.equal((await agent.decideApproval(granted)).body.approval.state, 'executed')
  const repeat = () => call(delegated, retention, { requestState: granted.result.requestState })
  assert.deepEqual((await repeat()).result.structuredContent, expected[retention])
  await admin.unlink(accountant)
  await h.restart()
  for (const tool of tools) assert.equal((await call(accountant, tool)).status, 401)
  assert.equal((await agent.mcp('tools/list', {}, { token: accountant.token })).status, 401)
  assert.equal((await repeat()).status, 401)
  assert.equal((await agent.decideApproval(unlinked)).body.approval.code, 'sponsor_unavailable')
  await admin.link(accountant)
  assert.equal(errorCode(await repeat()), 'sponsor_unavailable')
  await agent.adopt(autonomousPolicy())
  await check(accountant, tools)

  const business = agent.business
  agent.business = 'different-business'
  const foreign = await policyEnvelope(agent, autonomousPolicy())
  const conflict = await h.raw('/api/rer/agent-policy', { body: { policy: foreign.policy } })
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).code, 'policy_stale')
  assert.equal((await agent.personJson('/agents/api/policy/head')).head.seq, agent.seq)
  assert.equal((await call(await grant(accountant, 'read.revenue_month'), revenue)).status, 401)
  assert.equal((await agent.tool(summary, args[summary])).status, 401)
  agent.business = business
  await agent.adopt(autonomousPolicy())
  for (const key of ['RER_OWNER_CLAIM_INSTALLATION_ID', 'RER_OWNER_CLAIM_ISSUER']) {
    const value = h.vars[key]
    await h.setBindings({ [key]: value + '-changed' })
    for (const who of [accountant, original]) assert.equal((await call(who, summary)).status, 401)
    await h.setBindings({ [key]: value })
  }
  await api('mfa.policy', { scope: 'roles', roles: ['finance', 'owner'] })
  const unverified = await h.signIn(h.vars.OWNER_EMAIL)
  assert.equal((await h.raw('/agents/api/approvals', { cookie: unverified })).status, 401)
  assert.equal((await call(finance, revenue)).status, 401)
  await api('access.end', { member: collections.id })
  assert.equal((await call(collections, plan)).status, 401)
  assert.equal((await call(collections, delivery)).status, 401)
  assert.equal((await call(collections, due)).status, 401)
  await api('access.give', { email: collections.member.email, name: collections.member.name, role: 'accountant' })
  assert.equal((await call(collections, revenue)).status, 401, 'reinstatement does not transfer a link')
  await admin.link(collections)
  await check(collections, tools)
  await providerRestriction(h, owner, { ...collections, cookie: await h.signIn(collections.member.email) }, call)

  const replacement = { ...ledger.member, id: randomUUID() }
  const changed = roster.map(p => p === ledger.member ? replacement : p)
  await agent.adopt(holdPolicy)
  const orphan = await call(ledger, revenue)
  await settings(4, changed)
  await settings(2, roster, {}, 409)
  const successor = { ...ledger, member: replacement, ...await grant(ledger, 'read.revenue_month', { sub: replacement.id }) }
  for (const who of [ledger, successor]) assert.equal((await call(who, revenue)).status, 401)
  await admin.link(successor)
  assert.equal((await call(ledger, revenue)).status, 401)
  assert.equal((await agent.decideApproval(orphan)).body.approval.code, 'sponsor_unavailable')
  assert.equal((await call(successor, revenue)).result.resultType, 'input_required')
  await settings(5, roster.filter(row => row.id !== ledger.claims.sub))
  await settings(6, changed)
  assert.equal((await call(successor, revenue)).status, 401, 're-listing does not restore a withdrawn link')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'standard', class: 'standard', do: 'autonomous' }] })
  assert.equal(errorCode(await call(single, revenue)), 'policy_unset')
  await agent.adopt({ ...autonomousPolicy(), rules: [{ id: 'stop', class: '*', do: 'blocked' }] })
  assert.equal(errorCode(await call(single, revenue)), 'policy_blocked')
  await agent.adopt(policy, { paused: true })
  assert.equal(errorCode(await call(single, revenue)), 'agents_paused')
  await agent.adopt(holdPolicy)
  const revoked = await call(single, revenue)
  await agent.adopt(policy, { revoked: { agents: [], consents: [accountant.claims.consent] } })
  const closed = await agent.decideApproval(revoked)
  assert.deepEqual([closed.status, closed.body.approval.state, closed.body.approval.code], [200, 'refused', 'approval_authority_lost'])
  assert.equal((await call(single, revenue, { requestState: revoked.result.requestState })).status, 401)
  assert.equal((await call(single, revenue)).status, 401)
  assert.deepEqual(await ownerRead(revenue), expected[revenue])
  await agent.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [accountant.claims.consent] } })
  await api('mfa.policy', { scope: 'off' })
  assert.deepEqual((await call(finance, revenue)).result.structuredContent, expected[revenue])
  await agent.adopt(holdPolicy, { revoked: { agents: [], consents: [accountant.claims.consent] } })
  await settings(7, changed, { owner_id: undefined })
  assert.equal((await call(finance, revenue)).status, 401)
  await settings(8, changed)
  assert.equal((await call(finance, revenue)).status, 401, 'missing signed owner evidence ended the assignment')
  await admin.link(finance)
  const stopped = await call(finance, revenue)
  const handle = stopped.result._meta['com.runeditrun/approval']
  const approvalPath = '/agents/api/approvals/' + handle.id
  const { approval } = await agent.personJson(approvalPath)
  await settings(9, null, { detached: true })
  await h.restart()
  await settings(10, roster, {}, 404)
  const decided = await agent.personRequest(approvalPath + '/approve', { method: 'POST',
    body: JSON.stringify({ revision: approval.revision, summary_sha256: approval.summary_sha256 }) })
  assert.equal(decided.status, 403)
  assert.equal((await call(finance, revenue, { requestState: stopped.result.requestState })).status, 401)
  assert.equal((await agent.tool(revenue, args[revenue])).status, 401)
  assert.equal((await agent.tool(delivery, args[delivery])).status, 401)
  assert.equal((await agent.tool(recovery, args[recovery])).status, 401)
  assert.equal((await call(finance, recovery)).status, 401)
  assert.equal((await agent.tool(due, args[due])).status, 401)
  assert.equal((await call(finance, due)).status, 401)
  assert.equal((await agent.tool(retention, args[retention])).status, 401)
  assert.equal((await call(finance, retention)).status, 401)
  assert.equal((await agent.tool(jobs, args[jobs])).status, 401)
  assert.equal((await call(finance, jobs)).status, 401)
  assert.equal((await agent.tool(trials, args[trials])).status, 401)
  assert.equal((await call(finance, trials)).status, 401)
  assert.equal((await call(finance, delivery)).status, 401)
  assert.equal((await call(finance, revenue)).status, 401)
  await agent.adopt({ ...policy, reviewers: ['person:' + finance.claims.sub] }, { paused: true, revoked: { agents: [], consents: [accountant.claims.consent] } })
  assert.deepEqual(agent.points.filter(point => !point.ok), [])
  console.log('Native owner binding, all eleven scope checks, reassignment, held reads, withdrawal, replay, Stop and restart passed.')
}
