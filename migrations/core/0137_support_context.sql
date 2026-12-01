-- Existing agent and pipeline credentials retain their installation-wide scopes.
ALTER TABLE nc_agent_keys ADD COLUMN support_customer_id TEXT REFERENCES nc_customers(id) ON DELETE SET NULL;
