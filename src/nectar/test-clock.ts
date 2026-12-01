// Only this customer's persisted sandbox clock advances. Frozen previews may
// feed explicitly enabled test billing; live financial records stay separate.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { billingPeriodContaining, billingWindowKey, dueBillingWindows, INTERVAL_RATING_VERSION, MONTHLY_ARREARS, type BillingWindow } from './billing-calendar'
import { all, commit, guard, insist, NectarError, newId, now, one, stmt } from './core'
import { addDays, addMonthsClamped, localDate, parseInstant, requireDate, zonedStart } from './dates'
import { canonicalDecimal } from './decimal'
import type { Input } from './input'
import { requireFreshFactor } from './mfa'
import { rate, type EventIn, type ItemIn, type RatingInput } from './rating'
import { requireSandbox, sandboxCatalog, type SandboxCatalog } from './test-mode'
import { erasedSandboxEventId, erasedSandboxEventPrefix } from './test-mode-privacy'
import { executeSandboxBilling, sandboxBillingView } from './test-billing'

interface SandboxCustomer {
  id: string; catalog_id: string; label: string; start_date: string; trial_end: string | null
  items_json: string; clock_at: number; revision: number
}

async function customer(env: Bindings, id: string) {
  const found = await one<SandboxCustomer>(env, 'SELECT * FROM nc_sandbox_customers WHERE id=?', id)
  insist(found, 'sandbox_customer_not_found', 404)
  return found
}

const usageRows = 'SELECT event_id AS eventId,meter_id AS meterId,quantity,occurred_at AS occurredAt FROM nc_sandbox_usage_events WHERE customer_id=?'
const usageRange = ' AND occurred_at>=? AND occurred_at<?'

// A privacy erasure can rewrite copied labels while a preview is being rated.
const catalogFence = (env: Bindings, catalog: SandboxCatalog) => guard(env, 'sandbox_catalog_changed',
  'EXISTS(SELECT 1 FROM nc_sandbox_catalogs WHERE id=? AND json(catalog_json)=json(?))', catalog.id, JSON.stringify(catalog))

function ratingBasis(c: SandboxCustomer, catalog: SandboxCatalog, date: string): RatingInput {
  return { version: INTERVAL_RATING_VERSION, timezone: catalog.configuration.timezone, tax: catalog.configuration.tax,
    subscription: { id: c.id, startDate: c.start_date, anchorDay: Number(c.start_date.slice(8)), trialEnd: c.trial_end, endDate: null, billFrom: null, billingAnchorDate: c.start_date },
    period: { start: c.start_date, end: addDays(date, 1) }, items: JSON.parse(c.items_json), prices: Object.fromEntries(catalog.prices.map(p => [p.id, p])), amendments: [], events: [] }
}

function sandboxWindows(basis: RatingInput) {
  const windows = dueBillingWindows(basis, basis.period.start, basis.period.end)
  insist(windows.length <= 120, 'sandbox_advance_too_many_previews', 409)
  return windows
}

function ratePreview(basis: RatingInput, window: BillingWindow, events: EventIn[]) {
  const selected = new Set(window.components.map(component => component.itemId))
  const meters = new Set(basis.items.filter(item => selected.has(item.id)).map(item => basis.prices[item.priceId].meterId))
  const from = zonedStart(window.nominalStart, basis.timezone), to = zonedStart(window.nominalEnd, basis.timezone)
  const inputs = { ...basis, billing: window, period: window.period,
    events: events.filter(event => meters.has(event.meterId) && event.occurredAt >= from && event.occurredAt < to) }
  return { key: window.key, dueDate: window.dueDate, period: window.period, inputs, rating: rate(inputs) }
}

