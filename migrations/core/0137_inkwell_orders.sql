-- The proposal owns the executed bytes. This attachment binds that immutable
-- source to the customer and makes a completed envelope unique per installation.
CREATE TABLE nc_inkwell_orders (
  proposal_id TEXT PRIMARY KEY REFERENCES nc_proposals(id),
  customer_id TEXT NOT NULL REFERENCES nc_customers(id),
  envelope_ref TEXT NOT NULL UNIQUE,
  event_hash TEXT NOT NULL
);
CREATE INDEX nc_inkwell_customer ON nc_inkwell_orders(customer_id);
