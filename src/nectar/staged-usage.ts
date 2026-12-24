// The pending debit belongs to the correction that created it. A subsequent
// replay can replace the effective input without settling that debit.
import type { Bindings } from '../auth.server'
import { all, parseJson, type Row } from './core'
import type { Exception } from './rating'

// Alias a is an adjustment. Event lists on invoice lines also contain context
// readings. Only an explicit addition *after* its approved void is suspect.
// Replay ids, unlike timestamps, order decisions made in the same millisecond.
export const RE_ADDED_VOIDS = `SELECT v.event_id, v.correction_id
  FROM nc_usage_corrections c
  JOIN nc_usage_replays r ON r.correction_id=c.id AND r.invoice_id=a.original_invoice_id
  JOIN json_each(c.payload_json,'$.add_event_ids') added
  JOIN nc_usage_voids v ON v.event_id=added.value AND v.customer_id=c.customer_id
  WHERE c.id=a.correction_id AND c.status='approved' AND c.customer_id=a.customer_id
    AND c.subscription_id=a.subscription_id
    AND EXISTS (SELECT 1 FROM nc_usage_replays prior
      WHERE prior.correction_id=v.correction_id AND prior.customer_id=c.customer_id AND prior.id<r.id)`

export const RETIRED_DEBIT = `SELECT 1 FROM nc_audit retired
  WHERE retired.subject=a.id AND retired.action='usage.correction.retire'`

export const DEBIT_HOLD: Exception = {
  code: 'usage_debit_held',
  message: 'An earlier correction added a voided reading again. Do not issue this draft. Check the debit in historical usage replay, then prepare the bill again.',
}

// Older drafts have no saved exception. Even after review, a draft which
// actually contains the old line must be replaced, never approved or numbered.
export async function draftExceptions(env: Bindings, invoices: Row[]) {
  const exceptions = new Map(invoices.map(i => [i.id, parseJson<Exception[]>(i.exceptions_json, [])]))
  const ids = invoices.filter(i => ['draft', 'approved'].includes(i.status) &&
    !exceptions.get(i.id)!.some(e => e.code === DEBIT_HOLD.code)).map(i => i.id)
  if (ids.length) {
    const held = await all(env, `SELECT DISTINCT i.id FROM nc_invoices i
      JOIN nc_usage_adjustments a ON a.subscription_id=i.subscription_id AND a.customer_id=i.customer_id
      WHERE i.id IN (SELECT value FROM json_each(?)) AND a.invoice_id IS NULL
        AND (a.target_invoice_id=i.id OR
          (a.target_invoice_id IS NULL AND i.invoice_kind='recurring'
           AND COALESCE(json_extract(i.calculation_json,'$.inputs.billing.terms.timing'),'arrears')='arrears'
           AND (NOT EXISTS (${RETIRED_DEBIT}) OR EXISTS (
             SELECT 1 FROM json_each(i.calculation_json,'$.inputs.usageAdjustments') saved
             WHERE json_extract(saved.value,'$.id')=a.id))))
        AND EXISTS (${RE_ADDED_VOIDS})`, JSON.stringify(ids))
    for (const row of held) exceptions.get(row.id)!.push(DEBIT_HOLD)
  }
  return exceptions
}
