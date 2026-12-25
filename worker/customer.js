/**
 * Customer login (/account): off until an admin switches it on in Service → Settings.
 * No passwords. The customer types their email; if it's on file they get a one-time link (20 minutes). The page answers the
 * same way either way, so it can't be used to find out who is a customer. Sessions last 30 days. Everything is read-only.
 */
import { json, bad, clean, readJson, sameOrigin, randomToken, validEmail, sendMail, mailHtml, mailText } from "./permits.js";
import { ensureToken, COMPANY } from "./crm.js";
import { stripeOn } from "./payments.js";
import { ensureService, cfgOf, all, one, run, nextDue } from "./service.js";
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const COOKIE = "ss_customer", HEX = /^[0-9a-f]{64}$/, r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const DOCS = { permit: "Permit", final: "Final approval", operating_agreement: "Operating permit", maintenance_agreement: "Maintenance agreement", asbuilt: "As-built drawing" };

// Matches the customer's own email or their main contact's email only, never a one-off job contact.
const customersOf = (env, email) => all(env, `SELECT DISTINCT c.id, c.name FROM crm_customers c WHERE c.active = 1 AND (lower(trim(c.email)) = ?1 OR EXISTS (SELECT 1 FROM crm_customer_contacts cc WHERE cc.customer_id = c.id AND cc.active = 1 AND cc.is_primary = 1 AND lower(trim(cc.email)) = ?1)) LIMIT 50`, email);
async function sessionEmail(request, env) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`)); if (!m) return null;
  const s = await one(env, "SELECT email FROM svc_cust_auth WHERE token_hash = ? AND kind = 'session' AND expires_at > ?", await sha(m[1]), Date.now()); return s && s.email;
}
const cookie = (v, age) => `${COOKIE}=${v}; Path=/api/customer; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const withCookie = (r, c) => { const h = new Headers(r.headers); h.set("Set-Cookie", c); return new Response(r.body, { status: r.status, headers: h }); };

