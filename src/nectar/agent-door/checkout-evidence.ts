import type { Bindings } from '../../auth.server'
import { all, fingerprint, one, parseJson, type Row } from '../core'
import { checkoutPurchase, checkoutRefunds, refundedCents } from '../checkout-cash'
import type { CheckoutWording } from '../payment-links-offer'

// A confirmation on an abandoned attempt has no native account. Even after
// completion we can establish account provenance, never the submitter's identity.
const completed = `SELECT a.id,a.link_id,a.created_at,a.completed_at,a.consent_json,a.consent_hash,
    a.start_date,a.trial_end,a.language,a.default_choice,a.subscription_id
  FROM nc_payment_link_attempts a
  JOIN nc_customers c ON c.id=a.customer_id AND c.origin='native' AND c.status='active' AND c.erased_at IS NULL
  JOIN nc_payment_link_attributions n ON n.id=a.id AND n.link_id=a.link_id AND n.customer_id=c.id
    AND n.status='complete' AND n.consent_hash=a.consent_hash AND n.default_choice=a.default_choice
    AND n.customer_ref=a.customer_ref AND n.session_ref=a.session_ref
    AND n.subscription_id IS a.subscription_id AND n.invoice_id IS a.invoice_id AND n.payment_id IS a.payment_id
  WHERE a.customer_id=? AND a.status='complete' AND a.completed_at>=a.created_at
    AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id IN(a.id,c.id,a.subscription_id,a.invoice_id,a.payment_id))
    AND ((a.subscription_id IS NULL AND a.invoice_id IS NOT NULL AND a.payment_id IS NOT NULL)
      OR (a.invoice_id IS NULL AND a.payment_id IS NULL AND EXISTS(
        SELECT 1 FROM nc_subscriptions s WHERE s.id=a.subscription_id AND s.customer_id=c.id
          AND s.origin='native' AND s.billing_mode='live')))`

const iso = (time: number) => new Date(time).toISOString()

// Only the original one-time purchase can supply these figures. A missing or
// conflicting return must not overwrite the confirmation or become a zero.
async function checkoutCash(env: Bindings, customer: string, row: Row, total: number) {
  const rows = await all(env, `WITH purchase AS (
    SELECT a.customer_id,a.invoice_id,a.payment_id,n.account_ref,p.amount_cents,p.currency,
      json_extract(a.proof_json,'$.capturedAt') AS captured_at,al.allocated_at,
      (SELECT coalesce(sum(r.amount_cents),0) FROM nc_processor_reversals r
        WHERE r.allocation_id=al.id AND r.invoice_id=i.id AND r.customer_id=c.id AND r.account_ref=n.account_ref
        AND NOT EXISTS(SELECT 1 FROM nc_erased_records WHERE record_id=r.id)) AS reversed
    ${checkoutPurchase} AND c.id=? AND c.status='active' AND a.consent_hash=?
      AND json_extract(a.proof_json,'$.customerRef')=a.customer_ref
  ), ${checkoutRefunds}`, row.link_id, row.id, customer, row.consent_hash)
  const order = rows[0]
  if (!order || order.amount_cents !== total || order.currency !== 'USD' ||
      !Number.isSafeInteger(order.captured_at) || order.captured_at <= 0 ||
      !Number.isSafeInteger(order.allocated_at) || order.allocated_at < order.captured_at) return null
  return {
    capturedAt: iso(order.captured_at), allocatedAt: iso(order.allocated_at), amountCents: total,
    recordedRefundCents: refundedCents(rows),
    recordedReversalCents: Number.isSafeInteger(order.reversed) && order.reversed >= 0 && order.reversed <= total
      ? order.reversed : null,
  }
}

const unknown = {
  available: false, identityProof: 'unknown', settlement: 'unknown', marketingChoice: 'unknown',
  oneTimePayment: 'unknown', recurringTerms: 'unknown', saveCard: 'unknown', defaultCard: 'unknown',
  automaticDebit: 'unknown', confirmation: null, capture: null,
}

