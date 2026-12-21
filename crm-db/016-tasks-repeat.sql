-- Tasks and reminders (can repeat), and repeating jobs.
CREATE TABLE IF NOT EXISTS crm_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'task',            -- task | reminder
  title TEXT NOT NULL,
  notes TEXT,
  due_at TEXT,                                  -- local 'YYYY-MM-DD HH:MM' (or just a date)
  staff_id INTEGER,                             -- who it's for (crm_staff)
  job_id INTEGER,
  repeat TEXT,                                  -- JSON {every, unit: day|week|month|year}
  alerted_at TEXT, done_at TEXT, done_by TEXT, last_done_at TEXT, last_done_by TEXT,
  created_by TEXT, created_by_user INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS crm_tasks_due ON crm_tasks(active, done_at, due_at);
CREATE INDEX IF NOT EXISTS crm_tasks_job ON crm_tasks(job_id);
ALTER TABLE crm_jobs ADD COLUMN repeat TEXT;           -- JSON {every, unit, lead_days, staff_ids, start, end, kind}
ALTER TABLE crm_jobs ADD COLUMN repeat_next TEXT;      -- date of the next one
ALTER TABLE crm_jobs ADD COLUMN repeat_parent INTEGER; -- the repeating job this one was made from
