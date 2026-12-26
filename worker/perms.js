/**
 * Permissions inside the CRM: bundles (the role) plus per-person switches.
 *
 * A login's role picks the bundle (its default switches). The office can then turn single switches
 * on or off for one person; only the switches that differ from the bundle are stored, in
 * users.access JSON as { perms: { key: true|false } }. Admins always have everything.
 */
export const PERMS = [
  { key: "jobs_all", label: "See all jobs and customers", note: "Off: only the jobs they're booked on, their own dashboard and activity" },
  { key: "jobs_edit", label: "Create and edit jobs", note: "Status, description, contacts, queue and badges, customers, permits" },
  { key: "schedule", label: "Dispatch board and booking", note: "Book, move and cancel visits, pump-outs and dump-truck runs; void truck receipts" },
  { key: "billing", label: "Estimates and invoices", note: "Line items and prices, send estimates and invoices, deposits" },
  { key: "payments", label: "Payments", note: "Record payments, take card payments, payment reminders" },
  { key: "take_card", label: "Take payments on site", note: "Take payment on their jobs: the customer taps a card on the phone or scans a code. They see what's due, not the prices" },
  { key: "texts", label: "Text and email customers", note: "Texts from the job, the texts inbox and job emails" },
  { key: "team", label: "Team reports", note: "Everyone's work and activity, with revenue" },
  { key: "settings", label: "CRM settings", note: "Materials price list, forms, estimate layout, suppliers, staff colours" },
  { key: "assistant", label: "Office AI assistant and agents", note: "The assistant on the dashboard, and the Agents page" },
];
export const PERM_KEYS = PERMS.map((p) => p.key);

const ALL = Object.fromEntries(PERM_KEYS.map((k) => [k, true]));
const NONE = Object.fromEntries(PERM_KEYS.map((k) => [k, false]));
export const BUNDLES = {
  admin: { ...ALL },
  staff: { ...ALL },
  crew: { ...NONE, texts: true },
  driver: { ...NONE, texts: true },
  inspector: { ...NONE },
};

const parse = (raw) => { try { const a = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {}; return a && typeof a === "object" ? a : {}; } catch { return {}; } };

export function permsFor(role, rawAccess) {
  const base = BUNDLES[role] || NONE;
  if (role === "admin") return { ...ALL };
  const over = parse(rawAccess).perms || {};
  const out = {};
  for (const k of PERM_KEYS) out[k] = typeof over[k] === "boolean" ? over[k] : base[k];
  return out;
}

// Keep only the switches that differ from the role's bundle.
export function permOverrides(role, wanted) {
  const base = BUNDLES[role] || NONE, out = {};
  if (role === "admin" || !wanted) return out;
  for (const k of PERM_KEYS) if (typeof wanted[k] === "boolean" && wanted[k] !== base[k]) out[k] = wanted[k];
  return out;
}

