// A reminder an agent asks for. It uses the cadence's own record, one per invoice and stage, so a cadence and an agent
// never both send the same one, and the reminder reads and mail events cover either.
import type { Bindings } from '../auth.server'
import { actorLabel, type Actor } from './actor'
import { cadenceBasis, latestCadenceStage, CADENCE_STAGES } from './cadence-basis'
import { accountContactHold, collectibleInvoice } from './cadence-holds'
import { submitReminder } from './cadence-mail'
import { cadenceSourceGuard, cadenceSourceSequence, currentCadencePolicy } from './cadence-policy'
import { clockInstant } from './clock'
import { all, canonical, commit, guard, NectarError, newId, one, stmt } from './core'
import { addDays } from './dates'
import {
  businessStopped, closedRecipients, INVOICE_MAILBOX, invoiceDeliveryTransportAvailable, invoiceEmailHistory, invoicePaid, noSend, partPaid, paymentDetails, relaysInvoices, type NoSend,
} from './invoice-delivery'
import { deliveryState, NOT_TAKEN, type DeliveryOutcome } from './invoice-delivery-status'
import { customerText } from './locale'
import { portalData } from './portal-data'
import { heldText } from './portal-page'
import { lastingYesStands, type SendYes } from './send-yes'

/** A saved card or bank account is being charged for this invoice, will be, or has an answer still to come. */
const COLLECTING = `SELECT 1 WHERE EXISTS(SELECT 1 FROM nc_automatic_collections WHERE invoice_id=?1 AND status IN ('pending_approval','active','claimed','uncertain','pending_settlement'))
  OR EXISTS(SELECT 1 FROM nc_native_collections WHERE invoice_id=?1 AND (status IN ('claimed','uncertain') OR status='pending' AND prepared_at>?2))
  OR EXISTS(SELECT 1 FROM nc_retry_series WHERE invoice_id=?1 AND status IN ('scheduled','uncertain'))
  OR EXISTS(SELECT 1 FROM nc_dunning_series WHERE invoice_id=?1 AND status='active')
  OR EXISTS(SELECT 1 FROM nc_invoice_partial_payments WHERE invoice_id=?1 AND status IN ('claimed','open','uncertain'))`

/** The reminder a call for this invoice would send now, or why it sends none. `hasBill` is the caller's word that the
 * customer got the invoice another way. `own` is a reminder the relay put off, whose turn it is now. Reads only. */
