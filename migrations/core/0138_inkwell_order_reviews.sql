-- setup.resolve appends a proposal. Keep the original delivery identity while
-- pointing the customer at the revision awaiting a human decision.
ALTER TABLE nc_inkwell_orders ADD COLUMN review_id TEXT REFERENCES nc_proposals(id);
