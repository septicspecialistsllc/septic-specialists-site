/**
 * Septic Specialists – payment reminders for unpaid invoices (calls, texts, emails).
 *
 * The office ticks which customers are on the reminder list (Customers → a customer, or Invoicing → Payment reminders)
 * and how often each one is reminded. While reminders are switched on, every 5 minutes the cron looks for ticked
 * customers who are due (owed money on an invoice older than the waiting period, and their last reminder was at least
 * "every N days" ago) and, only inside the calling hours (default Mon–Fri 8:15am–7pm Jacksonville time):
 *   - emails them a list of what's owed with a link to their statement page (view + Pay online for each invoice)
 *   - texts them the amount and the statement link (Twilio)
 *   - calls them (Twilio, automated voice): press 1 to be put through to the office, press 9 to stop reminder calls.
 *     If voicemail answers, it leaves a short message after the beep.
 * Every attempt is logged (crm_collect_log) and shows on the customer.
 *
 * Twilio webhooks (signed, checked like the texting ones):
 *   /api/crm/public/twilio/collect/voice?c=<customer id>   what the call says
 *   /api/crm/public/twilio/collect/key?c=<customer id>     the key they pressed
 *   /api/crm/public/twilio/collect/status?c=<customer id>  how the call ended
 * Customer statement page: /api/crm/public/statement/<token>
 */
import { json, bad, clean, esc, randomToken, sendMail, mailHtml, mailText } from "./permits.js";
import { getSetting, setSetting, COMPANY, twilioOn, twilioSend, twilioVerify, ensureToken } from "./crm.js";
import { stripeOn } from "./payments.js";

const TZ = "America/New_York";
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => "$" + r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const utcNow = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const xml = (s) => String(s ?? "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function e164(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return null;
}

const DEFAULTS = {
  enabled: false,           // master switch
  start: "08:15", end: "19:00",
  days: [1, 2, 3, 4, 5],    // Mon–Fri
  wait_days: 7,             // invoice must be at least this old before reminders start
  min_owed: 5,
  every_default: 7,
  // transfer: the number "press 1" rings; defaults to the office line (filled in collectCfg)
  text: "Septic Specialists: a friendly reminder that your account shows {amount} past due. View and pay online here: {link}  Questions? Call {phone}. Reply STOP to opt out.",
  email: "This is a friendly reminder that your account with Septic Specialists shows {amount} past due. You can see each invoice and pay online by card or bank transfer using the button below. If you've already sent payment, thank you, and please disregard this message.",
  call: "Hello, this is Septic Specialists calling for {name}. This is a friendly reminder that your account shows a past due balance of {amount}. We've sent you a text and email with a link to pay online.",
};

export async function collectCfg(env) {
  const s = await getSetting(env, "collect_cfg");
  const cfg = { ...DEFAULTS, ...(s ? JSON.parse(s) : {}) };
  if (!cfg.transfer) cfg.transfer = COMPANY.phone;
  return cfg;
}

function nyParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { day: DAYS.indexOf(p.weekday), hm: `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute}` };
}
export function inCallingHours(cfg) {
  const { day, hm } = nyParts();
  return cfg.days.includes(day) && hm >= cfg.start && hm < cfg.end;
}

const fill = (t, v) => String(t).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));

/* ---- who owes what */

const OWED_JOBS = `j.active = 1 AND j.status <> 'Quote' AND ifnull(j.invoice_sent,0) = 1 AND j.customer_id IS NOT NULL
  AND ifnull(j.total,0) - ifnull(j.amount_paid,0) > 0.5`;

