-- Drive times between places on the pump truck's run (worker/truck.js creates this on first use).
CREATE TABLE IF NOT EXISTS svc_drives (k TEXT PRIMARY KEY, mins REAL NOT NULL, miles REAL NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
