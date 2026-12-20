import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPortability, readArchive } from '@runeditrun/rer/modules/portability'
import { migrationReplay } from '@runeditrun/rer/modules/portability/migration-history'
import { portabilityPolicy } from '../../scripts/installer/local.mjs'
import { coreMigrations, harness } from './harness.mjs'
import { applyPolicy } from './policy-helper.mjs'

// Restore the same draft and credential history in another installation.
// A missing draft or credential verifier alone would not prove isolation.
async function restoreInto(source, target) {
  const { exports } = await createPortability({ db: source.database, policy: portabilityPolicy })
  const archive = await exports.create()
  while ((await exports.advance(archive, { maxParts: 16 })).phase === 'building') {}
  const replay = migrationReplay(await coreMigrations(), portabilityPolicy)
  const { imports } = await createPortability({ db: target.database, policy: portabilityPolicy, migrations: async () => replay })
  let transfer
  for await (const record of readArchive(await exports.download(archive))) {
    if (record.kind === 'manifest') transfer = await imports.create(record)
    if (record.kind === 'part') {
      assert.ok(!record.items.some(item => item.table === 'nc_orbit_key_authority'))
      await imports.uploadPart(transfer, record.index, record)
    }
    if (record.kind === 'closing') await imports.finalize(transfer, record)
  }
}

