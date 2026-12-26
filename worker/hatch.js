/**
 * Hatch (the AI that answers overflow and after-hours calls) → the CRM. One way only: nothing here calls, texts or writes to Hatch.
 *
 * In Hatch: Integrations → Webhooks → Add Webhook, trigger "Assistant Conversation Completed" (and "Assistant Appointment
 * Scheduled"), endpoint = the private address shown to admins in Marketing → Connect. Each call then becomes a lead in
 * Marketing, a "call back" task in the CRM and an email to the office.
 *
 *   POST /api/marketing/public/hatch/:token   from Hatch. The long random token in the address is the password.
 *   GET  /api/marketing/hatch                 what has come in; admins also get the address
 *   POST /api/marketing/hatch/address         admin: make the address, or a new one (the old one stops working)
 *
 * Hatch doesn't publish the layout of its messages, so fields are found by name wherever they sit, and anything that can't
 * be read is emailed as it came rather than dropped. A booked time is only ever a request: the office confirms it.
 */
import { json, bad, clean, esc, randomToken, sendMail } from "./permits.js";
import { getSetting, setSetting, nyNowString, COMPANY } from "./crm.js";

const TABLE = `CREATE TABLE IF NOT EXISTS hatch_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now')), hash TEXT NOT NULL UNIQUE,
  event TEXT, lead_id INTEGER, readable INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, emailed INTEGER NOT NULL DEFAULT 0, raw TEXT)`;
