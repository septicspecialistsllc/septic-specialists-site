/**
 * Septic Specialists – online payments (Stripe) and QuickBooks Online sync for the CRM.
 *
 * Stripe (Cloudflare secrets STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)
 *   /api/crm/public/pay/<token>      customer "Pay online" link: opens a Stripe Checkout page for the job's balance
 *   /api/crm/public/stripe/webhook   Stripe tells us a payment went through → recorded on the job (and in QuickBooks)
 *   Card and bank (ACH) payments, whichever are turned on in Stripe → Settings → Payment methods.
 *
 * QuickBooks Online (Cloudflare secrets QBO_CLIENT_ID, QBO_CLIENT_SECRET; QBO_SANDBOX=1 for a test company)
 *   More → Payments & QuickBooks → Connect. Invoices sent from the CRM become QuickBooks invoices (customer created
 *   if needed), and every payment recorded in the CRM (Stripe, check, cash…) becomes a QuickBooks payment against it.
 *   Payments land in Undeposited Funds, like QuickBooks' own "Receive payment".
 */
import { json, bad, clean, randomToken, sendMail, mailHtml, mailText } from "./permits.js";
import { getSetting, setSetting, nyNowString, systemNote, recordPayment, jobTotals, docData, COMPANY } from "./crm.js";

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const utcNow = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const enc = (s) => new TextEncoder().encode(s);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const later = (ctx, p, label) => { const q = Promise.resolve(p).catch((e) => console.log(label, String((e && e.stack) || e))); if (ctx && ctx.waitUntil) ctx.waitUntil(q); return q; };

/* ================================================================== Stripe */

export const stripeOn = (env) => !!env.STRIPE_SECRET_KEY;
// Locked API version so a Stripe-side default change can't alter behaviour; bump on purpose after testing.
const STRIPE_VERSION = "2026-12-16.endive";
// Tags our Checkout Sessions in the Stripe Dashboard so CRM invoice payments can be filtered and compared.
const INTEGRATION_ID = "septic-crm-invoice-qkzmtrbw";

function formBody(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === "") continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") formBody(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, params) {
  const res = await fetch("https://api.stripe.com/v1/" + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Stripe-Version": STRIPE_VERSION, ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: params ? formBody(params).toString() : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("Stripe: " + ((data.error && data.error.message) || res.status));
  return data;
}

// Customer clicks "Pay online": make a Checkout page for whatever is still owed and send them there.
export async function publicPay(env, token, url) {
  const backTo = (q = "") => `${url.origin}/api/crm/public/doc/${token}?type=invoice${q}`;
  const textPage = (msg, status = 200) => new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const j = await env.CRM_DB.prepare("SELECT id FROM crm_jobs WHERE doc_token = ? AND active = 1").bind(token).first();
  if (!j) return textPage(`This link has expired. Please call ${COMPANY.phone}.`, 404);
  if (!stripeOn(env)) return Response.redirect(backTo(), 303);
  const d = await docData(env, j.id);
  const balance = r2(d.totals.balance);
  if (balance < 0.5) return Response.redirect(backTo(balance <= 0.005 && d.totals.total > 0 ? "&paid=1" : ""), 303);
  const email = d.billing.email || (d.customer && d.customer.email) || undefined;
  const label = `Invoice #${d.job.job_no} · ${COMPANY.name}`;
  try {
    const s = await stripe(env, "POST", "checkout/sessions", {
      mode: "payment",
      integration_identifier: INTEGRATION_ID,
      client_reference_id: String(d.job.id),
      customer_email: email,
      line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: Math.round(balance * 100),
        product_data: { name: label, description: d.job.site_address ? `Job address: ${d.job.site_address}`.slice(0, 300) : undefined } } }],
      metadata: { job_id: d.job.id, job_no: d.job.job_no, source: "septic-crm" },
      payment_intent_data: { description: label, receipt_email: email, metadata: { job_id: d.job.id, job_no: d.job.job_no, source: "septic-crm" } },
      success_url: backTo("&paid=1"),
      cancel_url: backTo(),
    });
    return Response.redirect(s.url, 303);
  } catch (e) {
    console.log("stripe checkout", String(e));
    return textPage(`Online payment isn't available right now. Please call ${COMPANY.phone} and we'll take your payment over the phone.`, 502);
  }
}

