/**
 * Septic Specialists – work orders inside a job. Job #1210 is the customer, estimate and invoice. The work on it is split into
 * 1210-1 (pump-out), 1210-2 (install), 1210-3 (sand)… Each one is closed by whoever did it, on its own day, and another can be opened any time.
 *
 *   /api/work/*   its own address, so a login without the CRM app (the pump truck) can still use it
 *
 * A booking makes its work order by itself: the kind of booking (or the job's category) picks the type, and a second booking of the
 * same type joins the open one. Closing every work order never completes or invoices the job: the office does that.
 * Completing the job closes whatever is still open. ServiceM8 doesn't know about work orders.
 */
import { currentUser, json, bad, clean, readJson, sameOrigin } from "./permits.js";
import { accessOf, nyToday, ensureSchema as ensureStaff } from "./staff.js";
import { permsFor } from "./perms.js";
import { handleSand } from "./sandplan.js";
import { saveStart, startKeys, crewStatus, trackOf } from "./frontpage.js";
import { myStaff, canSeeJob, systemNote, workTypes, sandStatus, periodRange, userStaffMap } from "./crm.js";

export const TYPES = { pump: "Pump-out", service: "Service", atu: "ATU maintenance", install: "Install", sand: "Dump truck / sand", other: "Other work" };
const KIND_TYPE = { pump: "pump", atu: "atu", dump: "sand", service: "service", install: "install" }, TYPE_KIND = { pump: "pump", atu: "atu", sand: "dump", service: "service", install: "install", other: "job" };
const APP_TYPES = { pump: ["pump"], service: ["service", "atu"] };
class Stop extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
const all = async (env, sql, ...b) => (await env.CRM_DB.prepare(sql).bind(...b).all()).results, one = (env, sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).first(), run = (env, sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).run();
const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };

let ready = null;
export const ensureWork = (env) => (ready ||= (async () => {
  await env.CRM_DB.batch([`CREATE TABLE IF NOT EXISTS crm_work_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Open',
    note TEXT, made TEXT NOT NULL DEFAULT 'person', late INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_on TEXT, done_by TEXT, done_staff INTEGER, done_note TEXT, UNIQUE (job_id, seq))`, "CREATE INDEX IF NOT EXISTS crm_wo_status ON crm_work_orders(status, type)", "CREATE INDEX IF NOT EXISTS crm_wo_done ON crm_work_orders(done_on)"].map((s) => env.CRM_DB.prepare(s)));
  try { await run(env, "ALTER TABLE crm_visits ADD COLUMN wo_id INTEGER"); } catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
  try { await run(env, "ALTER TABLE crm_visits ADD COLUMN loads REAL"); } catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
  await run(env, "CREATE INDEX IF NOT EXISTS crm_visits_wo ON crm_visits(wo_id)");
})().catch((e) => { ready = null; throw e; }));

export async function categoryTypes(env) { const { map, cats } = await workTypes(env), out = {}; for (const c of cats) out[c.id] = map[c.id] === "service" && /\batu\b|aerobic/i.test(c.name) ? "atu" : map[c.id]; return out; }
// No kind and no category: go by what the job says.
const SAYS = [[/\batu\b.{0,20}maint|bi-?annual|aerobic.{0,20}maint/i, "atu"], [/deliver\w*\b.{0,20}\b(sand|dirt|fill)/i, "sand"], [/pump[\s-]*out/i, "pump"], [/warranty|repair|troubleshoot|diagnos|float|alarm|service call/i, "service"], [/install/i, "install"]];
const guess = (d) => (SAYS.find(([re]) => re.test(String(d || "").slice(0, 160))) || [])[1] || "other";
export const visitType = (v, cat) => KIND_TYPE[v.kind] || (v.category_id && cat[v.category_id]) || guess(v.about);

