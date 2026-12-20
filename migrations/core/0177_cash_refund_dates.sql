-- A date alone is never evidence of a refund. Use the same eligibility
-- rules for the initial choice and for the live consistency / source checks.
-- An attributed payout can prove a debit before a refund event arrives.
-- Pending balance availability is separate from the refund's own status.
CREATE INDEX nc_processor_refund_source ON nc_processor_transactions(account_ref,source_ref) WHERE type='refund';
CREATE VIEW nc_processor_refund_debits AS
  SELECT t.*
  FROM nc_processor_transactions t
  LEFT JOIN nc_processor_objects o ON o.account_ref=t.account_ref AND o.object_ref=t.source_ref
  WHERE t.type='refund' AND t.amount_cents<0 AND t.customer_id IS NOT NULL AND t.source_ref<>''
    AND ((o.kind='refund' AND o.status='succeeded' AND o.customer_id=t.customer_id
      AND o.amount_cents=-t.amount_cents AND o.currency=t.currency)
      OR (o.object_ref IS NULL AND t.payout_ref IS NOT NULL));

CREATE INDEX nc_refund_collection_payment ON nc_native_collections(payment_id) WHERE status='collected';
CREATE VIEW nc_original_method_refunds AS
  SELECT r.id AS native_id, NULL AS transaction_id, r.refund_ref, r.customer_id,
    COALESCE(n.account_ref,json_extract(r.proof_json,'$.accountRef')) AS account_ref,
    r.amount_cents AS amount, p.currency, r.completed_at AS at, 2 AS priority,
    r.payment_id,r.invoice_id,NULL AS refunded_on
  FROM nc_invoice_refunds r JOIN nc_payments p ON p.id=r.payment_id
  LEFT JOIN nc_native_collections n ON n.payment_id=r.payment_id AND n.status='collected'
  WHERE r.status='completed' AND r.destination='original'
  UNION ALL
  SELECT r.id,NULL,r.refund_ref,r.customer_id,COALESCE(n.account_ref,json_extract(r.proof_json,'$.accountRef')),
    r.amount_cents,p.currency,c.issued_at,1,r.payment_id,r.purchase_invoice_id,r.refunded_on
  FROM nc_prepaid_refunds r JOIN nc_payments p ON p.id=r.payment_id JOIN nc_credit_notes c ON c.id=r.credit_id
  LEFT JOIN nc_native_collections n ON n.payment_id=r.payment_id AND n.status='collected'
  WHERE r.status='refunded';

CREATE VIEW nc_cash_refund_evidence AS
  SELECT * FROM nc_original_method_refunds
  UNION ALL
  SELECT r.id,NULL,r.refund_ref,r.customer_id,r.account_ref,r.amount_cents,upper(r.currency),r.completed_at,1,NULL,NULL,NULL
  FROM nc_processor_cash_returns r WHERE r.status='succeeded' AND r.refund_ref IS NOT NULL
  UNION ALL
  SELECT NULL,t.id,t.source_ref,t.customer_id,t.account_ref,-t.amount_cents,upper(t.currency),t.occurred_at,3,
    t.payment_id,t.invoice_id,NULL
  FROM nc_processor_refund_debits t;

-- Only the first verified source chooses the collections instant. These
-- facts follow the processor evidence through restore and statutory purge.
CREATE TABLE nc_processor_refund_dates(
  account_ref TEXT NOT NULL,
  refund_ref TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  effective_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('native','processor')),
  legacy_other_at INTEGER,
  PRIMARY KEY(account_ref,refund_ref)
);
CREATE TRIGGER nc_processor_refund_dates_immutable BEFORE UPDATE ON nc_processor_refund_dates
WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_processor_refund_dates_keep BEFORE DELETE ON nc_processor_refund_dates
WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context)
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;

