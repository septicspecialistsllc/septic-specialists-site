-- Job material lists + tying every pull to a ServiceM8 job. Run once on septic-inventory.
ALTER TABLE inv_moves ADD COLUMN job_uuid TEXT;
ALTER TABLE inv_moves ADD COLUMN list_id INTEGER;
CREATE INDEX IF NOT EXISTS inv_moves_job ON inv_moves(job_uuid);
CREATE TABLE IF NOT EXISTS inv_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_uuid TEXT NOT NULL,                       -- ServiceM8 job
  job_no TEXT, job_customer TEXT, job_address TEXT, job_desc TEXT,   -- snapshot of the job card
  title TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'Open',          -- Open | Picked | Short | Deleted
  created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  picked_by TEXT, picked_at TEXT
);
CREATE INDEX IF NOT EXISTS inv_lists_job ON inv_lists(job_uuid);
CREATE TABLE IF NOT EXISTS inv_list_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  qty REAL NOT NULL,                            -- what the office says the job needs
  picked_qty REAL NOT NULL DEFAULT 0            -- what installers have taken so far
);
CREATE INDEX IF NOT EXISTS inv_list_lines_list ON inv_list_lines(list_id);
