-- Online payments (Stripe) and QuickBooks Online sync. Run once on septic-crm.
ALTER TABLE crm_payments ADD COLUMN stripe_id TEXT;        -- Stripe PaymentIntent id (pi_…); stops a payment being recorded twice
ALTER TABLE crm_payments ADD COLUMN qbo_id TEXT;           -- QuickBooks Payment Id once sent
ALTER TABLE crm_payments ADD COLUMN qbo_error TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS crm_payments_stripe ON crm_payments(stripe_id);
ALTER TABLE crm_jobs ADD COLUMN qbo_invoice_id TEXT;       -- QuickBooks Invoice Id
ALTER TABLE crm_jobs ADD COLUMN qbo_synced_total REAL;     -- total when last sent (resend when it changes)
ALTER TABLE crm_jobs ADD COLUMN qbo_synced_at TEXT;
ALTER TABLE crm_jobs ADD COLUMN qbo_error TEXT;
ALTER TABLE crm_customers ADD COLUMN qbo_id TEXT;          -- QuickBooks Customer Id
CREATE TABLE IF NOT EXISTS crm_qbo_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,                                      -- invoice | payment | customer | connect | delete
  job_id INTEGER,
  ok INTEGER NOT NULL DEFAULT 1,
  message TEXT
);