-- Snapshot retained evidence without touching the queue. A dated 0176
-- pending body can distinguish two days. Otherwise retain the existing
-- signed selection (native first when both are already present). A settled
-- 0176 row has discarded its body and both paths used the same local name.
-- Even a frozen day cannot distinguish two instants on that day. Keep
-- both possibilities at upgrade only, before a retry can clear the body.
INSERT INTO nc_processor_refund_dates(account_ref,refund_ref,customer_id,effective_at,source,legacy_other_at)
WITH retained AS (
  SELECT e.*,p.http_status,p.pending_body IS NOT NULL AS frozen,json_extract(p.pending_body,'$.source_day') AS frozen_day
  FROM nc_cash_refund_evidence e LEFT JOIN nc_company_number_reports p
    ON p.source='refund:'||json_array(e.account_ref,e.refund_ref)
  WHERE e.account_ref<>'' AND e.refund_ref<>'' AND e.at IS NOT NULL
), ranked AS (
  SELECT *,row_number() OVER (identity ORDER BY
      date(at/1000,'unixepoch') IS frozen_day DESC,priority,at,native_id,transaction_id) AS choice,
    min(at) FILTER (WHERE transaction_id IS NOT NULL) OVER identity AS debit_at
  FROM retained WINDOW identity AS (PARTITION BY account_ref,refund_ref)
)
SELECT account_ref,refund_ref,customer_id,at,iif(native_id IS NULL,'processor','native'),
  CASE WHEN native_id IS NOT NULL AND at<>debit_at AND (http_status IN (200,201) OR frozen)
    AND (frozen_day IS NULL OR date(debit_at/1000,'unixepoch')=frozen_day) THEN debit_at END
FROM ranked WHERE choice=1;

-- The audit is appended after the financial writes in the same D1 batch.
-- Use it as the commit boundary, never as the source of a cash timestamp.
-- This also covers completions by a rolled-back Worker on the retained DB.
CREATE TRIGGER nc_native_refund_date AFTER INSERT ON nc_audit
WHEN NEW.action IN ('invoice.refund.complete','prepaid.refund.complete')
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN
  INSERT INTO nc_processor_refund_dates(account_ref,refund_ref,customer_id,effective_at,source)
    SELECT account_ref,refund_ref,customer_id,at,'native' FROM nc_original_method_refunds
    WHERE native_id=NEW.subject AND account_ref<>'' AND refund_ref<>'' AND at IS NOT NULL
    ON CONFLICT(account_ref,refund_ref) DO NOTHING;
END;

-- Approved returns of unapplied cash can succeed via either a direct
-- observation or a processor event. Both update the same return.
CREATE TRIGGER nc_cash_return_date AFTER UPDATE OF status ON nc_processor_cash_returns
WHEN NEW.status='succeeded' AND NEW.refund_ref IS NOT NULL AND NEW.completed_at IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN
  INSERT INTO nc_processor_refund_dates(account_ref,refund_ref,customer_id,effective_at,source)
    VALUES(NEW.account_ref,NEW.refund_ref,NEW.customer_id,NEW.completed_at,'native')
    ON CONFLICT(account_ref,refund_ref) DO NOTHING;
END;

-- The event and all of its attributed transactions and objects are now
-- present, including on a successful retry of a previously failed intake.
CREATE TRIGGER nc_processor_refund_date AFTER INSERT ON nc_audit
WHEN NEW.action='processor.event.apply'
  AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
BEGIN
  INSERT INTO nc_processor_refund_dates(account_ref,refund_ref,customer_id,effective_at,source)
    SELECT account_ref,source_ref,customer_id,occurred_at,'processor' FROM (
      SELECT t.* FROM nc_processor_events i JOIN nc_processor_refund_debits t
        ON t.account_ref=i.account_ref AND t.source_ref=i.object_ref
      WHERE i.id=NEW.subject AND i.status='applied' AND i.event_type IN ('refund.created','refund.updated')
      UNION ALL
      SELECT t.* FROM nc_processor_events i JOIN nc_processor_refund_debits t ON t.account_ref=i.account_ref
      WHERE i.id=NEW.subject AND i.status='applied' AND (i.event_type='charge.refunded' OR i.event_type LIKE 'payout.%')
        AND iif(i.event_type='charge.refunded', t.customer_id=i.customer_id, t.payout_ref=i.object_ref)
    ) WHERE true ORDER BY occurred_at,id
    ON CONFLICT(account_ref,refund_ref) DO NOTHING;
END;