// Gives every booking on an open job its work order, and closes what's left when the office completes a job. Safe to run any time.
export async function syncWork(env, jobId) {
  await ensureWork(env); const one_ = jobId ? " AND v.job_id = " + Number(jobId) : "";
  await env.CRM_DB.batch([
    env.CRM_DB.prepare(`UPDATE crm_work_orders SET status = 'Done', done_by = 'Job completed', done_on = (SELECT CASE WHEN length(ifnull(j.completion_date, '')) >= 10 THEN substr(j.completion_date, 1, 10) ELSE ? END FROM crm_jobs j WHERE j.id = crm_work_orders.job_id)
      WHERE status = 'Open' AND late = 0 AND job_id IN (SELECT id FROM crm_jobs WHERE status = 'Completed')`).bind(nyToday()),
    env.CRM_DB.prepare("UPDATE crm_work_orders SET status = 'Cancelled', done_by = 'Job closed', done_on = ? WHERE status = 'Open' AND job_id IN (SELECT id FROM crm_jobs WHERE status = 'Unsuccessful' OR active = 0)").bind(nyToday())]);
  // A finished job gets no new work orders from old bookings, only from ones made after someone opened more work on it.
  const rows = await all(env, `SELECT v.id, v.kind, v.job_id, v.start_at, j.category_id, substr(j.description, 1, 160) AS about, j.status FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id WHERE v.active = 1 AND v.wo_id IS NULL AND j.active = 1${one_}
    AND (j.status = 'Work Order' OR EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.status = 'Open' AND w.late = 1 AND v.start_at >= date(w.created_at, '-1 day'))) ORDER BY v.start_at, v.id LIMIT 400`);
  if (!rows.length) return 0;
  const cat = await categoryTypes(env), by = new Map();
  for (const v of rows) { const t = visitType(v, cat), k = v.job_id + "|" + t, g = by.get(k) || { job: v.job_id, t, ids: [], day: "", late: v.status === "Completed" ? 1 : 0 }; g.ids.push(v.id); g.day = v.start_at.slice(0, 10); by.set(k, g); }
  const S = [...by.values()].flatMap((g) => [
    env.CRM_DB.prepare(`INSERT INTO crm_work_orders (job_id, seq, type, made, late, created_by) SELECT ?1, (SELECT ifnull(MAX(seq), 0) + 1 FROM crm_work_orders WHERE job_id = ?1), ?2, 'booking', ?4, 'Schedule'
      WHERE NOT EXISTS (SELECT 1 FROM crm_work_orders WHERE job_id = ?1 AND type = ?2 AND (status = 'Open' OR (status = 'Done' AND done_on >= ?3)))`).bind(g.job, g.t, g.day, g.late),
    env.CRM_DB.prepare("UPDATE crm_visits SET wo_id = (SELECT id FROM crm_work_orders WHERE job_id = ?1 AND type = ?2 AND status IN ('Open', 'Done') ORDER BY status = 'Open' DESC, seq DESC LIMIT 1) WHERE wo_id IS NULL AND id IN (SELECT value FROM json_each(?3))").bind(g.job, g.t, JSON.stringify(g.ids))]);
  for (let i = 0; i < S.length; i += 80) await env.CRM_DB.batch(S.slice(i, i + 80));
  return by.size;
}
// Changing a booking from, say, install to pump-out moves it to the right work order.
export async function rekindVisit(env, visitId) {
  await ensureWork(env); const v = await one(env, "SELECT wo_id, job_id FROM crm_visits WHERE id = ?", visitId); if (!v || !v.wo_id) return;
  await env.CRM_DB.batch([env.CRM_DB.prepare("UPDATE crm_visits SET wo_id = NULL WHERE id = ?").bind(visitId),
    env.CRM_DB.prepare("DELETE FROM crm_work_orders WHERE id = ?1 AND made = 'booking' AND status = 'Open' AND NOT EXISTS (SELECT 1 FROM crm_visits WHERE wo_id = ?1) AND seq = (SELECT MAX(seq) FROM crm_work_orders WHERE job_id = ?2)").bind(v.wo_id, v.job_id)]);
}

/* ------------------------------------------------------------------ open, close, reopen */

