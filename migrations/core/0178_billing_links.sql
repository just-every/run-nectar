-- Installation-local permission to resolve one signed Business person to one
-- existing operator and Nectar membership. Every new assignment has a new id.
CREATE TABLE nc_billing_links (
  id TEXT PRIMARY KEY,
  business TEXT NOT NULL,
  person_id TEXT NOT NULL UNIQUE,
  invite INTEGER NOT NULL,
  operator_id TEXT NOT NULL UNIQUE,
  operator_version INTEGER NOT NULL,
  member_id TEXT NOT NULL UNIQUE
);

-- Keep the stale-form check independent of billing history size.
CREATE INDEX nc_billing_link_changes ON nc_audit(seq)
WHERE action IN ('billing.link','billing.unlink');

-- Remove only Nectar authority in the same transaction as roster withdrawal.
-- A later re-listing, even with the same address, cannot restore the link.
-- Stop retains the mapping for signed policy adoption, never for admission.
CREATE TRIGGER nc_billing_roster AFTER UPDATE OF document ON bs_settings
WHEN NEW.stopped=0
BEGIN
  DELETE FROM nc_billing_links WHERE NOT EXISTS (
    SELECT 1 FROM json_each(NEW.document,'$.team') p
    JOIN oa_operators o ON o.id=nc_billing_links.operator_id
    WHERE json_extract(NEW.document,'$.business')=nc_billing_links.business
      AND json_extract(NEW.document,'$.owner_id')=NEW.owner_id
      AND json_extract(NEW.document,'$.iss')=json_extract(OLD.document,'$.iss')
      AND json_extract(NEW.document,'$.sub')=json_extract(OLD.document,'$.sub')
      AND json_extract(NEW.document,'$.aud')=json_extract(OLD.document,'$.aud')
      AND json_extract(p.value,'$.id')=nc_billing_links.person_id
      AND json_extract(p.value,'$.invite')=nc_billing_links.invite
      AND json_extract(p.value,'$.email')=lower(o.email)
  );
END;

CREATE TRIGGER nc_billing_end AFTER UPDATE OF status ON nc_members
WHEN NEW.status='ended'
BEGIN
  DELETE FROM nc_billing_links WHERE member_id=NEW.id;
END;
