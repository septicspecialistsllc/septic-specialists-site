/**
 * Septic Specialists – Fleet & equipment (maintenance) back end
 *
 *   /fleet/            the app (static files in /fleet)
 *   /api/fleet/*       this module
 *
 * Vehicles, trucks, trailers, heavy equipment and tools. Each has a QR tag (printed from the app) and can also be found by
 * scanning its VIN barcode or typing a unit #, plate, serial or the last digits of the VIN.
 *   - miles (vehicles) or hours (machines), logged on every check-out / check-in, service and manual reading
 *   - maintenance schedules ("oil change every 5,000 mi or 6 months") with due / overdue, plus registration, insurance and DOT dates
 *   - service history with cost, vendor, parts and photos / receipts
 *   - daily check-out and check-in: who has it, meter, photos of its condition, problems found
 *   - problems (issues) reported by anyone; "unsafe – take it out of service" marks it down
 *
 * Who can do what: everyone with the Fleet app (Access in the Staff app) can scan, check out / in, log a reading and report a problem.
 * Office logins, and field logins given "Can record maintenance", also add equipment, record service and set schedules.
 *
 * Data: fleet_* tables in the logins database (DB), created on first use (copy in fleet-db/schema.sql).
 * Photos and files: FLEET_FILES if bound, otherwise CRM_FILES under fleet/.
 */
import { fordProfile, fordPull, fordSave, fordStatus, fordHealth } from "./fordpro.js";
import { currentUser, json, bad, clean, nn, readJson, sendMail, mailHtml, mailText } from "./permits.js";
import { ensureSchema as ensureStaffSchema, accessOf, nyToday, addDays, addMonths } from "./staff.js";
import { twilioOn, twilioSend, e164 } from "./crm.js";

const KINDS = ["Truck", "Vehicle", "Trailer", "Heavy equipment", "Small equipment / tool"];
const STATUSES = ["Available", "Down for repair", "Out of service"];
const SERVICE_KINDS = ["Scheduled maintenance", "Repair", "Inspection", "Tires", "Parts / other"];
const METERS = ["miles", "hours", "none"];
const MAX_FILE = 25 * 1024 * 1024;
const bucket = (env) => env.FLEET_FILES || env.CRM_FILES;
const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const num = (v) => { if (v === null || v === undefined || String(v).trim() === "") return null; const n = Number(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
const int = (v) => { const n = num(v); return n === null ? null : Math.trunc(n); };
const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const safeName = (n) => String(n || "file").replace(/[^\w.\- ]+/g, "_").slice(-120) || "file";
const normCode = (s) => String(s || "").trim().toUpperCase().replace(/\s+/g, "");
const fmtMeter = (n, t) => (n === null || n === undefined ? "" : `${Math.round(n).toLocaleString("en-US")} ${t === "hours" ? "hrs" : "mi"}`);

/* ------------------------------------------------------------------ schema */

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS fleet_assets (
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
    created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS fleet_assets_vin ON fleet_assets(vin)`,
  `CREATE TABLE IF NOT EXISTS fleet_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, name TEXT NOT NULL,
    every_meter REAL, every_months INTEGER,
    last_date TEXT, last_meter REAL, notes TEXT,
    active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE INDEX IF NOT EXISTS fleet_sched_asset ON fleet_schedules(asset_id)`,
  `CREATE TABLE IF NOT EXISTS fleet_service (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, date TEXT NOT NULL, meter REAL, kind TEXT, title TEXT NOT NULL,
    details TEXT, parts TEXT, vendor TEXT, cost REAL, done_by TEXT,
    schedule_ids TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS fleet_service_asset ON fleet_service(asset_id, date)`,
  `CREATE TABLE IF NOT EXISTS fleet_meter (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, value REAL NOT NULL, source TEXT, user_id INTEGER, user_name TEXT,
    at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS fleet_meter_asset ON fleet_meter(asset_id, at)`,
  `CREATE TABLE IF NOT EXISTS fleet_checkouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, user_id INTEGER NOT NULL, user_name TEXT,
    out_at TEXT NOT NULL DEFAULT (datetime('now')), out_meter REAL, out_note TEXT, out_checks TEXT, job_no TEXT,
    in_at TEXT, in_meter REAL, in_note TEXT, in_by TEXT, problem TEXT)`,
  `CREATE INDEX IF NOT EXISTS fleet_co_asset ON fleet_checkouts(asset_id, out_at)`,
  `CREATE INDEX IF NOT EXISTS fleet_co_open ON fleet_checkouts(in_at)`,
  `CREATE TABLE IF NOT EXISTS fleet_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, text TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'Minor',
    status TEXT NOT NULL DEFAULT 'Open', reported_by TEXT, reported_at TEXT NOT NULL DEFAULT (datetime('now')),
    checkout_id INTEGER, fixed_at TEXT, fixed_by TEXT, fix_note TEXT, service_id INTEGER)`,
  `CREATE INDEX IF NOT EXISTS fleet_issue_asset ON fleet_issues(asset_id, status)`,
  `CREATE TABLE IF NOT EXISTS fleet_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER,
    name TEXT, r2_key TEXT NOT NULL, mime TEXT, size INTEGER,
    by_name TEXT, at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS fleet_files_ref ON fleet_files(asset_id, kind, ref_id)`,
  `CREATE TABLE IF NOT EXISTS fleet_settings (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS fleet_gps_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL UNIQUE, name TEXT, asset_id INTEGER, active INTEGER NOT NULL DEFAULT 1,
    last_lat REAL, last_lng REAL, last_speed REAL, last_heading REAL, last_at TEXT, last_battery REAL, ignition INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS fleet_gps_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL, asset_id INTEGER, lat REAL NOT NULL, lng REAL NOT NULL, speed REAL, heading REAL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS fleet_gps_pts ON fleet_gps_points(asset_id, at)`,
  `CREATE TABLE IF NOT EXISTS fleet_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL, user_name TEXT, phone TEXT, asset_id INTEGER, kind TEXT NOT NULL, note TEXT,
    lat REAL, lng REAL, accuracy REAL, first_lat REAL, first_lng REAL, loc_at TEXT,
    status TEXT NOT NULL DEFAULT 'Open', at TEXT NOT NULL DEFAULT (datetime('now')),
    ack_by TEXT, ack_at TEXT, ack_note TEXT, resolved_by TEXT, resolved_at TEXT, resolve_note TEXT, issue_id INTEGER)`,
  `CREATE INDEX IF NOT EXISTS fleet_alerts_status ON fleet_alerts(status, at)`,
];
const ALTERS = [
  "ALTER TABLE fleet_assets ADD COLUMN required_training TEXT",
  "ALTER TABLE fleet_assets ADD COLUMN block_untrained INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE fleet_checkouts ADD COLUMN untrained TEXT",
  "ALTER TABLE fleet_checkouts ADD COLUMN out_by TEXT",
];
let ready = null;
function ensureSchema(env) {
  if (!ready) ready = (async () => {
    await ensureStaffSchema(env);
    await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    for (const a of ALTERS) { try { await env.DB.prepare(a).run(); } catch (e) { if (!/duplicate column/i.test(String(e))) throw e; } }
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

/* ------------------------------------------------------------------ due logic */

function dueOf(s, a, today) {
  const out = { status: "ok", next_meter: null, left_meter: null, next_date: null, left_days: null };
  let any = false;
  if (s.every_meter && a.meter_type !== "none") {
    any = true;
    if (s.last_meter !== null && s.last_meter !== undefined && a.meter !== null && a.meter !== undefined) {
      out.next_meter = s.last_meter + s.every_meter;
      out.left_meter = out.next_meter - a.meter;
      const soon = Math.max(s.every_meter * 0.1, a.meter_type === "hours" ? 10 : 300);
      if (out.left_meter <= 0) out.status = "overdue"; else if (out.left_meter <= soon && out.status !== "overdue") out.status = "soon";
    } else out.status = "unknown";
  }
  if (s.every_months) {
    any = true;
    if (s.last_date) {
      out.next_date = addMonths(s.last_date, s.every_months);
      out.left_days = Math.round((Date.parse(out.next_date) - Date.parse(today)) / 864e5);
      if (out.left_days < 0) out.status = "overdue"; else if (out.left_days <= 14 && out.status === "ok") out.status = "soon";
    } else if (out.status === "ok") out.status = "unknown";
  }
  if (!any) out.status = "ok";
  return out;
}
const RANK = { overdue: 3, soon: 2, unknown: 1, ok: 0 };
const vinKey = (a) => String(a.vin || "").trim().toUpperCase();
const healthMap = (env) => fordHealth(env).catch((e) => (console.log("ford health", String(e)), new Map()));
// Schedules with where they stand. On a Ford Pro truck the oil change also goes by the truck's own oil life reading.
function schedDue(a, list, today, h) {
  const out = list.map((s) => ({ ...s, ...dueOf(s, a, today) }));
  if (!h || h.oil === null || h.oil === undefined) return out;
  const st = h.oil < 10 ? "overdue" : h.oil < 20 ? "soon" : "ok", oils = out.filter((s) => /\boil\b/i.test(s.name));
  for (const s of oils) { s.oil = h.oil; if (s.status === "unknown" || RANK[st] > RANK[s.status]) s.status = st; }
  if (!oils.length && st !== "ok") out.push({ id: null, asset_id: a.id, name: "Oil & filter", ...dueOf({}, a, today), status: st, oil: h.oil });
  return out;
}
// Plain "what to do" for each kind of service.
function todoOf(x) {
  if (x.status === "unknown") return "Find out when this was last done and enter it, so the app can count down.";
  const n = x.name;
  if (/\boil\b/i.test(n)) return `Change the oil and filter${x.oil !== undefined && x.oil !== null ? ", then reset the oil life on the dash" : ""}.`;
  if (/rotat/i.test(n)) return "Rotate the tires. Check tread and set the pressures while it's up.";
  if (/brake/i.test(n)) return "Inspect the pads, rotors, lines and fluid. Replace what's worn.";
  if (/dot|annual/i.test(n)) return "Book the annual inspection and keep the report in the truck.";
  if (/registration|tag/i.test(n)) return "Renew the registration, then update the date under Edit.";
  if (/insurance/i.test(n)) return "Get the new insurance card, then update the date under Edit.";
  if (/greas|lube/i.test(n)) return "Grease all the fittings.";
  if (/filter/i.test(n)) return "Check the filter and replace it if it's dirty.";
  return x.notes || "Get this done, then record it.";
}
const TIRE_TODO = { "very low": "Don't drive it until it's aired up. Look for a nail, a cut or a leaking valve, and repair or replace the tire if it loses air again.", low: "Add air before the next trip, then check it again in a day or two." };
function dateDue(label, d, today) {
  if (!d) return null;
  const left = Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
  return left < 0 ? { name: label, status: "overdue", next_date: d, left_days: left } : left <= 30 ? { name: label, status: "soon", next_date: d, left_days: left } : null;
}
function datesDue(a, today) {
  return [dateDue("Registration / tag", a.reg_expires, today), dateDue("Insurance", a.insurance_expires, today), dateDue("DOT / annual inspection", a.inspection_expires, today)].filter(Boolean);
}

/* ------------------------------------------------------------------ helpers */

async function ctxFor(request, env) {
  const user = await currentUser(request, env);
  if (!user) return { err: bad("Please log in.", 401) };
  const acc = await accessOf(env, user);
  return { user, acc, fleet: !!acc.apps.fleet, manage: !!acc.fleetManage, office: user.role === "admin" || user.role === "staff" };
}
const notifyTo = (env) => String(env.FLEET_NOTIFY_TO || env.STAFF_NOTIFY_TO || env.LEAD_EMAIL_TO || "info@septicspecialistsllc.com").split(",").map((s) => s.trim()).filter(Boolean);
async function notify(env, subject, heading, rows, link) {
  const button = link ? { href: link, label: "Open in Fleet" } : null;
  const r = await sendMail(env, { to: notifyTo(env), subject, html: mailHtml(heading, rows, [], button), text: mailText(heading, rows, [], button) });
  if (!r.ok) console.log("fleet mail failed", r.error);
}
async function getAsset(env, id) { return env.DB.prepare("SELECT * FROM fleet_assets WHERE id = ?").bind(id).first(); }
async function openCheckout(env, assetId) { return env.DB.prepare("SELECT * FROM fleet_checkouts WHERE asset_id = ? AND in_at IS NULL ORDER BY id DESC LIMIT 1").bind(assetId).first(); }

// Record a meter reading. Lower than the last one is refused unless the office overrides (a rolled-back / replaced meter).
async function logMeter(env, a, value, source, C, allowLower) {
  if (value === null || a.meter_type === "none") return null;
  if (value < 0 || value > 5e6) throw Object.assign(new Error("That reading doesn't look right."), { code: 400 });
  if (a.meter !== null && a.meter !== undefined && value < a.meter && !(allowLower && C.manage))
    throw Object.assign(new Error(`That's lower than the last reading (${fmtMeter(a.meter, a.meter_type)}). Check it, or ask the office.`), { code: 400 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO fleet_meter (asset_id, value, source, user_id, user_name) VALUES (?, ?, ?, ?, ?)").bind(a.id, value, source, C.user.id, C.user.name),
    env.DB.prepare("UPDATE fleet_assets SET meter = ?, meter_at = datetime('now') WHERE id = ? AND (meter IS NULL OR meter <= ? OR ?)").bind(value, a.id, value, allowLower && C.manage ? 1 : 0),
  ]);
  return value;
}
async function saveFiles(env, C, assetId, kind, refId, files) {
  const ids = [];
  for (const f of files) {
    if (!f || typeof f !== "object" || !f.size) continue;
    if (f.size > MAX_FILE) throw Object.assign(new Error(`${f.name} is over 25 MB.`), { code: 400 });
    const key = `fleet/${assetId}/${kind}/${Date.now()}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}-${safeName(f.name)}`;
    await bucket(env).put(key, f.stream(), { httpMetadata: { contentType: f.type || "application/octet-stream" } });
    ids.push((await env.DB.prepare("INSERT INTO fleet_files (asset_id, kind, ref_id, name, r2_key, mime, size, by_name) VALUES (?,?,?,?,?,?,?,?)")
      .bind(assetId, kind, refId, clean(f.name, 200) || "file", key, f.type || null, f.size, C.user.name).run()).meta.last_row_id);
  }
  return ids;
}
const filesOf = (fd, name = "file") => fd.getAll(name).filter((f) => f && typeof f === "object" && f.size);

