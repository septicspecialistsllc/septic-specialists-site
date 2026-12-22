/**
 * Septic Specialists – Permit Progress app back end
 *
 *   /permits/            the app (static files in /permits)
 *   /api/permits/*       this module
 *
 * Bindings (wrangler.jsonc):
 *   DB    D1 database "septic-permits"   (schema: permits-db/schema.sql)
 *   DOCS  R2 bucket "permits" (uploaded documents)
 *
 * Secrets / variables:
 *   PERMITS_SETUP_CODE   one-time code to create the first admin login
 *   RESEND_API_KEY       (already set) sends inspection requests + password resets
 *   PERMITS_EMAIL_FROM   optional, default "Septic Specialists <info@septicspecialistsllc.com>"
 *   PERMITS_NOTIFY_TO    optional, who hears when the inspector records a result (default LEAD_EMAIL_TO)
 */

export const PERMIT_OPTIONS = {
  statuses: ["Not Started", "Applied", "Approved", "In Progress", "Waiting on Final", "Finalized", "Cancelled"],
  stages: ["", "Waiting", "Passed 1st Inspection", "Failed 1st Inspection", "Passed 2nd Inspection", "Failed 2nd Inspection", "Final Passed", "Final Failed"],
  systems: ["ATU", "Standard", "Drainfield Repair", "Modification", "Abandonment"],
  counties: ["Alachua", "Baker", "Bradford", "Clay", "Duval", "Flagler", "Nassau", "Putnam", "St. Johns", "Union", "Volusia"],
  inspectorTypes: ["Private", "DOH"],
  inspectionKinds: ["1st Inspection", "2nd / Cover-up", "Final", "Re-inspection", "Soils", "Other"],
  inspectionStatuses: ["Requested", "Scheduled", "Passed", "Failed", "Cancelled"],
  docCategories: [
    { id: "application", label: "Application & Site Plan" },
    { id: "permit", label: "Permit" },
    { id: "soils", label: "Soils" },
    { id: "inspection", label: "Inspections" },
    { id: "ppi", label: "PPI" },
    { id: "operating_agreement", label: "Operating Agreement" },
    { id: "maintenance_agreement", label: "Maintenance Agreement" },
    { id: "deed_restrictions", label: "Deed of Restrictions" },
    { id: "abandonment_letter", label: "Abandonment Letter" },
    { id: "asbuilt", label: "As-Built Site Plan" },
    { id: "final", label: "Final" },
    { id: "other", label: "Other / Photos" },
  ],
};
const CATS = PERMIT_OPTIONS.docCategories.map((c) => c.id);
const COOKIE = "ss_permits";
const SESSION_DAYS = 30;
const MAX_FILE = 50 * 1024 * 1024;
const MAX_ATTACH = 25 * 1024 * 1024;
const PERMIT_FIELDS = [
  "permit_no", "address", "job_no", "county", "system_type", "status", "inspection_stage",
  "inspector_type", "inspector_id", "customer_name", "customer_phone", "customer_email", "permit_date",
];

/* ------------------------------------------------------------------ helpers */

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
}
const bad = (msg, status = 400) => json({ error: msg }, status);
const clean = (v, max = 500) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, max);
const nn = (v, max) => { const s = clean(v, max); return s === "" ? null : s; };
// one-line text: line breaks (e.g. a ServiceM8 address on two lines) become ", "
const oneLine = (v, max) => clean(String(v ?? "").replace(/\s*[\r\n]+\s*/g, ", "), max);
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e || ""));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

const hits = new Map();
function limited(request, key, max, windowMs) {
  const k = key + ":" + (request.headers.get("CF-Connecting-IP") || "?");
  const now = Date.now();
  const list = (hits.get(k) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(k, list);
  if (hits.size > 5000) hits.clear();
  return list.length > max;
}

const b64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

async function hashPassword(password, saltHex) {
  const salt = saltHex || hex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100000 }, key, 256);
  return { hash: hex(bits), salt };
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function getCookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : null;
}
const sessionCookie = (token, maxAge) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function currentUser(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : getCookie(request, COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.inspector_id FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
  ).bind(await sha256(token), Date.now()).first();
  return row || null;
}

async function newSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), userId, Date.now() + SESSION_DAYS * 864e5).run();
  return token;
}

const isStaff = (u) => u && (u.role === "staff" || u.role === "admin");
const isAdmin = (u) => u && u.role === "admin";

async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

