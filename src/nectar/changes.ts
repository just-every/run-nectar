// One paged read of what changed, for a tool that keeps its own copy of
// customers and subscriptions. The append-only audit sequence supplies the
// order and the place to continue from; every fact comes from its own record.
import type { Bindings } from '../auth.server'
import { canRead, requireRead, type Actor } from './actor'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, insist, one, parseJson, type Row } from './core'
import { addDays, requireDate, today, zonedStart } from './dates'
import { jsonMode, paymentMode, subscriptionMode } from './payment-mode'

const FAILED = ['automatic.collection.refused', 'automatic.collection.returned', 'collection.refused',
  'trial.collection.declined', 'trial.collection.customer_action_required', 'imported.collection.failed']
const PAID = ['payment.allocate', 'remittance.allocate']
const LIFECYCLE: Record<string, string> = {
  'subscription.create': 'subscription_created', 'setup.apply': 'subscription_created', 'subscription.cancel': 'cancellation', 'subscription.renewal.cancel': 'renewal_cancelled',
  'subscription.term.renew': 'renewal', 'subscription.term.end': 'term_ended', 'subscription.reactivate': 'reactivation',
  'subscription.pause': 'pause', 'subscription.resume': 'resume',
}
const ITEMS = ['change.approve', 'plan-change.approve', 'subscription.addon', 'proposal.approve']
/** One read holds at most this many recorded events; `next_since` continues after them. */
const LIMIT = 5000
const DEFAULT_DAYS = 30

const list = (values: unknown[]) => JSON.stringify([...new Set(values.filter(value => typeof value === 'string'))])
const byId = (rows: Row[]) => new Map(rows.map(row => [row.id as string, row]))
const IN = 'IN (SELECT value FROM json_each(?))'

async function startingPoint(env: Bindings, raw: string | null, timezone: string) {
  if (raw && /^\d{1,15}$/.test(raw)) return Number(raw)
  const text = raw || addDays(today(timezone, clockInstant(env)), -DEFAULT_DAYS)
  const at = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : zonedStart(requireDate(text, 'since'), timezone)
  insist(Number.isFinite(at), 'invalid_since')
  return Number((await one(env, 'SELECT COALESCE(MAX(seq),0) seq FROM nc_audit WHERE at<?', at))!.seq)
}