const wo = (env, id) => one(env, "SELECT w.*, j.job_no, j.status AS job_status FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id WHERE w.id = ?", id);
const no = (w) => `${w.job_no}-${w.seq}`;
export async function openWork(env, user, jobId, { type, note, made = "person" }) {
  if (!TYPES[type]) throw new Stop("Pick what kind of work it is.");
  const j = await one(env, "SELECT id, job_no, status FROM crm_jobs WHERE id = ? AND active = 1", jobId); if (!j) throw new Stop("Job not found.", 404); if (j.status === "Unsuccessful") throw new Stop("This job is marked unsuccessful. Change its status first.");
  await syncWork(env, jobId);
  const r = await run(env, "INSERT INTO crm_work_orders (job_id, seq, type, note, made, late, created_by) SELECT ?1, ifnull(MAX(seq), 0) + 1, ?2, ?3, ?4, ?5, ?6 FROM crm_work_orders WHERE job_id = ?1", jobId, type, note || null, made, j.status === "Completed" ? 1 : 0, user.name);
  const w = await wo(env, r.meta.last_row_id); await systemNote(env, jobId, user, `Opened work order ${no(w)}: ${TYPES[type]}${note ? ` (${note})` : ""}`); return w;
}
export async function closeWork(env, user, w, note, staffId) {
  const r = await run(env, "UPDATE crm_work_orders SET status = 'Done', done_on = ?, done_by = ?, done_staff = ?, done_note = ? WHERE id = ? AND status = 'Open'", nyToday(), user.name, staffId || null, note || null, w.id);
  if (r.meta.changes) await systemNote(env, w.job_id, user, `Closed work order ${no(w)}: ${TYPES[w.type]}${note ? ` (${note})` : ""}`); return !!r.meta.changes;
}
// Used when a pick-up, an ATU inspection or the last load of sand finishes the work. Returns the numbers it closed.
export async function closeByType(env, user, jobId, type, note) {
  if (!jobId) return []; await syncWork(env, jobId); const me = await myStaff(env, user), out = [];
  for (const w of await all(env, "SELECT w.*, j.job_no FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id WHERE w.job_id = ? AND w.type = ? AND w.status = 'Open'", jobId, type)) if (await closeWork(env, user, w, note, me && me.id)) out.push(no(w));
  return out;
}
const office = (C) => C.perms.jobs_edit || C.perms.schedule;
async function mayTouch(env, C, w) {
  if (office(C)) return true; if (w.created_by === C.user.name) return true;
  return !!(C.me && (await one(env, "SELECT 1 FROM crm_visits WHERE wo_id = ? AND staff_id = ? AND active = 1", w.id, C.me.id)));
}
async function jobWork(env, C, jobId) {
  if (!C.perms.jobs_all && !C.perms.schedule && !(await canSeeJob(env, C.user, jobId))) throw new Stop("That job isn't on your schedule.", 403);
  await syncWork(env, jobId); const j = await one(env, "SELECT id, job_no, status FROM crm_jobs WHERE id = ?", jobId); if (!j) throw new Stop("Job not found.", 404);
  const L = await all(env, "SELECT * FROM crm_work_orders WHERE job_id = ? ORDER BY seq", jobId), V = await all(env, "SELECT v.wo_id, v.staff_id, v.start_at, v.end_at, s.name AS staff FROM crm_visits v LEFT JOIN crm_staff s ON s.id = v.staff_id WHERE v.job_id = ? AND v.active = 1 AND v.wo_id IS NOT NULL ORDER BY v.start_at", jobId), today = nyToday(), orders = [];
  for (const w of L) { const vs = V.filter((v) => v.wo_id === w.id), next = vs.find((v) => v.start_at.slice(0, 10) >= today); orders.push({ id: w.id, no: `${j.job_no}-${w.seq}`, type: w.type, label: TYPES[w.type], kind: TYPE_KIND[w.type], status: w.status, note: w.note, done_on: w.done_on, done_by: w.done_by, done_note: w.done_note, by: w.made === "person" ? w.created_by : null, people: [...new Set(vs.map((v) => v.staff).filter(Boolean))], next: next ? next.start_at : null, last: vs.length ? vs[vs.length - 1].start_at : null, mine: await mayTouch(env, C, w) }); }
  const live = orders.filter((o) => o.status !== "Cancelled");
  return { job_id: j.id, job_no: j.job_no, job_status: j.status, orders, all_done: live.length > 0 && live.every((o) => o.status === "Done") && j.status === "Work Order", types: TYPES, can: { office: office(C), complete: C.perms.jobs_edit, book: C.perms.schedule } };
}

/* ------------------------------------------------------------------ a crew's board, and jobs ready to complete */

