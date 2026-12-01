import type { Bindings } from '../auth.server'
import { subscriptionCalendar } from './billing-plan'
import { requireBusiness, taxReady } from './business'
import { clockInstant } from './clock'
import { commit, fingerprint, guard, insist, newId, one, stmt } from './core'
import { addDays, periodContaining, today } from './dates'
import { micros } from './decimal'
import type { Input } from './input'
import { pricesById, ratingInputs } from './inputs'
import { lifecyclePolicy } from './lifecycle-policy'
import { customerText } from './locale'
import { portalUpgradeGuard } from './portal-change-policy'
import { changeBasis } from './portal-change-requests'
import { customerSessionGuard, signPortalUpgradeQuote, verifyPortalUpgradeQuote, type CustomerSession } from './portal-session'
import { rate } from './rating'
import { notIssuedGuard, replaceSubscriptionItem, startsInIssuedPeriod, subscriptionItemChangeStatements } from './subscriptions'
import { h } from './ui/html'

type ChangeBasis = Awaited<ReturnType<typeof changeBasis>>

async function hasOlderUnbilledPeriod(env: Bindings, subscription: string, first: string, current: string) {
  if (first === current) return false
  return !!await one(env, `WITH RECURSIVE periods(start) AS (
      VALUES(?) UNION ALL SELECT date(start, '+1 month') FROM periods WHERE date(start, '+1 month') < ?
    )
    SELECT 1 FROM periods p WHERE NOT EXISTS (
      SELECT 1 FROM nc_invoices i WHERE i.subscription_id=? AND i.period_start=p.start AND i.invoice_kind='recurring' AND i.status='issued'
    ) AND NOT EXISTS (
      SELECT 1 FROM nc_hierarchy_consumed h WHERE h.subscription_id=? AND h.period_start=p.start
    ) LIMIT 1`, first, current, subscription, subscription)
}

async function changeQuote(env: Bindings, session: CustomerSession, data: ChangeBasis, input: Input) {
  const { subscription, day, item } = data
  const target = data.previewTargets.find(p => p.id === input.text('target_price', { max: 100 }))
  insist(target, 'plan_not_allowed', 409)
  const quantity = input.integer('quantity', { min: 1, max: 1_000_000 })!
  insist(target.kind === 'seat' ? quantity >= data.policy.minimumSeats : quantity === 1, 'seat_minimum', 409)
  insist(target.id !== data.current.id || quantity !== item.quantity, 'nothing_changes', 409)

  const sub = await one(env, `SELECT s.*, c.status AS customer_status, c.billing_email FROM nc_subscriptions s
    JOIN nc_customers c ON c.id=s.customer_id WHERE s.id=? AND c.id=? AND c.erased_at IS NULL`, subscription, session.customer)
  insist(sub, 'not_found', 404)
  const business = await requireBusiness(env)
  insist(taxReady(business), 'tax_review_required', 409)
  // Issued service and changes across multiple billing windows use the merchant's existing doors.
  insist(!sub.billing_anchor_date && !await startsInIssuedPeriod(env, subscription, day), 'portal_change_requires_review', 409)
  insist(!data.sourceData.items.some((row: { from: string }) => row.from > day), 'portal_change_requires_review', 409)

  const period = periodContaining(sub.anchor_day, day)
  const beforeInput = await ratingInputs(env, business, subscription, period)
  const original = beforeInput.items.find(row => row.id === item.id)
  insist(original, 'portal_change_stale', 409)
  const afterInput = {
    ...beforeInput,
    prices: { ...beforeInput.prices, ...await pricesById(env, [target.id]) },
    items: replaceSubscriptionItem(beforeInput.items, original, { id: 'portal-preview', priceId: target.id, quantity, from: day }),
  }
  const before = rate(beforeInput), after = rate(afterInput)
  insist(!before.exceptions.length && !after.exceptions.length, 'portal_change_calculation_blocked', 409)
  const amount = (result: ReturnType<typeof rate>) => ({
    subtotalCents: result.subtotalCents, taxCents: result.taxCents, totalCents: result.totalCents,
  })
  const difference = {
    subtotalCents: after.subtotalCents - before.subtotalCents,
    taxCents: after.taxCents - before.taxCents,
    totalCents: after.totalCents - before.totalCents,
  }
  const proration = data.upgradesAllowed ? await lifecyclePolicy(env) : null
  const basis = await fingerprint({ beforeInput, afterInput, selection: data.basis, proration })
  // The approved target list authorizes a price increase on an ordinary live
  // subscription. Contract, lifecycle and consolidated billing need review.
  const eligible = data.upgradesAllowed && (!proration?.prorationPolicy || proration.prorationPolicy === 'next_invoice') &&
    sub.customer_status === 'active' && !!sub.billing_email && sub.origin === 'native' && !sub.cutover_start &&
    !sub.contract_end_date && (!sub.trial_end || sub.trial_end <= day) &&
    item.from < day && target.id !== data.current.id && quantity === item.quantity &&
    micros(target.unit_amount) > micros(data.current.unit_amount) && difference.totalCents > 0 &&
    !data.sourceData.renewals.length && !beforeInput.contracts && !beforeInput.lifecycle && !beforeInput.prepaid &&
    !beforeInput.usageCredits?.length && !beforeInput.usageAdjustments?.length &&
    beforeInput.invoiceContent?.hierarchyPayer?.mode !== 'consolidated' &&
    !await one(env, 'SELECT 1 FROM nc_hierarchy_consumed WHERE subscription_id=? AND period_start=?', subscription, period.start) &&
    !Object.values(beforeInput.prices).some(price => price.kind === 'unit') &&
    !(await subscriptionCalendar(env, sub)).enabled &&
    !await hasOlderUnbilledPeriod(env, subscription, periodContaining(sub.anchor_day, sub.start_date).start, period.start)
  return {
    eligible, business, revision: sub.revision,
    view: {
      subscription, item: item.id as string, targetPrice: target.id as string,
      targetName: target.nickname ? `${target.product_name} · ${target.nickname}` : String(target.product_name),
      quantity, period, effectiveDate: day, before: amount(before), after: amount(after), difference, basis,
    },
  }
}

