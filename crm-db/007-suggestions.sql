-- Suggestions sent from the team portal. Run once on septic-crm.
CREATE TABLE IF NOT EXISTS crm_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER, user_name TEXT, user_email TEXT,
  area TEXT, body TEXT NOT NULL,
  files TEXT,                                   -- JSON [{key,name,type,size}] in CRM_FILES under suggestions/
  status TEXT NOT NULL DEFAULT 'New',           -- New | Planned | Done | Not now
  reply TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_crm_suggestions_created ON crm_suggestions(created_at);
