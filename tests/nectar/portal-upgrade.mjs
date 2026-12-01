import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { applyPolicy } from './policy-helper.mjs'
import { publishPrice } from './price-helper.mjs'

export const harnessOptions = () => ({ assets: true })

export async function portalUpgradeFlow(h, owner) {
  await h.advanceClock('2026-01-16T16:00:00Z')
  const api = (path, body) => h.api(path, owner, body)
  await applyPolicy(h, owner, 'tax.declare', {
    tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '7.5', tax_note: 'Synthetic portal upgrade tax',
  })
  await api('tax.review', { revision: (await api('business')).revision })

  async function plan(code, name, amount) {
    const product = (await api('product.create', { code: `portal-upgrade-${code}`, name })).id
    const price = (await publishPrice(h, owner, { product, kind: 'flat', unit_amount: amount, taxable: true })).id
    return { product, price }
  }
  const basic = await plan('basic', 'Workspace Basic', '100')
  const plus = await plan('plus', 'Workspace Plus', '150')
  await api('feature.grant', { product: basic.product, feature: 'workspace' })
  await api('feature.grant', { product: plus.product, feature: 'workspace' })
  await api('feature.grant', { product: plus.product, feature: 'export' })
  const approvePolicy = (upgrades_allowed, pause_allowed = false) => applyPolicy(h, owner, 'portal.change.policy', {
    prices: [basic.price, plus.price], minimum_seats: 1, upgrades_allowed, pause_allowed,
  })
  await approvePolicy(false)
  await api('portal.configure', { hosts: [h.origin], parents: [] })

  const issue = customer => api('portal.session.issue', { customer, origin: h.origin, audience: 'hosted' })
  async function workspace(code, language, start_date = '2026-01-01') {
    const customer = (await api('customer.create', {
      external_id: `portal-upgrade-${code}`, name: `Workspace ${code}`, billing_email: h.vars.OWNER_EMAIL, language,
    })).id
    const subscription = (await api('subscription.create', { customer, start_date, price: [basic.price] })).id
    return { customer, subscription, session: await issue(customer) }
  }
  const en = await workspace('english', 'en'), es = await workspace('spanish', 'es-US')
  const portalPath = (path, session) => `${path}?session=${session.token}`
  const changes = row => portalPath(`/portal/changes/${row.subscription}`, row.session)
  const entitlement = async (row, date = '') => (await api(`entitlements/${row.customer}?feature=export${date ? `&date=${date}` : ''}`)).allowed
  const facts = async row => {
    const sub = await api(`subscriptions/${row.subscription}`)
    return { revision: sub.revision, items: sub.items, changes: sub.changes, invoices: sub.invoices,
      ledger: (await api(`customers/${row.customer}`)).ledger, access: await entitlement(row) }
  }

  async function optionsFor(row) {
    const response = await h.raw(changes(row), { headers: { accept: 'application/json' } })
    assert.equal(response.status, 200)
    return response.json()
  }
  async function preview(row, confirmable = true) {
    const options = await optionsFor(row)
    assert.ok(options.previewTargets.some(price => price.id === plus.price))
    const selection = { subscription: row.subscription, item: options.item, target_price: plus.price, quantity: 1 }
    const result = await h.raw(portalPath('/portal/change.preview', row.session), {
      body: { ...selection, basis: options.basis, policy_revision: options.policy.revision },
    })
    assert.equal(result.status, 200)
    const quote = await result.json()
    if (confirmable) assert.equal(typeof quote.confirmation, 'string')
    else assert.equal(quote.confirmation, null)
    return { quote, body: { ...selection, quote: quote.confirmation, confirm: true } }
  }
  const confirm = (session, body, headers = {}) => h.raw(portalPath('/portal/change.confirm', session), { body, headers })
  async function reject(session, body, status, code, headers) {
    const result = await confirm(session, body, headers)
    assert.equal(result.status, status)
    if (code) assert.deepEqual(await result.json(), { error: code })
  }

  assert.ok(!(await optionsFor(en)).previewTargets.some(price => price.id === plus.price))
  await approvePolicy(true)
  const beforeEn = await facts(en), beforeEs = await facts(es)
  const beforeAudit = await api('audit'), beforeMail = h.mails.length
  assert.equal(beforeEn.access, false)
  const { quote, body } = await preview(en)
  // 15 days at USD 100 (USD 48.39) and 16 at USD 150 (USD 77.42).
  // Round tax once on USD 125.81 to USD 9.44, versus USD 7.50 before.
  assert.deepEqual(quote.before, { subtotalCents: 10000, taxCents: 750, totalCents: 10750 })
  assert.deepEqual(quote.after, { subtotalCents: 12581, taxCents: 944, totalCents: 13525 })
  assert.deepEqual(quote.difference, { subtotalCents: 2581, taxCents: 194, totalCents: 2775 })
  assert.deepEqual([quote.effectiveDate, quote.period, quote.paymentAuthority], ['2026-01-16', { start: '2026-01-01', end: '2026-02-01' }, false])
  assert.deepEqual(await facts(en), beforeEn)
  assert.deepEqual(await api('audit'), beforeAudit)
  assert.equal(h.mails.length, beforeMail)

  await reject(es.session, body, 404, 'not_found')
  const spanish = await preview(es)
  assert.deepEqual(spanish.quote.after, quote.after)
  await reject(es.session, { ...spanish.body, quote: body.quote }, 409, 'portal_change_stale')
  await reject(en.session, body, 403, 'forbidden', { origin: 'https://foreign.example.test' })
  await reject(en.session, { ...body, confirm: false }, 400, 'confirmation_required')
  assert.equal((await h.raw('/portal/change.confirm', { body, cookie: owner })).status, 401)
  const replacementSession = await issue(en.customer)
  await reject(replacementSession, body, 409, 'portal_change_stale')
  await api('portal.session.revoke', { session: replacementSession.id })
  await reject(replacementSession, body, 401, 'invalid_customer_session')

  await approvePolicy(false)
  await reject(en.session, body, 409, 'portal_change_stale')
  await approvePolicy(true, true)
  await reject(en.session, body, 409, 'portal_change_stale')
  const originalProration = await preview(es)
  const prorationPolicy = proration_policy => applyPolicy(h, owner, 'lifecycle.policy', {
    credit_unused: true, reactivation_days: 30, proration_policy,
  })
  await prorationPolicy('none')
  await preview(es, false)
  await reject(es.session, originalProration.body, 409, 'portal_change_stale')
  await prorationPolicy('next_invoice')
  const oldSource = await preview(en)
  const customer = await api(`customers/${en.customer}`)
  await api('customer.update', {
    customer: en.customer, revision: customer.revision, name: customer.name, billing_email: customer.billing_email, address: 'Updated billing address',
  })
  await reject(en.session, oldSource.body, 409, 'portal_change_stale')

  await h.advanceClock('2026-01-17T07:55:00Z')
  const midnight = { ...en, session: await issue(en.customer) }
  const yesterday = await preview(midnight)
  await h.advanceClock('2026-01-17T08:05:00Z')
  await reject(midnight.session, yesterday.body, 409, 'portal_change_stale')
  await h.advanceClock('2026-01-16T16:00:00Z')

  const fresh = await preview(en)
  await h.rejectAudit('change.approve')
  await reject(en.session, fresh.body, 500)
  await h.rejectAudit(null)
  assert.deepEqual(await facts(en), beforeEn, 'All refusals and failed audit leave billing and access unchanged')
  assert.deepEqual(await facts(es), beforeEs, 'Other customers retain their own plan, invoices and access')

  const browser = await chromium.launch({
    headless: true,
    ...(existsSync('/usr/bin/chromium') ? { executablePath: '/usr/bin/chromium' } : {}),
    args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'],
  })
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    async function openQuote(row, language, button, date) {
      await page.goto(h.origin + changes(row))
      const previewForm = page.locator('form[action^="/portal/change.preview?"]')
      assert.equal(await page.locator('form[action^="/portal/change.request?"] option').evaluateAll(
        (options, upgradePrice) => options.some(option => option.value === upgradePrice), plus.price), false)
      await previewForm.locator('select[name="target_price"]').selectOption(plus.price)
      await previewForm.getByRole('button').tap()
      const confirmButton = page.getByRole('button', { name: button, exact: true })
      await confirmButton.waitFor()
      assert.equal(await page.locator('html').getAttribute('lang'), language)
      const text = await page.locator('main').innerText()
      assert.match(text, date)
      assert.match(text, /USD 27\.75/)
      assert.match(text, /USD 135\.25/)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      return confirmButton
    }
    await openQuote(es, 'es-US', 'Confirmar cambio a un plan superior', /16 de enero de 2026/)
    const button = await openQuote(en, 'en', 'Confirm upgrade', /January 16, 2026/)
    await button.tap()
    await page.getByRole('heading', { name: 'Workspace Plus', exact: true }).waitFor()
    assert.equal(await entitlement(en), true, 'The new product grants access on the next entitlement read')
    assert.equal(await entitlement(en, '2026-01-15'), false, 'The previous plan remains in the historical service window')
  } finally {
    await browser.close()
  }

  await reject(en.session, fresh.body, 409, 'portal_change_stale')
  const esFresh = await preview(es)
  const parallel = await Promise.all([confirm(es.session, esFresh.body), confirm(es.session, esFresh.body)])
  assert.deepEqual(parallel.map(result => result.status).sort(), [200, 409])
  const saved = await parallel.find(result => result.ok).json()
  assert.equal(saved.status, 'approved')
  assert.deepEqual(saved.after, quote.after)
  assert.equal(await entitlement(es), true)

  for (const row of [en, es]) {
    const after = await facts(row)
    assert.equal(after.changes.length, 1)
    assert.deepEqual(after.items.map(item => [item.price_id, item.effective_from, item.effective_to]), [
      [basic.price, '2026-01-01', '2026-01-16'], [plus.price, '2026-01-16', null],
    ])
    assert.deepEqual(after.invoices, [], 'Confirmation leaves invoicing to the ordinary bill run')
    assert.deepEqual(after.ledger, beforeEn.ledger)
  }
  const operatorPage = await h.raw(`/app/subscriptions/${en.subscription}`, { cookie: owner })
  assert.equal(operatorPage.status, 200)
  const operatorText = await operatorPage.text()
  assert.match(operatorText, /Customer confirmed the upgrade to Workspace Plus in the portal/)
  assert.match(operatorText, /Quoted invoice total<\/dt><dd>\$135\.25/)
  assert.equal(h.mails.length, beforeMail)
  const audits = (await api('audit')).filter(event => event.action === 'change.approve')
  assert.equal(audits.length, 2)
  assert.ok(audits.every(event => event.actor.startsWith('customer:portal:')))
  assert.ok(audits.every(event => !JSON.stringify(event).includes(body.quote) && !JSON.stringify(event).includes(esFresh.body.quote)))

  await h.advanceClock('2026-02-01T16:00:00Z')
  const run = await api('billrun.prepare', { period: '2026-01' })
  const invoices = (await api(`runs/${run.id}`)).invoices
  for (const row of [en, es]) {
    const draft = invoices.find(invoice => invoice.subscription_id === row.subscription)
    assert.equal(draft.total_cents, quote.after.totalCents)
    await api('invoice.approve', { invoice: draft.id, acknowledge: true })
    await api('invoice.finalise', { invoice: draft.id, issue_date: '2026-02-01' })
    const issued = await api(`invoices/${draft.id}`)
    assert.deepEqual([issued.status, issued.subtotal_cents, issued.tax_cents, issued.total_cents],
      ['issued', quote.after.subtotalCents, quote.after.taxCents, quote.after.totalCents])
    assert.deepEqual(issued.lines.map(line => [line.price_id, line.amount_cents]), [[basic.price, 4839], [plus.price, 7742]])
    const currentSession = await issue(row.customer)
    const portalInvoice = await h.raw(portalPath(`/portal/invoices/${issued.id}`, currentSession))
    assert.equal(portalInvoice.status, 200)
    assert.match(await portalInvoice.text(), /USD 135\.25/)
  }
  const repeatedRun = await api('billrun.prepare', { period: '2026-01' })
  assert.equal((await api(`runs/${repeatedRun.id}`)).invoices.length, 0)

  await h.advanceClock('2026-01-16T16:00:00Z')
  const overdue = await workspace('overdue', 'en', '2025-12-01')
  await preview(overdue, false)
  const overdueRun = await api('billrun.prepare', { period: '2025-12' })
  const overdueInvoice = (await api(`runs/${overdueRun.id}`)).invoices.find(invoice => invoice.subscription_id === overdue.subscription)
  await api('invoice.approve', { invoice: overdueInvoice.id, acknowledge: true })
  await api('invoice.finalise', { invoice: overdueInvoice.id, issue_date: '2026-01-16' })
  assert.deepEqual((await preview(overdue)).quote.after, quote.after)
  console.log('PORT-003 portal upgrade, immediate access, exact issued proration and confirmation custody passed')
}
