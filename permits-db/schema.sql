-- Septic Specialists permit tracker (Cloudflare D1: septic-permits)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',          -- admin | staff | inspector
  inspector_id INTEGER,                         -- for role=inspector
  pw_hash TEXT, pw_salt TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inspectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Private',         -- Private | DOH
  email TEXT, phone TEXT, county TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS permits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_no TEXT, address TEXT, job_no TEXT, county TEXT,
  system_type TEXT, status TEXT, inspection_stage TEXT, inspector_type TEXT,
  inspector_id INTEGER,
  customer_name TEXT, customer_phone TEXT, customer_email TEXT,
  permit_date TEXT,
  sm8_job_uuid TEXT,                            -- ServiceM8 job this permit came from
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS permits_status ON permits(status);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  author TEXT,
  kind TEXT NOT NULL DEFAULT 'note',            -- note | system | legacy
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS notes_permit ON notes(permit_id);
CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                           -- 1st | 2nd / Cover-up | Final | Re-inspection | Soils | Other
  inspector_id INTEGER,
  status TEXT NOT NULL DEFAULT 'Requested',     -- Requested | Scheduled | Passed | Failed | Cancelled
  preferred_date TEXT, scheduled_date TEXT, result_date TEXT,
  request_notes TEXT, result_notes TEXT,
  requested_by TEXT,
  email_to TEXT, email_status TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS insp_permit ON inspections(permit_id);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  permit_id INTEGER NOT NULL,
  inspection_id INTEGER,
  category TEXT NOT NULL,                       -- permit | inspection | soils | operating_agreement | final | other
  name TEXT NOT NULL,
  r2_key TEXT, external_url TEXT,
  mime TEXT, size INTEGER,
  uploaded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS docs_permit ON documents(permit_id);
-- Permits an inspector login has archived for themselves (doesn't affect the office's list).
CREATE TABLE IF NOT EXISTS user_archived (
  user_id INTEGER NOT NULL,
  permit_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, permit_id)
);
