import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { totp } from './mfa.mjs'

const instant = '2026-10-22T10:00:00Z'
const h = await harness({ localTime: instant, settings: { MAIL_PROVIDER: 'development', MAIL_API_KEY: undefined } })
const kind = 'trial_ending'

try {
  assert.equal((await h.raw('/auth/bootstrap', { body: { token: h.vars.SETUP_TOKEN, displayName: 'Nectar Owner' } })).status, 303)
  const signedIn = await h.raw('/auth/owner-signin', { body: { token: await h.mintOwnerSignIn() } })
  assert.equal(signedIn.status, 303)
  const owner = signedIn.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
  const api = (path, body, status) => h.api(path, owner, body, status)
  await h.raw('/setup', { cookie: owner, form: new URLSearchParams({ confirm: 'yes' }) })
  await api('business.configure', { legal_name: 'Cedar Software Inc', timezone: 'America/Los_Angeles', invoice_prefix: 'CD', payment_terms_days: 30 })
  assert.equal((await api('billing.notice.configure', { kind, sender: 'nectar', revision: 0, confirm: true }, 403)).error, 'mfa_step_up_required')
  const factor = await api('mfa.totp.start', {})
  await api('mfa.totp.confirm', { factor: factor.factor, code: totp(factor.secret, Date.parse(instant)) })
  const product = (await api('product.create', { code: 'trial-notice', name: 'Trial plan' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '100', taxable: false })).id

  const startTrial = async (name, language) => {
    const recipient = `${name}@example.test`
    const customer = (await api('customer.create', { external_id: name, name, billing_email: recipient, language })).id
    const { id: subscription } = await api('subscription.create', {
      customer, start_date: '2026-10-22', trial_end: '2026-10-29', trial_payment: 'none', price: [price],
    })
    return { subscription, customer, recipient, path: `/app/subscriptions/${subscription}` }
  }

  const page = path => h.page(path, owner)
  const setting = async () => (await api('billing-notices')).settings.find(row => row.kind === kind)
  const saveSender = async (path, sender) => {
    const next = await h.submit('billing.notice.configure', owner, {
      kind, sender, revision: (await setting()).revision, confirm: 'true',
    }, path)
    assert.equal(next.searchParams.get('notice'), 'Saved.')
    assert.equal((await setting()).sender, sender)
  }
  const preview = async trial => {
    const next = await h.submit('billing.notice.prepare', owner, { kind, subscription: trial.subscription, confirm: 'true' }, trial.path)
    assert.equal(next.searchParams.get('notice'), 'Saved.')
    const html = await page(next.pathname + next.search)
    const form = html.match(/<form method="post" action="\/app\/do\/billing\.notice\.send">.*?<\/form>/s)?.[0]
    assert.ok(form, 'The subscription screen offers separate confirmation of the preview')
    return { html, notice: form.match(/name="notice" value="([^"]+)"/)?.[1], basis_hash: form.match(/name="basis_hash" value="([^"]+)"/)?.[1], confirm: 'true' }
  }
  const confirm = ({ notice, basis_hash, confirm }) => ({ notice, basis_hash, confirm })
  const outbox = async () => (await h.developmentOutbox()).map(entry => entry.message)
  const recovery = await api('recovery')
  const spanish = await startTrial('spanish-trial', 'es-US')
  assert.match(await page(spanish.path), /Trial-ending email sender/)
  assert.doesNotMatch(await page(spanish.path), /Preview trial-ending email/)
  assert.equal((await api('billing.notice.prepare', { kind, subscription: spanish.subscription, confirm: true }, 409)).error, 'notice_sender_disabled')
  await saveSender(spanish.path, 'nectar')
  assert.match(await page(spanish.path), /Preview trial-ending email/)

  const old = await preview(spanish)
  assert.match(old.html, /Tu período de prueba termina el 29 de octubre de 2026/)
  assert.match(old.html, /spanish-trial@example\.test/)
  assert.deepEqual(await outbox(), [], 'A preview alone produces no email')
  const extended = await h.submit('trial.extend', owner, { subscription: spanish.subscription, days: '14' }, spanish.path)
  assert.equal(extended.searchParams.get('notice'), 'Saved.')
  assert.doesNotMatch(await page(spanish.path), /Confirm and send trial-ending email/)
  const stale = await h.submit('billing.notice.send', owner, confirm(old), spanish.path)
  assert.equal(stale.searchParams.get('error'), 'notice_event_changed')
  assert.deepEqual(await outbox(), [])

  const current = await preview(spanish)
  assert.notEqual(current.notice, old.notice)
  const subject = 'Tu período de prueba termina el 12 de noviembre de 2026'
  const body = 'Tu período de prueba con Cedar Software Inc termina el 12 de noviembre de 2026.'
  assert.match(current.html, new RegExp(subject))
  assert.ok(current.html.includes(body))
  const revision = (await setting()).revision
  await saveSender(spanish.path, 'nectar')
  assert.equal((await setting()).revision, revision, 'Saving the same sender leaves an open preview valid')
  await h.api('billing.notice.send', undefined, confirm(current), 401)
  const confirmed = await Promise.all([
    h.submit('billing.notice.send', owner, confirm(current), spanish.path),
    h.submit('billing.notice.send', owner, confirm(current), spanish.path),
  ])
  assert.equal(confirmed.filter(url => url.searchParams.get('notice') === 'Saved.').length, 1)
  const losingError = confirmed.find(url => url.searchParams.get('notice') !== 'Saved.').searchParams.get('error')
  assert.ok(['notice_already_claimed', 'cadence_source_changed'].includes(losingError), `Concurrent confirmation was refused with ${losingError}`)
  await api('billing.notice.send', confirm(current), 409)
  const [mail, ...others] = await outbox()
  assert.deepEqual(others, [])
  assert.deepEqual({ to: mail.to, subject: mail.subject, text: mail.text }, { to: [spanish.recipient], subject, text: body })
  assert.match(mail.html, /<html lang="es-US">/)
  assert.ok(mail.html.includes(body))
  assert.doesNotMatch(await page(spanish.path), /Confirm and send trial-ending email/)
  const delivery = (await api('billing-notices')).deliveries.find(row => row.id === current.notice)
  assert.deepEqual([delivery.subscription_id, delivery.invoice_id, delivery.amount_cents, delivery.status], [spanish.subscription, null, null, 'suppressed'])
  assert.equal((await api('billing.notice.prepare', { kind, subscription: spanish.subscription, confirm: true }, 409)).error, 'notice_already_prepared')

  const english = await startTrial('english-trial', 'en')
  const englishPreview = await preview(english)
  assert.match(englishPreview.html, /Your trial with Cedar Software Inc ends on October 29, 2026/)
  await saveSender(english.path, 'processor')
  assert.doesNotMatch(await page(english.path), /Preview trial-ending email|Confirm and send trial-ending email/)
  const suppressed = await h.submit('billing.notice.send', owner, confirm(englishPreview), english.path)
  assert.equal(suppressed.searchParams.get('error'), 'notice_sender_disabled')
  assert.equal((await outbox()).length, 1, 'The other sender produces no Nectar email')

  await saveSender(english.path, 'nectar')
  assert.equal((await api('billing.notice.send', confirm(englishPreview), 409)).error, 'notice_source_changed')
  assert.match(await page(english.path), /Preview trial-ending email/)
  const reenabled = await preview(english)
  assert.notEqual(reenabled.notice, englishPreview.notice)
  assert.equal((await api('billing.notice.send', confirm(englishPreview), 409)).error, 'notice_already_claimed')

  const customer = await api(`customers/${english.customer}`)
  const revisedRecipient = 'revised-trial@example.test'
  await api('customer.update', { customer: customer.id, revision: customer.revision, name: customer.name, billing_email: revisedRecipient, language: 'es-US' })
  assert.equal((await api('billing.notice.send', confirm(reenabled), 409)).error, 'notice_source_changed')
  const revised = await preview(english)
  assert.ok(revised.html.includes(revisedRecipient))
  assert.match(revised.html, /Tu período de prueba termina el 29 de octubre de 2026/)
  assert.notEqual(revised.notice, reenabled.notice)
  assert.equal((await outbox()).length, 1, 'Replacing an unclaimed preview produces no email')

  const later = '2026-10-22T10:16:00Z'
  await h.advanceClock(later)
  await api('mfa.verify', { code: totp(factor.secret, Date.parse(later)) })
  assert.equal((await api('billing.notice.send', confirm(revised), 409)).error, 'notice_preparation_expired')
  const refreshed = await preview(english)
  assert.notEqual(refreshed.notice, revised.notice)
  assert.equal((await api('billing.notice.send', confirm(revised), 409)).error, 'notice_already_claimed')
  assert.equal((await h.submit('billing.notice.send', owner, confirm(refreshed), english.path)).searchParams.get('notice'), 'Saved.')
  const refreshedMail = (await outbox()).filter(message => message.to.includes(revisedRecipient))
  assert.equal(refreshedMail.length, 1)
  assert.equal(refreshedMail[0].subject, 'Tu período de prueba termina el 29 de octubre de 2026')
  assert.deepEqual(await api('recovery'), { ...recovery, asOf: Date.parse(later) }, 'Trial notices leave financial recovery facts alone')
  assert.equal(h.mails.length, 0, 'Local mail never reaches an external transport')

  const removal = await api('erasure.request', { customer: spanish.customer })
  await api('erasure.verify', { request: removal.id, reason: 'Independently verified synthetic identity',
    evidence: { filename: 'trial-identity.txt', base64: Buffer.from('Synthetic erasure evidence').toString('base64'), type: 'text/plain' } })
  await api('erasure.approve', { request: removal.id, confirm: true })
  assert.deepEqual(await outbox(), refreshedMail, 'Erasure removes only that customer’s local copy')
  assert.ok((await api('billing-notices')).deliveries.every(row => row.customer_id !== spanish.customer))
  const secondRemoval = await api('erasure.request', { customer: english.customer })
  await api('erasure.verify', { request: secondRemoval.id, reason: 'Independently verified synthetic identity',
    evidence: { filename: 'trial-identity.txt', base64: Buffer.from('Synthetic erasure evidence').toString('base64'), type: 'text/plain' } })
  await api('erasure.approve', { request: secondRemoval.id, confirm: true })
  assert.deepEqual(await outbox(), [])
  await h.assertStorageExcludes([english.recipient, revisedRecipient])
  console.log('Trial-ending notices passed through subscription forms and local outbox')
} finally {
  await h.close()
}