/* ------------------------------------------------------------------ portal tile */

export async function hubFleet(env, user, out) {
  try {
    await ensureSchema(env);
    const acc = await accessOf(env, user);
    if (!acc.apps.fleet) {
      out.apps.fleet = false;
      if (user.role === "admin" || user.role === "staff") out.help_alerts = (await env.DB.prepare("SELECT COUNT(*) n FROM fleet_alerts WHERE status != 'Resolved'").first()).n;
      return;
    }
    out.apps.fleet = true;
    const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first().then((r) => (r ? r.n : 0));
    const f = {
      manage: !!acc.fleetManage,
      mine: await one("SELECT COUNT(*) n FROM fleet_checkouts WHERE user_id = ? AND in_at IS NULL", user.id),
      out: await one("SELECT COUNT(*) n FROM fleet_checkouts WHERE in_at IS NULL"),
      issues: await one("SELECT COUNT(*) n FROM fleet_issues i JOIN fleet_assets a ON a.id = i.asset_id WHERE i.status = 'Open' AND a.active = 1"),
      down: await one("SELECT COUNT(*) n FROM fleet_assets WHERE active = 1 AND status != 'Available'"),
    };
    for (const h of (await healthMap(env)).values()) if (h.tires.some((t) => t.status === "low" || t.status === "very low") || (h.battery && h.battery.status !== "ok")) f.issues++;
    if (acc.fleetManage) f.due = (await dueList(env)).filter((d) => d.status === "overdue" || d.status === "soon").length;
    if (user.role === "admin" || user.role === "staff") f.alerts = await one("SELECT COUNT(*) n FROM fleet_alerts WHERE status != 'Resolved'");
    out.fleet = f;
  } catch (e) { console.log("hub fleet", String(e)); }
}

/* ------------------------------------------------------------------ router */