async function previews(env: Bindings, c: SandboxCustomer, catalog: SandboxCatalog, through: number, existing = new Set<string>()) {
  const date = localDate(through, catalog.configuration.timezone)
  insist(date <= addMonthsClamped(c.start_date, 120), 'sandbox_clock_range', 409)
  const basis = ratingBasis(c, catalog, date), windows = sandboxWindows(basis)
  const cutoff = zonedStart(date, basis.timezone)
  const events = await all<EventIn>(env, `${usageRows} AND occurred_at<? ORDER BY occurred_at,event_id`, c.id, cutoff)
  const rows = windows.filter(window => !existing.has(window.key)).map(window => ratePreview(basis, window, events))
  return { rows, cutoff, eventCount: events.length, erasedCount: events.filter(event => event.eventId.startsWith(erasedSandboxEventPrefix)).length }
}

export async function sandboxCustomerView(env: Bindings, actor: Actor, id: string) {
  requireSandbox(actor)
  const c = await customer(env, id)
  return { ...c, items: JSON.parse(c.items_json) as ItemIn[], items_json: undefined, catalog: await sandboxCatalog(env, c.catalog_id),
    billing: await sandboxBillingView(env, c.id),
    usage: await all<EventIn>(env, `${usageRows} ORDER BY occurred_at,event_id`, c.id),
    history: await all(env, 'SELECT revision,previous_at,clock_at,created_at FROM nc_sandbox_clock_events WHERE customer_id=? ORDER BY revision', c.id),
    previews: (await all(env, 'SELECT preview_json FROM nc_sandbox_previews WHERE customer_id=? ORDER BY due_date,window_key', c.id)).map(row => JSON.parse(row.preview_json) as ReturnType<typeof ratePreview>) }
}

export async function createSandboxCustomer(env: Bindings, actor: Actor, input: Input) {
  requireSandbox(actor)
  await requireFreshFactor(env, actor)
  input.only(['catalog', 'label', 'clock', 'trial_end', 'price', 'quantity', 'returnTo'])
  const catalog = await sandboxCatalog(env, input.text('catalog', { max: 100 }))
  const clock = parseInstant(input.text('clock', { max: 50 }), 'clock'), start = localDate(clock, catalog.configuration.timezone)
  insist(start >= '2000-01-01' && start < '9990-01-01', 'sandbox_clock_range')
  const trial = input.text('trial_end', { optional: true, max: 10 })
  if (trial) insist(requireDate(trial, 'trial_end') > start && trial <= addMonthsClamped(start, 12), 'invalid_trial_end')
  const ids = input.list('price'), quantities = input.list('quantity')
  insist(ids.length > 0 && ids.length <= 20 && new Set(ids).size === ids.length && quantities.length === ids.length, 'sandbox_invalid_items')
  const items: ItemIn[] = ids.map((id, index) => {
    const price = catalog.prices.find(p => p.id === id)
    insist(price, 'sandbox_price_not_found', 404)
    const quantity = Number(quantities[index])
    insist(/^\d+$/.test(quantities[index]) && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 1_000_000 && (price.kind === 'seat' || quantity === 1), 'invalid_quantity')
    return { id: `sandbox_item_${newId()}`, priceId: id, quantity, from: start, to: null }
  })
  const meters = catalog.prices.filter(p => p.meterId && ids.includes(p.id)).map(p => p.meterId)
  insist(new Set(meters).size === meters.length, 'meter_already_billed', 409)
  const c: SandboxCustomer = { id: `sandbox_customer_${newId()}`, catalog_id: catalog.id, label: input.text('label', { max: 120 }), start_date: start, trial_end: trial || null, items_json: JSON.stringify(items), clock_at: clock, revision: 1 }
  const { rows: initial } = await previews(env, c, catalog, clock)
  await commit(env, [catalogFence(env, catalog),
    stmt(env, 'INSERT INTO nc_sandbox_customers(id,catalog_id,label,start_date,trial_end,items_json,clock_at,revision,created_at) VALUES(?,?,?,?,?,?,?,?,?)', c.id, c.catalog_id, c.label, c.start_date, c.trial_end, c.items_json, c.clock_at, 1, now()),
    stmt(env, 'INSERT INTO nc_sandbox_clock_events(customer_id,revision,previous_at,clock_at,created_at) VALUES(?,1,NULL,?,?)', c.id, clock, now()),
    ...previewStatements(env, c.id, initial),
  ], { actor: actorLabel(actor), action: 'sandbox.customer.create', subject: c.id, detail: { catalog: c.catalog_id, clockAt: clock, previews: initial.length } })
  return { id: c.id, revision: 1, clock_at: clock }
}

