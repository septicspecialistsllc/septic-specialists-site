-- Material list templates: common sets of materials the office drops into a job's list. Safe to re-run.
CREATE TABLE IF NOT EXISTS inv_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS inv_template_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL,
  item_id INTEGER NOT NULL,
  qty REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS inv_template_lines_t ON inv_template_lines(template_id);
