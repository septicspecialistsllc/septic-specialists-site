-- Permits that arrive by email: one row per email, one per attachment looked at.
CREATE TABLE IF NOT EXISTS crm_permit_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id TEXT NOT NULL UNIQUE,          -- the email's own Message-ID, so the same email in two mailboxes counts once
  mailbox TEXT, from_addr TEXT, people TEXT, subject TEXT, body TEXT, sent_at TEXT,
  status TEXT NOT NULL DEFAULT 'new',   -- new | working | done | review | error
  tries INTEGER NOT NULL DEFAULT 0, note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_pm_status ON crm_permit_mail(status, id);
CREATE TABLE IF NOT EXISTS crm_permit_mail_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mail_id INTEGER NOT NULL, name TEXT, r2_key TEXT, size INTEGER, sha TEXT,
  status TEXT NOT NULL DEFAULT 'new',   -- new | made | attached | known | skipped | review | error
  fields TEXT, plan TEXT, job_id INTEGER, customer_id INTEGER, new_customer INTEGER NOT NULL DEFAULT 0, note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_pmf_mail ON crm_permit_mail_files(mail_id);
CREATE INDEX IF NOT EXISTS crm_pmf_sha ON crm_permit_mail_files(sha);
