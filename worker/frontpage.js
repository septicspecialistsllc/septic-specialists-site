/**
 * Septic Specialists – what the portal's front page needs: the few things waiting for this person, their first-day checklist,
 * and (for managers) who on the team is set up. GET /api/crm/hub calls hubNow; /api/work/start and /api/work/crew are routed by workorders.js.
 */
import { accessOf, nyToday, addDays } from "./staff.js";
import { myStaff } from "./crm.js";
import { sandPlan } from "./sandplan.js";

const one = (db, sql, ...b) => db.prepare(sql).bind(...b).first(), all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
// The first lessons, by what the person does. The names are lesson ids in training/index.html.
export const FIRST = { installer: ["log-in", "my-day", "arrive", "work-orders"], service: ["log-in", "service-work", "arrive", "work-orders"], pump: ["log-in", "truck-board", "pump-out", "dump-station"], dump: ["log-in", "truck-board", "pit-receipt", "more-sand"], office: ["log-in", "office-day", "office-job", "office-approve"] };
export function trackOf(role, apps, perms, title) {
  if (role === "inspector") return "inspector"; if (role !== "crew" && role !== "driver" && (perms.jobs_all || role === "admin")) return "office";
  if (apps.pump && !(role === "crew" && apps.service)) return "pump"; if (apps.driver) return "dump"; if (apps.service || /service/i.test(title || "")) return "service"; return "installer";
}
let ready = null;
const ensure = (env) => (ready ||= env.DB.prepare("CREATE TABLE IF NOT EXISTS staff_start (user_id INTEGER NOT NULL, k TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, k))").run().catch((e) => { ready = null; throw e; }));

async function firstJob(env, user, me, track) {
  if (track === "pump") return !!(await one(env.CRM_DB, "SELECT 1 FROM svc_hauls WHERE user_id = ? AND load_id IS NOT NULL AND voided IS NULL LIMIT 1", user.id).catch(() => null));
  if (track === "dump") return !!(await one(env.CRM_DB, "SELECT 1 FROM crm_receipts WHERE user_id = ? AND voided_at IS NULL LIMIT 1", user.id));
  return !!me && !!(await one(env.CRM_DB, "SELECT 1 FROM crm_visits WHERE staff_id = ? AND checked_out_at IS NOT NULL LIMIT 1", me.id));
}
async function checklist(env, user, me, track) {
  await ensure(env); const done = new Set((await all(env.DB, "SELECT k FROM staff_start WHERE user_id = ?", user.id)).map((r) => r.k)), L = FIRST[track] || [], n = L.filter((x) => done.has("lesson:" + x)).length;
  const steps = [{ k: "phone", done: done.has("phone") }, { k: "lessons", done: n === L.length, n, of: L.length, next: L.find((x) => !done.has("lesson:" + x)) || null }];
  if (track !== "office") steps.push({ k: "job", done: done.has("job") || (await firstJob(env, user, me, track)) });
  return { track, steps, done: steps.every((s) => s.done), hidden: done.has("hide") };
}
export async function saveStart(env, user, k) {
  if (!/^(phone|job|hide|lesson:[a-z-]{2,40})$/.test(String(k || ""))) return false; await ensure(env);
  await env.DB.prepare("INSERT OR IGNORE INTO staff_start (user_id, k) VALUES (?, ?)").bind(user.id, k).run(); return true;
}
export const startKeys = async (env, user) => { await ensure(env); return (await all(env.DB, "SELECT k FROM staff_start WHERE user_id = ?", user.id)).map((r) => r.k); };