async function verifyStripe(request, secret, raw) {
  const head = request.headers.get("stripe-signature") || "";
  const parts = head.split(",").map((x) => x.trim().split("="));
  const t = (parts.find(([k]) => k === "t") || [])[1];
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const key = await crypto.subtle.importKey("raw", enc(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, enc(`${t}.${raw}`)));
  return sigs.some((s) => s.length === mac.length && [...s].reduce((a, c, i) => a | (c.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0);
}

const officeTo = (env) => String(env.PAYMENTS_NOTIFY_TO || env.LEAD_EMAIL_TO || COMPANY.email).split(",").map((x) => x.trim()).filter(Boolean);

async function officeAlert(env, title, rows, para) {
  try { await sendMail(env, { to: officeTo(env), subject: title, html: mailHtml(title, rows, [para]), text: mailText(title, rows, [para]) }); }
  catch (e) { console.log("payment alert", String(e)); }
}

export async function stripeWebhook(request, env, ctx) {
  const raw = await request.text();
  if (!env.STRIPE_WEBHOOK_SECRET || !(await verifyStripe(request, env.STRIPE_WEBHOOK_SECRET, raw))) return bad("Bad signature", 400);
  const ev = JSON.parse(raw);
  const o = ev.data && ev.data.object || {};
  const jobId = Number((o.metadata && o.metadata.job_id) || 0);
  const sys = { name: "Online payment" };
  try {
    if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") {
      if (!jobId) return json({ ok: true, ignored: true });
      if (o.payment_status === "paid") await recordStripe(env, o, jobId, ctx);
      else await systemNote(env, jobId, sys, `Bank payment of $${r2(o.amount_total / 100).toFixed(2)} started online. It usually clears in about 4 business days; it's recorded here when it does.`);
    } else if (ev.type === "checkout.session.async_payment_failed") {
      if (!jobId) return json({ ok: true, ignored: true });
      const job = await env.CRM_DB.prepare("SELECT job_no FROM crm_jobs WHERE id = ?").bind(jobId).first();
      await systemNote(env, jobId, sys, `Online bank payment of $${r2(o.amount_total / 100).toFixed(2)} FAILED (the bank turned it down). Nothing was recorded.`);
      await officeAlert(env, `Bank payment failed – job #${job ? job.job_no : jobId}`, [["Amount", `$${r2(o.amount_total / 100).toFixed(2)}`], ["Customer", o.customer_details && o.customer_details.email]],
        "The customer's bank payment didn't go through. The job still shows the balance as owed.");
    } else if (ev.type === "charge.refunded") {
      const pi = o.payment_intent;
      const p = pi ? await env.CRM_DB.prepare("SELECT p.job_id, j.job_no FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id WHERE p.stripe_id = ?").bind(pi).first() : null;
      if (p) {
        const amt = r2((o.amount_refunded || 0) / 100);
        await systemNote(env, p.job_id, sys, `Refund of $${amt.toFixed(2)} made in Stripe. Remove or adjust the payment on this job (and in QuickBooks) to match.`);
        await officeAlert(env, `Refund made – job #${p.job_no}`, [["Refunded", `$${amt.toFixed(2)}`]], "A refund was made in Stripe. Adjust the payment on the job so the balance is right.");
      }
    }
  } catch (e) {
    console.log("stripe webhook", ev.type, String((e && e.stack) || e));
    return bad("Couldn't record it yet", 500); // Stripe retries
  }
  return json({ ok: true });
}

async function recordStripe(env, session, jobId, ctx) {
  const piId = session.payment_intent;
  if (await env.CRM_DB.prepare("SELECT id FROM crm_payments WHERE stripe_id = ?").bind(piId).first()) return; // Stripe resent it
  let method = "Card", note = "Paid online (Stripe)";
  try {
    const pi = await stripe(env, "GET", `payment_intents/${piId}?expand[]=latest_charge`);
    const det = pi.latest_charge && pi.latest_charge.payment_method_details;
    if (det && det.type === "us_bank_account") { method = "ACH / Bank transfer"; note = `Paid online · ${det.us_bank_account.bank_name || "bank"} ••${det.us_bank_account.last4 || ""}`; }
    else if (det && det.card) note = `Paid online · ${String(det.card.brand || "card").replace(/^\w/, (c) => c.toUpperCase())} ••${det.card.last4}`;
  } catch (e) { console.log("stripe pi lookup", String(e)); }
  const amount = r2(session.amount_total / 100);
  const r = await recordPayment(env, jobId, { amount, method, note: `${note} · ${piId}`, paidAt: nyNowString().slice(0, 10), by: "Online payment", stripeId: piId }, ctx);
  if (r.duplicate) return;
  const job = await env.CRM_DB.prepare("SELECT j.job_no, j.site_address, c.name FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first();
  await officeAlert(env, `Payment received – job #${job.job_no}`, [["Amount", `$${amount.toFixed(2)}`], ["How", note], ["Customer", job.name], ["Address", job.site_address],
    ["Still owed", r.totals.balance > 0.005 ? `$${r.totals.balance.toFixed(2)}` : "Paid in full"]], "Recorded on the job in the CRM automatically.");
}

// Office: the stable pay link for a job (always charges what's owed at the time it's opened).
export async function payLink(env, jobId, url, ensureToken) {
  if (!stripeOn(env)) return bad("Stripe isn't connected yet (More → Payments & QuickBooks).", 400);
  const job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const t = await jobTotals(env, jobId);
  if (t.totals.balance < 0.5) return bad("Nothing is owed on this job.");
  const token = await ensureToken(env, job);
  return json({ url: `${url.origin}/api/crm/public/pay/${token}`, invoice_url: `${url.origin}/api/crm/public/doc/${token}?type=invoice`, balance: t.totals.balance });
}

/* ================================================================== QuickBooks Online */

const QBO_AUTH = "https://appcenter.intuit.com/connect/oauth2";
const QBO_TOKEN = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const QBO_REVOKE = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const qboBase = (env) => (env.QBO_SANDBOX ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com");
const qboKeys = (env) => !!(env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET);
const basic = (env) => "Basic " + btoa(`${env.QBO_CLIENT_ID}:${env.QBO_CLIENT_SECRET}`);
const redirectUri = (origin) => `${origin}/api/crm/public/qbo/callback`;

async function qboTokens(env) { const s = await getSetting(env, "qbo"); return s ? JSON.parse(s) : null; }
async function qboCfg(env) {
  const s = await getSetting(env, "qbo_cfg");
  return { auto: false, item_id: null, item_name: null, start: null, ...(s ? JSON.parse(s) : {}) };
}

export async function qboSummary(env) {
  try {
    const [t, c] = await Promise.all([qboTokens(env), qboCfg(env)]);
    return { keys: qboKeys(env), connected: !!(t && t.realm_id), company: t && t.company, auto: !!c.auto, ready: !!(t && t.realm_id && c.item_id) };
  } catch { return { keys: qboKeys(env), connected: false }; }
}

async function tokenCall(env, params) {
  const res = await fetch(QBO_TOKEN, { method: "POST", headers: { Authorization: basic(env), Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("QuickBooks sign-in: " + (d.error_description || d.error || res.status));
  return d;
}
const tokenRecord = (d, old = {}) => ({ ...old, access_token: d.access_token, refresh_token: d.refresh_token,
  expires_at: Date.now() + (d.expires_in || 3600) * 1000, refresh_expires_at: Date.now() + (d.x_refresh_token_expires_in || 8640000) * 1000 });

async function accessToken(env, force) {
  const t = await qboTokens(env);
  if (!t || !t.realm_id) throw new Error("QuickBooks isn't connected.");
  if (!force && t.expires_at > Date.now() + 90 * 1000) return t;
  let d;
  try { d = await tokenCall(env, { grant_type: "refresh_token", refresh_token: t.refresh_token }); }
  catch (e) { throw new Error(String(e.message || e) + " – reconnect QuickBooks under More → Payments & QuickBooks."); }
  const nt = tokenRecord(d, t);
  await setSetting(env, "qbo", JSON.stringify(nt));
  return nt;
}

async function qbo(env, method, path, body, retried) {
  const t = await accessToken(env);
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${qboBase(env)}/v3/company/${t.realm_id}/${path}${sep}minorversion=75`, {
    method, headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !retried) { await accessToken(env, true); return qbo(env, method, path, body, true); }
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.Fault) {
    const er = (d.Fault && d.Fault.Error && d.Fault.Error[0]) || {};
    const err = new Error("QuickBooks: " + (er.Detail || er.Message || `error ${res.status}`));
    err.code = er.code;
    throw err;
  }
  return d;
}
const qq = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
async function qboQuery(env, sql) { const d = await qbo(env, "GET", "query?query=" + encodeURIComponent(sql)); return d.QueryResponse || {}; }

async function log(env, kind, jobId, ok, message) {
  try { await env.CRM_DB.prepare("INSERT INTO crm_qbo_log (kind, job_id, ok, message) VALUES (?, ?, ?, ?)").bind(kind, jobId || null, ok ? 1 : 0, String(message || "").slice(0, 500)).run(); }
  catch (e) { console.log("qbo log", String(e)); }
}

// Admin opens /api/crm/qbo/connect in the browser → Intuit sign-in → back to the callback.
export async function qboConnect(env, user, url) {
  if (!qboKeys(env)) return bad("Add QBO_CLIENT_ID and QBO_CLIENT_SECRET in Cloudflare first.", 400);
  const state = randomToken();
  await setSetting(env, "qbo_state", JSON.stringify({ state, at: Date.now(), by: user.name }));
  const q = new URLSearchParams({ client_id: env.QBO_CLIENT_ID, response_type: "code", scope: "com.intuit.quickbooks.accounting", redirect_uri: redirectUri(url.origin), state });
  return Response.redirect(`${QBO_AUTH}?${q}`, 302);
}

export async function qboCallback(env, url) {
  const back = (q) => Response.redirect(`${url.origin}/crm/#/payments?${q}`, 302);
  try {
    const st = JSON.parse((await getSetting(env, "qbo_state")) || "null");
    if (!st || st.state !== url.searchParams.get("state") || Date.now() - st.at > 20 * 60 * 1000) return back("qbo=error&msg=" + encodeURIComponent("That sign-in link expired. Press Connect again."));
    await setSetting(env, "qbo_state", null);
    if (url.searchParams.get("error")) return back("qbo=error&msg=" + encodeURIComponent(url.searchParams.get("error_description") || url.searchParams.get("error")));
    const d = await tokenCall(env, { grant_type: "authorization_code", code: url.searchParams.get("code") || "", redirect_uri: redirectUri(url.origin) });
    const realm = url.searchParams.get("realmId");
    await setSetting(env, "qbo", JSON.stringify({ ...tokenRecord(d), realm_id: realm, connected_by: st.by, connected_at: utcNow() }));
    try {
      const ci = await qbo(env, "GET", `companyinfo/${realm}`);
      const t = await qboTokens(env); t.company = ci.CompanyInfo && ci.CompanyInfo.CompanyName; await setSetting(env, "qbo", JSON.stringify(t));
    } catch (e) { console.log("qbo companyinfo", String(e)); }
    const cfg = await qboCfg(env);
    if (!cfg.start) { cfg.start = nyNowString().slice(0, 10); await setSetting(env, "qbo_cfg", JSON.stringify(cfg)); }
    await log(env, "connect", null, true, `Connected by ${st.by}`);
    return back("qbo=connected");
  } catch (e) {
    console.log("qbo callback", String(e));
    return back("qbo=error&msg=" + encodeURIComponent(String(e.message || e).slice(0, 200)));
  }
}

export async function qboDisconnect(env, user) {
  const t = await qboTokens(env);
  if (t && t.refresh_token && qboKeys(env)) {
    try { await fetch(QBO_REVOKE, { method: "POST", headers: { Authorization: basic(env), Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ token: t.refresh_token }) }); }
    catch (e) { console.log("qbo revoke", String(e)); }
  }
  await setSetting(env, "qbo", null);
  await log(env, "connect", null, true, `Disconnected by ${user.name}`);
  return json({ ok: true });
}

// Settings page data (admin).
export async function paymentsSetup(env, url) {
  const [t, cfg] = await Promise.all([qboTokens(env), qboCfg(env)]);
  const q1 = (sql) => env.CRM_DB.prepare(sql).first().then((r) => (r ? r.n : 0)).catch(() => 0);
  const logRows = (await env.CRM_DB.prepare(
    `SELECT l.*, j.job_no FROM crm_qbo_log l LEFT JOIN crm_jobs j ON j.id = l.job_id ORDER BY l.id DESC LIMIT 60`).all().catch(() => ({ results: [] }))).results;
  const start = cfg.start || "9999-12-31";
  return json({
    stripe: { on: stripeOn(env), webhook: !!env.STRIPE_WEBHOOK_SECRET, test: /^(sk|rk)_test_/.test(String(env.STRIPE_SECRET_KEY || "")), webhook_url: `${url.origin}/api/crm/public/stripe/webhook` },
    qbo: { keys: qboKeys(env), sandbox: !!env.QBO_SANDBOX, connected: !!(t && t.realm_id), company: t && t.company, connected_at: t && t.connected_at, connected_by: t && t.connected_by,
      redirect_uri: redirectUri(url.origin), cfg,
      waiting_invoices: await q1(`SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND invoice_sent = 1 AND ifnull(total,0) > 0 AND ifnull(invoice_date, '') >= '${start}'
        AND (qbo_invoice_id IS NULL OR abs(ifnull(qbo_synced_total,0) - total) > 0.005)`),
      waiting_payments: await q1(`SELECT COUNT(*) n FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id WHERE p.active = 1 AND p.qbo_id IS NULL
        AND (j.qbo_invoice_id IS NOT NULL OR p.paid_at >= '${start}')`),
      errors: await q1("SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND qbo_error IS NOT NULL") + await q1("SELECT COUNT(*) n FROM crm_payments WHERE active = 1 AND qbo_error IS NOT NULL"),
    },
    log: logRows,
  });
}

export async function qboItems(env) {
  const r = await qboQuery(env, "select Id, Name, Type, Active, UnitPrice from Item maxresults 1000");
  return json({ items: (r.Item || []).filter((i) => i.Active !== false && i.Type !== "Category" && i.Type !== "Group").map((i) => ({ id: i.Id, name: i.Name, type: i.Type })) });
}

export async function qboSaveSettings(request, env) {
  const b = await request.json().catch(() => ({}));
  const cfg = await qboCfg(env);
  if ("auto" in b) cfg.auto = !!b.auto;
  if ("item_id" in b) { cfg.item_id = b.item_id ? String(b.item_id) : null; cfg.item_name = clean(b.item_name, 120) || null; }
  if ("start" in b && /^\d{4}-\d{2}-\d{2}$/.test(String(b.start))) cfg.start = b.start;
  if (cfg.auto && !cfg.item_id) return bad("Pick the QuickBooks product/service to use for invoice lines first.");
  await setSetting(env, "qbo_cfg", JSON.stringify(cfg));
  return json({ ok: true, cfg });
}

/* ---- the actual syncing */

async function ensureCustomer(env, d) {
  const c = d.customer;
  if (c && c.qbo_id) return c.qbo_id;
  const name = clean((c && c.name) || [d.billing.first, d.billing.last].filter(Boolean).join(" ") || `Job #${d.job.job_no}`, 100).replace(/:/g, "-");
  const found = await qboQuery(env, `select Id, DisplayName from Customer where DisplayName = '${qq(name)}'`);
  let id = found.Customer && found.Customer[0] && found.Customer[0].Id;
  if (!id) {
    const email = d.billing.email || (c && c.email);
    const phone = (c && (c.mobile || c.phone)) || d.billing.mobile || d.billing.phone;
    const addr = (c && (c.billing_address || c.address)) || d.job.billing_address || d.job.site_address;
    const body = (dn) => ({ DisplayName: dn, ...(email ? { PrimaryEmailAddr: { Address: email } } : {}), ...(phone ? { PrimaryPhone: { FreeFormNumber: phone } } : {}),
      ...(addr ? { BillAddr: { Line1: String(addr).slice(0, 500) } } : {}), Notes: "Added by the Septic Specialists CRM" });
    try { id = (await qbo(env, "POST", "customer", body(name))).Customer.Id; }
    catch (e) {
      // Name already used by a vendor/employee (or inactive customer): make it unique.
      if (String(e.code) !== "6240") throw e;
      id = (await qbo(env, "POST", "customer", body(`${name} (${c ? "C" + c.id : "J" + d.job.job_no})`))).Customer.Id;
    }
    await log(env, "customer", d.job.id, true, `Customer "${name}" added to QuickBooks`);
  }
  if (c) await env.CRM_DB.prepare("UPDATE crm_customers SET qbo_id = ? WHERE id = ?").bind(id, c.id).run();
  return id;
}

let itemCache = null;
async function itemsByName(env) {
  if (itemCache && itemCache.at > Date.now() - 5 * 60 * 1000) return itemCache.map;
  const r = await qboQuery(env, "select Id, Name, Type, Active from Item maxresults 1000");
  const map = new Map((r.Item || []).filter((i) => i.Active !== false && !["Category", "Group"].includes(i.Type)).map((i) => [i.Name.trim().toLowerCase(), i.Id]));
  itemCache = { at: Date.now(), map };
  return map;
}

export async function syncInvoice(env, jobId) {
  const cfg = await qboCfg(env);
  const d = await docData(env, jobId);
  if (!d) throw new Error("Job not found.");
  const j = d.job, t = d.totals;
  try {
    if (!cfg.item_id) throw new Error("Pick the QuickBooks product/service for invoice lines (More → Payments & QuickBooks).");
    if (t.total <= 0) throw new Error("The invoice has no total yet.");
    const custId = await ensureCustomer(env, d);
    const items = await itemsByName(env);
    const line = (desc, qty, price, taxed, itemId) => ({
      DetailType: "SalesItemLineDetail", Amount: r2(qty * price), Description: String(desc).slice(0, 4000),
      SalesItemLineDetail: { ItemRef: { value: itemId || cfg.item_id }, Qty: Number(qty), UnitPrice: Number(price), TaxCodeRef: { value: taxed ? "TAX" : "NON" } },
    });
    const lines = d.items.length
      ? d.items.map((i) => line(i.name, i.qty, i.price, Number(i.tax_rate) > 0, items.get(String(i.name).trim().toLowerCase())))
      : [line(j.work_done || j.description || "Septic services", 1, t.total, false)];
    const email = d.billing.email || (d.customer && d.customer.email);
    const inv = {
      CustomerRef: { value: custId }, DocNumber: String(j.job_no || j.id).slice(0, 21),
      TxnDate: j.invoice_date || j.completion_date || nyNowString().slice(0, 10), Line: lines,
      PrivateNote: `Septic Specialists CRM job #${j.job_no}${j.site_address ? " · " + j.site_address : ""}`.slice(0, 4000),
      ...(email ? { BillEmail: { Address: email } } : {}),
      ...(j.site_address ? { ShipAddr: { Line1: String(j.site_address).slice(0, 500) } } : {}),
      ...(t.tax > 0 ? { TxnTaxDetail: { TotalTax: t.tax } } : {}),
    };
    const save = async (body) => {
      if (j.qbo_invoice_id) {
        let cur = null;
        try { cur = (await qbo(env, "GET", `invoice/${j.qbo_invoice_id}`)).Invoice; } catch (e) { if (!/not found|object not found|deleted/i.test(String(e.message))) throw e; }
        if (cur && cur.status !== "Deleted") return (await qbo(env, "POST", "invoice", { ...body, Id: cur.Id, SyncToken: cur.SyncToken, sparse: true })).Invoice;
      }
      return (await qbo(env, "POST", "invoice", body)).Invoice;
    };
    let saved, note = "";
    try { saved = await save(inv); }
    catch (e) {
      if (!(t.tax > 0 && /tax/i.test(String(e.message)))) throw e;
      // QuickBooks' automatic sales tax wouldn't take our amount: let it work the tax out itself.
      const { TxnTaxDetail, ...noTax } = inv;
      saved = await save(noTax);
      note = ` (QuickBooks worked out the tax itself: total ${saved.TotalAmt})`;
    }
    const mismatch = Math.abs(Number(saved.TotalAmt) - t.total) > 0.005;
    await env.CRM_DB.prepare("UPDATE crm_jobs SET qbo_invoice_id = ?, qbo_synced_total = ?, qbo_synced_at = datetime('now'), qbo_error = ? WHERE id = ?")
      .bind(saved.Id, t.total, mismatch ? `QuickBooks total is $${saved.TotalAmt} but the CRM says $${t.total.toFixed(2)} – check the tax.` : null, jobId).run();
    await log(env, "invoice", jobId, !mismatch, `Invoice #${inv.DocNumber} ${j.qbo_invoice_id ? "updated" : "created"} in QuickBooks · $${saved.TotalAmt}${note}`);
    return saved.Id;
  } catch (e) {
    await env.CRM_DB.prepare("UPDATE crm_jobs SET qbo_error = ? WHERE id = ?").bind(String(e.message || e).slice(0, 300), jobId).run();
    await log(env, "invoice", jobId, false, String(e.message || e));
    throw e;
  }
}

export async function syncPayment(env, paymentId) {
  const p = await env.CRM_DB.prepare("SELECT * FROM crm_payments WHERE id = ?").bind(paymentId).first();
  if (!p || !p.active || p.qbo_id) return p && p.qbo_id;
  try {
    let job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(p.job_id).first();
    if (!job.qbo_invoice_id || Math.abs((job.qbo_synced_total || 0) - (job.total || 0)) > 0.005) await syncInvoice(env, job.id);
    job = await env.CRM_DB.prepare("SELECT j.*, c.qbo_id AS cust_qbo FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(p.job_id).first();
    const inv = (await qbo(env, "GET", `invoice/${job.qbo_invoice_id}`)).Invoice;
    const ref = String(p.method === "Check" && p.note ? p.note.replace(/^(check\s*#?\s*)/i, "") : "").slice(0, 21);
    const pay = (await qbo(env, "POST", "payment", {
      CustomerRef: inv.CustomerRef, TotalAmt: r2(p.amount), TxnDate: p.paid_at,
      ...(ref ? { PaymentRefNum: ref } : {}),
      PrivateNote: `${p.method || "Payment"}${p.note ? " · " + p.note : ""} · recorded in the CRM by ${p.recorded_by || "?"}`.slice(0, 4000),
      Line: [{ Amount: r2(p.amount), LinkedTxn: [{ TxnId: inv.Id, TxnType: "Invoice" }] }],
    })).Payment;
    await env.CRM_DB.prepare("UPDATE crm_payments SET qbo_id = ?, qbo_error = NULL WHERE id = ?").bind(pay.Id, p.id).run();
    await log(env, "payment", p.job_id, true, `Payment $${r2(p.amount).toFixed(2)} (${p.method || ""}) recorded in QuickBooks`);
    return pay.Id;
  } catch (e) {
    await env.CRM_DB.prepare("UPDATE crm_payments SET qbo_error = ? WHERE id = ?").bind(String(e.message || e).slice(0, 300), p.id).run();
    await log(env, "payment", p.job_id, false, `Payment $${r2(p.amount).toFixed(2)}: ${e.message || e}`);
    throw e;
  }
}

async function deleteQboPayment(env, p) {
  try {
    const cur = (await qbo(env, "GET", `payment/${p.qbo_id}`)).Payment;
    await qbo(env, "POST", "payment?operation=delete", { Id: cur.Id, SyncToken: cur.SyncToken });
    await log(env, "delete", p.job_id, true, `Payment $${r2(p.amount).toFixed(2)} removed from QuickBooks`);
  } catch (e) {
    await log(env, "delete", p.job_id, false, `Couldn't remove the $${r2(p.amount).toFixed(2)} payment from QuickBooks: ${e.message || e}. Delete it there by hand.`);
  }
}

/* ---- automatic hooks, called from crm.js (only when QuickBooks is connected and "Send automatically" is on) */

async function autoOn(env) {
  const t = await qboTokens(env).catch(() => null);
  if (!t || !t.realm_id || !qboKeys(env)) return null;
  const cfg = await qboCfg(env);
  return cfg.auto && cfg.item_id ? cfg : null;
}

export function qboAfterInvoiceSent(env, ctx, jobId) {
  return later(ctx, (async () => {
    const cfg = await autoOn(env); if (!cfg) return;
    const j = await env.CRM_DB.prepare("SELECT invoice_date, qbo_invoice_id FROM crm_jobs WHERE id = ?").bind(jobId).first();
    if (j.qbo_invoice_id || (j.invoice_date || "") >= cfg.start) await syncInvoice(env, jobId);
  })(), "qbo invoice");
}
export function qboAfterItemsChanged(env, ctx, jobId) {
  return later(ctx, (async () => {
    const cfg = await autoOn(env); if (!cfg) return;
    const j = await env.CRM_DB.prepare("SELECT qbo_invoice_id FROM crm_jobs WHERE id = ?").bind(jobId).first();
    if (j && j.qbo_invoice_id) await syncInvoice(env, jobId);
  })(), "qbo invoice update");
}
export function qboAfterPayment(env, ctx, paymentId) {
  return later(ctx, (async () => {
    const cfg = await autoOn(env); if (!cfg) return;
    const p = await env.CRM_DB.prepare("SELECT p.paid_at, j.qbo_invoice_id FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id WHERE p.id = ?").bind(paymentId).first();
    if (p && (p.qbo_invoice_id || p.paid_at >= cfg.start)) await syncPayment(env, paymentId);
  })(), "qbo payment");
}
export function qboAfterPaymentDeleted(env, ctx, p) {
  if (!p.qbo_id) return Promise.resolve();
  return later(ctx, (async () => { if (await qboTokens(env)) await deleteQboPayment(env, p); })(), "qbo payment delete");
}

// "Send to QuickBooks" on a job: invoice plus any payments not sent yet.
export async function qboSyncJob(env, jobId) {
  if (!(await qboSummary(env)).connected) return bad("QuickBooks isn't connected (More → Payments & QuickBooks).", 400);
  try {
    await syncInvoice(env, jobId);
    const pays = (await env.CRM_DB.prepare("SELECT id FROM crm_payments WHERE job_id = ? AND active = 1 AND qbo_id IS NULL").bind(jobId).all()).results;
    for (const p of pays) await syncPayment(env, p.id);
    return json({ ok: true, payments: pays.length });
  } catch (e) { return bad(String(e.message || e), 502); }
}

// Catch-up: everything invoiced since the start date that isn't in QuickBooks yet (button + hourly cron).
export async function qboSyncPending(env, { manual } = {}) {
  const cfg = manual ? await qboCfg(env) : await autoOn(env);
  if (!cfg || !cfg.start) return { skipped: true };
  if (!(await qboTokens(env))) return { skipped: true };
  const out = { invoices: 0, payments: 0, failed: 0 };
  const jobs = (await env.CRM_DB.prepare(
    `SELECT id FROM crm_jobs WHERE active = 1 AND invoice_sent = 1 AND ifnull(total,0) > 0 AND ifnull(invoice_date, '') >= ?
       AND (qbo_invoice_id IS NULL OR abs(ifnull(qbo_synced_total,0) - total) > 0.005) ${manual ? "" : "AND qbo_error IS NULL"} ORDER BY id LIMIT 20`).bind(cfg.start).all()).results;
  for (const j of jobs) { try { await syncInvoice(env, j.id); out.invoices++; } catch { out.failed++; } }
  const pays = (await env.CRM_DB.prepare(
    `SELECT p.id FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id WHERE p.active = 1 AND p.qbo_id IS NULL
       AND (j.qbo_invoice_id IS NOT NULL OR p.paid_at >= ?) ${manual ? "" : "AND p.qbo_error IS NULL"} ORDER BY p.id LIMIT 30`).bind(cfg.start).all()).results;
  for (const p of pays) { try { await syncPayment(env, p.id); out.payments++; } catch { out.failed++; } }
  return out;
}