async function owedList(env, cfg, { customerId, dueOnly, limit } = {}) {
  const where = [], bind = [cfg.wait_days, customerId ? 0 : cfg.min_owed];
  if (customerId) { where.push("c.id = ?"); bind.push(customerId); }
  if (dueOnly) where.push(`c.collect_on = 1 AND (c.collect_last IS NULL OR datetime(c.collect_last, '+' || c.collect_every || ' days', '-30 minutes') <= datetime('now'))`);
  const rows = await env.CRM_DB.prepare(
    `WITH o AS (SELECT j.customer_id cid, SUM(ifnull(j.total,0) - ifnull(j.amount_paid,0)) owed, COUNT(*) n,
        MIN(COALESCE(j.invoice_date, j.completion_date)) oldest, MIN(j.id) first_job
      FROM crm_jobs j WHERE ${OWED_JOBS} AND COALESCE(j.invoice_date, j.completion_date, '') <= date('now', '-' || ? || ' days') GROUP BY j.customer_id)
     SELECT c.id, c.name, c.email, c.phone, c.mobile, c.collect_on, c.collect_every, c.collect_call, c.collect_text, c.collect_email,
       c.collect_last, c.collect_count, c.collect_stop_calls, c.collect_stop_texts, c.statement_token,
       (SELECT x.email FROM crm_customer_contacts x WHERE x.customer_id = c.id AND x.active = 1 AND ifnull(x.email,'') <> '' ORDER BY x.is_primary DESC LIMIT 1) AS contact_email,
       (SELECT COALESCE(NULLIF(x.mobile,''), x.phone) FROM crm_customer_contacts x WHERE x.customer_id = c.id AND x.active = 1 AND (ifnull(x.mobile,'') <> '' OR ifnull(x.phone,'') <> '') ORDER BY x.is_primary DESC LIMIT 1) AS contact_phone,
       (SELECT l.result FROM crm_collect_log l WHERE l.customer_id = c.id ORDER BY l.id DESC LIMIT 1) AS last_result,
       o.owed, o.n, o.oldest, o.first_job, CAST(julianday('now') - julianday(o.oldest) AS INTEGER) AS days
     FROM o JOIN crm_customers c ON c.id = o.cid WHERE c.active = 1 AND o.owed >= ? ${where.length ? "AND " + where.join(" AND ") : ""}
     ORDER BY o.oldest LIMIT ${limit || 1000}`).bind(...bind).all();
  return rows.results.map((r) => {
    const email = r.email || r.contact_email || null;
    const mobile = e164(r.mobile) || null, phone = e164(r.phone) || e164(r.contact_phone) || null;
    return { ...r, owed: r2(r.owed), send_email: email, send_text: mobile || phone, send_call: mobile || phone };
  });
}

async function statementLink(env, c, origin) {
  let t = c.statement_token;
  if (!t) { t = randomToken(); await env.CRM_DB.prepare("UPDATE crm_customers SET statement_token = ? WHERE id = ?").bind(t, c.id).run(); }
  return `${origin}/api/crm/public/statement/${t}`;
}