export async function handleFleet(request, env, ctx) {
  if (!env.DB) return bad("The logins database isn't connected (DB binding missing).", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/fleet/, "") || "/";
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") {
    const o = request.headers.get("Origin");
    if (o) { try { if (new URL(o).host !== url.host) return bad("Forbidden", 403); } catch { return bad("Forbidden", 403); } }
  }
  const run = async () => {
    await ensureSchema(env);
    let m;
    // GPS trackers post here with the account's secret key (no login).
    if ((m = path.match(/^\/gps\/([0-9a-f]{32})$/))) return gpsIngest(request, env, url, m[1]);
    const C = await ctxFor(request, env);
    if (C.err) return C.err;
    C.origin = url.origin; C.ctx = ctx;
    // "Get help" works for every team login (not inspectors), even without the Fleet app.
    if (path === "/alerts" && method === "POST") return C.user.role === "inspector" ? bad("Not allowed.", 403) : createAlert(request, env, C);
    if (path === "/alerts/mine" && method === "GET") return myAlerts(env, C);
    if ((m = path.match(/^\/alerts\/(\d+)$/)) && method === "PATCH") return updateAlert(request, env, C, +m[1]);
    if (path === "/alerts" && method === "GET") return C.office || C.manage ? listAlerts(env, url) : bad("Not allowed.", 403);
    if (!C.fleet) return bad("Your login doesn't have the Fleet app. Ask the office.", 403);
    const M = () => (C.manage ? null : bad("Only the office can do that.", 403));
    const MAP = () => (C.manage || C.office ? null : bad("Only the office can see the map.", 403));
    if (path === "/me" && method === "GET")
      return json({ user: { id: C.user.id, name: C.user.name, role: C.user.role }, manage: C.manage, office: C.office, admin: C.acc.admin, today: nyToday(),
        kinds: KINDS, statuses: STATUSES, service_kinds: SERVICE_KINDS, meters: METERS });
    if (path === "/assets" && method === "GET") return listAssets(env, url);
    if (path === "/assets" && method === "POST") return M() || createAsset(request, env, C);
    if (path === "/lookup" && method === "GET") return lookup(env, url);
    if ((m = path.match(/^\/vin\/([A-Za-z0-9]{11,17})$/)) && method === "GET") return decodeVin(m[1]);
    if (path === "/mine" && method === "GET") return mine(env, C);
    if (path === "/checkouts" && method === "GET") return checkouts(env, C, url);
    if (path === "/due" && method === "GET") return json({ due: await dueList(env), today: nyToday() });
    if (path === "/issues" && method === "GET") return allIssues(env, url);
    if (path === "/people" && method === "GET") return M() || people(env);
    if (path === "/training-items" && method === "GET") return json({ items: (await env.DB.prepare("SELECT id, name, category FROM staff_training_items WHERE active = 1 ORDER BY category, name").all()).results });
    if (path === "/map" && method === "GET") return MAP() || mapData(env);
    if (path === "/gps/setup" && method === "GET") return M() || gpsSetup(env, C);
    if (path === "/gps/devices" && method === "POST") return M() || saveDevice(request, env, null);
    if ((m = path.match(/^\/gps\/devices\/(\d+)$/)) && method === "PATCH") return M() || saveDevice(request, env, +m[1]);
    if ((m = path.match(/^\/gps\/devices\/(\d+)$/)) && method === "DELETE") return M() || deleteDevice(env, +m[1]);
    if (path === "/fordpro" && method === "GET") return M() || json(await fordStatus(env));
    if (path === "/fordpro" && method === "PUT") { if (!C.acc.admin) return bad("Only an admin can do that.", 403); const r = await fordSave(env, await readJson(request) || {}); return r.error ? bad(r.error) : json(await fordStatus(env)); }
    if (path === "/fordpro/test" && method === "POST") return C.acc.admin ? json(await fordPull(env, { raw: true })) : bad("Only an admin can do that.", 403);
    if (path === "/fordpro/pull" && method === "POST") return M() || json(await fordPull(env));
    if (path === "/gps/rotate" && method === "POST") return C.acc.admin ? rotateKey(env, C) : bad("Only an admin can do that.", 403);
    if ((m = path.match(/^\/assets\/(\d+)(\/[\w-]+)?$/))) {
      const a = await getAsset(env, +m[1]);
      if (!a) return bad("Not found", 404);
      const sub = m[2] || "";
      if (sub === "" && method === "GET") return assetDetail(env, C, a);
      if (sub === "" && method === "PATCH") return M() || updateAsset(request, env, C, a);
      if (sub === "/checkout" && method === "POST") return checkOut(request, env, C, a);
      if (sub === "/checkin" && method === "POST") return checkIn(request, env, C, a);
      if (sub === "/meter" && method === "POST") return meterReading(request, env, C, a);
      if (sub === "/issues" && method === "POST") return reportIssue(request, env, C, a);
      if (sub === "/service" && method === "POST") return M() || addService(request, env, C, a);
      if (sub === "/schedules" && method === "POST") return M() || saveSchedule(request, env, a, null);
      if (sub === "/files" && method === "POST") return M() || uploadAssetFiles(request, env, C, a);
      if (sub === "/history" && method === "GET") return history(env, a, url);
      if (sub === "/track" && method === "GET") return MAP() || track(env, a, url);
      if (sub === "/training-check" && method === "GET") {
        if (!C.manage) return M();
        const items = url.searchParams.get("items");
        const probe = items !== null ? { ...a, required_training: JSON.stringify(items.split(",").map(int).filter(Boolean)) } : a;
        return json({ missing: await missingTraining(env, probe, int(url.searchParams.get("user"))) });
      }
    }
    if ((m = path.match(/^\/schedules\/(\d+)$/))) {
      const s = await env.DB.prepare("SELECT * FROM fleet_schedules WHERE id = ?").bind(+m[1]).first();
      if (!s) return bad("Not found", 404);
      if (method === "PATCH") return M() || saveSchedule(request, env, await getAsset(env, s.asset_id), s.id);
      if (method === "DELETE") { if (!C.manage) return M(); await env.DB.prepare("UPDATE fleet_schedules SET active = 0 WHERE id = ?").bind(s.id).run(); return json({ ok: true }); }
    }
    if ((m = path.match(/^\/service\/(\d+)$/))) {
      if (method === "PATCH") return M() || editService(request, env, +m[1]);
      if (method === "DELETE") return M() || deleteService(env, +m[1]);
    }
    if ((m = path.match(/^\/issues\/(\d+)$/)) && method === "PATCH") return M() || updateIssue(request, env, C, +m[1]);
    if ((m = path.match(/^\/checkouts\/(\d+)$/)) && method === "GET") return checkoutDetail(env, C, +m[1]);
    if ((m = path.match(/^\/file\/(\d+)$/))) {
      if (method === "GET") return getFile(env, +m[1], url);
      if (method === "DELETE") return M() || deleteFile(env, +m[1]);
    }
    return bad("Not found", 404);
  };
  try {
    return await run();
  } catch (e) {
    if (e && e.code) return bad(e.message, e.code);
    console.log("fleet error", path, String((e && e.stack) || e));
    return bad("Something went wrong. Please try again.", 500);
  }
}

/* ------------------------------------------------------------------ assets */

async function listAssets(env, url) {
  const all = url.searchParams.get("all") === "1";
  const today = nyToday();
  const rows = (await env.DB.prepare(`SELECT a.*,
      c.id AS co_id, c.user_id AS co_user_id, c.user_name AS co_user, c.out_at AS co_out_at, c.job_no AS co_job,
      (SELECT COUNT(*) FROM fleet_issues i WHERE i.asset_id = a.id AND i.status = 'Open') AS open_issues,
      (SELECT MAX(date) FROM fleet_service s WHERE s.asset_id = a.id) AS last_service
    FROM fleet_assets a LEFT JOIN fleet_checkouts c ON c.asset_id = a.id AND c.in_at IS NULL
    ${all ? "" : "WHERE a.active = 1"} ORDER BY a.active DESC, a.kind, a.unit_no, a.name`).all()).results;
  const sched = (await env.DB.prepare("SELECT * FROM fleet_schedules WHERE active = 1").all()).results;
  const ford = await healthMap(env);
  for (const a of rows) {
    const h = ford.get(vinKey(a));
    a.warnings = [...new Set(((h && h.warnings) || []).map((w) => w.short))];
    a.low_tires = h ? h.tires.filter((t) => t.status === "low" || t.status === "very low").length : 0;
    a.low_battery = !!(h && h.battery && h.battery.status !== "ok");
    const ds = schedDue(a, sched.filter((s) => s.asset_id === a.id), today, h).concat(datesDue(a, today));
    const worst = ds.reduce((w, d) => (RANK[d.status] > RANK[w] ? d.status : w), "ok");
    a.due = worst; a.due_items = ds.filter((d) => d.status === "overdue" || d.status === "soon").map((d) => d.name);
  }
  return json({ assets: rows, today });
}