async function board(env, C, app) {
  await syncWork(env); const types = APP_TYPES[app] || APP_TYPES.service, seeAll = C.perms.jobs_all || C.perms.schedule, today = nyToday();
  const W = await all(env, `SELECT w.id, w.job_id, w.seq, w.type, w.note, w.created_by, w.made, w.created_at, j.job_no, j.site_address, j.description, c.name AS customer FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
    WHERE w.status = 'Open' AND w.type IN (SELECT value FROM json_each(?)) ORDER BY w.id DESC LIMIT 300`, JSON.stringify(types));
  const ids = JSON.stringify([...new Set(W.map((w) => w.job_id))]), V = await all(env, `SELECT v.wo_id, v.job_id, v.staff_id, v.start_at, v.end_at, s.name AS staff, w.seq, w.type, w.status FROM crm_visits v LEFT JOIN crm_staff s ON s.id = v.staff_id JOIN crm_work_orders w ON w.id = v.wo_id
    WHERE v.active = 1 AND v.job_id IN (SELECT value FROM json_each(?)) ORDER BY v.start_at`, ids);
  const rows = W.map((w) => { const vs = V.filter((v) => v.wo_id === w.id), next = vs.find((v) => v.start_at.slice(0, 10) >= today) || vs[vs.length - 1] || null, d = next && next.start_at.slice(0, 10);
    const others = [...new Map(V.filter((v) => v.wo_id !== w.id && v.job_id === w.job_id && v.status === "Open" && v.start_at.slice(0, 10) >= today).map((v) => [v.wo_id, `${w.job_no}-${v.seq} ${TYPES[v.type]}${v.staff ? ", " + v.staff : ""}|${v.start_at}`])).values()].map((x) => { const [t, at] = x.split("|"); return { t, at }; });
    return { id: w.id, job_id: w.job_id, no: `${w.job_no}-${w.seq}`, type: w.type, label: TYPES[w.type], site_address: w.site_address, customer: w.customer, about: clean(w.note || w.description || "", 220), people: [...new Set(vs.map((v) => (/^holding\b/i.test(v.staff || "") ? "no tech picked yet" : v.staff)).filter(Boolean))], start_at: next && next.start_at, end_at: next && next.end_at, when: !d ? "none" : d < today ? "past" : d === today ? "today" : (Date.parse(d) - Date.parse(today)) / 864e5 > 30 ? "far" : "later", others, mine: !!(C.me && vs.some((v) => v.staff_id === C.me.id)) || (w.made === "person" && w.created_by === C.user.name) }; });
  return { today, all: seeAll, rows: seeAll ? rows : rows.filter((r) => r.mine), linked: !!C.me };
}
const readyJobs = (env) => all(env, `SELECT j.id, j.job_no, j.site_address, c.name AS customer, MAX(w.done_on) AS last FROM crm_jobs j JOIN crm_work_orders w ON w.job_id = j.id AND w.status <> 'Cancelled' LEFT JOIN crm_customers c ON c.id = j.customer_id
  WHERE j.active = 1 AND j.status = 'Work Order' GROUP BY j.id HAVING SUM(w.status = 'Open') = 0 ORDER BY last DESC LIMIT 100`);

/* ------------------------------------------------------------------ scoreboards */

