/**
 * Take payment on site: Tap to Pay in the Septic Team phone app (Stripe Terminal), and a QR code for every other phone.
 *
 *   GET  /api/crm/jobs/:id/tap          what's due, whether taps are on, and the customer's pay link (for the QR code)
 *   POST /api/crm/jobs/:id/tap          start: one Stripe PaymentIntent per job at a time (reused after a decline, never doubled)
 *   POST /api/crm/jobs/:id/tap/quote    after the card is tapped: the credit card fee for that card, worked out here
 *   POST /api/crm/jobs/:id/tap/done     asks Stripe what really happened and records it (the webhook does the same if the phone drops off)
 *   POST /api/crm/tap/token             connection token for the phone's Stripe library
 *   PUT  /api/crm/tap/settings          admin: off | test | live, and the fee
 *
 * Who: the "Take payments on site" switch (Staff → Access). Without "See all jobs", only on jobs they're booked on. They see what's due, not the prices.
 * Test mode uses STRIPE_TEST_SECRET_KEY and is never recorded on the job, in ServiceM8 or in QuickBooks. Live uses STRIPE_SECRET_KEY,
 * which needs Terminal: Write (a restricted key) as well as PaymentIntents: Write.
 */
import { json, bad, clean, readJson } from "./permits.js";
import { getSetting, setSetting, nyNowString, recordPayment, docData, COMPANY, dueNow, ensureToken } from "./crm.js";
import { stripe, stripeOn, surchargeCfg, officeAlert, SURCHARGE_VERSION } from "./payments.js";

const V = { get version() { return SURCHARGE_VERSION; } }; // read when used: these modules import each other
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const usd = (c) => "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DEAD = ["canceled", "succeeded"];

let ready = null;
const ensure = (env) => (ready ||= env.CRM_DB.batch([
  env.CRM_DB.prepare(`CREATE TABLE IF NOT EXISTS crm_tap (
    pi TEXT PRIMARY KEY, job_id INTEGER NOT NULL, amount INTEGER NOT NULL, mode TEXT NOT NULL, simulated INTEGER NOT NULL DEFAULT 0, deposit INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open', recorded INTEGER NOT NULL DEFAULT 0, by_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`),
  env.CRM_DB.prepare("CREATE INDEX IF NOT EXISTS crm_tap_job ON crm_tap(job_id, status)"),
]).catch((e) => { ready = null; throw e; }));

/* ---------- settings ---------- */
async function cfgOf(env) {
  const s = await getSetting(env, "tap_cfg").catch(() => null);
  const sc = await surchargeCfg(env);
  // In person costs less than online, and a card fee can't be more than the card costs you, so it has its own percent.
  const c = { mode: "off", fee: sc.enabled, pct: Math.min(2.7, sc.pct || 2.7), ...(s ? JSON.parse(s) : {}) };
  if (!["off", "test", "live"].includes(c.mode)) c.mode = "off";
  return c;
}
const isTest = (k) => /^(sk|rk)_test_/.test(String(k || ""));
const keyFor = (env, mode) => (mode === "test" ? (isTest(env.STRIPE_TEST_SECRET_KEY) ? env.STRIPE_TEST_SECRET_KEY : null) : mode === "live" ? (isTest(env.STRIPE_SECRET_KEY) ? null : env.STRIPE_SECRET_KEY || null) : null);
const as = (env, mode) => ({ STRIPE_API_BASE: env.STRIPE_API_BASE, STRIPE_SECRET_KEY: keyFor(env, mode) });

