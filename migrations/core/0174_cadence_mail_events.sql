-- Pin the transport at claim. Older submissions have no verified provider.
ALTER TABLE nc_cadence_deliveries ADD COLUMN mail_provider TEXT;
CREATE UNIQUE INDEX nc_cadence_resend_reference ON nc_cadence_deliveries(provider_ref)
  WHERE mail_provider='resend' AND provider_ref IS NOT NULL;
CREATE INDEX nc_cadence_resend_sending ON nc_cadence_deliveries(recipient,claimed_at)
  WHERE mail_provider='resend' AND status='sending';

-- Terminal submissions stay immutable. A later bounce and a delivery can both
-- be true, independently of callback order. Keep no extra copy of the address.
CREATE TABLE nc_cadence_mail_events (
  delivery_id TEXT NOT NULL REFERENCES nc_cadence_deliveries(id),
  event TEXT NOT NULL CHECK(event IN ('email.delivered','email.bounced')),
  occurred_at INTEGER NOT NULL,
  task_id TEXT UNIQUE REFERENCES nc_tasks(id),
  PRIMARY KEY(delivery_id,event),
  CHECK((event='email.bounced') = (task_id IS NOT NULL))
);
CREATE TRIGGER nc_cadence_mail_event_fixed BEFORE UPDATE ON nc_cadence_mail_events
  WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
  BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_cadence_mail_event_keep BEFORE DELETE ON nc_cadence_mail_events
  WHEN NOT EXISTS(SELECT 1 FROM nc_privacy_context)
    AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
  BEGIN SELECT RAISE(ABORT,'nectar_immutable'); END;
CREATE TRIGGER nc_cadence_mail_event_erase AFTER UPDATE OF status ON nc_cadence_deliveries
  WHEN NEW.status='superseded' AND EXISTS(SELECT 1 FROM nc_privacy_context)
  BEGIN DELETE FROM nc_cadence_mail_events WHERE delivery_id=NEW.id; END;
CREATE TRIGGER nc_cadence_mail_event_generation AFTER INSERT ON nc_cadence_mail_events
  BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
