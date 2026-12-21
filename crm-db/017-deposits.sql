-- Deposit asked for on an estimate / invoice: a dollar amount or a percent of the total.
ALTER TABLE crm_jobs ADD COLUMN deposit_type TEXT;   -- amount | percent
ALTER TABLE crm_jobs ADD COLUMN deposit_value REAL;