const URGENT = /back(ing|ed)?[ -]?(it )?up|overflow|flood|sewage|emergency|urgent|alarm/i;
const OURS = ["9049990087", "9045932484", "9049800493"]; // office line, Hatch's line, ad tracking line: never the caller
const MAX = 512 * 1024;
const digits = (p) => String(p ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const hashOf = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/* ------------------------------------------------------------------ reading what Hatch sent */

// Every value with its name and the name of what it sits in. { question, answer } pairs become question: answer.
function flatten(v, key = "", parent = "", out = [], depth = 0) {
  if (depth > 12 || out.length > 1500 || v === null || v === undefined || v === "") return out;
  if (Array.isArray(v)) { for (const x of v) flatten(x, key, parent, out, depth + 1); return out; }
  if (typeof v !== "object") { out.push({ key, k: norm(key), p: norm(parent), v: String(v) }); return out; }
  const q = v.question ?? v.label ?? v.field ?? v.key ?? (v.value !== undefined || v.answer !== undefined ? v.name : undefined), a = v.answer ?? v.value ?? v.response;
  if (typeof q === "string" && a !== undefined && (a === null || typeof a !== "object")) { if (a !== null && a !== "") out.push({ key: q, k: norm(q), p: norm(key), v: String(a) }); return out; }
  for (const [k, x] of Object.entries(v)) flatten(x, k, key || parent, out, depth + 1);
  return out;
}
function transcriptOf(v, depth = 0) {
  if (!v || typeof v !== "object" || depth > 12) return "";
  for (const [k, x] of Object.entries(v)) {
    if (/^(transcript|messages|conversation|conversationtranscript|calltranscript|turns)$/.test(norm(k))) {
      if (typeof x === "string") return x;
      if (Array.isArray(x)) { const t = x.map((m) => typeof m === "string" ? m : m && typeof m === "object" ? [m.role ?? m.speaker ?? m.from ?? m.sender ?? m.author, m.text ?? m.message ?? m.content ?? m.body].filter((s) => typeof s === "string").join(": ") : "").filter(Boolean).join("\n"); if (t) return t; }
    }
    const t = transcriptOf(x, depth + 1); if (t) return t;
  }
  return "";
}
export function readHatch(d) {
  const f = flatten(d), staff = /^(agent|assistant|aiagent|bot|user|rep|owner|workspace|organization|org|department|campaign|account|company|location)$/;
  const pick = (names, { ok = () => true, person = false } = {}) => { for (const n of names) { const h = f.find((x) => (typeof n === "string" ? x.k === n : n.test(x.k)) && !(person && staff.test(x.p)) && ok(x.v)); if (h) return h.v.trim(); } return ""; };
  const isPhone = (v) => digits(v).length === 10 && !OURS.includes(digits(v)), isMail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()), words = (v) => /[a-z]/i.test(v);
  const first = pick(["firstname"], { person: true, ok: words }), last = pick(["lastname"], { person: true, ok: words });
  const street = pick(["serviceaddress", "propertyaddress", "siteaddress", "fulladdress", "address", "address1", "streetaddress", "street", /address$/, /^what.*address/], { person: true, ok: (v) => words(v) && !isMail(v) });
  const city = pick(["city", "town"], { person: true, ok: words }), zip = pick(["zip", "zipcode", "postalcode"], { person: true });
  const out = {
    event: pick(["event", "eventtype", "eventname", "trigger", "triggertype", "webhookevent"]) || (typeof d?.type === "string" ? d.type : ""),
    outcome: pick(["outcome", "result", "disposition", "conversationstatus", "conversationoutcome", "status"], { ok: (v) => v.length < 60 }),
    name: [first, last].filter(Boolean).join(" ") || pick(["fullname", "customername", "contactname", "callername", "leadname", "name", /yourname|fullname/], { person: true, ok: (v) => words(v) && v.length < 80 }),
    phone: pick(["callbacknumber", "callbackphone", "bestnumber", "phonenumber", "phone", "mobile", "mobilephone", "cellphone", "contactphone", "customerphone", "callerphone", "callernumber", "from", "fromnumber", /callback|bestnumber/, /phone/], { person: true, ok: isPhone }),
    email: pick(["email", "emailaddress", "contactemail", "customeremail", /email/], { person: true, ok: isMail }),
    address: [street, city && !street.toLowerCase().includes(city.toLowerCase()) ? city : "", zip && !street.includes(zip) ? zip : ""].filter(Boolean).join(", "),
    service: pick(["service", "servicetype", "serviceneeded", "servicerequested", "jobtype", "typeofservice", /service(type|needed|requested)/], { ok: (v) => words(v) && v.length < 160 }),
    problem: pick(["problem", "issue", "reasonforcall", "callreason", "reason", "description", "problemdescription", /reasonfor|issue|problem/], { ok: words }),
    when: pick(["appointmenttime", "appointmentdate", "appointmentstart", "appointmentwindow", "scheduledtime", "scheduledfor", "scheduledat", "preferredtime", "preferreddate", "starttime", /appointment(time|date|window)/, /preferred(time|date|day)/]),
    summary: pick(["summary", "callsummary", "conversationsummary", "aisummary", "transcriptsummary", /summary$/], { ok: words }),
    transcript: transcriptOf(d),
  };
  if (out.phone) { const p = digits(out.phone); out.phone = `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`; }
  out.other = f.filter((x) => !/id$|token|key$|url$/.test(x.k)).slice(0, 60).map((x) => `${x.key}: ${x.v.slice(0, 300)}`);
  return out;
}
// Only finished calls and bookings become leads. Edits, opt-ins and campaign messages are kept in the log and nothing else.
const isQuiet = (event) => /opt.?(in|out)|contact.?(created|edited|updated|in.?campaign)|campaign|expired/i.test(event);

/* ------------------------------------------------------------------ from Hatch */

