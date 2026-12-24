/**
 * Paralegal app: USPS Certified Mail through the company's own Stamps.com account (SERA REST API v1).
 *
 * Buying postage spends money from the Stamps.com balance, so only a person's tap on "Buy" does it (never the agent or the cron).
 * Every purchase has one idempotency key that is saved before the call, so a timeout can be retried without paying twice,
 * and a document + recipient can only have one live label at a time.
 *
 * Secrets: STAMPS_CLIENT_ID, STAMPS_CLIENT_SECRET (developer.stamps.com). STAMPS_STAGING = "1" uses their test system.
 * The sign-in itself happens on Stamps.com; we only keep the tokens (crm_settings "stamps").
 */
import { json, bad, clean, randomToken } from "./permits.js";
import { getSetting, setSetting, systemNote } from "./crm.js";
import { nyToday } from "./staff.js";

export const MAIL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS legal_mail (
    id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id INTEGER NOT NULL, job_id INTEGER NOT NULL, slot TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'buying', idem TEXT NOT NULL, request TEXT NOT NULL, to_name TEXT, to_address TEXT, receipt TEXT,
    label_id TEXT, tracking TEXT, cost REAL, label_url TEXT, r2_key TEXT, error TEXT, created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), track_status TEXT, track_state TEXT, delivered_on TEXT, signed_by TEXT, checked_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS legal_mail_doc ON legal_mail(doc_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS legal_mail_one ON legal_mail(doc_id, slot) WHERE status IN ('buying','bought')`,
];

const hosts = (env) => (env.STAMPS_URL ? { auth: env.STAMPS_URL, api: env.STAMPS_URL } : env.STAMPS_STAGING === "1"
  ? { auth: "https://signin.testing.stampsendicia.com", api: "https://api.testing.stampsendicia.com/sera" }
  : { auth: "https://signin.stampsendicia.com", api: "https://api.stampsendicia.com/sera" });
const keys = (env) => !!(env.STAMPS_CLIENT_ID && env.STAMPS_CLIENT_SECRET);
const parse = (s) => { try { return JSON.parse(s || "null"); } catch { return null; } };
const tokens = async (env) => parse(await getSetting(env, "stamps"));
export const redirectUri = (origin) => `${origin}/api/paralegal/stamps/callback`;
class MailError extends Error { constructor(m, sure) { super(m); this.name = "MailError"; this.sure = sure; this.code = 400; } } // sure = Stamps.com definitely refused it

export async function stampsStatus(env, origin) {
  const t = await tokens(env);
  return { keys: keys(env), connected: !!(keys(env) && t && t.refresh_token), by: t && t.connected_by, practice: (await getSetting(env, "stamps_practice")) !== "off", redirect: redirectUri(origin) };
}

export async function stampsConnect(env, user, url) {
  if (!keys(env)) return bad("Add STAMPS_CLIENT_ID and STAMPS_CLIENT_SECRET in Cloudflare first.");
  const state = randomToken();
  await setSetting(env, "stamps_state", JSON.stringify({ state, at: Date.now(), by: user.name }));
  return Response.redirect(`${hosts(env).auth}/authorize?${new URLSearchParams({ response_type: "code", client_id: env.STAMPS_CLIENT_ID, redirect_uri: redirectUri(url.origin), scope: "offline_access", state })}`, 302);
}
async function tokenCall(env, p, old = {}) {
  const res = await fetch(`${hosts(env).auth}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ client_id: env.STAMPS_CLIENT_ID, client_secret: env.STAMPS_CLIENT_SECRET, ...p }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.access_token) { console.log("stamps token", res.status, String(d.error || "")); throw new MailError("Stamps.com sign-in failed. An admin can reconnect it in Paralegal → Settings.", true); }
  const t = { ...old, access_token: d.access_token, refresh_token: d.refresh_token || old.refresh_token, expires_at: Date.now() + (Number(d.expires_in) || 600) * 1000 };
  await setSetting(env, "stamps", JSON.stringify(t)); return t;
}
export async function stampsCallback(env, url) {
  const back = (m) => Response.redirect(`${url.origin}/paralegal/#/settings${m ? "?stamps=" + encodeURIComponent(m) : ""}`, 302);
  try {
    const st = parse(await getSetting(env, "stamps_state"));
    if (!st || !st.state || st.state !== url.searchParams.get("state") || Date.now() - st.at > 20 * 60e3) return back("That sign-in link expired. Press Connect again.");
    await setSetting(env, "stamps_state", null);
    if (url.searchParams.get("error") || !url.searchParams.get("code")) return back("Stamps.com didn't approve the sign-in.");
    await tokenCall(env, { grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: redirectUri(url.origin) }, { connected_by: st.by });
    return back("Connected");
  } catch (e) { console.log("stamps callback", String(e)); return back(e instanceof MailError ? e.message : "Something went wrong. Press Connect again."); }
}
export const stampsDisconnect = (env) => setSetting(env, "stamps", null);
export const setPractice = (env, on) => setSetting(env, "stamps_practice", on ? "on" : "off");