const persistence = await mkdtemp(join(tmpdir(), 'nectar-orbit-'))
const base = process.env.NECTAR_ORBIT_BASE
const migrations = await coreMigrations()
const cut = migrations.findIndex(row => row.name === '0180_orbit_continuity.sql')
assert.equal(migrations[cut - 1].name, '0179_orbit_draft_status.sql')
const h = await harness({ persistence, ...(base ? { serverDirectory: base, applyMigrations: migrations.slice(0, cut) } : {}), localTime: '2034-10-01T18:00:00Z' })
try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const owner = await h.signIn('owner@example.test')
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  const api = (action, body, status) => h.api(action, owner, body, status)
  await api('business.configure', { legal_name: 'Orbit billing journey', timezone: 'UTC', invoice_prefix: 'ORB', payment_terms_days: 30 })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'no_tax', tax_note: 'Synthetic Orbit billing journey' })
  await api('tax.review', { revision: (await api('business')).revision })
  const { id: entity } = await api('entity.create', {
    revision: (await api('business')).revision, legal_name: 'Orbit West Billing', address: '1 Test Way, CA',
    ein: '12-3456789', payment_terms_days: 30, processor_account_ref: 'acct_synthetic_orbit',
    ledger_company_ref: 'synthetic-orbit-ledger', tax_registration: 'CA synthetic',
    invoice_prefix: 'ORB-WEST', invoice_number_width: 4,
  })
  for (const role of ['finance', 'accountant', 'developer']) {
    await api('access.give', { role, name: role, email: `${role}@orbit.example.test` })
  }
  const finance = await h.signIn('finance@orbit.example.test', { requested: true })
  const accountant = await h.signIn('accountant@orbit.example.test', { requested: true })
  const customerExternal = 'orbit-account-synthetic-1'
  const email = 'billing@orbit.example.test'
  const { id: customer } = await api('customer.create', { external_id: customerExternal, name: 'Orbit Test Customer', billing_email: email })
  const { id: product } = await api('product.create', { code: 'orbit-seats', name: 'Orbit seat plan' })
  const { id: price } = await api('price.create', { product, kind: 'seat', unit_amount: '25.50', taxable: false, nickname: 'Quoted seat rate' })
  const { id: replacementProduct } = await api('product.create', { code: 'orbit-replacement', name: 'Replacement plan' })
  const { id: replacement } = await api('price.create', { product: replacementProduct, kind: 'seat', unit_amount: '40', taxable: false })
  const mapping = { product_code: 'orbit-seat-sku', won_stage: 'closed-won-sales', price }
  assert.equal((await h.api('orbit.mapping.save', finance, mapping, 403)).error, 'owner_required')
  assert.match(await h.page('/app/proposals', owner), /href="\/app\/orbit-drafts"/)
  assert.match(await h.page('/app/orbit-drafts', owner), /Orbit won stage/)
  assert.equal((await h.submit('orbit.mapping.save', owner, mapping, '/app/orbit-drafts')).searchParams.get('notice'), 'Saved.')
  assert.match(await h.page('/app/orbit-drafts', owner), /Quoted seat rate/)
  await api('credential.issue', { name: 'Mixed scopes', scopes: ['orbit', 'prepare'] }, 400)
  const developer = await h.signIn('developer@orbit.example.test', { requested: true })
  const statusGrant = { name: 'Orbit workflow', scopes: ['orbit_status'] }
  assert.match(await h.page('/app/access', owner), /value="orbit_status"/)
  assert.doesNotMatch(await h.page('/app/access', developer), /value="orbit_status"/)
  assert.equal((await h.api('credential.issue', developer, statusGrant, 403)).error, 'owner_required')
  for (const scope of ['prepare', 'usage', 'orbit', 'checkout']) {
    await api('credential.issue', { ...statusGrant, scopes: ['orbit_status', scope] }, 400)
  }
  const credential = await api('credential.issue', { name: 'Orbit workflow', scopes: ['orbit'] })
  const orbit = { bearer: credential.key }
  const receive = (body, status) => h.api('orbit.deal.receive', orbit, body, status)
  const quote = {
    deal_id: 'orbit-deal-synthetic-1', stage: mapping.won_stage, product_code: mapping.product_code,
    customer_external_id: customerExternal, quantity: 3, term_months: 12, start_date: '2034-08-01',
  }
  await h.api('orbit.deal.receive', undefined, quote, 401)
  await api('orbit.deal.receive', quote, 403)
  await h.api('orbit-drafts', orbit, undefined, 403)
  assert.deepEqual(await receive({ deal_id: quote.deal_id, stage: 'negotiation', product_code: quote.product_code }), { ignored: true })
  assert.deepEqual(await api('orbit-drafts'), [])
  assert.equal((await receive({ ...quote, product_code: 'unmapped' }, 409)).error, 'orbit_product_unmapped')
  assert.equal((await receive({ ...quote, customer_external_id: 'unknown' }, 404)).error, 'customer_not_found')

  const deliveries = await Promise.all([receive(quote), receive(quote)])
  const draft = deliveries[0].id
  assert.equal(deliveries[1].id, draft)
  assert.deepEqual(deliveries.map(result => result.replayed).sort(), [false, true])
  assert.deepEqual(await receive(quote), { id: draft, replayed: true })
  assert.equal((await receive({ ...quote, quantity: 4 }, 409)).error, 'orbit_deal_changed')
  assert.deepEqual((await api('orbit-drafts')).map(row => row.id), [draft])
  const saved = await api(`orbit-drafts/${draft}`)
  assert.deepEqual([saved.deal_ref, saved.customer_id, saved.price_id, saved.quantity, saved.term_months, saved.start_date, saved.subscription_id],
    [quote.deal_id, customer, price, 3, 12, '2034-08-01', null])
  assert.equal(saved.product_code, quote.product_code)
  assert.equal(saved.customer_external_id, quote.customer_external_id)
  assert.match(saved.review_fingerprint, /^[a-f0-9]{64}$/)
  assert.match(await h.page('/app', finance), /Orbit subscription draft awaiting approval/)
  const path = `/app/orbit-drafts/${draft}`
  const form = await h.page(path, finance)
  assert.match(form, /Quoted seat rate/)
  assert.match(form, /name="quantity" value="3"/)
  assert.match(form, /name="start_date" value="2034-08-01"/)
  assert.ok(form.includes(`name="review_fingerprint" value="${saved.review_fingerprint}"`))
  assert.doesNotMatch(await h.page(path, accountant), /Approve subscription/)
  assert.deepEqual((await api(`customers/${customer}`)).subscriptions, [])
  const prepare = async period => (await api(`runs/${(await api('billrun.prepare', { period })).id}`)).invoices
  assert.deepEqual(await prepare('2034-08'), [])
  assert.deepEqual(await prepare('2034-09'), [])

  const approved = { quantity: 5, term_months: 1, start_date: '2034-09-01' }
  const originalReview = { draft, review_fingerprint: saved.review_fingerprint, ...approved }
  await api('customer.entity', { customer, entity, confirm: true, revision: (await api('business')).revision })
  assert.equal((await h.api('orbit.draft.approve', finance, originalReview, 409)).error, 'orbit_review_stale')
  assert.deepEqual((await api(`customers/${customer}`)).subscriptions, [])
  const review = await api(`orbit-drafts/${draft}`)
  assert.equal(review.billing_entity_id, entity)
  assert.match(await h.page(path, finance), /Orbit West Billing/)
  const confirm = { ...originalReview, review_fingerprint: review.review_fingerprint }
  await h.api('orbit.draft.approve', orbit, confirm, 403)
  await h.api('orbit.draft.approve', accountant, confirm, 403)
  await h.api('orbit.draft.approve', finance, { ...confirm, term_months: 2 }, 400)
  // A later mapping applies to future deals. The original quote keeps its price version.
  await api('orbit.mapping.save', { ...mapping, price: replacement })
  await h.rejectAudit('orbit.draft.approve')
  await h.api('orbit.draft.approve', finance, confirm, 500)
  await h.rejectAudit(null)
  assert.deepEqual((await api(`customers/${customer}`)).subscriptions, [])
  const approvals = await Promise.all([h.submit('orbit.draft.approve', finance, confirm, path), h.submit('orbit.draft.approve', finance, confirm, path)])
  const outcomes = approvals.map(result => result.searchParams.get('error') ?? result.searchParams.get('notice'))
  assert.deepEqual(outcomes.sort(), ['Saved.', 'orbit_draft_already_approved'])
  const decision = await api(`orbit-drafts/${draft}`)
  assert.deepEqual(decision.approved_terms, approved)
  assert.equal(decision.approved_by, 'finance@orbit.example.test')
  assert.match(decision.approved_fingerprint, /^[a-f0-9]{64}$/)
  assert.equal(decision.review_fingerprint, null)
  assert.match(await h.page(path, finance), new RegExp(`/app/subscriptions/${decision.subscription_id}`))
  assert.deepEqual(await receive(quote), { id: draft, replayed: true })
  const [subscription] = (await api(`customers/${customer}`)).subscriptions
  assert.deepEqual([subscription.id, subscription.start_date, subscription.contract_term_months, subscription.contract_end_date],
    [decision.subscription_id, '2034-09-01', 1, '2034-10-01'])
  assert.deepEqual(await prepare('2034-08'), [])
  const invoices = await prepare('2034-09')
  assert.equal(invoices.length, 1)
  const invoice = invoices[0].id
  await h.api('invoice.approve', finance, { invoice, acknowledge: true })
  await h.api('invoice.finalise', finance, { invoice, issue_date: '2034-10-01' })
  const issued = await api(`invoices/${invoice}`)
  assert.deepEqual([issued.status, issued.subscription_id, issued.period_start, issued.period_end, issued.total_cents],
    ['issued', subscription.id, '2034-09-01', '2034-10-01', 12750])
  assert.match(issued.number, /^ORB-WEST-/)
  assert.deepEqual(issued.lines.map(line => [line.price_id, String(line.quantity), line.amount_cents]), [[price, '5', 12750]])
  assert.deepEqual(await prepare('2034-10'), [], 'the approved one-month term has ended')
  const evidence = (await api('audit')).filter(row => row.subject === draft)
  assert.deepEqual(evidence.map(row => row.action), ['orbit.draft.approve', 'orbit.draft.receive'])
  assert.equal(JSON.parse(evidence[0].detail).approved_fingerprint, decision.approved_fingerprint)

  // A dedicated grant is tied to the original insert, even across same-name
  // credentials, identical replays, and Worker restarts.
  const first = await api('credential.issue', statusGrant)
  const second = await api('credential.issue', statusGrant)
  const submitter = { bearer: first.key }, other = { bearer: second.key }
  const general = { bearer: (await api('credential.issue', { name: 'General', scopes: ['prepare'] })).key }
  assert.equal(first.expires_at, Date.parse('2034-10-31T18:00:00Z'))
  const get = (id, who, status) => h.api(`orbit-drafts/${id}`, who, undefined, status)
  const missing = { error: 'orbit_draft_not_found' }
  await get(draft, orbit, 403)
  assert.deepEqual(await h.api('orbit.deal.receive', submitter, quote), { id: draft, replayed: true })
  assert.deepEqual(await get(draft, submitter, 404), missing)

  const fresh = { ...quote, deal_id: 'orbit-status-synthetic', start_date: '2034-11-01' }
  const { id } = await h.api('orbit.deal.receive', submitter, fresh)
  assert.deepEqual(await h.api('orbit.deal.receive', other, fresh), { id, replayed: true })
  assert.deepEqual(await get(id, other, 404), missing)
  assert.deepEqual(await get('unknown-draft', submitter, 404), missing)
  await get(id, undefined, 401)
  for (const who of [orbit, general]) await get(id, who, 403)
  for (const resource of ['orbit-drafts', 'orbit-drafts?limit=1', 'customers', `customers/${customer}`, `invoices/${invoice}`, 'audit', 'credentials']) {
    await h.api(resource, submitter, undefined, 403)
  }
  const mailCount = h.mails.length
  await h.api('invoice.delivery.prepare', submitter, { invoice, recipient: email }, 403)
  await h.api('payment.record', submitter, { customer, amount: '10', method: 'bank_transfer', received_on: '2034-10-01' }, 403)
  assert.equal(h.mails.length, mailCount)
  assert.deepEqual(await api(`invoices/${invoice}`), issued)
  await h.api('orbit.mapping.save', submitter, mapping, 403)
  await h.api('billrun.prepare', submitter, { period: '2034-09' }, 403)
  assert.equal((await h.raw(`/app/orbit-drafts/${id}`, submitter)).status, 403)

  const before = await get(id, finance)
  const pending = { id, status: 'pending' }
  assert.deepEqual(await get(id, submitter), pending)
  assert.deepEqual(await get(`${id}?expand=customer,invoice`, submitter), pending)
  assert.deepEqual(await get(id, accountant), before)
  const approval = { draft: id, review_fingerprint: before.review_fingerprint, ...approved, start_date: fresh.start_date }
  await h.api('orbit.draft.approve', submitter, approval, 403)
  assert.deepEqual(await get(id, submitter), pending)
  assert.deepEqual(await get(id, finance), before)
  const result = await h.submit('orbit.draft.approve', finance, approval, `/app/orbit-drafts/${id}`)
  assert.equal(result.searchParams.get('notice'), 'Saved.')
  const after = await get(id, finance)
  assert.equal(after.approved_by, 'finance@orbit.example.test')
  assert.ok(after.subscription_id)
  assert.deepEqual(await get(id, submitter), { id, status: 'approved' })
  await h.restart()
  assert.deepEqual(await get(id, submitter), { id, status: 'approved' })
  assert.deepEqual(await get(id, other, 404), missing)
  assert.deepEqual(await get(id, owner), after)
  assert.deepEqual((await api('audit')).filter(row => row.subject === id).map(row => row.action),
    ['orbit.draft.approve', 'orbit.draft.receive'])

  // With NECTAR_ORBIT_BASE set, the older Worker creates the actual grants
  // and submissions before we migrate the retained installation in place.
  const prior = await api('credential.issue', statusGrant)
  const original = { bearer: prior.key }
  const deliver = (who, deal_id) => h.api('orbit.deal.receive', who, { ...fresh, deal_id })
  const early = (await deliver(original, 'before-rotation')).id
  const late = (await deliver(original, 'after-rotation')).id
  const decisionFor = async draft => ({ ...approved, draft, start_date: fresh.start_date,
    review_fingerprint: (await get(draft, finance)).review_fingerprint })
  await h.api('orbit.draft.approve', finance, await decisionFor(early))
  const lateDecision = await decisionFor(late)
  if (base) {
    for (const migration of migrations.slice(cut)) {
      await h.database.batch(migration.statements.map(sql => h.database.prepare(sql)))
    }
    await h.restart(undefined, 'dist/server')
  }
  assert.deepEqual(await get(early, original), { id: early, status: 'approved' })
  assert.equal((await api('credentials')).find(row => row.id === prior.id).expires_at, prior.expires_at)
  const access = await h.page('/app/access', owner)
  assert.ok(access.includes('value="timed" selected') && access.includes('value="until_revoked"'))
  assert.ok(access.includes(prior.id) && access.includes('Renew for same preparer'))
  assert.doesNotMatch(await h.page('/app/access', developer), /orbit-renew|name="orbit_duration"/)
  const renewal = (grant, orbit_duration = 'until_revoked') => ({
    key: grant.id, api_version: grant.api_version, orbit_duration, confirm: grant.renewable_preparer ?? grant.id,
  })
  const renew = (fields, who = owner, worker = h) => worker.raw('/app/access/orbit-renew', {
    ...(typeof who === 'string' ? { cookie: who } : who), form: new URLSearchParams(fields),
  })
  const readIssued = async response => {
    assert.equal(response.status, 200)
    const html = await response.text()
    const bearer = html.match(/<code class="secret">([^<]+)<\/code>/)?.[1]
    const id = html.match(/Credential ID <code>([^<]+)<\/code>/)?.[1]
    assert.ok(id && bearer)
    return { id, bearer }
  }
  const fields = renewal(prior)
  for (const who of [developer, finance, accountant, original]) assert.equal((await renew(fields, who)).status, 403)
  for (const changed of [{ confirm: 'no' }, { scopes: 'prepare' }, { preparer: first.id }, { orbit_duration: 'forever' }]) {
    assert.equal((await renew({ ...fields, ...changed })).status, 400)
  }
  assert.ok(access.includes(`name="confirm" value="${prior.id}"`))
  assert.equal((await renew({ ...fields, key: second.id })).status, 400)
  assert.equal((await renew(renewal(credential))).status, 409)
  await api('credential.issue', { ...statusGrant, preparer: first.id }, 400)
  await api('credential.issue', { ...statusGrant, scopes: ['orbit'], orbit_duration: 'until_revoked' }, 400)
  await api('credential.version', { key: prior.id, api_version: '2026-10-01' })
  assert.equal((await renew(fields)).status, 409)
  fields.api_version = '2026-10-01'
  await h.rejectAudit('credential.issue')
  assert.equal((await renew(fields)).status, 500)
  await h.rejectAudit(null)
  assert.deepEqual(await get(late, original), { id: late, status: 'pending' })
  const attempts = await Promise.all([renew(fields), renew(fields)])
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  const continued = await readIssued(attempts.find(r => r.ok))
  const currentGrant = (await api('credentials')).find(row => row.id === continued.id)
  assert.equal(currentGrant.api_version, fields.api_version)
  assert.equal(currentGrant.renewable_preparer, prior.id)
  assert.equal(currentGrant.until_revoked, 1)
  assert.equal(currentGrant.expires_at, null)
  assert.equal((await renew(fields)).status, 409)
  await get(early, original, 401)
  await h.api('orbit.deal.receive', original, fresh, 401)
  assert.deepEqual(await get(early, continued), { id: early, status: 'approved' })
  assert.deepEqual(await get(late, continued), { id: late, status: 'pending' })
  await h.api('orbit.draft.approve', continued, lateDecision, 403)
  await h.api('orbit.draft.approve', finance, lateDecision)
  assert.deepEqual(await get(late, continued), { id: late, status: 'approved' })
  const newDraft = (await deliver(continued, 'continued-submission')).id
  const unrelated = await readIssued(await h.raw('/app/access/credential', { cookie: owner,
    form: new URLSearchParams({ name: prior.name, scopes: 'orbit_status', orbit_duration: 'until_revoked' }) }))
  assert.deepEqual(await deliver(unrelated, 'before-rotation'), { id: early, replayed: true })
  for (const own of [early, late, newDraft]) assert.deepEqual(await get(own, unrelated, 404), missing)
  assert.deepEqual(await h.api('orbit.deal.receive', continued, fresh), { id, replayed: true })
  assert.deepEqual(await get(id, continued, 404), missing)
  for (const resource of ['orbit-drafts', 'customers', 'payments', 'credentials', 'audit', `invoices/${invoice}`]) {
    await h.api(resource, continued, undefined, 403)
  }
  await h.api('invoice.delivery.prepare', continued, { invoice, recipient: email }, 403)
  await h.api('payment.record', continued, { customer, amount: '10' }, 403)
  assert.equal(h.mails.length, mailCount)
  assert.deepEqual(await api(`invoices/${invoice}`), issued)
  const events = await api('audit')
  assert.equal(events.filter(row => row.action === 'credential.revoke' && row.subject === prior.id).length, 1)
  const rotations = events.filter(row => row.action === 'credential.issue' && JSON.parse(row.detail).replaces === prior.id)
  assert.deepEqual(rotations.map(row => row.subject), [continued.id])
  assert.ok(!JSON.stringify(events).includes(continued.bearer))
  await h.restart()
  assert.deepEqual(await get(newDraft, continued), { id: newDraft, status: 'pending' })
  await get(early, original, 401)

  const tenant = await harness({ databaseId: 'other-nectar', settings: { OWNER_EMAIL: 'owner@other.example.test' } })
  try {
    await restoreInto(h, tenant)
    assert.equal((await tenant.raw('/auth/bootstrap', { body: { token: tenant.vars.SETUP_TOKEN, displayName: 'Other Owner' } })).status, 303)
    const local = await tenant.signIn('owner@other.example.test')
    await tenant.raw('/setup', { cookie: local, form: new URLSearchParams({ confirm: 'yes' }) })
    assert.deepEqual(await tenant.api(`orbit-drafts/${id}`, local), after)
    assert.equal((await tenant.api('credentials', local)).find(row => row.id === first.id).requires_reissue, 1)
    await tenant.api(`orbit-drafts/${early}`, continued, undefined, 401)
    await tenant.api('orbit.deal.receive', continued, fresh, 401)
    assert.equal((await renew(renewal(currentGrant), local, tenant)).status, 409)
    assert.equal((await renew(renewal(second), local, tenant)).status, 409)
    const foreign = { bearer: (await tenant.api('credential.issue', local, statusGrant)).key }
    await tenant.api(`orbit-drafts/${id}`, submitter, undefined, 401)
    await tenant.api('orbit.deal.receive', submitter, fresh, 401)
    assert.deepEqual(await tenant.api('orbit.deal.receive', foreign, fresh), { id, replayed: true })
    assert.deepEqual(await tenant.api(`orbit-drafts/${id}`, foreign, undefined, 404), missing)
    await get(id, foreign, 401)
  } finally {
    await tenant.close()
  }

  const peerExternal = 'orbit-account-synthetic-peer'
  await api('customer.create', { external_id: peerExternal, name: 'Orbit peer', billing_email: 'peer@orbit.example.test' })
  const peerQuote = { ...quote, deal_id: 'orbit-deal-synthetic-peer', customer_external_id: peerExternal }
  const { id: peer } = await receive(peerQuote)

  const erase = await api('erasure.request', { customer })
  const mail = h.mails.findLast(message => [message.to].flat().includes(email))
  const verify = new URL(`${mail.text ?? ''} ${mail.html ?? ''}`.match(/https?:\/\/[^\s"<]+\/erase\/[a-f0-9]{64}/)[0])
  assert.equal((await h.raw(verify.pathname, { form: new URLSearchParams({ confirm: 'yes' }) })).status, 200)
  await api('erasure.approve', { request: erase.id, confirm: true })
  assert.deepEqual((await api('orbit-drafts')).map(row => row.id), [peer])
  await api(`orbit-drafts/${draft}`, undefined, 404)
  assert.deepEqual(await get(id, submitter, 404), missing)
  for (const erased of [early, late, newDraft]) assert.deepEqual(await get(erased, continued, 404), missing)
  await h.api('orbit.deal.receive', continued, { ...fresh, deal_id: 'before-rotation' }, 410)
  await receive(quote, 410)
  await h.api('orbit.deal.receive', submitter, fresh, 410)
  await h.assertStorageExcludes([quote.deal_id, fresh.deal_id, customerExternal])
  const peerEvidence = (await api('audit')).find(row => row.subject === peer && row.action === 'orbit.draft.receive')
  const peerDetail = JSON.parse(peerEvidence.detail)
  assert.deepEqual([peerDetail.deal, peerDetail.stage, peerDetail.product], [peerQuote.deal_id, peerQuote.stage, peerQuote.product_code])

  // A poll can deliver many deals. All of them must remain available to finance.
  for (let index = 0; index < 200; index += 10) {
    await Promise.all(Array.from({ length: 10 }, (_, offset) =>
      receive({ ...peerQuote, deal_id: `orbit-bulk-${index + offset}` })))
  }
  const ids = new Set()
  let cursor = ''
  do {
    const batch = await api(`orbit-drafts?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    for (const row of batch.data) {
      assert.ok(!ids.has(row.id))
      ids.add(row.id)
    }
    cursor = batch.next_cursor
  } while (cursor)
  assert.equal(ids.size, 201)
  const inbox = await h.page('/app/orbit-drafts', finance)
  const next = inbox.match(/href="([^"]+)">Next page<\/a>/)?.[1]
  assert.ok(next)
  assert.match(await h.page(next, finance), /First page/)

  await api('credential.revoke', { key: credential.id })
  await receive(quote, 401)
  const replacementCredential = await api('credential.issue', { name: 'Rotated Orbit workflow', scopes: ['orbit'] })
  assert.deepEqual(await h.api('orbit.deal.receive', { bearer: replacementCredential.key }, peerQuote), { id: peer, replayed: true })
  const retained = { ...peerQuote, deal_id: 'orbit-status-retained' }
  const { id: revokedDraft } = await h.api('orbit.deal.receive', submitter, retained)
  const { id: expiringDraft } = await h.api('orbit.deal.receive', other, { ...retained, deal_id: 'orbit-status-expiring' })
  assert.deepEqual(await get(revokedDraft, submitter), { id: revokedDraft, status: 'pending' })
  await api('credential.revoke', { key: first.id })
  await get(revokedDraft, submitter, 401)
  await h.api('orbit.deal.receive', submitter, retained, 401)
  assert.deepEqual(await h.api('orbit.deal.receive', other, retained), { id: revokedDraft, replayed: true })
  assert.deepEqual(await get(revokedDraft, other, 404), missing)
  await h.restart('2034-10-31T17:59:59.999Z')
  await get(revokedDraft, submitter, 401)
  assert.deepEqual(await get(expiringDraft, other), { id: expiringDraft, status: 'pending' })
  await h.advanceClock('2034-10-31T18:00:00Z')
  await get(expiringDraft, other, 401)
  await h.api('orbit.deal.receive', other, retained, 401)
  assert.equal((await api('credentials')).find(row => row.id === second.id).requires_reissue, 1)
  assert.equal((await get(expiringDraft, finance)).subscription_id, null)
  // A new issue never inherits expired or revoked submissions. An owner can
  // rotate an expired local grant, but cannot continue a revoked one.
  assert.equal((await renew(renewal(first))).status, 409)
  const postExpiry = { ...retained, deal_id: 'orbit-status-expiring' }
  const sameName = await api('credential.issue', statusGrant)
  assert.deepEqual(await h.api('orbit.deal.receive', { bearer: sameName.key }, postExpiry), { id: expiringDraft, replayed: true })
  assert.deepEqual(await get(expiringDraft, { bearer: sameName.key }, 404), missing)
  const renewed = await readIssued(await renew(renewal(second, 'timed')))
  const timed = (await api('credentials')).find(row => row.id === renewed.id)
  assert.equal(timed.expires_at, Date.parse('2034-11-30T18:00:00Z'))
  assert.equal(timed.renewable_preparer, second.id)
  await get(expiringDraft, other, 401)
  assert.deepEqual(await get(expiringDraft, renewed), { id: expiringDraft, status: 'pending' })
  assert.deepEqual(await get(revokedDraft, renewed, 404), missing)
  const later = (await h.api('orbit.deal.receive', continued, { ...retained, deal_id: 'lasting-after-30-days' })).id
  const separate = (await h.api('orbit.deal.receive', unrelated, { ...retained, deal_id: 'unrelated-after-30-days' })).id
  await h.restart('2034-11-01T18:00:00Z')
  assert.deepEqual(await get(later, continued), { id: later, status: 'pending' })
  assert.deepEqual(await get(separate, unrelated), { id: separate, status: 'pending' })
  assert.deepEqual(await get(separate, continued, 404), missing)
  if (base) {
    await h.restart(undefined, base)
    for (const who of [original, continued, unrelated, other, renewed]) {
      await get(expiringDraft, who, 401)
      await h.api('orbit.deal.receive', who, retained, 401)
    }
    assert.equal((await get(expiringDraft, finance)).subscription_id, null)
    assert.deepEqual(await get(expiringDraft, { bearer: sameName.key }, 404), missing)
  }
  await api('credential.revoke', { key: unrelated.id })
  await h.restart(undefined, 'dist/server')
  await get(separate, unrelated, 401)
  await get(expiringDraft, other, 401)
  await get(later, original, 401)
  assert.deepEqual(await get(expiringDraft, renewed), { id: expiringDraft, status: 'pending' })
  const successor = await readIssued(await renew(renewal(currentGrant)))
  await get(later, continued, 401)
  assert.deepEqual(await get(later, successor), { id: later, status: 'pending' })
  assert.deepEqual(await get(early, successor, 404), missing)
  assert.deepEqual(await get(expiringDraft, successor, 404), missing)
  await h.advanceClock('2034-11-30T17:59:59.999Z')
  assert.deepEqual(await get(expiringDraft, renewed), { id: expiringDraft, status: 'pending' })
  await h.advanceClock('2034-11-30T18:00:00Z')
  await get(expiringDraft, renewed, 401)
  await h.api('orbit.deal.receive', renewed, postExpiry, 401)
  await api('credential.revoke', { key: successor.id })
  assert.equal((await renew({ ...fields, key: successor.id })).status, 409)
  await h.restart()
  for (const who of [original, continued, successor, unrelated, other, renewed]) {
    await get(later, who, 401)
    await h.api('orbit.deal.receive', who, retained, 401)
  }
  assert.equal((await get(later, finance)).subscription_id, null)
  assert.equal(h.mails.length, mailCount + 1, 'only the synthetic erasure verification')
  console.log('CRM-001 owner renewal, independent review, stale and concurrent changes, lasting and timed authority passed')
  if (base) console.log('CRM-001 retained 0179 upgrade, rollback denial and re-upgrade passed')
  console.log('CRM-001 own status, archive isolation, native approval, erasure, restart, revocation and expiry passed')
  console.log('CRM-001 Orbit replay, reviewed approval, entity routing, first invoice, erasure and pagination passed')
} finally {
  await h.close()
  await rm(persistence, { recursive: true, force: true })
}
