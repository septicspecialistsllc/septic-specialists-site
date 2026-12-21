-- Estimate approved and signed online by the customer.
ALTER TABLE crm_jobs ADD COLUMN approved_at TEXT;
ALTER TABLE crm_jobs ADD COLUMN approved_name TEXT;
ALTER TABLE crm_jobs ADD COLUMN approved_sig_key TEXT;
ALTER TABLE crm_jobs ADD COLUMN approved_ip TEXT;
ALTER TABLE crm_jobs ADD COLUMN approved_total REAL;
