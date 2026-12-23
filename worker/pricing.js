/**
 * Margin pricing on a job's estimate (office with "Estimates and invoices").
 *   PUT /api/crm/jobs/:id/pricing   target gross margin, crew days and daily cost, how labor is charged
 *   PUT /api/crm/crew-rates         daily cost of a 1, 2 and 3 man crew
 * The math is in crm/pricing.js, shared with the app so the preview and the saved prices agree.
 */
import "../crm/pricing.js";
import { json, bad, clean, readJson } from "./permits.js";
const P = globalThis.CrmPricing;
const num = (v) => { if (v === null || v === undefined || String(v).trim() === "") return null; const x = Number(String(v).replace(/[$,%\s]/g, "")); return Number.isFinite(x) ? x : null; };

export function parsePricing(raw) {
  let p = {}; try { p = JSON.parse(raw || "{}") || {}; } catch {}
  return { target: P.okMargin(p.target) ? Number(p.target) : null, labor: Array.isArray(p.labor) ? p.labor : [], labor_mode: p.labor_mode === "spread" ? "spread" : "line" };
}
export function parseRates(raw) {
  let r = {}; try { r = JSON.parse(raw || "{}") || {}; } catch {}
  return { 1: num(r[1]), 2: num(r[2]), 3: num(r[3]) };
}
const itemsOf = (env, jobId) => env.CRM_DB.prepare("SELECT * FROM crm_job_items WHERE job_id = ? AND active = 1 ORDER BY sort, id").bind(jobId).all().then((r) => r.results);
// Signed or invoiced: prices don't move on their own any more.
export const priceLocked = (job) => !!(job.approved_at || job.invoice_sent || job.paid);

// Bring every line that follows a margin up to date. push(item) sends the changed line to ServiceM8.
export async function repriceJob(env, jobId, pricing, push) {
  const items = await itemsOf(env, jobId), ch = P.reprice(items, pricing), warnings = [];
  if (ch.length) await env.CRM_DB.batch(ch.map((c) => env.CRM_DB.prepare("UPDATE crm_job_items SET price = ? WHERE id = ?").bind(c.price, c.id)));
  for (const c of ch) { const w = await push({ ...items.find((i) => i.id === c.id), price: c.price }); if (w) warnings.push(w); }
  return { changed: ch.length, warnings: [...new Set(warnings)] };
}

export function pricingFrom(b, old) {
  const p = { ...old };
  if ("target" in b) {
    const t = num(b.target);
    if (t !== null && !P.okMargin(t)) return { error: `The margin has to be from 0 to ${P.MAX} percent.` };
    p.target = t;
  }
  if (Array.isArray(b.labor)) {
    p.labor = [];
    for (const l of b.labor.slice(0, 6)) {
      const crew = Math.trunc(num(l.crew)), days = num(l.days), rate = num(l.rate);
      if (![1, 2, 3].includes(crew) || !days) continue;
      if (days < 0 || days > 200) return { error: "Crew days have to be from 0 to 200." };
      if (rate === null || rate <= 0 || rate > 50000) return { error: `Enter the daily cost for the ${crew} man crew.` };
      p.labor.push({ crew, days, rate });
    }
  }
  if ("labor_mode" in b) p.labor_mode = b.labor_mode === "spread" ? "spread" : "line";
  return { p };
}

// Lines with no cost of their own take the cost from the materials list.
export const fillCosts = (env, jobId) => env.CRM_DB.prepare(`UPDATE crm_job_items SET cost = (SELECT m.cost FROM crm_materials m WHERE m.id = crm_job_items.material_id)
  WHERE job_id = ? AND active = 1 AND ifnull(cost, 0) = 0 AND no_cost = 0 AND material_id IN (SELECT id FROM crm_materials WHERE cost > 0)`).bind(jobId).run();

// Keep the one labor line in step with the crew days (or take it off when labor is spread or removed).
export async function syncLaborLine(env, jobId, p, { save, remove }) {
  const items = await itemsOf(env, jobId), line = items.find((i) => i.kind === "labor"), cost = P.laborCost(p);
  const want = p.labor_mode === "line" && cost > 0;
  if (!want) { if (line) await remove(line.id); return; }
  if (line) { if (Math.abs((line.cost || 0) - cost) > 0.004) await save(line.id, { cost, qty: 1 }); return; }
  await save(null, { name: "Installation labor", qty: 1, cost, kind: "labor", price: P.priceFor(cost, p.target ?? 0), price_mode: "job" });
}

export async function saveRates(request, env, setSetting) {
  const b = await readJson(request), r = {};
  for (const k of [1, 2, 3]) {
    const v = num(b[k]);
    if (v !== null && (v < 0 || v > 50000)) return bad("Daily crew costs have to be from $0 to $50,000.");
    r[k] = v || null;
  }
  await setSetting(env, "crew_rates", JSON.stringify(r));
  return json({ ok: true, crew_rates: r });
}