export async function changes(env: Bindings, actor: Actor, url: URL) {
  requireRead(actor, 'subscriptions')
  const money = canRead(actor, 'invoices') && canRead(actor, 'payments')
  const { timezone } = await requireBusiness(env)
  const since = await startingPoint(env, url.searchParams.get('since'), timezone)
  // Read the end first: anything recorded later belongs to the next read.
  const end = Number((await one(env, 'SELECT COALESCE(MAX(seq),0) seq FROM nc_audit'))!.seq)
  const names = [...ITEMS, ...Object.keys(LIFECYCLE), ...(money ? [...FAILED, ...PAID] : [])]
  const events = (await all(env, `SELECT seq,at,action,subject,detail FROM nc_audit WHERE seq>? AND seq<=? AND action ${IN}
    AND (action<>'proposal.approve' OR json_extract(detail,'$.kind')='price_change') ORDER BY seq LIMIT ${LIMIT}`, since, end, list(names)))
    .map(row => ({ ...row, detail: parseJson<Row>(row.detail, {}) }) as Row)
  const next_since = events.length === LIMIT ? events[LIMIT - 1].seq : Math.max(since, end)

  const data: Row[] = []
  const subjects = (actions: string[]) => list(events.filter(event => actions.includes(event.action)).map(event => event.subject))
  const add = (event: Row, type: string, row: Row) => {
    const count = data.filter(entry => entry.seq === event.seq).length
    data.push({ id: `${event.seq}-${count + 1}`, seq: event.seq, at: event.at, type, ...row })
  }

  const [changed, planned, addons, migrated] = await Promise.all([
    all(env, `SELECT c.id,c.subscription_id,c.effective_date,c.new_price_id,c.new_quantity,i.price_id,i.quantity FROM nc_changes c JOIN nc_items i ON i.id=c.item_id WHERE c.id ${IN}`, subjects(['change.approve'])),
    all(env, `SELECT c.id,c.subscription_id,c.effective_date,c.new_price_id,c.new_quantity,i.price_id,i.quantity,c.invoice_id FROM nc_plan_changes c JOIN nc_items i ON i.id=c.item_id WHERE c.id ${IN}`, subjects(['plan-change.approve'])),
    all(env, `SELECT id,subscription_id,effective_from AS effective_date,price_id AS new_price_id,quantity AS new_quantity FROM nc_items WHERE id ${IN}`, list(events.filter(e => e.action === 'subscription.addon').map(e => e.detail.item))),
    all(env, `SELECT n.id,n.change_id,n.subscription_id,n.effective_from AS effective_date,n.price_id AS new_price_id,n.quantity AS new_quantity,
      (SELECT o.price_id FROM nc_items o WHERE o.subscription_id=n.subscription_id AND o.effective_to=n.effective_from AND o.price_id<>n.price_id AND o.quantity=n.quantity ORDER BY o.created_at LIMIT 1) AS price_id,n.quantity
      FROM nc_items n WHERE n.change_id ${IN} ORDER BY n.subscription_id,n.id`, subjects(['proposal.approve'])),
  ])
  const changedBy = byId([...changed, ...planned, ...addons])
  const prices = byId(await all(env, `SELECT p.id,pr.name FROM nc_prices p JOIN nc_products pr ON pr.id=p.product_id WHERE p.id ${IN}`,
    list([...changed, ...planned, ...addons, ...migrated].flatMap(row => [row.price_id, row.new_price_id]))))
  const plan = (price: string | null | undefined, quantity: number) => price ? { price, plan: prices.get(price)?.name ?? null, quantity } : null
  const itemChange = (event: Row, row: Row) => add(event, row.price_id === row.new_price_id ? 'seat_change' : 'plan_change', {
    subscription: row.subscription_id, effective_date: row.effective_date,
    from: plan(row.price_id, row.quantity), to: plan(row.new_price_id, row.new_quantity), ...(money && row.invoice_id ? { invoice: row.invoice_id } : {}) })

  // A payment recovers an invoice when an earlier attempt on that invoice failed.
  const attempts = byId((await Promise.all([
    `SELECT id,invoice_id,amount_cents,currency,${jsonMode('basis_json')} AS mode FROM nc_native_collections`,
    `SELECT a.id,a.invoice_id,a.amount_cents,i.currency,${jsonMode('a.basis_json')} AS mode FROM nc_automatic_collections a JOIN nc_invoices i ON i.id=a.invoice_id`,
    `SELECT t.id,n.invoice_id,n.amount_cents,n.currency,${jsonMode('n.basis_json')} AS mode FROM nc_trial_collections t JOIN nc_native_collections n ON n.id=t.native_request_id`,
    "SELECT id,invoice_id,amount_cents,currency,CASE json_extract(basis_json,'$.snapshot.invoice.livemode') WHEN 1 THEN 'live' ELSE 'test' END AS mode,1 AS imported,customer_id,number FROM nc_imported_collections",
  ].map(sql => all(env, `SELECT * FROM (${sql}) WHERE id ${IN}`, subjects(FAILED))))).flat())
  const allocationOf = (event: Row) => event.detail.allocation ?? event.subject
  const paid = events.filter(event => PAID.includes(event.action))
  const allocations = byId(paid.length ? await all(env, `SELECT a.id,a.invoice_id,a.payment_id,a.amount_cents,p.currency,p.method,${paymentMode('p.id')} AS mode FROM nc_allocations a JOIN nc_payments p ON p.id=a.payment_id WHERE a.id ${IN}`, list(paid.map(allocationOf))) : [])
  const failures = new Map((paid.length ? await all(env, `SELECT json_extract(detail,'$.invoice') AS invoice,MIN(seq) AS seq FROM nc_audit WHERE action ${IN} AND seq<=? GROUP BY 1`, list(FAILED), next_since) : [])
    .map(row => [row.invoice, row.seq]))
  const invoices = byId(await all(env, `SELECT id,number,customer_id,subscription_id FROM nc_invoices WHERE id ${IN}`,
    list([...attempts.values(), ...allocations.values()].map(row => row.invoice_id))))

  for (const event of events) {
    const kind = LIFECYCLE[event.action]
    if (kind) {
      const d = event.detail
      if (event.action === 'setup.apply' && !d.createdSubscription) continue
      add(event, kind, { subscription: event.subject, effective_date: d.date ?? d.from ?? d.start ?? d.end ?? null,
        ...(kind === 'renewal' ? { term_end: d.end } : {}), ...(kind === 'pause' ? { until: d.until ?? null } : {}) })
    } else if (event.action === 'proposal.approve') {
      for (const row of migrated.filter(row => row.change_id === event.subject)) itemChange(event, row)
    } else if (ITEMS.includes(event.action)) {
      const row = changedBy.get(event.action === 'subscription.addon' ? event.detail.item : event.subject)
      if (row) itemChange(event, row)
    } else {
      const failed = FAILED.includes(event.action)
      const row = failed ? attempts.get(event.subject) : allocations.get(allocationOf(event))
      if (!row || (!failed && !(failures.get(row.invoice_id)! < event.seq))) continue
      const invoice = row.imported ? { id: row.invoice_id, number: row.number, customer_id: row.customer_id, subscription_id: null } : invoices.get(row.invoice_id)
      if (!invoice) continue
      add(event, failed ? 'payment_failed' : 'payment_recovered', { customer: invoice.customer_id, subscription: invoice.subscription_id,
        invoice: invoice.id, invoice_number: invoice.number, amount_cents: row.amount_cents, currency: String(row.currency).toUpperCase(), mode: row.mode,
        ...(failed ? { reason: event.detail.errorCode ?? event.detail.error_code ?? null } : { payment: row.payment_id, method: row.method }) })
    }
  }

  const subscriptions = byId(await all(env, `SELECT s.id,s.external_id,s.customer_id,${subscriptionMode('s.id')} AS mode FROM nc_subscriptions s WHERE s.id ${IN}`, list(data.map(row => row.subscription))))
  for (const row of data) row.customer ??= subscriptions.get(row.subscription)?.customer_id ?? null
  // Erased customers keep no changes to report.
  const customers = byId(await all(env, `SELECT id,external_id FROM nc_customers WHERE erased_at IS NULL AND id ${IN}`, list(data.map(row => row.customer))))
  return {
    data: data.filter(row => customers.has(row.customer)).map(({ id, seq, at, type, customer, subscription, ...facts }) => ({ id, seq, at, type,
      customer, customer_external_id: customers.get(customer)!.external_id, subscription: subscription ?? null,
      subscription_external_id: subscriptions.get(subscription)?.external_id ?? null,
      mode: subscriptions.get(subscription)?.mode ?? null, ...facts })),
    next_since,
    ...(money ? {} : { not_included: ['payment_failed', 'payment_recovered'] }),
  }
}

