/**
 * Septic Specialists – Service app (/service): tank records, reminders, ATU contracts, the hauling log, pump routes,
 * job profit, estimate options, renewals and the owner's scoreboard.
 *
 *   /service/            the app (static files in /service)
 *   /api/service/*       this module (business.js has profit, options, renewals and the scoreboard)
 *   /account/            customer login (worker/customer.js)
 *   /api/service/public/phone/*   automated call taker (worker/phone.js)
 *
 * NOTHING HERE MESSAGES A CUSTOMER ON ITS OWN. Reminders are drafts in svc_outbox. A draft goes out only when
 * (1) an admin has switched sending on in Settings and (2) a person presses Send on it.
 *
 * Data: svc_* tables in the CRM database, created on first use (copy in crm-db/030-service.sql).
 */
import { currentUser, json, bad, clean, nn, readJson, sameOrigin, randomToken, sendMail, validEmail, esc } from "./permits.js";
import { accessOf, nyToday, addDays, addMonths, ensureSchema as ensureStaff } from "./staff.js";
import { permsFor } from "./perms.js";
import { getSetting, setSetting, myStaff, canSeeJob, ensureToken, systemNote, cancelPumpout, COMPANY } from "./crm.js";
import { handleBusiness, expiring } from "./business.js";
import { handlePhone } from "./phone.js";
import { handleInspections, INSPECTION_SCHEMA, COUNTY_EMAILS } from "./atuform.js";
import { handleTruck, TRUCK_SCHEMA } from "./truck.js";
import { ensureWork, closeByType } from "./workorders.js";

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS svc_systems (
    id INTEGER PRIMARY KEY AUTOINCREMENT, addr_key TEXT NOT NULL UNIQUE, address TEXT NOT NULL, customer_id INTEGER,
    lat REAL, lng REAL, system_type TEXT, tank_gallons INTEGER, dosing_gallons INTEGER, brand TEXT, permit_no TEXT,
    lid_note TEXT, lid_lat REAL, lid_lng REAL, access_note TEXT, notes TEXT,
    installed_on TEXT, last_pumped TEXT, interval_months INTEGER, due_override TEXT, no_remind INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE INDEX IF NOT EXISTS svc_systems_cust ON svc_systems(customer_id)`,
  `CREATE TABLE IF NOT EXISTS svc_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER, load_id INTEGER, r2_key TEXT NOT NULL, mime TEXT,
    by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS svc_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, customer_id INTEGER, job_id INTEGER, system_id INTEGER,
    name TEXT, phone TEXT, to_addr TEXT, subject TEXT, body TEXT, token TEXT, status TEXT NOT NULL DEFAULT 'draft',
    due_on TEXT, note TEXT, decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS svc_outbox_status ON svc_outbox(status, kind)`,
  `CREATE TABLE IF NOT EXISTS svc_optout (email TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS svc_contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL, source_job INTEGER UNIQUE, starts TEXT NOT NULL, ends TEXT NOT NULL,
    commercial INTEGER NOT NULL DEFAULT 0, visits_per_year INTEGER NOT NULL DEFAULT 2,
    status TEXT NOT NULL DEFAULT 'review', refused_on TEXT, copy_sent_on TEXT, op_permit_no TEXT, op_permit_expires TEXT,
    notes TEXT, updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS svc_contracts_sys ON svc_contracts(system_id)`,
  `CREATE TABLE IF NOT EXISTS svc_atu_visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL, contract_id INTEGER, job_id INTEGER UNIQUE,
    due_on TEXT, done_on TEXT, tech TEXT, work TEXT, UNIQUE (contract_id, due_on))`,
  `CREATE TABLE IF NOT EXISTS svc_hauls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, collected_on TEXT NOT NULL, address TEXT NOT NULL, job_id INTEGER, customer TEXT,
    place TEXT NOT NULL DEFAULT 'residence', business_type TEXT, gallons INTEGER NOT NULL, waste TEXT NOT NULL DEFAULT 'Septage',
    truck TEXT, driver TEXT, user_id INTEGER, load_id INTEGER, voided TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS svc_hauls_day ON svc_hauls(collected_on)`,
  `CREATE TABLE IF NOT EXISTS svc_loads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, facility TEXT NOT NULL, facility_address TEXT, discharged_at TEXT NOT NULL, gallons INTEGER,
    ack_name TEXT, ticket_no TEXT, fee REAL, truck TEXT, driver TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS svc_costs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL, note TEXT,
    by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS svc_costs_job ON svc_costs(job_id)`,
  `CREATE TABLE IF NOT EXISTS svc_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, intro TEXT, options TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', chosen INTEGER, chosen_name TEXT, chosen_at TEXT, applied_at TEXT,
    by_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS svc_expirations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT, holder TEXT, number TEXT, expires_on TEXT NOT NULL,
    remind_days INTEGER NOT NULL DEFAULT 45, notes TEXT, active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS svc_calls (
    sid TEXT PRIMARY KEY, from_no TEXT, step INTEGER NOT NULL DEFAULT 0, name TEXT, address TEXT, problem TEXT, callback TEXT,
    finished INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS svc_cust_auth (
    token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL, ip TEXT, expires_at INTEGER NOT NULL, at INTEGER NOT NULL)`,
];
let ready = null;
export const ensureService = (env) => (ready ||= env.CRM_DB.batch([...SCHEMA, ...INSPECTION_SCHEMA, ...TRUCK_SCHEMA].map((s) => env.CRM_DB.prepare(s))).then(() => env.CRM_DB.prepare("ALTER TABLE svc_inspections ADD COLUMN county_to TEXT").run().catch((e) => { if (!/duplicate column/i.test(String(e))) throw e; })).catch((e) => { ready = null; throw e; }));

export class Stop extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
export const intOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
export const numOrNull = (v) => { if (v === null || v === undefined || String(v).trim() === "") return null; const n = Number(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
export const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(Date.parse(s + "T12:00:00Z")) && new Date(s + "T12:00:00Z").toISOString().slice(0, 10) === s;
export const all = async (env, sql, ...b) => (await env.CRM_DB.prepare(sql).bind(...b).all()).results;
export const one = (env, sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).first();
export const run = (env, sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).run();
const batches = async (env, st) => { for (let i = 0; i < st.length; i += 60) await env.CRM_DB.batch(st.slice(i, i + 60)); };
export const isJea = (n) => /\b(jea|buckman)\b/i.test(n || "");
const dateIn = (v, label, need) => { const s = clean(v, 10); if (!s) { if (need) throw new Stop(`Enter ${label}.`); return null; } if (!okDate(s)) throw new Stop(`Check ${label}.`); return s; };

export const DEFAULT_CFG = { sending: false, customer_login: false, phone_on: false, phone_transfer: "", interval: 36, lead_days: 30, truck_gallons: 2500, stop_gallons: 1000,
  sand_load: 160, dump_fee_1000: null, dump_fee_jea: null, me_permit: "", county_emails: {}, close_target: null, digest: true, trucks: [], pump_minutes: 45, dump_minutes: 30, drive_pad: 20, day_start: "08:00", day_end: "17:00", dump_open: "", dump_close: "", dump_closed: [], est_days: [3, 10, 30] };
export async function cfgOf(env) { try { return { ...DEFAULT_CFG, ...JSON.parse((await getSetting(env, "service_cfg")) || "{}") }; } catch { return { ...DEFAULT_CFG }; } }

// One key per property: "5101 Fremont Street, Jacksonville, FL 32210" and "5101 fremont st jacksonville fl" are the same place.
const ABBR = { street: "st", avenue: "ave", road: "rd", drive: "dr", lane: "ln", court: "ct", circle: "cir", boulevard: "blvd", place: "pl", terrace: "ter", trail: "trl", parkway: "pkwy", highway: "hwy", north: "n", south: "s", east: "e", west: "w" };
export function addrKey(a) {
  const w = String(a || "").toLowerCase().replace(/\b(usa|united states)\b/g, "").replace(/\bflorida\b/g, "fl").replace(/[^a-z0-9]+/g, " ").trim().split(" ").map((x) => ABBR[x] || x);
  if (w.length > 3 && /^\d{5}$/.test(w[w.length - 1])) w.pop();
  if (w.length > 3 && w[w.length - 1] === "fl") w.pop();
  return w.join(" ");
}
export const nextDue = (s, dflt) => s.due_override || ((s.last_pumped || s.installed_on) ? addMonths([s.last_pumped, s.installed_on].filter(Boolean).sort().pop(), s.interval_months || dflt) : null);

/* ================================================================== fill in from past jobs */

const PUMP = /pump[\s-]*out|pumpout/i, NOT_PUMP = /install|dosing pump|liberty pump|abandon|^dosing tank|out dosing/i, GONE = /abandon/i;
const ATU = /\batu\b|aerobic|micro ?fast|bio ?microbic|fuji ?clean|hoot|high performance system/i;
const CONTRACT = [[/\b2[\s-]*years?\b.*(maint|agree)|\bATU 2 year/i, 24], [/\b1[\s-]*years?\b.*(maint|agree)|\bATU 1 year/i, 12], [/bi-?annual\s+atu maint.*includes 2/i, 12]];

// Reads the finished jobs and fills in what's missing. Never overwrites something a person typed, and only moves "last pumped" forward.
export async function seed(env) {
  const jobs = await all(env, `SELECT j.id, j.customer_id, j.site_address, j.lat, j.lng, j.status, j.completion_date, j.work_order_date, j.work_done, c.name AS cat FROM crm_jobs j LEFT JOIN crm_categories c ON c.id = j.category_id
    WHERE j.active = 1 AND j.status IN ('Completed', 'Work Order') AND ifnull(j.site_address, '') <> '' ORDER BY j.id`);
  const items = new Map();
  for (const i of await all(env, `SELECT i.job_id, i.name FROM crm_job_items i JOIN crm_jobs j ON j.id = i.job_id WHERE i.active = 1 AND i.qty > 0 AND j.active = 1 AND j.status IN ('Completed', 'Work Order')`)) (items.get(i.job_id) || items.set(i.job_id, []).get(i.job_id)).push(i.name);
  const by = new Map(), contracts = [], visits = [], max = (a, b) => (!a || (b && b > a) ? b : a) || null;
  for (const j of jobs) {
    const key = addrKey(j.site_address); if (!/\d/.test(key)) continue;
    const names = items.get(j.id) || [], cat = j.cat || "", done = j.status === "Completed" && okDate(String(j.completion_date || "").slice(0, 10)) ? j.completion_date.slice(0, 10) : null;
    const s = by.get(key) || { key, address: j.site_address.replace(/\s*\n\s*/g, ", ").trim() }; by.set(key, s);
    s.customer = j.customer_id || s.customer; if (j.lat && j.lng) { s.lat = j.lat; s.lng = j.lng; }
    if (/^atu/i.test(cat) || names.some((n) => ATU.test(n))) s.type = "ATU";
    if (done && (/^pump/i.test(cat) || names.some((n) => PUMP.test(n) && !NOT_PUMP.test(n)))) s.pumped = max(s.pumped, done);
    if (done && /install/i.test(cat) && !/half/i.test(cat)) s.installed = max(s.installed, done);
    // An abandoned tank with no newer system there gets no pump-out reminders.
    if (done && names.some((n) => GONE.test(n))) s.gone = max(s.gone, done);
    const from = done || (j.work_order_date || "").slice(0, 10);
    for (const n of names) { const c = CONTRACT.find(([re]) => re.test(n)); if (c && okDate(from)) { contracts.push({ key, job: j.id, starts: from, ends: addDays(addMonths(from, c[1]), -1), note: n.slice(0, 160) }); break; } }
    if (done && /^atu maint/i.test(cat)) visits.push({ key, job: j.id, done, work: clean(j.work_done, 500) || names[0] || "ATU maintenance visit" });
  }
  const before = (await one(env, "SELECT COUNT(*) n FROM svc_systems")).n;
  await batches(env, [...by.values()].map((s) => env.CRM_DB.prepare(`INSERT INTO svc_systems (addr_key, address, customer_id, lat, lng, system_type, installed_on, last_pumped, no_remind) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT(addr_key) DO UPDATE SET customer_id = ifnull(svc_systems.customer_id, ?3), lat = ifnull(svc_systems.lat, ?4), lng = ifnull(svc_systems.lng, ?5),
      system_type = ifnull(svc_systems.system_type, ?6), installed_on = ifnull(svc_systems.installed_on, ?7),
      due_override = CASE WHEN ?8 > ifnull(svc_systems.last_pumped, '') THEN NULL ELSE svc_systems.due_override END,
      last_pumped = CASE WHEN ?8 > ifnull(svc_systems.last_pumped, '') THEN ?8 ELSE svc_systems.last_pumped END`)
    .bind(s.key, s.address, s.customer || null, s.lat || null, s.lng || null, s.type || null, s.installed || null, s.pumped || null, s.gone && !(s.installed && s.installed >= s.gone) ? 1 : 0)));
  const ids = new Map((await all(env, "SELECT id, addr_key FROM svc_systems")).map((r) => [r.addr_key, r.id]));
  // Contracts come in as "review": they count for nothing until someone checks the dates against the signed copy.
  await batches(env, contracts.map((c) => env.CRM_DB.prepare("INSERT OR IGNORE INTO svc_contracts (system_id, source_job, starts, ends, notes) VALUES (?, ?, ?, ?, ?)").bind(ids.get(c.key), c.job, c.starts, c.ends, "From the job: " + c.note)));
  await batches(env, visits.map((v) => env.CRM_DB.prepare("INSERT OR IGNORE INTO svc_atu_visits (system_id, job_id, done_on, work) VALUES (?, ?, ?, ?)").bind(ids.get(v.key), v.job, v.done, v.work)));
  // A finished visit takes the planned one near that date off the to-do list.
  await run(env, `DELETE FROM svc_atu_visits WHERE done_on IS NULL AND EXISTS (SELECT 1 FROM svc_atu_visits d WHERE d.system_id = svc_atu_visits.system_id AND d.done_on BETWEEN date(svc_atu_visits.due_on, '-75 day') AND date(svc_atu_visits.due_on, '+75 day'))`);
  await setSetting(env, "service_seeded", new Date().toISOString());
  const n = (await one(env, "SELECT COUNT(*) n FROM svc_systems")).n;
  return { properties: n, added: n - before, contracts: contracts.length, visits: visits.length };
}

/* ================================================================== tank records */

const SYS_COLS = "s.*, c.name AS customer";
async function crewKeys(env, user) {
  const me = await myStaff(env, user); if (!me) return new Set();
  return new Set((await all(env, "SELECT DISTINCT j.site_address a FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id WHERE v.active = 1 AND v.staff_id = ? AND v.start_at >= ?", me.id, addDays(nyToday(), -60))).map((r) => addrKey(r.a)));
}
async function mayOpen(env, C, s) { if (!s) throw new Stop("Not found.", 404); if (!C.perms.jobs_all && !(await crewKeys(env, C.user)).has(s.addr_key)) throw new Stop("That property isn't on your schedule.", 403); }
async function systems(env, C, url) {
  const q = clean(url.searchParams.get("q"), 80).toLowerCase(), f = url.searchParams.get("f") || "", today = nyToday(), soon = addDays(today, C.cfg.lead_days);
  let rows = await all(env, `SELECT ${SYS_COLS} FROM svc_systems s LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE s.active = 1 ORDER BY s.address`);
  if (!C.perms.jobs_all) { const k = await crewKeys(env, C.user); rows = rows.filter((r) => k.has(r.addr_key)); }
  for (const r of rows) r.next_due = nextDue(r, C.cfg.interval);
  const counts = { all: rows.length, due: rows.filter((r) => r.next_due && r.next_due <= soon && !r.no_remind).length, atu: rows.filter((r) => r.system_type === "ATU").length, nolid: rows.filter((r) => !r.lid_note && !r.lid_lat).length, notank: rows.filter((r) => !r.tank_gallons).length };
  if (q) rows = rows.filter((r) => `${r.address} ${r.customer || ""} ${r.permit_no || ""}`.toLowerCase().includes(q));
  if (f === "due") rows = rows.filter((r) => r.next_due && r.next_due <= soon && !r.no_remind).sort((a, b) => a.next_due.localeCompare(b.next_due));
  if (f === "atu") rows = rows.filter((r) => r.system_type === "ATU");
  if (f === "nolid") rows = rows.filter((r) => !r.lid_note && !r.lid_lat);
  return { counts, total: rows.length, today, systems: rows.slice(0, 100).map((r) => ({ id: r.id, address: r.address, customer: r.customer, system_type: r.system_type, tank_gallons: r.tank_gallons, last_pumped: r.last_pumped, next_due: r.next_due, lid: !!(r.lid_note || r.lid_lat) })) };
}
async function systemOne(env, C, id) {
  const s = await one(env, `SELECT ${SYS_COLS}, c.email, c.phone, c.mobile FROM svc_systems s LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE s.id = ? AND s.active = 1`, id);
  await mayOpen(env, C, s); s.next_due = nextDue(s, C.cfg.interval);
  const street = s.address.split(/\s+/)[0];
  const jobs = (await all(env, `SELECT j.id, j.job_no, j.status, j.site_address, j.completion_date, j.job_date, c.name AS cat FROM crm_jobs j LEFT JOIN crm_categories c ON c.id = j.category_id WHERE j.active = 1 AND j.site_address LIKE ? ORDER BY j.id DESC`, street + "%")).filter((j) => addrKey(j.site_address) === s.addr_key);
  return { system: s, default_interval: C.cfg.interval, jobs: C.perms.jobs_all ? jobs : [], inspections: await all(env, "SELECT id, kind, done_on, tech, overall, voided, county_on, user_id = " + Number(C.user.id) + " AS mine FROM svc_inspections WHERE system_id = ? ORDER BY done_on DESC, id DESC", id), photos: await all(env, "SELECT id, by_name, at FROM svc_photos WHERE system_id = ? ORDER BY id DESC", id),
    contracts: C.perms.jobs_all ? await all(env, "SELECT * FROM svc_contracts WHERE system_id = ? ORDER BY ends DESC", id) : [], visits: await all(env, "SELECT * FROM svc_atu_visits WHERE system_id = ? ORDER BY ifnull(done_on, due_on) DESC", id) };
}
async function saveSystem(env, C, id, b) {
  let s = id ? await one(env, "SELECT * FROM svc_systems WHERE id = ? AND active = 1", id) : null;
  if (id) await mayOpen(env, C, s);
  if (!id) {
    if (!C.perms.jobs_edit) throw new Stop("Ask the office to add the property.", 403);
    const address = clean(b.address, 200), key = addrKey(address);
    if (!/\d/.test(key)) throw new Stop("Enter the street address.");
    s = await one(env, "SELECT * FROM svc_systems WHERE addr_key = ?", key);
    if (s && s.active) throw new Stop("There's already a record for that address.", 409);
    if (s) { await run(env, "UPDATE svc_systems SET active = 1 WHERE id = ?", s.id); id = s.id; }
    else id = (await run(env, "INSERT INTO svc_systems (addr_key, address, customer_id) VALUES (?, ?, ?)", key, address, intOrNull(b.customer_id))).meta.last_row_id;
  }
  const v = {};
  for (const [k, n] of [["system_type", 60], ["brand", 80], ["permit_no", 60], ["lid_note", 500], ["access_note", 500], ["notes", 2000]]) if (k in b) v[k] = nn(b[k], n);
  for (const [k, hi, label] of [["tank_gallons", 50000, "tank size"], ["dosing_gallons", 50000, "dosing tank size"]]) if (k in b) { v[k] = intOrNull(b[k]); if (v[k] !== null && (v[k] < 50 || v[k] > hi)) throw new Stop(`Check the ${label}.`); }
  if ("lid_lat" in b) { const a = numOrNull(b.lid_lat), o = numOrNull(b.lid_lng); if (a !== null && !(a > 24 && a < 32 && o > -88 && o < -79)) throw new Stop("That pin isn't in Florida. Stand at the lid and try again."); v.lid_lat = a; v.lid_lng = a === null ? null : o; }
  if (C.perms.jobs_edit) {
    for (const [k, l] of [["installed_on", "the install date"], ["last_pumped", "the last pump-out date"], ["due_override", "the next due date"]]) if (k in b) v[k] = dateIn(b[k], l);
    if ("interval_months" in b) { v.interval_months = intOrNull(b.interval_months); if (v.interval_months !== null && (v.interval_months < 1 || v.interval_months > 120)) throw new Stop("Months between pump-outs has to be from 1 to 120."); }
    if ("no_remind" in b) v.no_remind = b.no_remind ? 1 : 0;
  }
  const k = Object.keys(v);
  if (k.length) await run(env, `UPDATE svc_systems SET ${k.map((x) => x + " = ?").join(", ")}, updated_by = ?, updated_at = datetime('now') WHERE id = ?`, ...k.map((x) => v[x]), C.user.name, id);
  return { ok: true, id };
}
async function addPhoto(request, env, C, col, id) {
  if (col === "system_id") await mayOpen(env, C, await one(env, "SELECT * FROM svc_systems WHERE id = ? AND active = 1", id));
  else { const l = await one(env, "SELECT user_id FROM svc_loads WHERE id = ?", id); if (!l) throw new Stop("Not found.", 404); if (l.user_id !== C.user.id && !C.perms.schedule) throw new Stop("Not allowed.", 403); }
  const b = await readJson(request), m = String(b.photo || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Stop("Pick a photo."); if (m[2].length > 11e6) throw new Stop("That photo is too big.");
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)), key = `service/${col}-${id}/${Date.now()}-${randomToken().slice(0, 8)}`;
  await env.CRM_FILES.put(key, bytes, { httpMetadata: { contentType: m[1] } });
  await run(env, `INSERT INTO svc_photos (${col}, r2_key, mime, by_name) VALUES (?, ?, ?, ?)`, id, key, m[1], C.user.name);
  return { ok: true };
}
async function photo(env, C, id) {
  const p = await one(env, "SELECT * FROM svc_photos WHERE id = ?", id); if (!p) throw new Stop("Not found.", 404);
  if (p.system_id) await mayOpen(env, C, await one(env, "SELECT * FROM svc_systems WHERE id = ?", p.system_id));
  else if (!C.perms.schedule) { const l = await one(env, "SELECT user_id FROM svc_loads WHERE id = ?", p.load_id); if (!l || l.user_id !== C.user.id) throw new Stop("Not allowed.", 403); }
  const o = await env.CRM_FILES.get(p.r2_key); if (!o) throw new Stop("Not found.", 404);
  return new Response(o.body, { headers: { "Content-Type": p.mime || "image/jpeg", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}

/* ================================================================== reminders: drafts that wait for a person */

const first = (n) => { const w = String(n || "").trim(); if (!w || /\b(llc|inc|corp|company|co|homes|builders|construction|properties|church|city|county)\b/i.test(w)) return "there"; const p = w.includes(",") ? w.split(",")[1].trim() : w; return p.split(/\s+/)[0] || "there"; };
const usd = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nice = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export async function makeDrafts(env, origin) {
  const cfg = await cfgOf(env), today = nyToday(), soon = addDays(today, cfg.lead_days), out = [];
  const gone = new Set((await all(env, "SELECT email FROM svc_optout")).map((r) => r.email));
  const mail = `(SELECT cc.email FROM crm_customer_contacts cc WHERE cc.customer_id = c.id AND cc.active = 1 AND ifnull(cc.email, '') <> '' ORDER BY cc.is_primary DESC, cc.id LIMIT 1)`;
  const tel = `COALESCE(nullif(c.mobile, ''), nullif(c.phone, ''), (SELECT COALESCE(nullif(cc.mobile, ''), cc.phone) FROM crm_customer_contacts cc WHERE cc.customer_id = c.id AND cc.active = 1 ORDER BY cc.is_primary DESC, cc.id LIMIT 1))`;
  const who = `c.id AS customer_id, c.name, COALESCE(nullif(c.email, ''), ${mail}) AS email, ${tel} AS phone`;
  const add = (o) => { const e = String(o.email || "").trim().toLowerCase(); out.push({ ...o, email: validEmail(e) && !gone.has(e) ? e : null }); };

  // Pump-outs coming due. Skipped when a pump-out is already open for the property.
  const open = new Set((await all(env, `SELECT j.site_address a FROM crm_jobs j LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.active = 1 AND j.status IN ('Quote', 'Work Order') AND k.name LIKE 'Pump%'`)).map((r) => addrKey(r.a)));
  for (const s of await all(env, `SELECT s.*, ${who} FROM svc_systems s JOIN crm_customers c ON c.id = s.customer_id AND c.active = 1 WHERE s.active = 1 AND s.no_remind = 0 AND (s.last_pumped IS NOT NULL OR s.installed_on IS NOT NULL OR s.due_override IS NOT NULL)`)) {
    const due = nextDue(s, cfg.interval); if (!due || due > soon || open.has(s.addr_key)) continue;
    add({ ...s, id: undefined, system_id: s.id, dedupe: `pump:${s.id}:${due}`, kind: "pump", due_on: due, subject: `Time to pump the septic tank at ${s.address.split(",")[0]}`,
      body: `Hi ${first(s.name)},\n\n${s.last_pumped ? `We last pumped the septic tank at ${s.address} on ${nice(s.last_pumped)}.` : `Our records show the septic system at ${s.address} is due for a pump-out.`} Regular pumping helps keep solids out of your drain field.\n\nYou can pick a day online: ${origin}/book-pumping\nOr call us at ${COMPANY.phone}.\n\nThank you,\nSeptic Specialists` });
  }
  // ATU contracts ending. Only ones the office has confirmed, and only while there's no newer contract.
  for (const k of await all(env, `SELECT k.*, s.address, ${who} FROM svc_contracts k JOIN svc_systems s ON s.id = k.system_id JOIN crm_customers c ON c.id = s.customer_id AND c.active = 1
      WHERE k.status = 'active' AND k.ends <= ? AND NOT EXISTS (SELECT 1 FROM svc_contracts n WHERE n.system_id = k.system_id AND n.ends > k.ends)`, addDays(today, 60)))
    add({ ...k, dedupe: `atu:${k.id}`, kind: "atu", due_on: k.ends, subject: `Your ATU maintenance agreement ${k.ends < today ? "ended" : "ends"} ${nice(k.ends)}`,
      body: `Hi ${first(k.name)},\n\nThe maintenance agreement for the aerobic treatment unit at ${k.address} ${k.ends < today ? "ended" : "ends"} on ${nice(k.ends)}. Florida's septic rules call for a current maintenance agreement on these systems.\n\nReply to this email or call ${COMPANY.phone} and we'll get your renewal ready. If you've already renewed or chosen another company, let us know and we'll update our records.\n\nThank you,\nSeptic Specialists` });
  // Estimates that were sent and never answered. Only the latest step is drafted.
  const steps = [...cfg.est_days].sort((a, b) => a - b);
  for (const j of await all(env, `SELECT j.id AS job_id, j.job_no, j.site_address, j.quote_date, j.total, j.doc_token, ${who} FROM crm_jobs j JOIN crm_customers c ON c.id = j.customer_id AND c.active = 1
      WHERE j.active = 1 AND j.status = 'Quote' AND j.quote_sent = 1 AND j.approved_at IS NULL AND ifnull(j.total, 0) > 0 AND j.quote_date >= ? AND j.quote_date <= ?
      /* The CSR agent already has a message to them waiting, or sent one this week: one follow-up per customer. */
      AND NOT EXISTS (SELECT 1 FROM crm_agent_actions a WHERE a.sends = 1 AND (a.job_id = j.id OR a.customer_id = j.customer_id) AND (a.status IN ('pending', 'working') OR (a.status = 'done' AND a.decided_at >= datetime('now', '-7 days'))))
      AND NOT EXISTS (SELECT 1 FROM crm_jobs w WHERE w.customer_id = j.customer_id AND w.active = 1 AND w.status IN ('Work Order', 'Completed') AND w.site_address = j.site_address AND w.id > j.id)`, addDays(today, -90), addDays(today, -steps[0]))) {
    const qd = j.quote_date.slice(0, 10), step = steps.filter((n) => addDays(qd, n) <= today).pop(); if (step === undefined) continue;
    const link = `${origin}/api/crm/public/doc/${await ensureToken(env, { id: j.job_id, doc_token: j.doc_token })}?type=quote`;
    add({ ...j, dedupe: `est:${j.job_id}:${step}`, kind: "estimate", due_on: addDays(qd, step), subject: `Your septic estimate for ${String(j.site_address || "your property").split(",")[0]}`,
      body: `Hi ${first(j.name)},\n\nI'm following up on the estimate we sent you${j.site_address ? ` for ${j.site_address}` : ""}. The total is ${usd(j.total)}.\n\nYou can review and approve it here: ${link}\n${j.total >= 1500 ? `\nIf monthly payments would help, financing is available for qualified homeowners: ${origin}/financing\n` : ""}\nIf you have questions, or you've decided to go another way, just reply or call ${COMPANY.phone}.\n\nThank you,\nSeptic Specialists` });
  }
  const st = [];
  for (const o of out) {
    if (o.kind === "estimate") st.push(env.CRM_DB.prepare("UPDATE svc_outbox SET status = 'replaced' WHERE kind = 'estimate' AND job_id = ? AND status = 'draft' AND dedupe <> ?").bind(o.job_id, o.dedupe));
    st.push(env.CRM_DB.prepare("INSERT OR IGNORE INTO svc_outbox (dedupe, kind, customer_id, job_id, system_id, name, phone, to_addr, subject, body, token, due_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(o.dedupe, o.kind, o.customer_id, o.job_id || null, o.system_id || null, o.name, o.phone || null, o.email, o.subject, o.body, randomToken(), o.due_on));
  }
  await batches(env, st);
  // Drafts that no longer apply (approved, booked, renewed, reminders switched off) drop out of the list.
  const live = new Set(out.map((o) => o.dedupe)), stale = (await all(env, "SELECT id, dedupe FROM svc_outbox WHERE status = 'draft' AND kind IN ('pump', 'atu', 'estimate')")).filter((r) => !live.has(r.dedupe));
  await batches(env, stale.map((r) => env.CRM_DB.prepare("UPDATE svc_outbox SET status = 'replaced' WHERE id = ?").bind(r.id)));
  return { drafts: (await one(env, "SELECT COUNT(*) n FROM svc_outbox WHERE status = 'draft'")).n };
}
async function sendDraft(env, C, id, origin) {
  if (!C.cfg.sending) throw new Stop("Sending to customers is switched off. An admin can switch it on in Settings.", 409);
  const d = await one(env, "SELECT * FROM svc_outbox WHERE id = ?", id);
  if (!d || d.status !== "draft") throw new Stop("That draft was already handled.", 409);
  if (!d.to_addr) throw new Stop("There's no email address for this customer. Call them instead.");
  if (await one(env, "SELECT 1 x FROM svc_optout WHERE email = ?", d.to_addr)) throw new Stop("This customer asked not to get reminder emails.", 409);
  if (d.kind === "estimate") { const j = await one(env, "SELECT status, approved_at FROM crm_jobs WHERE id = ?", d.job_id); if (!j || j.status !== "Quote" || j.approved_at) { await run(env, "UPDATE svc_outbox SET status = 'replaced' WHERE id = ?", id); throw new Stop("That estimate has already been answered.", 409); } }
  // Claim it first, so two people pressing Send can't send it twice.
  const c = await run(env, "UPDATE svc_outbox SET status = 'sending', decided_by = ?, decided_at = datetime('now') WHERE id = ? AND status = 'draft'", C.user.name, id);
  if (!c.meta.changes) throw new Stop("That draft was already handled.", 409);
  const stop = `${origin}/api/service/public/stop/${d.token}`, addr = "2615 Dawin Rd N, Jacksonville, FL 32207";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1B2416;max-width:600px">${esc(d.body).replace(/(https:\/\/[^\s<]+)/g, '<a href="$1" style="color:#2E5A12;font-weight:700">$1</a>').replace(/\n/g, "<br>")}
    <p style="margin-top:24px;color:#5A6652;font-size:12px">${esc(COMPANY.name)} · ${addr} · ${COMPANY.phone}<br><a href="${stop}" style="color:#5A6652">Stop reminder emails</a></p></div>`;
  const r = await sendMail(env, { to: d.to_addr, replyTo: COMPANY.email, subject: d.subject, html, text: `${d.body}\n\n${COMPANY.name} · ${addr}\nStop reminder emails: ${stop}` });
  if (!r.ok) { await run(env, "UPDATE svc_outbox SET status = 'draft', note = ? WHERE id = ?", r.error, id); throw new Stop("The email didn't go out: " + r.error, 502); }
  await run(env, "UPDATE svc_outbox SET status = 'sent', note = NULL WHERE id = ?", id);
  if (d.job_id) await systemNote(env, d.job_id, C.user, `Follow-up email sent to ${d.to_addr}: ${d.subject}`).catch(() => {});
  return { ok: true };
}
async function stopPage(request, env, token) {
  const d = await one(env, "SELECT to_addr FROM svc_outbox WHERE token = ?", token);
  if (d && request.method === "POST") await run(env, "INSERT OR IGNORE INTO svc_optout (email) VALUES (?)", d.to_addr);
  const body = !d ? `<p>This link isn't valid. Please call ${COMPANY.phone}.</p>` : request.method === "POST" ? "<h1>Done</h1><p>You won't get any more reminder emails from us. You'll still get messages about work you book.</p>"
    : `<h1>Stop reminder emails?</h1><p>We'll stop sending service reminders and estimate follow-ups to this address.</p><form method="post"><button>Stop reminder emails</button></form>`;
  return pageOf("Reminder emails", body);
}
export const pageOf = (title, body, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Septic Specialists</title>
<style>*{box-sizing:border-box}body{margin:0;background:#EEF2E6;font:16px/1.55 Arial,Helvetica,sans-serif;color:#1B2416}.w{max-width:760px;margin:24px auto;background:#fff;border-radius:14px;padding:26px}h1{color:#1F3D0C;font-size:25px;margin:14px 0 8px}h2{color:#1F3D0C;margin:0 0 6px;font-size:20px}
button{background:#8DC63F;color:#1F3D0C;border:0;border-radius:10px;font:700 16px Arial;padding:13px 20px;min-height:48px;cursor:pointer}.o{border:2px solid #DDE5D3;border-radius:12px;padding:18px;margin:14px 0}.o.on{border-color:#5E9E1E}.p{font-size:26px;font-weight:700;color:#1F3D0C}li{margin:5px 0}input{font:16px Arial;padding:11px;border:1px solid #AAB69D;border-radius:8px;width:100%;margin:6px 0 12px}.m{color:#5A6652;font-size:14px}@media(max-width:600px){.w{margin:0;border-radius:0;padding:20px 16px}}</style></head>
<body><div class="w"><img src="/logo-300.png" alt="Septic Specialists" height="64">${body}</div></body></html>`, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "same-origin" } });

/* ================================================================== ATU contracts */

const contractRows = (env) => all(env, `SELECT k.*, s.address, s.brand, c.name AS customer, (SELECT MAX(done_on) FROM svc_atu_visits v WHERE v.system_id = k.system_id) AS last_visit,
  (SELECT MIN(due_on) FROM svc_atu_visits v WHERE v.contract_id = k.id AND v.done_on IS NULL) AS next_visit, EXISTS (SELECT 1 FROM svc_contracts n WHERE n.system_id = k.system_id AND n.ends > k.ends AND n.status <> 'refused') AS renewed
  FROM svc_contracts k JOIN svc_systems s ON s.id = k.system_id LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE k.status <> 'removed' ORDER BY k.ends`);
async function planVisits(env, k) {
  await run(env, "DELETE FROM svc_atu_visits WHERE contract_id = ? AND done_on IS NULL", k.id);
  if (k.status !== "active") return;
  const step = 12 / k.visits_per_year, st = [], done = await all(env, "SELECT done_on FROM svc_atu_visits WHERE system_id = ? AND done_on BETWEEN ? AND ? ORDER BY done_on", k.system_id, k.starts, k.ends);
  for (let i = 1; i <= 120; i++) {
    const from = addMonths(k.starts, step * (i - 1)); let due = addMonths(k.starts, step * i); const last = due > k.ends; if (last && addDays(k.ends, 1) !== due) break;
    if (last) due = k.ends;
    if (!done.some((v) => v.done_on >= from && v.done_on <= due)) st.push(env.CRM_DB.prepare("INSERT OR IGNORE INTO svc_atu_visits (system_id, contract_id, due_on) VALUES (?, ?, ?)").bind(k.system_id, k.id, due));
    if (last) break;
  }
  if (st.length) await env.CRM_DB.batch(st);
}
async function saveContract(env, C, id, b) {
  const old = id ? await one(env, "SELECT * FROM svc_contracts WHERE id = ?", id) : null; if (id && !old) throw new Stop("Not found.", 404);
  const v = { system_id: old ? old.system_id : intOrNull(b.system_id), starts: "starts" in b ? dateIn(b.starts, "the start date", 1) : old?.starts, ends: "ends" in b ? dateIn(b.ends, "the end date", 1) : old?.ends,
    commercial: "commercial" in b ? (b.commercial ? 1 : 0) : old?.commercial || 0, status: b.status || old?.status || "active" };
  if (!v.system_id || !(await one(env, "SELECT 1 x FROM svc_systems WHERE id = ?", v.system_id))) throw new Stop("Pick the property.");
  if (!v.starts || !v.ends || v.ends <= v.starts) throw new Stop("The end date has to be after the start date.");
  if (!["review", "active", "refused", "ended", "removed"].includes(v.status)) throw new Stop("Pick a status.");
  v.visits_per_year = v.commercial ? 4 : 2;
  v.refused_on = v.status === "refused" ? dateIn(b.refused_on, "the date they refused") || old?.refused_on || nyToday() : null;
  for (const [k, l] of [["copy_sent_on", "the date the signed copy was sent"], ["op_permit_expires", "the operating permit date"]]) v[k] = k in b ? dateIn(b[k], l) : old?.[k] ?? null;
  for (const [k, n] of [["op_permit_no", 60], ["notes", 1000]]) v[k] = k in b ? nn(b[k], n) : old?.[k] ?? null;
  v.updated_by = C.user.name; const ks = Object.keys(v);
  if (id) await run(env, `UPDATE svc_contracts SET ${ks.map((x) => x + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`, ...ks.map((x) => v[x]), id);
  else id = (await run(env, `INSERT INTO svc_contracts (${ks.join(", ")}) VALUES (${ks.map(() => "?").join(", ")})`, ...ks.map((x) => v[x]))).meta.last_row_id;
  await run(env, "UPDATE svc_systems SET system_type = ifnull(system_type, 'ATU') WHERE id = ?", v.system_id);
  await planVisits(env, { id, ...v });
  return { ok: true, id };
}
async function atuBoard(env) {
  const today = nyToday(), ks = await contractRows(env);
  const visits = await all(env, `SELECT v.*, s.address, c.name AS customer FROM svc_atu_visits v JOIN svc_systems s ON s.id = v.system_id LEFT JOIN crm_customers c ON c.id = s.customer_id JOIN svc_contracts k ON k.id = v.contract_id AND k.status = 'active' WHERE v.done_on IS NULL AND v.due_on <= ? ORDER BY v.due_on`, addDays(today, 60));
  return { today, contracts: ks, visits, no_contract: (await one(env, "SELECT COUNT(*) n FROM svc_systems s WHERE s.active = 1 AND s.system_type = 'ATU' AND NOT EXISTS (SELECT 1 FROM svc_contracts k WHERE k.system_id = s.id AND k.status IN ('active', 'review'))")).n };
}
async function atuDone(env, C, id, b) {
  const v = await one(env, "SELECT * FROM svc_atu_visits WHERE id = ?", id); if (!v) throw new Stop("Not found.", 404);
  const done = dateIn(b.done_on, "the visit date", 1), work = clean(b.work, 1000); if (done > nyToday()) throw new Stop("The visit date can't be in the future."); if (!work) throw new Stop("Say what was done. The state report needs it.");
  await run(env, "UPDATE svc_atu_visits SET done_on = ?, tech = ?, work = ? WHERE id = ?", done, clean(b.tech, 100) || C.user.name, work, id);
  return { ok: true };
}
function period(url) { const from = url.searchParams.get("from"), to = url.searchParams.get("to"); if (!okDate(from) || !okDate(to) || from > to) throw new Stop("Pick the dates for the report."); return [from, to]; }
const cell = (v) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
function report(url, { title, sub, tables, file }) {
  if (url.searchParams.get("csv")) return new Response("\ufeff" + tables.map((t) => [t.name, ...[t.head, ...t.rows].map((r) => r.map(cell).join(","))].join("\r\n")).join("\r\n\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file}.csv"`, "Cache-Control": "no-store" } });
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:13px/1.45 Arial;color:#111;margin:24px}h1{font-size:20px;margin:0}h2{font-size:15px;margin:22px 0 6px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:5px 6px;text-align:left;vertical-align:top}th{background:#eee}.b{margin:14px 0}.b button,.b a{font:700 15px Arial;padding:10px 14px;border:1px solid #333;border-radius:8px;background:#fff;color:#111;text-decoration:none;margin-right:8px}@media print{.b{display:none}body{margin:0}}.t{overflow-x:auto}</style></head><body>
  <h1>${esc(title)}</h1><div>${esc(COMPANY.name)} · 2615 Dawin Rd N, Jacksonville, FL 32207 · ${COMPANY.phone}</div><div>${esc(sub)}</div><div class="b"><button onclick="print()">Print</button><a href="?${esc(new URLSearchParams({ ...Object.fromEntries(url.searchParams), csv: 1 }))}">Download spreadsheet</a></div>
  ${tables.map((t) => `<h2>${esc(t.name)} (${t.rows.length})</h2>${t.rows.length ? `<div class="t"><table><tr>${t.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c ?? "")}</td>`).join("")}</tr>`).join("")}</table></div>` : "<p>None in this period.</p>"}`).join("")}</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