export async function hubNow(env, user, out) {
  if (user.role === "inspector" || !env.CRM_DB) return;
  try {
    const P = user.perms || {}, me = await myStaff(env, user), track = trackOf(user.role, out.apps, P, me && me.job_title), now = (out.now = { track }), n = async (sql, ...b) => ((await one(env.CRM_DB, sql, ...b).catch(() => null)) || {}).n || 0, today = nyToday();
    now.start = await checklist(env, user, me, track);
    if (track !== "office") return;
    if (P.assistant) now.agents = await n("SELECT COUNT(*) n FROM crm_agent_actions WHERE status = 'pending'");
    if (P.assistant) { const r = await one(env.CRM_DB, "SELECT headline FROM crm_agent_runs WHERE agent = 'office' AND status = 'ok' AND finished_at >= datetime('now', '-20 hours') ORDER BY id DESC LIMIT 1").catch(() => null); now.summary = r && r.headline; }
    if (P.texts) now.drafts = await n("SELECT COUNT(*) n FROM svc_outbox WHERE status = 'draft'");
    if (P.texts) now.texts = await n("SELECT COUNT(DISTINCT job_id) n FROM crm_messages WHERE unread = 1");
    if (P.schedule) {
      now.no_driver = await n("SELECT COUNT(DISTINCT v.job_id) n FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_staff s ON s.id = v.staff_id WHERE v.active = 1 AND j.active = 1 AND v.start_at >= ? AND v.start_at < ? AND (s.id IS NULL OR s.name LIKE 'Holding%')", today, addDays(today, 8));
      now.unbooked = await n("SELECT COUNT(DISTINCT w.job_id) n FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id WHERE w.status = 'Open' AND w.made = 'person' AND NOT EXISTS (SELECT 1 FROM crm_visits v WHERE v.wo_id = w.id AND v.active = 1 AND v.start_at >= ?)", today);
      const s = await sandPlan(env, today, 14), nx = s.days.find((d) => d.day === s.next); now.sand = { day: s.next, installs: nx ? nx.installs.length : 0, short: nx ? nx.trouble : 0, two_weeks: s.days.reduce((a, d) => a + d.trouble, 0), undated: s.undated.length };
    }
    if (P.jobs_edit) now.ready = await n("SELECT COUNT(*) n FROM (SELECT w.job_id FROM crm_work_orders w JOIN crm_jobs j ON j.id = w.job_id WHERE j.active = 1 AND j.status = 'Work Order' AND w.status <> 'Cancelled' GROUP BY w.job_id HAVING SUM(w.status = 'Open') = 0)");
    now.today = { booked: await n("SELECT COUNT(DISTINCT job_id) n FROM crm_visits WHERE active = 1 AND start_at >= ? AND start_at < ?", today, addDays(today, 1)), in: await n("SELECT COUNT(DISTINCT job_id) n FROM crm_visits WHERE active = 1 AND start_at >= ? AND start_at < ? AND checked_in_at IS NOT NULL", today, addDays(today, 1)) };
  } catch (e) { console.log("hub now", String(e), e && e.stack); }
}

// For the manager: who has logged in, done the first lessons and finished a job here, and how much of last week's work was checked in.
export async function crewStatus(env) {
  await ensure(env); const today = nyToday(), from = addDays(today, -7), users = await all(env.DB, "SELECT id, name, email, role, access, pw_hash IS NOT NULL AS pw FROM users WHERE active = 1 AND role <> 'inspector' ORDER BY name"), keys = await all(env.DB, "SELECT user_id, k FROM staff_start"), { permsFor } = await import("./perms.js"), out = [];
  for (const u of users) {
    const me = await myStaff(env, u), apps = (await accessOf(env, u)).apps, track = trackOf(u.role, apps, permsFor(u.role, u.access), me && me.job_title), has = new Set(keys.filter((x) => x.user_id === u.id).map((x) => x.k)), L = FIRST[track] || [];
    const v = me && track !== "office" ? await one(env.CRM_DB, "SELECT COUNT(*) n, SUM(checked_in_at IS NOT NULL) i FROM crm_visits WHERE active = 1 AND staff_id = ? AND start_at >= ? AND start_at < ?", me.id, from, today) : null;
    out.push({ id: u.id, name: u.name, track, linked: !!me, password: !!u.pw, phone: has.has("phone"), lessons: L.filter((x) => has.has("lesson:" + x)).length, of: L.length, job: track === "office" ? null : has.has("job") || (await firstJob(env, u, me, track)), booked: v ? v.n : null, checked: v ? v.i || 0 : null });
  }
  return { from, people: out };
}
