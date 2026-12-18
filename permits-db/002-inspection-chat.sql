-- Two-way messages on each inspection request (office <-> inspector). Run once on septic-permits.
CREATE TABLE IF NOT EXISTS inspection_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL,
  permit_id INTEGER NOT NULL,
  user_id INTEGER, user_name TEXT, role TEXT,
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_insp_msgs ON inspection_messages(inspection_id, id);
CREATE TABLE IF NOT EXISTS inspection_reads (
  user_id INTEGER NOT NULL, inspection_id INTEGER NOT NULL, last_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, inspection_id)
);
ALTER TABLE documents ADD COLUMN message_id INTEGER;
