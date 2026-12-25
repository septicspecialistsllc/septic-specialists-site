-- ATU inspection reports. Created automatically by worker/service.js (schema in worker/atuform.js).
CREATE TABLE IF NOT EXISTS svc_inspections (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, system_id INTEGER NOT NULL, job_id INTEGER, visit_id INTEGER, file_id INTEGER,
    kind TEXT NOT NULL, done_on TEXT NOT NULL, tech TEXT, overall TEXT, data TEXT NOT NULL, sigs TEXT,
    mars_on TEXT, county_on TEXT, emailed_on TEXT, voided TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS svc_inspections_sys ON svc_inspections(system_id);
ALTER TABLE svc_inspections ADD COLUMN county_to TEXT; -- where the county copy was emailed
