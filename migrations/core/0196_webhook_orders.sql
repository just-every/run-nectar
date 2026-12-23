-- An endpoint can take paid orders and refunds alone, for a tool that must not
-- see customers or invoices. Every endpoint registered so far keeps exactly
-- the events it had.
ALTER TABLE nc_webhook_endpoints ADD COLUMN orders INTEGER NOT NULL DEFAULT 0 CHECK(orders IN (0,1));
DROP TRIGGER nc_webhook_enqueue;
CREATE TRIGGER nc_webhook_enqueue AFTER INSERT ON nc_webhook_events BEGIN
 INSERT INTO nc_webhook_deliveries(id,endpoint_id,event_id,customer_id,next_at,deadline,updated_at)
 SELECT lower(hex(randomblob(16))),id,NEW.id,NEW.customer_id,NEW.created_at,NEW.created_at+259200000,NEW.created_at FROM nc_webhook_endpoints
 WHERE enabled=1 AND orders=(NEW.type IN ('order.paid','order.refunded'));
END;