// Which switch an office-only CRM route needs (path is under /api/crm). null = not an office route.
export function crmPermFor(path, method) {
  const P = (re, m) => re.test(path) && (!m || m === method);
  if (P(/^\/(assistant|agents)(\/|$)/)) return "assistant";
  if (P(/^\/jobs$/, "GET") || P(/^\/jobs\/next-no$/, "GET")) return "jobs_all";
  if (P(/^\/jobs$/, "POST") || P(/^\/jobs\/\d+$/, "PATCH")) return "jobs_edit";
  if (P(/^\/permit-mail(\/\d+|\/key)?$/)) return "jobs_edit";
  if (P(/^\/permit-scan$/, "POST") || P(/^\/describe$/, "POST")) return "jobs_edit";
  if (P(/^\/jobs\/\d+\/auto-quote$/, "POST")) return "billing";
  if (P(/^\/permit-scan\/estimate$/, "POST")) return "billing";
  if (P(/^\/jobs\/\d+\/(contacts|permit)$/, "POST") || P(/^\/contacts\/\d+$/, "PATCH") || P(/^\/jobs\/\d+\/parcel$/, "PUT")) return "jobs_edit";
  if (P(/^\/property(\/directions)?$/, "GET") || P(/^\/signature$/, "GET")) return "jobs_edit";
  if (P(/^\/jobs\/\d+\/email$/, "POST") || P(/^\/jobs\/\d+\/sms$/, "POST")) return "texts";
  if (P(/^\/texts$/, "GET") || P(/^\/texts\/\d+$/, "PATCH")) return "texts";
  if (P(/^\/jobs\/\d+\/visits$/, "POST") || (P(/^\/visits\/\d+$/) && (method === "PATCH" || method === "DELETE"))) return "schedule";
  if (P(/^\/(schedule|unscheduled|dispatch\/lists)$/, "GET")) return "schedule";
  if (P(/^\/receipts\/\d+\/void$/, "POST") || P(/^\/jobs\/\d+\/sand$/, "PUT")) return "schedule";
  if (P(/^\/invoicing$/, "GET") || P(/^\/jobs\/\d+\/items$/, "POST") || (P(/^\/items\/\d+$/) && (method === "PATCH" || method === "DELETE"))) return "billing";
  if (P(/^\/jobs\/\d+\/(doc|doc\.pdf)$/, "GET") || P(/^\/jobs\/\d+\/(send|send\/draft|send-text)$/, "POST") || P(/^\/jobs\/\d+\/deposit$/, "PUT") || P(/^\/doc-preview$/, "POST")) return "billing";
  if (P(/^\/jobs\/\d+\/pricing$/, "PUT") || P(/^\/jobs\/\d+\/save-template$/, "POST") || P(/^\/estimate-templates(\/(job\/)?\d+)?$/)) return "billing";
  if (P(/^\/crew-rates$/, "PUT")) return "settings";
  if (P(/^\/materials(\/\d+\/photo)?$/, "GET")) return "billing";
  if (P(/^\/jobs\/\d+\/tap(\/(quote|done))?$/) || P(/^\/tap\/token$/, "POST")) return "take_card";
  if (P(/^\/jobs\/\d+\/(payments|paylink|qbo)$/, "POST") || P(/^\/payments\/\d+$/, "DELETE")) return "payments";
  if (P(/^\/collections$/, "GET") || P(/^\/collections\/bulk$/, "PATCH") || P(/^\/customers\/\d+\/collect(\/now)?$/)) return "payments";
  if (P(/^\/customers$/, "GET") || P(/^\/customers\/\d+$/, "GET") || P(/^\/notifications(\/seen)?$/)) return "jobs_all";
  if (P(/^\/customers$/, "POST") || P(/^\/customers\/\d+$/, "PATCH")) return "jobs_edit";
  if (P(/^\/stats\/team$/, "GET") || P(/^\/stats\/staff\/\d+$/, "GET")) return "team";
  if (P(/^\/stats\/work-types$/, "PUT") || P(/^\/suppliers(\/\d+)?$/) && method !== "GET" || P(/^\/receipt-options$/, "PUT")) return "settings";
  if (P(/^\/forms$/, "POST") || P(/^\/forms\/\d+$/, "PATCH") || P(/^\/materials(\/\d+(\/photo)?)?$/) && method !== "GET" || P(/^\/settings$/, "PATCH") || P(/^\/import\/status$/, "GET")) return "settings";
  return null;
}

// The job a job-scoped route works on, so a person without "See all jobs" stays on their own jobs.
export async function jobOfPath(env, path) {
  let m;
  if ((m = path.match(/^\/jobs\/(\d+)(\/|$)/))) return +m[1];
  const one = async (sql, id) => { const r = await env.CRM_DB.prepare(sql).bind(id).first(); return r ? r.job_id : -1; };
  if ((m = path.match(/^\/items\/(\d+)$/))) return one("SELECT job_id FROM crm_job_items WHERE id = ?", +m[1]);
  if ((m = path.match(/^\/payments\/(\d+)$/))) return one("SELECT job_id FROM crm_payments WHERE id = ?", +m[1]);
  if ((m = path.match(/^\/visits\/(\d+)$/))) return one("SELECT job_id FROM crm_visits WHERE id = ?", +m[1]);
  if ((m = path.match(/^\/contacts\/(\d+)$/))) return one("SELECT job_id FROM crm_job_contacts WHERE id = ?", +m[1]);
  return null;
}