async function log(env, c, channel, to, ok, result, extId, by) {
  await env.CRM_DB.prepare("INSERT INTO crm_collect_log (customer_id, channel, to_addr, owed, ok, result, ext_id, by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(c.id, channel, to || null, c.owed, ok ? 1 : 0, String(result || "").slice(0, 300), extId || null, by).run();
}

/* ---- one reminder round for one customer */

async function remind(env, origin, c, cfg, by, only) {
  await env.CRM_DB.prepare("UPDATE crm_customers SET collect_last = datetime('now'), collect_count = collect_count + 1 WHERE id = ?").bind(c.id).run();
  const link = await statementLink(env, c, origin);
  const v = { name: c.name || "our customer", amount: money(c.owed), count: c.n, link, phone: COMPANY.phone };
  const done = [];
  const want = (ch) => (only ? only === ch : true);

  if (want("email") && c.collect_email && c.send_email) {
    const jobs = (await env.CRM_DB.prepare(`SELECT job_no, COALESCE(invoice_date, completion_date) d, site_address, ifnull(total,0) - ifnull(amount_paid,0) bal FROM crm_jobs j
      WHERE ${OWED_JOBS} AND j.customer_id = ? ORDER BY d`).bind(c.id).all()).results;
    const rows = [["Amount past due", money(c.owed)], ...jobs.slice(0, 15).map((j) => [`Invoice #${j.job_no} (${j.d || ""})`, `${money(j.bal)}${j.site_address ? " · " + j.site_address : ""}`])];
    const paras = [`Hi ${c.name || "there"},`, fill(cfg.email, v), `Questions about your account? Call us at ${COMPANY.phone} or reply to this email.`];
    const btn = { href: link, label: stripeOn(env) ? "View & pay online" : "View what's owed" };
    const r = await sendMail(env, { to: [c.send_email], replyTo: COMPANY.email, subject: `Payment reminder: ${money(c.owed)} past due – Septic Specialists`,
      html: mailHtml("Payment reminder", rows, paras, btn), text: mailText("Payment reminder", rows, paras, btn) }).catch((e) => ({ ok: false, error: String(e) }));
    const ok = r && r.ok !== false;
    await log(env, c, "email", c.send_email, ok, ok ? "Sent" : r.error || "Couldn't send", null, by);
    done.push(`email ${ok ? "sent" : "failed"}`);
  }

  if (want("text") && c.collect_text && !c.collect_stop_texts && c.send_text && twilioOn(env)) {
    const body = fill(cfg.text, v);
    const r = await twilioSend(env, c.send_text, body, origin);
    if (r.ok) {
      await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, sent_by, via, ext_id, status, sent_at) VALUES (?, 'sms', 'out', ?, ?, ?, ?, 'twilio', ?, ?, ?)`)
        .bind(c.first_job, c.send_text, env.TWILIO_FROM || null, body, `Payment reminder (${by})`, r.sid || null, r.status || "queued", utcNow()).run().catch(() => {});
    } else if (/unsubscribed|21610/i.test(r.error || "")) {
      await env.CRM_DB.prepare("UPDATE crm_customers SET collect_stop_texts = 1 WHERE id = ?").bind(c.id).run();
    }
    await log(env, c, "text", c.send_text, r.ok, r.ok ? "Sent" : r.error, r.sid, by);
    done.push(`text ${r.ok ? "sent" : "failed"}`);
  }

  if (want("call") && c.collect_call && !c.collect_stop_calls && c.send_call && twilioOn(env) && env.TWILIO_FROM) {
    const q = `?c=${c.id}`;
    const form = new URLSearchParams({
      To: c.send_call, From: env.TWILIO_FROM, Url: `${origin}/api/crm/public/twilio/collect/voice${q}`, Method: "POST",
      StatusCallback: `${origin}/api/crm/public/twilio/collect/status${q}`, StatusCallbackMethod: "POST",
      MachineDetection: "DetectMessageEnd", Timeout: "25",
    });
    let ok = false, sid = null, err = null;
    try {
      const res = await fetch(`${env.TWILIO_API_BASE || "https://api.twilio.com"}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Calls.json`, {
        method: "POST", headers: { Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`), "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() });
      const d = await res.json().catch(() => ({}));
      ok = res.ok; sid = d.sid || null; err = ok ? null : `Twilio didn't place the call: ${d.message || res.status}`;
    } catch (e) { err = "Couldn't reach Twilio."; }
    await log(env, c, "call", c.send_call, ok, ok ? "Calling…" : err, sid, by);
    done.push(`call ${ok ? "placed" : "failed"}`);
  }
  return done;
}

// Cron, every 5 minutes. A few customers per run so calls are spread out.
export async function runCollections(env, origin) {
  const cfg = await collectCfg(env);
  if (!cfg.enabled || !inCallingHours(cfg)) return { skipped: true };
  const due = await owedList(env, cfg, { dueOnly: true, limit: 4 });
  const out = [];
  for (const c of due) {
    try { out.push({ id: c.id, done: await remind(env, origin, c, cfg, "Automatic") }); }
    catch (e) { console.log("collections", c.id, String((e && e.stack) || e)); }
  }
  return { sent: out.length, out };
}

/* ---- Twilio voice webhooks */

const twiml = (inner) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { "Content-Type": "text/xml" } });
const say = (t) => `<Say voice="Polly.Joanna">${xml(t)}</Say>`;

async function liveOwed(env, cfg, id) {
  const r = await owedList(env, { ...cfg, wait_days: 0 }, { customerId: id });
  return r[0] || null;
}