async function call(env, method, path, body, idem, retried) {
  let t = await tokens(env);
  if (!keys(env) || !t || !t.refresh_token) throw new MailError("Stamps.com isn't connected. An admin can connect it in Paralegal → Settings.", true);
  if (retried || t.expires_at < Date.now() + 60e3) t = await tokenCall(env, { grant_type: "refresh_token", refresh_token: t.refresh_token }, t);
  let res, text;
  try {
    res = await fetch(hosts(env).api + path, { method, signal: AbortSignal.timeout(25000), headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...(method === "POST" ? { "Idempotency-Key": idem || crypto.randomUUID() } : {}) }, body: body ? JSON.stringify(body) : undefined });
    text = await res.text();
  } catch (e) { throw new MailError("Stamps.com didn't answer.", false); }
  if (res.status === 401 && !retried) return call(env, method, path, body, idem, true);
  const d = parse(text);
  if (!res.ok) {
    const er = d && ((Array.isArray(d.errors) && d.errors[0]) || d.error || d), msg = clean((er && (er.error_message || er.message || er.detail || er.title)) || "", 240);
    console.log("stamps", method, path, res.status, msg);
    throw new MailError(`Stamps.com said: ${msg || "error " + res.status}`, res.status < 500 && res.status !== 408 && res.status !== 429);
  }
  return d;
}

/* ---- addresses */

// "10 Test Ln, Apt 2, Jacksonville, FL 32207" -> parts. Anything it can't split is left for the person to fill in.
export function splitAddress(s) {
  const t = clean(String(s || "").replace(/,?\s*(USA|United States)\.?$/i, ""), 300), m = t.match(/^(.*?)[,\s]+([A-Za-z]{2})\.?[,\s]+(\d{5}(?:-\d{4})?)$/);
  if (!m) return { line1: t, line2: "", city: "", state: "", zip: "" };
  const p = m[1].split(",").map((x) => x.trim()).filter(Boolean);
  if (p.length < 2) return { line1: p[0] || "", line2: "", city: "", state: m[2].toUpperCase(), zip: m[3] };
  const city = p.pop(); return { line1: p.shift(), line2: p.join(", "), city, state: m[2].toUpperCase(), zip: m[3] };
}
const free = (s) => { const [name, ...rest] = String(s || "").split(","); return { name: name.trim(), ...splitAddress(rest.join(",")) }; };

// Who has to get a copy of this document.
export function recipients(type, f) {
  const out = [], seen = new Set(), add = (slot, role, r) => { const k = `${r.name}|${r.line1}|${r.zip}`.toUpperCase(); if (r.name && !seen.has(k)) { seen.add(k); out.push({ slot, role, ...r }); } };
  if (type === "demand") add("debtor", "Customer", { name: f.debtor, ...splitAddress(f.debtor_address) });
  if (["nto", "lien", "release"].includes(type)) add("owner", "Property owner", { name: f.owner, ...splitAddress(f.owner_address) });
  if (type === "nto") {
    add("gc", "General contractor", { name: f.gc, ...splitAddress(f.gc_address) });
    if (f.hired_by === "sub") add("debtor", "Contractor who hired us", { name: f.debtor, ...splitAddress(f.debtor_address) });
    for (const [k, l] of [["lender", "Lender"], ["noc_copy", "Named in the Notice of Commencement"], ["noc_agent", "Owner's agent for notices"]]) if (f[k]) add(k, l, free(f[k]));
  }
  return out;
}