export async function planReminder(env: Bindings, invoiceId: string, hasBill: boolean, own?: string) {
  const seq = await cadenceSourceSequence(env), at = clockInstant(env)
  const found = await one(env, `SELECT i.status,i.customer_id,c.name,c.status AS customer_status FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.id=? AND c.erased_at IS NULL AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN (i.id,c.id))`, invoiceId)
  if (!found) return noSend('invoice_not_found')
  if (found.status !== 'issued') return noSend('invoice_not_issued')
  if (found.customer_status !== 'active') return noSend('customer_not_active')
  const invoice = await collectibleInvoice(env, invoiceId, at)
  if (invoice.balance_cents <= 0) return noSend(await invoicePaid(env, invoiceId) ? 'invoice_paid' : 'nothing_owed')
  if (invoice.disputedCents > 0 || (await accountContactHold(env, found.customer_id)).held) return noSend('invoice_disputed')
  if (invoice.paused) return noSend('payment_promised', { promised_through: invoice.promise!.pay_date })
  if (invoice.hold === 'money_held') return noSend('invoice_money_held')
  if (await one(env, COLLECTING, invoiceId, at - 86400_000)) return noSend('payment_under_way')
  const stage = latestCadenceStage(invoice.due_date, invoice.day)
  if (stage === null || stage < 1) return noSend('not_overdue', { due_date: invoice.due_date })
  // Each stage has one reminder: 1, 7 and 15 days after the due date.
  const next = CADENCE_STAGES.find(item => item > stage), after = next === undefined ? {} : { next_reminder_from: addDays(invoice.due_date, next) }
  const existing = await one(env, 'SELECT id,status,approval_mode,claimed_at,retry_at FROM nc_cadence_deliveries WHERE invoice_id=? AND stage=?', invoiceId, stage)
  // The stage it was for is over: the next one says more.
  if (own && existing?.id !== own) return noSend('not_overdue')
  if (!own && existing && ['awaiting_approval', 'pending'].includes(existing.status)) return noSend(existing.retry_at ? 'reminder_waits' : existing.status === 'pending' ? 'cadence_sends_it' : 'cadence_waits_for_person')
  if (existing && ['sending', 'uncertain'].includes(existing.status)) return noSend('reminder_unclear', after)
  if (!own && existing && !['rejected', 'rate_limited', 'failed'].includes(existing.status)) return noSend('reminder_already_sent', { ...(existing.claimed_at ? { sent_at: new Date(existing.claimed_at).toISOString() } : {}), ...after })
  if (!existing && (await cadenceBasis(env, invoiceId, stage, at)).reason === null)
    return noSend((await currentCadencePolicy(env)).require_human ? 'cadence_waits_for_person' : 'cadence_sends_it')
  if (!invoiceDeliveryTransportAvailable(env)) return noSend('mail_off')
  if (relaysInvoices(env) && await businessStopped(env)) return noSend('business_stopped')
  const recipient = String(invoice.billing_email ?? '').trim().toLowerCase()
  if (!INVOICE_MAILBOX.test(recipient)) return noSend('invoice_delivery_recipient_required')
  if ((await closedRecipients(env, [recipient])).size) return noSend('customer_said_stop')
  // Never remind anyone of a bill they never had.
  const mailed = (await invoiceEmailHistory(env, invoiceId)).filter(row => (row.outcomes as DeliveryOutcome[]).some(item => item.role === 'billing' && ![...NOT_TAKEN, 'waiting'].includes(deliveryState(item.status))))
  if (!hasBill && !mailed.some(row => row.bounced_at === null)) return noSend(mailed.length ? 'invoice_bounced' : 'invoice_never_mailed')
  const data = await portalData(env, { customer: found.customer_id }, invoiceId)
  const L = customerText(invoice.language, invoice.currency, data.merchant!.day_first), values = { invoice: invoice.number, merchant: invoice.business.legal_name }
  const payment = paymentDetails(data, L), held = heldText(data.invoices[0], data.merchant!.legal_name, L)
  const subject = L.t('reminder.subject', values), body = [
    `${L.t('reminder.due', { ...values, amount: L.money(invoice.total_cents), date: L.day(invoice.due_date) })} ${await partPaid(env, invoice, L) ?? L.t('reminder.owed', { owed: L.money(invoice.balance_cents) })}`,
    // As the bill's own mail and page say it.
    ...(held ? [held] : []),
    ...(payment.length ? [`${L.t('billing_notice.invoice_issued.pay')}\n${payment.join('\n\n')}`] : []), L.t('reminder.already_paid')].join('\n\n')
  return { seq, stage, hasBill, existing: existing?.id as string | undefined, recipients: [recipient], subject, text: body, hold: invoice.basis,
    invoice: { id: invoiceId, number: invoice.number as string, customer: found.name as string, currency: invoice.currency as string, owedCents: invoice.balance_cents as number } }
}
export type ReminderPlan = Exclude<Awaited<ReturnType<typeof planReminder>>, NoSend>

/** Sends exactly what was planned. The record, the claim and `guards` are one transaction: a payment, a promise, a dispute,
 * a yes that was taken back or a second call that lands first stops it. */
export const sendPlannedReminder = (env: Bindings, actor: Actor, plan: ReminderPlan, guards: D1PreparedStatement[], yes: SendYes) =>
  claimReminder(env, actorLabel(actor), plan, guards, yes)