async function sendMail(env, { to, cc, subject, html, text, replyTo, attachments }) {
  if (!env.RESEND_API_KEY) return { ok: false, error: "Email isn't set up (RESEND_API_KEY missing)" };
  const body = {
    from: env.PERMITS_EMAIL_FROM || "Septic Specialists <info@septicspecialistsllc.com>",
    to: Array.isArray(to) ? to : [to],
    subject: oneLine(subject, 250), html, text,
  };
  if (cc && cc.length) body.cc = cc;
  if (replyTo) body.reply_to = replyTo;
  if (attachments && attachments.length) body.attachments = attachments;
  try {
    const res = await fetch(env.RESEND_URL || "https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { ok: false, error: `Resend ${res.status}: ${(await res.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

function mailHtml(heading, rows, paragraphs = [], button) {
  const tr = rows.filter(([, v]) => v).map(([k, v]) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#5A6652;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0;color:#1B2416;font-weight:600">${esc(v)}</td></tr>`).join("");
  const ps = paragraphs.map((p) => `<p style="margin:0 0 12px;color:#1B2416">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const btn = button ? `<p style="margin:18px 0"><a href="${esc(button.href)}" style="background:#8DC63F;color:#1F3D0C;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px;display:inline-block">${esc(button.label)}</a></p>` : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;max-width:600px">
  <div style="background:#1F3D0C;color:#fff;padding:14px 18px;border-radius:10px 10px 0 0;font-weight:700">Septic Specialists LLC</div>
  <div style="border:1px solid #DDE5D3;border-top:0;padding:18px;border-radius:0 0 10px 10px">
  <h2 style="margin:0 0 12px;color:#1F3D0C;font-size:19px">${esc(heading)}</h2>${ps}
  <table style="border-collapse:collapse;margin:6px 0 10px">${tr}</table>${btn}
  <p style="margin:16px 0 0;color:#5A6652;font-size:13px">Septic Specialists LLC · (904) 999-0087 · info@septicspecialistsllc.com</p></div></div>`;
}
function mailText(heading, rows, paragraphs = [], button) {
  return [heading, "", ...paragraphs, "", ...rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`),
    button ? `\n${button.label}: ${button.href}` : "", "", "Septic Specialists LLC · (904) 999-0087"].join("\n");
}

/* ------------------------------------------------------------------ router */

export async function handlePermits(request, env, ctx) {
  if (!env.DB) return bad("Permit database isn't connected (DB binding missing).", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/permits/, "") || "/";
  const method = request.method;
  if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) return bad("Forbidden", 403);

  try {
    // ---- public auth routes
    if (path === "/auth/status" && method === "GET") {
      const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n;
      const user = await currentUser(request, env);
      return json({ needsSetup: count === 0, user });
    }
    if (path === "/auth/setup" && method === "POST") return setup(request, env);
    if (path === "/auth/login" && method === "POST") return login(request, env);
    if (path === "/auth/logout" && method === "POST") {
      const token = getCookie(request, COOKIE);
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
      return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
    }
    if (path === "/auth/forgot" && method === "POST") return forgot(request, env);
    if (path === "/auth/reset" && method === "POST") return resetPassword(request, env);

    // ---- everything else needs a login
    const user = await currentUser(request, env);
    if (!user) return bad("Please log in.", 401);

    if (path === "/auth/password" && method === "POST") return changePassword(request, env, user);
    if (path === "/meta" && method === "GET") return meta(env, user);
    if (path === "/list" && method === "GET") return listPermits(env, user, url);
    if (path === "/list" && method === "POST") return createPermit(request, env, user);
    if (path === "/export.csv" && method === "GET") return exportCsv(env, user);
    if (path === "/inspections" && method === "GET") return listInspections(env, user);

    let m;
    if ((m = path.match(/^\/p\/(\d+)$/))) {
      const id = +m[1];
      if (method === "GET") return getPermit(env, user, id);
      if (method === "PATCH") return updatePermit(request, env, user, id);
      if (method === "DELETE") return archivePermit(env, user, id);
    }
    if ((m = path.match(/^\/p\/(\d+)\/notes$/)) && method === "POST") return addNote(request, env, user, +m[1]);
    if ((m = path.match(/^\/p\/(\d+)\/archive$/)) && method === "POST") return setArchived(request, env, user, +m[1]);
    if ((m = path.match(/^\/p\/(\d+)\/read-permit$/)) && method === "POST") return readPermit(request, env, user, +m[1]);
    if ((m = path.match(/^\/p\/(\d+)\/sm8-import$/)) && method === "POST") return sm8Import(request, env, user, +m[1]).catch((e) => { console.log("sm8 import", String(e)); return bad("Couldn't get the files from ServiceM8. The permit was saved; try Pull from ServiceM8 again.", 502); });
    if (path === "/archive-finalized" && method === "POST") return archiveFinalized(env, user);
    if (path === "/sm8/job" && method === "GET") return sm8Lookup(env, user, url).catch((e) => { console.log("sm8 lookup", String(e)); return bad("Couldn't reach ServiceM8 right now. Try again in a minute.", 502); });
    if ((m = path.match(/^\/p\/(\d+)\/docs$/)) && method === "POST") return uploadDocs(request, env, user, +m[1]);
    if ((m = path.match(/^\/p\/(\d+)\/links$/)) && method === "POST") return addLink(request, env, user, +m[1]);
    if ((m = path.match(/^\/p\/(\d+)\/inspections$/)) && method === "POST") return requestInspection(request, env, user, +m[1], url);
    if ((m = path.match(/^\/doc\/(\d+)$/))) {
      if (method === "GET") return getDoc(env, user, +m[1], url);
      if (method === "PATCH") return updateDoc(request, env, user, +m[1]);
      if (method === "DELETE") return deleteDoc(env, user, +m[1]);
    }
    if ((m = path.match(/^\/inspection\/(\d+)$/)) && method === "PATCH") return updateInspection(request, env, user, +m[1], url, ctx);
    if ((m = path.match(/^\/inspection\/(\d+)\/resend$/)) && method === "POST") return resendInspection(env, user, +m[1], url);
    if ((m = path.match(/^\/inspection\/(\d+)\/messages$/))) {
      if (method === "GET") return inspectionThread(env, user, +m[1]);
      if (method === "POST") return postInspectionMessage(request, env, user, +m[1], url, ctx);
    }
    if (path === "/inspectors") {
      if (method === "GET") return listInspectors(env);
      if (method === "POST") return saveInspector(request, env, user, null);
    }
    if ((m = path.match(/^\/inspectors\/(\d+)$/)) && method === "PATCH") return saveInspector(request, env, user, +m[1]);
    if (path === "/users") {
      if (method === "GET") return listUsers(env, user);
      if (method === "POST") return saveUser(request, env, user, null);
    }
    if ((m = path.match(/^\/users\/(\d+)$/)) && method === "PATCH") return saveUser(request, env, user, +m[1]);

    return bad("Not found", 404);
  } catch (e) {
    console.log("permits error", path, String(e && e.stack || e));
    return bad("Something went wrong. Please try again.", 500);
  }
}

/* ------------------------------------------------------------------ auth */

async function setup(request, env) {
  const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n;
  if (count > 0) return bad("Setup is already done. Please log in.", 409);
  if (limited(request, "setup", 10, 15 * 60e3)) return bad("Too many tries. Wait 15 minutes.", 429);
  const b = await readJson(request);
  if (!env.PERMITS_SETUP_CODE || !safeEqual(String(b.code || ""), String(env.PERMITS_SETUP_CODE))) return bad("That setup code isn't right.", 403);
  const email = clean(b.email, 200).toLowerCase();
  const name = clean(b.name, 100);
  if (!validEmail(email) || !name) return bad("Enter your name and email.");
  if (String(b.password || "").length < 8) return bad("Use a password of at least 8 characters.");
  const { hash, salt } = await hashPassword(String(b.password));
  const r = await env.DB.prepare("INSERT INTO users (email, name, role, pw_hash, pw_salt) VALUES (?, ?, 'admin', ?, ?)")
    .bind(email, name, hash, salt).run();
  const token = await newSession(env, r.meta.last_row_id);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}

async function login(request, env) {
  if (limited(request, "login", 12, 15 * 60e3)) return bad("Too many tries. Wait 15 minutes and try again.", 429);
  const b = await readJson(request);
  const email = clean(b.email, 200).toLowerCase();
  const u = await env.DB.prepare("SELECT * FROM users WHERE email = ? AND active = 1").bind(email).first();
  const fail = () => bad("Email or password is incorrect.", 401);
  if (!u || !u.pw_hash) { await hashPassword("x"); return fail(); }
  const { hash } = await hashPassword(String(b.password || ""), u.pw_salt);
  if (!safeEqual(hash, u.pw_hash)) return fail();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
  const token = await newSession(env, u.id);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}

async function forgot(request, env) {
  if (limited(request, "forgot", 5, 15 * 60e3)) return bad("Too many tries. Wait 15 minutes.", 429);
  const b = await readJson(request);
  const email = clean(b.email, 200).toLowerCase();
  const u = await env.DB.prepare("SELECT id, name, email FROM users WHERE email = ? AND active = 1").bind(email).first();
  if (u) {
    const token = randomToken();
    await env.DB.prepare("INSERT INTO reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), u.id, Date.now() + 3600e3).run();
    const link = `${new URL(request.url).origin}/permits/#/reset/${token}`;
    const r = await sendMail(env, {
      to: u.email, subject: "Reset your Permit Progress password",
      html: mailHtml("Reset your password", [], [`Hi ${u.name}, use the button below to set a new password. The link works for 1 hour.`, "If you didn't ask for this, you can ignore this email."], { href: link, label: "Set a new password" }),
      text: mailText("Reset your password", [], ["Use this link within 1 hour:"], { href: link, label: "Set a new password" }),
    });
    if (!r.ok) console.log("reset email failed", r.error);
  }
  return json({ ok: true });
}

async function resetPassword(request, env) {
  if (limited(request, "reset", 10, 15 * 60e3)) return bad("Too many tries. Wait 15 minutes.", 429);
  const b = await readJson(request);
  if (String(b.password || "").length < 8) return bad("Use a password of at least 8 characters.");
  const th = await sha256(String(b.token || ""));
  const row = await env.DB.prepare("SELECT user_id FROM reset_tokens WHERE token_hash = ? AND expires_at > ?").bind(th, Date.now()).first();
  if (!row) return bad("That reset link has expired. Ask for a new one.", 400);
  const { hash, salt } = await hashPassword(String(b.password));
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?").bind(hash, salt, row.user_id),
    env.DB.prepare("DELETE FROM reset_tokens WHERE user_id = ?").bind(row.user_id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.user_id),
  ]);
  const token = await newSession(env, row.user_id);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400) });
}