const api = (a) => ({ name: a.name, address_line1: a.line1, ...(a.line2 ? { address_line2: a.line2 } : {}), city: a.city, state_province: a.state, postal_code: a.zip, country_code: "US" });
function readTo(b) {
  const a = { name: clean(b.name, 100), line1: clean(b.line1, 100), line2: clean(b.line2, 100), city: clean(b.city, 60), state: clean(b.state, 2).toUpperCase(), zip: clean(b.zip, 10) };
  if (!a.name || !a.line1 || !a.city || !/^[A-Z]{2}$/.test(a.state) || !/^\d{5}(-\d{4})?$/.test(a.zip)) throw new MailError("Fill in the whole address: name, street, city, two-letter state and ZIP.", true);
  return a;
}
function shipment(cfg, b) {
  const to = readTo(b), w = Number(b.weight), receipt = b.receipt === "card" ? "card" : "electronic";
  if (!(w >= 1 && w <= 13)) throw new MailError("The weight has to be 1 to 13 ounces.", true);
  const from = splitAddress(cfg.lienor_address);
  if (!from.city || !from.zip) throw new MailError("The company address in Settings needs a street, city, state and ZIP.", true);
  return { to, receipt, body: { from_address: { company_name: cfg.lienor, ...api({ ...from, name: cfg.lienor }), phone: String(cfg.lienor_phone || "").replace(/\D/g, "") }, to_address: api(to), service_type: "usps_first_class_mail",
    package: { packaging_type: "large_envelope", weight: Math.ceil(w), weight_unit: "ounce" }, delivery_confirmation_type: "none", ship_date: nyToday(),
    advanced_options: { certified_mail: true, return_receipt: receipt === "card", return_receipt_electronic: receipt === "electronic" } } };
}
const costOf = (d) => { const n = Number(d && d.shipment_cost && d.shipment_cost.total_amount); return Number.isFinite(n) ? n : null; };

