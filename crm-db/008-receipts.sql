-- Sand pits / dump stations, and truck receipts (pit receipts now; dump-station receipts later). Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'pit',            -- pit | dump
  email TEXT, phone TEXT, address TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS crm_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                           -- pit | dump | pump
  receipt_no TEXT NOT NULL,
  job_id INTEGER,                               -- main job (pit receipts: the only one)
  job_ids TEXT,                                 -- JSON list of job ids (dump receipts can cover several)
  supplier_id INTEGER, supplier_name TEXT,
  receipt_date TEXT NOT NULL,
  truck TEXT, driver_name TEXT, user_id INTEGER,
  customer TEXT, job_site TEXT, material TEXT,
  loads REAL, cu_yds REAL, tons REAL, hours REAL, equipment TEXT, received_by TEXT, notes TEXT,
  file_id INTEGER, emailed_to TEXT, emailed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_crm_receipts_job ON crm_receipts(job_id);
CREATE INDEX IF NOT EXISTS idx_crm_receipts_user ON crm_receipts(user_id, id);
