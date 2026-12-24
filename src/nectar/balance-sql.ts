// An issued invoice's balance: total less credit notes, carried correction credit,
// payment allocations and net write-offs (AR-004). A recovery pairs a payment
// allocation with the write-off it reverses, so a written-off invoice stays at
// zero while its net write-off falls.
export const WRITE_OFF_NET_SQL = `(COALESCE((SELECT SUM(amount_cents) FROM nc_write_offs WHERE invoice_id=i.id AND status='executed'),0) - COALESCE((SELECT SUM(amount_cents) FROM nc_write_off_recoveries WHERE invoice_id=i.id),0))`
export const GOODWILL_APPLIED_SQL = `COALESCE((SELECT SUM(amount_cents) FROM nc_balance_entries WHERE kind='application' AND grant_id IS NOT NULL AND invoice_id=i.id),0)`
export const PROCESSOR_REVERSED_SQL = `COALESCE((SELECT SUM(amount_cents) FROM nc_processor_reversals WHERE invoice_id=i.id),0)`
/** A dispute or refund `object` of `account` after which a person opened the bill again. The bill then asks for that money
 * itself, so the record holds nothing back any more and no credit belongs to it. */
export const reopenedSql = (account: string, object: string) => `EXISTS(SELECT 1 FROM nc_processor_reversals z WHERE z.account_ref=${account} AND z.source_ref=${object})`
/** Reversal `r` stands for a refund the processor made. Whoever lists refunds beside reversals counts that money once. */
export const REFUND_REVERSAL_SQL = `EXISTS(SELECT 1 FROM nc_processor_objects o WHERE o.kind='refund' AND o.status NOT IN ('failed','canceled') AND o.account_ref=r.account_ref AND o.object_ref=r.source_ref)`
/** A dispute `o` that still holds what its bill may ask for: open, or lost and not yet opened again by a person. */
export const holdingDisputeSql =(o: string) => `${o}.kind IN ('dispute','ach_return') AND (${o}.status IN ('needs_response','under_review','warning_needs_response','warning_under_review')
  OR ${o}.status='lost' AND NOT (${o}.kind='dispute' AND ${reopenedSql(`${o}.account_ref`, `${o}.object_ref`)}))`
export const BALANCE_SQL =`(i.total_cents - COALESCE((SELECT SUM(COALESCE(applied_cents,amount_cents)) FROM nc_credit_notes WHERE invoice_id = i.id), 0) - COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id = i.id), 0) - COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0) - ${WRITE_OFF_NET_SQL} - ${GOODWILL_APPLIED_SQL} + ${PROCESSOR_REVERSED_SQL})`
/** A customer's own payment settled this invoice. A void, a write-off, a full credit or a zero total owes nothing either, but nobody paid it. */
export const PAID_SQL = `(${BALANCE_SQL}<=0 AND COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE invoice_id=i.id),0)>${PROCESSOR_REVERSED_SQL}
  AND NOT EXISTS(SELECT 1 FROM nc_write_offs WHERE invoice_id=i.id AND status='executed'))`
export const CARRIED_APPLICATION_SQL = `COALESCE((SELECT SUM(amount_cents) FROM nc_usage_credit_applications WHERE invoice_id=i.id),0)`
/** What of payment `p` is on no bill and was not sent back, and what of goodwill `g` is unused. */
export const PAYMENT_LEFT_SQL = `MAX(0,p.amount_cents-COALESCE((SELECT SUM(amount_cents) FROM nc_allocations WHERE payment_id=p.id),0)-COALESCE((SELECT SUM(amount_cents) FROM nc_balance_entries WHERE kind='return' AND payment_id=p.id),0))`
export const GOODWILL_LEFT_SQL = `(g.amount_cents-COALESCE((SELECT SUM(a.amount_cents) FROM nc_balance_entries a WHERE a.grant_id=g.id),0))`
/** What the customer has with the company and could still use on this invoice, in its currency: money received and not applied, and goodwill. A remittance awaiting review is not counted. */
export const HELD_CREDIT_SQL = `(COALESCE((SELECT SUM(${PAYMENT_LEFT_SQL}) FROM nc_payments p WHERE p.customer_id=i.customer_id AND p.currency=i.currency AND NOT EXISTS(SELECT 1 FROM nc_remittances r WHERE r.payment_id=p.id)),0)
  +COALESCE((SELECT SUM(${GOODWILL_LEFT_SQL}) FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=i.customer_id AND g.currency=i.currency),0))`
/** A person's word that a held payment or goodwill is not for one bill: a finished task under this ID. The ID names the unused
 * amount too, so money that arrives later, or an amount that changes, is asked about again. A bound number is a float. */
export const keptApartId = (invoice: string, source: string, cents: string) => `'held-apart:'||${invoice}||':'||${source}||':'||CAST(${cents} AS INTEGER)`
/** Open invoice `i` may already be paid: the company holds money of its customer that nobody has used on it or kept apart from
 * it. Until a person decides, nothing asks for payment of it. A remittance awaiting review is such money too. */
export const MONEY_HELD_SQL = `(${BALANCE_SQL}>0 AND (EXISTS(SELECT 1 FROM nc_payments p WHERE p.customer_id=i.customer_id AND p.currency=i.currency AND ${PAYMENT_LEFT_SQL}>0
    AND NOT EXISTS(SELECT 1 FROM nc_tasks d WHERE d.id=${keptApartId('i.id', 'p.id', PAYMENT_LEFT_SQL)}))
  OR EXISTS(SELECT 1 FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=i.customer_id AND g.currency=i.currency AND ${GOODWILL_LEFT_SQL}>0
    AND NOT EXISTS(SELECT 1 FROM nc_tasks d WHERE d.id=${keptApartId('i.id', 'g.id', GOODWILL_LEFT_SQL)}))))`
/** A row of nc_native_collections whose charge may have reached Stripe and has no answer yet. One that Stripe never received
 * holds no money, so the invoice may be paid another way or voided; sending it again takes this mark back first. */
export const CHARGE_SENT_SQL = `(status='claimed' OR status='uncertain' AND NOT(COALESCE(error_code,'')='native_payment_not_sent' AND payment_intent_ref IS NULL))`
/** When an invoice that owes nothing came to owe nothing: its last payment, credit or write-off. Null when there is none. */
export const SETTLED_AT_SQL = `(SELECT MAX(at) FROM (SELECT allocated_at AS at FROM nc_allocations WHERE invoice_id=?1
  UNION ALL SELECT issued_at FROM nc_credit_notes WHERE invoice_id=?1 UNION ALL SELECT applied_at FROM nc_usage_credit_applications WHERE invoice_id=?1
  UNION ALL SELECT created_at FROM nc_balance_entries WHERE invoice_id=?1 UNION ALL SELECT approved_at FROM nc_write_offs WHERE invoice_id=?1 AND status='executed'))`