async function atuReport(env, url) {
  const [from, to] = period(url);
  const done = await all(env, `SELECT v.done_on, v.work, v.tech, s.address, c.name, (SELECT op_permit_no FROM svc_contracts k WHERE k.system_id = s.id AND k.op_permit_no IS NOT NULL ORDER BY k.ends DESC LIMIT 1) op FROM svc_atu_visits v JOIN svc_systems s ON s.id = v.system_id LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE v.done_on BETWEEN ? AND ? ORDER BY v.done_on`, from, to);
  const no = await all(env, `SELECT k.refused_on, k.ends, s.address, c.name FROM svc_contracts k JOIN svc_systems s ON s.id = k.system_id LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE k.status = 'refused' AND k.refused_on BETWEEN ? AND ? ORDER BY k.refused_on`, from, to);
  return report(url, { title: "Aerobic treatment unit maintenance report", sub: `Units inspected or serviced ${from} to ${to}`, file: `ATU report ${from} to ${to}`, tables: [
    { name: "Units inspected or serviced", head: ["Owner or lessee", "Street address", "Date", "Work performed", "Technician", "Operating permit"], rows: done.map((r) => [r.name, r.address, r.done_on, r.work, r.tech, r.op]) },
    { name: "Owners who refused to renew", head: ["Owner or lessee", "Street address", "Agreement ended", "Refused"], rows: no.map((r) => [r.name, r.address, r.ends, r.refused_on]) }] });
}

