-- Office assistant conversations, saved per login so they can be reopened.
CREATE TABLE IF NOT EXISTS crm_assistant_chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT,
  messages TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_assistant_chats_user ON crm_assistant_chats(user_id, updated_at);