async function askLink(request, env, url, ctx) {
  const email = clean((await readJson(request)).email, 200).toLowerCase(), ip = request.headers.get("CF-Connecting-IP") || "?", now = Date.now(); if (!validEmail(email)) return bad("Enter your email address.");
  await run(env, "DELETE FROM svc_cust_auth WHERE expires_at < ?", now - 864e5);
  const n = await one(env, "SELECT SUM(email = ?) e, SUM(ip = ?) i FROM svc_cust_auth WHERE kind IN ('link', 'ask') AND at > ?", email, ip, now - 36e5);
  if ((n.i || 0) >= 12) return bad("Too many tries. Wait an hour, or call us.", 429);
  const known = (n.e || 0) < 4 && (await customersOf(env, email)).length > 0, token = randomToken();
  await run(env, "INSERT INTO svc_cust_auth (token_hash, kind, email, ip, expires_at, at) VALUES (?, ?, ?, ?, ?, ?)", await sha(token), known ? "link" : "ask", email, ip, now + 20 * 60e3, now);
  if (known) { const h = "Sign in to your account", t = ["Use this link to see your invoices, estimates and service history. It works once, for 20 minutes. If you didn't ask for it, you can ignore this email."], b = { href: `${url.origin}/account/#t=${token}`, label: "Sign in" };
    ctx.waitUntil(sendMail(env, { to: email, replyTo: COMPANY.email, subject: "Your Septic Specialists sign-in link", html: mailHtml(h, [], t, b), text: mailText(h, [], t, b) }).then((r) => r.ok || console.log("customer link", r.error))); }
  return json({ ok: true });
}
async function openLink(request, env) {
  const t = String((await readJson(request)).token || ""); if (!HEX.test(t)) return bad("That link isn't valid. Ask for a new one.");
  const h = await sha(t), l = await one(env, "SELECT email FROM svc_cust_auth WHERE token_hash = ? AND kind = 'link' AND expires_at > ?", h, Date.now());
  const d = l && (await run(env, "DELETE FROM svc_cust_auth WHERE token_hash = ? AND kind = 'link'", h)); if (!l || !d.meta.changes) return bad("That link has expired or was already used. Ask for a new one.");
  const s = randomToken(); await run(env, "INSERT INTO svc_cust_auth (token_hash, kind, email, ip, expires_at, at) VALUES (?, 'session', ?, NULL, ?, ?)", await sha(s), l.email, Date.now() + 30 * 864e5, Date.now());
  return withCookie(json({ ok: true }), cookie(s, 30 * 86400));
}
const docsFor = async (env, uuids) => { const out = []; for (let i = 0; i < uuids.length; i += 80) { const u = uuids.slice(i, i + 80); out.push(...(await env.DB.prepare(`SELECT d.id, d.category, d.name, d.r2_key, d.mime, d.created_at, p.address FROM documents d JOIN permits p ON p.id = d.permit_id WHERE d.r2_key IS NOT NULL AND d.category IN (${Object.keys(DOCS).map((k) => `'${k}'`).join(",")}) AND p.sm8_job_uuid IN (${u.map(() => "?").join(",")}) ORDER BY d.id DESC`).bind(...u).all()).results); } return out; };
async function account(env, email, url) {
  const cs = await customersOf(env, email); if (!cs.length) return null; const ids = cs.map((c) => c.id), q = ids.map(() => "?").join(",");
  const jobs = await all(env, `SELECT j.id, j.job_no, j.status, j.site_address, j.sm8_uuid, j.doc_token, j.quote_sent, j.invoice_sent, j.approved_at, j.total, j.amount_paid, j.paid, j.job_date, j.quote_date, j.completion_date, k.name AS cat,
    (SELECT MIN(v.start_at) FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= datetime('now', '-5 hours')) AS next_visit FROM crm_jobs j LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.active = 1 AND j.customer_id IN (${q}) AND (j.status IN ('Work Order', 'Completed') OR (j.status = 'Quote' AND j.quote_sent = 1)) ORDER BY j.id DESC LIMIT 200`, ...ids);
  const out = []; for (const j of jobs) { const inv = !!j.invoice_sent, est = j.status === "Quote", bal = inv ? Math.max(0, r2(j.total - j.amount_paid)) : 0, tok = inv || est ? await ensureToken(env, j) : null;
    out.push({ no: j.job_no, status: j.status, address: j.site_address, what: j.cat, date: j.completion_date || j.quote_date || j.job_date, next_visit: j.next_visit, total: inv || est ? r2(j.total) : null, balance: bal, approved: !!j.approved_at, estimate: est ? `${url.origin}/api/crm/public/doc/${tok}?type=quote` : null, invoice: inv ? `${url.origin}/api/crm/public/doc/${tok}?type=invoice` : null, pay: inv && bal >= 0.5 && stripeOn(env) ? `${url.origin}/api/crm/public/pay/${tok}` : null }); }
  const cfg = await cfgOf(env), sys = (await all(env, `SELECT * FROM svc_systems WHERE active = 1 AND customer_id IN (${q})`, ...ids)).map((s) => ({ address: s.address, type: s.system_type, tank: s.tank_gallons, installed: s.installed_on, pumped: s.last_pumped, due: nextDue(s, cfg.interval) }));
  return { name: cs[0].name, email, jobs: out, systems: sys, docs: (await docsFor(env, jobs.map((j) => j.sm8_uuid).filter(Boolean))).map((d) => ({ id: d.id, kind: DOCS[d.category], address: d.address })) };
}
export async function handleCustomer(request, env, ctx) {
  const url = new URL(request.url), path = url.pathname.replace(/^\/api\/customer/, "") || "/", method = request.method;
  try {
    if (!env.CRM_DB || !env.DB) return bad("Not available right now.", 503); await ensureService(env);
    if (!(await cfgOf(env)).customer_login) return bad(`Online accounts aren't open yet. Please call ${COMPANY.phone}.`, 404);
    if (method !== "GET" && !sameOrigin(request)) return bad("Forbidden", 403);
    if (path === "/link" && method === "POST") return askLink(request, env, url, ctx);
    if (path === "/open" && method === "POST") return openLink(request, env);
    const email = await sessionEmail(request, env); if (!email) return bad("Please sign in.", 401);
    if (path === "/out" && method === "POST") { const m = request.headers.get("Cookie").match(new RegExp(`${COOKIE}=([0-9a-f]{64})`)); await run(env, "DELETE FROM svc_cust_auth WHERE token_hash = ?", await sha(m[1])); return withCookie(json({ ok: true }), cookie("", 0)); }
    if (path === "/me" && method === "GET") { const a = await account(env, email, url); return a ? json(a) : bad("Please sign in.", 401); }
    const m = path.match(/^\/docs\/(\d+)$/);
    if (m && method === "GET") {
      const ids = (await customersOf(env, email)).map((c) => c.id); if (!ids.length) return bad("Please sign in.", 401);
      const u = (await all(env, `SELECT sm8_uuid u FROM crm_jobs WHERE active = 1 AND sm8_uuid IS NOT NULL AND status IN ('Work Order', 'Completed', 'Quote') AND customer_id IN (${ids.map(() => "?").join(",")})`, ...ids)).map((r) => r.u);
      const d = (await docsFor(env, u)).find((x) => x.id === +m[1]), o = d && (await env.DOCS.get(d.r2_key)); if (!o) return bad("Not found.", 404);
      const safe = /^(application\/pdf|image\/(png|jpeg|webp))$/.test(d.mime || ""); return new Response(o.body, { headers: { "Content-Type": safe ? d.mime : "application/octet-stream", "Content-Disposition": safe ? "inline" : "attachment", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    return bad("Not found.", 404);
  } catch (e) { console.log("customer", String((e && e.stack) || e)); return bad("Something went wrong. Please call " + COMPANY.phone + ".", 500); }
}
