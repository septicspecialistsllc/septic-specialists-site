// Tasks, reminders and repeating jobs for the CRM.
//  - Tasks: a to-do with someone assigned, a due date/time, optionally tied to a job; ticked off when done.
//  - Reminders: a note that comes due at a set time.
//  - Both can repeat (every N days / weeks / months / years). When due, the person gets a bell
//    notification, a text and an email.
//  - Repeating jobs: a job can repeat; the next one is made as a Work Order a set number of days
//    ahead and booked with the same people and time of day.
import { json, bad, readJson, clean, sendMail, mailHtml, mailText } from "./permits.js";
import { createJob, saveItem, saveVisit, saveJobContact, nyToUtc, myStaff, canSeeJob, systemNote, twilioSend, twilioOn, e164, nyNowString, COMPANY, VISIT_KINDS } from "./crm.js";

const UNITS = ["day", "week", "month", "year"];
const isOffice = (u) => u && (u.role === "admin" || u.role === "staff");
const intOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
const okDue = (s) => /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(String(s || ""));

export function parseRepeat(r) {
  if (!r) return null;
  let o = r; if (typeof r === "string") { try { o = JSON.parse(r); } catch { return null; } }
  const every = Math.max(1, Math.min(120, intOrNull(o.every) || 0));
  if (!o || !every || !UNITS.includes(o.unit)) return null;
  return { every, unit: o.unit };
}
// Move a local 'YYYY-MM-DD[ HH:MM]' forward by one repeat step (months/years keep the day, clamped to month end).
export function stepDate(s, rep) {
  const [d, t] = String(s).split(" ");
  let [y, m, dd] = d.split("-").map(Number);
  if (rep.unit === "day" || rep.unit === "week") {
    const x = new Date(Date.UTC(y, m - 1, dd)); x.setUTCDate(x.getUTCDate() + rep.every * (rep.unit === "week" ? 7 : 1));
    return x.toISOString().slice(0, 10) + (t ? " " + t : "");
  }
  m += rep.unit === "month" ? rep.every : rep.every * 12;
  y += Math.floor((m - 1) / 12); m = ((m - 1) % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(dd, last)).padStart(2, "0")}${t ? " " + t : ""}`;
}
export const repeatText = (r) => (r ? `every ${r.every === 1 ? "" : r.every + " "}${r.unit}${r.every === 1 ? "" : "s"}` : "");
const nowLocal = () => nyNowString().slice(0, 16);

/* ------------------------------------------------------------------ tasks API */

export async function handleTasks(request, env, user, path, method, url, ctx) {
  let m;
  if (path === "/tasks" && method === "GET") return listTasks(env, user, url);
  if (path === "/tasks" && method === "POST") return saveTask(request, env, user, null);
  if ((m = path.match(/^\/tasks\/(\d+)$/))) {
    if (method === "PATCH") return saveTask(request, env, user, +m[1]);
    if (method === "DELETE") return deleteTask(env, user, +m[1]);
  }
  if ((m = path.match(/^\/jobs\/(\d+)\/repeat$/)) && method === "PUT") return isOffice(user) ? saveJobRepeat(request, env, user, +m[1]) : bad("Only office staff can do that.", 403);
  return null;
}

async function listTasks(env, user, url) {
  const me = await myStaff(env, user);
  const scope = url.searchParams.get("scope") || "mine", jobId = intOrNull(url.searchParams.get("job_id")), done = url.searchParams.get("done") === "1";
  const where = ["t.active = 1"], bind = [];
  // Two kinds of job tasks: the crew's checklist ("field") and the office's own. Crew only ever see the checklist.
  const aud = !isOffice(user) ? "field" : url.searchParams.get("audience") === "field" ? "field" : url.searchParams.get("audience") === "office" ? "office" : null;
  if (jobId) { if (!(await canSeeJob(env, user, jobId))) return bad("Not allowed.", 403); where.push("t.job_id = ?"); bind.push(jobId); if (aud) { where.push("ifnull(t.audience, 'office') = ?"); bind.push(aud); } }
  else {
    where.push("ifnull(t.audience, 'office') = 'office'"); // the Tasks page is the office's list
    if (!(scope === "all" && isOffice(user))) { where.push("(t.staff_id = ? OR (t.staff_id IS NULL AND t.created_by_user = ?))"); bind.push(me ? me.id : -1, user.id); }
  }
  where.push(done ? "t.done_at IS NOT NULL" : "t.done_at IS NULL");
  const rows = (await env.CRM_DB.prepare(`SELECT t.*, s.name AS staff, j.job_no, c.name AS customer FROM crm_tasks t LEFT JOIN crm_staff s ON s.id = t.staff_id
      LEFT JOIN crm_jobs j ON j.id = t.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE ${where.join(" AND ")}
      ORDER BY ${done ? "t.done_at DESC" : "t.due_at IS NULL, t.due_at"} LIMIT 300`).bind(...bind).all()).results;
  return json({ tasks: rows.map((t) => ({ ...t, repeat: parseRepeat(t.repeat), overdue: !t.done_at && t.due_at && t.due_at <= nowLocal() })), my_staff_id: me ? me.id : null });
}

async function saveTask(request, env, user, id) {
  const b = (await readJson(request)) || {};
  let old = null;
  if (id) { old = await env.CRM_DB.prepare("SELECT * FROM crm_tasks WHERE id = ? AND active = 1").bind(id).first(); if (!old) return bad("That task is gone.", 404); }
  if (!isOffice(user)) { // crew: tick off the checklist on their jobs, or a task given to them
    const me = await myStaff(env, user);
    const onlyDone = old && !Object.keys(b).some((k) => k !== "done");
    const ok = onlyDone && ((old.audience === "field" && old.job_id && (await canSeeJob(env, user, old.job_id))) || (me && old.staff_id === me.id));
    if (!ok) return bad("Only office staff can do that.", 403);
  }
  // Ticking off: a repeating task rolls on to its next due date instead.
  if ("done" in b && old) {
    const rep = parseRepeat(old.repeat);
    if (b.done && rep && old.due_at) {
      let next = stepDate(old.due_at, rep); while (next.slice(0, 10) < nowLocal().slice(0, 10)) next = stepDate(next, rep);
      await env.CRM_DB.prepare("UPDATE crm_tasks SET due_at = ?, alerted_at = NULL, last_done_at = datetime('now'), last_done_by = ?, updated_at = datetime('now') WHERE id = ?").bind(next, user.name, id).run();
      if (old.job_id) await systemNote(env, old.job_id, user, `Task done: ${old.title} (next one due ${next})`);
      return json({ ok: true, id, next });
    }
    await env.CRM_DB.prepare("UPDATE crm_tasks SET done_at = ?, done_by = ?, updated_at = datetime('now') WHERE id = ?").bind(b.done ? nyNowString().slice(0, 19) : null, b.done ? user.name : null, id).run();
    if (b.done && old.job_id) await systemNote(env, old.job_id, user, `${old.audience === "field" ? "Checklist done" : "Task done"}: ${old.title}`);
    return json({ ok: true, id });
  }
  const v = {};
  if ("kind" in b || !id) v.kind = b.kind === "reminder" ? "reminder" : "task";
  if ("title" in b || !id) { v.title = clean(b.title, 200); if (!v.title) return bad("What's the task?"); }
  if ("notes" in b) v.notes = clean(b.notes, 2000) || null;
  if ("due_at" in b) { const d = String(b.due_at || "").replace("T", " ").slice(0, 16); if (d && !okDue(d)) return bad("Pick a due date."); v.due_at = d || null; v.alerted_at = null; }
  if ("staff_id" in b) v.staff_id = intOrNull(b.staff_id);
  if ("job_no" in b || "job_id" in b) {
    let jid = intOrNull(b.job_id);
    if (!jid && b.job_no) { const j = await env.CRM_DB.prepare("SELECT id FROM crm_jobs WHERE job_no = ? AND active = 1").bind(intOrNull(String(b.job_no).replace(/\D/g, ""))).first(); if (!j) return bad(`There's no job #${b.job_no}.`); jid = j.id; }
    v.job_id = jid || null;
  }
  if ("repeat" in b) { const r = parseRepeat(b.repeat); v.repeat = r ? JSON.stringify(r) : null; if (r && !(v.due_at || (old && old.due_at))) return bad("A repeating task needs a due date."); }
  if (!id && v.kind === "reminder" && !v.due_at) return bad("When should the reminder go off?");
  if (id) {
    const keys = Object.keys(v); if (!keys.length) return json({ ok: true, id });
    await env.CRM_DB.prepare(`UPDATE crm_tasks SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => v[k]), id).run();
    return json({ ok: true, id });
  }
  const audience = b.audience === "field" && v.job_id ? "field" : "office";
  const r = await env.CRM_DB.prepare(`INSERT INTO crm_tasks (kind, title, notes, due_at, staff_id, job_id, repeat, created_by, created_by_user, audience) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(v.kind, v.title, v.notes ?? null, v.due_at ?? null, v.staff_id ?? null, v.job_id ?? null, v.repeat ?? null, user.name, user.id, audience).run();
  if (v.job_id) await systemNote(env, v.job_id, user, audience === "field" ? `Added to the crew checklist: ${v.title}` : `${v.kind === "reminder" ? "Reminder" : "Task"} added: ${v.title}${v.due_at ? ` (due ${v.due_at})` : ""}`);
  return json({ ok: true, id: r.meta.last_row_id });
}

async function deleteTask(env, user, id) {
  if (!isOffice(user)) return bad("Only office staff can do that.", 403);
  await env.CRM_DB.prepare("UPDATE crm_tasks SET active = 0, updated_at = datetime('now') WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

// Bell items: my tasks and reminders that have come due.
export async function dueTaskNotifications(env, user) {
  const me = await myStaff(env, user);
  const rows = (await env.CRM_DB.prepare(`SELECT t.*, j.job_no FROM crm_tasks t LEFT JOIN crm_jobs j ON j.id = t.job_id
      WHERE t.active = 1 AND t.done_at IS NULL AND t.due_at IS NOT NULL AND ifnull(t.audience, 'office') = 'office' AND (t.staff_id = ? OR (t.staff_id IS NULL AND t.created_by_user = ?))
        AND (t.due_at <= ? OR (t.kind = 'reminder' AND t.repeat IS NOT NULL AND t.last_done_at >= datetime('now', '-1 day')))
      ORDER BY t.due_at DESC LIMIT 20`).bind(me ? me.id : -1, user.id, nowLocal()).all().catch(() => ({ results: [] }))).results;
  return rows.map((t) => ({ kind: t.kind === "reminder" ? "reminder" : "task",
    at: t.due_at > nowLocal() && t.last_done_at ? t.last_done_at : nyToUtc(t.due_at.length === 10 ? t.due_at + " 08:00" : t.due_at),
    title: t.kind === "confirm" ? t.title : `${t.kind === "reminder" ? "Reminder" : "Task due"}: ${t.title}`, body: [t.job_no ? `Job #${t.job_no}` : "", t.notes || ""].filter(Boolean).join(" · ").slice(0, 140),
    href: t.job_id ? `#/job/${t.job_id}` : "#/tasks" }));
}

/* ------------------------------------------------------------------ repeating jobs */

async function saveJobRepeat(request, env, user, jobId) {
  const b = (await readJson(request)) || {};
  const job = await env.CRM_DB.prepare("SELECT id, job_no FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  if (b.off) {
    await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat = NULL, repeat_next = NULL WHERE id = ?").bind(jobId).run();
    await systemNote(env, jobId, user, "Stopped repeating this job");
    return json({ ok: true });
  }
  const r = parseRepeat(b);
  if (!r) return bad("Pick how often it repeats.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.next || "")) return bad("Pick the date of the next one.");
  const lead = Math.max(0, Math.min(365, intOrNull(b.lead_days) ?? 14));
  const ids = (Array.isArray(b.staff_ids) ? b.staff_ids : []).map(intOrNull).filter(Boolean);
  const start = /^\d{2}:\d{2}$/.test(b.start || "") ? b.start : null, end = /^\d{2}:\d{2}$/.test(b.end || "") ? b.end : null;
  const times = intOrNull(b.times), cdays = b.confirm_days === null || b.confirm_days === undefined || b.confirm_days === "" ? null : Math.max(0, Math.min(60, intOrNull(b.confirm_days) ?? 2));
  const me = await myStaff(env, user);
  const cfg = { ...r, lead_days: lead, staff_ids: ids, start, end, kind: VISIT_KINDS[b.kind] ? b.kind : "job",
    times: times && times > 0 ? Math.min(200, times) : null, confirm_days: cdays, confirm_staff_id: intOrNull(b.confirm_staff_id) || (me ? me.id : null), set_by_user: user.id };
  await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat = ?, repeat_next = ? WHERE id = ?").bind(JSON.stringify(cfg), b.next, jobId).run();
  await systemNote(env, jobId, user, `Repeats ${repeatText(r)}${cfg.times ? ` (${cfg.times} more time${cfg.times > 1 ? "s" : ""})` : ""}; next one ${b.next} (made ${lead} days ahead${ids.length && start ? ", booked " + start + "–" + (end || "") : ""}${cdays !== null ? `, time confirmed ${cdays} day${cdays === 1 ? "" : "s"} before` : ""})`);
  return json({ ok: true });
}

const internalReq = (body) => new Request("https://internal/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// Make the next job for every repeating job that's within its lead time. Runs from the cron.
export async function runRepeatJobs(env, ctx) {
  const today = nyNowString().slice(0, 10);
  const due = (await env.CRM_DB.prepare(`SELECT * FROM crm_jobs WHERE active = 1 AND repeat IS NOT NULL AND repeat_next IS NOT NULL LIMIT 200`).all()).results
    .filter((j) => { const c = JSON.parse(j.repeat || "{}"); const d = new Date(j.repeat_next + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - (c.lead_days ?? 14)); return d.toISOString().slice(0, 10) <= today; });
  const bot = { id: 0, name: "Repeat schedule", role: "admin" };
  const made = [];
  for (const j of due.slice(0, 10)) {
    const cfg = JSON.parse(j.repeat), rep = parseRepeat(cfg), when = j.repeat_next;
    // Move the series on first, so a retry can never make the same job twice.
    const next = stepDate(when, rep);
    const left = cfg.times ? cfg.times - 1 : null; // how many more after this one
    const claimed = left === 0
      ? await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat = NULL, repeat_next = NULL WHERE id = ? AND repeat_next = ?").bind(j.id, when).run()
      : await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat_next = ?, repeat = ? WHERE id = ? AND repeat_next = ?").bind(next, JSON.stringify({ ...cfg, times: left }), j.id, when).run();
    if (!claimed.meta.changes) continue;
    try {
      const res = await createJob(internalReq({ status: "Work Order", customer_id: j.customer_id, site_address: j.site_address, billing_address: j.billing_address,
        description: j.description, category_id: j.category_id, po_number: j.po_number }), env, bot);
      const nj = await res.json(); if (!res.ok || !nj.id) throw new Error(nj.error || "create failed");
      await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat_parent = ?, job_date = ? WHERE id = ?").bind(j.id, when, nj.id).run();
      for (const it of (await env.CRM_DB.prepare("SELECT * FROM crm_job_items WHERE job_id = ? AND active = 1 ORDER BY id").bind(j.id).all()).results)
        await saveItem(internalReq({ name: it.name, qty: it.qty, price: it.price, material_id: it.material_id }), env, bot, null, nj.id, ctx);
      for (const c of (await env.CRM_DB.prepare("SELECT * FROM crm_job_contacts WHERE job_id = ? AND active = 1").bind(j.id).all()).results)
        await saveJobContact(internalReq({ first: c.first, last: c.last, email: c.email, phone: c.phone, mobile: c.mobile, type: c.type }), env, nj.id, null);
      // Book it with the same people and time of day.
      const booked = cfg.staff_ids && cfg.staff_ids.length && cfg.start && cfg.end;
      if (booked) await saveVisit(internalReq({ staff_ids: cfg.staff_ids, start_at: `${when} ${cfg.start}`, end_at: `${when} ${cfg.end}`, kind: cfg.kind || "job", note: "Repeat job" }), env, bot, null, nj.id);
      // Confirm the time: on the morning N days before, text the customer and give the office a follow-up task.
      if (booked && cfg.confirm_days !== null && cfg.confirm_days !== undefined) {
        const d = new Date(when + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - cfg.confirm_days);
        const due = `${d.toISOString().slice(0, 10)} 09:00`;
        const cust = await env.CRM_DB.prepare("SELECT name FROM crm_customers WHERE id = ?").bind(j.customer_id).first();
        await env.CRM_DB.prepare(`INSERT INTO crm_tasks (kind, title, notes, due_at, staff_id, job_id, created_by, created_by_user) VALUES ('confirm', ?, ?, ?, ?, ?, 'Repeat schedule', ?)`)
          .bind(`Confirm the time with ${(cust && cust.name) || "the customer"}: ${VISIT_KINDS[cfg.kind] || "visit"} ${when} ${cfg.start}`, "The customer was texted to confirm. Check their reply in the job's texts, or call them.", due, cfg.confirm_staff_id || null, nj.id, cfg.set_by_user || null).run();
      }
      await systemNote(env, nj.id, bot, `Made from repeating job #${j.job_no} (${repeatText(rep)})`);
      await systemNote(env, j.id, bot, `Next repeat made: job #${nj.job_no || nj.id} for ${when}. ${left === 0 ? "That was the last one." : `Following one: ${next}${left ? ` (${left} more after this)` : ""}`}`);
      made.push(nj.job_no || nj.id);
    } catch (e) {
      console.log("repeat job", j.id, String(e));
      await env.CRM_DB.prepare("UPDATE crm_jobs SET repeat_next = ?, repeat = ? WHERE id = ?").bind(when, JSON.stringify(cfg), j.id).run(); // try again next time
    }
  }
  return { made };
}

/* ------------------------------------------------------------------ alerts (cron) */

// Ask the customer to confirm their booking (the next one on the job). The reply comes back to the job's texts.
async function textConfirm(env, jobId, origin) {
  if (!twilioOn(env)) return;
  const v = await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE job_id = ? AND active = 1 AND start_at >= ? ORDER BY start_at LIMIT 1").bind(jobId, nyNowString().slice(0, 10)).first();
  if (!v) return;
  const j = await env.CRM_DB.prepare("SELECT j.site_address, c.name, c.mobile, c.phone FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first();
  const ct = await env.CRM_DB.prepare("SELECT first, mobile, phone FROM crm_job_contacts WHERE job_id = ? AND active = 1 AND (mobile IS NOT NULL AND mobile <> '') ORDER BY type = 'JOB' DESC, type = 'BILLING' DESC LIMIT 1").bind(jobId).first();
  const to = e164((ct && ct.mobile) || (j && (j.mobile || j.phone)) || "");
  if (!to || to.length < 11) return;
  const first = (ct && ct.first) || (j && j.name ? j.name.split(" ")[0] : "");
  const when = new Date(v.start_at.replace(" ", "T") + "Z").toLocaleString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const body = `Hi${first ? " " + first : ""}, this is Septic Specialists. Your ${{ pump: "septic pump-out", atu: "ATU maintenance", dump: "fill delivery" }[v.kind] || "service visit"} is booked for ${when}${j && j.site_address ? " at " + j.site_address.split(",")[0] : ""}. Reply YES to confirm, or call ${COMPANY.phone} to change it.`;
  const r = await twilioSend(env, to, body, origin);
  if (!r.ok) { console.log("confirm text", r.error); return; }
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, sent_by, via, ext_id, status, sent_at)
    VALUES (?, 'sms', 'out', ?, ?, ?, 'Septic Specialists (auto)', 'twilio', ?, ?, datetime('now'))`).bind(jobId, to, env.TWILIO_FROM || null, body, r.sid || null, r.status || "queued").run();
}

export async function runTaskAlerts(env, origin) {
  const now = nowLocal();
  const rows = (await env.CRM_DB.prepare(`SELECT t.*, s.name AS staff, s.mobile AS staff_mobile, s.email AS staff_email, j.job_no, j.site_address, c.name AS customer
      FROM crm_tasks t LEFT JOIN crm_staff s ON s.id = t.staff_id LEFT JOIN crm_jobs j ON j.id = t.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
      WHERE t.active = 1 AND t.done_at IS NULL AND t.alerted_at IS NULL AND t.due_at IS NOT NULL AND (CASE WHEN length(t.due_at) = 10 THEN t.due_at || ' 07:30' ELSE t.due_at END) <= ? LIMIT 50`).bind(now).all()).results;
  let sent = 0;
  for (const t of rows) {
    // Not assigned: whoever made it.
    let mobile = t.staff_mobile, email = t.staff_email, name = t.staff;
    if (!t.staff_id && t.created_by_user) {
      const s = await env.CRM_DB.prepare("SELECT name, mobile, email FROM crm_staff WHERE user_id = ? AND active = 1").bind(t.created_by_user).first();
      if (s) { mobile = s.mobile; email = s.email; name = s.name; }
    }
    if (t.kind === "confirm" && t.job_id) {
      try { await textConfirm(env, t.job_id, origin); } catch (e) { console.log("confirm text", String(e)); }
    }
    const what = t.kind === "reminder" ? "Reminder" : t.kind === "confirm" ? "Confirm time" : "Task due";
    const jobBit = t.job_no ? ` (job #${t.job_no}${t.customer ? ", " + t.customer : ""})` : "";
    const link = t.job_id ? `${origin}/crm/#/job/${t.job_id}` : `${origin}/crm/#/tasks`;
    const sms = `${what}: ${t.title}${jobBit}${t.notes ? "\n" + t.notes.slice(0, 300) : ""}\n${link}`;
    try { if (mobile && twilioOn(env)) { const r = await twilioSend(env, e164(mobile), sms, origin); if (!r.ok) console.log("task text", t.id, r.error); } } catch (e) { console.log("task text", String(e)); }
    try {
      if (email) {
        const rows2 = [["Due", t.due_at], ...(t.job_no ? [["Job", `#${t.job_no} ${t.site_address || ""}`]] : []), ...(t.staff ? [["Assigned to", t.staff]] : [])];
        await sendMail(env, { to: [email], subject: `${what}: ${t.title}`, html: mailHtml(`${what}: ${t.title}`, rows2, [t.notes || "Hi " + (name || "") + ", this is due now."], { href: link, label: t.job_id ? "Open the job" : "Open tasks" }),
          text: mailText(`${what}: ${t.title}`, rows2, [t.notes || "This is due now."], { href: link, label: "Open" }) });
      }
    } catch (e) { console.log("task email", String(e)); }
    // A repeating reminder rolls on to its next time right away; a repeating task rolls on when it's ticked off.
    const rep = parseRepeat(t.repeat);
    if (t.kind === "reminder" && rep) {
      let next = stepDate(t.due_at, rep); while (next <= now) next = stepDate(next, rep);
      await env.CRM_DB.prepare("UPDATE crm_tasks SET due_at = ?, alerted_at = NULL, last_done_at = datetime('now') WHERE id = ?").bind(next, t.id).run();
    } else await env.CRM_DB.prepare("UPDATE crm_tasks SET alerted_at = datetime('now') WHERE id = ?").bind(t.id).run();
    sent++;
  }
  return { sent };
}
