/**
 * Service app, office side: job profit, estimate options (good / better / best), renewals and the owner's scoreboard.
 * Routed from worker/service.js, which has already checked the login.
 */
import "../crm/pricing.js";
import { json, bad, clean, nn, readJson, randomToken, esc, sendMail, sameOrigin } from "./permits.js";
import { nyToday, addDays } from "./staff.js";
import { jobTotals, saveItem, deleteItem, systemNote, getSetting, COMPANY } from "./crm.js";
import { Stop, all, one, run, intOrNull, numOrNull, okDate, pageOf, cfgOf, isJea } from "./service.js";
const P = globalThis.CrmPricing;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const usd = (n) => "$" + r2(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const parse = (s, d) => { try { return JSON.parse(s || "null") ?? d; } catch { return d; } };

/* ================================================================== actual profit per job */

const SAND = /\b(sand|fill|dirt|topsoil|lime ?rock|clay)\b/i, LOADS = /\b(c?u?\.? ?yds?|cyd|yards?|loads?)\b/i;
const COST_KINDS = ["Labor", "Materials", "Equipment", "Dump fee", "Permit", "Subcontractor", "Other"];
// Hours per person per day (overlapping bookings count once), turned into days of the crew rate. Real check-ins are used when there are any.
export function laborDays(visits, now) {
  const by = {}; let booked = 0, real = 0;
  for (const v of visits) {
    const t = (s) => Date.parse(String(s).replace(" ", "T") + "Z"); let a = t(v.start_at), b = t(v.end_at);
    if (v.checked_in_at && v.checked_out_at && t(v.checked_out_at) > t(v.checked_in_at)) { b = a + (t(v.checked_out_at) - t(v.checked_in_at)); real++; }
    else { if (t(v.end_at) > now) continue; booked++; }
    if (!(b > a)) continue;
    (by[`${v.staff_id}|${String(v.start_at).slice(0, 10)}`] ||= []).push([a, b]);
  }
  let days = 0;
  for (const spans of Object.values(by)) { spans.sort((x, y) => x[0] - y[0]); let h = 0, end = 0; for (const [a, b] of spans) { h += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); } days += Math.min(1, h / 36e5 / 8); }
  return { days: Math.round(days * 100) / 100, booked, real };
}
function profitOf(D, j) {
  const p = parse(j.pricing, {}), items = D.items.get(j.id) || [], s = P.summary(items, p), missing = items.filter((i) => P.missing(i)).length;
  const L = laborDays(D.visits.get(j.id) || [], D.now), rate = D.rate, rec = D.receipts.get(j.id) || 0, extra = D.costs.get(j.id) || [], ex = (k) => extra.filter((c) => c.kind === k).reduce((t, c) => t + c.amount, 0);
  const laborTyped = ex("Labor"), labor = laborTyped || L.days * rate;
  // Sand: the truck receipts replace the estimate's sand lines once there are any.
  const mats = items.filter((i) => i.kind !== "labor" && !(rec && SAND.test(i.name) && LOADS.test(i.name))).reduce((t, i) => t + i.qty * (i.no_cost ? 0 : Number(i.cost) || 0), 0);
  const sand = rec * D.cfg.sand_load, dump = ex("Dump fee") || (D.fees.get(j.id) || 0), other = COST_KINDS.filter((k) => !["Labor", "Dump fee"].includes(k)).reduce((t, k) => t + ex(k), 0);
  const revenue = items.length ? s.sell : r2(j.total), cost = r2(labor + mats + sand + dump + other), profit = r2(revenue - cost), warn = [];
  if (!items.length) warn.push("No line items, so material costs aren't known"); else if (missing) warn.push(`${missing} line${missing === 1 ? " has" : "s have"} no cost`);
  if (!labor) warn.push("No labor recorded"); else if (!laborTyped && L.booked) warn.push("Labor is from booked times, not check-ins");
  return { id: j.id, job_no: j.job_no, customer: j.customer, address: j.site_address, cat: j.cat, done: j.completion_date, revenue, est_cost: s.cost, est_profit: s.profit, est_margin: s.margin,
    parts: { labor: r2(labor), materials: r2(mats), sand: r2(sand), dump: r2(dump), other: r2(other) }, labor_days: L.days, sand_loads: rec, cost, profit, margin: revenue > 0 ? r2(100 * profit / revenue) : null, warn, solid: !missing && items.length > 0 && labor > 0 };
}
async function loadProfit(env, where, ...b) {
  const J = `SELECT j.id FROM crm_jobs j WHERE ${where}`, cfg = await cfgOf(env), rates = parse(await getSetting(env, "crew_rates"), {});
  const map = (rows, f) => { const m = new Map(); for (const r of rows) (m.get(r.job_id) || m.set(r.job_id, []).get(r.job_id)).push(f ? f(r) : r); return m; };
  const jobs = await all(env, `SELECT j.id, j.job_no, j.total, j.pricing, j.site_address, j.completion_date, j.status, c.name AS customer, k.name AS cat FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.id IN (${J}) ORDER BY j.completion_date DESC, j.id DESC`, ...b);
  const items = map(await all(env, `SELECT job_id, id, name, qty, price, cost, no_cost, kind, price_mode FROM crm_job_items WHERE active = 1 AND job_id IN (${J})`, ...b));
  const visits = map(await all(env, `SELECT job_id, staff_id, start_at, end_at, checked_in_at, checked_out_at FROM crm_visits WHERE active = 1 AND staff_id IS NOT NULL AND job_id IN (${J})`, ...b));
  const costs = map(await all(env, `SELECT * FROM svc_costs WHERE job_id IN (${J}) ORDER BY id`, ...b));
  const receipts = new Map((await all(env, `SELECT job_id, SUM(ifnull(loads, 0)) n FROM crm_receipts WHERE kind = 'pit' AND voided_at IS NULL AND job_id IN (${J}) GROUP BY job_id`, ...b)).map((r) => [r.job_id, r.n]));
  // Dump fee: the job's share (by gallons) of its load's fee. JEA charges a full truck every time, so a part load splits the whole fee.
  // Not dumped yet: counted as if the truck fills up. Other sites with no fee on the ticket: the fee per 1,000 gallons.
  const guess = (h) => { const jea = cfg.dump_fee_jea, per = cfg.dump_fee_1000 ? cfg.dump_fee_1000 * h.gallons / 1000 : 0;
    if (h.fee !== null && h.total) return h.fee * h.gallons / h.total;
    if (!h.facility) return jea ? jea * h.gallons / Math.max(h.gallons, cfg.truck_gallons) : per;
    return isJea(h.facility) && jea ? jea * h.gallons / h.total : per; };
  const fees = new Map();
  for (const h of await all(env, `SELECT h.job_id, h.gallons, l.fee, l.facility, (SELECT SUM(x.gallons) FROM svc_hauls x WHERE x.load_id = h.load_id AND x.voided IS NULL) AS total FROM svc_hauls h LEFT JOIN svc_loads l ON l.id = h.load_id WHERE h.voided IS NULL AND h.job_id IN (${J})`, ...b))
    fees.set(h.job_id, (fees.get(h.job_id) || 0) + guess(h));
  return { jobs, D: { items, visits, costs, receipts, fees, cfg, rate: Number(rates[1]) || 0, now: Date.parse(new Date().toLocaleString("sv-SE", { timeZone: "America/New_York" }).replace(" ", "T") + "Z") } };
}
async function profitList(env, url) {
  const days = Math.min(730, Math.max(7, intOrNull(url.searchParams.get("days")) || 90)), from = addDays(nyToday(), -days);
  const { jobs, D } = await loadProfit(env, "j.active = 1 AND j.status = 'Completed' AND j.completion_date >= ? AND ifnull(j.total, 0) > 0", from);
  const rows = jobs.map((j) => profitOf(D, j)), good = rows.filter((r) => r.solid), sum = (a, k) => r2(a.reduce((t, r) => t + r[k], 0)), by = {};
  for (const r of good) { const c = (by[r.cat || "No category"] ||= { cat: r.cat || "No category", jobs: 0, revenue: 0, profit: 0 }); c.jobs++; c.revenue += r.revenue; c.profit += r.profit; }
  return { days, crew_rate: D.rate, total: rows.length, solid: good.length, revenue: sum(good, "revenue"), cost: sum(good, "cost"), profit: sum(good, "profit"), by: Object.values(by).map((c) => ({ ...c, revenue: r2(c.revenue), profit: r2(c.profit), margin: c.revenue ? r2(100 * c.profit / c.revenue) : null })).sort((a, b) => b.revenue - a.revenue), jobs: rows.slice(0, 250) };
}
async function profitOne(env, id) {
  const { jobs, D } = await loadProfit(env, "j.id = ?", id); if (!jobs.length) throw new Stop("Job not found.", 404);
  return { job: profitOf(D, jobs[0]), costs: D.costs.get(id) || [], kinds: COST_KINDS, crew_rate: D.rate, sand_rate: D.cfg.sand_load };
}

