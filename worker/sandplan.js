/**
 * Septic Specialists – sand planner for the operations manager: which jobs have their sand, which still need it, and which dump truck brings it,
 * from the next workday out to four weeks. Part of /api/work/* (workorders.js does the login).
 *
 *   GET  /sand?from=&days=        installs by day, dump truck deliveries by day, jobs that need sand with no date
 *   POST /sand/book               { job_id, day, start, staff_id, loads }   books the dump truck (a normal booking, so it's on dispatch and in ServiceM8)
 *   POST /sand/visit/:id          { day, start, staff_id, loads } or { remove: true }
 *   POST /sand/needed             { job_id, loads }   total loads the job needs
 *   PUT  /sand/settings           { drivers: [staff ids], per_load }
 *
 * Loads needed come from the estimate's sand lines unless someone typed a number. Delivered comes from pit receipts.
 */
import { clean } from "./permits.js";
import { nyToday, addDays } from "./staff.js";
import { getSetting, setSetting, sandStatus, saveVisitCore, deleteVisit } from "./crm.js";

const all = async (env, sql, ...b) => (await env.CRM_DB.prepare(sql).bind(...b).all()).results;
const okDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(Date.parse(s + "T12:00:00Z"));
export const nextWorkday = (d) => { let x = addDays(d, 1); while (new Date(x + "T12:00:00Z").getUTCDay() === 0 || /-(01-01|07-04|12-25)$/.test(x)) x = addDays(x, 1); return x; };
export async function sandCfg(env) {
  let c = {}; try { c = JSON.parse((await getSetting(env, "sand_cfg")) || "{}"); } catch {}
  const staff = await all(env, "SELECT id, name, job_title FROM crm_staff WHERE active = 1 AND on_schedule = 1 AND name NOT LIKE 'Holding%' ORDER BY name");
  const drivers = (Array.isArray(c.drivers) ? c.drivers : staff.filter((s) => /dump/i.test(s.job_title || "")).map((s) => s.id)).filter((id) => staff.some((s) => s.id === id));
  return { drivers, per_load: c.per_load || 60, staff: staff.map((s) => ({ id: s.id, name: s.name })) };
}
export async function sandPlan(env, from, days) {
  const today = nyToday(), to = addDays(from, days - 1), cfg = await sandCfg(env), pushed = "v.active = 1 AND v.start_at >= ? AND v.start_at < ?";
  const V = await all(env, `SELECT v.id, v.job_id, v.start_at, v.end_at, v.loads, v.staff_id, s.name AS staff, w.type FROM crm_visits v JOIN crm_work_orders w ON w.id = v.wo_id JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_staff s ON s.id = v.staff_id
    WHERE ${pushed} AND j.active = 1 AND w.status = 'Open' AND w.type IN ('install', 'sand') ORDER BY v.start_at`, today, addDays(to > addDays(today, 35) ? to : addDays(today, 35), 1));
  const J = await all(env, `SELECT j.id, j.job_no, j.site_address, j.status, c.name AS customer, (SELECT MAX(start_at) FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1) AS last_visit, EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'sand' AND w.status = 'Open') AS sand_open,
      EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'sand' AND w.status = 'Done') AS sand_closed FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
    WHERE j.active = 1 AND (j.id IN (SELECT value FROM json_each(?)) OR (j.status = 'Work Order' AND (j.sand_needed > 0 OR EXISTS (SELECT 1 FROM crm_job_items i WHERE i.job_id = j.id AND i.active = 1 AND i.qty > 0 AND (i.name LIKE '%sand%' OR i.name LIKE '%fill%' OR i.name LIKE '%dirt%'))))
      OR EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'sand' AND w.status = 'Open'))`, JSON.stringify([...new Set(V.map((v) => v.job_id))]));
  const S = await sandStatus(env, J.map((j) => j.id)), jobs = {};
  for (const j of J) {
    const s = S[j.id], runs = V.filter((v) => v.job_id === j.id && v.type === "sand"), inst = V.filter((v) => v.job_id === j.id && v.type === "install"), closed = j.sand_closed && !j.sand_open, remaining = closed ? 0 : s.remaining;
    // A run booked without a number is taken to bring everything that's left.
    const booked = runs.some((r) => !r.loads) ? remaining : Math.min(remaining, runs.reduce((a, r) => a + r.loads, 0)), short = Math.max(0, Math.round((remaining - booked) * 10) / 10), first = inst[0] ? inst[0].start_at.slice(0, 10) : null, late = first && runs.length && short === 0 && remaining > 0 && runs[runs.length - 1].start_at.slice(0, 10) > first;
    jobs[j.id] = { id: j.id, job_no: j.job_no, customer: j.customer, site_address: j.site_address, needed: s.needed, delivered: s.delivered, remaining, booked, short, material: s.material, install: first, installers: [...new Set(inst.filter((v) => v.start_at.slice(0, 10) === first).map((v) => v.staff).filter(Boolean))], last_visit: j.last_visit, runs: runs.map((r) => ({ id: r.id, day: r.start_at.slice(0, 10), start: r.start_at.slice(11, 16), loads: r.loads, staff_id: r.staff_id, staff: r.staff })),
      state: remaining > 0 ? (short > 0 ? "short" : late ? "late" : "booked") : s.needed > 0 || s.delivered > 0 || closed ? "has" : "unknown" };
  }
  const list = []; for (let d = from; d <= to; d = addDays(d, 1)) {
    const ins = [...new Set(V.filter((v) => v.type === "install" && v.start_at.startsWith(d)).map((v) => v.job_id))], runs = V.filter((v) => v.type === "sand" && v.start_at.startsWith(d));
    list.push({ day: d, installs: ins, runs: runs.map((r) => ({ id: r.id, job_id: r.job_id, start: r.start_at.slice(11, 16), loads: r.loads, staff_id: r.staff_id, staff: r.staff })), short: ins.reduce((a, id) => a + (jobs[id] && jobs[id].install === d ? jobs[id].short : 0), 0), trouble: ins.filter((id) => jobs[id] && jobs[id].install === d && jobs[id].state !== "has" && jobs[id].state !== "booked").length });
  }
  const undated = Object.values(jobs).filter((j) => !j.install && j.remaining > 0).sort((a, b) => String(b.last_visit || "").localeCompare(String(a.last_visit || ""))).map((j) => j.id);
  return { today, from, to, next: (list.find((d) => d.day > today && d.day <= addDays(today, 7) && d.installs.length) || {}).day || nextWorkday(today), days: list, jobs, undated, cfg };
}
export async function handleSand(env, C, path, method, url, body, Stop) {
  if (!C.perms.schedule) throw new Stop("You need the Dispatch permission for the sand planner. Ask the office.", 403);
  if (path === "/sand" && method === "GET") { const from = url.searchParams.get("from") || nyToday(), n = Number(url.searchParams.get("days")) || 14; if (!okDay(from)) throw new Stop("Pick a day."); return { ...(await sandPlan(env, from < nyToday() ? nyToday() : from, Math.min(28, Math.max(1, Math.trunc(n))))), can_set: C.user.role === "admin" || !!C.perms.settings }; }
  const b = (await body()) || {}, num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; }; let m;
  if (path === "/sand/settings" && method === "PUT") {
    if (!(C.user.role === "admin" || C.perms.settings)) throw new Stop("Ask an admin to change this.", 403); const have = await sandCfg(env), ids = (Array.isArray(b.drivers) ? b.drivers : []).map(Number).filter((i) => have.staff.some((s) => s.id === i)), per = num(b.per_load);
    if (!ids.length) throw new Stop("Pick at least one dump truck driver."); if (!per || per < 15 || per > 480) throw new Stop("Minutes per load has to be from 15 to 480."); await setSetting(env, "sand_cfg", JSON.stringify({ drivers: ids, per_load: per })); return { ok: true };
  }
  if (path === "/sand/needed" && method === "POST") { const n = num(b.loads), id = Number(b.job_id); if (n === null || n < 0 || n > 500) throw new Stop("Enter the number of loads."); const r = await env.CRM_DB.prepare("UPDATE crm_jobs SET sand_needed = ?, updated_at = datetime('now') WHERE id = ? AND active = 1").bind(n, id).run(); if (!r.meta.changes) throw new Stop("Job not found.", 404); return { ok: true }; }
  const slot = async () => {
    const day = clean(b.day, 10), start = clean(b.start, 5), loads = num(b.loads), cfg = await sandCfg(env); if (!okDay(day) || day < nyToday()) throw new Stop("Pick today or a later day."); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) throw new Stop("Pick a time."); if (!loads || loads <= 0 || loads > 60) throw new Stop("How many loads?"); if (!cfg.staff.some((s) => s.id === Number(b.staff_id))) throw new Stop("Pick a driver.");
    const e = Math.min(1439, +start.slice(0, 2) * 60 + +start.slice(3) + Math.ceil(loads) * cfg.per_load); return { loads, v: { staff_id: Number(b.staff_id), start_at: `${day} ${start}`, end_at: `${day} ${String(Math.floor(e / 60)).padStart(2, "0")}:${String(e % 60).padStart(2, "0")}`, kind: "dump" } };
  };
  const done = async (res, loads) => { const d = await res.json(); if (!res.ok) throw new Stop(d.error || "That didn't save.", res.status); if (loads) await env.CRM_DB.prepare("UPDATE crm_visits SET loads = ? WHERE id = ?").bind(loads, d.id).run(); return d; };
  if (path === "/sand/book" && method === "POST") { const s = await slot(); return done(await saveVisitCore(env, C.user, null, Number(b.job_id), s.v), s.loads); }
  if ((m = path.match(/^\/sand\/visit\/(\d+)$/)) && method === "POST") {
    const v = await env.CRM_DB.prepare("SELECT kind FROM crm_visits WHERE id = ? AND active = 1").bind(+m[1]).first(); if (!v || v.kind !== "dump") throw new Stop("That dump truck booking is gone.", 404);
    if (b.remove) return done(await deleteVisit(env, C.user, +m[1])); const s = await slot(); return done(await saveVisitCore(env, C.user, +m[1], null, s.v), s.loads);
  }
  return null;
}
