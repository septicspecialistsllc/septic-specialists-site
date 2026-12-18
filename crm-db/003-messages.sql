-- Job texts and emails (from ServiceM8's history, and ones sent from the CRM). Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER NOT NULL,
  channel TEXT NOT NULL,                        -- sms | email
  direction TEXT NOT NULL,                      -- out | in
  to_addr TEXT, from_addr TEXT, cc TEXT,
  subject TEXT,
  body TEXT,
  sent_by TEXT,                                 -- staff name
  via TEXT,                                     -- servicem8 | crm | phone
  opened_at TEXT,                               -- emails: first opened (UTC)
  bounced INTEGER NOT NULL DEFAULT 0,
  attachments TEXT,                             -- JSON list of file names
  sent_at TEXT NOT NULL                         -- UTC 'YYYY-MM-DD HH:MM:SS'
);
CREATE INDEX IF NOT EXISTS crm_messages_job ON crm_messages(job_id, sent_at);
