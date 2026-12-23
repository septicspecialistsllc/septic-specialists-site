/**
 * Estimate templates (office with "Estimates and invoices").
 *   GET    /api/crm/estimate-templates        the list, with today's price and cost filled in from Materials
 *   GET    /api/crm/estimate-templates/job/N  the lines of a past job, by job number, in the same shape
 *   POST   /api/crm/jobs/:id/save-template    save this job's lines (and crew days) under a name
 *   PATCH  /api/crm/estimate-templates/:id    rename
 *   DELETE /api/crm/estimate-templates/:id    remove
 * The app adds the picked lines to the job through the normal line route.
 */
import { json, bad, clean, readJson } from "./permits.js";
import { parsePricing } from "./pricing.js";
const parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };

// Today's cost comes from Materials; a price saved with the line is kept.
const fill = (by) => (l) => {
  const m = by.get(l.material_id);
  return { ...l, material_id: m ? m.id : null, name: l.name || (m && m.name) || "", price: l.price ?? (m && m.price > 0 ? m.price : null), cost: l.no_cost ? null : m && m.cost > 0 ? m.cost : l.cost || null, tax_rate_id: l.tax_rate_id ?? (m ? m.tax_rate_id : null) };
};
const materials = (D) => D.prepare("SELECT id, name, price, cost, tax_rate_id FROM crm_materials");
const line = (i) => ({ material_id: i.material_id, name: i.name, qty: i.qty, price: i.price, cost: i.cost, price_mode: i.price_mode, margin: i.margin, no_cost: i.no_cost ? 1 : 0, tax_rate_id: i.tax_rate_id });
const crew = (raw) => { const p = parsePricing(raw); return { target: p.target, labor_mode: p.labor_mode, labor: p.labor.map((l) => ({ crew: l.crew, days: l.days })) }; };

export async function jobLines(env, no) {
  const D = env.CRM_DB, job = await D.prepare("SELECT id, pricing FROM crm_jobs WHERE job_no = ? AND active = 1").bind(no).first();
  if (!job) return bad(`No job #${no} found.`, 404);
  const [it, mats] = await Promise.all([
    D.prepare("SELECT * FROM crm_job_items WHERE job_id = ? AND active = 1 AND qty > 0 AND ifnull(kind, '') <> 'labor' AND name NOT LIKE 'Partial invoice%' AND name NOT LIKE 'Credit Card%' ORDER BY sort, id").bind(job.id).all(), materials(D).all()]);
  if (!it.results.length) return bad(`Job #${no} has no lines to copy.`, 404);
  return json({ name: `Job #${no}`, ...crew(job.pricing), lines: it.results.map(line).map(fill(new Map(mats.results.map((m) => [m.id, m])))) });
}

export async function listTemplates(env) {
  const D = env.CRM_DB;
  const [rows, mats] = await Promise.all([
    D.prepare("SELECT id, name, lines, labor, source FROM crm_estimate_templates WHERE active = 1 ORDER BY name COLLATE NOCASE").all(),
    materials(D).all(),
  ]);
  const by = new Map(mats.results.map((m) => [m.id, m]));
  return json({ templates: rows.results.map((t) => ({ id: t.id, name: t.name, source: t.source, ...parse(t.labor, {}),
    lines: parse(t.lines, []).map(fill(by)) })) });
}

export async function saveTemplate(request, env, user, jobId) {
  const b = await readJson(request), name = clean(b.name, 120), D = env.CRM_DB;
  if (!name) return bad("Give the template a name.");
  const job = await D.prepare("SELECT job_no, pricing FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const items = (await D.prepare("SELECT * FROM crm_job_items WHERE job_id = ? AND active = 1 AND ifnull(kind, '') <> 'labor' ORDER BY sort, id").bind(jobId).all()).results;
  if (!items.length) return bad("Add some lines first.");
  const lines = JSON.stringify(items.map(line)), labor = JSON.stringify(crew(job.pricing));
  const same = await D.prepare("SELECT id FROM crm_estimate_templates WHERE active = 1 AND lower(name) = lower(?)").bind(name).first();
  if (same && !b.replace) return bad("There's already a template with that name.", 409);
  if (same) await D.prepare("UPDATE crm_estimate_templates SET lines = ?, labor = ?, source = ?, created_by = ?, updated_at = datetime('now') WHERE id = ?").bind(lines, labor, `Job #${job.job_no}`, user.name, same.id).run();
  else await D.prepare("INSERT INTO crm_estimate_templates (name, lines, labor, source, created_by) VALUES (?, ?, ?, ?, ?)").bind(name, lines, labor, `Job #${job.job_no}`, user.name).run();
  return json({ ok: true });
}

export async function editTemplate(request, env, id) {
  if (request.method === "DELETE") { await env.CRM_DB.prepare("UPDATE crm_estimate_templates SET active = 0, updated_at = datetime('now') WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  const name = clean((await readJson(request)).name, 120);
  if (!name) return bad("Give the template a name.");
  await env.CRM_DB.prepare("UPDATE crm_estimate_templates SET name = ?, updated_at = datetime('now') WHERE id = ?").bind(name, id).run();
  return json({ ok: true });
}