/** Every subscription with the facts another tool matches on. Status is the last recorded lifecycle state. */
export async function subscriptionList(env: Bindings, actor: Actor) {
  requireRead(actor, 'subscriptions')
  const { timezone } = await requireBusiness(env), day = today(timezone, clockInstant(env))
  const [rows, items] = await Promise.all([
    all(env, `SELECT s.*,c.external_id AS customer_external_id,${subscriptionMode('s.id')} AS mode,
      (SELECT state FROM nc_subscription_states o WHERE o.subscription_id=s.id ORDER BY o.seq DESC LIMIT 1) AS state,
      (SELECT l.effective_date FROM nc_subscription_lifecycle l WHERE l.subscription_id=s.id AND l.kind='cancel'
        AND NOT EXISTS(SELECT 1 FROM nc_subscription_lifecycle r WHERE r.related_id=l.id) ORDER BY l.seq DESC LIMIT 1) AS cancels_on,
      t.start_date AS term_start,t.end_date AS term_end,t.months,t.auto_renew,t.cancelled_at,t.notice_days
      FROM nc_subscriptions s JOIN nc_customers c ON c.id=s.customer_id LEFT JOIN nc_renewal_terms t ON t.subscription_id=s.id AND t.status='active'
      WHERE c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id=s.id) ORDER BY s.created_at,s.id`),
    all(env, `SELECT i.subscription_id,i.id AS item,i.price_id AS price,pr.name AS plan,i.quantity FROM nc_items i JOIN nc_prices p ON p.id=i.price_id JOIN nc_products pr ON pr.id=p.product_id
      WHERE i.effective_from<=? AND (i.effective_to IS NULL OR i.effective_to>?) ORDER BY i.effective_from,i.id`, day, day),
  ])
  const held = new Map<string, Row[]>()
  for (const { subscription_id, ...item } of items) held.set(subscription_id, [...held.get(subscription_id) ?? [], item])
  return rows.map(s => ({
    id: s.id, external_id: s.external_id, customer: s.customer_id, customer_external_id: s.customer_external_id, mode: s.mode,
    status: s.billing_mode === 'shadow' ? 'shadow' : s.state === 'canceled' && s.cancels_on > day ? 'cancellation_scheduled' : s.state,
    start_date: s.start_date, trial_end: s.trial_end, end_date: s.end_date, cancels_on: s.cancels_on,
    term: s.term_end ? { start: s.term_start, end: s.term_end, months: s.months, renews: !!s.auto_renew && !s.cancelled_at, notice_days: s.notice_days } : null,
    items: held.get(s.id) ?? [], revision: s.revision, updated_at: s.updated_at,
  }))
}
