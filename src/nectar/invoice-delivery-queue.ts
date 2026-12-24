// Bills that wait to be mailed: those Nectar mails by itself when it issues them, and those the relay put off.
import type { Bindings } from '../auth.server'
import { cadenceSourceGuard, cadenceSourceSequence } from './cadence-policy'
import { clockInstant } from './clock'
import { all, canonical, commit, guard, insist, NectarError, stmt } from './core'
import {
  businessStopped, currentInvoiceMail, deliverySnapshot, invoiceDeliverySettings, invoiceMailTurnedOff, mailOnHold, noticeSql, relaysInvoices, submitInvoiceMail, SUBMITTING, SYSTEM, type Envelope,
} from './invoice-delivery'
import { cutOff, deliveryOutcomes } from './invoice-delivery-status'
import { lastingYesStands } from './send-yes'

const CLAIM_CONFLICTS = ['invoice_delivery_stopped', 'cadence_source_changed', 'invoice_delivery_already_claimed', 'precondition_failed']
const BLOCKING_ERRORS = [
  'invoice_delivery_expired', 'invoice_delivery_unavailable', 'invoice_delivery_held', 'invoice_money_held', 'invoice_delivery_recipient_required',
  'invoice_delivery_source_changed', 'invoice_delivery_words_changed', 'invoice_delivery_yes_withdrawn', 'invoice_delivery_transport_unavailable', 'invoice_pdf_character_unsupported', 'not_found', 'invoice_not_found',
]

/** Whether a queued bill still goes to the same people by the same service. As for its link, a new name, postal address,
 * phone or language of the customer changes nothing, and a corrected billing email does. The subject names the invoice
 * and merchant, unless the bill was a copy or paid. The body's wording may be a newer version's. An address a person chose
 * may since have been put on the customer's record. */
function sameSend(now: Envelope, reserved: Envelope) {
  if (now.offRecord && !reserved.offRecord) return false
  const facts = ({ customerRevision: _, body: __, offRecord: _____, language, subject, linkLabel, paid: ___, copy: ____, ...send }: Envelope) => canonical({ ...send,
    ...(now.language === reserved.language ? { language, linkLabel, ...(reserved.paid || reserved.copy ? {} : { subject }) } : {}) })
  return facts(now) === facts(reserved)
}

export async function runInvoiceDelivery(env: Bindings) {
  const at = clockInstant(env)
  // A send that was cut off after the relay put a recipient off still owes that one the bill.
  const pending = await all(env, `${noticeSql} WHERE n.kind IN ('invoice_issued','invoice_resend') AND (n.status='pending' AND COALESCE(n.next_attempt_at,0)<=?1
    OR n.status='sending' AND n.next_attempt_at<=?1 AND n.claimed_at<=?2) ORDER BY COALESCE(n.next_attempt_at,0),n.prepared_at,n.id LIMIT 20`, at, at - SUBMITTING)
  for (const row of pending) {
    // A Business Stop leaves relay mail queued until the Business runs again.
    if (relaysInvoices(env) && await businessStopped(env)) return
    const seq = await cadenceSourceSequence(env), saved = deliverySnapshot(row), waiting = saved?.waiting
    if (waiting && (await mailOnHold(env) || invoiceMailTurnedOff(await invoiceDeliverySettings(env)))) continue
    try {
      insist(row.expires_at > clockInstant(env), 'invoice_delivery_expired', 409)
      const resend = row.kind === 'invoice_resend', basis = JSON.parse(row.basis_json), reserved: Envelope = resend ? basis.message : basis
      const current = await currentInvoiceMail(env, row.invoice_id, resend ? reserved.to : undefined, waiting?.asked ? { copy: !!reserved.copy } : undefined, row.id)
      insist(sameSend(current.asIssued, reserved), 'invoice_delivery_source_changed', 409)
      // The yes covered these words only.
      insist(waiting?.yes !== 'kind' || await lastingYesStands(env, 'nectar.invoice.send'), 'invoice_delivery_yes_withdrawn', 409)
      insist(waiting?.yes !== 'words' || current.message.subject === row.subject && current.message.body === row.body, 'invoice_delivery_words_changed', 409)
      await submitInvoiceMail(env, row, current, seq)
    } catch (error) {
      if (!(error instanceof NectarError)) throw error
      if (CLAIM_CONFLICTS.includes(error.code)) continue
      // The bill's page, Home and its delivery status say why it waits, so only the first look is recorded.
      if (error.code === 'invoice_money_held' && row.next_attempt_at !== null) {
        await stmt(env, 'UPDATE nc_billing_notices SET next_attempt_at=? WHERE id=? AND status=? AND claimed_at IS ? AND next_attempt_at<=?', Math.min(row.expires_at, error.detail as number), row.id, row.status, row.claimed_at, at).run()
        continue
      }
      if (!BLOCKING_ERRORS.includes(error.code)) throw error
      const retryAt = ['invoice_delivery_held', 'invoice_money_held'].includes(error.code) && typeof error.detail === 'number'
        ? Math.min(row.expires_at, error.detail) : null
      try {
        await commit(env, [cadenceSourceGuard(env, seq),
          guard(env, 'invoice_delivery_already_claimed', `EXISTS(SELECT 1 FROM nc_billing_notices
            WHERE id=? AND status=? AND claimed_at IS ? AND COALESCE(next_attempt_at,0)<=?)`, row.id, row.status, row.claimed_at, at),
          retryAt === null
            ? stmt(env, "UPDATE nc_billing_notices SET status='blocked',finished_at=?,next_attempt_at=NULL,invoice_message_json=json_set(invoice_message_json,'$.outcomes',json(?)) WHERE id=?",
              clockInstant(env), JSON.stringify(cutOff(deliveryOutcomes(row)).map(outcome => outcome.status === 'pending' ? { ...outcome, status: 'blocked', code: error.code } : outcome)), row.id)
            : stmt(env, 'UPDATE nc_billing_notices SET next_attempt_at=? WHERE id=?', retryAt, row.id),
        ], { actor: SYSTEM, action: retryAt === null ? 'invoice.delivery.blocked' : 'invoice.delivery.deferred',
          subject: row.id, detail: { invoice: row.invoice_id, reason: error.code, retryAt } })
      } catch (conflict) {
        if (!(conflict instanceof NectarError) || !CLAIM_CONFLICTS.includes(conflict.code)) throw conflict
      }
    }
  }
}
