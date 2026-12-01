-- USE-005: one customer alert per raw meter and one crossing per saved limit.
-- The observed clock is supplied only by ordinary API and CSV ingestion.
ALTER TABLE nc_usage_batches ADD COLUMN alert_observed_at INTEGER;

CREATE TABLE nc_usage_alerts (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 meter_id TEXT NOT NULL REFERENCES nc_meters(id),
 revision TEXT NOT NULL,
 limit_micros TEXT NOT NULL,
 used_micros TEXT NOT NULL DEFAULT '0',
 UNIQUE(customer_id,meter_id)
);
CREATE TABLE nc_usage_alert_crossings (
 id TEXT PRIMARY KEY,
 alert_id TEXT NOT NULL REFERENCES nc_usage_alerts(id),
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 limit_micros TEXT NOT NULL,
 used_micros TEXT NOT NULL,
 crossed_at INTEGER NOT NULL
);
CREATE INDEX nc_usage_alert_history ON nc_usage_alert_crossings(alert_id,crossed_at);
CREATE INDEX nc_usage_alert_recent ON nc_usage_alert_crossings(crossed_at);
CREATE TABLE nc_usage_alert_mail (
 id TEXT PRIMARY KEY REFERENCES nc_usage_alert_crossings(id),
 customer_id TEXT NOT NULL REFERENCES nc_customers(id),
 recipient TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','accepted','suppressed','failed','uncertain')),
 provider_ref TEXT,
 updated_at INTEGER NOT NULL
);
CREATE INDEX nc_usage_alert_mail_due ON nc_usage_alert_mail(status,updated_at);

CREATE TRIGGER nc_usage_alert_count AFTER INSERT ON nc_usage_events
 WHEN NEW.status='active'
 AND EXISTS(SELECT 1 FROM nc_usage_batches WHERE id=NEW.batch_id AND alert_observed_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 AND EXISTS(SELECT 1 FROM nc_usage_alerts a JOIN nc_customers c ON c.id=a.customer_id
   WHERE a.customer_id=NEW.customer_id AND a.meter_id=NEW.meter_id
   AND CAST(a.used_micros AS INTEGER)<CAST(a.limit_micros AS INTEGER)
   AND c.status='active' AND c.erased_at IS NULL)
 BEGIN
 -- Ingestion stores canonical six-place-or-shorter decimal text. Count exact
 -- integer millionths, retaining the first total at or above the limit.
 -- The old total is below the limit, so the sum of two input-sized values fits.
 UPDATE nc_usage_alerts SET used_micros=CAST(CAST(used_micros AS INTEGER)
   + CAST(NEW.quantity AS INTEGER)*1000000
   + CAST(substr(substr(NEW.quantity,instr(NEW.quantity,'.')+1)||'000000',1,6) AS INTEGER) AS TEXT)
 WHERE customer_id=NEW.customer_id AND meter_id=NEW.meter_id;

 INSERT INTO nc_usage_alert_crossings(id,alert_id,customer_id,limit_micros,used_micros,crossed_at)
 SELECT a.revision,a.id,a.customer_id,a.limit_micros,a.used_micros,b.alert_observed_at
 FROM nc_usage_alerts a JOIN nc_usage_batches b ON b.id=NEW.batch_id
 WHERE a.customer_id=NEW.customer_id AND a.meter_id=NEW.meter_id
 AND CAST(a.used_micros AS INTEGER)>=CAST(a.limit_micros AS INTEGER);
 END;

CREATE TRIGGER nc_usage_alert_enqueue AFTER INSERT ON nc_usage_alert_crossings
 WHEN NOT EXISTS(SELECT 1 FROM rer_portability_state WHERE id=1 AND applying=1)
 BEGIN
 INSERT INTO nc_usage_alert_mail(id,customer_id,recipient,updated_at)
 SELECT NEW.id,c.id,c.billing_email,NEW.crossed_at FROM nc_customers c
 WHERE c.id=NEW.customer_id AND c.billing_email<>'';

 INSERT INTO nc_webhook_events(id,type,customer_id,subject,payload_json,created_at)
 SELECT NEW.id,'usage.threshold_crossed',NEW.customer_id,NEW.alert_id,
   json_object('type','usage.threshold_crossed',
     'data',json_object('kind','customer_usage_alert','customer_id',NEW.customer_id,'alert_id',NEW.alert_id,
       'meter',m.code,'threshold',printf('%lld.%06lld',CAST(NEW.limit_micros AS INTEGER)/1000000,CAST(NEW.limit_micros AS INTEGER)%1000000),
       'used',printf('%lld.%06lld',CAST(NEW.used_micros AS INTEGER)/1000000,CAST(NEW.used_micros AS INTEGER)%1000000)),
     'metadata',json_array(json_object('kind','customer','id',NEW.customer_id,
       'metadata',json(COALESCE((SELECT metadata_json FROM nc_metadata_revisions
         WHERE kind='customer' AND record_id=NEW.customer_id ORDER BY revision DESC LIMIT 1),'{}'))))),
   NEW.crossed_at
 FROM nc_usage_alerts a JOIN nc_meters m ON m.id=a.meter_id WHERE a.id=NEW.alert_id;
 END;

CREATE TRIGGER nc_usage_alert_privacy_insert AFTER INSERT ON nc_usage_alerts
 BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_usage_alert_privacy_update AFTER UPDATE OF revision ON nc_usage_alerts
 BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
CREATE TRIGGER nc_usage_alert_mail_privacy_update AFTER UPDATE ON nc_usage_alert_mail
 BEGIN UPDATE nc_privacy_generation SET value=value+1 WHERE id=1; END;