const ASSET_FIELDS = {
  name: (v) => clean(v, 100), unit_no: (v) => nn(v, 30), kind: (v) => (KINDS.includes(v) ? v : "Truck"),
  year: (v) => { const n = int(v); return n && n > 1900 && n < 2100 ? n : null; }, make: (v) => nn(v, 60), model: (v) => nn(v, 80),
  vin: (v) => { const x = normCode(v).replace(/[^A-Z0-9]/g, ""); return x ? x.slice(0, 20) : null; }, serial: (v) => nn(normCode(v), 60), plate: (v) => nn(normCode(v), 20),
  meter_type: (v) => (METERS.includes(v) ? v : "miles"), status: (v) => (STATUSES.includes(v) ? v : "Available"), location: (v) => nn(v, 100),
  assigned_user_id: (v) => int(v), notes: (v) => nn(v, 4000),
  reg_expires: (v) => (okDate(v) ? v : null), insurance_expires: (v) => (okDate(v) ? v : null), inspection_expires: (v) => (okDate(v) ? v : null),
  purchase_date: (v) => (okDate(v) ? v : null), purchase_price: (v) => num(v), needs_photos: (v) => (v === false || v === "0" || v === 0 ? 0 : 1),
  active: (v) => (v === false || v === "0" || v === 0 ? 0 : 1), photo_id: (v) => int(v),
  required_training: (v) => { const ids = (Array.isArray(v) ? v : String(v || "").split(",")).map(int).filter(Boolean); return ids.length ? JSON.stringify([...new Set(ids)]) : null; },
  block_untrained: (v) => (v === true || v === "1" || v === 1 ? 1 : 0),
};
async function createAsset(request, env, C) {
  const b = await readJson(request);
  const v = {};
  for (const [k, f] of Object.entries(ASSET_FIELDS)) if (k in b) v[k] = f(b[k]);
  if (!v.name) return bad("Give it a name, like “Pump truck 2” or “Kubota KX040”.");
  if (v.vin && (await env.DB.prepare("SELECT id FROM fleet_assets WHERE vin = ? AND active = 1").bind(v.vin).first())) return bad("That VIN is already in the fleet.");
  const keys = Object.keys(v);
  const id = (await env.DB.prepare(`INSERT INTO fleet_assets (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).bind(...keys.map((k) => v[k])).run()).meta.last_row_id;
  await env.DB.prepare("UPDATE fleet_assets SET tag = ? WHERE id = ?").bind(`SS-${String(id).padStart(4, "0")}`, id).run();
  const start = num(b.meter);
  if (start !== null) await logMeter(env, { id, meter: null, meter_type: v.meter_type || "miles" }, start, "start", C, false);
  // Starter schedules for common equipment.
  if (b.starter_schedules) {
    const t = v.meter_type || "miles";
    const starter = t === "hours"
      ? [["Engine oil & filter", 250, 12], ["Hydraulic filters", 500, null], ["Grease all fittings", 10, null], ["Air filter", 500, 12]]
      : t === "miles" ? [["Oil & filter", 5000, 6], ["Tire rotation", 7500, null], ["Brakes inspection", 15000, 12], ["DOT annual inspection", null, 12]] : [["Annual inspection", null, 12]];
    await env.DB.batch(starter.map(([n, em, mo]) => env.DB.prepare("INSERT INTO fleet_schedules (asset_id, name, every_meter, every_months) VALUES (?, ?, ?, ?)").bind(id, n, em, mo)));
  }
  return json({ ok: true, id });
}
async function updateAsset(request, env, C, a) {
  const b = await readJson(request);
  const sets = [], vals = [];
  for (const [k, f] of Object.entries(ASSET_FIELDS)) if (k in b) { sets.push(`${k} = ?`); vals.push(f(b[k])); }
  if (sets.some((s) => s.startsWith("name =")) && !vals[sets.findIndex((s) => s.startsWith("name ="))]) return bad("Give it a name.");
  if (sets.length) await env.DB.prepare(`UPDATE fleet_assets SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...vals, a.id).run();
  if ("meter" in b && num(b.meter) !== null && num(b.meter) !== a.meter) await logMeter(env, a, num(b.meter), "office", C, true);
  return json({ ok: true });
}
// Which of this equipment's required training the person isn't signed off on (or has let expire).
async function missingTraining(env, a, userId) {
  let ids = [];
  try { ids = JSON.parse(a.required_training || "[]").map(Number).filter(Boolean); } catch {}
  if (!ids.length) return [];
  const items = (await env.DB.prepare(`SELECT id, name FROM staff_training_items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
  const today = nyToday();
  const have = (await env.DB.prepare(`SELECT item_id FROM staff_training WHERE user_id = ? AND status = 'Trained' AND signed_off_at IS NOT NULL AND (expires_on IS NULL OR expires_on >= ?)`).bind(userId, today).all()).results.map((r) => r.item_id);
  return items.filter((i) => !have.includes(i.id)).map((i) => i.name);
}
async function requiredNames(env, a) {
  let ids = [];
  try { ids = JSON.parse(a.required_training || "[]").map(Number).filter(Boolean); } catch {}
  if (!ids.length) return [];
  return (await env.DB.prepare(`SELECT id, name FROM staff_training_items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
}

async function assetDetail(env, C, a) {
  const today = nyToday();
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);
  const [schedules, service, checkouts, meter, issues, files] = await Promise.all([
    q("SELECT * FROM fleet_schedules WHERE asset_id = ? AND active = 1 ORDER BY name", a.id),
    q("SELECT * FROM fleet_service WHERE asset_id = ? ORDER BY date DESC, id DESC LIMIT 60", a.id),
    q("SELECT * FROM fleet_checkouts WHERE asset_id = ? ORDER BY id DESC LIMIT 40", a.id),
    q("SELECT * FROM fleet_meter WHERE asset_id = ? ORDER BY id DESC LIMIT 40", a.id),
    q("SELECT * FROM fleet_issues WHERE asset_id = ? ORDER BY status = 'Open' DESC, id DESC LIMIT 60", a.id),
    q("SELECT id, kind, ref_id, name, mime, size, by_name, at FROM fleet_files WHERE asset_id = ? ORDER BY id DESC LIMIT 400", a.id),
  ]);
  const dueNow = schedDue(a, schedules, today, a.vin ? (await healthMap(env)).get(vinKey(a)) : null);
  const open = checkouts.find((c) => !c.in_at) || null;
  let assigned = null;
  if (a.assigned_user_id) assigned = await env.DB.prepare("SELECT id, name FROM users WHERE id = ?").bind(a.assigned_user_id).first();
  const cost = await env.DB.prepare("SELECT COALESCE(SUM(cost), 0) total, COALESCE(SUM(CASE WHEN date >= ? THEN cost END), 0) year FROM fleet_service WHERE asset_id = ?").bind(today.slice(0, 4) + "-01-01", a.id).first();
  const gps = await env.DB.prepare("SELECT id, device_id, name, last_lat, last_lng, last_speed, last_at FROM fleet_gps_devices WHERE asset_id = ? AND active = 1 ORDER BY last_at DESC LIMIT 1").bind(a.id).first();
  return json({ asset: a, assigned, open, schedules: dueNow.filter((s) => s.id), dates_due: datesDue(a, today), service, checkouts, meter, issues, files, cost, today, can_manage: C.manage,
    required_training: await requiredNames(env, a), my_missing: await missingTraining(env, a, C.user.id),
    assigned_missing: a.assigned_user_id ? await missingTraining(env, a, a.assigned_user_id) : [], gps: C.manage || C.office ? gps : null,
    ford: await fordProfile(env, a.vin).catch((e) => (console.log("ford profile", String(e)), null)) });
}
async function history(env, a, url) {
  const limit = Math.min(500, int(url.searchParams.get("limit")) || 200);
  const rows = (await env.DB.prepare("SELECT * FROM fleet_checkouts WHERE asset_id = ? ORDER BY id DESC LIMIT ?").bind(a.id, limit).all()).results;
  return json({ checkouts: rows });
}

/* ------------------------------------------------------------------ scanning */

async function lookup(env, url) {
  let code = String(url.searchParams.get("code") || "").trim();
  if (!code) return bad("Scan or type a code.");
  const tagInUrl = code.match(/\/fleet\/?#\/a\/([\w-]+)/i);
  if (tagInUrl) code = tagInUrl[1];
  const c = normCode(code).replace(/[^A-Z0-9-]/g, "");
  // VIN barcodes on imported vehicles often start with an extra "I"; some add a trailing check char.
  const vinish = c.length === 18 && /^I/.test(c) ? c.slice(1) : c;
  const hit = (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  let a = await hit("SELECT id FROM fleet_assets WHERE upper(tag) = ? ORDER BY active DESC LIMIT 1", c)
    || await hit("SELECT id FROM fleet_assets WHERE vin = ? OR vin = ? ORDER BY active DESC LIMIT 1", c, vinish)
    || await hit("SELECT id FROM fleet_assets WHERE upper(replace(serial,' ','')) = ? OR upper(replace(plate,' ','')) = ? OR upper(unit_no) = ? ORDER BY active DESC LIMIT 1", c, c, c);
  if (!a && c.length >= 6 && c.length <= 8) a = await hit("SELECT id FROM fleet_assets WHERE vin LIKE ? AND active = 1 LIMIT 1", "%" + c);
  if (a) return json({ id: a.id });
  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(vinish)) return json({ new_vin: vinish });
  return json({ none: true, code: c });
}
async function decodeVin(vin) {
  vin = normCode(vin);
  try {
    const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`, { cf: { cacheTtl: 86400 } });
    const d = (await res.json()).Results[0] || {};
    const kind = /trailer/i.test(d.VehicleType || "") ? "Trailer" : /truck|incomplete/i.test(d.VehicleType || "") ? "Truck" : d.VehicleType ? "Vehicle" : "";
    return json({ vin, year: int(d.ModelYear), make: d.Make ? d.Make.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) : "", model: d.Model || "",
      trim: [d.Trim, d.Series, d.BodyClass].filter(Boolean).join(" "), kind, gvwr: d.GVWR || "", engine: [d.DisplacementL && `${(+d.DisplacementL).toFixed(1)}L`, d.FuelTypePrimary].filter(Boolean).join(" "),
      error: d.ErrorCode && d.ErrorCode !== "0" ? (d.ErrorText || "").split(";")[0] : "" });
  } catch (e) { return bad("Couldn't decode that VIN right now. Fill in the details by hand.", 502); }
}

/* ------------------------------------------------------------------ check out / in */

async function checkOut(request, env, C, a) {
  if (!a.active) return bad("This one is retired.");
  const fd = await request.formData();
  // The office can check something out to someone else (assigning it for the day).
  let who = { id: C.user.id, name: C.user.name, email: C.user.email };
  const forId = int(fd.get("for_user"));
  if (forId && forId !== C.user.id) {
    if (!C.manage) return bad("Only the office can check equipment out to someone else.", 403);
    const u = await env.DB.prepare("SELECT id, name, email FROM users WHERE id = ? AND active = 1").bind(forId).first();
    if (!u) return bad("Pick who's taking it.");
    who = u;
  }
  const missing = await missingTraining(env, a, who.id);
  if (missing.length && a.block_untrained && !(C.manage && fd.get("force") === "1"))
    return bad(`${who.id === C.user.id ? "You're" : who.name + " is"} not signed off on: ${missing.join(", ")}. The office has to sign off the training before this can be checked out.`, 403);
  const open = await openCheckout(env, a.id);
  if (open) {
    if (open.user_id === who.id) return bad(`${who.id === C.user.id ? "You already have" : who.name + " already has"} this checked out.`);
    if (!(C.manage && fd.get("force") === "1")) return bad(`${open.user_name} has this checked out since ${open.out_at.slice(5, 16)}. They need to check it in first, or the office can.`);
    await env.DB.prepare("UPDATE fleet_checkouts SET in_at = datetime('now'), in_by = ?, in_note = 'Checked in by the office' WHERE id = ?").bind(C.user.name, open.id).run();
  }
  if (a.status !== "Available" && !(C.manage && fd.get("force") === "1")) return bad(`This is marked “${a.status}”. Ask the office before using it.`);
  const photos = filesOf(fd, "photo");
  if (a.needs_photos && !photos.length) return bad("Take at least one photo of it before you head out.");
  const meter = num(fd.get("meter"));
  if (a.meter_type !== "none" && meter === null) return bad(`Enter the ${a.meter_type === "hours" ? "hour meter" : "odometer"} reading.`);
  if (a.meter_type !== "none") await logMeter(env, a, meter, "check-out", C, false);
  let checks = null;
  try { const x = JSON.parse(String(fd.get("checks") || "null")); if (x && typeof x === "object") checks = JSON.stringify(x); } catch {}
  const id = (await env.DB.prepare("INSERT INTO fleet_checkouts (asset_id, user_id, user_name, out_meter, out_note, out_checks, job_no, untrained, out_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(a.id, who.id, who.name, a.meter_type === "none" ? null : meter, nn(fd.get("note"), 1000), checks, nn(fd.get("job_no"), 30),
      missing.length ? missing.join(", ") : null, who.id !== C.user.id ? C.user.name : null).run()).meta.last_row_id;
  if (missing.length)
    C.ctx.waitUntil(notify(env, `${who.name} took ${a.name} without training sign-off`, "Checked out without training sign-off",
      [["Equipment", a.name], ["Checked out to", who.name], ["Not signed off on", missing.join(", ")], ["By", who.id !== C.user.id ? C.user.name : ""]],
      `${C.origin}/staff/#/e/${who.id}/training`));
  await saveFiles(env, C, a.id, "out", id, photos);
  const failed = checks ? Object.entries(JSON.parse(checks)).filter(([, v]) => v === false).map(([k]) => k) : [];
  if (failed.length) {
    const text = `Pre-use check: ${failed.join(", ")}${fd.get("note") ? ` — ${clean(fd.get("note"), 500)}` : ""}`;
    await env.DB.prepare("INSERT INTO fleet_issues (asset_id, text, severity, reported_by, checkout_id) VALUES (?, ?, 'Minor', ?, ?)").bind(a.id, text, who.name, id).run();
    C.ctx.waitUntil(notify(env, `${a.name}: problem found at check-out`, "Problem found at check-out", [["Equipment", a.name], ["By", who.name], ["Found", text]], `${C.origin}/fleet/#/a/${a.id}`));
  }
  return json({ ok: true, id, untrained: missing });
}
async function checkIn(request, env, C, a) {
  const open = await openCheckout(env, a.id);
  if (!open) return bad("This isn't checked out.");
  if (open.user_id !== C.user.id && !C.manage) return bad(`${open.user_name} has this. Only they or the office can check it in.`, 403);
  const fd = await request.formData();
  const meter = num(fd.get("meter"));
  if (a.meter_type !== "none" && meter === null) return bad(`Enter the ${a.meter_type === "hours" ? "hour meter" : "odometer"} reading.`);
  if (a.meter_type !== "none") {
    if (open.out_meter !== null && meter < open.out_meter) return bad(`That's lower than when it went out (${fmtMeter(open.out_meter, a.meter_type)}).`);
    const used = open.out_meter === null ? 0 : meter - open.out_meter;
    if (used > (a.meter_type === "hours" ? 24 * 7 : 3000) && fd.get("confirm_big") !== "1")
      return bad(`That's ${fmtMeter(used, a.meter_type)} since check-out. If that's right, tick “Yes, that's right” and save again.`, 409);
    await logMeter(env, a, meter, "check-in", C, false);
  }
  const problem = nn(fd.get("problem"), 2000);
  const down = fd.get("down") === "1";
  await env.DB.prepare("UPDATE fleet_checkouts SET in_at = datetime('now'), in_meter = ?, in_note = ?, in_by = ?, problem = ? WHERE id = ?")
    .bind(a.meter_type === "none" ? null : meter, nn(fd.get("note"), 1000), C.user.name, problem, open.id).run();
  await saveFiles(env, C, a.id, "in", open.id, filesOf(fd, "photo"));
  if (problem) {
    const iid = (await env.DB.prepare("INSERT INTO fleet_issues (asset_id, text, severity, reported_by, checkout_id) VALUES (?, ?, ?, ?, ?)")
      .bind(a.id, problem, down ? "Unsafe" : "Minor", C.user.name, open.id).run()).meta.last_row_id;
    await saveFiles(env, C, a.id, "issue", iid, filesOf(fd, "problem_photo"));
    if (down) await env.DB.prepare("UPDATE fleet_assets SET status = 'Down for repair' WHERE id = ?").bind(a.id).run();
    C.ctx.waitUntil(notify(env, `${a.name}: ${down ? "DOWN – " : ""}problem reported`, down ? "Equipment taken out of service" : "Problem reported at check-in",
      [["Equipment", a.name], ["Reported by", C.user.name], ["Problem", problem], ["Status", down ? "Down for repair" : "Still available"]], `${C.origin}/fleet/#/a/${a.id}`));
  }
  return json({ ok: true });
}
async function meterReading(request, env, C, a) {
  const b = await readJson(request);
  const v = num(b.value);
  if (v === null) return bad("Enter the reading.");
  await logMeter(env, a, v, "reading", C, !!b.allow_lower);
  return json({ ok: true });
}
async function mine(env, C) {
  const rows = (await env.DB.prepare(`SELECT c.*, a.name, a.unit_no, a.kind, a.meter_type, a.meter, a.photo_id FROM fleet_checkouts c JOIN fleet_assets a ON a.id = c.asset_id
    WHERE c.user_id = ? AND c.in_at IS NULL ORDER BY c.out_at`).bind(C.user.id).all()).results;
  const recent = (await env.DB.prepare(`SELECT c.asset_id, a.name, a.unit_no, a.kind, MAX(c.out_at) last FROM fleet_checkouts c JOIN fleet_assets a ON a.id = c.asset_id
    WHERE c.user_id = ? AND a.active = 1 GROUP BY c.asset_id ORDER BY last DESC LIMIT 8`).bind(C.user.id).all()).results;
  const assigned = (await env.DB.prepare(`SELECT a.id, a.name, a.unit_no, a.kind, a.photo_id, a.status, c.user_name AS co_user FROM fleet_assets a
    LEFT JOIN fleet_checkouts c ON c.asset_id = a.id AND c.in_at IS NULL WHERE a.active = 1 AND a.assigned_user_id = ? ORDER BY a.name`).bind(C.user.id).all()).results;
  return json({ out: rows, recent, assigned, today: nyToday() });
}
async function checkouts(env, C, url) {
  const where = [], b = [];
  if (!C.manage) { where.push("c.user_id = ?"); b.push(C.user.id); }
  if (url.searchParams.get("open") === "1") where.push("c.in_at IS NULL");
  const from = url.searchParams.get("from"), to = url.searchParams.get("to");
  if (okDate(from)) { where.push("c.out_at >= ?"); b.push(from + " 05:00:00"); }
  if (okDate(to)) { where.push("c.out_at < ?"); b.push(addDays(to, 1) + " 05:00:00"); }
  const uid = int(url.searchParams.get("user"));
  if (uid && C.manage) { where.push("c.user_id = ?"); b.push(uid); }
  const rows = (await env.DB.prepare(`SELECT c.*, a.name, a.unit_no, a.kind, a.meter_type,
      (SELECT COUNT(*) FROM fleet_files f WHERE f.ref_id = c.id AND f.kind IN ('out','in')) AS photos
    FROM fleet_checkouts c JOIN fleet_assets a ON a.id = c.asset_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY c.id DESC LIMIT 300`).bind(...b).all()).results;
  return json({ checkouts: rows, today: nyToday() });
}
async function checkoutDetail(env, C, id) {
  const c = await env.DB.prepare("SELECT c.*, a.name, a.meter_type FROM fleet_checkouts c JOIN fleet_assets a ON a.id = c.asset_id WHERE c.id = ?").bind(id).first();
  if (!c || !(C.manage || c.user_id === C.user.id)) return bad("Not found", 404);
  const files = (await env.DB.prepare("SELECT id, kind, name, mime, by_name, at FROM fleet_files WHERE ref_id = ? AND kind IN ('out','in') AND asset_id = ? ORDER BY id").bind(id, c.asset_id).all()).results;
  return json({ checkout: c, files });
}
async function people(env) {
  const rows = (await env.DB.prepare("SELECT id, name FROM users WHERE active = 1 AND role != 'inspector' ORDER BY name").all()).results;
  return json({ people: rows });
}

/* ------------------------------------------------------------------ issues */

async function reportIssue(request, env, C, a) {
  const fd = await request.formData();
  const text = clean(fd.get("text"), 2000);
  if (!text) return bad("Describe the problem.");
  const down = fd.get("down") === "1";
  const id = (await env.DB.prepare("INSERT INTO fleet_issues (asset_id, text, severity, reported_by) VALUES (?, ?, ?, ?)").bind(a.id, text, down ? "Unsafe" : "Minor", C.user.name).run()).meta.last_row_id;
  await saveFiles(env, C, a.id, "issue", id, filesOf(fd, "photo"));
  if (down) await env.DB.prepare("UPDATE fleet_assets SET status = 'Down for repair' WHERE id = ?").bind(a.id).run();
  C.ctx.waitUntil(notify(env, `${a.name}: ${down ? "DOWN – " : ""}problem reported`, down ? "Equipment taken out of service" : "Problem reported",
    [["Equipment", a.name], ["Reported by", C.user.name], ["Problem", text]], `${C.origin}/fleet/#/a/${a.id}`));
  return json({ ok: true, id });
}
async function allIssues(env, url) {
  const open = url.searchParams.get("status") !== "all";
  const rows = (await env.DB.prepare(`SELECT i.*, a.name, a.unit_no, a.vin, a.photo_id, a.kind, a.status AS asset_status FROM fleet_issues i JOIN fleet_assets a ON a.id = i.asset_id
    WHERE a.active = 1 ${open ? "AND i.status = 'Open'" : ""} ORDER BY i.severity = 'Unsafe' DESC, i.id DESC LIMIT 300`).all()).results;
  // Low tires straight from the trucks, and anything marked down.
  const assets = (await env.DB.prepare("SELECT id, name, unit_no, vin, photo_id, kind, status FROM fleet_assets WHERE active = 1 ORDER BY name").all()).results;
  const ford = await healthMap(env), tires = [], batteries = [];
  for (const a of assets) {
    const h = ford.get(vinKey(a)), b = h && h.battery;
    if (b && b.status !== "ok") batteries.push({ ...a, ...b, very: b.status === "very low", battery_status: b.status, status: a.status,
      todo: b.status === "very low" ? "Charge or jump it before it's needed; it may not start. Have the battery and alternator tested today." : "Charge it, and check that nothing was left on. If it's low again in a day or two, have the battery and alternator tested." });
    const low = h ? h.tires.filter((t) => t.status === "low" || t.status === "very low") : [];
    if (!low.length) continue;
    const very = low.some((t) => t.status === "very low");
    // A tire problem already reported and marked fixed lately: it may not have held.
    const before = await env.DB.prepare("SELECT text, reported_at, status, fixed_at FROM fleet_issues WHERE asset_id = ? AND status = 'Fixed' AND (text LIKE '%tire%' OR text LIKE '%flat%') AND fixed_at > datetime('now', '-30 days') ORDER BY id DESC LIMIT 1").bind(a.id).first();
    tires.push({ ...a, very, tires: low.map((t) => ({ ...t, add: t.want ? Math.max(1, t.want - t.psi) : null })), todo: TIRE_TODO[very ? "very low" : "low"], before });
  }
  tires.sort((x, y) => y.very - x.very);
  batteries.sort((x, y) => x.volts - y.volts);
  return json({ issues: rows, tires, batteries, down: assets.filter((a) => a.status !== "Available") });
}
async function updateIssue(request, env, C, id) {
  const b = await readJson(request);
  const i = await env.DB.prepare("SELECT * FROM fleet_issues WHERE id = ?").bind(id).first();
  if (!i) return bad("Not found", 404);
  const fixed = b.status === "Fixed";
  await env.DB.prepare("UPDATE fleet_issues SET status = ?, fixed_at = ?, fixed_by = ?, fix_note = ? WHERE id = ?")
    .bind(fixed ? "Fixed" : "Open", fixed ? nowUtc() : null, fixed ? C.user.name : null, nn(b.fix_note, 1000), id).run();
  if (fixed && b.available) await env.DB.prepare("UPDATE fleet_assets SET status = 'Available' WHERE id = ?").bind(i.asset_id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ service & schedules */

async function addService(request, env, C, a) {
  const fd = await request.formData();
  const g = (k) => fd.get(k);
  const date = okDate(g("date")) ? g("date") : nyToday();
  const title = clean(g("title"), 200);
  if (!title) return bad("What was done? e.g. “Oil & filter change”.");
  const meter = num(g("meter"));
  const schedIds = String(g("schedule_ids") || "").split(",").map(int).filter(Boolean);
  const id = (await env.DB.prepare(`INSERT INTO fleet_service (asset_id, date, meter, kind, title, details, parts, vendor, cost, done_by, schedule_ids, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(a.id, date, meter, SERVICE_KINDS.includes(g("kind")) ? g("kind") : "Scheduled maintenance", title, nn(g("details"), 4000), nn(g("parts"), 2000), nn(g("vendor"), 120),
      num(g("cost")), nn(g("done_by"), 100) || C.user.name, schedIds.join(",") || null, C.user.name).run()).meta.last_row_id;
  if (meter !== null && a.meter_type !== "none" && (a.meter === null || meter >= a.meter)) await logMeter(env, a, meter, "service", C, false);
  const stmts = [];
  for (const sid of schedIds) stmts.push(env.DB.prepare("UPDATE fleet_schedules SET last_date = ?, last_meter = COALESCE(?, last_meter) WHERE id = ? AND asset_id = ?").bind(date, meter, sid, a.id));
  for (const iid of String(g("issue_ids") || "").split(",").map(int).filter(Boolean))
    stmts.push(env.DB.prepare("UPDATE fleet_issues SET status = 'Fixed', fixed_at = ?, fixed_by = ?, fix_note = ?, service_id = ? WHERE id = ? AND asset_id = ?").bind(nowUtc(), C.user.name, title, id, iid, a.id));
  if (g("available") === "1") stmts.push(env.DB.prepare("UPDATE fleet_assets SET status = 'Available' WHERE id = ?").bind(a.id));
  if (stmts.length) await env.DB.batch(stmts);
  await saveFiles(env, C, a.id, "service", id, filesOf(fd));
  return json({ ok: true, id });
}
async function editService(request, env, id) {
  const b = await readJson(request);
  const s = await env.DB.prepare("SELECT * FROM fleet_service WHERE id = ?").bind(id).first();
  if (!s) return bad("Not found", 404);
  await env.DB.prepare("UPDATE fleet_service SET date = ?, meter = ?, kind = ?, title = ?, details = ?, parts = ?, vendor = ?, cost = ?, done_by = ? WHERE id = ?")
    .bind(okDate(b.date) ? b.date : s.date, num(b.meter), SERVICE_KINDS.includes(b.kind) ? b.kind : s.kind, clean(b.title, 200) || s.title, nn(b.details, 4000), nn(b.parts, 2000),
      nn(b.vendor, 120), num(b.cost), nn(b.done_by, 100), id).run();
  return json({ ok: true });
}
async function deleteService(env, id) {
  const files = (await env.DB.prepare("SELECT r2_key FROM fleet_files WHERE kind = 'service' AND ref_id = ?").bind(id).all()).results;
  for (const f of files) await bucket(env).delete(f.r2_key).catch(() => {});
  await env.DB.batch([env.DB.prepare("DELETE FROM fleet_files WHERE kind = 'service' AND ref_id = ?").bind(id), env.DB.prepare("DELETE FROM fleet_service WHERE id = ?").bind(id)]);
  return json({ ok: true });
}
async function saveSchedule(request, env, a, id) {
  const b = await readJson(request);
  const name = clean(b.name, 120);
  if (!name) return bad("Name it, e.g. “Oil & filter”.");
  const em = num(b.every_meter), mo = int(b.every_months);
  if (!em && !mo) return bad(`Set how often: every so many ${a.meter_type === "hours" ? "hours" : "miles"}, months, or both.`);
  const vals = [name, em || null, mo || null, okDate(b.last_date) ? b.last_date : null, num(b.last_meter), nn(b.notes, 1000)];
  if (id) await env.DB.prepare("UPDATE fleet_schedules SET name = ?, every_meter = ?, every_months = ?, last_date = ?, last_meter = ?, notes = ? WHERE id = ?").bind(...vals, id).run();
  else id = (await env.DB.prepare("INSERT INTO fleet_schedules (name, every_meter, every_months, last_date, last_meter, notes, asset_id) VALUES (?,?,?,?,?,?,?)").bind(...vals, a.id).run()).meta.last_row_id;
  return json({ ok: true, id });
}
async function dueList(env) {
  const today = nyToday();
  const assets = (await env.DB.prepare("SELECT * FROM fleet_assets WHERE active = 1").all()).results;
  const sched = (await env.DB.prepare("SELECT * FROM fleet_schedules WHERE active = 1").all()).results;
  const ford = await healthMap(env), out = [];
  for (const a of assets) {
    const who = { asset_id: a.id, asset: a.name, unit_no: a.unit_no, vin: a.vin, photo_id: a.photo_id, kind: a.kind, meter_type: a.meter_type, meter: a.meter };
    for (const d of schedDue(a, sched.filter((x) => x.asset_id === a.id), today, ford.get(vinKey(a)))) {
      if (d.status !== "ok") out.push({ ...who, ...d, asset_id: a.id, schedule_id: d.id, todo: todoOf(d),
        needs_meter: d.status === "unknown" && !!d.every_meter && d.last_meter !== null && a.meter === null });
    }
    for (const d of datesDue(a, today)) out.push({ ...who, ...d, paper: true, todo: todoOf(d) });
  }
  return out.sort((x, y) => RANK[y.status] - RANK[x.status] || (x.left_days ?? 9e9) - (y.left_days ?? 9e9));
}

/* ------------------------------------------------------------------ files */

async function uploadAssetFiles(request, env, C, a) {
  const fd = await request.formData();
  const kind = ["photo", "doc", "service", "issue"].includes(fd.get("kind")) ? fd.get("kind") : "doc";
  const ids = await saveFiles(env, C, a.id, kind, int(fd.get("ref_id")), filesOf(fd));
  if (kind === "photo" && ids.length && (fd.get("main") === "1" || !a.photo_id)) await env.DB.prepare("UPDATE fleet_assets SET photo_id = ? WHERE id = ?").bind(ids[0], a.id).run();
  return json({ ok: true, ids });
}
async function getFile(env, id, url) {
  const f = await env.DB.prepare("SELECT * FROM fleet_files WHERE id = ?").bind(id).first();
  if (!f) return bad("Not found", 404);
  const obj = await bucket(env).get(f.r2_key);
  if (!obj) return bad("That file is missing.", 404);
  return new Response(obj.body, { headers: {
    "Content-Type": f.mime || "application/octet-stream",
    "Content-Disposition": `${url.searchParams.get("dl") === "1" ? "attachment" : "inline"}; filename="${safeName(f.name).replace(/"/g, "")}"`,
    "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff",
  } });
}
async function deleteFile(env, id) {
  const f = await env.DB.prepare("SELECT r2_key, asset_id FROM fleet_files WHERE id = ?").bind(id).first();
  if (!f) return bad("Not found", 404);
  await bucket(env).delete(f.r2_key).catch(() => {});
  await env.DB.batch([env.DB.prepare("DELETE FROM fleet_files WHERE id = ?").bind(id), env.DB.prepare("UPDATE fleet_assets SET photo_id = NULL WHERE id = ? AND photo_id = ?").bind(f.asset_id, id)]);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ GPS tracking */
// Any tracker or app that speaks the OsmAnd / Traccar Client protocol, or a Traccar server forwarding positions, posts to
//   https://<site>/api/fleet/gps/<key>?id=<device id>&lat=..&lon=..&timestamp=..&speed=<knots>&bearing=..&batt=..
// or POSTs JSON (Traccar Client 8+ body, Traccar forward {position, device}, or {id, lat, lng, speed_mph, heading, time}).

async function gpsKey(env, create) {
  const r = await env.DB.prepare("SELECT value FROM fleet_settings WHERE key = 'gps_key'").first();
  if (r || !create) return r && r.value;
  const k = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("INSERT OR IGNORE INTO fleet_settings (key, value) VALUES ('gps_key', ?)").bind(k).run();
  return (await env.DB.prepare("SELECT value FROM fleet_settings WHERE key = 'gps_key'").first()).value;
}
const pickNum = (...v) => { for (const x of v) { const n = num(x); if (n !== null) return n; } return null; };
function toIso(t) {
  if (t === null || t === undefined || t === "") return null;
  const n = Number(t);
  const d = Number.isFinite(n) ? new Date(n > 1e12 ? n : n * 1000) : new Date(String(t));
  return isNaN(d) ? null : d.toISOString().slice(0, 19).replace("T", " ");
}
async function gpsIngest(request, env, url, key) {
  const want = await gpsKey(env, false);
  if (!want || key !== want) return bad("Unknown key", 403);
  const q = Object.fromEntries(url.searchParams);
  let b = {};
  if (request.method === "POST") {
    const ct = request.headers.get("content-type") || "";
    try {
      if (ct.includes("json")) b = await request.json();
      else { const t = await request.text(); b = Object.fromEntries(new URLSearchParams(t)); }
    } catch {}
  }
  const loc = b.location || {}, coords = loc.coords || {}, pos = b.position || {}, dev = b.device || {};
  const deviceId = String(q.id || q.deviceid || q.device_id || b.device_id || b.id || b.deviceId || dev.uniqueId || "").trim().slice(0, 80);
  const lat = pickNum(q.lat, b.lat, b.latitude, coords.latitude, pos.latitude);
  const lng = pickNum(q.lon, q.lng, b.lon, b.lng, b.longitude, coords.longitude, pos.longitude);
  if (!deviceId || lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return bad("Need id, lat and lon.");
  // Speed: OsmAnd and Traccar send knots; Traccar Client JSON sends m/s; generic JSON may send mph.
  let mph = null;
  if (num(b.speed_mph) !== null) mph = num(b.speed_mph);
  else if (num(coords.speed) !== null) mph = num(coords.speed) * 2.23694;
  else { const kn = pickNum(q.speed, pos.speed, b.speed); if (kn !== null) mph = kn * 1.15078; }
  const heading = pickNum(q.bearing, q.heading, b.heading, b.bearing, coords.heading, pos.course);
  const at = toIso(q.timestamp || b.timestamp || loc.timestamp || pos.fixTime || pos.deviceTime || b.time) || nowUtc();
  const batt = pickNum(q.batt, b.batt, loc.battery && loc.battery.level !== undefined ? loc.battery.level * 100 : null, pos.attributes && pos.attributes.batteryLevel);
  const ign = q.ignition !== undefined ? (q.ignition === "true" || q.ignition === "1" ? 1 : 0) : pos.attributes && pos.attributes.ignition !== undefined ? (pos.attributes.ignition ? 1 : 0) : null;
  let d = await env.DB.prepare("SELECT id, asset_id, active, last_at FROM fleet_gps_devices WHERE device_id = ?").bind(deviceId).first();
  if (!d) {
    const r = await env.DB.prepare("INSERT INTO fleet_gps_devices (device_id, name) VALUES (?, ?)").bind(deviceId, clean(dev.name, 80) || null).run();
    d = { id: r.meta.last_row_id, asset_id: null, active: 1 };
  }
  if (!d.active) return json({ ok: true, ignored: true });
  const newer = !d.last_at || at >= d.last_at;
  const stmts = [env.DB.prepare("INSERT INTO fleet_gps_points (device_id, asset_id, lat, lng, speed, heading, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(d.id, d.asset_id, lat, lng, mph, heading, at)];
  if (newer) stmts.push(env.DB.prepare("UPDATE fleet_gps_devices SET last_lat = ?, last_lng = ?, last_speed = ?, last_heading = ?, last_at = ?, last_battery = COALESCE(?, last_battery), ignition = COALESCE(?, ignition) WHERE id = ?")
    .bind(lat, lng, mph, heading, at, batt, ign, d.id));
  if (Math.random() < 0.005) stmts.push(env.DB.prepare("DELETE FROM fleet_gps_points WHERE at < datetime('now', '-120 days')"));
  await env.DB.batch(stmts);
  return json({ ok: true });
}
async function gpsSetup(env, C) {
  const key = await gpsKey(env, true);
  const devices = (await env.DB.prepare(`SELECT d.*, a.name AS asset_name FROM fleet_gps_devices d LEFT JOIN fleet_assets a ON a.id = d.asset_id ORDER BY d.asset_id IS NULL DESC, a.name, d.device_id`).all()).results;
  return json({ url: `${C.origin}/api/fleet/gps/${key}`, host: new URL(C.origin).host, key, devices });
}
async function saveDevice(request, env, id) {
  const b = await readJson(request);
  const did = clean(b.device_id, 80);
  if (!id) {
    if (!did) return bad("Enter the device's ID (IMEI or the identifier set in the tracker app).");
    if (await env.DB.prepare("SELECT 1 FROM fleet_gps_devices WHERE device_id = ?").bind(did).first()) return bad("That device ID is already listed.");
    id = (await env.DB.prepare("INSERT INTO fleet_gps_devices (device_id, name, asset_id) VALUES (?, ?, ?)").bind(did, nn(b.name, 80), int(b.asset_id)).run()).meta.last_row_id;
    return json({ ok: true, id });
  }
  const d = await env.DB.prepare("SELECT * FROM fleet_gps_devices WHERE id = ?").bind(id).first();
  if (!d) return bad("Not found", 404);
  const asset = "asset_id" in b ? int(b.asset_id) : d.asset_id;
  await env.DB.prepare("UPDATE fleet_gps_devices SET name = ?, asset_id = ?, active = ? WHERE id = ?").bind("name" in b ? nn(b.name, 80) : d.name, asset, b.active === false ? 0 : 1, id).run();
  if (asset !== d.asset_id) await env.DB.prepare("UPDATE fleet_gps_points SET asset_id = ? WHERE device_id = ? AND at >= datetime('now', '-1 day')").bind(asset, id).run();
  return json({ ok: true });
}
async function deleteDevice(env, id) {
  await env.DB.batch([env.DB.prepare("DELETE FROM fleet_gps_points WHERE device_id = ?").bind(id), env.DB.prepare("DELETE FROM fleet_gps_devices WHERE id = ?").bind(id)]);
  return json({ ok: true });
}
async function rotateKey(env, C) {
  await env.DB.prepare("DELETE FROM fleet_settings WHERE key = 'gps_key'").run();
  return gpsSetup(env, C);
}
const ageMin = (at) => (at ? (Date.now() - Date.parse(at.replace(" ", "T") + "Z")) / 60000 : Infinity);
async function mapData(env) {
  // Ford Pro trucks: fresh positions while someone is watching the map (at most once a minute).
  try { await Promise.race([fordPull(env, { minGapSec: 60 }), new Promise((r) => setTimeout(r, 8000))]); } catch (e) { console.log("ford pull on map", String(e)); }
  const rows = (await env.DB.prepare(`SELECT a.id, a.name, a.unit_no, a.kind, a.status, a.photo_id, d.last_lat AS lat, d.last_lng AS lng, d.last_speed AS speed, d.last_heading AS heading,
      d.last_at, d.last_battery AS battery, d.ignition, d.device_id, c.user_name AS driver
    FROM fleet_assets a JOIN fleet_gps_devices d ON d.asset_id = a.id AND d.active = 1 AND d.last_at IS NOT NULL
    LEFT JOIN fleet_checkouts c ON c.asset_id = a.id AND c.in_at IS NULL
    WHERE a.active = 1 ORDER BY d.last_at DESC`).all()).results;
  const seen = new Set(), vehicles = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue; seen.add(r.id);
    const age = ageMin(r.last_at);
    r.state = age > 30 ? "offline" : (r.speed || 0) > 3 ? "moving" : "stopped";
    r.age_min = Math.round(age);
    vehicles.push(r);
  }
  const tracked = (await env.DB.prepare("SELECT COUNT(DISTINCT asset_id) n FROM fleet_gps_devices WHERE asset_id IS NOT NULL AND active = 1").first()).n;
  const unlinked = (await env.DB.prepare("SELECT COUNT(*) n FROM fleet_gps_devices WHERE asset_id IS NULL AND active = 1").first()).n;
  const alerts = (await env.DB.prepare(`SELECT al.*, a.name AS asset_name FROM fleet_alerts al LEFT JOIN fleet_assets a ON a.id = al.asset_id WHERE al.status != 'Resolved' ORDER BY al.at DESC`).all()).results;
  return json({ vehicles, alerts, tracked, unlinked, at: nowUtc() });
}
async function track(env, a, url) {
  const day = okDate(url.searchParams.get("date")) ? url.searchParams.get("date") : nyToday();
  // Eastern time day, close enough for a trail (ignores the DST hour).
  const pts = (await env.DB.prepare("SELECT lat, lng, speed, at FROM fleet_gps_points WHERE asset_id = ? AND at >= ? AND at < ? ORDER BY at LIMIT 5000")
    .bind(a.id, day + " 05:00:00", addDays(day, 1) + " 05:00:00").all()).results;
  return json({ date: day, points: pts });
}

/* ------------------------------------------------------------------ "Get help" alerts */

const ALERT_KINDS = ["Breakdown", "Accident", "Flat tire", "Stuck", "Injury", "Other"];
const alertTo = (env) => String(env.FLEET_ALERT_SMS || "").split(",").map(e164).filter(Boolean);
const mapsLink = (lat, lng) => (lat !== null && lat !== undefined ? `https://maps.google.com/?q=${lat},${lng}` : "");
async function createAlert(request, env, C) {
  const b = await readJson(request);
  const kind = ALERT_KINDS.includes(b.kind) ? b.kind : "Other";
  const lat = num(b.lat), lng = num(b.lng);
  const ok = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  let assetId = int(b.asset_id);
  if (!assetId) { const o = await env.DB.prepare("SELECT asset_id FROM fleet_checkouts WHERE user_id = ? AND in_at IS NULL ORDER BY id DESC LIMIT 1").bind(C.user.id).first(); if (o) assetId = o.asset_id; }
  const a = assetId ? await getAsset(env, assetId) : null;
  const prof = await env.DB.prepare("SELECT phone FROM staff_profiles WHERE user_id = ?").bind(C.user.id).first().catch(() => null);
  const phone = nn(b.phone, 40) || (prof && prof.phone) || null;
  const note = nn(b.note, 1000);
  const id = (await env.DB.prepare(`INSERT INTO fleet_alerts (user_id, user_name, phone, asset_id, kind, note, lat, lng, accuracy, first_lat, first_lng, loc_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(C.user.id, C.user.name, phone, a ? a.id : null, kind, note, ok ? lat : null, ok ? lng : null, num(b.accuracy), ok ? lat : null, ok ? lng : null, ok ? nowUtc() : null).run()).meta.last_row_id;
  if (a && kind !== "Injury") {
    const iid = (await env.DB.prepare("INSERT INTO fleet_issues (asset_id, text, severity, reported_by) VALUES (?, ?, ?, ?)")
      .bind(a.id, `Help requested: ${kind}${note ? " — " + note : ""}`, kind === "Accident" ? "Unsafe" : "Minor", C.user.name).run()).meta.last_row_id;
    await env.DB.prepare("UPDATE fleet_alerts SET issue_id = ? WHERE id = ?").bind(iid, id).run();
  }
  const where = ok ? mapsLink(lat, lng) : "Location not shared";
  const link = `${C.origin}/fleet/#/map`;
  const sms = `HELP NEEDED – ${C.user.name}: ${kind}${a ? ` (${a.name})` : ""}${note ? `. ${note}` : ""}. ${ok ? "Location: " + where : "No location shared."}${phone ? ` Call ${phone}.` : ""} Map: ${link}`;
  C.ctx.waitUntil((async () => {
    await notify(env, `HELP NEEDED: ${C.user.name} – ${kind}`, `${C.user.name} needs help`,
      [["What", kind], ["Equipment", a ? a.name : ""], ["Note", note || ""], ["Location", where], ["Phone", phone || ""], ["Sent", new Date().toLocaleString("en-US", { timeZone: "America/New_York" })]], link);
    if (twilioOn(env)) for (const to of alertTo(env)) { const r = await twilioSend(env, to, sms.slice(0, 600), C.origin); if (!r.ok) console.log("alert sms", to, r.error); }
  })());
  return json({ ok: true, id, texted: twilioOn(env) && alertTo(env).length > 0 });
}
async function myAlerts(env, C) {
  const rows = (await env.DB.prepare(`SELECT al.*, a.name AS asset_name FROM fleet_alerts al LEFT JOIN fleet_assets a ON a.id = al.asset_id
    WHERE al.user_id = ? AND (al.status != 'Resolved' OR al.resolved_at >= datetime('now', '-1 day')) ORDER BY al.id DESC LIMIT 5`).bind(C.user.id).all()).results;
  const out = (await env.DB.prepare(`SELECT a.id, a.name FROM fleet_checkouts c JOIN fleet_assets a ON a.id = c.asset_id WHERE c.user_id = ? AND c.in_at IS NULL`).bind(C.user.id).all()).results;
  const assets = (await env.DB.prepare("SELECT id, name, unit_no FROM fleet_assets WHERE active = 1 ORDER BY name").all()).results;
  return json({ alerts: rows, out, assets, kinds: ALERT_KINDS });
}
async function listAlerts(env, url) {
  const all = url.searchParams.get("all") === "1";
  const rows = (await env.DB.prepare(`SELECT al.*, a.name AS asset_name FROM fleet_alerts al LEFT JOIN fleet_assets a ON a.id = al.asset_id
    ${all ? "WHERE al.at >= datetime('now', '-60 days')" : "WHERE al.status != 'Resolved'"} ORDER BY al.id DESC LIMIT 200`).all()).results;
  return json({ alerts: rows });
}
async function updateAlert(request, env, C, id) {
  const b = await readJson(request);
  const al = await env.DB.prepare("SELECT * FROM fleet_alerts WHERE id = ?").bind(id).first();
  const officeSide = C.office || C.manage;
  if (!al || !(al.user_id === C.user.id || officeSide)) return bad("Not found", 404);
  // The employee's phone keeps sending its position while help is on the way.
  if (b.lat !== undefined && al.user_id === C.user.id) {
    const lat = num(b.lat), lng = num(b.lng);
    if (lat !== null && lng !== null && al.status !== "Resolved")
      await env.DB.prepare("UPDATE fleet_alerts SET lat = ?, lng = ?, accuracy = ?, loc_at = datetime('now'), first_lat = COALESCE(first_lat, ?), first_lng = COALESCE(first_lng, ?) WHERE id = ?")
        .bind(lat, lng, num(b.accuracy), lat, lng, id).run();
    return json({ ok: true });
  }
  if (b.cancel && al.user_id === C.user.id) {
    await env.DB.prepare("UPDATE fleet_alerts SET status = 'Resolved', resolved_by = ?, resolved_at = datetime('now'), resolve_note = 'Cancelled — no longer needs help' WHERE id = ?").bind(C.user.name, id).run();
    C.ctx.waitUntil(notify(env, `Help no longer needed: ${al.user_name}`, `${al.user_name} cancelled the help request`, [["What", al.kind]], `${C.origin}/fleet/#/map`));
    return json({ ok: true });
  }
  if (!officeSide) return bad("Not allowed.", 403);
  if (b.status === "Acknowledged") {
    const note = nn(b.ack_note, 500);
    await env.DB.prepare("UPDATE fleet_alerts SET status = 'Acknowledged', ack_by = ?, ack_at = datetime('now'), ack_note = ? WHERE id = ?").bind(C.user.name, note, id).run();
    const to = e164(al.phone);
    if (to && twilioOn(env)) C.ctx.waitUntil(twilioSend(env, to, `Septic Specialists: ${C.user.name} got your help request.${note ? " " + note : ""}`, C.origin));
    return json({ ok: true });
  }
  if (b.status === "Resolved") {
    await env.DB.prepare("UPDATE fleet_alerts SET status = 'Resolved', resolved_by = ?, resolved_at = datetime('now'), resolve_note = ? WHERE id = ?").bind(C.user.name, nn(b.resolve_note, 500), id).run();
    return json({ ok: true });
  }
  return bad("Nothing to change.");
}
