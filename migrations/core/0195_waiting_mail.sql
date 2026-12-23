-- At its sending limit the Business relay names a time to try again. Mail it put off waits in its own record until then,
-- so nothing is lost and nothing goes twice. Only adds a time to four records and one step, back to waiting, to two of
-- them. A version without this file never sees that step.
ALTER TABLE nc_cadence_deliveries ADD COLUMN retry_at INTEGER;
ALTER TABLE nc_renewal_notices ADD COLUMN retry_at INTEGER;
ALTER TABLE nc_prepaid_refund_mail ADD COLUMN retry_at INTEGER;
ALTER TABLE nc_draft_correction_mail ADD COLUMN retry_at INTEGER;

DROP TRIGGER nc_prepaid_refund_mail_content;
CREATE TRIGGER nc_prepaid_refund_mail_content BEFORE UPDATE ON nc_prepaid_refund_mail WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context) AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1) AND (
 OLD.refund_id IS NOT NEW.refund_id OR OLD.customer_id IS NOT NEW.customer_id OR OLD.kind IS NOT NEW.kind OR OLD.source IS NOT NEW.source OR OLD.templates_json IS NOT NEW.templates_json OR OLD.created_at IS NOT NEW.created_at OR
 NOT(OLD.status='pending' AND NEW.status IN ('sending','off','processor','failed') OR OLD.status='sending' AND NEW.status IN ('accepted','failed','uncertain','suppressed')
  OR OLD.status='sending' AND NEW.status='pending' AND NEW.retry_at IS NOT NULL AND NEW.provider_ref IS NULL) OR
 OLD.status='sending' AND (OLD.recipient IS NOT NEW.recipient OR OLD.mail_subject IS NOT NEW.mail_subject OR OLD.mail_body IS NOT NEW.mail_body OR OLD.language IS NOT NEW.language)
) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;

DROP TRIGGER nc_draft_correction_mail_outcome;
CREATE TRIGGER nc_draft_correction_mail_outcome BEFORE UPDATE ON nc_draft_correction_mail
 WHEN (NOT ((OLD.status='pending' AND NEW.status='sending' AND NEW.provider_ref IS NULL AND NEW.outcome_code IS NULL
   AND EXISTS(SELECT 1 FROM nc_proposals WHERE id=NEW.proposal_id AND status='approved'))
 OR (OLD.status='sending' AND NEW.status IN ('accepted','failed','rejected','uncertain','suppressed'))
 OR (OLD.status='sending' AND NEW.status='pending' AND NEW.retry_at IS NOT NULL AND NEW.provider_ref IS NULL AND NEW.outcome_code IS NULL))) AND NOT EXISTS(SELECT 1 FROM nc_privacy_context) BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