async function changePassword(request, env, user) {
  const b = await readJson(request);
  const u = await env.DB.prepare("SELECT pw_hash, pw_salt FROM users WHERE id = ?").bind(user.id).first();
  const { hash: cur } = await hashPassword(String(b.current || ""), u.pw_salt);
  if (!safeEqual(cur, u.pw_hash)) return bad("Your current password isn't right.", 403);
  if (String(b.password || "").length < 8) return bad("Use a password of at least 8 characters.");
  const { hash, salt } = await hashPassword(String(b.password));
  await env.DB.prepare("UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?").bind(hash, salt, user.id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ permits */

// Inspectors see permits assigned to them (the permit's usual inspector) and
// permits with an inspection requested from them.
async function canSee(env, user, permitId) {
  if (isStaff(user)) return true;
  if (user.role !== "inspector" || !user.inspector_id) return false;
  const r = await env.DB.prepare(
    "SELECT 1 FROM permits WHERE id = ? AND inspector_id = ? UNION ALL SELECT 1 FROM inspections WHERE permit_id = ? AND inspector_id = ? LIMIT 1"
  ).bind(permitId, user.inspector_id, permitId, user.inspector_id).first();
  return !!r;
}

async function meta(env, user) {
  const inspectors = (await env.DB.prepare("SELECT id, name, kind, email, phone, county, active FROM inspectors ORDER BY active DESC, name").all()).results;
  return json({
    user, options: PERMIT_OPTIONS, inspectors,
    storage: !!env.DOCS, email: !!env.RESEND_API_KEY,
    reader: !!env.ANTHROPIC_API_KEY, servicem8: !!env.SERVICEM8_API_KEY,
  });
}

async function listPermits(env, user, url) {
  const where = ["1 = 1"];
  const binds = [];
  if (!isStaff(user)) {
    where.push("(p.inspector_id = ? OR p.id IN (SELECT permit_id FROM inspections WHERE inspector_id = ?))");
    binds.push(user.inspector_id || -1, user.inspector_id || -1);
  }
  // Inspectors: archived if they archived it themselves or the office archived it.
  const archivedCol = isStaff(user) ? "p.archived" : `(p.archived = 1 OR EXISTS (SELECT 1 FROM user_archived ua WHERE ua.permit_id = p.id AND ua.user_id = ${+user.id}))`;
  const sql = `SELECT p.*, ${archivedCol} AS my_archived,
      (SELECT COUNT(*) FROM documents d WHERE d.permit_id = p.id) AS doc_count,
      (SELECT group_concat(DISTINCT d.category) FROM documents d WHERE d.permit_id = p.id) AS doc_cats,
      (SELECT COUNT(*) FROM inspections i WHERE i.permit_id = p.id AND i.status IN ('Requested','Scheduled')) AS open_inspections,
      (SELECT i.kind || ' · ' || i.status || COALESCE(' · ' || i.scheduled_date, '') FROM inspections i WHERE i.permit_id = p.id ORDER BY i.id DESC LIMIT 1) AS last_inspection,
      (SELECT n.body FROM notes n WHERE n.permit_id = p.id ORDER BY n.id DESC LIMIT 1) AS last_note,
      (SELECT n.created_at FROM notes n WHERE n.permit_id = p.id AND n.kind != 'legacy' ORDER BY n.id DESC LIMIT 1) AS last_activity
    FROM permits p WHERE ${where.join(" AND ")} ORDER BY p.updated_at DESC, p.id DESC`;
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results;
  for (const r of rows) {
    r.archived = r.my_archived ? 1 : 0; delete r.my_archived;
    if (r.last_note && r.last_note.length > 160) r.last_note = "…" + r.last_note.slice(-157);
    if (!isStaff(user)) { delete r.customer_phone; delete r.customer_email; }
  }
  return json({ permits: rows });
}

function permitValues(b) {
  const v = {};
  for (const f of PERMIT_FIELDS) {
    if (!(f in b)) continue;
    if (f === "inspector_id") v[f] = b[f] ? +b[f] || null : null;
    else if (f === "permit_no") v[f] = nn(b[f], 40)?.toUpperCase() ?? null;
    else { const t = oneLine(b[f], 200); v[f] = t === "" ? null : t; }
  }
  return v;
}

async function createPermit(request, env, user) {
  if (!isStaff(user)) return bad("Only office staff can add permits.", 403);
  const b = await readJson(request);
  const v = permitValues(b);
  if (!v.address && !v.permit_no && !b.pending) return bad("Enter at least the job address or the permit number.");
  if (!v.status) v.status = "Not Started";
  if (b.sm8_job_uuid && /^[0-9a-f-]{20,40}$/i.test(b.sm8_job_uuid)) v.sm8_job_uuid = b.sm8_job_uuid;
  const cols = Object.keys(v);
  const r = await env.DB.prepare(`INSERT INTO permits (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .bind(...cols.map((c) => v[c])).run();
  const id = r.meta.last_row_id;
  await systemNote(env, id, user, "Permit added");
  if (b.note) await env.DB.prepare("INSERT INTO notes (permit_id, body, author) VALUES (?, ?, ?)").bind(id, clean(b.note, 5000), user.name).run();
  return json({ ok: true, id });
}

async function getPermit(env, user, id) {
  if (!(await canSee(env, user, id))) return bad("Not found", 404);
  const permit = await env.DB.prepare("SELECT * FROM permits WHERE id = ?").bind(id).first();
  if (!permit) return bad("Not found", 404);
  if (!isStaff(user)) {
    delete permit.customer_phone; delete permit.customer_email;
    const mineArchived = !!(await env.DB.prepare("SELECT 1 FROM user_archived WHERE user_id = ? AND permit_id = ?").bind(user.id, id).first());
    permit.office_archived = permit.archived ? 1 : 0;
    permit.archived = mineArchived || permit.archived ? 1 : 0;
  }
  const [notes, docs, inspections] = await Promise.all([
    env.DB.prepare("SELECT * FROM notes WHERE permit_id = ? ORDER BY id DESC").bind(id).all(),
    env.DB.prepare("SELECT id, permit_id, inspection_id, category, name, external_url, mime, size, uploaded_by, created_at, (r2_key IS NOT NULL) AS stored FROM documents WHERE permit_id = ? ORDER BY id DESC").bind(id).all(),
    env.DB.prepare(`SELECT i.*, ins.name AS inspector_name, ins.kind AS inspector_kind, ins.email AS inspector_email
                    , ${msgCounts(user)} FROM inspections i LEFT JOIN inspectors ins ON ins.id = i.inspector_id WHERE i.permit_id = ? ORDER BY i.id DESC`).bind(id).all(),
  ]);
  // The CRM job this permit is on (for the as-built site plan and "Open job").
  let crm_job = null;
  if (env.CRM_DB && isStaff(user)) {
    try {
      const j = await env.CRM_DB.prepare("SELECT j.id, j.job_no, p.asbuilt_at, p.asbuilt_by FROM crm_jobs j LEFT JOIN crm_parcels p ON p.job_id = j.id WHERE j.permit_id = ? AND j.active = 1 ORDER BY j.id DESC LIMIT 1").bind(id).first();
      if (j) crm_job = j;
    } catch (e) { console.log("permit crm job", String(e)); }
  }
  return json({ permit, notes: notes.results, docs: docs.results, inspections: inspections.results, crm_job });
}

const LABELS = {
  permit_no: "Permit #", address: "Address", job_no: "Job #", county: "County", system_type: "System",
  status: "Status", inspection_stage: "Inspections", inspector_type: "Inspector type", inspector_id: "Inspector",
  customer_name: "Customer", customer_phone: "Customer phone", customer_email: "Customer email", permit_date: "Permit date",
};

async function updatePermit(request, env, user, id) {
  if (!isStaff(user)) return bad("Only office staff can edit permit details.", 403);
  const before = await env.DB.prepare("SELECT * FROM permits WHERE id = ?").bind(id).first();
  if (!before) return bad("Not found", 404);
  const v = permitValues(await readJson(request));
  const changed = Object.keys(v).filter((k) => (before[k] ?? null) !== (v[k] ?? null));
  if (!changed.length) return json({ ok: true });
  await env.DB.prepare(`UPDATE permits SET ${changed.map((c) => c + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`)
    .bind(...changed.map((c) => v[c]), id).run();
  if (changed.includes("inspector_id")) {
    const name = v.inspector_id ? (await env.DB.prepare("SELECT name FROM inspectors WHERE id = ?").bind(v.inspector_id).first())?.name : null;
    await systemNote(env, id, user, name ? `Assigned to ${name} (shows in their portal)` : "Inspector unassigned");
  }
  const shown = changed.filter((c) => !c.startsWith("customer_") && c !== "inspector_id");
  if (shown.length) await systemNote(env, id, user, shown.map((c) => `${LABELS[c]}: ${before[c] || "—"} → ${v[c] || "—"}`).join("\n"));
  return json({ ok: true });
}

async function archivePermit(env, user, id) {
  if (!isAdmin(user)) return bad("Only an admin can remove a permit.", 403);
  await env.DB.prepare("UPDATE permits SET archived = 1, updated_at = datetime('now') WHERE id = ?").bind(id).run();
  await systemNote(env, id, user, "Permit removed from the list");
  return json({ ok: true });
}

async function systemNote(env, permitId, user, body) {
  await env.DB.prepare("INSERT INTO notes (permit_id, body, author, kind) VALUES (?, ?, ?, 'system')")
    .bind(permitId, body, user ? user.name : "System").run();
}

async function addNote(request, env, user, id) {
  if (!(await canSee(env, user, id))) return bad("Not found", 404);
  const b = await readJson(request);
  const body = clean(b.body, 5000);
  if (!body) return bad("Write a note first.");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO notes (permit_id, body, author) VALUES (?, ?, ?)").bind(id, body, user.name),
    env.DB.prepare("UPDATE permits SET updated_at = datetime('now') WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ documents */

function safeName(n) {
  return clean(n, 180).replace(/[\\/:*?"<>|]+/g, "-") || "document";
}

async function uploadDocs(request, env, user, id) {
  if (!(await canSee(env, user, id))) return bad("Not found", 404);
  if (!env.DOCS) return bad("File storage isn't turned on yet. Ask the office to turn on R2 in Cloudflare.", 503);
  let form;
  try { form = await request.formData(); } catch { return bad("Upload didn't come through. Try again."); }
  let category = String(form.get("category") || "other");
  if (!CATS.includes(category)) category = "other";
  if (!isStaff(user) && category !== "inspection" && category !== "other") category = "inspection";
  const inspectionId = form.get("inspection_id") ? +form.get("inspection_id") || null : null;
  const files = form.getAll("file").filter((f) => f && typeof f === "object" && "arrayBuffer" in f);
  if (!files.length) return bad("Choose a file to upload.");
  const saved = [];
  for (const f of files) {
    if (f.size > MAX_FILE) return bad(`${f.name} is over 50 MB.`);
    const name = safeName(f.name);
    const key = `permit-${id}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    const mime = f.type || "application/octet-stream";
    await env.DOCS.put(key, f.stream(), { httpMetadata: { contentType: mime } });
    const r = await env.DB.prepare(
      "INSERT INTO documents (permit_id, inspection_id, category, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, inspectionId, category, name, key, mime, f.size, user.name).run();
    saved.push({ id: r.meta.last_row_id, name });
  }
  const label = PERMIT_OPTIONS.docCategories.find((c) => c.id === category).label;
  await systemNote(env, id, user, `Uploaded to ${label}: ${saved.map((s) => s.name).join(", ")}`);
  await env.DB.prepare("UPDATE permits SET updated_at = datetime('now') WHERE id = ?").bind(id).run();
  return json({ ok: true, saved });
}

async function addLink(request, env, user, id) {
  if (!isStaff(user)) return bad("Only office staff can add links.", 403);
  const b = await readJson(request);
  const link = clean(b.url, 1000);
  if (!/^https:\/\//i.test(link)) return bad("Paste a full https:// link.");
  const category = CATS.includes(b.category) ? b.category : "other";
  const name = clean(b.name, 180) || "Linked document";
  await env.DB.prepare("INSERT INTO documents (permit_id, category, name, external_url, uploaded_by) VALUES (?, ?, ?, ?, ?)")
    .bind(id, category, name, link, user.name).run();
  await systemNote(env, id, user, `Linked document: ${name}`);
  return json({ ok: true });
}

async function getDoc(env, user, docId, url) {
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(docId).first();
  if (!d || !(await canSee(env, user, d.permit_id))) return bad("Not found", 404);
  if (!d.r2_key) return Response.redirect(d.external_url, 302);
  if (!env.DOCS) return bad("File storage isn't connected.", 503);
  const obj = await env.DOCS.get(d.r2_key);
  if (!obj) return bad("File is missing from storage.", 404);
  const mime = d.mime || "application/octet-stream";
  const inlineOk = /^(application\/pdf|image\/(png|jpe?g|gif|webp|heic|heif))$/i.test(mime) && url.searchParams.get("dl") !== "1";
  return new Response(obj.body, {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `${inlineOk ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(d.name)}`,
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function updateDoc(request, env, user, docId) {
  if (!isStaff(user)) return bad("Only office staff can change documents.", 403);
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(docId).first();
  if (!d) return bad("Not found", 404);
  const b = await readJson(request);
  const category = CATS.includes(b.category) ? b.category : d.category;
  const name = b.name ? safeName(b.name) : d.name;
  await env.DB.prepare("UPDATE documents SET category = ?, name = ? WHERE id = ?").bind(category, name, docId).run();
  return json({ ok: true });
}

async function deleteDoc(env, user, docId) {
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(docId).first();
  if (!d || !(await canSee(env, user, d.permit_id))) return bad("Not found", 404);
  if (!isStaff(user) && d.uploaded_by !== user.name) return bad("You can only remove files you uploaded.", 403);
  if (d.r2_key && env.DOCS) await env.DOCS.delete(d.r2_key);
  await env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(docId).run();
  await systemNote(env, d.permit_id, user, `Removed document: ${d.name}`);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ inspections */

const STAGE_FROM_RESULT = {
  "1st Inspection": { Passed: "Passed 1st Inspection", Failed: "Failed 1st Inspection" },
  "2nd / Cover-up": { Passed: "Passed 2nd Inspection", Failed: "Failed 2nd Inspection" },
  Final: { Passed: "Final Passed", Failed: "Final Failed" },
};

async function inspectionEmail(env, origin, permit, insp, inspector, user, docs) {
  const link = `${origin}/permits/#/p/${permit.id}`;
  const rows = [
    ["Inspection", insp.kind], ["Permit #", permit.permit_no], ["Address", permit.address], ["County", permit.county],
    ["System", permit.system_type], ["Job #", permit.job_no], ["Preferred date", insp.preferred_date],
    ["Requested by", `${user.name} (${user.email})`],
  ];
  const linked = docs.filter((d) => !d.r2_key && d.external_url);
  const paras = [`Hi${inspector.name ? " " + inspector.name.replace(/\s*\(.*\)$/, "") : ""}, Septic Specialists is requesting a ${insp.kind.toLowerCase()} for the permit below.`];
  if (insp.request_notes) paras.push(`Notes: ${insp.request_notes}`);
  if (linked.length) paras.push("Documents:\n" + linked.map((d) => `${d.name}: ${d.external_url}`).join("\n"));
  paras.push("Reply to this email to confirm a date, or call (904) 999-0087.");
  const hasLogin = await env.DB.prepare("SELECT 1 FROM users WHERE inspector_id = ? AND active = 1").bind(inspector.id).first();
  const button = hasLogin ? { href: link, label: "Open in Permit Progress" } : null;
  if (hasLogin) paras.push("You can also log in to Permit Progress to schedule, record the result and upload your report.");

  const attachments = [];
  let total = 0;
  for (const d of docs.filter((d) => d.r2_key)) {
    if (!env.DOCS || total + (d.size || 0) > MAX_ATTACH) continue;
    const obj = await env.DOCS.get(d.r2_key);
    if (!obj) continue;
    const buf = await obj.arrayBuffer();
    total += buf.byteLength;
    attachments.push({ filename: d.name, content: b64(buf) });
  }
  const subject = `Inspection request: ${insp.kind} – ${permit.address || ""}${permit.permit_no ? " (" + permit.permit_no + ")" : ""}`;
  return sendMail(env, {
    to: inspector.email, cc: validEmail(user.email) ? [user.email] : [], replyTo: user.email, subject,
    html: mailHtml(`${insp.kind} requested`, rows, paras, button),
    text: mailText(`${insp.kind} requested`, rows, paras, button),
    attachments,
  });
}

// Documents a permit must have before an inspection can be requested.
export const REQUIRED_DOCS = {
  "1st Inspection": { category: "permit", message: "Upload the permit before requesting a 1st inspection." },
  Final: { category: "ppi", message: "Upload the PPI to this permit before requesting a final inspection." },
};
async function missingRequiredDoc(env, permitId, kind) {
  const req = REQUIRED_DOCS[kind];
  if (!req) return null;
  const r = await env.DB.prepare("SELECT 1 FROM documents WHERE permit_id = ? AND category = ? LIMIT 1").bind(permitId, req.category).first();
  return r ? null : req.message;
}

async function requestInspection(request, env, user, id, url) {
  if (!isStaff(user)) return bad("Only office staff can request inspections.", 403);
  const permit = await env.DB.prepare("SELECT * FROM permits WHERE id = ?").bind(id).first();
  if (!permit) return bad("Not found", 404);
  const b = await readJson(request);
  const kind = PERMIT_OPTIONS.inspectionKinds.includes(b.kind) ? b.kind : "Other";
  const missing = await missingRequiredDoc(env, id, kind);
  if (missing) return bad(missing, 409);
  const inspectorId = b.inspector_id ? +b.inspector_id : null;
  const inspector = inspectorId ? await env.DB.prepare("SELECT * FROM inspectors WHERE id = ?").bind(inspectorId).first() : null;
  const insp = {
    kind, preferred_date: nn(b.preferred_date, 40), request_notes: nn(b.notes, 3000),
  };
  const r = await env.DB.prepare(
    "INSERT INTO inspections (permit_id, kind, inspector_id, status, preferred_date, request_notes, requested_by) VALUES (?, ?, ?, 'Requested', ?, ?, ?)"
  ).bind(id, kind, inspectorId, insp.preferred_date, insp.request_notes, user.name).run();
  const inspId = r.meta.last_row_id;
  // Photos/documents picked in the request form were uploaded just before; tie them to this inspection.
  const newIds = (Array.isArray(b.attach_ids) ? b.attach_ids : []).map(Number).filter(Boolean).slice(0, 30);
  if (newIds.length) await env.DB.prepare(`UPDATE documents SET inspection_id = ? WHERE permit_id = ? AND inspection_id IS NULL AND id IN (${newIds.map(() => "?").join(",")})`).bind(inspId, id, ...newIds).run();

  let emailResult = { ok: false, error: "not sent" };
  if (b.send_email !== false && inspector && validEmail(inspector.email)) {
    const ids = [...new Set([...(Array.isArray(b.doc_ids) ? b.doc_ids : []), ...newIds].map(Number).filter(Boolean))];
    const docs = ids.length
      ? (await env.DB.prepare(`SELECT * FROM documents WHERE permit_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(id, ...ids).all()).results
      : [];
    emailResult = await inspectionEmail(env, url.origin, permit, insp, inspector, user, docs);
    await env.DB.prepare("UPDATE inspections SET email_to = ?, email_status = ? WHERE id = ?")
      .bind(inspector.email, emailResult.ok ? `Sent ${new Date().toISOString()}` : `Failed: ${emailResult.error}`, inspId).run();
  } else if (b.send_email !== false && inspector && !inspector.email) {
    emailResult = { ok: false, error: `${inspector.name} has no email address saved.` };
  }
  await env.DB.prepare("UPDATE permits SET updated_at = datetime('now'), inspection_stage = COALESCE(inspection_stage, 'Waiting') WHERE id = ?").bind(id).run();
  await systemNote(env, id, user, `${kind} requested${inspector ? " from " + inspector.name : ""}${emailResult.ok ? " (emailed " + inspector.email + ")" : ""}${insp.preferred_date ? " · preferred " + insp.preferred_date : ""}`);
  return json({ ok: true, id: inspId, emailed: emailResult.ok, emailError: emailResult.ok ? null : emailResult.error });
}

async function listInspections(env, user) {
  const where = [];
  const binds = [];
  if (!isStaff(user)) { where.push("i.inspector_id = ?"); binds.push(user.inspector_id || -1); }
  const rows = (await env.DB.prepare(
    `SELECT i.*, ins.name AS inspector_name, ins.kind AS inspector_kind, p.address, p.permit_no, p.county, p.system_type, p.status AS permit_status, ${msgCounts(user)},
       ${isStaff(user) ? "p.archived" : `(p.archived = 1 OR EXISTS (SELECT 1 FROM user_archived ua WHERE ua.permit_id = p.id AND ua.user_id = ${+user.id}))`} AS archived
     FROM inspections i JOIN permits p ON p.id = i.permit_id LEFT JOIN inspectors ins ON ins.id = i.inspector_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY CASE WHEN i.status IN ('Requested','Scheduled') THEN 0 ELSE 1 END, COALESCE(i.scheduled_date, i.preferred_date, i.created_at) ASC, i.id DESC
     LIMIT 1000`
  ).bind(...binds).all()).results;
  return json({ inspections: rows });
}

async function resendInspection(env, user, inspId, url) {
  if (!isStaff(user)) return bad("Only office staff can do that.", 403);
  const insp = await env.DB.prepare("SELECT * FROM inspections WHERE id = ?").bind(inspId).first();
  if (!insp) return bad("Not found", 404);
  const inspector = insp.inspector_id ? await env.DB.prepare("SELECT * FROM inspectors WHERE id = ?").bind(insp.inspector_id).first() : null;
  if (!inspector || !validEmail(inspector.email)) return bad("Add an email address for this inspector first (Inspectors screen).");
  const missing = await missingRequiredDoc(env, insp.permit_id, insp.kind);
  if (missing) return bad(missing, 409);
  const permit = await env.DB.prepare("SELECT * FROM permits WHERE id = ?").bind(insp.permit_id).first();
  const docs = (await env.DB.prepare("SELECT * FROM documents WHERE permit_id = ? AND category IN ('permit','soils'" + (insp.kind === "Final" ? ",'ppi'" : "") + ")").bind(insp.permit_id).all()).results;
  const r = await inspectionEmail(env, url.origin, permit, insp, inspector, user, docs);
  await env.DB.prepare("UPDATE inspections SET email_to = ?, email_status = ? WHERE id = ?")
    .bind(inspector.email, r.ok ? `Sent ${new Date().toISOString()}` : `Failed: ${r.error}`, inspId).run();
  if (r.ok) await systemNote(env, insp.permit_id, user, `${insp.kind} request emailed to ${inspector.email}`);
  return r.ok ? json({ ok: true }) : bad(r.error, 502);
}

async function updateInspection(request, env, user, inspId, url, ctx) {
  const insp = await env.DB.prepare("SELECT * FROM inspections WHERE id = ?").bind(inspId).first();
  if (!insp) return bad("Not found", 404);
  if (!isStaff(user) && !(user.role === "inspector" && user.inspector_id && user.inspector_id === insp.inspector_id)) return bad("Not found", 404);
  const b = await readJson(request);
  const v = {};
  if (b.status && PERMIT_OPTIONS.inspectionStatuses.includes(b.status)) v.status = b.status;
  if ("scheduled_date" in b) v.scheduled_date = nn(b.scheduled_date, 40);
  if ("result_date" in b) v.result_date = nn(b.result_date, 40);
  if ("result_notes" in b) v.result_notes = nn(b.result_notes, 3000);
  if (isStaff(user) && "inspector_id" in b) v.inspector_id = b.inspector_id ? +b.inspector_id : null;
  if (isStaff(user) && b.kind && PERMIT_OPTIONS.inspectionKinds.includes(b.kind)) v.kind = b.kind;
  if (v.kind && v.kind !== insp.kind) {
    const missing = await missingRequiredDoc(env, insp.permit_id, v.kind);
    if (missing) return bad(missing, 409);
  }
  if ((v.status === "Passed" || v.status === "Failed") && !v.result_date && !insp.result_date)
    v.result_date = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  if (v.scheduled_date && !v.status && insp.status === "Requested") v.status = "Scheduled";
  const cols = Object.keys(v);
  if (!cols.length) return json({ ok: true });
  await env.DB.prepare(`UPDATE inspections SET ${cols.map((c) => c + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`)
    .bind(...cols.map((c) => v[c]), inspId).run();

  const kind = v.kind || insp.kind;
  const parts = [];
  if (v.status && v.status !== insp.status) parts.push(`${kind}: ${v.status}`);
  if (v.scheduled_date && v.scheduled_date !== insp.scheduled_date) parts.push(`scheduled ${v.scheduled_date}`);
  if (v.result_notes && v.result_notes !== insp.result_notes) parts.push(`notes: ${v.result_notes}`);
  const stage = STAGE_FROM_RESULT[kind]?.[v.status];
  const stmts = [env.DB.prepare("UPDATE permits SET updated_at = datetime('now') WHERE id = ?").bind(insp.permit_id)];
  if (stage && v.status !== insp.status) stmts.push(env.DB.prepare("UPDATE permits SET inspection_stage = ? WHERE id = ?").bind(stage, insp.permit_id));
  await env.DB.batch(stmts);
  if (parts.length) await systemNote(env, insp.permit_id, user, parts.join(" · "));

  // Let the office know when the inspector updates something.
  const notifyTo = env.PERMITS_NOTIFY_TO || env.LEAD_EMAIL_TO;
  if (user.role === "inspector" && parts.length && notifyTo) {
    const permit = await env.DB.prepare("SELECT * FROM permits WHERE id = ?").bind(insp.permit_id).first();
    const link = `${url.origin}/permits/#/p/${permit.id}`;
    const rows = [["Permit #", permit.permit_no], ["Address", permit.address], ["Inspection", kind], ["Status", v.status || insp.status],
      ["Scheduled", v.scheduled_date || insp.scheduled_date], ["Notes", v.result_notes]];
    ctx.waitUntil(sendMail(env, {
      to: notifyTo.split(",").map((s) => s.trim()), replyTo: user.email,
      subject: `${user.name} updated ${kind}: ${permit.address || permit.permit_no}`,
      html: mailHtml(`Inspection update from ${user.name}`, rows, [], { href: link, label: "Open permit" }),
      text: mailText(`Inspection update from ${user.name}`, rows, [], { href: link, label: "Open permit" }),
    }));
  }
  return json({ ok: true });
}

/* ------------------------------------------------------------------ inspectors & users */

async function listInspectors(env) {
  return json({ inspectors: (await env.DB.prepare("SELECT * FROM inspectors ORDER BY active DESC, name").all()).results });
}

async function saveInspector(request, env, user, id) {
  if (!isStaff(user)) return bad("Only office staff can edit inspectors.", 403);
  const b = await readJson(request);
  const v = {
    name: clean(b.name, 120), kind: b.kind === "DOH" ? "DOH" : "Private",
    email: nn(b.email, 200), phone: nn(b.phone, 40), county: nn(b.county, 60), active: b.active === false ? 0 : 1,
  };
  if (!v.name) return bad("Enter the inspector's name.");
  if (v.email && !validEmail(v.email)) return bad("That email address doesn't look right.");
  if (id) {
    await env.DB.prepare("UPDATE inspectors SET name=?, kind=?, email=?, phone=?, county=?, active=? WHERE id=?")
      .bind(v.name, v.kind, v.email, v.phone, v.county, v.active, id).run();
    return json({ ok: true, id });
  }
  const r = await env.DB.prepare("INSERT INTO inspectors (name, kind, email, phone, county, active) VALUES (?,?,?,?,?,?)")
    .bind(v.name, v.kind, v.email, v.phone, v.county, v.active).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

async function listUsers(env, user) {
  if (!isAdmin(user)) return bad("Only an admin can manage logins.", 403);
  const rows = (await env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.role, u.inspector_id, u.active, u.created_at, ins.name AS inspector_name FROM users u LEFT JOIN inspectors ins ON ins.id = u.inspector_id ORDER BY u.active DESC, u.name"
  ).all()).results;
  return json({ users: rows });
}

async function saveUser(request, env, user, id) {
  if (!isAdmin(user)) return bad("Only an admin can manage logins.", 403);
  const b = await readJson(request);
  const role = ["admin", "staff", "inspector", "crew", "driver"].includes(b.role) ? b.role : "staff";
  const inspectorId = role === "inspector" ? (+b.inspector_id || null) : null;
  if (role === "inspector" && !inspectorId) return bad("Pick which inspector this login belongs to.");
  const password = String(b.password || "");
  if (password && password.length < 8) return bad("Use a password of at least 8 characters.");
  if (id) {
    if (id === user.id && (role !== "admin" || b.active === false)) return bad("You can't remove your own admin access.");
    const sets = ["name = ?", "role = ?", "inspector_id = ?", "active = ?"];
    const vals = [clean(b.name, 100), role, inspectorId, b.active === false ? 0 : 1];
    if (password) { const h = await hashPassword(password); sets.push("pw_hash = ?", "pw_salt = ?"); vals.push(h.hash, h.salt); }
    await env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
    if (b.active === false || password) await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id).run();
    return json({ ok: true });
  }
  const email = clean(b.email, 200).toLowerCase();
  const name = clean(b.name, 100);
  if (!validEmail(email) || !name) return bad("Enter a name and email.");
  if (!password) return bad("Set a starting password (8+ characters). They can change it after logging in.");
  const exists = await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
  if (exists) return bad("There's already a login for that email.");
  const h = await hashPassword(password);
  const r = await env.DB.prepare("INSERT INTO users (email, name, role, inspector_id, pw_hash, pw_salt) VALUES (?,?,?,?,?,?)")
    .bind(email, name, role, inspectorId, h.hash, h.salt).run();
  return json({ ok: true, id: r.meta.last_row_id });
}


/* ------------------------------------------------------------------ archive */

async function setArchived(request, env, user, id) {
  const b = await readJson(request);
  const archived = b.archived === false ? 0 : 1;
  if (!isStaff(user)) {
    // Inspectors archive a permit only in their own view.
    if (!(await canSee(env, user, id))) return bad("Not found", 404);
    await env.DB.prepare(archived
      ? "INSERT OR IGNORE INTO user_archived (user_id, permit_id) VALUES (?, ?)"
      : "DELETE FROM user_archived WHERE user_id = ? AND permit_id = ?").bind(user.id, id).run();
    return json({ ok: true });
  }
  await env.DB.prepare("UPDATE permits SET archived = ?, updated_at = datetime('now') WHERE id = ?").bind(archived, id).run();
  await systemNote(env, id, user, archived ? "Permit archived" : "Permit moved back to active");
  return json({ ok: true });
}

async function archiveFinalized(env, user) {
  if (!isStaff(user)) return bad("Only office staff can archive permits.", 403);
  const rows = (await env.DB.prepare("SELECT id FROM permits WHERE archived = 0 AND status = 'Finalized'").all()).results;
  if (!rows.length) return json({ ok: true, count: 0 });
  const stmts = [];
  for (const r of rows) {
    stmts.push(env.DB.prepare("UPDATE permits SET archived = 1 WHERE id = ?").bind(r.id));
    stmts.push(env.DB.prepare("INSERT INTO notes (permit_id, body, author, kind) VALUES (?, 'Permit archived (finalized)', ?, 'system')").bind(r.id, user.name));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, count: rows.length });
}

/* ------------------------------------------------------------------ read a permit with Claude */

const READ_MODEL = "claude-sonnet-5-5";
const READ_TOOL = {
  name: "record_permit",
  description: "Record the details printed on the septic permit.",
  input_schema: {
    type: "object",
    properties: {
      permit_no: { type: "string", description: "Permit / application number, usually starts with AP, e.g. AP2297138. Empty if not shown." },
      address: { type: "string", description: "Job site street address with city, e.g. '11501 Gerado Rd, Jacksonville, FL 32258'. Not the owner's mailing address unless it is the only one." },
      county: { type: "string", description: "County name without the word County, e.g. Duval, St. Johns." },
      system_type: { type: "string", description: "One of: ATU, Standard, Drainfield Repair, Modification, Abandonment. ATU for aerobic treatment unit / ATU / PBTS; Standard for a conventional new septic tank and drainfield; Drainfield Repair or Modification for repair permits; Abandonment for abandonment-only permits. Empty if unclear." },
      permit_date: { type: "string", description: "Date the permit was issued or approved, as YYYY-MM-DD. If no issue date, the application date. Empty if none." },
      owner_name: { type: "string", description: "Property owner or applicant name." },
    },
    required: ["permit_no", "address", "county", "system_type", "permit_date", "owner_name"],
  },
};

async function readPermit(request, env, user, id) {
  if (!isStaff(user)) return bad("Only office staff can do that.", 403);
  if (!env.ANTHROPIC_API_KEY) return bad("Permit reading needs the ANTHROPIC_API_KEY secret.", 503);
  if (!env.DOCS) return bad("File storage isn't connected.", 503);
  const b = await readJson(request);
  const doc = b.doc_id
    ? await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND permit_id = ?").bind(+b.doc_id, id).first()
    : await env.DB.prepare("SELECT * FROM documents WHERE permit_id = ? AND category = 'permit' AND r2_key IS NOT NULL ORDER BY id DESC LIMIT 1").bind(id).first();
  if (!doc) return bad("Upload the permit file first, then I can read it.", 404);
  if (!doc.r2_key) return bad("That permit is a link, not an uploaded file, so it can't be read.", 400);
  const mime = (doc.mime || "").toLowerCase();
  const isPdf = mime === "application/pdf" || /\.pdf$/i.test(doc.name);
  const img = /^image\/(jpeg|png|gif|webp)$/.test(mime) ? mime : null;
  if (!isPdf && !img) return bad("Only PDF, JPG or PNG permits can be read. iPhone HEIC photos: take a screenshot or save as JPG.", 400);
  if ((doc.size || 0) > 20 * 1024 * 1024) return bad("That file is too large to read (over 20 MB).", 400);
  const obj = await env.DOCS.get(doc.r2_key);
  if (!obj) return bad("File is missing from storage.", 404);
  const data = b64(await obj.arrayBuffer());
  const source = isPdf
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
    : { type: "image", source: { type: "base64", media_type: img, data } };
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: READ_MODEL, max_tokens: 800,
      system: "You read Florida Department of Health onsite sewage (OSTDS / septic) construction permits and applications for Septic Specialists LLC, a septic contractor in Northeast Florida. Copy values exactly as printed. Leave a field empty rather than guessing.",
      tools: [READ_TOOL], tool_choice: { type: "tool", name: "record_permit" },
      messages: [{ role: "user", content: [source, { type: "text", text: "Read this permit and record its details." }] }],
    }),
  });
  if (!res.ok) {
    console.log("read permit failed", res.status, (await res.text()).slice(0, 300));
    return bad("Couldn't read the permit right now. Try again in a minute.", 502);
  }
  const out = await res.json();
  const tool = (out.content || []).find((c) => c.type === "tool_use");
  const f = tool ? tool.input : {};
  const found = {
    permit_no: clean(f.permit_no, 40).toUpperCase().replace(/\s+/g, ""),
    address: oneLine(f.address, 200),
    county: clean(f.county, 60).replace(/\s+county$/i, "").replace(/^St\.?\s+Johns$/i, "St. Johns"),
    system_type: clean(f.system_type, 60),
    permit_date: /^\d{4}-\d{2}-\d{2}$/.test(f.permit_date || "") ? f.permit_date : "",
    customer_name: clean(f.owner_name, 120),
  };
  await systemNote(env, id, user, `Read permit file: ${doc.name}`);
  return json({ ok: true, doc: { id: doc.id, name: doc.name }, found });
}

/* ------------------------------------------------------------------ ServiceM8 */

async function sm8Get(env, path) {
  const res = await fetch((env.SERVICEM8_API_BASE || "https://api.servicem8.com/api_1.0/") + path, {
    headers: { "X-API-Key": env.SERVICEM8_API_KEY, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`ServiceM8 ${path}: ${res.status}`);
  return res;
}
const sm8Filter = (field, value) => `$filter=${encodeURIComponent(`${field} eq '${String(value).replace(/'/g, "")}'`)}`;

async function sm8Lookup(env, user, url) {
  if (!isStaff(user)) return bad("Only office staff can do that.", 403);
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected (SERVICEM8_API_KEY missing).", 503);
  const no = clean(url.searchParams.get("no"), 20).replace(/^#/, "");
  if (!/^\d+$/.test(no)) return bad("Enter the ServiceM8 job number, e.g. 1433.");
  const jobs = await (await sm8Get(env, `job.json?${sm8Filter("generated_job_id", no)}`)).json();
  const job = (jobs || []).find((j) => j.active !== 0) || (jobs || [])[0];
  if (!job) return bad(`No ServiceM8 job #${no} found.`, 404);
  const [company, contacts, atts] = await Promise.all([
    job.company_uuid ? sm8Get(env, `company/${job.company_uuid}.json`).then((r) => r.json()).catch(() => null) : null,
    sm8Get(env, `jobcontact.json?${sm8Filter("job_uuid", job.uuid)}`).then((r) => r.json()).catch(() => []),
    sm8Get(env, `attachment.json?${sm8Filter("related_object_uuid", job.uuid)}`).then((r) => r.json()).catch(() => []),
  ]);
  const live = (contacts || []).filter((c) => c.active !== 0);
  const pick = live.find((c) => /job/i.test(c.type)) || live.find((c) => /billing/i.test(c.type)) || live[0] || {};
  const contactName = [pick.first, pick.last].filter(Boolean).join(" ").trim();
  const attachments = (atts || []).filter((a) => a.active !== 0).map((a) => {
    const name = a.attachment_name || "attachment";
    const ext = (a.file_type || "").replace(/^\./, "").toLowerCase();
    const fileName = ext && !name.toLowerCase().endsWith("." + ext) ? `${name}.${ext}` : name;
    return {
      uuid: a.uuid, name: fileName, ext, date: a.timestamp,
      suggest: /\bppi\b/i.test(name) ? "ppi" : /permit/i.test(name) ? "permit" : /soil/i.test(name) ? "soils"
        : /operat/i.test(name) ? "operating_agreement" : /mainten/i.test(name) ? "maintenance_agreement"
        : /deed|restrict/i.test(name) ? "deed_restrictions" : /abandon/i.test(name) ? "abandonment_letter" : "other",
    };
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return json({
    job: {
      uuid: job.uuid, job_no: String(job.generated_job_id || no), address: oneLine(job.job_address, 200),
      status: job.status, description: (job.job_description || "").slice(0, 400),
      customer_name: (company && company.name) || contactName,
      contact_name: contactName,
      customer_phone: pick.mobile || pick.phone || "",
      customer_email: pick.email || "",
    },
    attachments,
  });
}

async function sm8Import(request, env, user, id) {
  if (!isStaff(user)) return bad("Only office staff can do that.", 403);
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected.", 503);
  if (!env.DOCS) return bad("File storage isn't connected.", 503);
  const b = await readJson(request);
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 15);
  const saved = [];
  for (const it of items) {
    if (!/^[0-9a-f-]{20,40}$/i.test(it.uuid || "")) continue;
    const category = CATS.includes(it.category) ? it.category : "other";
    const meta = await (await sm8Get(env, `attachment/${it.uuid}.json`)).json();
    const res = await sm8Get(env, `Attachment/${it.uuid}.file`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_FILE) continue;
    const ext = (meta.file_type || "").replace(/^\./, "").toLowerCase();
    let name = safeName(meta.attachment_name || "ServiceM8 file");
    if (ext && !name.toLowerCase().endsWith("." + ext)) name += "." + ext;
    const mime = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }[ext]
      || (res.headers.get("Content-Type") || "application/octet-stream").split(";")[0];
    const key = `permit-${id}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    await env.DOCS.put(key, buf, { httpMetadata: { contentType: mime } });
    const r = await env.DB.prepare(
      "INSERT INTO documents (permit_id, category, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, category, name, key, mime, buf.byteLength, user.name + " (from ServiceM8)").run();
    saved.push({ id: r.meta.last_row_id, name, category });
  }
  if (b.job_uuid && /^[0-9a-f-]{20,40}$/i.test(b.job_uuid))
    await env.DB.prepare("UPDATE permits SET sm8_job_uuid = ? WHERE id = ?").bind(b.job_uuid, id).run();
  if (saved.length) await systemNote(env, id, user, `Imported from ServiceM8 job card: ${saved.map((x) => x.name).join(", ")}`);
  return json({ ok: true, saved });
}

/* ------------------------------------------------------------------ export */

async function exportCsv(env, user) {
  if (!isStaff(user)) return bad("Only office staff can export.", 403);
  const rows = (await env.DB.prepare(`SELECT p.*,
      (SELECT group_concat(d.category || ': ' || d.name, ' | ') FROM documents d WHERE d.permit_id = p.id) AS documents,
      (SELECT group_concat(n.created_at || ' ' || COALESCE(n.author,'') || ': ' || n.body, ' || ') FROM (SELECT * FROM notes WHERE permit_id = p.id AND kind != 'system' ORDER BY id) n) AS notes
    FROM permits p WHERE p.archived = 0 ORDER BY p.id`).all()).results;
  const cols = ["permit_no", "address", "job_no", "county", "system_type", "status", "inspection_stage", "inspector_type",
    "customer_name", "customer_phone", "customer_email", "permit_date", "documents", "notes", "updated_at"];
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="permit-progress-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

// Shared with the Inventory app (worker/inventory.js): same logins, same email setup.
export { currentUser, sendMail, mailHtml, mailText, json, bad, clean, nn, oneLine, validEmail, esc, sameOrigin, readJson, randomToken };

/* ------------------------------------------------------------------ inspection messages (office <-> inspector) */

// SQL columns: how many messages an inspection has, and how many this user hasn't read (sent by someone else).
function msgCounts(user) {
  const uid = +user.id || 0;
  return `(SELECT COUNT(*) FROM inspection_messages mm WHERE mm.inspection_id = i.id) AS msg_count,
    (SELECT COUNT(*) FROM inspection_messages mm WHERE mm.inspection_id = i.id AND COALESCE(mm.user_id, 0) != ${uid}
       AND mm.id > COALESCE((SELECT rr.last_id FROM inspection_reads rr WHERE rr.inspection_id = i.id AND rr.user_id = ${uid}), 0)) AS msg_unread`;
}
async function inspForUser(env, user, inspId) {
  const insp = await env.DB.prepare(`SELECT i.*, ins.name AS inspector_name, ins.email AS inspector_email, p.address, p.permit_no, p.county
    FROM inspections i JOIN permits p ON p.id = i.permit_id LEFT JOIN inspectors ins ON ins.id = i.inspector_id WHERE i.id = ?`).bind(inspId).first();
  if (!insp) return null;
  if (!isStaff(user) && !(user.role === "inspector" && user.inspector_id && user.inspector_id === insp.inspector_id)) return null;
  return insp;
}
async function inspectionThread(env, user, inspId) {
  const insp = await inspForUser(env, user, inspId);
  if (!insp) return bad("Not found", 404);
  const [msgs, docs] = await Promise.all([
    env.DB.prepare("SELECT id, user_id, user_name, role, body, created_at FROM inspection_messages WHERE inspection_id = ? ORDER BY id").bind(inspId).all(),
    env.DB.prepare("SELECT id, message_id, category, name, mime, size, uploaded_by, created_at, external_url, (r2_key IS NOT NULL) AS stored FROM documents WHERE inspection_id = ? ORDER BY id").bind(inspId).all(),
  ]);
  const messages = msgs.results.map((m) => ({ ...m, mine: m.user_id === user.id, files: docs.results.filter((d) => d.message_id === m.id) }));
  const last = messages.length ? messages[messages.length - 1].id : 0;
  if (last) await env.DB.prepare(`INSERT INTO inspection_reads (user_id, inspection_id, last_id) VALUES (?, ?, ?)
    ON CONFLICT(user_id, inspection_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`).bind(user.id, inspId, last).run();
  return json({
    inspection: { id: insp.id, permit_id: insp.permit_id, kind: insp.kind, status: insp.status, address: insp.address, permit_no: insp.permit_no, county: insp.county,
      inspector_name: insp.inspector_name, preferred_date: insp.preferred_date, scheduled_date: insp.scheduled_date, request_notes: insp.request_notes, requested_by: insp.requested_by, created_at: insp.created_at },
    request_files: docs.results.filter((d) => !d.message_id), messages,
  });
}
async function postInspectionMessage(request, env, user, inspId, url, ctx) {
  const insp = await inspForUser(env, user, inspId);
  if (!insp) return bad("Not found", 404);
  let form; try { form = await request.formData(); } catch { return bad("That message didn't come through. Try again."); }
  const body = clean(form.get("body"), 4000);
  const files = form.getAll("file").filter((f) => f && typeof f === "object" && "arrayBuffer" in f && f.size);
  if (!body && !files.length) return bad("Type a message or add a photo or document.");
  if (files.length > 10) return bad("Send up to 10 files at a time.");
  if (files.length && !env.DOCS) return bad("File storage isn't turned on yet.", 503);
  for (const f of files) if (f.size > MAX_FILE) return bad(`${f.name} is over 50 MB.`);
  const r = await env.DB.prepare("INSERT INTO inspection_messages (inspection_id, permit_id, user_id, user_name, role, body) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(inspId, insp.permit_id, user.id, user.name, user.role, body || null).run();
  const msgId = r.meta.last_row_id;
  const saved = [];
  for (const f of files) {
    const name = safeName(f.name), mime = f.type || "application/octet-stream";
    const key = `permit-${insp.permit_id}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    await env.DOCS.put(key, f.stream(), { httpMetadata: { contentType: mime } });
    await env.DB.prepare("INSERT INTO documents (permit_id, inspection_id, message_id, category, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, 'inspection', ?, ?, ?, ?, ?)")
      .bind(insp.permit_id, inspId, msgId, name, key, mime, f.size, user.name).run();
    saved.push({ name, key, size: f.size });
  }
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO inspection_reads (user_id, inspection_id, last_id) VALUES (?, ?, ?) ON CONFLICT(user_id, inspection_id) DO UPDATE SET last_id = MAX(last_id, excluded.last_id)`).bind(user.id, inspId, msgId),
    env.DB.prepare("UPDATE permits SET updated_at = datetime('now') WHERE id = ?").bind(insp.permit_id),
  ]);
  // Email the other side so nothing is missed (in the background).
  const send = async () => {
    const fromOffice = isStaff(user);
    const to = fromOffice ? (validEmail(insp.inspector_email) ? [insp.inspector_email] : []) : String(env.PERMITS_NOTIFY_TO || env.LEAD_EMAIL_TO || "").split(",").map((x) => x.trim()).filter(validEmail);
    if (!to.length) return;
    const link = `${url.origin}/permits/#/p/${insp.permit_id}?chat=${inspId}`;
    const rows = [["Inspection", insp.kind], ["Permit #", insp.permit_no], ["Address", insp.address], ["From", user.name]];
    const paras = [body || "(sent a file)"];
    if (saved.length) paras.push("Files: " + saved.map((f) => f.name).join(", "));
    paras.push(fromOffice ? "Open the inspection in Permit Progress to reply, so the whole conversation stays together." : "Reply in Permit Progress so the whole conversation stays with the inspection.");
    const attachments = [];
    let total = 0;
    for (const f of saved) {
      if (total + f.size > MAX_ATTACH) continue;
      const obj = await env.DOCS.get(f.key); if (!obj) continue;
      const buf = await obj.arrayBuffer(); total += buf.byteLength; attachments.push({ filename: f.name, content: b64(buf) });
    }
    const button = { href: link, label: "Open the conversation" };
    await sendMail(env, { to, replyTo: validEmail(user.email) ? user.email : undefined, subject: `Message about ${insp.kind} – ${insp.address || insp.permit_no || "permit"}`,
      html: mailHtml(`New message: ${insp.kind}`, rows, paras, button), text: mailText(`New message: ${insp.kind}`, rows, paras, button), attachments });
  };
  const p = send().catch((e) => console.log("insp message email", String(e)));
  if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  return json({ ok: true, id: msgId });
}
