-- Voided truck receipts (kept for the record, left out of load counts). Run once on septic-crm.
ALTER TABLE crm_receipts ADD COLUMN voided_at TEXT;
ALTER TABLE crm_receipts ADD COLUMN void_reason TEXT;