export async function tapSetup(env) {
  const c = await cfgOf(env);
  return { ...c, live_key: !!keyFor(env, "live"), test_key: !!keyFor(env, "test") };
}
export async function saveTap(request, env) {
  const b = (await readJson(request)) || {}, c = await cfgOf(env);
  if ("mode" in b) {
    if (!["off", "test", "live"].includes(b.mode)) return bad("Pick off, test or live.");
    if (b.mode !== "off" && !keyFor(env, b.mode)) return bad(b.mode === "test" ? "Add your Stripe test key (sk_test_… or rk_test_…) in Cloudflare as STRIPE_TEST_SECRET_KEY first." : "Stripe isn't connected with a live key yet.");
    c.mode = b.mode;
  }
  if ("fee" in b) c.fee = !!b.fee;
  if ("pct" in b) { const p = Number(b.pct); if (!(p > 0 && p <= 3)) return bad("The fee must be more than 0% and no more than 3%."); c.pct = Math.round(p * 100) / 100; }
  if (c.mode !== "off") { try { await locationId(env, c.mode); } catch (e) { return bad(keyHelp(e)); } } // proves the key can do it before crews find out
  await setSetting(env, "tap_cfg", JSON.stringify(c));
  return json({ ok: true, cfg: await tapSetup(env) });
}
// Stripe problems come back as plain words instead of a crash page.
export const safely = async (fn) => { try { return await fn(); } catch (e) { if (!/^Stripe: /.test(String(e && e.message))) throw e; console.log("tap", String(e)); return bad(keyHelp(e), 502); } };
const keyHelp = (e) => (/permission|does not have the required/i.test(String(e.message)) ? "That Stripe key isn't allowed to take in-person payments. In Stripe → Developers → API keys, edit the key and set Terminal to Write." : String(e.message || e));

// Stripe wants to know where the payment is taken: one "location", the shop, made once per mode.
async function locationId(env, mode) {
  const k = "tap_location_" + mode, had = await getSetting(env, k).catch(() => null);
  if (had) return had;
  const l = await stripe(as(env, mode), "POST", "terminal/locations", { display_name: "Septic Specialists", address: { line1: "2615 Dawin Rd N", city: "Jacksonville", state: "FL", postal_code: "32207", country: "US" } }, V);
  await setSetting(env, k, l.id);
  return l.id;
}

/* ---------- on the job ---------- */
export async function tapInfo(env, jobId, url) {
  const d = await docData(env, jobId), c = await cfgOf(env), due = r2(dueNow(d.totals));
  const token = stripeOn(env) && due >= 0.5 ? await ensureToken(env, d.job) : null;
  return json({ job_no: d.job.job_no, due, balance: r2(Math.max(0, d.totals.balance)), deposit: d.totals.deposit_due >= 0.5, mode: c.mode, fee_pct: c.fee ? c.pct : 0,
    pay_url: token ? `${url.origin}/api/crm/public/pay/${token}` : null });
}

export async function tapToken(env) {
  const c = await cfgOf(env);
  if (c.mode === "off") return bad("Tap to Pay is switched off.", 409);
  const t = await stripe(as(env, c.mode), "POST", "terminal/connection_tokens", {}, V);
  return json({ secret: t.secret, mode: c.mode });
}

const start = (env, pi, row, c, location) => json({ id: pi.id, client_secret: pi.client_secret, amount: row.amount, location, mode: c.mode,
  // 94 characters is the most Stripe shows on the tap screen. The simulated reader can't do fees.
  notice: c.fee && !row.simulated ? `Credit cards add a ${c.pct}% card processing fee. Debit cards have no fee.` : null });

