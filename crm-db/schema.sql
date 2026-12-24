-- Septic Specialists CRM (Cloudflare D1: septic-crm, binding CRM_DB)
-- Replaces ServiceM8. Every table that came from ServiceM8 keeps the ServiceM8 uuid (sm8_uuid)
-- and the original record (raw), so nothing is lost and a re-import updates instead of duplicating.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS crm_staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  email TEXT, mobile TEXT, job_title TEXT,
  color TEXT,                                   -- calendar colour
  user_id INTEGER,                              -- login (users table in septic-permits) for this person
  on_schedule INTEGER NOT NULL DEFAULT 1,       -- shows as a row on the dispatch board
  active INTEGER NOT NULL DEFAULT 1,
  raw TEXT
);

CREATE TABLE IF NOT EXISTS crm_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  color TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS crm_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  color TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

-- Queues = the pipeline columns (Waiting on permit, Waiting PPI, Waiting Final, ...)
CREATE TABLE IF NOT EXISTS crm_queues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  requires_assignment INTEGER NOT NULL DEFAULT 0,
  default_days INTEGER,
  sort INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS crm_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  raw TEXT
);

CREATE TABLE IF NOT EXISTS crm_customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  is_individual INTEGER NOT NULL DEFAULT 1,
  email TEXT, phone TEXT, mobile TEXT,
  address TEXT, billing_address TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  raw TEXT
);
CREATE INDEX IF NOT EXISTS crm_customers_name ON crm_customers(name);

CREATE TABLE IF NOT EXISTS crm_customer_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  customer_id INTEGER NOT NULL,
  first TEXT, last TEXT, email TEXT, phone TEXT, mobile TEXT,
  type TEXT, is_primary INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS crm_cc_customer ON crm_customer_contacts(customer_id);

CREATE TABLE IF NOT EXISTS crm_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_no INTEGER,                               -- same numbers as ServiceM8; new jobs continue the sequence
  sm8_uuid TEXT UNIQUE,
  customer_id INTEGER,
  status TEXT NOT NULL DEFAULT 'Quote',         -- Quote | Work Order | Completed | Unsuccessful
  category_id INTEGER,
  site_address TEXT, billing_address TEXT, lat REAL, lng REAL,
  description TEXT, work_done TEXT, po_number TEXT,
  queue_id INTEGER, queue_staff_id INTEGER, queue_until TEXT,
  job_date TEXT, quote_date TEXT, work_order_date TEXT, completion_date TEXT,
  total REAL, quote_sent INTEGER NOT NULL DEFAULT 0, invoice_sent INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  permit_id INTEGER,                            -- Permit Progress permit (septic-permits.permits.id)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  sm8_edit_date TEXT,
  raw TEXT
);
CREATE INDEX IF NOT EXISTS crm_jobs_status ON crm_jobs(status, active);
CREATE INDEX IF NOT EXISTS crm_jobs_queue ON crm_jobs(queue_id);
CREATE INDEX IF NOT EXISTS crm_jobs_customer ON crm_jobs(customer_id);
CREATE INDEX IF NOT EXISTS crm_jobs_no ON crm_jobs(job_no);

CREATE TABLE IF NOT EXISTS crm_job_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'JOB',             -- JOB | BILLING | PROPERTY MANAGER | ...
  first TEXT, last TEXT, email TEXT, phone TEXT, mobile TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS crm_jc_job ON crm_job_contacts(job_id);

CREATE TABLE IF NOT EXISTS crm_job_badges (
  job_id INTEGER NOT NULL,
  badge_id INTEGER NOT NULL,
  PRIMARY KEY (job_id, badge_id)
);

-- Schedule: one row per booked visit (start/end in Jacksonville local time, 'YYYY-MM-DD HH:MM:SS')
CREATE TABLE IF NOT EXISTS crm_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER NOT NULL,
  staff_id INTEGER,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  note TEXT,
  checked_in_at TEXT, checked_out_at TEXT,
  photo_reminded_at TEXT,                       -- "take site photos" text sent after check-in
  wx_forecast_for TEXT, wx_checkin_at TEXT,     -- weather notes in the diary (forecast for this start time / reading at check-in)
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_visits_day ON crm_visits(start_at);
CREATE INDEX IF NOT EXISTS crm_visits_job ON crm_visits(job_id);

CREATE TABLE IF NOT EXISTS crm_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER, customer_id INTEGER,
  body TEXT NOT NULL,
  author TEXT,
  kind TEXT NOT NULL DEFAULT 'note',            -- note | system | sm8
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_notes_job ON crm_notes(job_id);
CREATE INDEX IF NOT EXISTS crm_notes_customer ON crm_notes(customer_id);

CREATE TABLE IF NOT EXISTS crm_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,                         -- ServiceM8 attachment (copied on first open, or by the full file copy)
  job_id INTEGER, customer_id INTEGER,
  name TEXT NOT NULL,
  r2_key TEXT,                                  -- null until the ServiceM8 copy is pulled in
  mime TEXT, size INTEGER,
  uploaded_by TEXT,
  tag TEXT,                                     -- job camera tag (Septic tank, Well, Person…)
  deleted_at TEXT, deleted_by TEXT,             -- deleted from the diary (kept in storage)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_files_job ON crm_files(job_id);

-- Import / sync bookkeeping (cursor per resource, last sync time, cutover switch)
CREATE TABLE IF NOT EXISTS crm_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