export async function quote(env, cfg, b) {
  const s = shipment(cfg, b);
  const [v, rates, bal] = await Promise.all([
    call(env, "POST", "/v1/addresses/validate", [s.body.to_address]).catch((e) => { if (/isn't connected|sign-in failed/.test(e.message)) throw e; return null; }),
    call(env, "POST", "/v1/rates?carriers=usps", s.body), call(env, "GET", "/v1/balance").catch(() => null)]);
  const r = (Array.isArray(rates) ? rates : []).find((x) => x.service_type === "usps_first_class_mail" && (!x.packaging_type || x.packaging_type === "large_envelope")), cost = costOf(r);
  if (cost === null) throw new MailError("Stamps.com didn't give a price for certified mail to that address.", true);
  const a = Array.isArray(v) ? v[0] : null, m = a && a.matched_address, vr = (a && a.validation_results) || {};
  const matched = m && m.address_line1 ? { name: s.to.name, line1: m.address_line1, line2: m.address_line2 || "", city: m.city, state: m.state_province, zip: m.postal_code } : null;
  const norm = (x) => [x.line1, x.line2, x.city, x.state, String(x.zip).slice(0, 5)].join("|").toUpperCase().replace(/[^A-Z0-9|]/g, "");
  return { cost, balance: bal && bal.amount_available != null ? Number(bal.amount_available) : null, address_check: clean(vr.result_description || "", 160) || (a ? "" : "The address check didn't answer. Look it over yourself."), suggested: matched && norm(matched) !== norm(s.to) ? matched : null };
}

/* ---- buying */

const PUBLIC = "id, doc_id, slot, status, to_name, to_address, receipt, tracking, cost, error, created_by, created_at, track_status, track_state, delivered_on, signed_by, checked_at, r2_key IS NOT NULL OR label_url IS NOT NULL AS has_label";
export const mailOf = async (env, docId) => (await env.CRM_DB.prepare(`SELECT ${PUBLIC} FROM legal_mail WHERE doc_id = ? AND status <> 'failed' ORDER BY id`).bind(docId).all()).results;

async function saveLabel(env, id, href) {
  if (!href || !/^https:\/\//.test(href) && !env.STAMPS_URL) return null;
  const res = await fetch(href, { signal: AbortSignal.timeout(20000) }); if (!res.ok) throw new Error("label " + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 4)) !== "%PDF") throw new Error("label isn't a PDF");
  if (env.CRM_FILES) { const key = `legal-mail/${id}-${randomToken().slice(0, 16)}.pdf`; await env.CRM_FILES.put(key, bytes, { httpMetadata: { contentType: "application/pdf" } }); await env.CRM_DB.prepare("UPDATE legal_mail SET r2_key = ? WHERE id = ?").bind(key, id).run(); }
  return bytes;
}

export async function buy(env, cfg, user, doc, b) {
  const f = parse(doc.facts), slot = clean(b.slot, 20), who = recipients(doc.type, f).find((r) => r.slot === slot);
  if (!who) throw new MailError("That person isn't on this document.", true);
  const practice = (await getSetting(env, "stamps_practice")) !== "off";
  let row = await env.CRM_DB.prepare("SELECT * FROM legal_mail WHERE doc_id = ? AND slot = ? AND status IN ('buying','bought')").bind(doc.id, slot).first();
  if (row && row.status === "bought" && row.track_state === "returned") { shipment(cfg, b); await env.CRM_DB.prepare("UPDATE legal_mail SET status = 'resent' WHERE id = ?").bind(row.id).run(); row = null; } // came back: a new one can go out
  if (row && row.status === "bought") throw new MailError("Postage was already bought for this one. Void it first if you need a new label.", true);
  if (row && Date.now() - Date.parse(row.created_at.replace(" ", "T") + "Z") > 23 * 3600e3) throw new MailError("An earlier try never got an answer. Check your Stamps.com history for this address: if there's no label, tap Clear and try again.", true);
  if (!row) {
    const s = shipment(cfg, b), quoted = Number(b.quoted);
    if (!practice && !(quoted > 0)) throw new MailError("Get the price first.", true);
    const req = { ...s.body, label_options: { label_size: "4x6", label_format: "pdf", label_output_type: "url" }, is_test_label: practice, references: { reference1: `Job ${f.job_no}` } };
    try {
      row = await env.CRM_DB.prepare("INSERT INTO legal_mail (doc_id, job_id, slot, status, idem, request, to_name, to_address, receipt, created_by) VALUES (?, ?, ?, 'buying', ?, ?, ?, ?, ?, ?) RETURNING *")
        .bind(doc.id, doc.job_id, slot, crypto.randomUUID(), JSON.stringify(req), s.to.name, [s.to.line1, s.to.line2, `${s.to.city}, ${s.to.state} ${s.to.zip}`].filter(Boolean).join(", "), s.receipt, user.name).first();
    } catch (e) { if (/UNIQUE/i.test(String(e))) throw new MailError("Someone else is buying this label right now.", true); throw e; }
  }
  const req = parse(row.request);
  let d;
  try { d = await call(env, "POST", "/v1/labels", req, row.idem); }
  catch (e) {
    if (e.sure) { await env.CRM_DB.prepare("UPDATE legal_mail SET status = 'failed', error = ? WHERE id = ?").bind(e.message.slice(0, 300), row.id).run(); throw e; }
    throw new MailError("Stamps.com didn't answer, so we don't know yet if the label was bought. Tap Try again: it won't charge you twice.", false);
  }
  const href = d.labels && d.labels[0] && d.labels[0].href, cost = costOf(d), status = req.is_test_label ? "practice" : "bought";
  await env.CRM_DB.prepare("UPDATE legal_mail SET status = ?, label_id = ?, tracking = ?, cost = ?, label_url = ?, error = NULL WHERE id = ?").bind(status, d.label_id || null, d.tracking_number || null, cost, href || null, row.id).run();
  if (href) await saveLabel(env, row.id, href).catch((e) => console.log("stamps label save", String(e)));
  if (status === "bought") await systemNote(env, doc.job_id, user, `Certified mail label bought for ${row.to_name}: ${d.tracking_number || "no tracking number"}`);
  return { id: row.id, status, tracking: d.tracking_number, cost };
}

export async function labelPdf(env, id) {
  const m = await env.CRM_DB.prepare("SELECT * FROM legal_mail WHERE id = ?").bind(id).first();
  if (!m || !["bought", "practice"].includes(m.status)) return bad("That label isn't here.", 404);
  let body = null;
  if (m.r2_key && env.CRM_FILES) { const o = await env.CRM_FILES.get(m.r2_key); if (o) body = o.body; }
  if (!body) try { body = await saveLabel(env, id, m.label_url); } catch (e) { console.log("stamps label", String(e)); }
  if (!body) return bad("The label couldn't be loaded. Reprint it from your Stamps.com history.", 502);
  return new Response(body, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Certified mail label ${id}.pdf"`, "Cache-Control": "private, no-store" } });
}

export async function voidMail(env, user, id) {
  const m = await env.CRM_DB.prepare("SELECT * FROM legal_mail WHERE id = ?").bind(id).first();
  if (!m) throw new MailError("That label isn't here.", true);
  if (m.status === "bought") {
    if (!m.label_id) throw new MailError("Void this one on Stamps.com.", true);
    await call(env, "PUT", `/v1/labels/${encodeURIComponent(m.label_id)}/void`);
    await env.CRM_DB.prepare("UPDATE legal_mail SET status = 'void' WHERE id = ?").bind(id).run();
    await systemNote(env, m.job_id, user, `Certified mail label voided for ${m.to_name}: ${m.tracking || ""}`);
  } else if (m.status === "practice" || (m.status === "buying" && Date.now() - Date.parse(m.created_at.replace(" ", "T") + "Z") > 23 * 3600e3)) await env.CRM_DB.prepare("UPDATE legal_mail SET status = 'failed' WHERE id = ?").bind(id).run();
  else throw new MailError("Tap Try again first: we don't know yet if this one was bought.", true);
}

/* ---- tracking */

export function readTracking(d) {
  const ev = (Array.isArray(d.tracking_events) ? d.tracking_events : []).slice().sort((a, b) => String(b.occurred_at || "").localeCompare(String(a.occurred_at || "")));
  const now = [d.status_code, d.carrier_status_description, ev[0] && ev[0].event_description].filter(Boolean).join(" "), all = now + " " + ev.map((e) => e.event_description).join(" ");
  const back = /return(ed|ing)? to sender|original sender|undeliverable|unclaimed|refused|unable to be delivered/i.test(all);
  const got = !back && (/^delivered$/i.test(d.status_code || "") || /^delivered\b/i.test((ev[0] && ev[0].event_description) || ""));
  return { text: clean(d.carrier_status_description || (ev[0] && ev[0].event_description) || d.status_code || "", 200), state: back ? "returned" : got ? "delivered" : "moving", on: got ? String((ev[0] && ev[0].occurred_at) || "").slice(0, 10) || null : null, by: got ? clean((ev.find((e) => e.signed_by) || {}).signed_by, 80) || null : null };
}
export async function checkTracking(env, { docId, limit = 25 } = {}) {
  const rows = (await env.CRM_DB.prepare(`SELECT * FROM legal_mail WHERE status = 'bought' AND tracking IS NOT NULL AND ifnull(track_state,'') NOT IN ('delivered','returned') AND created_at >= datetime('now','-60 days') ${docId ? "AND doc_id = ?1" : ""} ORDER BY ifnull(checked_at,''), id LIMIT ${limit}`).bind(...(docId ? [docId] : [])).all()).results;
  let n = 0;
  for (const m of rows) {
    try {
      const t = readTracking(await call(env, "GET", `/v1/tracking?${new URLSearchParams({ carrier: "usps", tracking_number: m.tracking })}`) || {});
      await env.CRM_DB.prepare("UPDATE legal_mail SET track_status = ?, track_state = ?, delivered_on = ?, signed_by = ?, checked_at = datetime('now') WHERE id = ?").bind(t.text, t.state, t.on, t.by, m.id).run(); n++;
      if (t.state !== "moving") await systemNote(env, m.job_id, null, t.state === "delivered" ? `Certified mail delivered to ${m.to_name}${t.on ? " on " + t.on : ""}${t.by ? `, signed by ${t.by}` : ""} (${m.tracking})` : `Certified mail to ${m.to_name} came back or couldn't be delivered (${m.tracking})`);
    } catch (e) { console.log("stamps tracking", m.id, e.message); if (docId) throw e; if (/isn't connected|sign-in failed/.test(e.message)) break; }
  }
  return n;
}