// Work counts for everyone booked on it. Jobs finished before work orders existed count from their bookings.
async function tally(env, app, from, to) {
  const types = APP_TYPES[app], cat = await categoryTypes(env), P = new Map(), get = (id) => P.get(id) || P.set(id, { items: new Map(), hours: 0, gallons: 0, dumps: 0, reports: 0 }).get(id);
  const add = (sid, key, x) => { if (sid) get(sid).items.set(key, x); };
  const W = await all(env, `SELECT w.id, w.job_id, w.seq, w.type, w.done_on, w.done_staff, j.job_no, j.site_address, (SELECT json_group_array(DISTINCT v.staff_id) FROM crm_visits v WHERE v.wo_id = w.id AND v.active = 1 AND substr(v.start_at, 1, 10) <= w.done_on) AS who
    FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id WHERE w.status = 'Done' AND w.done_on BETWEEN ? AND ?`, from, to), has = new Set();
  for (const w of W) { if (!types.includes(w.type)) continue; const who = JSON.parse(w.who || "[]").filter(Boolean), x = { no: `${w.job_no}-${w.seq}`, job_id: w.job_id, type: w.type, day: w.done_on, address: w.site_address }; for (const s of who.length ? who : [w.done_staff]) add(s, "w" + w.id, x); }
  for (const r of await all(env, "SELECT DISTINCT job_id FROM crm_work_orders")) has.add(r.job_id);
  for (const v of await all(env, "SELECT v.staff_id, v.job_id, v.kind, v.start_at, v.end_at, j.job_no, j.site_address, j.category_id, substr(j.description, 1, 160) AS about, j.status FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id WHERE v.active = 1 AND v.staff_id IS NOT NULL AND v.start_at >= ? AND v.start_at < date(?, '+1 day')", from, to)) {
    const t = visitType(v, cat); if (!types.includes(t)) continue; const h = (Date.parse(v.end_at.replace(" ", "T") + "Z") - Date.parse(v.start_at.replace(" ", "T") + "Z")) / 36e5; get(v.staff_id).hours += h > 0 && h < 24 ? h : 0;
    if (v.status === "Completed" && !has.has(v.job_id)) add(v.staff_id, "j" + v.job_id, { no: String(v.job_no), job_id: v.job_id, type: t, day: v.start_at.slice(0, 10), address: v.site_address });
  }
  return P;
}
async function score(env, C, app, url) {
  await syncWork(env); if (!APP_TYPES[app]) throw new Stop("Pick a scoreboard."); const R = periodRange(url), shift = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10), len = R.days.length;
  const [P, B] = await Promise.all([tally(env, app, R.from, R.to), tally(env, app, shift(R.from, -len), shift(R.from, -1))]);
  const staff = await all(env, "SELECT id, name, job_title, email, user_id, active FROM crm_staff"), u2s = await userStaffMap(env, staff), get = (id) => P.get(id) || P.set(id, { items: new Map(), hours: 0, gallons: 0, dumps: 0, reports: 0 }).get(id);
  if (app === "pump") {
    for (const h of await all(env, "SELECT user_id, SUM(gallons) g FROM svc_hauls WHERE voided IS NULL AND collected_on BETWEEN ? AND ? GROUP BY user_id", R.from, R.to)) if (u2s[h.user_id]) get(u2s[h.user_id]).gallons += h.g;
    for (const l of await all(env, "SELECT user_id, COUNT(*) n FROM svc_loads WHERE substr(discharged_at, 1, 10) BETWEEN ? AND ? GROUP BY user_id", R.from, R.to)) if (u2s[l.user_id]) get(u2s[l.user_id]).dumps += l.n;
  } else for (const i of await all(env, "SELECT user_id, COUNT(*) n FROM svc_inspections WHERE voided IS NULL AND done_on BETWEEN ? AND ? GROUP BY user_id", R.from, R.to)) if (u2s[i.user_id]) get(u2s[i.user_id]).reports += i.n;
  if (C.me && !C.perms.team) get(C.me.id);
  const rows = [...P].map(([id, x]) => { const s = staff.find((y) => y.id === id) || { name: "Unknown" }, L = [...x.items.values()].sort((a, b) => b.day.localeCompare(a.day)); return { staff_id: id, name: s.name, me: !!C.me && C.me.id === id, done: L.length, service: L.filter((i) => i.type === "service").length, atu: L.filter((i) => i.type === "atu").length, before: B.get(id) ? B.get(id).items.size : 0, hours: Math.round(x.hours * 10) / 10, gallons: x.gallons, dumps: x.dumps, reports: x.reports, days: R.days.map((d) => L.filter((i) => i.day === d).length), list: L.slice(0, 60) }; })
    .filter((r) => (C.perms.team || r.me) && !/^holding\b/i.test(r.name)).sort((a, b) => b.done - a.done || b.gallons - a.gallons || a.name.localeCompare(b.name));
  return { app, period: R.kind, date: R.anchor, from: R.from, to: R.to, days: R.days, team: !!C.perms.team, linked: !!C.me, rows, prev: shift(R.from, -1), next: R.to < nyToday() ? shift(R.to, 1) : null };
}

