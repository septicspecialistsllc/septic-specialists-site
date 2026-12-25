-- Service app (/service). Created automatically by worker/service.js on first use; kept here as a copy.
CREATE TABLE IF NOT EXISTS svc_systems (
    id INTEGER PRIMARY KEY AUTOINCREMENT, addr_key TEXT NOT NULL UNIQUE, address TEXT NOT NULL, customer_id INTEGER,
    lat REAL, lng REAL, system_type TEXT, tank_gallons INTEGER, dosing_gallons INTEGER, brand TEXT, permit_no TEXT,
    lid_note TEXT, lid_lat REAL, lid_lng REAL, access_note TEXT, notes TEXT,
    installed_on TEXT, last_pumped TEXT, interval_months INTEGER, due_override TEXT, no_remind INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), active INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS svc_systems_cust ON svc_systems(customer_id);
CREATE TABLE IF NOT EXISTS svc_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER, load_id INTEGER, r2_key TEXT NOT NULL, mime TEXT,
    by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS svc_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, customer_id INTEGER, job_id INTEGER, system_id INTEGER,
    name TEXT, phone TEXT, to_addr TEXT, subject TEXT, body TEXT, token TEXT, status TEXT NOT NULL DEFAULT 'draft',
    due_on TEXT, note TEXT, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS svc_outbox_status ON svc_outbox(status, kind);
CREATE TABLE IF NOT EXISTS svc_optout (email TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS svc_contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL, source_job INTEGER UNIQUE, starts TEXT NOT NULL, ends TEXT NOT NULL,
    commercial INTEGER NOT NULL DEFAULT 0, visits_per_year INTEGER NOT NULL DEFAULT 2,
    status TEXT NOT NULL DEFAULT 'review', refused_on TEXT, copy_sent_on TEXT, op_permit_no TEXT, op_permit_expires TEXT,
    notes TEXT, updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS svc_contracts_sys ON svc_contracts(system_id);
CREATE TABLE IF NOT EXISTS svc_atu_visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL, contract_id INTEGER, job_id INTEGER UNIQUE,
    due_on TEXT, done_on TEXT, tech TEXT, work TEXT, UNIQUE (contract_id, due_on));
CREATE TABLE IF NOT EXISTS svc_hauls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, collected_on TEXT NOT NULL, address TEXT NOT NULL, job_id INTEGER, customer TEXT,
    place TEXT NOT NULL DEFAULT 'residence', business_type TEXT, gallons INTEGER NOT NULL, waste TEXT NOT NULL DEFAULT 'Septage',
    truck TEXT, driver TEXT, user_id INTEGER, load_id INTEGER, voided TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS svc_hauls_day ON svc_hauls(collected_on);
CREATE TABLE IF NOT EXISTS svc_loads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, facility TEXT NOT NULL, facility_address TEXT, discharged_at TEXT NOT NULL, gallons INTEGER,
    ack_name TEXT, ticket_no TEXT, fee REAL, truck TEXT, driver TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS svc_costs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, note TEXT,
    by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS svc_costs_job ON svc_costs(job_id);
CREATE TABLE IF NOT EXISTS svc_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, intro TEXT, options TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', chosen INTEGER, chosen_name TEXT, chosen_at TEXT, applied_at TEXT,
    by_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS svc_expirations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT, holder TEXT, number TEXT, expires_on TEXT NOT NULL,
    remind_days INTEGER NOT NULL DEFAULT 45, notes TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS svc_calls (
    sid TEXT PRIMARY KEY, from_no TEXT, step INTEGER NOT NULL DEFAULT 0, name TEXT, address TEXT, problem TEXT, callback TEXT,
    finished INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS svc_cust_auth (
    token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL, ip TEXT, expires_at INTEGER NOT NULL, at INTEGER NOT NULL);
