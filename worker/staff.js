/**
 * Septic Specialists – Staff app back end
 *
 *   /staff/            the app (static files in /staff)
 *   /api/staff/*       this module
 *
 * Every employee gets their own dashboard: hours from uAttend, pay stubs, the jobs they're booked on,
 * time-off requests, discipline records and the training they've been signed off on.
 * The office sees the same screens for anyone, plus the team view and each login's app access.
 *
 * Data: tables staff_* in the shared logins database (DB, septic-permits), created automatically on first use
 * (schema copy in staff-db/schema.sql). Files: R2 bucket STAFF_FILES if bound, otherwise CRM_FILES under staff/.
 *
 * Who can do what
 *   everyone with the Staff app   their own dashboard; request time off; acknowledge discipline; sign training;
 *                                  edit their own phone / emergency contact; upload a note to a time-off request
 *   "manage staff" (admins always, office staff when ticked under Access)
 *                                  every employee's dashboard, pay stubs, time-off decisions, discipline, training
 *   admin                          also changes roles, app access and turns logins on/off
 *
 * App access (users.access, JSON): the login's role sets what each app lets them do; access can switch whole apps
 * off for one person ({"apps":{"crm":false}}) and give an office login the "manage staff" right ({"manage":true}).
 * The gate() below enforces it for /api/crm, /api/permits and /api/inventory.
 */
import { currentUser, json, bad, clean, nn, validEmail, readJson, randomToken, sendMail, mailHtml, mailText } from "./permits.js";
import { PERMS, BUNDLES, permsFor, permOverrides } from "./perms.js";
import { sm8SetStaffActive } from "./crm.js";

const TZ = "America/New_York";
const UA_BASE = "https://api.workwelltech.com";
const MAX_FILE = 25 * 1024 * 1024;
const APPS = ["crm", "permits", "inventory", "driver", "fleet", "helper", "paralegal", "pump", "service", "marketing", "staff"];
const APP_LABEL = { crm: "CRM", permits: "Permits", inventory: "Inventory", driver: "Truck receipts", fleet: "Fleet & equipment", helper: "Field Helper", paralegal: "Paralegal", pump: "Pump truck", service: "Service", marketing: "Marketing", staff: "Staff" };
// Marketing: owners (admins) only by default; office staff only when switched on for them in Staff → Access.
// The pump truck and service are different people: installers and techs get Service, truck drivers get Pump truck. The other one can be switched on.
const OPT_IN = { staff: ["marketing"], crew: ["pump"], driver: ["service"] };
const ROLE_APPS = {
  admin: ["crm", "permits", "inventory", "driver", "fleet", "helper", "paralegal", "pump", "service", "marketing", "staff"],
  staff: ["crm", "permits", "inventory", "driver", "fleet", "helper", "paralegal", "pump", "service", "marketing", "staff"],
  crew: ["crm", "inventory", "driver", "fleet", "helper", "pump", "service", "staff"],
  driver: ["crm", "driver", "fleet", "helper", "pump", "service", "staff"],
  inspector: ["permits"],
};
const ROLES = [
  { value: "admin", label: "Admin (office, everything)" },
  { value: "staff", label: "Office staff" },
  { value: "crew", label: "Installer / Tech" },
  { value: "driver", label: "Truck driver" },
];
const TIMEOFF_KINDS = ["Vacation / PTO", "Sick", "Personal", "Unpaid", "Bereavement", "Jury duty", "Other"];
const DISC_KINDS = ["Coaching / verbal warning", "Written warning", "Final warning", "Suspension", "Termination", "Note to file"];
const DISC_AREAS = ["Attendance", "Safety", "Conduct", "Job performance", "Policy", "Vehicle / equipment", "Customer complaint", "Other"];
const DEFAULT_TRAINING = [
  ["Pump truck operation", "Equipment", 0], ["Vacuum truck & hose safety", "Safety", 12], ["Confined space awareness", "Safety", 12],
  ["Trench & excavation safety", "Safety", 12], ["Excavator / backhoe operation", "Equipment", 0], ["DOT pre-trip inspection", "Driving", 0],
  ["Drain field installation", "Install", 0], ["Septic tank installation", "Install", 0], ["ATU service & maintenance", "Service", 0],
  ["Septic inspection (home sale)", "Service", 0], ["First aid / CPR", "Safety", 24], ["Customer service & job-site conduct", "General", 0],
];

const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const intOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
const numOrNull = (v) => { if (v === null || v === undefined || String(v).trim() === "") return null; const n = Number(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const safeName = (n) => String(n || "file").replace(/[^\w.\- ]+/g, "_").slice(-120) || "file";

export function nyToday(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 864e5);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const addMonths = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const bucket = (env) => env.STAFF_FILES || env.CRM_FILES;

/* ------------------------------------------------------------------ schema (created on first use) */

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS staff_profiles (
    user_id INTEGER PRIMARY KEY,
    job_title TEXT, hire_date TEXT, phone TEXT,
    emergency_name TEXT, emergency_phone TEXT,
    crm_staff_id INTEGER, uattend_user_id INTEGER,
    office_notes TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS staff_timeoff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL, kind TEXT NOT NULL,
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, part_day INTEGER NOT NULL DEFAULT 0, hours REAL,
    note TEXT, status TEXT NOT NULL DEFAULT 'Pending',
    decided_by TEXT, decided_at TEXT, decision_note TEXT,
    created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS staff_timeoff_user ON staff_timeoff(user_id, start_date)`,
  `CREATE TABLE IF NOT EXISTS staff_discipline (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL, incident_date TEXT NOT NULL, kind TEXT NOT NULL, area TEXT,
    summary TEXT NOT NULL, details TEXT, action_plan TEXT,
    visible INTEGER NOT NULL DEFAULT 1,
    created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT,
    ack_at TEXT, ack_name TEXT, ack_comment TEXT)`,
  `CREATE INDEX IF NOT EXISTS staff_disc_user ON staff_discipline(user_id)`,
  `CREATE TABLE IF NOT EXISTS staff_training_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, category TEXT, description TEXT, renew_months INTEGER,
    active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS staff_training (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL, item_id INTEGER, name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Trained',
    trained_on TEXT, trainer TEXT, expires_on TEXT, notes TEXT,
    emp_signed_at TEXT, emp_sig_name TEXT,
    signed_off_by TEXT, signed_off_at TEXT,
    created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS staff_training_user ON staff_training(user_id)`,
  `CREATE TABLE IF NOT EXISTS staff_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER,
    name TEXT NOT NULL, r2_key TEXT NOT NULL, mime TEXT, size INTEGER,
    pay_date TEXT, period_start TEXT, period_end TEXT, net_pay REAL, note TEXT,
    private INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), viewed_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS staff_files_user ON staff_files(user_id, kind)`,
];
let schemaReady = null;
export function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
      try { await env.DB.prepare("ALTER TABLE users ADD COLUMN access TEXT").run(); }
      catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
      for (const c of ["archived_at TEXT", "archived_by TEXT", "left_on TEXT", "left_reason TEXT"]) {
        try { await env.DB.prepare(`ALTER TABLE staff_profiles ADD COLUMN ${c}`).run(); }
        catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
      }
      const n = (await env.DB.prepare("SELECT COUNT(*) n FROM staff_training_items").first()).n;
      if (!n) await env.DB.batch(DEFAULT_TRAINING.map(([name, cat, m]) =>
        env.DB.prepare("INSERT INTO staff_training_items (name, category, renew_months) VALUES (?, ?, ?)").bind(name, cat, m || null)));
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

/* ------------------------------------------------------------------ app access */

function parseAccess(raw) { try { const a = JSON.parse(raw || "{}"); return a && typeof a === "object" ? a : {}; } catch { return {}; } }
export function accessFor(user, raw) {
  const a = parseAccess(raw);
  const allowed = ROLE_APPS[user.role] || [];
  const apps = {};
  for (const k of APPS) apps[k] = allowed.includes(k) && ((OPT_IN[user.role] || []).includes(k) ? !!(a.apps && a.apps[k] === true) : !(a.apps && a.apps[k] === false));
  const manage = user.role === "admin" || (user.role === "staff" && a.manage === true && apps.staff);
  // Fleet: office logins record maintenance and edit equipment; a field login can be given that too (e.g. the mechanic).
  const fleetManage = apps.fleet && (user.role === "admin" || user.role === "staff" || a.fleet_manage === true);
  return { apps, manage, fleetManage, admin: user.role === "admin" };
}
export async function accessOf(env, user) {
  const r = await env.DB.prepare("SELECT access FROM users WHERE id = ?").bind(user.id).first();
  return accessFor(user, r && r.access);
}

// Cache per isolate: is anyone's access narrowed at all? If not, the gate costs nothing.
let restrictCache = { t: 0, any: true };
async function anyRestrictions(env) {
  if (Date.now() - restrictCache.t < 60e3) return restrictCache.any;
  let any = true;
  try { any = !!(await env.DB.prepare("SELECT 1 FROM users WHERE access LIKE '%false%' LIMIT 1").first()); } catch { any = false; }
  restrictCache = { t: Date.now(), any };
  return any;
}

// Which app an API path belongs to (null = shared: logins, the portal hub, suggestions, public links).
export function appForPath(pathname) {
  let m;
  if ((m = pathname.match(/^\/api\/permits(\/.*)?$/))) return /^\/auth\//.test(m[1] || "") ? null : "permits";
  if (pathname === "/api/inventory" || pathname.startsWith("/api/inventory/")) return "inventory";
  if (pathname === "/api/fleet" || pathname.startsWith("/api/fleet/")) return "fleet";
  if (pathname === "/api/marketing" || (pathname.startsWith("/api/marketing/") && !pathname.startsWith("/api/marketing/public/"))) return "marketing";
  if ((m = pathname.match(/^\/api\/crm(\/.*)?$/))) {
    const p = m[1] || "/";
    if (/^\/(hub|suggestions|public\/|stats\/me$)/.test(p)) return null;
    if (/^\/(driver\/|receipts|suppliers$|receipt-options)/.test(p)) return "driver";
    return "crm";
  }
  return null;
}

// Called by worker/index.js before the CRM, Permits and Inventory handlers. Returns a 403 or null.
export async function gate(request, env) {
  const app = appForPath(new URL(request.url).pathname);
  if (!app || !env.DB) return null;
  try {
    await ensureSchema(env);
    if (!(await anyRestrictions(env))) return null;
    const user = await currentUser(request, env);
    if (!user) return null; // the app's own handler answers "please log in"
    const acc = await accessOf(env, user);
    if (acc.apps[app] === false && (ROLE_APPS[user.role] || []).includes(app))
      return bad(`Your login doesn't have access to ${APP_LABEL[app]}. Ask the office.`, 403);
  } catch (e) { console.log("staff gate", String(e)); }
  return null;
}

// Portal hub: switch off tiles the person can't use and add the Staff tile's counts.
export async function hubStaff(env, user, out) {
  try {
    await ensureSchema(env);
    const acc = await accessOf(env, user);
    for (const k of Object.keys(out.apps || {})) if (acc.apps[k] === false) out.apps[k] = false;
    out.apps.staff = !!acc.apps.staff;
    if (!acc.apps.staff) return;
    const one = (sql, ...b) => env.DB.prepare(sql).bind(...b).first().then((r) => (r ? r.n : 0));
    const today = nyToday();
    out.staff = {
      manage: acc.manage,
      to_sign: await one(`SELECT (SELECT COUNT(*) FROM staff_discipline WHERE user_id = ?1 AND visible = 1 AND ack_at IS NULL)
        + (SELECT COUNT(*) FROM staff_training WHERE user_id = ?1 AND emp_signed_at IS NULL) AS n`, user.id),
      my_pending: await one("SELECT COUNT(*) n FROM staff_timeoff WHERE user_id = ? AND status = 'Pending'", user.id),
      new_stubs: await one("SELECT COUNT(*) n FROM staff_files WHERE user_id = ? AND kind = 'paystub' AND viewed_at IS NULL", user.id),
    };
    if (acc.manage) {
      out.staff.pending = await one("SELECT COUNT(*) n FROM staff_timeoff WHERE status = 'Pending'");
      out.staff.off_today = await one("SELECT COUNT(*) n FROM staff_timeoff WHERE status = 'Approved' AND start_date <= ?1 AND end_date >= ?1", today);
      out.staff.expiring = await one("SELECT COUNT(*) n FROM staff_training WHERE expires_on IS NOT NULL AND expires_on <= ?", addDays(today, 30));
    }
  } catch (e) { console.log("hub staff", String(e)); }
}

/* ------------------------------------------------------------------ uAttend */

const uaCache = new Map();
async function ua(env, path, body = {}) {
  if (!env.UATTEND_API_KEY) throw Object.assign(new Error("uAttend isn't connected yet (UATTEND_API_KEY missing)."), { code: 503 });
  const key = path + JSON.stringify(body);
  const hit = uaCache.get(key);
  if (hit && Date.now() - hit.t < 60e3) return hit.data;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(UA_BASE + path, {
      method: "POST",
      headers: { "x-api-key": env.UATTEND_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); continue; }
    const text = await res.text();
    if (!res.ok) {
      console.log("uattend", path, res.status, text.slice(0, 300));
      const why = res.status === 401 || res.status === 403 ? "uAttend didn't accept the API key." : res.status === 429 ? "uAttend is busy, try again in a minute." : `uAttend answered ${res.status}.`;
      throw Object.assign(new Error(why), { code: 502 });
    }
    let data; try { data = JSON.parse(text); } catch { throw Object.assign(new Error("uAttend sent something unexpected."), { code: 502 }); }
    uaCache.set(key, { t: Date.now(), data });
    if (uaCache.size > 300) uaCache.clear();
    return data;
  }
}

// Values come as "HH:mm" strings ("40:15") or numbers.
function hours(v) {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return v;
  const s = String(v).trim();
  const m = s.match(/^(-?)(\d+):(\d{1,2})$/);
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) + Number(m[3]) / 60);
  const n = Number(s.replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}
