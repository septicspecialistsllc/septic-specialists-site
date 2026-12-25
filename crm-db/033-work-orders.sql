-- Work orders inside a job: 1210-1 pump-out, 1210-2 install… (worker/workorders.js creates this on first use).
CREATE TABLE IF NOT EXISTS crm_work_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Open',
    note TEXT, made TEXT NOT NULL DEFAULT 'person', late INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_on TEXT, done_by TEXT, done_staff INTEGER, done_note TEXT, UNIQUE (job_id, seq));
CREATE INDEX IF NOT EXISTS crm_wo_status ON crm_work_orders(status, type);
CREATE INDEX IF NOT EXISTS crm_wo_done ON crm_work_orders(done_on);
ALTER TABLE crm_visits ADD COLUMN wo_id INTEGER;
CREATE INDEX IF NOT EXISTS crm_visits_wo ON crm_visits(wo_id);
ALTER TABLE crm_visits ADD COLUMN loads REAL;