export async function collectVoice(request, env, url) {
  const params = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, params))) return new Response("Forbidden", { status: 403 });
  const cfg = await collectCfg(env);
  const id = Number(url.searchParams.get("c"));
  const c = await liveOwed(env, cfg, id);
  if (!c) return twiml(say(`Hello, this is Septic Specialists. Thank you, your account is now up to date. Goodbye.`) + "<Hangup/>");
  const v = { name: c.name || "our customer", amount: money(c.owed), phone: COMPANY.phone };
  const msg = fill(cfg.call, v);
  const canTransfer = !!e164(cfg.transfer) && e164(cfg.transfer) !== e164(env.TWILIO_FROM);
  const ab = params.get("AnsweredBy") || "";
  if (/^machine|^fax/.test(ab)) {
    await env.CRM_DB.prepare("UPDATE crm_collect_log SET result = 'Left voicemail' WHERE ext_id = ?").bind(params.get("CallSid")).run();
    return twiml(say(`${msg} Please call us back at ${COMPANY.phone}, or use the link we sent to pay online. Thank you.`) + "<Hangup/>");
  }
  const menu = `${canTransfer ? "To speak with our office now, press 1. " : `To speak with us, please call ${COMPANY.phone}. `}To stop these reminder calls, press 9.`;
  const key = `${url.origin}/api/crm/public/twilio/collect/key?c=${id}`;
  return twiml(`<Gather numDigits="1" timeout="8" action="${xml(key)}" method="POST">${say(msg)}<Pause length="1"/>${say(menu)}</Gather>`
    + `<Gather numDigits="1" timeout="6" action="${xml(key)}" method="POST">${say(menu)}</Gather>${say("Thank you. Goodbye.")}`);
}

export async function collectKey(request, env, url) {
  const params = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, params))) return new Response("Forbidden", { status: 403 });
  const cfg = await collectCfg(env);
  const id = Number(url.searchParams.get("c"));
  const d = params.get("Digits"), sid = params.get("CallSid");
  const set = (r) => env.CRM_DB.prepare("UPDATE crm_collect_log SET result = ? WHERE ext_id = ?").bind(r, sid).run();
  if (d === "9") {
    await env.CRM_DB.prepare("UPDATE crm_customers SET collect_stop_calls = 1 WHERE id = ?").bind(id).run();
    await set("Answered · pressed 9 (no more calls)");
    return twiml(say(`Okay. You won't receive any more reminder calls. You may still get reminders by text or email. To talk about your account, call ${COMPANY.phone}. Goodbye.`) + "<Hangup/>");
  }
  const to = e164(cfg.transfer);
  if (d === "1" && to && to !== e164(env.TWILIO_FROM)) {
    await set("Answered · pressed 1 (put through to the office)");
    return twiml(say("Please hold while we connect you.") + `<Dial callerId="${xml(env.TWILIO_FROM)}" timeout="30">${xml(to)}</Dial>`
      + say(`Sorry, no one could answer. Please call us at ${COMPANY.phone}. Goodbye.`));
  }
  return twiml(`<Redirect method="POST">${xml(`${url.origin}/api/crm/public/twilio/collect/voice?c=${id}`)}</Redirect>`);
}

export async function collectStatus(request, env) {
  const params = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, params))) return new Response("Forbidden", { status: 403 });
  const sid = params.get("CallSid"), st = params.get("CallStatus"), ab = params.get("AnsweredBy") || "";
  const row = await env.CRM_DB.prepare("SELECT id, result FROM crm_collect_log WHERE ext_id = ?").bind(sid).first();
  if (row) {
    let r = row.result;
    if (r === "Calling…" || !r) r = st === "completed" ? (/^machine/.test(ab) ? "Left voicemail" : "Answered") : { "no-answer": "No answer", busy: "Busy", failed: "Call failed", canceled: "Canceled" }[st] || st;
    await env.CRM_DB.prepare("UPDATE crm_collect_log SET result = ?, ok = ? WHERE id = ?").bind(r, ["failed"].includes(st) ? 0 : 1, row.id).run();
  }
  return twiml("");
}

/* ---- customer statement page */