/* ================================================================== good / better / best */

async function linesFrom(env, b) {
  let lines, labor;
  if (b.template_id) { const t = await one(env, "SELECT * FROM crm_estimate_templates WHERE id = ? AND active = 1", intOrNull(b.template_id)); if (!t) throw new Stop("That template is gone."); lines = parse(t.lines, []); labor = parse(t.labor, {}); }
  else { const j = await one(env, "SELECT id, pricing FROM crm_jobs WHERE job_no = ? AND active = 1", intOrNull(b.job_no)); if (!j) throw new Stop(`There's no job #${clean(b.job_no, 12)}.`); lines = await all(env, "SELECT material_id, name, qty, price, cost, price_mode, margin, no_cost, tax_rate_id, kind FROM crm_job_items WHERE job_id = ? AND active = 1 AND qty > 0 ORDER BY sort, id", j.id); labor = lines.some((l) => l.kind === "labor") ? {} : parse(j.pricing, {}); }
  const mats = new Map((await all(env, "SELECT id, name, price, cost, tax_rate_id FROM crm_materials")).map((m) => [m.id, m])), rates = parse(await getSetting(env, "crew_rates"), {});
  const out = lines.map((l) => { const m = mats.get(l.material_id); return { material_id: m ? m.id : null, name: l.name || (m && m.name) || "", qty: Number(l.qty) || 1, price: l.price ?? (m && m.price > 0 ? m.price : null), cost: l.no_cost ? null : (m && m.cost > 0 ? m.cost : l.cost) ?? null, tax_rate_id: l.tax_rate_id ?? (m ? m.tax_rate_id : null) ?? null, no_cost: l.no_cost ? 1 : 0, kind: l.kind === "labor" ? "labor" : undefined }; });
  if (Array.isArray(labor.labor) && labor.labor.length && labor.labor_mode !== "spread") { const c = P.laborCost({ labor: labor.labor.map((x) => ({ ...x, rate: x.rate || rates[x.crew] })) }); if (c > 0) out.push({ material_id: null, name: "Installation labor", qty: 1, cost: c, price: P.priceFor(c, labor.target ?? 0), tax_rate_id: null, no_cost: 0, kind: "labor" }); }
  if (!out.length) throw new Stop("There are no lines to copy from there."); const no = out.find((l) => l.price === null); if (no) throw new Stop(`"${no.name.slice(0, 60)}" has no price. Set it in the price list first.`);
  return out;
}
async function saveOptions(env, C, b) {
  const job = await one(env, "SELECT id, job_no, status, approved_at FROM crm_jobs WHERE id = ? AND active = 1", intOrNull(b.job_id)); if (!job) throw new Stop("Job not found.", 404);
  if (job.status !== "Quote" || job.approved_at) throw new Stop("Options are for estimates the customer hasn't approved yet.");
  const list = Array.isArray(b.options) ? b.options.slice(0, 3) : []; if (list.length < 2) throw new Stop("Add at least two options.");
  const tax = new Map((await all(env, "SELECT id, rate FROM crm_tax_rates")).map((t) => [t.id, Number(t.rate) || 0])), out = [];
  for (const o of list) { const name = clean(o.name, 80); if (!name) throw new Stop("Give every option a name."); const lines = await linesFrom(env, o); out.push({ name, points: clean(o.points, 1200).split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 8), lines, total: r2(lines.reduce((t, l) => t + l.qty * l.price * (1 + (tax.get(l.tax_rate_id) || 0) / 100), 0)) }); }
  await run(env, "UPDATE svc_options SET status = 'replaced' WHERE job_id = ? AND status IN ('open', 'chosen')", job.id);
  const token = randomToken(); await run(env, "INSERT INTO svc_options (job_id, token, intro, options, by_name) VALUES (?, ?, ?, ?, ?)", job.id, token, nn(b.intro, 800), JSON.stringify(out), C.user.name);
  return { ok: true, token };
}
async function optionsPage(request, env, token, url) {
  const o = await one(env, "SELECT o.*, j.job_no, j.site_address, j.status AS js, j.approved_at FROM svc_options o JOIN crm_jobs j ON j.id = o.job_id AND j.active = 1 WHERE o.token = ? AND o.status <> 'replaced'", token);
  if (!o) return pageOf("Options", `<h1>This link has expired</h1><p>Please call ${COMPANY.phone}.</p>`, 404);
  const list = parse(o.options, []); let msg = "";
  const closed = o.js !== "Quote" || o.approved_at || o.applied_at;
  if (request.method === "POST") {
    const f = await request.formData().catch(() => null), i = intOrNull(f && f.get("pick")), name = clean(f && f.get("name"), 100);
    if (closed) msg = "This estimate has already moved ahead, so the choice can't be changed here. Please call us.";
    else if (!list[i] || !name) msg = "Pick an option and type your name.";
    else {
      await run(env, "UPDATE svc_options SET status = 'chosen', chosen = ?, chosen_name = ?, chosen_at = datetime('now') WHERE id = ?", i, name, o.id); o.chosen = i; o.status = "chosen";
      await systemNote(env, o.job_id, { name }, `Customer picked an option online: ${list[i].name} (${usd(list[i].total)})`).catch(() => {});
      await sendMail(env, { to: COMPANY.email, subject: `Option picked on job #${o.job_no}: ${list[i].name}`, text: `${name} picked "${list[i].name}" (${usd(list[i].total)}) for ${o.site_address || ""}.\nPut it on the estimate: ${url.origin}/service/#/options`, html: `<p><b>${esc(name)}</b> picked <b>${esc(list[i].name)}</b> (${usd(list[i].total)}) for ${esc(o.site_address || "")}.</p><p><a href="${url.origin}/service/#/options">Put it on the estimate</a></p>` }).catch(() => {});
    }
  }
  return pageOf("Your options", `<h1>Your options${o.site_address ? " for " + esc(o.site_address.split(",")[0]) : ""}</h1>${o.intro ? `<p>${esc(o.intro).replace(/\n/g, "<br>")}</p>` : ""}${msg ? `<p role="alert"><b>${esc(msg)}</b></p>` : ""}
    ${o.status === "chosen" ? `<p><b>Thank you. You picked ${esc(list[o.chosen].name)}.</b> We'll send the final estimate for you to approve and sign.</p>` : ""}
    ${list.map((x, i) => `<div class="o ${o.chosen === i ? "on" : ""}"><h2>${esc(x.name)}</h2><div class="p">${usd(x.total)}</div>${x.points.length ? `<ul>${x.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
      ${closed || o.status === "chosen" ? "" : `<form method="post"><input type="hidden" name="pick" value="${i}"><label>Your name<input name="name" required maxlength="100" autocomplete="name"></label><button>Choose ${esc(x.name)}</button></form>`}</div>`).join("")}
    <p class="m">Choosing an option isn't a contract and nothing is charged. Prices include tax where it applies. Financing is available for qualified homeowners: <a href="/financing">see how it works</a>. Questions? Call ${COMPANY.phone}.</p>`);
}
async function applyOption(env, C, id, ctx) {
  const o = await one(env, "SELECT o.*, j.status AS js, j.approved_at, j.invoice_sent FROM svc_options o JOIN crm_jobs j ON j.id = o.job_id WHERE o.id = ?", id);
  if (!o || o.status !== "chosen") throw new Stop("The customer hasn't picked one yet.", 409); if (o.applied_at) throw new Stop("It's already on the estimate.", 409);
  if (o.js !== "Quote" || o.approved_at || o.invoice_sent) throw new Stop("That estimate is already approved or invoiced, so its lines weren't changed.", 409);
  const c = await run(env, "UPDATE svc_options SET applied_at = datetime('now') WHERE id = ? AND applied_at IS NULL", id); if (!c.meta.changes) throw new Stop("It's already on the estimate.", 409);
  const pick = parse(o.options, [])[o.chosen], old = await all(env, "SELECT id FROM crm_job_items WHERE job_id = ? AND active = 1", o.job_id), warn = [];
  // The new lines go on first: if one fails, the old estimate is still there.
  for (const l of pick.lines) { const r = await saveItem(new Request("https://x", { method: "POST", body: JSON.stringify({ ...l, price_mode: "manual" }) }), env, C.user, null, o.job_id, ctx, { reprice: false }), d = await r.json(); if (!r.ok) { await run(env, "UPDATE svc_options SET applied_at = NULL WHERE id = ?", id); throw new Stop(`Stopped at "${l.name.slice(0, 50)}": ${d.error} Check the job's lines before trying again.`, 409); } warn.push(...(d.warnings || [])); }
  for (const i of old) { const d = await (await deleteItem(env, C.user, i.id, ctx, { reprice: false })).json(); warn.push(...(d.warnings || [])); }
  await systemNote(env, o.job_id, C.user, `Estimate set to the option the customer picked: ${pick.name}`);
  return { ok: true, job_id: o.job_id, warnings: [...new Set(warn)] };
}

/* ================================================================== renewals */

export async function expiring(env, everything) {
  const today = nyToday(), out = [];
  for (const x of await all(env, "SELECT * FROM svc_expirations WHERE active = 1")) if (everything || x.expires_on <= addDays(today, x.remind_days)) out.push({ ...x, src: "list" });
  for (const k of await all(env, "SELECT k.op_permit_no, k.op_permit_expires, s.id AS sid, s.address FROM svc_contracts k JOIN svc_systems s ON s.id = k.system_id WHERE k.status = 'active' AND k.op_permit_expires IS NOT NULL")) if (everything || k.op_permit_expires <= addDays(today, 60)) out.push({ name: `ATU operating permit${k.op_permit_no ? " " + k.op_permit_no : ""}`, holder: k.address, expires_on: k.op_permit_expires, src: "atu", sid: k.sid });
  try { for (const t of (await env.DB.prepare("SELECT t.name, MAX(t.expires_on) e, u.name AS who FROM staff_training t JOIN users u ON u.id = t.user_id AND u.active = 1 WHERE t.expires_on IS NOT NULL GROUP BY t.user_id, t.name").all()).results) if (everything || t.e <= addDays(today, 45)) out.push({ name: t.name + " training", holder: t.who, expires_on: t.e, src: "training" }); } catch (e) { console.log("training expiry", String(e)); }
  return out.sort((a, b) => a.expires_on.localeCompare(b.expires_on));
}
async function saveExp(env, id, b) {
  const v = [clean(b.name, 120), nn(b.kind, 60), nn(b.holder, 120), nn(b.number, 80), clean(b.expires_on, 10), intOrNull(b.remind_days) ?? 45, nn(b.notes, 500)];
  if (!v[0]) throw new Stop("Enter what it is."); if (!okDate(v[4])) throw new Stop("Enter the date it expires."); if (v[5] < 1 || v[5] > 365) throw new Stop("Days ahead has to be from 1 to 365.");
  if (id) await run(env, "UPDATE svc_expirations SET name=?, kind=?, holder=?, number=?, expires_on=?, remind_days=?, notes=? WHERE id = ?", ...v, id);
  else await run(env, "INSERT INTO svc_expirations (name, kind, holder, number, expires_on, remind_days, notes) VALUES (?, ?, ?, ?, ?, ?, ?)", ...v);
  return { ok: true };
}

/* ================================================================== scoreboard (admins) */

async function scoreboard(env, url) {
  const days = [30, 90, 365].includes(+url.searchParams.get("days")) ? +url.searchParams.get("days") : 30, to = nyToday(), from = addDays(to, 1 - days), pf = addDays(from, -days), pt = addDays(from, -1);
  const span = async (a, b) => {
    const d = `BETWEEN '${a}' AND '${b}'`, s = await one(env, `SELECT
      (SELECT SUM(amount) FROM crm_payments WHERE active = 1 AND substr(paid_at, 1, 10) ${d}) AS collected,
      (SELECT SUM(total) FROM crm_jobs WHERE active = 1 AND status IN ('Work Order', 'Completed') AND substr(COALESCE(work_order_date, completion_date, job_date), 1, 10) ${d}) AS sold,
      (SELECT COUNT(*) FROM crm_jobs WHERE active = 1 AND status IN ('Work Order', 'Completed') AND substr(COALESCE(work_order_date, completion_date, job_date), 1, 10) ${d}) AS sold_n,
      (SELECT SUM(total) FROM crm_jobs WHERE active = 1 AND status = 'Completed' AND substr(completion_date, 1, 10) ${d}) AS finished,
      (SELECT COUNT(*) FROM crm_jobs WHERE active = 1 AND status = 'Completed' AND substr(completion_date, 1, 10) ${d}) AS finished_n,
      (SELECT COUNT(*) FROM crm_jobs WHERE active = 1 AND quote_sent = 1 AND substr(quote_date, 1, 10) ${d}) AS quotes,
      (SELECT COUNT(*) FROM crm_jobs WHERE active = 1 AND quote_sent = 1 AND status IN ('Work Order', 'Completed') AND substr(quote_date, 1, 10) ${d}) AS won,
      (SELECT COUNT(*) FROM crm_jobs WHERE active = 1 AND quote_sent = 1 AND status = 'Unsuccessful' AND substr(quote_date, 1, 10) ${d}) AS lost`);
    return { collected: r2(s.collected), sold: r2(s.sold), sold_n: s.sold_n, finished: r2(s.finished), finished_n: s.finished_n, quotes: s.quotes, won: s.won, lost: s.lost, close: s.quotes ? Math.round(100 * s.won / s.quotes) : null, average: s.finished_n ? r2(s.finished / s.finished_n) : null };
  };
  const owed = await one(env, `SELECT SUM(b) t, COUNT(*) n, SUM(CASE WHEN d < ? THEN b ELSE 0 END) old FROM (SELECT total - ifnull(amount_paid, 0) b, substr(COALESCE(invoice_date, completion_date, job_date), 1, 10) d FROM crm_jobs WHERE active = 1 AND paid = 0 AND invoice_sent = 1 AND status <> 'Unsuccessful') WHERE b > 0.5`, addDays(to, -30));
  const wait = await one(env, "SELECT COUNT(*) n, SUM(total) t FROM crm_jobs WHERE active = 1 AND status = 'Quote' AND quote_sent = 1 AND approved_at IS NULL AND quote_date >= ?", addDays(to, -90));
  const cats = await all(env, `SELECT ifnull(k.name, 'No category') cat, COUNT(*) n, SUM(j.total) t FROM crm_jobs j LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.active = 1 AND j.status = 'Completed' AND substr(j.completion_date, 1, 10) BETWEEN ? AND ? GROUP BY 1 ORDER BY t DESC`, from, to);
  const [now, before] = await Promise.all([span(from, to), span(pf, pt)]);
  return { days, from, to, now, before, owed: { total: r2(owed.t), n: owed.n, old: r2(owed.old) }, waiting: { n: wait.n, total: r2(wait.t) }, cats: cats.map((c) => ({ ...c, t: r2(c.t) })) };
}

/* ================================================================== routes */

export async function handleBusiness(request, env, C, path, method, url, ctx, need) {
  let m;
  try {
    if ((m = path.match(/^\/public\/options\/([0-9a-f]{64})$/)) && (method === "GET" || method === "POST")) return await optionsPage(request, env, m[1], url);
    if (!C) return bad("Not found.", 404);
    if (path === "/profit" && method === "GET") { need("jobs_all", "billing"); return json(await profitList(env, url)); }
    if ((m = path.match(/^\/profit\/(\d+)$/)) && method === "GET") { need("jobs_all", "billing"); return json(await profitOne(env, +m[1])); }
    if ((m = path.match(/^\/profit\/(\d+)\/costs$/)) && method === "POST") {
      need("jobs_all", "billing"); const b = await readJson(request), a = numOrNull(b.amount);
      if (!COST_KINDS.includes(b.kind)) throw new Stop("Pick what kind of cost it is."); if (a === null || a <= 0 || a > 1e6) throw new Stop("Enter the amount."); if (!(await one(env, "SELECT 1 x FROM crm_jobs WHERE id = ?", +m[1]))) throw new Stop("Job not found.", 404);
      await run(env, "INSERT INTO svc_costs (job_id, kind, amount, note, by_name) VALUES (?, ?, ?, ?, ?)", +m[1], b.kind, r2(a), nn(b.note, 200), C.user.name); return json({ ok: true });
    }
    if ((m = path.match(/^\/costs\/(\d+)$/)) && method === "DELETE") { need("jobs_all", "billing"); await run(env, "DELETE FROM svc_costs WHERE id = ?", +m[1]); return json({ ok: true }); }
    if (path === "/options" && method === "GET") { need("jobs_all", "billing"); return json({ sets: (await all(env, "SELECT o.*, j.job_no, j.site_address, c.name AS customer, c.email FROM svc_options o JOIN crm_jobs j ON j.id = o.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE o.status <> 'replaced' ORDER BY o.id DESC LIMIT 60")).map((o) => ({ ...o, options: parse(o.options, []).map((x) => ({ name: x.name, total: x.total })) })), templates: await all(env, "SELECT id, name FROM crm_estimate_templates WHERE active = 1 ORDER BY name"), quotes: await all(env, "SELECT j.id, j.job_no, j.site_address, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.active = 1 AND j.status = 'Quote' AND j.approved_at IS NULL ORDER BY j.id DESC LIMIT 200") }); }
    if (path === "/options" && method === "POST") { need("jobs_all", "billing"); return json(await saveOptions(env, C, await readJson(request))); }
    if ((m = path.match(/^\/options\/(\d+)\/apply$/)) && method === "POST") { need("jobs_all", "billing"); return json(await applyOption(env, C, +m[1], ctx)); }
    if (path === "/renewals" && method === "GET") { need("jobs_all"); return json({ today: nyToday(), items: await expiring(env, true) }); }
    if (path === "/renewals" && method === "POST") { need("jobs_all"); return json(await saveExp(env, null, await readJson(request))); }
    if ((m = path.match(/^\/renewals\/(\d+)$/))) { need("jobs_all"); if (method === "PATCH") return json(await saveExp(env, +m[1], await readJson(request))); if (method === "DELETE") { await run(env, "UPDATE svc_expirations SET active = 0 WHERE id = ?", +m[1]); return json({ ok: true }); } }
    if (path === "/scoreboard" && method === "GET") { if (C.user.role !== "admin") throw new Stop("The scoreboard is for the owners.", 403); return json(await scoreboard(env, url)); }
    if (path === "/calls" && method === "GET") { need("jobs_all"); return json({ calls: await all(env, "SELECT * FROM svc_calls ORDER BY at DESC LIMIT 60"), number: env.TWILIO_FROM || null, url: `${url.origin}/api/service/public/phone/voice` }); }
    return bad("Not found.", 404);
  } catch (e) { if (e instanceof Stop) return bad(e.message, e.code); throw e; }
}