export async function tapStart(request, env, user, jobId, ctx) {
  await ensure(env);
  const b = (await readJson(request)) || {}, c = await cfgOf(env);
  if (c.mode === "off") return bad("Tap to Pay is switched off.", 409);
  if (b.simulated && c.mode !== "test") return bad("This is the test copy of the app. It can only be used in test mode.", 409);
  const S = as(env, c.mode), sim = b.simulated ? 1 : 0;
  // Finish or clear any earlier try on this job first, so nobody is charged twice.
  const open = (await env.CRM_DB.prepare("SELECT * FROM crm_tap WHERE job_id = ? AND mode = ? AND status = 'open' ORDER BY created_at DESC").bind(jobId, c.mode).all()).results;
  let reuse = null;
  for (const o of open) {
    const pi = await stripe(S, "GET", "payment_intents/" + o.pi, null, V);
    if (pi.status === "succeeded") { const r = await settle(env, pi, o, ctx); if (c.mode === "live") return json({ already: true, ...r }); continue; }
    if (pi.status === "processing") return bad("A card payment on this job is still going through. Wait a minute, then open Take payment again.", 409);
    if (pi.status === "canceled") { await mark(env, o.pi, "canceled"); continue; }
    reuse = reuse || { pi, o };
  }
  const d = await docData(env, jobId), full = !!b.full, deposit = !full && d.totals.deposit_due >= 0.5, amount = Math.round(r2(dueNow(d.totals, full)) * 100);
  if (amount < 50) return bad("Nothing is owed on this job.");
  if (Number(b.expected) !== amount) return bad(`The amount due changed to ${usd(amount)}. Close this and open it again.`, 409);
  const location = await locationId(env, c.mode);
  if (reuse && reuse.o.amount === amount && reuse.pi.amount === amount && reuse.o.simulated === sim && reuse.pi.status === "requires_payment_method") {
    await env.CRM_DB.prepare("UPDATE crm_tap SET by_name = ? WHERE pi = ?").bind(user.name, reuse.pi.id).run();
    return start(env, reuse.pi, reuse.o, c, location);
  }
  for (const o of open) { // anything left over that can't be reused
    const pi = await stripe(S, "GET", "payment_intents/" + o.pi, null, V);
    if (DEAD.includes(pi.status)) continue;
    try { await stripe(S, "POST", `payment_intents/${o.pi}/cancel`, {}, V); await mark(env, o.pi, "canceled"); }
    catch (e) { console.log("tap cancel", String(e)); return bad("An earlier card payment on this job isn't finished. Wait a minute and try again.", 409); }
  }
  const pi = await stripe(S, "POST", "payment_intents", {
    amount, currency: "usd", payment_method_types: ["card_present"], capture_method: "automatic",
    description: `${deposit ? "Deposit · " : ""}Job #${d.job.job_no} · ${COMPANY.name}`,
    receipt_email: c.mode === "live" ? d.billing.email || (d.customer && d.customer.email) || undefined : undefined,
    metadata: { job_id: jobId, job_no: d.job.job_no, source: "septic-crm", tap: "1", taken_by: clean(user.name, 80), ...(deposit ? { deposit: "1" } : {}) },
  }, V);
  const row = { amount, simulated: sim };
  await env.CRM_DB.prepare("INSERT INTO crm_tap (pi, job_id, amount, mode, simulated, deposit, by_name) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(pi.id, jobId, amount, c.mode, sim, deposit ? 1 : 0, user.name).run();
  return start(env, pi, row, c, location);
}

const mark = (env, pi, status) => env.CRM_DB.prepare("UPDATE crm_tap SET status = ? WHERE pi = ?").bind(status, pi).run();
async function rowOf(request, env, jobId) {
  await ensure(env);
  const b = (await readJson(request)) || {};
  return env.CRM_DB.prepare("SELECT * FROM crm_tap WHERE pi = ? AND job_id = ?").bind(String(b.id || ""), jobId).first();
}

// The card has been tapped but not charged. Stripe says whether this card may be charged a fee (never debit or prepaid) and the most it can be.
export async function tapQuote(request, env, jobId) {
  const o = await rowOf(request, env, jobId); if (!o) return bad("That payment isn't on this job.", 404);
  const c = await cfgOf(env);
  let fee = 0;
  if (c.fee && !o.simulated) {
    const pi = await stripe(as(env, o.mode), "GET", "payment_intents/" + o.pi, null, V);
    const s = (pi.amount_details && pi.amount_details.surcharge) || {};
    if (s.status === "available") fee = Math.max(0, Math.min(Math.round(o.amount * c.pct / 100), Number(s.maximum_amount) || 0));
  }
  return json({ amount: o.amount, fee, total: o.amount + fee });
}

export async function tapDone(request, env, jobId, ctx) {
  const o = await rowOf(request, env, jobId); if (!o) return bad("That payment isn't on this job.", 404);
  const pi = await stripe(as(env, o.mode), "GET", `payment_intents/${o.pi}?expand[]=latest_charge`, null, V);
  if (pi.status !== "succeeded") return json({ status: pi.status });
  return json(await settle(env, pi, o, ctx));
}

// Webhook: Stripe says a tapped payment went through (covers a phone that lost signal right after the tap).
export async function tapWebhook(env, obj, live, ctx) {
  await ensure(env);
  const o = await env.CRM_DB.prepare("SELECT * FROM crm_tap WHERE pi = ?").bind(obj.id).first();
  if (!o || (o.mode === "live") !== !!live) return;
  await settle(env, await stripe(as(env, o.mode), "GET", `payment_intents/${o.pi}?expand[]=latest_charge`, null, V), o, ctx);
}

async function settle(env, pi, o, ctx) {
  if (typeof pi.latest_charge === "string") pi = await stripe(as(env, o.mode), "GET", `payment_intents/${o.pi}?expand[]=latest_charge`, null, V);
  const charged = Number(pi.amount_received || pi.amount), fee = Number((pi.amount_details && pi.amount_details.surcharge && pi.amount_details.surcharge.amount) || 0);
  const det = (pi.latest_charge && pi.latest_charge.payment_method_details && pi.latest_charge.payment_method_details.card_present) || {};
  const card = `${String(det.brand || "card").replace(/^\w/, (x) => x.toUpperCase())}${det.last4 ? " ••" + det.last4 : ""}`;
  const out = { status: "succeeded", test: o.mode !== "live", charged, fee, card };
  await mark(env, o.pi, "succeeded");
  if (o.mode !== "live" || pi.livemode !== true) return out; // practice payments never reach the job or QuickBooks
  // The phone and the webhook can both get here at once: only one of them records it.
  const claim = await env.CRM_DB.prepare("UPDATE crm_tap SET recorded = 1 WHERE pi = ? AND recorded = 0").bind(o.pi).run();
  if (!claim.meta.changes) return out;
  const amount = r2((charged - fee) / 100);
  let r;
  try {
    r = await recordPayment(env, o.job_id, { amount, method: "Card", paidAt: nyNowString().slice(0, 10), by: o.by_name || "On site", stripeId: o.pi, onsite: true,
      note: `${o.deposit ? "Deposit · " : ""}Tapped on site · ${card}${fee ? ` · plus ${usd(fee)} card fee (total charged ${usd(charged)})` : ""} · ${o.pi}` }, ctx);
    if (r.error) throw new Error(r.error);
  } catch (e) { await env.CRM_DB.prepare("UPDATE crm_tap SET recorded = 0 WHERE pi = ?").bind(o.pi).run(); throw e; }
  if (r.duplicate) return out;
  const job = await env.CRM_DB.prepare("SELECT j.job_no, j.site_address, c.name FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(o.job_id).first();
  const mail = officeAlert(env, `Payment taken on site – job #${job.job_no}`, [["Toward invoice", usd(charged - fee)], ...(fee ? [["Card fee", usd(fee)], ["Total charged", usd(charged)]] : []), ["Card", card], ["Taken by", o.by_name], ["Customer", job.name], ["Address", job.site_address],
    ["Still owed", r.totals.balance > 0.005 ? usd(Math.round(r.totals.balance * 100)) : "Paid in full"]], "Recorded on the job in the CRM automatically.");
  if (ctx && ctx.waitUntil) ctx.waitUntil(mail); else await mail;
  return { ...out, left: r2(Math.max(0, r.totals.balance)) };
}
