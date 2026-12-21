-- Payment reminders (calls, texts, emails) for customers with unpaid invoices. Run once on septic-crm.
ALTER TABLE crm_customers ADD COLUMN collect_on INTEGER NOT NULL DEFAULT 0;     -- ticked: on the reminder list
ALTER TABLE crm_customers ADD COLUMN collect_every INTEGER NOT NULL DEFAULT 7;  -- days between reminders
ALTER TABLE crm_customers ADD COLUMN collect_call INTEGER NOT NULL DEFAULT 1;
ALTER TABLE crm_customers ADD COLUMN collect_text INTEGER NOT NULL DEFAULT 1;
ALTER TABLE crm_customers ADD COLUMN collect_email INTEGER NOT NULL DEFAULT 1;
ALTER TABLE crm_customers ADD COLUMN collect_last TEXT;                         -- UTC time of the last reminder round
ALTER TABLE crm_customers ADD COLUMN collect_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crm_customers ADD COLUMN collect_stop_calls INTEGER NOT NULL DEFAULT 0;  -- customer pressed 9
ALTER TABLE crm_customers ADD COLUMN collect_stop_texts INTEGER NOT NULL DEFAULT 0;  -- customer replied STOP
ALTER TABLE crm_customers ADD COLUMN statement_token TEXT;                      -- link to their "what you owe" page
CREATE TABLE IF NOT EXISTS crm_collect_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  customer_id INTEGER NOT NULL,
  channel TEXT NOT NULL,          -- call | text | email
  to_addr TEXT,
  owed REAL,
  ok INTEGER NOT NULL DEFAULT 1,
  result TEXT,                    -- sent / answered / voicemail / no-answer / pressed 1 / pressed 9 / error text
  ext_id TEXT,                    -- Twilio Call/Message SID
  by TEXT                         -- "Automatic" or the staff member who pressed Send now
);
CREATE INDEX IF NOT EXISTS crm_collect_log_cust ON crm_collect_log(customer_id, at);
CREATE INDEX IF NOT EXISTS crm_collect_log_ext ON crm_collect_log(ext_id);