export async function handleWork(request, env) {
  if (!env.CRM_DB || !env.DB) return bad("The databases aren't connected.", 503);
  const url = new URL(request.url), method = request.method, path = url.pathname.replace(/^\/api\/work/, "") || "/";
  try {
    if (method !== "GET" && !sameOrigin(request)) return bad("Forbidden", 403);
    const user = await currentUser(request, env); if (!user) return bad("Please log in.", 401); if (user.role === "inspector") return bad("Your login doesn't have this.", 403);
    await ensureStaff(env); const a = await env.DB.prepare("SELECT access FROM users WHERE id = ?").bind(user.id).first(); user.perms = permsFor(user.role, a && a.access);
    await ensureWork(env); const C = { user, perms: user.perms, me: await myStaff(env, user), apps: (await accessOf(env, user)).apps }; let m;
    if ((m = path.match(/^\/job\/(\d+)$/)) && method === "GET") return json(await jobWork(env, C, +m[1]));
    if (m && method === "POST") {
      const id = +m[1]; if (!C.perms.jobs_all && !C.perms.schedule && !(await canSeeJob(env, user, id))) throw new Stop("That job isn't on your schedule.", 403);
      const b = (await readJson(request)) || {}, loads = b.type === "sand" ? num(b.loads) : null; if (b.type === "sand" && (!loads || loads <= 0 || loads > 200)) throw new Stop("How many loads are needed?");
      const w = await openWork(env, user, id, { type: b.type, note: clean(b.note, 300) || (loads ? `${loads} load${loads === 1 ? "" : "s"}` : "") });
      if (loads) { const s = (await sandStatus(env, [id]))[id]; await run(env, "UPDATE crm_jobs SET sand_needed = ?, updated_at = datetime('now') WHERE id = ?", Math.max(s.needed, s.delivered) + loads, id); }
      return json({ ok: true, id: w.id, no: no(w), kind: TYPE_KIND[w.type] });
    }
    if ((m = path.match(/^\/(\d+)\/(close|reopen|cancel)$/)) && method === "POST") {
      const w = await wo(env, +m[1]); if (!w) throw new Stop("That work order is gone.", 404); if (!(await mayTouch(env, C, w))) throw new Stop("That work order isn't yours. Ask the office.", 403);
      const why = clean(((await readJson(request)) || {}).note, 300);
      if (m[2] === "close") { if (!(await closeWork(env, user, w, why, C.me && C.me.id))) throw new Stop("It's already closed.", 409); }
      else if (m[2] === "reopen") { if (w.status === "Open") throw new Stop("It's already open.", 409); if (!why) throw new Stop("Say what's left to do."); await run(env, "UPDATE crm_work_orders SET status = 'Open', done_on = NULL, done_by = NULL, done_staff = NULL, done_note = NULL, late = ?, note = ? WHERE id = ?", w.job_status === "Completed" ? 1 : 0, why, w.id); await systemNote(env, w.job_id, user, `Reopened work order ${no(w)}: ${why}`); }
      else { if (!office(C)) throw new Stop("Ask the office to cancel it.", 403); if (w.status !== "Open") throw new Stop("It's already closed.", 409); if (!why) throw new Stop("Say why."); if (await one(env, "SELECT 1 FROM crm_visits WHERE wo_id = ? AND active = 1 AND start_at >= ?", w.id, nyToday())) throw new Stop("It's still booked. Remove the booking first."); await run(env, "UPDATE crm_work_orders SET status = 'Cancelled', done_on = ?, done_by = ?, done_note = ? WHERE id = ?", nyToday(), user.name, why, w.id); await systemNote(env, w.job_id, user, `Cancelled work order ${no(w)}: ${why}`); }
      return json({ ok: true, no: no(w), work: await jobWork(env, C, w.job_id) });
    }
    if (path === "/board" && method === "GET") { const app = url.searchParams.get("app") === "pump" ? "pump" : "service"; if (!C.apps[app]) throw new Stop("Your login doesn't have that app.", 403); return json(await board(env, C, app)); }
    if (path === "/score" && method === "GET") { const app = url.searchParams.get("app"); if (!C.apps[app]) throw new Stop("Your login doesn't have that app.", 403); return json(await score(env, C, app, url)); }
    if (path === "/ready" && method === "GET") { if (!C.perms.jobs_edit || !C.perms.jobs_all) throw new Stop("Ask the office.", 403); await syncWork(env); return json({ jobs: await readyJobs(env) }); }
    if (path === "/sand" || path.startsWith("/sand/")) { if (method === "GET") await syncWork(env); const r = await handleSand(env, C, path, method, url, () => readJson(request), Stop); if (r) return json(r); }
    if (path === "/start" && method === "GET") return json({ keys: await startKeys(env, user), track: trackOf(user.role, C.apps, C.perms, C.me && C.me.job_title) });
    if (path === "/start" && method === "POST") { if (!(await saveStart(env, user, ((await readJson(request)) || {}).k))) throw new Stop("That step isn't on the list."); return json({ ok: true }); }
    if (path === "/crew" && method === "GET") { if (!C.perms.team) throw new Stop("Ask the office.", 403); return json(await crewStatus(env)); }
    return bad("Not found.", 404);
  } catch (e) { if (e instanceof Stop) return bad(e.message, e.code); console.log("work error", String(e), e && e.stack); return bad("Something went wrong. Try again.", 500); }
}
