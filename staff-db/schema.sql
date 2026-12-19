-- Staff app tables (in the shared logins database: septic-permits, binding DB).
-- worker/staff.js creates these automatically the first time the Staff app or the portal is opened,
-- and adds users.access (per-login app access). Kept here for reference; safe to re-run.

CREATE TABLE IF NOT EXISTS staff_profiles (
  user_id INTEGER PRIMARY KEY,
  job_title TEXT, hire_date TEXT, phone TEXT,
  emergency_name TEXT, emergency_phone TEXT,
  crm_staff_id INTEGER, uattend_user_id INTEGER,
  office_notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS staff_timeoff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, kind TEXT NOT NULL,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL, part_day INTEGER NOT NULL DEFAULT 0, hours REAL,
  note TEXT, status TEXT NOT NULL DEFAULT 'Pending',
  decided_by TEXT, decided_at TEXT, decision_note TEXT,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS staff_timeoff_user ON staff_timeoff(user_id, start_date);

CREATE TABLE IF NOT EXISTS staff_discipline (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, incident_date TEXT NOT NULL, kind TEXT NOT NULL, area TEXT,
  summary TEXT NOT NULL, details TEXT, action_plan TEXT,
  visible INTEGER NOT NULL DEFAULT 1,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT,
  ack_at TEXT, ack_name TEXT, ack_comment TEXT);

CREATE INDEX IF NOT EXISTS staff_disc_user ON staff_discipline(user_id);

CREATE TABLE IF NOT EXISTS staff_training_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, category TEXT, description TEXT, renew_months INTEGER,
  active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE IF NOT EXISTS staff_training (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, item_id INTEGER, name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Trained',
  trained_on TEXT, trainer TEXT, expires_on TEXT, notes TEXT,
  emp_signed_at TEXT, emp_sig_name TEXT,
  signed_off_by TEXT, signed_off_at TEXT,
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS staff_training_user ON staff_training(user_id);

CREATE TABLE IF NOT EXISTS staff_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER,
  name TEXT NOT NULL, r2_key TEXT NOT NULL, mime TEXT, size INTEGER,
  pay_date TEXT, period_start TEXT, period_end TEXT, net_pay REAL, note TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  uploaded_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), viewed_at TEXT);

CREATE INDEX IF NOT EXISTS staff_files_user ON staff_files(user_id, kind);

-- ALTER TABLE users ADD COLUMN access TEXT;   -- run once if you create the tables by hand