export async function hatchHook(request, env, token) {
  const want = await getSetting(env, "hatch_token");
  if (!want || (await hashOf(token)) !== (await hashOf(want))) return bad("Not found", 404);
  if (Number(request.headers.get("Content-Length")) > MAX) return bad("Too large", 413);
  const raw = await request.text(); if (raw.length > MAX) return bad("Too large", 413);
  let d; try { d = JSON.parse(raw); } catch { return bad("Send JSON.", 400); }
  if (!d || typeof d !== "object") return bad("Send JSON.", 400);
  const db = env.CRM_DB; await db.prepare(TABLE).run();
  const h = readHatch(d), hash = await hashOf(raw), readable = !!(h.phone || h.email);
  // Hatch retries up to 10 times. "done" is set last, together with the lead and task, so a retry after a failure still gets through.
  await db.prepare("INSERT OR IGNORE INTO hatch_events (hash, event, readable, raw) VALUES (?, ?, ?, ?)").bind(hash, clean(h.event, 80) || null, readable ? 1 : 0, raw).run();
  const ev = await db.prepare("SELECT * FROM hatch_events WHERE hash = ?").bind(hash).first();
  if (isQuiet(h.event)) { await db.prepare("UPDATE hatch_events SET done = 1 WHERE id = ?").bind(ev.id).run(); return json({ ok: true }); }

  const urgent = URGENT.test([h.problem, h.summary, h.service].join(" "));
  let match = null;
  if (h.phone) {
    const num = (c) => `substr(replace(replace(replace(replace(replace(replace(ifnull(${c},''),'-',''),'(',''),')',''),' ',''),'.',''),'+',''), -10)`, p = digits(h.phone);
    const who = (await db.prepare(`SELECT id, name FROM crm_customers c WHERE active = 1 AND (${num("c.phone")} = ?1 OR ${num("c.mobile")} = ?1
      OR EXISTS (SELECT 1 FROM crm_customer_contacts k WHERE k.customer_id = c.id AND k.active = 1 AND (${num("k.phone")} = ?1 OR ${num("k.mobile")} = ?1))) LIMIT 2`).bind(p).all()).results;
    if (who.length === 1) match = who[0];
  }
  const rows = [["Name", h.name], ["Phone", h.phone], ["Email", h.email], ["Address", h.address], ["Service", h.service], ["Problem", h.problem], ["Time asked for (not confirmed)", h.when],
    ["Existing customer", match && match.name], ["Hatch result", h.outcome], ["Summary", h.summary]].filter(([, v]) => v);
  const details = rows.filter(([k]) => !["Name", "Phone", "Email", "Address", "Service"].includes(k)).map(([k, v]) => `${k}: ${v}`).join("\n");

  if (!ev.done) {
    // The call and its booking arrive as two messages: the second one within 3 hours is added to the same lead and task.
    const prev = h.phone ? await db.prepare("SELECT l.id, l.details FROM mk_leads l JOIN hatch_events e ON e.lead_id = l.id WHERE l.phone = ? AND e.at > datetime('now', '-3 hours') ORDER BY l.id DESC LIMIT 1").bind(h.phone).first() : null;
    const title = clean(`${urgent ? "URGENT: " : ""}Call back ${h.name || h.phone || "a caller"} (Hatch call)${h.service || h.problem ? ": " + (h.service || h.problem) : ""}`, 160);
    const note = clean(rows.map(([k, v]) => `${k}: ${v}`).join(" | ") || "Hatch sent this without a phone number or email. The email to the office has everything it sent.", 1900), ref = `hatch:${prev ? "lead" + prev.id : hash.slice(0, 24)}`;
    if (prev) await db.batch([
      db.prepare("UPDATE mk_leads SET name = COALESCE(name, ?), email = COALESCE(email, ?), address = COALESCE(address, ?), service = COALESCE(service, ?), details = substr(ifnull(details,'') || ?, 1, 4000) WHERE id = ?")
        .bind(h.name || null, h.email || null, h.address || null, h.service || null, details && !String(prev.details || "").includes(details) ? "\n" + details : "", prev.id),
      db.prepare("UPDATE crm_tasks SET notes = substr(ifnull(notes,'') || ?, 1, 4000), title = CASE WHEN ? AND title NOT LIKE 'URGENT%' THEN 'URGENT: ' || title ELSE title END, updated_at = datetime('now') WHERE created_by = 'Hatch' AND active = 1 AND done_at IS NULL AND id = (SELECT MAX(id) FROM crm_tasks WHERE created_by = 'Hatch' AND instr(notes, ?) > 0)")
        .bind(" || " + note, urgent ? 1 : 0, h.phone),
      db.prepare("UPDATE hatch_events SET done = 1, lead_id = ? WHERE id = ?").bind(prev.id, ev.id),
    ]);
    else await db.batch([
      db.prepare("INSERT OR IGNORE INTO mk_leads (source, channel, name, phone, email, address, service, details, attr, ext_id) VALUES ('Hatch call', 'Phone (Hatch)', ?, ?, ?, ?, ?, ?, '{}', ?)")
        .bind(clean(h.name, 120) || null, h.phone || null, clean(h.email, 160) || null, clean(h.address, 300) || null, clean(h.service, 160) || null, (details || h.other.join("\n")).slice(0, 2000) || null, ref),
      db.prepare("INSERT INTO crm_tasks (kind, title, notes, due_at, created_by, alerted_at) VALUES ('task', ?, ?, ?, 'Hatch', datetime('now'))").bind(title, note, nyNowString().slice(0, 10)),
      db.prepare("UPDATE hatch_events SET done = 1, lead_id = (SELECT id FROM mk_leads WHERE ext_id = ?) WHERE id = ?").bind(ref, ev.id),
    ]);
  }
  if (!ev.emailed) {
    const show = readable ? rows : h.other.map((x) => { const i = x.indexOf(": "); return [x.slice(0, i), x.slice(i + 2)]; });
    const talk = h.transcript.slice(0, 12000), foot = "From the Hatch call. Speech can be misheard, so check spellings and numbers. Any time shown is a request: nothing has been booked.";
    const r = await sendMail(env, { to: String(env.LEAD_EMAIL_TO || COMPANY.email).split(",").map((x) => x.trim()).filter(Boolean),
      subject: `${urgent ? "URGENT: " : ""}Hatch call from ${h.name || h.phone || "a caller"}`,
      text: show.map(([k, v]) => `${k}: ${v}`).join("\n") + (talk ? `\n\nWhat was said:\n${talk}` : "") + `\n\n${foot}`,
      html: `<table>${show.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;vertical-align:top"><b>${esc(k)}</b></td><td>${esc(v)}</td></tr>`).join("")}</table>${talk ? `<h3>What was said</h3><p style="white-space:pre-wrap">${esc(talk)}</p>` : ""}<p style="color:#5A6652">${foot}</p>` });
    if (r && r.ok) await db.prepare("UPDATE hatch_events SET emailed = 1 WHERE id = ?").bind(ev.id).run(); else console.log("hatch email", (r && r.error) || "failed");
  }
  // Full messages (with what was said) are kept 90 days.
  await db.prepare("UPDATE hatch_events SET raw = NULL WHERE raw IS NOT NULL AND at < datetime('now', '-90 days')").run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ Marketing → Connect */

export async function hatchStatus(env, user, url) {
  await env.CRM_DB.prepare(TABLE).run();
  const t = await getSetting(env, "hatch_token");
  const s = await env.CRM_DB.prepare("SELECT COUNT(*) n, MAX(at) last, SUM(at > datetime('now', '-7 days') AND lead_id IS NOT NULL) week, SUM(readable = 0 AND lead_id IS NOT NULL) unread FROM hatch_events").first();
  return json({ on: !!t, address: t && user.role === "admin" ? `${url.origin}/api/marketing/public/hatch/${t}` : null, total: s.n || 0, last: s.last, week: s.week || 0, unread: s.unread || 0 });
}
export async function hatchAddress(env, user, url) {
  if (user.role !== "admin") return bad("Only an admin can do that.", 403);
  await setSetting(env, "hatch_token", randomToken());
  return hatchStatus(env, user, url);
}
