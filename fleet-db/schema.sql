-- Fleet & equipment tables (in the logins database: septic-permits, binding DB).
-- worker/fleet.js creates these automatically on first use. Kept here for reference; safe to re-run.

CREATE TABLE IF NOT EXISTS fleet_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag TEXT UNIQUE, name TEXT NOT NULL, unit_no TEXT, kind TEXT NOT NULL DEFAULT 'Truck',
  year INTEGER, make TEXT, model TEXT, vin TEXT, serial TEXT, plate TEXT,
  meter_type TEXT NOT NULL DEFAULT 'miles', meter REAL, meter_at TEXT,
  status TEXT NOT NULL DEFAULT 'Available', location TEXT, assigned_user_id INTEGER,
  photo_id INTEGER, notes TEXT,
  reg_expires TEXT, insurance_expires TEXT, inspection_expires TEXT,
  purchase_date TEXT, purchase_price REAL,
  needs_photos INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT);

CREATE INDEX IF NOT EXISTS fleet_assets_vin ON fleet_assets(vin);

CREATE TABLE IF NOT EXISTS fleet_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, name TEXT NOT NULL,
  every_meter REAL, every_months INTEGER,
  last_date TEXT, last_meter REAL, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1);

CREATE INDEX IF NOT EXISTS fleet_sched_asset ON fleet_schedules(asset_id);

CREATE TABLE IF NOT EXISTS fleet_service (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, date TEXT NOT NULL, meter REAL, kind TEXT, title TEXT NOT NULL,
  details TEXT, parts TEXT, vendor TEXT, cost REAL, done_by TEXT,
  schedule_ids TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS fleet_service_asset ON fleet_service(asset_id, date);

CREATE TABLE IF NOT EXISTS fleet_meter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, value REAL NOT NULL, source TEXT, user_id INTEGER, user_name TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS fleet_meter_asset ON fleet_meter(asset_id, at);

CREATE TABLE IF NOT EXISTS fleet_checkouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, user_id INTEGER NOT NULL, user_name TEXT,
  out_at TEXT NOT NULL DEFAULT (datetime('now')), out_meter REAL, out_note TEXT, out_checks TEXT, job_no TEXT,
  in_at TEXT, in_meter REAL, in_note TEXT, in_by TEXT, problem TEXT);

CREATE INDEX IF NOT EXISTS fleet_co_asset ON fleet_checkouts(asset_id, out_at);

CREATE INDEX IF NOT EXISTS fleet_co_open ON fleet_checkouts(in_at);

CREATE TABLE IF NOT EXISTS fleet_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, text TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'Minor',
  status TEXT NOT NULL DEFAULT 'Open', reported_by TEXT, reported_at TEXT NOT NULL DEFAULT (datetime('now')),
  checkout_id INTEGER, fixed_at TEXT, fixed_by TEXT, fix_note TEXT, service_id INTEGER);

CREATE INDEX IF NOT EXISTS fleet_issue_asset ON fleet_issues(asset_id, status);

CREATE TABLE IF NOT EXISTS fleet_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER,
  name TEXT, r2_key TEXT NOT NULL, mime TEXT, size INTEGER,
  by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS fleet_files_ref ON fleet_files(asset_id, kind, ref_id);

CREATE TABLE IF NOT EXISTS fleet_settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS fleet_gps_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL UNIQUE, name TEXT, asset_id INTEGER, active INTEGER NOT NULL DEFAULT 1,
  last_lat REAL, last_lng REAL, last_speed REAL, last_heading REAL, last_at TEXT, last_battery REAL, ignition INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS fleet_gps_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL, asset_id INTEGER, lat REAL NOT NULL, lng REAL NOT NULL, speed REAL, heading REAL, at TEXT NOT NULL);

CREATE INDEX IF NOT EXISTS fleet_gps_pts ON fleet_gps_points(asset_id, at);

CREATE TABLE IF NOT EXISTS fleet_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL, user_name TEXT, phone TEXT, asset_id INTEGER, kind TEXT NOT NULL, note TEXT,
  lat REAL, lng REAL, accuracy REAL, first_lat REAL, first_lng REAL, loc_at TEXT,
  status TEXT NOT NULL DEFAULT 'Open', at TEXT NOT NULL DEFAULT (datetime('now')),
  ack_by TEXT, ack_at TEXT, ack_note TEXT, resolved_by TEXT, resolved_at TEXT, resolve_note TEXT, issue_id INTEGER);

CREATE INDEX IF NOT EXISTS fleet_alerts_status ON fleet_alerts(status, at);

-- Added later (run once if creating by hand):
-- ALTER TABLE fleet_assets ADD COLUMN required_training TEXT;
-- ALTER TABLE fleet_assets ADD COLUMN block_untrained INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE fleet_checkouts ADD COLUMN untrained TEXT;
-- ALTER TABLE fleet_checkouts ADD COLUMN out_by TEXT;

-- Latest Ford Pro Telematics data per truck, by VIN (created automatically by worker/fordpro.js).
CREATE TABLE IF NOT EXISTS fleet_ford (
    vin TEXT PRIMARY KEY, info TEXT, signals TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
-- Low tire / oil life warnings already emailed, and one-time stock photos (created automatically by worker/fleetwatch.js).
CREATE TABLE IF NOT EXISTS fleet_ford_alerts (vin TEXT NOT NULL, kind TEXT NOT NULL, level INTEGER NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (vin, kind));
CREATE TABLE IF NOT EXISTS fleet_stock_photos (asset_id INTEGER PRIMARY KEY, tries INTEGER NOT NULL DEFAULT 0, error TEXT, done_at TEXT);
