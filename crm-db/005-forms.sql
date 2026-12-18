-- Forms library: uploaded PDF forms and how each blank is filled from the job. Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_forms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT,                                -- Permits | Agreements | Checklists | Reports | Other
  r2_key TEXT NOT NULL,                         -- the blank PDF in CRM_FILES (forms/…)
  pages INTEGER,
  fields TEXT,                                  -- JSON: [{id, kind: "acro"|"box", name, type, source, text, page, x, y, w, size}]
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