type Consent = CheckoutWording & {
  attempt: string; submittedVia: string; approvedAt: number; approvalMode: string; confirmed: boolean
  acceptedAt: number; defaultChoice: boolean; marketingChoice: string; offerHash: string
}

export async function checkoutEvidence(env: Bindings, customer: string) {
  const row = await one(env, completed, customer)
  if (!row) return unknown
  const saved = parseJson<Consent | null>(row.consent_json, null)
  if (saved?.version !== 2 || await fingerprint(saved) !== row.consent_hash) return unknown

  // Verify both the submitted disclosure and its distinct per-attempt receipt.
  // Never fill a missing field from the current link, catalogue or translations.
  const { attempt, submittedVia, approvedAt, approvalMode, confirmed, acceptedAt, defaultChoice,
    marketingChoice, offerHash, ...offer } = saved
  const subscription = !!row.subscription_id
  if (attempt !== row.id || offer.link !== row.link_id || confirmed !== true || offer.debitAuthority !== false ||
      acceptedAt !== row.created_at || offer.start !== row.start_date || offer.trialEnd !== row.trial_end ||
      offer.language !== row.language || defaultChoice !== !!row.default_choice ||
      !Number.isSafeInteger(approvedAt) || approvedAt <= 0 || approvedAt > acceptedAt ||
      !['form', 'json'].includes(submittedVia) || !['opt_in', 'refuse', 'unknown'].includes(marketingChoice) ||
      offer.kind !== (subscription ? 'subscription' : 'one_time') ||
      !(subscription ? ['single-approver', 'two-person'].includes(approvalMode) : approvalMode === 'owner-policy') ||
      await fingerprint(offer) !== offerHash) return unknown

  const capture = subscription ? null : await checkoutCash(env, customer, row, offer.monthlyTotal)
  return {
    available: true, identityProof: 'unknown', settlement: 'unknown', marketingChoice,
    oneTimePayment: subscription ? 'not_offered' : 'authorized',
    recurringTerms: subscription ? 'accepted' : 'not_offered',
    saveCard: subscription ? 'accepted' : 'not_offered',
    defaultCard: !subscription ? 'not_offered' : defaultChoice ? 'selected' : 'not_selected',
    automaticDebit: 'not_granted', capture,
    confirmation: {
      submittedVia, acceptedAt: iso(acceptedAt), completedAt: iso(row.completed_at),
      approvalMode, approvedAt: iso(approvedAt), link: offer.link, revision: offer.revision, basis: offer.basis, offerHash,
      name: offer.name, merchant: offer.merchant, language: offer.language, kind: offer.kind, currency: offer.currency,
      description: offer.description, items: offer.items.map(({ price, quantity, unitAmount, timing, line }) =>
        ({ price, quantity, unitAmount, timing, line })),
      subtotalCents: offer.subtotalCents, taxCents: offer.taxCents, totalCents: offer.monthlyTotal,
      dueTodayCents: offer.dueTodayCents, taxPolicy: offer.taxPolicy, promotion: offer.promotion,
      start: offer.start, trialEnd: offer.trialEnd, termEnd: offer.termEnd,
      renewal: offer.renewal ? {
        months: offer.renewal.months, autoRenew: !!offer.renewal.auto_renew,
        upliftPercent: offer.renewal.auto_renew ? offer.renewal.uplift_percent : null,
        noticeDays: offer.renewal.auto_renew ? offer.renewal.notice_days : null, text: offer.renewalText,
      } : null,
      terms: offer.terms, acceptedText: offer.save, defaultOption: offer.default, noDebit: offer.noDebit,
      marketingQuestion: offer.marketing.question, marketingAnswer: marketingChoice === 'unknown' ? null
        : marketingChoice === 'opt_in' ? offer.marketing.optIn : offer.marketing.refuse,
    },
  }
}
