-- Invoicing: price list (materials), tax rates, job line items, payments. Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_tax_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  rate REAL NOT NULL DEFAULT 0,                 -- percent, e.g. 7.5
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS crm_materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  name TEXT NOT NULL,
  item_number TEXT,
  description TEXT,
  price REAL NOT NULL DEFAULT 0,                -- sell price each, before tax
  cost REAL,
  tax_rate_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  raw TEXT
);
CREATE INDEX IF NOT EXISTS crm_materials_name ON crm_materials(name);
CREATE TABLE IF NOT EXISTS crm_job_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER NOT NULL,
  material_id INTEGER,
  name TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  price REAL NOT NULL DEFAULT 0,                -- each, before tax
  cost REAL,
  tax_rate_id INTEGER,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_job_items_job ON crm_job_items(job_id);
CREATE TABLE IF NOT EXISTS crm_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sm8_uuid TEXT UNIQUE,
  job_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  method TEXT,                                  -- Card | Check | Cash | ACH | Financing | Other
  note TEXT,
  paid_at TEXT NOT NULL,                        -- YYYY-MM-DD
  recorded_by TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_payments_job ON crm_payments(job_id);
ALTER TABLE crm_jobs ADD COLUMN invoice_date TEXT;
ALTER TABLE crm_jobs ADD COLUMN doc_token TEXT;
ALTER TABLE crm_jobs ADD COLUMN amount_paid REAL NOT NULL DEFAULT 0;