export async function statementPage(env, token, url) {
  const c = await env.CRM_DB.prepare("SELECT id, name FROM crm_customers WHERE statement_token = ? AND active = 1").bind(token).first();
  const page = (body) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Your account · Septic Specialists</title><style>body{margin:0;font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;background:#EEF2E6;color:#1B2416}
.w{max-width:720px;margin:24px auto;background:#fff;border-radius:14px;padding:26px;box-shadow:0 6px 24px rgba(0,0,0,.06)}h1{color:#1F3D0C;margin:0 0 4px;font-size:26px}
.top{border-bottom:4px solid #8DC63F;padding-bottom:14px;margin-bottom:16px;display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}.mini{color:#5A6652;font-size:14px}
.inv{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:14px 0;border-bottom:1px solid #E3E8DA;flex-wrap:wrap}.amt{font-weight:800;font-size:18px}
a.b{display:inline-block;padding:9px 14px;border-radius:9px;text-decoration:none;font-weight:700;margin-left:6px}.pay{background:#8DC63F;color:#1F3D0C}.view{border:1px solid #CBD4BE;color:#1F3D0C}
.tot{display:flex;justify-content:space-between;font-size:20px;font-weight:800;color:#1F3D0C;padding-top:14px}</style></head><body><div class="w">
<div class="top"><div><h1>Your account</h1><div class="mini">Septic Specialists LLC · ${esc(COMPANY.phone)} · ${esc(COMPANY.email)}</div></div></div>${body}</div></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
  if (!c) return page(`<p>This link has expired. Please call ${esc(COMPANY.phone)}.</p>`);
  const jobs = (await env.CRM_DB.prepare(`SELECT id, job_no, doc_token, COALESCE(invoice_date, completion_date) d, site_address, ifnull(total,0) - ifnull(amount_paid,0) bal
    FROM crm_jobs j WHERE ${OWED_JOBS} AND j.customer_id = ? ORDER BY d`).bind(c.id).all()).results;
  if (!jobs.length) return page(`<p><b>${esc(c.name)}</b>, thank you, you're all paid up. Nothing is owed right now.</p>`);
  const pay = stripeOn(env);
  let total = 0, rows = "";
  for (const j of jobs) {
    const t = await ensureToken(env, j);
    total += j.bal;
    rows += `<div class="inv"><div><b>Invoice #${esc(j.job_no)}</b> <span class="mini">${esc(j.d || "")}</span><div class="mini">${esc(j.site_address || "")}</div></div>
      <div><span class="amt">${money(j.bal)}</span><a class="b view" href="${url.origin}/api/crm/public/doc/${t}?type=invoice">View</a>${pay && j.bal >= 0.5 ? `<a class="b pay" href="${url.origin}/api/crm/public/pay/${t}">Pay</a>` : ""}</div></div>`;
  }
  return page(`<p><b>${esc(c.name)}</b>, here's what's still open on your account.${pay ? " Pay each invoice online by card or bank transfer." : ""}</p>${rows}
    <div class="tot"><span>Total due</span><span>${money(total)}</span></div><p class="mini" style="margin-top:18px">Already paid? Thank you, it can take a few days to show here. Questions? Call ${esc(COMPANY.phone)}.</p>`);
}

/* ---- office screens */

export async function collectionsOverview(env) {
  const cfg = await collectCfg(env);
  const list = await owedList(env, cfg, {});
  const noCustomer = await env.CRM_DB.prepare(`SELECT COUNT(*) n, SUM(ifnull(total,0) - ifnull(amount_paid,0)) owed FROM crm_jobs j
    WHERE j.active = 1 AND j.status <> 'Quote' AND ifnull(j.invoice_sent,0) = 1 AND j.customer_id IS NULL AND ifnull(j.total,0) - ifnull(j.amount_paid,0) > 0.5`).first();
  const recent = (await env.CRM_DB.prepare(`SELECT l.*, c.name FROM crm_collect_log l JOIN crm_customers c ON c.id = l.customer_id ORDER BY l.id DESC LIMIT 80`).all()).results;
  return json({ cfg, list, no_customer: noCustomer, recent, in_hours: inCallingHours(cfg),
    twilio: twilioOn(env), voice: !!(twilioOn(env) && env.TWILIO_FROM), from: env.TWILIO_FROM || null, email: !!env.RESEND_API_KEY });
}

export async function saveCollectSettings(request, env) {
  const b = await request.json().catch(() => ({}));
  const cfg = await collectCfg(env);
  if ("enabled" in b) cfg.enabled = !!b.enabled;
  for (const k of ["start", "end"]) if (k in b) { if (!/^\d{2}:\d{2}$/.test(b[k])) return bad("Times look like 08:15."); cfg[k] = b[k]; }
  if (cfg.start < "08:00" || cfg.end > "21:00" || cfg.start >= cfg.end) return bad("Calling hours must be between 8:00 am and 9:00 pm (Florida law), and start before they end.");
  if ("days" in b) cfg.days = [...new Set((b.days || []).map(Number).filter((d) => d >= 0 && d <= 6))];
  if ("wait_days" in b) cfg.wait_days = Math.max(0, Math.min(365, Number(b.wait_days) || 0));
  if ("min_owed" in b) cfg.min_owed = Math.max(0, Number(b.min_owed) || 0);
  if ("every_default" in b) cfg.every_default = Math.max(3, Math.min(90, Number(b.every_default) || 7));
  if ("transfer" in b) cfg.transfer = clean(b.transfer, 30);
  for (const k of ["text", "email", "call"]) if (k in b) cfg[k] = clean(b[k], k === "email" ? 1500 : 600) || DEFAULTS[k];
  await setSetting(env, "collect_cfg", JSON.stringify(cfg));
  return json({ ok: true, cfg });
}

export async function saveCustomerCollect(request, env, id) {
  const b = await request.json().catch(() => ({}));
  const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(Boolean).slice(0, 500) : [id];
  const cfg = await collectCfg(env);
  const v = {};
  if ("collect_on" in b) v.collect_on = b.collect_on ? 1 : 0;
  if ("collect_every" in b) v.collect_every = Math.max(3, Math.min(90, Number(b.collect_every) || cfg.every_default));
  for (const k of ["collect_call", "collect_text", "collect_email"]) if (k in b) v[k] = b[k] ? 1 : 0;
  if (b.clear_stop_calls) v.collect_stop_calls = 0;
  if (b.clear_stop_texts) v.collect_stop_texts = 0;
  const keys = Object.keys(v);
  if (!keys.length) return bad("Nothing to change.");
  for (const cid of ids) await env.CRM_DB.prepare(`UPDATE crm_customers SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map((k) => v[k]), cid).run();
  return json({ ok: true, count: ids.length });
}

export async function customerCollect(env, id) {
  const cfg = await collectCfg(env);
  const c = await env.CRM_DB.prepare("SELECT id, collect_on, collect_every, collect_call, collect_text, collect_email, collect_last, collect_count, collect_stop_calls, collect_stop_texts FROM crm_customers WHERE id = ?").bind(id).first();
  if (!c) return bad("Customer not found.", 404);
  const owed = await liveOwed(env, cfg, id);
  const logRows = (await env.CRM_DB.prepare("SELECT * FROM crm_collect_log WHERE customer_id = ? ORDER BY id DESC LIMIT 40").bind(id).all()).results;
  return json({ settings: c, owed: owed ? { owed: owed.owed, n: owed.n, oldest: owed.oldest, days: owed.days, email: owed.send_email, phone: owed.send_call } : null,
    log: logRows, enabled: cfg.enabled, in_hours: inCallingHours(cfg), cfg: { start: cfg.start, end: cfg.end, days: cfg.days, wait_days: cfg.wait_days } });
}

// "Send now" from the office, one channel or all. Still only inside calling hours.
export async function collectNow(request, env, user, id, url) {
  const b = await request.json().catch(() => ({}));
  const cfg = await collectCfg(env);
  if (!inCallingHours(cfg)) return bad(`Reminders only go out ${cfg.start}–${cfg.end} on the days set under Payment reminders.`);
  const c = await liveOwed(env, cfg, id);
  if (!c) return bad("This customer doesn't owe anything on a sent invoice.");
  const only = ["call", "text", "email"].includes(b.only) ? b.only : null;
  const done = await remind(env, url.origin, { ...c, collect_call: 1, collect_text: 1, collect_email: 1 }, cfg, user.name, only);
  if (!done.length) return bad("Nothing could be sent: check the customer's phone/email (and that Twilio is connected).");
  return json({ ok: true, done });
}