export async function portalChangePreview(env: Bindings, request: Request, session: CustomerSession, input: Input) {
  insist(request.headers.get('origin') === session.origin, 'forbidden', 403)
  input.only(['subscription', 'item', 'target_price', 'quantity', 'basis', 'policy_revision', 'confirm'])
  const data = await changeBasis(env, session, input.text('subscription', { max: 100 }))
  insist(input.text('basis', { max: 64 }) === data.basis && input.integer('policy_revision') === data.policy.revision, 'portal_change_stale', 409)
  insist(input.text('item', { max: 100 }) === data.item.id, 'not_found', 404)
  const { eligible, view } = await changeQuote(env, session, data, input)
  return {
    ...view, executionAuthority: false, paymentAuthority: false,
    confirmation: eligible ? await signPortalUpgradeQuote(env, session, view.basis) : null,
  }
}

export async function confirmPortalUpgrade(env: Bindings, request: Request, session: CustomerSession, input: Input) {
  insist(request.headers.get('origin') === session.origin && session.audience === 'hosted', 'forbidden', 403)
  input.only(['subscription', 'item', 'target_price', 'quantity', 'quote', 'confirm'])
  insist(input.flag('confirm'), 'confirmation_required')
  const signature = input.text('quote', { max: 43 })
  // Fence all rating reads against concurrent writes during confirmation.
  // A fresh quote comparison still permits unrelated writes before this request.
  const generation = (await one(env, 'SELECT value FROM nc_privacy_generation WHERE id=1'))!.value
  const data = await changeBasis(env, session, input.text('subscription', { max: 100 }))
  insist(data.upgradesAllowed && input.text('item', { max: 100 }) === data.item.id, 'portal_change_stale', 409)
  const { eligible, view, business, revision } = await changeQuote(env, session, data, input)
  insist(eligible && await verifyPortalUpgradeQuote(env, session, view.basis, signature), 'portal_change_stale', 409)
  const at = clockInstant(env), id = newId(), actor = `customer:portal:${session.customer}`
  insist(today(business.timezone, at) === view.effectiveDate, 'portal_change_stale', 409)
  await commit(env, [
    customerSessionGuard(env, session),
    portalUpgradeGuard(env, data.policy.revision),
    guard(env, 'portal_change_stale', '(SELECT value FROM nc_privacy_generation WHERE id=1)=?', generation),
    notIssuedGuard(env, view.subscription, view.effectiveDate),
    stmt(env, `INSERT INTO nc_changes (id, subscription_id, item_id, new_price_id, new_quantity, effective_date, subscription_revision, preview_json, status, created_by, created_at, decided_by, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?)`,
    id, view.subscription, view.item, view.targetPrice, view.quantity, view.effectiveDate, revision, JSON.stringify({ kind: 'portal-upgrade', ...view }), actor, at, actor, at),
    ...subscriptionItemChangeStatements(env, {
      id, subscription: view.subscription, item: view.item, price: view.targetPrice, quantity: view.quantity, from: view.effectiveDate, to: data.item.to, at,
    }),
  ], {
    actor, action: 'change.approve', subject: id,
    detail: { subscription: view.subscription, effective: view.effectiveDate, preview: view, portalPolicyRevision: data.policy.revision },
  })
  return { ...view, status: 'approved', change: id }
}

export function portalChangePreviewPage(session: CustomerSession, quote: Awaited<ReturnType<typeof portalChangePreview>>, link: (path: string) => string) {
  const L = customerText(session.language, session.currency)
  return h`<p><a href="${link(`/portal/changes/${quote.subscription}`)}">${L.t('portal.change.heading')}</a></p><h1>${L.t('portal.change.previewHeading')}</h1><section class="card"><p>${L.day(quote.period.start)} – ${L.day(addDays(quote.period.end, -1))}</p><dl>
    <dt>${L.t('portal.change.target')}</dt><dd>${quote.targetName}</dd>
    <dt>${L.t('portal.change.effective')}</dt><dd>${L.day(quote.effectiveDate)}</dd>
    <dt>${L.t('portal.change.beforeAmount')}</dt><dd>${L.money(quote.before.totalCents)}</dd>
    <dt>${L.t(quote.confirmation ? 'portal.change.nextInvoice' : 'portal.change.afterAmount')}</dt><dd>${L.money(quote.after.totalCents)}</dd>
    <dt>${L.t('portal.tax')}</dt><dd>${L.money(quote.after.taxCents)}</dd>
    <dt>${L.t('portal.change.difference')}</dt><dd>${L.money(quote.difference.totalCents)}</dd>
  </dl>${quote.confirmation ? h`<p>${L.t('portal.change.confirmBody', { date: L.day(quote.effectiveDate), amount: L.money(quote.difference.totalCents) })}</p>
    <form method="post" action="${link('/portal/change.confirm')}">
      <input type="hidden" name="subscription" value="${quote.subscription}">
      <input type="hidden" name="item" value="${quote.item}">
      <input type="hidden" name="target_price" value="${quote.targetPrice}">
      <input type="hidden" name="quantity" value="${quote.quantity}">
      <input type="hidden" name="quote" value="${quote.confirmation}">
      <button type="submit" name="confirm" value="yes">${L.t('portal.change.confirmButton')}</button>
    </form>` : h`<p>${L.t('portal.change.previewReadOnly')}</p>`}</section>`
}
