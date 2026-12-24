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
/** Whose money may pay a bill: the customer it names, the one that pays it, and for a consolidated bill the branches it covers. An
 * issued bill keeps the payer it was issued with; a draft has the one of today. The money of an erased customer pays no other's bill. */
const partiesSql = (invoice: string, customer: string) => `SELECT ${customer}
    UNION ALL SELECT c.id FROM nc_customers c WHERE c.erased_at IS NULL AND c.id=COALESCE((SELECT payer_id FROM nc_invoice_payers WHERE invoice_id=${invoice}),
      CASE WHEN (SELECT status FROM nc_invoices WHERE id=${invoice}) IS NOT 'issued' THEN (SELECT parent_id FROM nc_customer_hierarchies WHERE customer_id=${customer} AND billing_mode='separate') END)
    UNION ALL SELECT c.id FROM nc_hierarchy_sources h JOIN nc_customers c ON c.id=h.customer_id WHERE h.invoice_id=${invoice} AND c.erased_at IS NULL`
/** The finished task under which a person said that no bill waits for an uploaded transfer advice. */
export const setAsideId = (receipt: string) => `'remittance-set-aside:'||${receipt}`
/** What is not recorded as received here yet: an uploaded advice nobody confirmed, a transfer in the customer's Stripe cash
 * balance, and one that Stripe was asked to put on this bill without a clear answer. None of it lowers a balance. */
export const PENDING_KINDS = ['staged', 'processor', 'applying']
/** Money that may already pay one bill, a row for each source, whether or not a person decided about it. Only a payment or goodwill
 * of the bill's own customer can be used on it as it stands. An advice for nobody known counts once it names the bill's number, and
 * what an advice puts on other bills is not counted here. */
export const billMoneySql = (invoice: string, customer: string, currency: string, number: string) => `SELECT p.id,CASE WHEN EXISTS(SELECT 1 FROM nc_remittances r WHERE r.payment_id=p.id) THEN 'remittance' ELSE 'payment' END AS kind,p.customer_id,p.received_on,p.reference,${PAYMENT_LEFT_SQL} AS cents
    FROM nc_payments p WHERE p.customer_id IN (${partiesSql(invoice, customer)}) AND p.currency=${currency}
  UNION ALL SELECT g.id,'goodwill',g.customer_id,NULL,NULL,${GOODWILL_LEFT_SQL} FROM nc_balance_entries g WHERE g.kind='goodwill' AND g.customer_id=${customer} AND g.currency=${currency}
  UNION ALL SELECT r.id,'staged',r.customer_id,r.received_on,json_extract(r.source_json,'$.receiptId'),r.amount_cents-COALESCE((SELECT SUM(json_extract(l.value,'$.amountCents')) FROM json_each(r.source_json,'$.lines') l JOIN nc_invoices n ON n.number=json_extract(l.value,'$.invoiceReference') WHERE n.id IS NOT ${invoice}),0)
    FROM nc_remittances r WHERE r.payment_id IS NULL AND r.status='staged' AND r.currency=${currency}
    AND (r.customer_id IN (${partiesSql(invoice, customer)}) OR r.customer_id IS NULL AND EXISTS(SELECT 1 FROM json_each(r.source_json,'$.lines') l WHERE json_extract(l.value,'$.invoiceReference')=${number}))
    AND NOT EXISTS(SELECT 1 FROM nc_tasks d WHERE d.id=${setAsideId('r.id')})
  UNION ALL SELECT u.id,'processor',u.customer_id,date(u.occurred_at/1000,'unixepoch'),u.reference,u.amount_cents FROM nc_processor_cash_unmatched u WHERE u.amount_cents>0 AND upper(u.currency)=${currency} AND u.customer_id IN (${partiesSql(invoice, customer)})
  UNION ALL SELECT a.id,'applying',a.customer_id,date(a.claimed_at/1000,'unixepoch'),a.transfer_ref,a.amount_cents FROM nc_processor_cash_applications a WHERE a.invoice_id=${invoice} AND a.status='uncertain'
    AND NOT EXISTS(SELECT 1 FROM nc_processor_cash_unmatched u WHERE u.account_ref=a.account_ref AND u.transfer_ref=a.transfer_ref AND u.amount_cents>0)`
/** Open invoice `i` may already be paid: money waits that nobody has used on it or kept apart from it. Until a person decides,
 * nothing asks for payment of it. */
export const MONEY_HELD_SQL = `(${BALANCE_SQL}>0 AND EXISTS(SELECT 1 FROM (${billMoneySql('i.id', 'i.customer_id', 'i.currency', 'i.number')}) m WHERE m.cents>0
    AND NOT EXISTS(SELECT 1 FROM nc_tasks d WHERE d.id=${keptApartId('i.id', 'm.id', 'm.cents')})))`
/** A row of nc_native_collections whose charge may have reached Stripe and has no answer yet. One that Stripe never received
 * holds no money, so the invoice may be paid another way or voided; sending it again takes this mark back first. */
export const CHARGE_SENT_SQL = `(status='claimed' OR status='uncertain' AND NOT(COALESCE(error_code,'')='native_payment_not_sent' AND payment_intent_ref IS NULL))`
/** When an invoice that owes nothing came to owe nothing: its last payment, credit or write-off. Null when there is none. */
export const SETTLED_AT_SQL = `(SELECT MAX(at) FROM (SELECT allocated_at AS at FROM nc_allocations WHERE invoice_id=?1
  UNION ALL SELECT issued_at FROM nc_credit_notes WHERE invoice_id=?1 UNION ALL SELECT applied_at FROM nc_usage_credit_applications WHERE invoice_id=?1
  UNION ALL SELECT created_at FROM nc_balance_entries WHERE invoice_id=?1 UNION ALL SELECT approved_at FROM nc_write_offs WHERE invoice_id=?1 AND status='executed'))`