const money = (v) => { const n = Number(String(v ?? "").replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
function toYmd(s) {
  if (!s) return null;
  const str = String(s);
  let m;
  if ((m = str.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = new Date(str);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}
// Field names in the uAttend timecard vary a little; find the first key that matches.
function pick(o, ...res) {
  if (!o || typeof o !== "object") return undefined;
  for (const re of res) for (const k of Object.keys(o)) if (re.test(k) && o[k] !== null && o[k] !== undefined && o[k] !== "") return o[k];
  return undefined;
}
function normalizeTimecard(raw) {
  const r = raw.GetTimeCardResponse || raw;
  const tc = r.Timecard || {};
  const workdays = tc.Workdays || r.Workdays || [];
  const days = (Array.isArray(workdays) ? workdays : []).map((w) => {
    const pairs = (w.PunchPairs || w.Punches || []).map((p) => ({
      in: pick(p, /^InTime$/i, /^In$/i, /^TimeIn$/i, /^InPunch/i) || "",
      out: pick(p, /^OutTime$/i, /^Out$/i, /^TimeOut$/i, /^OutPunch/i) || "",
      in_date: toYmd(pick(p, /^InDate$/i)), out_date: toYmd(pick(p, /^OutDate$/i)),
      paycode: (() => { const c = pick(p, /^Paycode$/i, /^PayCode/i); return c == 6 ? "Break" : c == 7 ? "Lunch" : c == 1 || c === undefined ? "" : String(c); })(),
      hours: hours(pick(p, /^TotalHours$/i, /^Tot$/i, /^Total$/i, /^Hours$/i, /^Regular/i)),
    })).filter((p) => p.in || p.out);
    return {
      date: toYmd(pick(w, /^Date$/i, /^WorkDate$/i, /^PunchDate$/i, /^DayDate$/i, /date/i)) || (pairs[0] && (pairs[0].in_date || pairs[0].out_date)) || null,
      label: pick(w, /^DayName$/i, /^Day$/i, /^Label$/i, /DayOfWeek/i) || "",
      total: hours(pick(w, /^Tot$/i, /^Total$/i, /^TotalHours$/i, /^DayTotal$/i, /^SumOfTotalHours$/i, /^Hours$/i)),
      pairs,
    };
  }).filter((d) => d.date || d.pairs.length);
  const weeks = [];
  const wc = Number(tc.WeekCount) || 0;
  for (let i = 1; i <= Math.max(wc, 0) && i <= 6; i++) weeks.push(hours(tc["Week" + i]));
  const accruals = (tc.Accruals || r.Accruals || []).map((a) => ({
    code: pick(a, /^Code$/i, /^Name$/i, /Description/i) || "", accrued: hours(pick(a, /^Accrued$/i)), used: hours(pick(a, /^Used$/i)), available: hours(pick(a, /^Available$/i, /Balance/i)),
  }));
  const t = {
    regular: hours(tc.RegularTime), ot1: hours(tc.Overtime1Time), ot2: hours(tc.Overtime2Time), vacation: hours(tc.VacationTime),
    holiday: hours(tc.HolidayTime), sick: hours(tc.SickTime), other: hours(tc.OtherTime), total: hours(tc.SumOfTotalHours),
  };
  if (!t.total) t.total = t.regular + t.ot1 + t.ot2 + t.vacation + t.holiday + t.sick + t.other;
  return {
    start: toYmd(r.StartDate), end: toYmd(r.EndDate),
    current_start: toYmd(r.CurrentPayPeriodStart), current_end: toYmd(r.CurrentPayPeriodEnd),
    locked: !!r.IsLock, totals: t, gross: money(tc.TotalGrossPay), weeks, days, accruals,
  };
}
async function uaUsers(env) {
  const d = await ua(env, "/users", {});
  const list = Array.isArray(d) ? d : d.Users || d.users || d.Data || Object.values(d).find(Array.isArray) || [];
  return list.map((u) => ({
    id: Number(u.UserId), name: [u.FirstName, u.LastName].filter(Boolean).join(" ").trim(), email: u.Email || "",
    payroll: u.PayrollNumber || "", active: u.IsActive !== false && u.IsActive !== 0 && String(u.IsActive).toLowerCase() !== "false",
  })).filter((u) => Number.isFinite(u.id));
}

/* ------------------------------------------------------------------ helpers */

async function employee(env, uid) {
  const u = await env.DB.prepare("SELECT id, email, name, role, active, access, created_at FROM users WHERE id = ?").bind(uid).first();
  if (!u) return null;
  await env.DB.prepare("INSERT OR IGNORE INTO staff_profiles (user_id) VALUES (?)").bind(uid).run();
  const p = await env.DB.prepare("SELECT * FROM staff_profiles WHERE user_id = ?").bind(uid).first();
  return { user: u, profile: p };
}
async function crmStaffFor(env, emp) {
  if (!env.CRM_DB) return null;
  const { user, profile } = emp;
  if (profile && profile.crm_staff_id) {
    const s = await env.CRM_DB.prepare("SELECT id, name, email, color, mobile, job_title, on_schedule, active FROM crm_staff WHERE id = ?").bind(profile.crm_staff_id).first();
    if (s) return s;
  }
  return env.CRM_DB.prepare(
    "SELECT id, name, email, color, mobile, job_title, on_schedule, active FROM crm_staff WHERE (user_id = ? OR (email IS NOT NULL AND lower(email) = lower(?)) OR lower(name) = lower(?)) ORDER BY user_id = ? DESC LIMIT 1"
  ).bind(user.id, user.email, user.name, user.id).first().catch(() => null);
}
const notifyTo = (env) => String(env.STAFF_NOTIFY_TO || env.LEAD_EMAIL_TO || "info@septicspecialistsllc.com").split(",").map((s) => s.trim()).filter(Boolean);
async function mail(env, to, subject, heading, rows, paras, link) {
  if (!to || (Array.isArray(to) && !to.length)) return;
  const button = link ? { href: link, label: "Open the Staff app" } : null;
  const r = await sendMail(env, { to, subject, html: mailHtml(heading, rows, paras, button), text: mailText(heading, rows, paras, button) });
  if (!r.ok) console.log("staff mail failed", subject, r.error);
}
const fmtDay = (s) => (s ? new Date(s + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");

/* ------------------------------------------------------------------ router */

export async function handleStaff(request, env, ctx) {
  if (!env.DB) return bad("The logins database isn't connected (DB binding missing).", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/staff/, "") || "/";
  const method = request.method;
  const origin = url.origin;
  if (method !== "GET" && method !== "HEAD") {
    const o = request.headers.get("Origin");
    if (o) { try { if (new URL(o).host !== url.host) return bad("Forbidden", 403); } catch { return bad("Forbidden", 403); } }
  }
  const run = async () => {
    await ensureSchema(env);
    const user = await currentUser(request, env);
    if (!user) return bad("Please log in.", 401);
    const acc = await accessOf(env, user);
    if (!acc.apps.staff && !acc.manage) return bad("Your login doesn't have the Staff app. Ask the office.", 403);
    const C = { user, acc, origin, ctx };
    const mine = (uid) => uid === user.id || acc.manage;
    let m;

    if (path === "/me" && method === "GET") return me(env, C);
    if (path === "/people" && method === "GET") return acc.manage ? people(env, C, url) : bad("Not allowed.", 403);
    if (path === "/people" && method === "POST") return acc.admin ? addPerson(request, env, C) : bad("Only an admin can add logins.", 403);
    if (path === "/people/from-crm" && method === "POST") return acc.admin ? addFromCrm(request, env, C) : bad("Only an admin can add logins.", 403);
    if (path === "/people/invite-all" && method === "POST") return acc.admin ? inviteAll(env, C) : bad("Only an admin can send invites.", 403);
    if (path === "/team-hours" && method === "GET") return acc.manage ? teamHours(env, url) : bad("Not allowed.", 403);
    if (path === "/uattend/users" && method === "GET") return acc.manage ? json({ users: await uaUsers(env) }) : bad("Not allowed.", 403);
    if (path === "/crm-staff" && method === "GET") return acc.manage ? crmStaffList(env) : bad("Not allowed.", 403);
    if (path === "/timeoff" && method === "GET") return acc.manage ? allTimeoff(env, url) : bad("Not allowed.", 403);
    if (path === "/training-items" && method === "GET") return trainingItems(env, url);
    if (path === "/training-items" && method === "POST") return acc.manage ? saveTrainingItem(request, env, null) : bad("Not allowed.", 403);
    if ((m = path.match(/^\/training-items\/(\d+)$/)) && method === "PATCH") return acc.manage ? saveTrainingItem(request, env, +m[1]) : bad("Not allowed.", 403);
    if (path === "/options" && method === "GET") return json({ timeoff_kinds: TIMEOFF_KINDS, disc_kinds: DISC_KINDS, disc_areas: DISC_AREAS, roles: ROLES, apps: APPS.map((k) => ({ key: k, label: APP_LABEL[k] })), role_apps: ROLE_APPS });

    if ((m = path.match(/^\/e\/(\d+)(\/.*)?$/))) {
      const uid = +m[1], sub = m[2] || "";
      if (!mine(uid)) return bad("Not found", 404);
      const emp = await employee(env, uid);
      if (!emp) return bad("Not found", 404);
      if (sub === "" && method === "GET") return summary(env, C, emp);
      if (sub === "/profile" && method === "PATCH") return saveProfile(request, env, C, emp);
      if (sub === "/access" && method === "GET") return acc.manage ? getAccess(env, emp) : bad("Not allowed.", 403);
      if (sub === "/email" && method === "PATCH") return acc.manage ? changeEmail(request, env, C, emp) : bad("Only an admin or a staff manager can change a login email.", 403);
      if (sub === "/access" && method === "PATCH") return acc.manage ? saveAccess(request, env, C, emp) : bad("Only an admin or a staff manager can change access.", 403);
      if (sub === "/archive" && method === "POST") return acc.manage ? archivePerson(request, env, C, emp) : bad("Only an admin or a staff manager can archive someone.", 403);
      if (sub === "/restore" && method === "POST") return acc.manage ? restorePerson(request, env, C, emp) : bad("Only an admin or a staff manager can restore someone.", 403);
      if (sub === "/invite" && method === "POST") return acc.admin ? invite(env, C, emp) : bad("Only an admin can send invites.", 403);
      if (sub === "/timecard" && method === "GET") return timecard(env, C, emp, url);
      if (sub === "/jobs" && method === "GET") return jobs(env, emp);
      if (sub === "/files" && method === "GET") return listFiles(env, C, emp, url);
      if (sub === "/files" && method === "POST") return uploadFiles(request, env, C, emp);
      if (sub === "/timeoff" && method === "GET") return listTimeoff(env, emp);
      if (sub === "/timeoff" && method === "POST") return requestTimeoff(request, env, C, emp);
      if (sub === "/discipline" && method === "GET") return listDiscipline(env, C, emp);
      if (sub === "/discipline" && method === "POST") return acc.manage ? addDiscipline(request, env, C, emp) : bad("Not allowed.", 403);
      if (sub === "/training" && method === "GET") return listTraining(env, emp);
      if (sub === "/training" && method === "POST") return acc.manage ? addTraining(request, env, C, emp) : bad("Not allowed.", 403);
    }
    if ((m = path.match(/^\/file\/(\d+)$/))) {
      if (method === "GET") return getFile(env, C, +m[1], url);
      if (method === "DELETE") return acc.manage ? deleteFile(env, +m[1]) : bad("Not allowed.", 403);
      if (method === "PATCH") return acc.manage ? editFile(request, env, +m[1]) : bad("Not allowed.", 403);
    }
    if ((m = path.match(/^\/timeoff\/(\d+)$/))) {
      if (method === "GET") return getTimeoff(env, C, +m[1]);
      if (method === "PATCH") return updateTimeoff(request, env, C, +m[1]);
    }
    if ((m = path.match(/^\/discipline\/(\d+)$/))) {
      if (method === "PATCH") return updateDiscipline(request, env, C, +m[1]);
      if (method === "DELETE") return acc.admin ? deleteDiscipline(env, +m[1]) : bad("Only an admin can delete these.", 403);
    }
    if ((m = path.match(/^\/training\/(\d+)$/))) {
      if (method === "PATCH") return updateTraining(request, env, C, +m[1]);
      if (method === "DELETE") return acc.manage ? deleteTraining(env, +m[1]) : bad("Not allowed.", 403);
    }
    return bad("Not found", 404);
  };
  try {
    return await run();
  } catch (e) {
    if (e && e.code) return bad(e.message, e.code);
    console.log("staff error", path, String((e && e.stack) || e));
    return bad("Something went wrong. Please try again.", 500);
  }
}

/* ------------------------------------------------------------------ me, people, profile */

async function me(env, C) {
  const emp = await employee(env, C.user.id);
  return json({
    user: { id: C.user.id, name: C.user.name, email: C.user.email, role: C.user.role },
    manage: C.acc.manage, admin: C.acc.admin, apps: C.acc.apps,
    profile: emp.profile, uattend: !!env.UATTEND_API_KEY, today: nyToday(),
    workforce_url: env.QBO_WORKFORCE_URL || "https://workforce.intuit.com",
  });
}

// Everyone active on the CRM schedule gets a Staff login (no email is sent; the office sends set-password links when ready).
const PLACEHOLDER = /\b(temp|holding|placeholder|test|unassigned|tbd|sub ?contractor|crew \d)\b/i;
const guessRole = (title) => (/office|admin|manager|dispatch|account|bookkeep|secretar|reception/i.test(title || "") ? "staff" : "crew");
export async function syncFromCrm(env) {
  const out = { linked: [], created: [], skipped: [] };
  if (!env.CRM_DB) return out;
  const staff = (await env.CRM_DB.prepare("SELECT id, name, email, mobile, job_title, user_id FROM crm_staff WHERE active = 1 ORDER BY name").all()).results;
  const users = (await env.DB.prepare("SELECT id, email, name, role FROM users").all()).results;
  const byId = new Map(users.map((u) => [u.id, u]));
  const taken = new Set(staff.filter((s) => s.user_id && byId.has(s.user_id)).map((s) => s.user_id));
  for (const s of staff) {
    if (s.user_id && byId.has(s.user_id)) continue;
    const email = String(s.email || "").trim().toLowerCase();
    const nm = s.name.trim().toLowerCase(), first = nm.split(/\s+/)[0];
    let u = (email && users.find((x) => x.email.toLowerCase() === email && x.role !== "inspector")) || users.find((x) => x.role !== "inspector" && x.name.trim().toLowerCase() === nm);
    if (!u) { const one = users.filter((x) => x.role !== "inspector" && x.name.trim().toLowerCase() === first && !taken.has(x.id)); if (one.length === 1) u = one[0]; }
    if (u && taken.has(u.id)) u = null;
    if (!u) {
      if (PLACEHOLDER.test(s.name)) { out.skipped.push({ crm_id: s.id, name: s.name, why: "Looks like a placeholder" }); continue; }
      if (!validEmail(email)) { out.skipped.push({ crm_id: s.id, name: s.name, why: "No email in the CRM" }); continue; }
      if (users.some((x) => x.email.toLowerCase() === email)) { out.skipped.push({ crm_id: s.id, name: s.name, why: "Their email is used by another login" }); continue; }
      const r = await env.DB.prepare("INSERT INTO users (email, name, role) VALUES (?, ?, ?)").bind(email, clean(s.name, 100), guessRole(s.job_title)).run();
      u = { id: r.meta.last_row_id, email, name: s.name, role: guessRole(s.job_title) };
      users.push(u); byId.set(u.id, u);
      out.created.push(s.name);
    } else out.linked.push(s.name);
    taken.add(u.id);
    await env.CRM_DB.prepare("UPDATE crm_staff SET user_id = ? WHERE id = ?").bind(u.id, s.id).run();
    await env.DB.prepare("INSERT OR IGNORE INTO staff_profiles (user_id) VALUES (?)").bind(u.id).run();
    await env.DB.prepare(`UPDATE staff_profiles SET crm_staff_id = COALESCE(crm_staff_id, ?), job_title = COALESCE(job_title, ?), phone = COALESCE(phone, ?) WHERE user_id = ?`)
      .bind(s.id, nn(s.job_title, 100), nn(s.mobile, 40), u.id).run();
  }
  return out;
}

async function people(env, C, url) {
  const all = url.searchParams.get("all") === "1";
  let sync = null;
  if (C.acc.admin) { try { sync = await syncFromCrm(env); } catch (e) { console.log("crm sync", String(e)); } }
  const today = nyToday();
  const rows = (await env.DB.prepare(`SELECT u.id, u.name, u.email, u.role, u.active, u.access, (u.pw_hash IS NOT NULL) AS has_pw,
      p.job_title, p.hire_date, p.phone, p.crm_staff_id, p.uattend_user_id, p.archived_at, p.left_on, p.left_reason,
      (SELECT COUNT(*) FROM staff_timeoff t WHERE t.user_id = u.id AND t.status = 'Pending') AS pending,
      (SELECT COUNT(*) FROM staff_timeoff t WHERE t.user_id = u.id AND t.status = 'Approved' AND t.start_date <= ?1 AND t.end_date >= ?1) AS off_today,
      (SELECT COUNT(*) FROM staff_discipline d WHERE d.user_id = u.id) AS discipline,
      (SELECT COUNT(*) FROM staff_discipline d WHERE d.user_id = u.id AND d.visible = 1 AND d.ack_at IS NULL) AS disc_unacked,
      (SELECT COUNT(*) FROM staff_training r WHERE r.user_id = u.id) AS training,
      (SELECT COUNT(*) FROM staff_training r WHERE r.user_id = u.id AND (r.emp_signed_at IS NULL OR r.signed_off_at IS NULL)) AS training_open,
      (SELECT COUNT(*) FROM staff_training r WHERE r.user_id = u.id AND r.expires_on IS NOT NULL AND r.expires_on <= ?2) AS expiring,
      (SELECT MAX(pay_date) FROM staff_files f WHERE f.user_id = u.id AND f.kind = 'paystub') AS last_stub
    FROM users u LEFT JOIN staff_profiles p ON p.user_id = u.id
    WHERE u.role != 'inspector' ${all ? "" : "AND u.active = 1"} ORDER BY u.active DESC, u.name`).bind(today, addDays(today, 30)).all()).results;
  for (const r of rows) { r.apps = accessFor(r, r.access).apps; r.never_logged_in = !r.has_pw; delete r.access; delete r.has_pw; }
  return json({ people: rows, today, sync });
}

async function addPerson(request, env, C) {
  const b = await readJson(request);
  const email = clean(b.email, 200).toLowerCase(), name = clean(b.name, 100);
  if (!name || !validEmail(email)) return bad("Enter a name and email.");
  const role = ROLE_APPS[b.role] && b.role !== "inspector" ? b.role : "crew";
  if (await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first()) return bad("There's already a login for that email. Find them in the list instead.");
  const r = await env.DB.prepare("INSERT INTO users (email, name, role) VALUES (?, ?, ?)").bind(email, name, role).run();
  const uid = r.meta.last_row_id;
  await env.DB.prepare(`INSERT INTO staff_profiles (user_id, job_title, hire_date, phone, crm_staff_id, uattend_user_id) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(uid, nn(b.job_title, 100), okDate(b.hire_date) ? b.hire_date : null, nn(b.phone, 40), intOrNull(b.crm_staff_id), intOrNull(b.uattend_user_id)).run();
  if (b.crm_staff_id && env.CRM_DB) await env.CRM_DB.prepare("UPDATE crm_staff SET user_id = ? WHERE id = ? AND user_id IS NULL").bind(uid, intOrNull(b.crm_staff_id)).run().catch(() => {});
  else if (b.add_to_schedule && env.CRM_DB) {
    const colors = ["#2E7D32", "#1565C0", "#6A1B9A", "#C62828", "#EF6C00", "#00838F", "#4E342E", "#AD1457", "#558B2F", "#283593"];
    const cid = (await env.CRM_DB.prepare("INSERT INTO crm_staff (name, email, mobile, job_title, color, user_id) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(name, email, nn(b.phone, 40), nn(b.job_title, 80), colors[uid % colors.length], uid).run()).meta.last_row_id;
    await env.DB.prepare("UPDATE staff_profiles SET crm_staff_id = ? WHERE user_id = ?").bind(cid, uid).run();
  }
  let sent = false;
  if (b.invite !== false) sent = await sendInvite(env, C, { id: uid, name, email });
  return json({ ok: true, id: uid, invited: sent });
}

// Bring in one CRM person who was skipped (placeholder name / no email), with an email the office types.
async function addFromCrm(request, env, C) {
  const b = await readJson(request);
  const s = await env.CRM_DB.prepare("SELECT id, name, mobile, job_title FROM crm_staff WHERE id = ?").bind(intOrNull(b.crm_id)).first();
  if (!s) return bad("Not found", 404);
  const email = clean(b.email, 200).toLowerCase();
  if (!validEmail(email)) return bad("Enter their email.");
  if (await env.DB.prepare("SELECT 1 FROM users WHERE lower(email) = ?").bind(email).first()) return bad("That email already has a login.");
  const role = ROLE_APPS[b.role] && b.role !== "inspector" ? b.role : guessRole(s.job_title);
  const uid = (await env.DB.prepare("INSERT INTO users (email, name, role) VALUES (?, ?, ?)").bind(email, s.name, role).run()).meta.last_row_id;
  await env.DB.prepare("INSERT INTO staff_profiles (user_id, crm_staff_id, job_title, phone) VALUES (?, ?, ?, ?)").bind(uid, s.id, nn(s.job_title, 100), nn(s.mobile, 40)).run();
  await env.CRM_DB.prepare("UPDATE crm_staff SET user_id = ?, email = COALESCE(email, ?) WHERE id = ?").bind(uid, email, s.id).run();
  return json({ ok: true, id: uid });
}
async function inviteAll(env, C) {
  const rows = (await env.DB.prepare("SELECT id, name, email FROM users WHERE active = 1 AND pw_hash IS NULL AND role != 'inspector'").all()).results;
  let sent = 0;
  for (const u of rows) if (await sendInvite(env, C, u)) sent++;
  return json({ ok: true, sent, of: rows.length });
}

async function sendInvite(env, C, u) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), u.id, Date.now() + 7 * 864e5).run();
  const link = `${C.origin}/staff/#/reset/${token}`;
  const r = await sendMail(env, {
    to: u.email, subject: "Your Septic Specialists team login",
    html: mailHtml("Set up your team login", [], [`Hi ${u.name}, ${C.user.name} set up a Septic Specialists team login for you. Use the button below to choose your password. The link works for 7 days.`,
      "After that, log in any time at septicspecialistsllc.com/team to see your hours, pay stubs, jobs and time off."], { href: link, label: "Choose my password" }),
    text: mailText("Set up your team login", [], ["Choose your password with this link (works for 7 days):"], { href: link, label: "Choose my password" }),
  });
  if (!r.ok) console.log("invite email failed", r.error);
  return r.ok;
}
async function invite(env, C, emp) {
  if (!emp.user.active) return bad("This login is turned off. Turn it on first.");
  const ok = await sendInvite(env, C, emp.user);
  return ok ? json({ ok: true }) : bad("The email didn't send. Check the email setup (Resend).", 502);
}

async function summary(env, C, emp) {
  const uid = emp.user.id, today = nyToday();
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b).all().then((r) => r.results);
  const owner = uid === C.user.id;
  const [timeoff, discipline, training, stubs] = await Promise.all([
    q("SELECT * FROM staff_timeoff WHERE user_id = ? AND (status = 'Pending' OR end_date >= ?) AND status != 'Cancelled' ORDER BY start_date LIMIT 20", uid, today),
    q(`SELECT id, incident_date, kind, summary, visible, ack_at FROM staff_discipline WHERE user_id = ? ${C.acc.manage ? "" : "AND visible = 1"} ORDER BY incident_date DESC`, uid),
    q("SELECT id, name, status, trained_on, expires_on, emp_signed_at, signed_off_at FROM staff_training WHERE user_id = ? ORDER BY name", uid),
    q("SELECT id, name, pay_date, period_start, period_end, net_pay, viewed_at FROM staff_files WHERE user_id = ? AND kind = 'paystub' ORDER BY pay_date DESC, id DESC LIMIT 3", uid),
  ]);
  const acc = accessFor(emp.user, emp.user.access);
  const profile = { ...emp.profile };
  if (!C.acc.manage) delete profile.office_notes;
  const crm = await crmStaffFor(env, emp);
  return json({
    user: { id: uid, name: emp.user.name, email: emp.user.email, role: emp.user.role, active: !!emp.user.active, created_at: emp.user.created_at },
    profile, apps: acc.apps, manage_staff: acc.manage, owner, today, crm_staff: crm,
    timeoff, discipline, training, stubs,
    to_sign: discipline.filter((d) => d.visible && !d.ack_at).length + training.filter((t) => !t.emp_signed_at).length,
  });
}

// New email provider: change the login email. Same password; the CRM schedule follows; both addresses get a notice.
async function changeEmail(request, env, C, emp) {
  const b = (await readJson(request)) || {};
  const email = clean(b.email, 200).toLowerCase(), old = String(emp.user.email || "").toLowerCase(), uid = emp.user.id;
  if (!validEmail(email)) return bad("Enter the new email address.");
  if (email === old) return bad("That's already their email.");
  if (emp.user.role === "admin" && !C.acc.admin) return bad("Only an admin can change an admin's email.", 403);
  if (emp.user.role === "inspector") return bad("Inspector logins are managed in Permits → More → Logins.");
  if (await env.DB.prepare("SELECT 1 FROM users WHERE lower(email) = ? AND id != ?").bind(email, uid).first()) return bad("Another login already uses that email.");
  await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, uid).run();
  if (env.CRM_DB) await env.CRM_DB.prepare("UPDATE crm_staff SET email = ? WHERE user_id = ? OR (email IS NOT NULL AND lower(email) = ?)").bind(email, uid, old).run().catch(() => {});
  const by = C.user.id === uid ? "you" : C.user.name;
  const paras = [`Hi ${String(emp.user.name).split(" ")[0]},`, `The email you sign in to the Septic Specialists team apps with was changed by ${by}. Your password stays the same; sign in with the new email from now on.`,
    "If you didn't expect this, call the office right away at (904) 999-0087."];
  const rows = [["Old email", old], ["New email", email]];
  const mail = (to) => sendMail(env, { to, subject: "Your Septic Specialists login email was changed", html: mailHtml("Login email changed", rows, paras), text: mailText("Login email changed", rows, paras) }).catch((e) => console.log("email change notice", String(e)));
  await Promise.all([mail(email), old ? mail(old) : null]);
  return json({ ok: true, email });
}

async function saveProfile(request, env, C, emp) {
  const b = await readJson(request);
  const uid = emp.user.id;
  const sets = [], vals = [];
  const set = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
  // Anyone: their own phone and emergency contact.
  if ("phone" in b) set("phone", nn(b.phone, 40));
  if ("emergency_name" in b) set("emergency_name", nn(b.emergency_name, 100));
  if ("emergency_phone" in b) set("emergency_phone", nn(b.emergency_phone, 40));
  if (C.acc.manage) {
    if ("job_title" in b) set("job_title", nn(b.job_title, 100));
    if ("hire_date" in b) set("hire_date", okDate(b.hire_date) ? b.hire_date : null);
    if ("office_notes" in b) set("office_notes", nn(b.office_notes, 4000));
    if ("crm_staff_id" in b) set("crm_staff_id", intOrNull(b.crm_staff_id));
    if ("uattend_user_id" in b) set("uattend_user_id", intOrNull(b.uattend_user_id));
    if (C.acc.manage && "name" in b && clean(b.name, 100)) await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(clean(b.name, 100), uid).run();
  }
  if (sets.length) {
    sets.push("updated_at = datetime('now')");
    await env.DB.prepare(`UPDATE staff_profiles SET ${sets.join(", ")} WHERE user_id = ?`).bind(...vals, uid).run();
  }
  if (C.acc.manage && "crm_staff_id" in b && intOrNull(b.crm_staff_id) && env.CRM_DB)
    await env.CRM_DB.prepare("UPDATE crm_staff SET user_id = ? WHERE id = ?").bind(uid, intOrNull(b.crm_staff_id)).run().catch(() => {});
  // Keep the CRM schedule in step: name, title, mobile, on the dispatch board, colour.
  if (env.CRM_DB) {
    const emp2 = await employee(env, uid);
    const st = await crmStaffFor(env, emp2);
    if (st) {
      const cs = [], cv = [];
      const cset = (c, v) => { cs.push(`${c} = ?`); cv.push(v); };
      if ("phone" in b) cset("mobile", nn(b.phone, 40));
      if (C.acc.manage) {
        if ("name" in b && clean(b.name, 100)) cset("name", clean(b.name, 100));
        if ("job_title" in b) cset("job_title", nn(b.job_title, 80));
        if ("on_schedule" in b) cset("on_schedule", b.on_schedule ? 1 : 0);
        if ("color" in b && /^#[0-9a-f]{6}$/i.test(b.color || "")) cset("color", b.color);
      }
      if (cs.length) await env.CRM_DB.prepare(`UPDATE crm_staff SET ${cs.join(", ")} WHERE id = ?`).bind(...cv, st.id).run().catch((e) => console.log("crm staff sync", String(e)));
    }
  }
  return json({ ok: true });
}

async function crmStaffList(env) {
  if (!env.CRM_DB) return json({ staff: [] });
  const rows = (await env.CRM_DB.prepare("SELECT id, name, email, job_title, user_id, active FROM crm_staff ORDER BY active DESC, name").all()).results;
  return json({ staff: rows });
}

/* ------------------------------------------------------------------ access */

async function getAccess(env, emp) {
  const a = accessFor(emp.user, emp.user.access);
  const perms = permsFor(emp.user.role, emp.user.access);
  return json({ role: emp.user.role, active: !!emp.user.active, apps: a.apps, manage: a.manage, fleet_manage: a.fleetManage, role_apps: ROLE_APPS[emp.user.role] || [],
    perms, custom: Object.keys(permOverrides(emp.user.role, perms)), perm_list: PERMS, bundles: BUNDLES });
}
async function saveAccess(request, env, C, emp) {
  const b = await readJson(request);
  const uid = emp.user.id;
  if (emp.user.role === "inspector") return bad("Inspector logins are managed in Permits → More → Logins.");
  const role = ROLE_APPS[b.role] && b.role !== "inspector" ? b.role : emp.user.role;
  // Staff managers (not admins) can set anyone's access except an admin's or their own, and can't make admins.
  if (!C.acc.admin) {
    if (emp.user.role === "admin" || role === "admin") return bad("Only an admin can change an admin's access.", 403);
    if (uid === C.user.id) return bad("Ask an admin to change your own access.", 403);
  }
  const active = b.active === false ? 0 : 1;
  if (active && emp.profile && emp.profile.archived_at && !emp.user.active) return bad("They're archived. Use Restore on their page to bring them back.");
  if (uid === C.user.id && (role !== "admin" || !active)) return bad("You can't remove your own admin access.");
  const allowed = ROLE_APPS[role] || [];
  const off = {};
  for (const k of APPS) {
    if (!allowed.includes(k) || !b.apps) continue;
    if ((OPT_IN[role] || []).includes(k)) { if (b.apps[k] === true) off[k] = true; } // opt-in apps keep the yes
    else if (b.apps[k] === false) off[k] = false;
  }
  if (uid === C.user.id) delete off.staff;
  const access = {};
  if (Object.keys(off).length) access.apps = off;
  if (role === "staff" && b.manage === true) access.manage = true;
  if ((role === "crew" || role === "driver") && b.fleet_manage === true) access.fleet_manage = true;
  // CRM permissions: the role's bundle plus this person's own changes (only the differences are kept).
  // No perms sent: keep their changes if the role stayed the same, start from the new bundle if it changed.
  const prev = (() => { try { return JSON.parse(emp.user.access || "{}").perms || {}; } catch { return {}; } })();
  const po = b.perms && typeof b.perms === "object" ? permOverrides(role, b.perms) : role === emp.user.role ? permOverrides(role, { ...BUNDLES[role], ...prev }) : {};
  if (Object.keys(po).length) access.perms = po;
  const raw = Object.keys(access).length ? JSON.stringify(access) : null;
  await env.DB.prepare("UPDATE users SET role = ?, active = ?, access = ? WHERE id = ?").bind(role, active, raw, uid).run();
  if (!active) await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(uid).run();
  // One place: turning a login off takes them off the CRM schedule too, and back on.
  if (env.CRM_DB && !!active !== !!emp.user.active) {
    const s = await crmStaffFor(env, emp);
    if (s) await env.CRM_DB.prepare("UPDATE crm_staff SET active = ? WHERE id = ?").bind(active, s.id).run().catch(() => {});
  }
  restrictCache = { t: 0, any: true };
  return json({ ok: true });
}

/* ------------------------------------------------------------------ archive (let go / quit) */
// Keeps every record (pay stubs, training, write-ups, documents); turns the login off, signs them out everywhere,
// takes them off the CRM schedule (and ServiceM8 if asked), and lists jobs still booked to them so they can be moved.
async function archivePerson(request, env, C, emp) {
  const b = (await readJson(request)) || {}, uid = emp.user.id;
  if (uid === C.user.id) return bad("You can't archive yourself.");
  if (emp.user.role === "admin" && !C.acc.admin) return bad("Only an admin can archive an admin.", 403);
  if (emp.user.role === "inspector") return bad("Inspector logins are managed in Permits.");
  const left = /^\d{4}-\d{2}-\d{2}$/.test(b.left_on || "") ? b.left_on : nyToday();
  const reason = nn(b.reason, 60), notes = nn(b.notes, 1000);
  await env.DB.prepare("INSERT OR IGNORE INTO staff_profiles (user_id) VALUES (?)").bind(uid).run();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET active = 0 WHERE id = ?").bind(uid),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(uid),
    env.DB.prepare(`UPDATE staff_profiles SET archived_at = datetime('now'), archived_by = ?, left_on = ?, left_reason = ?,
        office_notes = CASE WHEN ? IS NULL THEN office_notes ELSE trim(COALESCE(office_notes, '') || char(10) || ?) END, updated_at = datetime('now') WHERE user_id = ?`)
      .bind(C.user.name, left, reason, notes, `Archived ${left}${reason ? ` (${reason})` : ""}: ${notes || ""}`.trim(), uid),
  ]);
  restrictCache = { t: 0, any: true };
  const out = { ok: true, upcoming: [], sm8: null };
  const s = await crmStaffFor(env, emp);
  if (s && env.CRM_DB) {
    await env.CRM_DB.prepare("UPDATE crm_staff SET active = 0, archived_at = datetime('now') WHERE id = ?").bind(s.id).run();
    if (b.sm8 !== false) { try { out.sm8 = await sm8SetStaffActive(env, s.id, false); } catch (e) { out.sm8 = { warning: "ServiceM8: " + String(e.message || e) }; } }
    out.upcoming = (await env.CRM_DB.prepare(`SELECT v.id, v.job_id, v.start_at, j.job_no, c.name AS customer FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id
        LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE v.active = 1 AND v.staff_id = ? AND v.start_at >= ? AND v.checked_out_at IS NULL ORDER BY v.start_at LIMIT 50`)
      .bind(s.id, nyToday() + " 00:00:00").all()).results;
  }
  return json(out);
}
async function restorePerson(request, env, C, emp) {
  const b = (await readJson(request)) || {}, uid = emp.user.id;
  if (emp.user.role === "admin" && !C.acc.admin) return bad("Only an admin can restore an admin.", 403);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET active = 1 WHERE id = ?").bind(uid),
    env.DB.prepare("UPDATE staff_profiles SET archived_at = NULL, archived_by = NULL, left_on = NULL, left_reason = NULL, updated_at = datetime('now') WHERE user_id = ?").bind(uid),
  ]);
  restrictCache = { t: 0, any: true };
  const out = { ok: true, sm8: null };
  const s = await crmStaffFor(env, emp);
  if (s && env.CRM_DB) {
    await env.CRM_DB.prepare("UPDATE crm_staff SET active = 1, archived_at = NULL WHERE id = ?").bind(s.id).run();
    if (b.sm8 !== false) { try { out.sm8 = await sm8SetStaffActive(env, s.id, true); } catch (e) { out.sm8 = { warning: "ServiceM8: " + String(e.message || e) }; } }
  }
  return json(out);
}

/* ------------------------------------------------------------------ hours (uAttend) */

async function timecard(env, C, emp, url) {
  const uaId = emp.profile.uattend_user_id;
  if (!env.UATTEND_API_KEY) return json({ connected: false, linked: !!uaId });
  if (!uaId) return json({ connected: true, linked: false });
  const date = url.searchParams.get("date");
  const raw = await ua(env, "/timecards", okDate(date) ? { UserId: uaId, Date: date } : { UserId: uaId });
  const out = { connected: true, linked: true, ...normalizeTimecard(raw) };
  if (C.acc.admin && url.searchParams.get("raw") === "1") out.raw = raw;
  return json(out);
}

async function teamHours(env, url) {
  if (!env.UATTEND_API_KEY) return json({ connected: false, people: [] });
  const date = url.searchParams.get("date");
  const rows = (await env.DB.prepare(`SELECT u.id, u.name, p.uattend_user_id FROM users u JOIN staff_profiles p ON p.user_id = u.id
    WHERE u.active = 1 AND p.uattend_user_id IS NOT NULL ORDER BY u.name`).all()).results;
  const out = [];
  let start = null, end = null;
  for (let i = 0; i < rows.length; i += 3) {
    const part = await Promise.all(rows.slice(i, i + 3).map(async (r) => {
      try {
        const t = normalizeTimecard(await ua(env, "/timecards", okDate(date) ? { UserId: r.uattend_user_id, Date: date } : { UserId: r.uattend_user_id }));
        start = start || t.start; end = end || t.end;
        const missing = t.days.filter((d) => d.pairs.some((p) => (p.in && !p.out) || (!p.in && p.out))).length;
        return { id: r.id, name: r.name, totals: t.totals, gross: t.gross, weeks: t.weeks, locked: t.locked, missing_punches: missing, start: t.start, end: t.end };
      } catch (e) { return { id: r.id, name: r.name, error: e.message }; }
    }));
    out.push(...part);
  }
  return json({ connected: true, start, end, people: out });
}

/* ------------------------------------------------------------------ jobs (from the CRM schedule) */

async function jobs(env, emp) {
  const s = await crmStaffFor(env, emp);
  if (!s) return json({ linked: false, visits: [], queued: [] });
  const today = nyToday();
  const from = addDays(today, -7) + " 00:00:00", to = addDays(today, 21) + " 23:59:59";
  const visits = (await env.CRM_DB.prepare(
    `SELECT v.id, v.job_id, v.start_at, v.end_at, v.note, v.checked_in_at, v.checked_out_at,
       j.job_no, j.status, j.site_address, j.description, c.name AS customer, cat.name AS category
     FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
     LEFT JOIN crm_categories cat ON cat.id = j.category_id
     WHERE v.active = 1 AND v.staff_id = ? AND v.start_at <= ? AND v.end_at >= ? ORDER BY v.start_at`
  ).bind(s.id, to, from).all()).results;
  const queued = (await env.CRM_DB.prepare(
    `SELECT j.id AS job_id, j.job_no, j.status, j.site_address, j.description, j.queue_until, c.name AS customer, q.name AS queue
     FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_queues q ON q.id = j.queue_id
     WHERE j.active = 1 AND j.queue_staff_id = ? AND j.status IN ('Quote','Work Order') ORDER BY j.queue_until LIMIT 50`
  ).bind(s.id).all().catch(() => ({ results: [] }))).results;
  return json({ linked: true, staff: s, today, visits, queued });
}

/* ------------------------------------------------------------------ files (pay stubs, attachments, documents) */

const FILE_KINDS = ["paystub", "discipline", "training", "timeoff", "document"];
async function listFiles(env, C, emp, url) {
  const kind = url.searchParams.get("kind");
  const where = ["user_id = ?"], b = [emp.user.id];
  if (kind && FILE_KINDS.includes(kind)) { where.push("kind = ?"); b.push(kind); }
  const ref = intOrNull(url.searchParams.get("ref"));
  if (ref) { where.push("ref_id = ?"); b.push(ref); }
  if (!C.acc.manage) where.push("private = 0");
  const rows = (await env.DB.prepare(`SELECT id, kind, ref_id, name, mime, size, pay_date, period_start, period_end, net_pay, note, private, uploaded_by, created_at, viewed_at
    FROM staff_files WHERE ${where.join(" AND ")} ORDER BY COALESCE(pay_date, created_at) DESC, id DESC LIMIT 300`).bind(...b).all()).results;
  return json({ files: rows });
}

async function uploadFiles(request, env, C, emp) {
  const uid = emp.user.id;
  const fd = await request.formData();
  const kind = String(fd.get("kind") || "document");
  if (!FILE_KINDS.includes(kind)) return bad("Unknown file type.");
  const owner = uid === C.user.id;
  // Employees can add their own documents and a note to their own time-off request; everything else is the office.
  if (!C.acc.manage && !(owner && (kind === "document" || kind === "timeoff"))) return bad("Not allowed.", 403);
  const ref = intOrNull(fd.get("ref_id"));
  let priv = 0;
  if (kind === "timeoff") {
    const t = ref && await env.DB.prepare("SELECT user_id FROM staff_timeoff WHERE id = ?").bind(ref).first();
    if (!t || t.user_id !== uid) return bad("Pick the time-off request.");
  }
  if (kind === "discipline") {
    const d = ref && await env.DB.prepare("SELECT user_id, visible FROM staff_discipline WHERE id = ?").bind(ref).first();
    if (!d || d.user_id !== uid) return bad("Pick the record.");
    priv = d.visible ? 0 : 1;
  }
  if (kind === "training") {
    const t = ref && await env.DB.prepare("SELECT user_id FROM staff_training WHERE id = ?").bind(ref).first();
    if (!t || t.user_id !== uid) return bad("Pick the training.");
  }
  if (kind === "document" && C.acc.manage && fd.get("private") === "1") priv = 1;
  const payDate = String(fd.get("pay_date") || "");
  if (kind === "paystub" && !okDate(payDate)) return bad("Enter the pay date.");
  const files = fd.getAll("file").filter((f) => f && typeof f === "object" && f.size);
  if (!files.length) return bad("Pick a file.");
  const ids = [];
  for (const f of files) {
    if (f.size > MAX_FILE) return bad(`${f.name} is over 25 MB.`);
    const key = `staff/${uid}/${kind}/${Date.now()}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}-${safeName(f.name)}`;
    await bucket(env).put(key, f.stream(), { httpMetadata: { contentType: f.type || "application/octet-stream" } });
    const r = await env.DB.prepare(`INSERT INTO staff_files (user_id, kind, ref_id, name, r2_key, mime, size, pay_date, period_start, period_end, net_pay, note, private, uploaded_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(uid, kind, ref, clean(fd.get("name") || f.name, 200) || "file", key, f.type || null, f.size,
      kind === "paystub" ? payDate : null,
      kind === "paystub" && okDate(fd.get("period_start")) ? fd.get("period_start") : null,
      kind === "paystub" && okDate(fd.get("period_end")) ? fd.get("period_end") : null,
      kind === "paystub" ? numOrNull(fd.get("net_pay")) : null,
      nn(fd.get("note"), 500), priv, C.user.name).run();
    ids.push(r.meta.last_row_id);
  }
  if (kind === "paystub" && fd.get("notify") === "1" && emp.user.active) {
    C.ctx.waitUntil(mail(env, emp.user.email, "Your pay stub is ready", "Your pay stub is ready",
      [["Pay date", fmtDay(payDate)]], [`Hi ${emp.user.name.split(" ")[0]}, a new pay stub was added to your Staff dashboard.`], `${C.origin}/staff/#/pay`));
  }
  if (kind === "timeoff" && owner && !C.acc.manage)
    C.ctx.waitUntil(mail(env, notifyTo(env), `${emp.user.name} added a file to a time-off request`, "File added to a time-off request", [["Employee", emp.user.name]], [], `${C.origin}/staff/#/timeoff`));
  return json({ ok: true, ids });
}

async function getFile(env, C, id, url) {
  const f = await env.DB.prepare("SELECT * FROM staff_files WHERE id = ?").bind(id).first();
  if (!f) return bad("Not found", 404);
  const owner = f.user_id === C.user.id;
  if (!C.acc.manage && !(owner && !f.private)) return bad("Not found", 404);
  const obj = await bucket(env).get(f.r2_key);
  if (!obj) return bad("That file is missing.", 404);
  if (owner && !f.viewed_at) await env.DB.prepare("UPDATE staff_files SET viewed_at = datetime('now') WHERE id = ?").bind(id).run();
  const dl = url.searchParams.get("dl") === "1";
  return new Response(obj.body, {
    headers: {
      "Content-Type": f.mime || "application/octet-stream",
      "Content-Disposition": `${dl ? "attachment" : "inline"}; filename="${safeName(f.name).replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    },
  });
}
async function editFile(request, env, id) {
  const b = await readJson(request);
  const f = await env.DB.prepare("SELECT id FROM staff_files WHERE id = ?").bind(id).first();
  if (!f) return bad("Not found", 404);
  await env.DB.prepare("UPDATE staff_files SET pay_date = COALESCE(?, pay_date), period_start = ?, period_end = ?, net_pay = ?, note = ? WHERE id = ?")
    .bind(okDate(b.pay_date) ? b.pay_date : null, okDate(b.period_start) ? b.period_start : null, okDate(b.period_end) ? b.period_end : null, numOrNull(b.net_pay), nn(b.note, 500), id).run();
  return json({ ok: true });
}
async function deleteFile(env, id) {
  const f = await env.DB.prepare("SELECT r2_key FROM staff_files WHERE id = ?").bind(id).first();
  if (!f) return bad("Not found", 404);
  await bucket(env).delete(f.r2_key).catch(() => {});
  await env.DB.prepare("DELETE FROM staff_files WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ time off */

async function listTimeoff(env, emp) {
  const rows = (await env.DB.prepare(`SELECT t.*, (SELECT COUNT(*) FROM staff_files f WHERE f.kind = 'timeoff' AND f.ref_id = t.id) AS files
    FROM staff_timeoff t WHERE t.user_id = ? ORDER BY t.start_date DESC LIMIT 200`).bind(emp.user.id).all()).results;
  return json({ timeoff: rows });
}
async function allTimeoff(env, url) {
  const status = url.searchParams.get("status") || "";
  const today = nyToday();
  const where = status === "Pending" ? "t.status = 'Pending'" : status === "upcoming" ? "t.status = 'Approved' AND t.end_date >= ?1" : "t.start_date >= date(?1, '-90 days')";
  const rows = (await env.DB.prepare(`SELECT t.*, u.name AS employee, (SELECT COUNT(*) FROM staff_files f WHERE f.kind = 'timeoff' AND f.ref_id = t.id) AS files
    FROM staff_timeoff t JOIN users u ON u.id = t.user_id WHERE ${where} ORDER BY t.start_date LIMIT 300`).bind(...(status === "Pending" ? [] : [today])).all()).results;
  return json({ timeoff: rows, today });
}
async function requestTimeoff(request, env, C, emp) {
  const b = await readJson(request);
  const kind = TIMEOFF_KINDS.includes(b.kind) ? b.kind : "Other";
  if (!okDate(b.start_date)) return bad("Pick the first day off.");
  const end = okDate(b.end_date) ? b.end_date : b.start_date;
  if (end < b.start_date) return bad("The last day is before the first day.");
  const owner = emp.user.id === C.user.id;
  if (owner && !C.acc.manage && b.start_date < addDays(nyToday(), -30)) return bad("That's more than 30 days ago. Ask the office.");
  const approve = C.acc.manage && b.approve === true;
  const partDay = b.part_day ? 1 : 0;
  const r = await env.DB.prepare(`INSERT INTO staff_timeoff (user_id, kind, start_date, end_date, part_day, hours, note, status, decided_by, decided_at, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(emp.user.id, kind, b.start_date, end, partDay, numOrNull(b.hours), nn(b.note, 1000),
    approve ? "Approved" : "Pending", approve ? C.user.name : null, approve ? nowUtc() : null, C.user.name).run();
  const when = b.start_date === end ? fmtDay(b.start_date) : `${fmtDay(b.start_date)} – ${fmtDay(end)}`;
  if (!approve) C.ctx.waitUntil(mail(env, notifyTo(env), `Time-off request: ${emp.user.name}, ${when}`, "New time-off request",
    [["Employee", emp.user.name], ["Type", kind], ["Dates", when], ["Hours", partDay && b.hours ? String(b.hours) : partDay ? "Part day" : ""], ["Note", clean(b.note, 1000)]],
    [], `${C.origin}/staff/#/timeoff/${r.meta.last_row_id}`));
  return json({ ok: true, id: r.meta.last_row_id });
}
async function getTimeoff(env, C, id) {
  const t = await env.DB.prepare("SELECT t.*, u.name AS employee FROM staff_timeoff t JOIN users u ON u.id = t.user_id WHERE t.id = ?").bind(id).first();
  if (!t || !(t.user_id === C.user.id || C.acc.manage)) return bad("Not found", 404);
  const files = (await env.DB.prepare("SELECT id, name, mime, size, created_at FROM staff_files WHERE kind = 'timeoff' AND ref_id = ?").bind(id).all()).results;
  let conflicts = [], overlaps = [];
  if (C.acc.manage) {
    const emp = await employee(env, t.user_id);
    const s = await crmStaffFor(env, emp);
    if (s) conflicts = (await env.CRM_DB.prepare(`SELECT v.start_at, v.end_at, j.job_no, j.site_address, c.name AS customer FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id
      LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE v.active = 1 AND v.staff_id = ? AND v.start_at <= ? AND v.end_at >= ? ORDER BY v.start_at`)
      .bind(s.id, t.end_date + " 23:59:59", t.start_date + " 00:00:00").all()).results;
    overlaps = (await env.DB.prepare(`SELECT t.start_date, t.end_date, t.kind, t.status, u.name AS employee FROM staff_timeoff t JOIN users u ON u.id = t.user_id
      WHERE t.id != ? AND t.status IN ('Approved','Pending') AND t.start_date <= ? AND t.end_date >= ? ORDER BY t.start_date`).bind(id, t.end_date, t.start_date).all()).results;
  }
  return json({ timeoff: t, files, conflicts, overlaps });
}
async function updateTimeoff(request, env, C, id) {
  const b = await readJson(request);
  const t = await env.DB.prepare("SELECT t.*, u.name AS employee, u.email FROM staff_timeoff t JOIN users u ON u.id = t.user_id WHERE t.id = ?").bind(id).first();
  if (!t || !(t.user_id === C.user.id || C.acc.manage)) return bad("Not found", 404);
  const when = t.start_date === t.end_date ? fmtDay(t.start_date) : `${fmtDay(t.start_date)} – ${fmtDay(t.end_date)}`;
  if (b.status === "Cancelled") {
    if (t.user_id !== C.user.id && !C.acc.manage) return bad("Not allowed.", 403);
    if (!C.acc.manage && !(t.status === "Pending" || (t.status === "Approved" && t.start_date > nyToday()))) return bad("This can't be cancelled from here now. Ask the office.");
    await env.DB.prepare("UPDATE staff_timeoff SET status = 'Cancelled', decided_by = ?, decided_at = ? WHERE id = ?").bind(C.user.name, nowUtc(), id).run();
    if (t.user_id === C.user.id && t.status === "Approved")
      C.ctx.waitUntil(mail(env, notifyTo(env), `Time off cancelled: ${t.employee}, ${when}`, "Approved time off was cancelled", [["Employee", t.employee], ["Dates", when], ["Type", t.kind]], [], `${C.origin}/staff/#/timeoff`));
    return json({ ok: true });
  }
  if (!C.acc.manage) return bad("Only the office can approve time off.", 403);
  if (b.status === "Approved" || b.status === "Denied") {
    await env.DB.prepare("UPDATE staff_timeoff SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?")
      .bind(b.status, C.user.name, nowUtc(), nn(b.decision_note, 1000), id).run();
    if (t.user_id !== C.user.id) C.ctx.waitUntil(mail(env, t.email, `Time off ${b.status.toLowerCase()}: ${when}`, `Your time off was ${b.status.toLowerCase()}`,
      [["Dates", when], ["Type", t.kind], ["Note from the office", clean(b.decision_note, 1000)]], [`Hi ${t.employee.split(" ")[0]},`], `${C.origin}/staff/#/timeoff`));
    return json({ ok: true });
  }
  // Office edit of dates / type.
  if (b.start_date && !okDate(b.start_date)) return bad("Check the dates.");
  const start = b.start_date || t.start_date, end = okDate(b.end_date) ? b.end_date : t.end_date;
  if (end < start) return bad("The last day is before the first day.");
  await env.DB.prepare("UPDATE staff_timeoff SET kind = ?, start_date = ?, end_date = ?, part_day = ?, hours = ?, note = ? WHERE id = ?")
    .bind(TIMEOFF_KINDS.includes(b.kind) ? b.kind : t.kind, start, end, b.part_day ? 1 : 0, numOrNull(b.hours), nn(b.note ?? t.note, 1000), id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ discipline */

async function listDiscipline(env, C, emp) {
  const rows = (await env.DB.prepare(`SELECT d.*, (SELECT COUNT(*) FROM staff_files f WHERE f.kind = 'discipline' AND f.ref_id = d.id ${C.acc.manage ? "" : "AND f.private = 0"}) AS files
    FROM staff_discipline d WHERE d.user_id = ? ${C.acc.manage ? "" : "AND d.visible = 1"} ORDER BY d.incident_date DESC, d.id DESC`).bind(emp.user.id).all()).results;
  return json({ discipline: rows });
}
async function addDiscipline(request, env, C, emp) {
  const b = await readJson(request);
  if (!okDate(b.incident_date)) return bad("Enter the date.");
  const summary = clean(b.summary, 300);
  if (!summary) return bad("Write a short summary.");
  const visible = b.visible === false ? 0 : 1;
  const r = await env.DB.prepare(`INSERT INTO staff_discipline (user_id, incident_date, kind, area, summary, details, action_plan, visible, created_by) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(emp.user.id, b.incident_date, DISC_KINDS.includes(b.kind) ? b.kind : "Note to file", DISC_AREAS.includes(b.area) ? b.area : null, summary,
      nn(b.details, 6000), nn(b.action_plan, 3000), visible, C.user.name).run();
  if (visible && b.notify !== false && emp.user.active && emp.user.id !== C.user.id)
    C.ctx.waitUntil(mail(env, emp.user.email, "You have a record to review", "A record was added to your file",
      [], [`Hi ${emp.user.name.split(" ")[0]}, the office added a record to your Staff dashboard. Please log in to read it and acknowledge that you've seen it.`], `${C.origin}/staff/#/discipline`));
  return json({ ok: true, id: r.meta.last_row_id });
}
async function updateDiscipline(request, env, C, id) {
  const b = await readJson(request);
  const d = await env.DB.prepare("SELECT * FROM staff_discipline WHERE id = ?").bind(id).first();
  if (!d || !(C.acc.manage || (d.user_id === C.user.id && d.visible))) return bad("Not found", 404);
  if (b.acknowledge) {
    if (d.user_id !== C.user.id) return bad("Only the employee can acknowledge this.", 403);
    if (d.ack_at) return bad("Already acknowledged.");
    const name = clean(b.ack_name, 100);
    if (!name) return bad("Type your name to acknowledge.");
    await env.DB.prepare("UPDATE staff_discipline SET ack_at = ?, ack_name = ?, ack_comment = ? WHERE id = ?").bind(nowUtc(), name, nn(b.ack_comment, 2000), id).run();
    if (b.ack_comment) C.ctx.waitUntil(mail(env, notifyTo(env), `${C.user.name} commented on a record`, "Employee comment on a record",
      [["Employee", C.user.name], ["Record", d.summary], ["Comment", clean(b.ack_comment, 2000)]], [], `${C.origin}/staff/#/e/${d.user_id}/discipline`));
    return json({ ok: true });
  }
  if (!C.acc.manage) return bad("Not allowed.", 403);
  const visible = b.visible === undefined ? d.visible : b.visible ? 1 : 0;
  await env.DB.prepare(`UPDATE staff_discipline SET incident_date = ?, kind = ?, area = ?, summary = ?, details = ?, action_plan = ?, visible = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(okDate(b.incident_date) ? b.incident_date : d.incident_date, DISC_KINDS.includes(b.kind) ? b.kind : d.kind, DISC_AREAS.includes(b.area) ? b.area : d.area,
      clean(b.summary ?? d.summary, 300) || d.summary, nn(b.details ?? d.details, 6000), nn(b.action_plan ?? d.action_plan, 3000), visible, id).run();
  await env.DB.prepare("UPDATE staff_files SET private = ? WHERE kind = 'discipline' AND ref_id = ?").bind(visible ? 0 : 1, id).run();
  return json({ ok: true });
}
async function deleteDiscipline(env, id) {
  const files = (await env.DB.prepare("SELECT r2_key FROM staff_files WHERE kind = 'discipline' AND ref_id = ?").bind(id).all()).results;
  for (const f of files) await bucket(env).delete(f.r2_key).catch(() => {});
  await env.DB.batch([
    env.DB.prepare("DELETE FROM staff_files WHERE kind = 'discipline' AND ref_id = ?").bind(id),
    env.DB.prepare("DELETE FROM staff_discipline WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ training */

async function trainingItems(env, url) {
  const all = url.searchParams.get("all") === "1";
  const rows = (await env.DB.prepare(`SELECT i.*, (SELECT COUNT(*) FROM staff_training t WHERE t.item_id = i.id) AS people FROM staff_training_items i ${all ? "" : "WHERE i.active = 1"} ORDER BY i.active DESC, i.category, i.name`).all()).results;
  return json({ items: rows });
}
async function saveTrainingItem(request, env, id) {
  const b = await readJson(request);
  const name = clean(b.name, 150);
  if (!name) return bad("Enter a name.");
  const vals = [name, nn(b.category, 60), nn(b.description, 2000), intOrNull(b.renew_months) || null, b.active === false ? 0 : 1];
  if (id) await env.DB.prepare("UPDATE staff_training_items SET name = ?, category = ?, description = ?, renew_months = ?, active = ? WHERE id = ?").bind(...vals, id).run();
  else id = (await env.DB.prepare("INSERT INTO staff_training_items (name, category, description, renew_months, active) VALUES (?,?,?,?,?)").bind(...vals).run()).meta.last_row_id;
  return json({ ok: true, id });
}
async function listTraining(env, emp) {
  const rows = (await env.DB.prepare(`SELECT t.*, i.category, i.description, (SELECT COUNT(*) FROM staff_files f WHERE f.kind = 'training' AND f.ref_id = t.id) AS files
    FROM staff_training t LEFT JOIN staff_training_items i ON i.id = t.item_id WHERE t.user_id = ? ORDER BY t.name`).bind(emp.user.id).all()).results;
  return json({ training: rows, today: nyToday() });
}
async function addTraining(request, env, C, emp) {
  const b = await readJson(request);
  const ids = Array.isArray(b.item_ids) ? b.item_ids.map(intOrNull).filter(Boolean) : [];
  const custom = clean(b.name, 150);
  if (!ids.length && !custom) return bad("Pick the training.");
  const trainedOn = okDate(b.trained_on) ? b.trained_on : nyToday();
  const status = b.status === "In training" ? "In training" : "Trained";
  const signoff = C.acc.manage && b.sign_off === true && status === "Trained";
  const stmts = [], names = [];
  const add = (itemId, name, renew) => {
    names.push(name);
    const exp = okDate(b.expires_on) ? b.expires_on : renew ? addMonths(trainedOn, renew) : null;
    stmts.push(env.DB.prepare(`INSERT INTO staff_training (user_id, item_id, name, status, trained_on, trainer, expires_on, notes, signed_off_by, signed_off_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(emp.user.id, itemId, name, status, trainedOn, nn(b.trainer, 100), exp, nn(b.notes, 2000), signoff ? C.user.name : null, signoff ? nowUtc() : null, C.user.name));
  };
  if (ids.length) {
    const items = (await env.DB.prepare(`SELECT id, name, renew_months FROM staff_training_items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
    for (const it of items) add(it.id, it.name, it.renew_months);
  }
  if (custom) add(null, custom, intOrNull(b.renew_months));
  if (!stmts.length) return bad("Pick the training.");
  const res = await env.DB.batch(stmts);
  if (b.notify !== false && emp.user.active && emp.user.id !== C.user.id)
    C.ctx.waitUntil(mail(env, emp.user.email, "Training to sign off", "Please sign off on your training",
      [["Training", names.join(", ")]],
      [`Hi ${emp.user.name.split(" ")[0]}, training was added to your Staff dashboard. Please log in and sign that you received it.`], `${C.origin}/staff/#/training`));
  return json({ ok: true, ids: res.map((r) => r.meta.last_row_id) });
}
async function updateTraining(request, env, C, id) {
  const b = await readJson(request);
  const t = await env.DB.prepare("SELECT * FROM staff_training WHERE id = ?").bind(id).first();
  if (!t || !(C.acc.manage || t.user_id === C.user.id)) return bad("Not found", 404);
  if (b.employee_sign) {
    if (t.user_id !== C.user.id) return bad("Only the employee can sign this.", 403);
    const name = clean(b.sig_name, 100);
    if (!name) return bad("Type your name to sign.");
    await env.DB.prepare("UPDATE staff_training SET emp_signed_at = ?, emp_sig_name = ? WHERE id = ?").bind(nowUtc(), name, id).run();
    return json({ ok: true });
  }
  if (!C.acc.manage) return bad("Not allowed.", 403);
  if (b.sign_off !== undefined) {
    await env.DB.prepare("UPDATE staff_training SET signed_off_by = ?, signed_off_at = ?, status = CASE WHEN ? THEN 'Trained' ELSE status END WHERE id = ?")
      .bind(b.sign_off ? C.user.name : null, b.sign_off ? nowUtc() : null, b.sign_off ? 1 : 0, id).run();
    return json({ ok: true });
  }
  await env.DB.prepare("UPDATE staff_training SET status = ?, trained_on = ?, trainer = ?, expires_on = ?, notes = ? WHERE id = ?")
    .bind(b.status === "In training" ? "In training" : "Trained", okDate(b.trained_on) ? b.trained_on : t.trained_on, nn(b.trainer ?? t.trainer, 100),
      okDate(b.expires_on) ? b.expires_on : b.expires_on === "" ? null : t.expires_on, nn(b.notes ?? t.notes, 2000), id).run();
  return json({ ok: true });
}
async function deleteTraining(env, id) {
  const files = (await env.DB.prepare("SELECT r2_key FROM staff_files WHERE kind = 'training' AND ref_id = ?").bind(id).all()).results;
  for (const f of files) await bucket(env).delete(f.r2_key).catch(() => {});
  await env.DB.batch([
    env.DB.prepare("DELETE FROM staff_files WHERE kind = 'training' AND ref_id = ?").bind(id),
    env.DB.prepare("DELETE FROM staff_training WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}