/* ================================================================== hauling log */

async function hauls(env, C, url) {
  const from = okDate(url.searchParams.get("from")) ? url.searchParams.get("from") : addDays(nyToday(), -30), mine = C.perms.schedule ? "" : ` AND h.user_id = ${Number(C.user.id)}`;
  const rows = await all(env, `SELECT h.*, l.facility, l.discharged_at, l.ack_name, l.ticket_no FROM svc_hauls h LEFT JOIN svc_loads l ON l.id = h.load_id WHERE h.voided IS NULL AND (h.collected_on >= ? OR h.load_id IS NULL)${mine} ORDER BY h.collected_on DESC, h.id DESC LIMIT 400`, from);
  const me = await myStaff(env, C.user), day = nyToday();
  const jobs = await all(env, `SELECT DISTINCT j.id, j.job_no, j.site_address, c.name AS customer, k.name AS cat FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_categories k ON k.id = j.category_id
    WHERE v.active = 1 AND j.active = 1 AND v.start_at >= ? AND v.start_at < ? ${C.perms.schedule ? "AND (v.kind = 'pump' OR k.name LIKE 'Pump%')" : "AND v.staff_id = ?"} ORDER BY v.start_at LIMIT 40`, ...[addDays(day, -2), addDays(day, 1), ...(C.perms.schedule ? [] : [me ? me.id : -1])]);
  return { today: day, me: C.user.name, hauls: rows, jobs, facilities: await all(env, "SELECT name, address FROM crm_suppliers WHERE kind = 'dump' AND active = 1 ORDER BY name"), trucks: (await all(env, "SELECT DISTINCT truck FROM svc_hauls WHERE truck IS NOT NULL ORDER BY truck")).map((r) => r.truck) };
}
async function addHaul(env, C, b) {
  const cid = clean(b.client_id, 60); if (cid) { const x = await one(env, "SELECT id FROM svc_hauls WHERE client_id = ?", cid); if (x) return { ok: true, id: x.id, already: true }; }
  const jobId = intOrNull(b.job_id); if (jobId && !C.perms.jobs_all && !(await canSeeJob(env, C.user, jobId))) throw new Stop("That job isn't on your schedule.", 403);
  const day = dateIn(b.collected_on, "the pick-up date", 1), address = clean(b.address, 200), gal = intOrNull(b.gallons), biz = b.place === "business", type = clean(b.business_type, 80);
  if (day > nyToday()) throw new Stop("The pick-up date can't be in the future."); if (!address) throw new Stop("Enter the pick-up address."); if (!gal || gal < 1 || gal > 20000) throw new Stop("Enter the gallons."); if (biz && !type) throw new Stop("Enter what kind of business it is. The state log needs it.");
  const r = await run(env, "INSERT INTO svc_hauls (client_id, collected_on, address, job_id, customer, place, business_type, gallons, waste, truck, driver, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    cid || null, day, address, jobId, nn(b.customer, 160), biz ? "business" : "residence", biz ? type : null, gal, ["Septage", "Grease / food sludge", "Portable toilet", "Holding tank"].includes(b.waste) ? b.waste : "Septage", nn(b.truck, 40), clean(b.driver, 100) || C.user.name, C.user.id);
  const closed = b.finished === true && jobId ? await closeByType(env, C.user, jobId, "pump", `${gal} gallons`) : [];
  return { ok: true, id: r.meta.last_row_id, closed };
}
async function addLoad(env, C, b) {
  const cid = clean(b.client_id, 60); if (cid) { const x = await one(env, "SELECT id FROM svc_loads WHERE client_id = ?", cid); if (x) return { ok: true, id: x.id, already: true }; }
  const ids = [...new Set((Array.isArray(b.haul_ids) ? b.haul_ids : []).map(intOrNull).filter(Boolean))].slice(0, 40), at = clean(b.discharged_at, 16).replace("T", " "), fac = clean(b.facility, 120), ack = clean(b.ack_name, 120);
  if (!ids.length) throw new Stop("Tick the pick-ups that were in this load."); if (!fac) throw new Stop("Pick where it was dumped."); if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) throw new Stop("Enter the date and time it was dumped."); if (!ack) throw new Stop("Enter who at the facility received it. The state log needs it.");
  const rows = await all(env, `SELECT id, gallons, load_id, user_id, voided, collected_on FROM svc_hauls WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
  if (rows.length !== ids.length || rows.some((r) => r.load_id || r.voided)) throw new Stop("One of those pick-ups is already in a load. Refresh and try again.", 409);
  if (!C.perms.schedule && rows.some((r) => r.user_id !== C.user.id)) throw new Stop("You can only dump your own pick-ups.", 403);
  if (rows.some((r) => r.collected_on > at.slice(0, 10))) throw new Stop("The dump time is before one of the pick-ups.");
  // JEA bills every dump as a full truck, so its set fee is used unless the ticket says otherwise.
  let fee = numOrNull(b.fee); if (fee === null && isJea(fac)) fee = C.cfg.dump_fee_jea; if (fee !== null && (fee < 0 || fee > 100000)) throw new Stop("Check the dump fee.");
  const f = await one(env, "SELECT address FROM crm_suppliers WHERE kind = 'dump' AND name = ? AND active = 1", fac);
  const id = (await run(env, "INSERT INTO svc_loads (client_id, facility, facility_address, discharged_at, gallons, ack_name, ticket_no, fee, truck, driver, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", cid || null, fac, clean(b.facility_address, 200) || (f && f.address) || null, at, intOrNull(b.gallons) || rows.reduce((t, r) => t + r.gallons, 0), ack, nn(b.ticket_no, 60), fee, nn(b.truck, 40), clean(b.driver, 100) || C.user.name, C.user.id)).meta.last_row_id;
  await run(env, `UPDATE svc_hauls SET load_id = ? WHERE load_id IS NULL AND id IN (${ids.map(() => "?").join(",")})`, id, ...ids);
  return { ok: true, id };
}
async function haulReport(env, url) {
  const [from, to] = period(url);
  const r = await all(env, `SELECT h.*, l.facility, l.facility_address, l.discharged_at, l.ack_name, l.ticket_no FROM svc_hauls h LEFT JOIN svc_loads l ON l.id = h.load_id WHERE h.voided IS NULL AND h.collected_on BETWEEN ? AND ? ORDER BY h.collected_on, h.id`, from, to);
  return report(url, { title: "Septage collection and hauling log", sub: `${from} to ${to} · ${r.reduce((t, x) => t + x.gallons, 0).toLocaleString("en-US")} gallons`, file: `Hauling log ${from} to ${to}`, tables: [{ name: "Pick-ups", head: ["Collected", "Address", "Residence or business", "Waste", "Est. gallons", "Treatment facility", "Facility location", "Discharged", "Received by", "Ticket", "Truck", "Driver"],
    rows: r.map((h) => [h.collected_on, h.address, h.place === "business" ? `Business: ${h.business_type}` : "Residence", h.waste, h.gallons, h.facility || "NOT DUMPED YET", h.facility_address, h.discharged_at, h.ack_name, h.ticket_no, h.truck, h.driver]) }] });
}

/* ================================================================== home, settings, router, cron */

async function home(env, C) {
  const today = nyToday(), n = async (s, ...b) => (await one(env, s, ...b)).n, o = {};
  if (C.perms.texts && C.perms.jobs_all) { o.drafts = await n("SELECT COUNT(*) n FROM svc_outbox WHERE status = 'draft'"); }
  if (C.perms.jobs_all) { o.review = await n("SELECT COUNT(*) n FROM svc_contracts WHERE status = 'review'"); o.visits = await n("SELECT COUNT(*) n FROM svc_atu_visits v JOIN svc_contracts k ON k.id = v.contract_id AND k.status = 'active' WHERE v.done_on IS NULL AND v.due_on <= ?", addDays(today, 30));
    o.mars = await n("SELECT COUNT(*) n FROM svc_inspections WHERE voided IS NULL AND mars_on IS NULL");
    o.expiring = (await expiring(env)).length; o.picked = await n("SELECT COUNT(*) n FROM svc_options WHERE status = 'chosen'"); }
  o.undumped = await n(`SELECT COUNT(*) n FROM svc_hauls WHERE load_id IS NULL AND voided IS NULL${C.perms.schedule ? "" : " AND user_id = " + Number(C.user.id)}`);
  { const w = await all(env, "SELECT CASE WHEN type = 'pump' THEN 'pump' ELSE 'service' END g, COUNT(*) n FROM crm_work_orders WHERE status = 'Open' AND type IN ('pump', 'service', 'atu') GROUP BY g"); if (C.perms.jobs_all) for (const x of w) o["open_" + x.g] = x.n; }
  return { user: { name: C.user.name, role: C.user.role }, apps: C.apps, perms: C.perms, cfg: { ...C.cfg, county_emails: { ...COUNTY_EMAILS, ...C.cfg.county_emails } }, counts: o, seeded: await getSetting(env, "service_seeded"), today };
}
async function saveCfg(env, C, b) {
  if (C.user.role !== "admin") throw new Stop("Only an admin can change these.", 403);
  const c = { ...C.cfg };
  for (const k of ["sending", "customer_login", "phone_on", "digest"]) if (k in b) c[k] = b[k] === true;
  for (const [k, lo, hi, l] of [["interval", 1, 120, "Months between pump-outs"], ["lead_days", 1, 180, "Days ahead"], ["truck_gallons", 100, 20000, "Truck size"], ["stop_gallons", 50, 20000, "Usual gallons per stop"], ["sand_load", 0, 5000, "Sand cost"], ["pump_minutes", 5, 480, "Minutes at a pump-out"], ["dump_minutes", 5, 480, "Minutes at the dump station"], ["drive_pad", 0, 200, "Extra drive time"], ["dump_fee_1000", 0, 5000, "Dump fee"], ["dump_fee_jea", 0, 5000, "JEA fee per dump"]])
    if (k in b) { const v = numOrNull(b[k]); if (v === null ? !k.startsWith("dump_fee") : v < lo || v > hi) throw new Stop(`${l} has to be from ${lo} to ${hi}.`); c[k] = v; }
  for (const [k, l, blank] of [["day_start", "Start of the day"], ["day_end", "End of the day"], ["dump_open", "Dump station opens", true], ["dump_close", "Dump station closes", true]]) if (k in b) { const v = clean(b[k], 5); if (!(blank && !v) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new Stop(`${l}: enter a time.`); c[k] = v; }
  if (c.day_start >= c.day_end) throw new Stop("The day has to end after it starts."); if (c.dump_open && c.dump_close && c.dump_open >= c.dump_close) throw new Stop("The dump station has to close after it opens.");
  if ("dump_closed" in b) c.dump_closed = [...new Set(String(b.dump_closed).split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 80).map((x) => { const m = x.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/), d = m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : x; if (!okDate(d)) throw new Stop(`Write each closed day like 1/1/2027 (check "${x.slice(0, 20)}").`); return d; }))].sort();
  if ("trucks" in b) { c.trucks = String(b.trucks).split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10).map((x) => { const m = x.match(/^(.{1,30}?)\s*[:,]\s*([\d,]+)$/), g = m && +m[2].replace(/,/g, ""); if (!m || g < 100 || g > 20000) throw new Stop(`Write each truck like 2601: 2500 (check "${x.slice(0, 30)}").`); return { name: clean(m[1], 30), gallons: g }; }); }
  if ("phone_transfer" in b) c.phone_transfer = clean(b.phone_transfer, 30);
  if ("county_emails" in b) { const o = {}; for (const line of String(b.county_emails).split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 67)) { const m = line.match(/^([A-Za-z. ]{2,40}?)\s*[:,-]\s*(\S+@\S+)$/); if (!m || !validEmail(m[2])) throw new Stop(`Write each county like this: Putnam: name@flhealth.gov (check "${line.slice(0, 40)}")`); o[clean(m[1].replace(/\bcounty\b/i, ""), 40)] = m[2]; } c.county_emails = o; }
  if ("me_permit" in b) c.me_permit = clean(b.me_permit, 60);
  await setSetting(env, "service_cfg", JSON.stringify(c)); return { ok: true, cfg: { ...c, county_emails: { ...COUNTY_EMAILS, ...c.county_emails } } };
}
export async function hubService(env, user, out) {
  try {
    const A = (await accessOf(env, user)).apps; out.apps.service = !!A.service; out.apps.pump = !!A.pump; if (!A.service && !A.pump) return;
    await ensureService(env); const C = { user, perms: user.perms || {}, cfg: await cfgOf(env) }; await ensureWork(env);
    out.service = (await home(env, C)).counts;
  } catch (e) { console.log("hub service", String(e)); }
}
export async function serviceMorning(env, origin) {
  await ensureService(env); const s = await seed(env), d = await makeDrafts(env, origin);
  const cfg = await cfgOf(env), mon = new Date(nyToday() + "T12:00:00Z").getUTCDay() === 1, list = mon && cfg.digest ? await expiring(env) : [];
  if (list.length) await sendMail(env, { to: String(env.LEAD_EMAIL_TO || COMPANY.email).split(",").map((x) => x.trim()).filter(Boolean), subject: `${list.length} license${list.length === 1 ? "" : "s"}, permits or training expiring`,
    text: list.map((x) => `${x.expires_on}  ${x.name}${x.holder ? " (" + x.holder + ")" : ""}`).join("\n") + `\n\n${origin}/service/#/renewals`, html: `<p>Coming up or already expired:</p><ul>${list.map((x) => `<li><b>${esc(x.expires_on)}</b> ${esc(x.name)}${x.holder ? " (" + esc(x.holder) + ")" : ""}</li>`).join("")}</ul><p><a href="${origin}/service/#/renewals">Open Renewals</a></p>` });
  return { ...s, ...d, expiring: list.length };
}

export async function handleService(request, env, ctx) {
  if (!env.CRM_DB || !env.DB) return bad("The databases aren't connected.", 503);
  const url = new URL(request.url), method = request.method, path = url.pathname.replace(/^\/api\/service/, "") || "/";
  try {
    await ensureService(env); let m;
    if (path.startsWith("/public/phone/")) return handlePhone(request, env, url, path, ctx);
    if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) return bad("Forbidden", 403);
    if ((m = path.match(/^\/public\/stop\/([0-9a-f]{64})$/)) && (method === "GET" || method === "POST")) return stopPage(request, env, m[1]);
    if (path.startsWith("/public/options/")) return handleBusiness(request, env, null, path, method, url, ctx);
    const user = await currentUser(request, env); if (!user) return bad("Please log in.", 401);
    await ensureStaff(env);
    const access = await accessOf(env, user);
    if (!access.apps.service && !access.apps.pump && !(access.apps.crm && /^\/(home$|inspections|systems)/.test(path)) && path !== "/truck" && path !== "/plan") return bad("Your login doesn't have this app. Ask the office.", 403);
    const a = await env.DB.prepare("SELECT access FROM users WHERE id = ?").bind(user.id).first();
    user.perms = permsFor(user.role, a && a.access);
    const C = { user, perms: user.perms, apps: access.apps, cfg: await cfgOf(env) }, need = (...k) => { if (!k.every((x) => C.perms[x])) throw new Stop("You don't have permission for that. Ask the office.", 403); };
    const body = () => readJson(request); await ensureWork(env);
    // Two apps, two crews: the pump truck's pages and the service techs' pages. Dispatch can see the truck without the app.
    if (/^\/(fit|hauls|loads|pumpouts)(\/|$)/.test(path) || ((path === "/truck" || path === "/plan") && !C.perms.schedule)) { if (!access.apps.pump) throw new Stop("Your login doesn't have the Pump truck app. Ask the office.", 403); }
    if (/^\/(atu|contracts|inspections)(\/|$)/.test(path) && !access.apps.service && !(access.apps.crm && /^\/inspections\//.test(path))) throw new Stop("Your login doesn't have the Service app. Ask the office.", 403);
    if (path === "/home" && method === "GET") return json(await home(env, C));
    if (path === "/settings" && method === "PUT") return json(await saveCfg(env, C, await body()));
    if (path === "/seed" && method === "POST") { need("jobs_edit", "jobs_all"); const s = await seed(env); return json({ ...s, ...(await makeDrafts(env, url.origin)) }); }
    if (path === "/systems" && method === "GET") return json(await systems(env, C, url));
    if (path === "/systems" && method === "POST") return json(await saveSystem(env, C, null, await body()));
    if ((m = path.match(/^\/systems\/(\d+)$/))) { if (method === "GET") return json(await systemOne(env, C, +m[1])); if (method === "PATCH") return json(await saveSystem(env, C, +m[1], await body())); }
    if ((m = path.match(/^\/systems\/for-job\/(\d+)$/)) && method === "GET") {
      if (!C.perms.jobs_all && !(await canSeeJob(env, user, +m[1]))) throw new Stop("That job isn't on your schedule.", 403);
      const j = await one(env, "SELECT site_address, customer_id, lat, lng FROM crm_jobs WHERE id = ?", +m[1]); if (!j || !/\d/.test(addrKey(j.site_address))) throw new Stop("This job has no street address yet.", 404);
      await run(env, "INSERT INTO svc_systems (addr_key, address, customer_id, lat, lng) VALUES (?, ?, ?, ?, ?) ON CONFLICT(addr_key) DO UPDATE SET active = 1", addrKey(j.site_address), j.site_address, j.customer_id, j.lat || null, j.lng || null);
      return json(await one(env, "SELECT id FROM svc_systems WHERE addr_key = ?", addrKey(j.site_address)));
    }
    if ((m = path.match(/^\/(systems|loads)\/(\d+)\/photo$/)) && method === "POST") return json(await addPhoto(request, env, C, m[1] === "systems" ? "system_id" : "load_id", +m[2]));
    if ((m = path.match(/^\/photos\/(\d+)$/)) && method === "GET") return await photo(env, C, +m[1]);
    if (path === "/outbox" && method === "GET") { need("texts", "jobs_all"); return json({ sending: C.cfg.sending, drafts: await all(env, "SELECT o.*, j.job_no FROM svc_outbox o LEFT JOIN crm_jobs j ON j.id = o.job_id WHERE o.status = 'draft' ORDER BY o.due_on DESC, o.id LIMIT 300"), recent: await all(env, "SELECT id, kind, name, to_addr, subject, status, decided_by, decided_at FROM svc_outbox WHERE status IN ('sent', 'called', 'skipped') ORDER BY decided_at DESC LIMIT 40") }); }
    if (path === "/outbox/refresh" && method === "POST") { need("texts", "jobs_all"); return json(await makeDrafts(env, url.origin)); }
    if ((m = path.match(/^\/outbox\/(\d+)\/send$/)) && method === "POST") { need("texts", "jobs_all"); return json(await sendDraft(env, C, +m[1], url.origin)); }
    if ((m = path.match(/^\/outbox\/(\d+)$/)) && method === "PATCH") {
      need("texts", "jobs_all"); const b = await body();
      if (b.status) { if (!["called", "skipped"].includes(b.status)) throw new Stop("Pick what happened."); await run(env, "UPDATE svc_outbox SET status = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ? AND status = 'draft'", b.status, user.name, +m[1]); }
      else { const s = clean(b.subject, 200), t = clean(b.body, 5000); if (!s || !t) throw new Stop("Add a subject and a message."); await run(env, "UPDATE svc_outbox SET subject = ?, body = ? WHERE id = ? AND status = 'draft'", s, t, +m[1]); }
      return json({ ok: true });
    }
    if (path.startsWith("/inspections")) { const r = await handleInspections(request, env, C, path, method, url, need, mayOpen); if (r) return r; }
    if (path === "/atu" && method === "GET") { need("jobs_all"); return json(await atuBoard(env)); }
    if (path === "/atu/report" && method === "GET") { need("jobs_all"); return await atuReport(env, url); }
    if (path === "/contracts" && method === "POST") { need("jobs_all", "jobs_edit"); return json(await saveContract(env, C, null, await body())); }
    if ((m = path.match(/^\/contracts\/(\d+)$/)) && method === "PATCH") { need("jobs_all", "jobs_edit"); return json(await saveContract(env, C, +m[1], await body())); }
    if ((m = path.match(/^\/atu\/visits\/(\d+)$/)) && method === "PATCH") { need("jobs_all", "jobs_edit"); return json(await atuDone(env, C, +m[1], await body())); }
    if (path === "/hauls" && method === "GET") return json(await hauls(env, C, url));
    if (path === "/hauls" && method === "POST") return json(await addHaul(env, C, await body()));
    if (path === "/hauls/report" && method === "GET") { need("schedule"); return await haulReport(env, url); }
    if ((m = path.match(/^\/hauls\/(\d+)\/void$/)) && method === "POST") { need("schedule"); const why = clean((await body()).reason, 200); if (!why) throw new Stop("Say why."); const r = await run(env, "UPDATE svc_hauls SET voided = ? WHERE id = ? AND load_id IS NULL", `${why} (${user.name}, ${nyToday()})`, +m[1]); if (!r.meta.changes) throw new Stop("It's already in a dumped load, so it has to stay in the log.", 409); return json({ ok: true }); }
    if (path === "/loads" && method === "POST") return json(await addLoad(env, C, await body()));
    if (path === "/pumpouts/cancel" && method === "POST") {
      const id = intOrNull((await request.clone().json().catch(() => ({}))).job_id); if (!id || !(C.perms.schedule || (await canSeeJob(env, user, id)))) throw new Stop("That job isn't on your schedule.", 403);
      return cancelPumpout(request, env, user);
    }
    if (["/truck", "/plan", "/fit"].includes(path) && method === "GET") return json(await handleTruck(env, C, path, url, need));
    return await handleBusiness(request, env, C, path, method, url, ctx, need);
  } catch (e) {
    if (e instanceof Stop) return bad(e.message, e.code);
    console.log("service", path, String((e && e.stack) || e)); return bad("Something went wrong. Try again.", 500);
  }
}