async function claimReminder(env: Bindings, by: string, plan: ReminderPlan, guards: D1PreparedStatement[], yes: SendYes) {
  const { seq, stage, hasBill, existing, subject, text: body, hold, invoice: { id: invoiceId, owedCents }, recipients: [recipient] } = plan
  const at = clockInstant(env), id = existing ?? newId(), deliveryId = existing ? `cadence-${id}-${at}` : `cadence-${id}`
  const provider = env.RER_DEMO === '1' ? 'development' : env.MAIL_PROVIDER ?? null, { revision } = await currentCadencePolicy(env)
  const basis = canonical({ askedBy: by, hold, recipient, subject, body, hasBill, yes })
  await commit(env, [cadenceSourceGuard(env, seq), ...guards, ...(existing ? [
    guard(env, 'cadence_already_claimed', "EXISTS(SELECT 1 FROM nc_cadence_deliveries WHERE id=? AND (status IN ('rejected','rate_limited','failed') OR status='pending' AND approval_mode='agent' AND retry_at<=?))", id, at),
    stmt(env, `UPDATE nc_cadence_deliveries SET status='sending',basis_json=?,basis_key=?,policy_revision=?,recipient=?,subject=?,body=?,collectible_cents=?,approved_by=?,approved_at=?,approval_mode='agent',
      claimed_at=?,finished_at=NULL,provider_ref=NULL,retry_at=NULL,mail_provider=? WHERE id=?`, basis, basis, revision, recipient, subject, body, owedCents, by, at, at, provider, id),
  ] : [
    guard(env, 'cadence_already_reserved', 'NOT EXISTS(SELECT 1 FROM nc_cadence_deliveries WHERE invoice_id=? AND stage=?)', invoiceId, stage),
    stmt(env, `INSERT INTO nc_cadence_deliveries(id,invoice_id,stage,status,basis_json,basis_key,policy_revision,recipient,subject,body,collectible_cents,approved_by,approved_at,approval_mode,reserved_at,claimed_at,mail_provider)
      VALUES (?,?,?,'sending',?,?,?,?,?,?,?,?,?,'agent',?,?,?)`, id, invoiceId, stage, basis, basis, revision, recipient, subject, body, owedCents, by, at, at, at, provider),
  ])], { actor: by, action: 'cadence.mail.claim', subject: id, detail: { invoice: invoiceId, stage, deliveryId, basis, approval: 'agent', approvedBy: by } })
  return submitReminder(env, { id, invoice_id: invoiceId, stage, recipient, subject, body }, by, deliveryId, 'invoice_reminder')
}

/** Why a reminder the relay put off keeps waiting. Every other reason ends it. */
const PASSING = ['mail_off', 'business_stopped', 'invoice_disputed', 'payment_promised', 'invoice_money_held', 'payment_under_way']
/** One that is held is looked at again after this, so held ones never keep the others from their turn. */
const HELD_RECHECK = 15 * 60_000
const CLAIM_LOST = ['cadence_source_changed', 'cadence_already_claimed', 'precondition_failed']

/** Sends the agents' reminders the relay put off, once its time has come, with what is owed now. One that is paid, whose
 * stage is over or whose words the owner's yes no longer covers is not sent. It never went, so the stage stays open. */
export async function runWaitingReminders(env: Bindings) {
  const at = clockInstant(env)
  for (const row of await all(env, "SELECT id,invoice_id,basis_json,basis_key FROM nc_cadence_deliveries WHERE status='pending' AND approval_mode='agent' AND retry_at<=? ORDER BY retry_at,id LIMIT 20", at)) {
    const { askedBy, hasBill, yes, subject, body, recipient } = JSON.parse(row.basis_json)
    const plan = await planReminder(env, row.invoice_id, hasBill, row.id)
    if ('refused' in plan && PASSING.includes(plan.refused)) {
      await stmt(env, "UPDATE nc_cadence_deliveries SET retry_at=? WHERE id=? AND status='pending'", at + HELD_RECHECK, row.id).run()
      continue
    }
    const over = 'refused' in plan ? plan.refused : yes === 'kind' && !await lastingYesStands(env, 'nectar.reminder.send') ? 'yes_withdrawn' : yes === 'words' && (plan.subject !== subject || plan.text !== body || plan.recipients[0] !== recipient) ? 'words_changed' : null
    try {
      if (over) await commit(env, [guard(env, 'cadence_already_claimed', "EXISTS(SELECT 1 FROM nc_cadence_deliveries WHERE id=? AND status='pending' AND basis_key=?)", row.id, row.basis_key),
        stmt(env, "UPDATE nc_cadence_deliveries SET status='rate_limited',claimed_at=?,finished_at=? WHERE id=?", at, at, row.id)],
      { actor: askedBy, action: 'cadence.mail.ended', subject: row.id, detail: { invoice: row.invoice_id, reason: over } })
      else await claimReminder(env, askedBy, plan as ReminderPlan, [], yes)
    } catch (error) {
      if (!(error instanceof NectarError) || !CLAIM_LOST.includes(error.code)) throw error
    }
  }
}