function previewStatements(env: Bindings, id: string, rows: ReturnType<typeof ratePreview>[]) {
  return rows.map(p => stmt(env, 'INSERT INTO nc_sandbox_previews(customer_id,window_key,due_date,preview_json) VALUES(?,?,?,?)', id, p.key, p.dueDate, JSON.stringify(p)))
}

export async function recordSandboxUsage(env: Bindings, actor: Actor, input: Input) {
  requireSandbox(actor)
  await requireFreshFactor(env, actor)
  input.only(['customer', 'meter', 'event_id', 'quantity', 'occurred_at', 'returnTo'])
  const c = await customer(env, input.text('customer', { max: 100 }))
  const catalog = await sandboxCatalog(env, c.catalog_id)
  const meterId = input.text('meter', { max: 100 })
  const items: ItemIn[] = JSON.parse(c.items_json)
  const price = catalog.prices.find(p => p.meterId === meterId && items.some(item => item.priceId === p.id))
  insist(price, 'sandbox_meter_not_found', 404)
  const eventId = input.text('event_id', { max: 128 })
  insist(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(eventId) && !eventId.startsWith(erasedSandboxEventPrefix), 'invalid_event_id')
  const erasedId = await erasedSandboxEventId(c.id, eventId)
  const quantity = canonicalDecimal(input.text('quantity', { max: 20 }), 'quantity')
  const occurredAt = parseInstant(input.text('occurred_at', { max: 50 }))
  const findEvent = () => one<EventIn>(env, `${usageRows} AND event_id IN (?,?)`, c.id, eventId, erasedId)
  const replay = (event: EventIn) => {
    insist(event.eventId !== erasedId, 'sandbox_event_erased', 409)
    insist(event.meterId === meterId && event.quantity === quantity && event.occurredAt === occurredAt, 'sandbox_event_conflict', 409)
    return { duplicate: true }
  }
  const existing = await findEvent()
  if (existing) return replay(existing)

  const zone = catalog.configuration.timezone, date = localDate(occurredAt, zone), last = addMonthsClamped(c.start_date, 120)
  insist(date >= c.start_date && date < last, 'sandbox_usage_clock_range', 409)
  const terms = price.billing ?? MONTHLY_ARREARS
  const period = billingPeriodContaining(c.start_date, terms, date)
  insist(period.end <= last, 'sandbox_usage_clock_range', 409)
  const closesAt = zonedStart(period.end, zone)
  insist(c.clock_at < closesAt, 'sandbox_usage_period_closed', 409)
  const basis = ratingBasis(c, catalog, period.end)
  const key = billingWindowKey(terms, period.start, period.end, period.end)
  const window = sandboxWindows(basis).find(candidate => candidate.key === key)
  insist(window, 'sandbox_usage_no_preview', 409)
  const opensAt = zonedStart(period.start, zone)
  const events = await all<EventIn>(env, usageRows + usageRange, c.id, opensAt, closesAt)
  const recorded = events.find(event => event.eventId === eventId || event.eventId === erasedId)
  if (recorded) return replay(recorded)
  // An unrateable event would permanently block this customer's clock.
  try {
    ratePreview(basis, window, [...events, { eventId, meterId, quantity, occurredAt }])
  } catch (error) {
    if (error instanceof NectarError && ['amount_too_large', 'correction_amount_out_of_range'].includes(error.code)) {
      throw new NectarError('sandbox_usage_amount_too_large')
    }
    throw error
  }
  try {
    await commit(env, [
      guard(env, 'sandbox_usage_period_closed', 'EXISTS(SELECT 1 FROM nc_sandbox_customers WHERE id=? AND clock_at<?)', c.id, closesAt),
      guard(env, 'sandbox_event_erased', 'NOT EXISTS(SELECT 1 FROM nc_sandbox_usage_events WHERE customer_id=? AND event_id=?)', c.id, erasedId),
      guard(env, 'sandbox_usage_changed', `(SELECT COUNT(*) FROM nc_sandbox_usage_events WHERE customer_id=?${usageRange})=?`, c.id, opensAt, closesAt, events.length),
      stmt(env, 'INSERT INTO nc_sandbox_usage_events(customer_id,event_id,meter_id,quantity,occurred_at) VALUES(?,?,?,?,?)', c.id, eventId, meterId, quantity, occurredAt),
    ], { actor: actorLabel(actor), action: 'sandbox.usage.record', subject: c.id, detail: { meterId, quantity, occurredAt } })
  } catch (error) {
    if (!(error instanceof NectarError) || !['already_exists', 'sandbox_usage_period_closed', 'sandbox_usage_changed'].includes(error.code)) throw error
    const concurrent = await findEvent()
    if (!concurrent) throw error
    return replay(concurrent)
  }
  return { duplicate: false }
}

export async function advanceSandboxClock(env: Bindings, actor: Actor, input: Input) {
  requireSandbox(actor)
  await requireFreshFactor(env, actor)
  input.only(['customer', 'revision', 'clock', 'confirm', 'returnTo'])
  insist(input.flag('confirm'), 'sandbox_confirmation_required')
  const c = await customer(env, input.text('customer', { max: 100 })), revision = input.integer('revision', { min: 1, max: Number.MAX_SAFE_INTEGER - 1 })
  insist(revision === c.revision, 'sandbox_clock_stale', 409)
  const clock = parseInstant(input.text('clock', { max: 50 }), 'clock')
  insist(clock > c.clock_at, 'sandbox_clock_must_advance', 409)
  const existing = new Set((await all(env, 'SELECT window_key FROM nc_sandbox_previews WHERE customer_id=?', c.id)).map(row => row.window_key))
  const catalog = await sandboxCatalog(env, c.catalog_id)
  const { rows: next, cutoff, eventCount, erasedCount } = await previews(env, c, catalog, clock, existing)
  await commit(env, [guard(env, 'sandbox_clock_stale', 'EXISTS(SELECT 1 FROM nc_sandbox_customers WHERE id=? AND revision=? AND clock_at=?)', c.id, revision, c.clock_at),
    catalogFence(env, catalog),
    // Inserts and privacy rewrites since the rating read both invalidate a preview.
    guard(env, 'sandbox_usage_changed', 'EXISTS(SELECT COUNT(*) FROM nc_sandbox_usage_events WHERE customer_id=? AND occurred_at<? HAVING COUNT(*)=? AND COUNT(CASE WHEN event_id GLOB ? THEN 1 END)=?)',
      c.id, cutoff, eventCount, `${erasedSandboxEventPrefix}*`, erasedCount),
    stmt(env, 'UPDATE nc_sandbox_customers SET clock_at=?,revision=revision+1 WHERE id=?', clock, c.id),
    stmt(env, 'INSERT INTO nc_sandbox_clock_events(customer_id,revision,previous_at,clock_at,created_at) VALUES(?,?,?,?,?)', c.id, c.revision + 1, c.clock_at, clock, now()),
    ...previewStatements(env, c.id, next),
  ], { actor: actorLabel(actor), action: 'sandbox.clock.advance', subject: c.id, detail: { from: c.clock_at, to: clock, revision: c.revision + 1, previews: next.length } })
  const billing = await one(env, 'SELECT 1 FROM nc_sandbox_processor_authority WHERE customer_id=?', c.id)
  const execution = billing ? await executeSandboxBilling(env, actor, c.id) : null
  return { id: c.id, revision: c.revision + 1, clock_at: clock, addedPreviews: next.length, execution }
}
