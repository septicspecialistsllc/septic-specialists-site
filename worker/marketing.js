/**
 * Septic Specialists – Marketing app (/marketing): results, reviews, posts and leads in one place.
 *
 *   /marketing/            the app (static files in /marketing)
 *   /api/marketing/*       this module
 *
 * Connections (each one switches its part on):
 *   Google (one sign-in):  Google Ads + Local Services Ads, Business Profile (calls, directions, reviews, posts),
 *                          Analytics (GA4) and Search Console.   Keys: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
 *                          GOOGLE_ADS_DEVELOPER_TOKEN (Ads only), optional GOOGLE_ADS_LOGIN_CUSTOMER_ID (manager account).
 *   Meta (one sign-in):    Facebook Page (posts, reviews, followers), Instagram business account (posts),
 *                          Facebook ads account (spend, clicks, leads).   Keys: META_APP_ID, META_APP_SECRET.
 * Without a connection the app still works: the leads inbox comes from the website itself.
 *
 * Leads: every website estimate form, chat request and online booking is saved here with where the visitor came from
 * (Google ad click, Business Profile, Facebook, free search…: see script.js "ss_attr") and the ServiceM8 job it made,
 * which links it to the CRM job, so booked work and revenue can be counted per channel.
 *
 * Who: the Marketing app in Staff → Access (admins by default; office staff only when switched on).
 * Writes outside the CRM happen only when someone presses the button: a review reply, or a post.
 * Data: mk_* tables in the CRM database (created on first use); tokens in crm_settings (mk_google, mk_meta).
 */
import { currentUser, json, bad, clean, readJson, sameOrigin, randomToken } from "./permits.js";
import { accessOf } from "./staff.js";
import { getSetting, setSetting, jobTotals } from "./crm.js";
import { claudeText } from "./assistant.js";
import { hatchHook, hatchStatus, hatchAddress } from "./hatch.js";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS mk_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT (datetime('now')), source TEXT, channel TEXT,
    name TEXT, phone TEXT, email TEXT, address TEXT, service TEXT, details TEXT, sm8_uuid TEXT, attr TEXT,
    status TEXT NOT NULL DEFAULT 'new', notes TEXT, ext_id TEXT UNIQUE)`,
  `CREATE INDEX IF NOT EXISTS mk_leads_when ON mk_leads(created_at)`,
  `CREATE TABLE IF NOT EXISTS mk_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT (datetime('now')), created_by TEXT,
    text TEXT NOT NULL, photo TEXT, cta TEXT, link TEXT, results TEXT NOT NULL DEFAULT '{}')`,
];
let ready = null;
const ensureSchema = (env) => (ready ||= env.CRM_DB.batch(SCHEMA.map((s) => env.CRM_DB.prepare(s))).catch((e) => { ready = null; throw e; }));
const parse = (s, d = {}) => { try { return JSON.parse(s || "null") ?? d; } catch { return d; } };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const iso = (d) => d.toISOString().slice(0, 10);
const nyToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const daysAgo = (n) => { const d = new Date(nyToday() + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
class Stop extends Error { constructor(m, code = 400) { super(m); this.code = code; } }

/* ================================================================== leads */

// Where a visitor came from, from what the website saved when they first arrived.
export function channelOf(a) {
  a = a || {};
  const src = String(a.utm_source || "").toLowerCase(), med = String(a.utm_medium || "").toLowerCase(), camp = String(a.utm_campaign || "").toLowerCase();
  const ref = String(a.ref || "").toLowerCase();
  if (a.gclid || a.gbraid || a.wbraid || (src.includes("google") && /cpc|ppc|paid/.test(med))) return "Google Ads";
  if (/gbp|gmb|business.?profile/.test(src + " " + camp + " " + med)) return "Google Business Profile";
  if (a.fbclid || /facebook|instagram|\bfb\b|\big\b|meta/.test(src)) return /cpc|paid|ad/.test(med) ? "Facebook / Instagram ads" : "Facebook / Instagram";
  if (/nextdoor/.test(src + ref)) return "Nextdoor";
  if (src) return src.replace(/^\w/, (c) => c.toUpperCase()) + (med ? ` (${med})` : "");
  if (/google\.|bing\.|yahoo\.|duckduckgo\.|ecosia\./.test(ref)) return "Search (free)";
  if (/facebook\.|instagram\.|fb\.me|t\.co\b|x\.com|nextdoor\./.test(ref)) return /nextdoor/.test(ref) ? "Nextdoor" : "Facebook / Instagram";
  if (ref) { try { return "Referral: " + new URL(ref).hostname.replace(/^www\./, ""); } catch { return "Referral"; } }
  return a.landing ? "Direct / unknown" : "Not tracked";
}

// Called by worker/index.js for every website form, chat request and online booking (never blocks the lead).
export async function logLead(env, { source, lead, sm8_uuid, attr }) {
  try {
    if (!env.CRM_DB) return;
    await ensureSchema(env);
    const a = typeof attr === "string" ? parse(attr, {}) : attr || {};
    const keep = {};
    for (const k of ["landing", "ref", "utm_source", "utm_medium", "utm_campaign", "utm_term", "gclid", "gbraid", "wbraid", "fbclid", "msclkid", "ts"]) if (a[k] != null && a[k] !== "") keep[k] = String(a[k]).slice(0, 300);
    await env.CRM_DB.prepare(`INSERT INTO mk_leads (source, channel, name, phone, email, address, service, details, sm8_uuid, attr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(source, channelOf(keep), lead.name || null, lead.phone || null, lead.email || null, lead.address || null, lead.service || null, (lead.details || "").slice(0, 2000) || null, sm8_uuid || null, JSON.stringify(keep)).run();
  } catch (e) { console.log("logLead", String(e)); }
}

async function listLeads(env, url) {
  const days = Math.min(400, Math.max(1, Number(url.searchParams.get("days")) || 30)), since = daysAgo(days);
  const rows = (await env.CRM_DB.prepare(`SELECT l.*, j.id AS job_id, j.job_no, j.status AS job_status FROM mk_leads l
      LEFT JOIN crm_jobs j ON j.sm8_uuid = l.sm8_uuid AND l.sm8_uuid IS NOT NULL
      WHERE l.created_at >= ? ORDER BY l.id DESC LIMIT 500`).bind(since).all()).results;
  // Booked value of each linked job (estimate/invoice total).
  for (const r of rows) {
    r.attr = parse(r.attr, {});
    if (r.job_id) { try { const t = await jobTotals(env, r.job_id); r.job_total = r2(t.totals.total); r.job_paid = r2(t.totals.paid); } catch { r.job_total = null; } }
  }
  const by = {};
  for (const r of rows) {
    const c = (by[r.channel || "Not tracked"] ||= { channel: r.channel || "Not tracked", leads: 0, booked: 0, value: 0 });
    c.leads++;
    if (r.job_id && /work order|completed|invoice/i.test(r.job_status || "")) { c.booked++; c.value = r2(c.value + (r.job_total || 0)); }
  }
  return json({ leads: rows, channels: Object.values(by).sort((a, b) => b.leads - a.leads), days });
}

async function saveLead(request, env, id) {
  const b = (await readJson(request)) || {};
  const STAT = ["new", "contacted", "booked", "not a fit", "spam"];
  if (b.status !== undefined && !STAT.includes(b.status)) return bad("Pick a status.");
  await env.CRM_DB.prepare("UPDATE mk_leads SET status = COALESCE(?, status), notes = COALESCE(?, notes) WHERE id = ?")
    .bind(b.status ?? null, b.notes !== undefined ? clean(b.notes, 2000) : null, id).run();
  return json({ ok: true });
}

/* ================================================================== Google */

const G_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/adwords", "https://www.googleapis.com/auth/business.manage",
  "https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly"];
const gKeys = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const G_TOKEN = () => "https://oauth2.googleapis.com/token";
async function gState(env) { return parse(await getSetting(env, "mk_google"), {}); }
async function gSave(env, v) { await setSetting(env, "mk_google", JSON.stringify(v)); }

async function gToken(env) {
  const s = await gState(env);
  if (!s.refresh_token) throw new Stop("Google isn't connected yet.", 409);
  if (s.access_token && s.expires_at > Date.now() + 60e3) return s.access_token;
  const res = await fetch(env.GOOGLE_TOKEN_URL || G_TOKEN(), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: s.refresh_token, grant_type: "refresh_token" }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Stop(d.error === "invalid_grant" ? "The Google sign-in has expired. Connect Google again." : `Google sign-in: ${d.error_description || d.error || res.status}`, 409);
  s.access_token = d.access_token; s.expires_at = Date.now() + (d.expires_in || 3600) * 1000;
  await gSave(env, s);
  return s.access_token;
}
async function gFetch(env, url, { method = "GET", body, headers = {} } = {}) {
  const t = await gToken(env);
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${t}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (Array.isArray(d) ? d[0] : d).error || {};
    const det = (e.details || []).map((x) => (x.errors || []).map((y) => y.message).join(" ")).join(" ");
    const err = new Stop(`${e.message || res.status}${det ? " " + det : ""}`.slice(0, 400), res.status);
    err.status = res.status; throw err;
  }
  return d;
}
const G = (env, k, def) => (env[k] || def).replace(/\/$/, "");
const ADS = (env) => G(env, "GOOGLE_ADS_URL", "https://googleads.googleapis.com");

// Google Ads API versions retire about a year after release, so try the newest few and remember the one that works.
let adsVer = null;
const ADS_VERSIONS = ["v24", "v23", "v22", "v21", "v20"];
async function adsCall(env, path, body) {
  if (!env.GOOGLE_ADS_DEVELOPER_TOKEN) throw new Stop("Google Ads needs its developer token (GOOGLE_ADS_DEVELOPER_TOKEN).", 409);
  const s = await gState(env);
  const headers = { "developer-token": env.GOOGLE_ADS_DEVELOPER_TOKEN };
  const mgr = (s.picks && s.picks.ads && s.picks.ads.manager) || env.GOOGLE_ADS_LOGIN_CUSTOMER_ID;
  if (mgr) headers["login-customer-id"] = String(mgr).replace(/\D/g, "");
  const list = env.GOOGLE_ADS_API_VERSION ? [env.GOOGLE_ADS_API_VERSION] : adsVer ? [adsVer, ...ADS_VERSIONS.filter((v) => v !== adsVer)] : ADS_VERSIONS;
  let last;
  for (const v of list) {
    try { const d = await gFetch(env, `${ADS(env)}/${v}/${path}`, { method: body ? "POST" : "GET", body, headers }); adsVer = v; return d; }
    catch (e) { last = e; if (e.status !== 404) throw e; }
  }
  throw last;
}
async function gaql(env, customer, query) {
  const out = []; let pageToken;
  for (let i = 0; i < 10; i++) {
    const d = await adsCall(env, `customers/${customer}/googleAds:search`, { query, ...(pageToken ? { pageToken } : {}) });
    out.push(...(d.results || [])); pageToken = d.nextPageToken; if (!pageToken) break;
  }
  return out;
}

async function googleConnect(env, user, url) {
  if (user.role !== "admin") return bad("Only an admin can connect Google.", 403);
  if (!gKeys(env)) return bad("Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Cloudflare first.", 409);
  const state = randomToken(18);
  await setSetting(env, "mk_oauth_state", JSON.stringify({ state, kind: "google", user: user.id, at: Date.now() }));
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/api/marketing/public/google/callback`, response_type: "code",
    scope: G_SCOPES.join(" "), access_type: "offline", prompt: "consent", include_granted_scopes: "true", state });
  return Response.redirect(`${env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth"}?${q}`, 302);
}
async function checkState(env, url, kind) {
  const st = parse(await getSetting(env, "mk_oauth_state"), {});
  if (!st.state || st.state !== url.searchParams.get("state") || st.kind !== kind || Date.now() - st.at > 20 * 60e3) throw new Stop("That sign-in link has expired. Start again from the Marketing app.");
  await setSetting(env, "mk_oauth_state", "{}");
  return st;
}
const back = (url, msg) => Response.redirect(`${url.origin}/marketing/#/connect?msg=${encodeURIComponent(msg)}`, 302);
async function googleCallback(env, url) {
  try {
    await checkState(env, url, "google");
    if (url.searchParams.get("error")) return back(url, "Google sign-in was cancelled.");
    const res = await fetch(env.GOOGLE_TOKEN_URL || G_TOKEN(), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: url.searchParams.get("code") || "", client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${url.origin}/api/marketing/public/google/callback`, grant_type: "authorization_code" }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.refresh_token) return back(url, `Google didn't connect: ${d.error_description || d.error || "no long-term access was given"}.`);
    let email = null;
    try { const u = await (await fetch(env.GOOGLE_USERINFO_URL || "https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${d.access_token}` } })).json(); email = u.email || null; } catch {}
    const old = await gState(env);
    await gSave(env, { refresh_token: d.refresh_token, access_token: d.access_token, expires_at: Date.now() + (d.expires_in || 3600) * 1000, scope: d.scope, email, connected_at: new Date().toISOString(), picks: old.picks || {} });
    return back(url, "Google is connected. Now pick the accounts below.");
  } catch (e) { return back(url, String(e.message || e)); }
}

// What this Google login can see, so the owner picks the right ad account, location, property and site.
async function googleOptions(env) {
  const out = { ads: [], gbp: [], ga: [], sc: [], errors: {} };
  const step = async (k, fn) => { try { await fn(); } catch (e) { out.errors[k] = String(e.message || e); } };
  await Promise.all([
    step("ads", async () => {
      const d = await adsCall(env, "customers:listAccessibleCustomers");
      for (const rn of (d.resourceNames || []).slice(0, 25)) {
        const id = rn.split("/")[1];
        try { const r = await gaql(env, id, "SELECT customer.id, customer.descriptive_name, customer.manager FROM customer LIMIT 1"); const c = r[0] && r[0].customer;
          out.ads.push({ id, name: (c && c.descriptiveName) || id, manager: !!(c && c.manager) });
        } catch { out.ads.push({ id, name: id }); }
      }
    }),
    step("gbp", async () => {
      const a = await gFetch(env, `${G(env, "GBP_ACCOUNTS_URL", "https://mybusinessaccountmanagement.googleapis.com")}/v1/accounts`);
      for (const acc of a.accounts || []) {
        const l = await gFetch(env, `${G(env, "GBP_INFO_URL", "https://mybusinessbusinessinformation.googleapis.com")}/v1/${acc.name}/locations?readMask=name,title,storefrontAddress&pageSize=100`);
        for (const loc of l.locations || []) out.gbp.push({ account: acc.name, location: loc.name, title: loc.title, address: loc.storefrontAddress ? [loc.storefrontAddress.addressLines && loc.storefrontAddress.addressLines[0], loc.storefrontAddress.locality].filter(Boolean).join(", ") : "" });
      }
    }),
    step("ga", async () => {
      const d = await gFetch(env, `${G(env, "GA_ADMIN_URL", "https://analyticsadmin.googleapis.com")}/v1beta/accountSummaries?pageSize=200`);
      for (const a of d.accountSummaries || []) for (const p of a.propertySummaries || []) out.ga.push({ property: p.property, name: `${p.displayName} (${a.displayName})` });
    }),
    step("sc", async () => {
      const d = await gFetch(env, `${G(env, "SC_URL", "https://www.googleapis.com")}/webmasters/v3/sites`);
      for (const s of d.siteEntry || []) if (s.permissionLevel !== "siteUnverifiedUser") out.sc.push({ site: s.siteUrl });
    }),
  ]);
  return out;
}

async function googleData(env, picks, from, to) {
  const out = {};
  const step = async (k, fn) => { try { out[k] = { ok: true, ...(await fn()) }; } catch (e) { out[k] = { ok: false, error: String(e.message || e) }; } };
  const jobs = [];
  if (picks.ads) {
    const cid = String(picks.ads.id).replace(/\D/g, "");
    jobs.push(step("ads", async () => {
      const rows = await gaql(env, cid, `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, metrics.cost_micros, metrics.clicks, metrics.impressions,
          metrics.conversions, metrics.phone_calls FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}' AND metrics.impressions > 0`);
      const camps = rows.map((r) => ({ name: r.campaign.name, status: r.campaign.status, type: r.campaign.advertisingChannelType, cost: r2((Number(r.metrics.costMicros) || 0) / 1e6),
        clicks: Number(r.metrics.clicks) || 0, impressions: Number(r.metrics.impressions) || 0, conversions: r2(r.metrics.conversions), calls: Number(r.metrics.phoneCalls) || 0 })).sort((a, b) => b.cost - a.cost);
      const sum = (k) => r2(camps.reduce((t, c) => t + (c[k] || 0), 0));
      return { campaigns: camps, cost: sum("cost"), clicks: sum("clicks"), impressions: sum("impressions"), conversions: sum("conversions"), calls: sum("calls"),
        lsa_cost: r2(camps.filter((c) => c.type === "LOCAL_SERVICES").reduce((t, c) => t + c.cost, 0)) };
    }));
    jobs.push(step("lsa", async () => {
      const rows = await gaql(env, cid, `SELECT local_services_lead.id, local_services_lead.lead_type, local_services_lead.category_id, local_services_lead.service_id,
          local_services_lead.lead_status, local_services_lead.creation_date_time, local_services_lead.lead_charged, local_services_lead.contact_details
          FROM local_services_lead WHERE local_services_lead.creation_date_time >= '${from} 00:00:00' AND local_services_lead.creation_date_time <= '${to} 23:59:59'`);
      const leads = rows.map((r) => { const l = r.localServicesLead || {}; return { id: l.id, type: l.leadType, status: l.leadStatus, at: l.creationDateTime, charged: !!l.leadCharged, service: l.serviceId,
        phone: l.contactDetails && l.contactDetails.phoneNumber, name: l.contactDetails && l.contactDetails.consumerName }; });
      return { leads, count: leads.length, charged: leads.filter((l) => l.charged).length };
    }));
  }
  if (picks.gbp) jobs.push(step("gbp", async () => {
    const f = new Date(from + "T12:00:00Z"), t = new Date(to + "T12:00:00Z");
    const q = new URLSearchParams();
    for (const m of ["CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH", "BUSINESS_IMPRESSIONS_MOBILE_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH"]) q.append("dailyMetrics", m);
    q.set("dailyRange.startDate.year", f.getUTCFullYear()); q.set("dailyRange.startDate.month", f.getUTCMonth() + 1); q.set("dailyRange.startDate.day", f.getUTCDate());
    q.set("dailyRange.endDate.year", t.getUTCFullYear()); q.set("dailyRange.endDate.month", t.getUTCMonth() + 1); q.set("dailyRange.endDate.day", t.getUTCDate());
    const d = await gFetch(env, `${G(env, "GBP_PERF_URL", "https://businessprofileperformance.googleapis.com")}/v1/${picks.gbp.location}:fetchMultiDailyMetricsTimeSeries?${q}`);
    const tot = {};
    for (const s of d.multiDailyMetricTimeSeries || []) for (const x of s.dailyMetricTimeSeries || []) tot[x.dailyMetric] = (x.timeSeries && x.timeSeries.datedValues || []).reduce((a, v) => a + (Number(v.value) || 0), 0);
    let rating = null, reviews = null;
    try { const r = await gFetch(env, `${G(env, "GBP_V4_URL", "https://mybusiness.googleapis.com")}/v4/${picks.gbp.account}/${picks.gbp.location}/reviews?pageSize=1`); rating = r.averageRating ?? null; reviews = r.totalReviewCount ?? null; } catch {}
    return { calls: tot.CALL_CLICKS || 0, website: tot.WEBSITE_CLICKS || 0, directions: tot.BUSINESS_DIRECTION_REQUESTS || 0,
      views: (tot.BUSINESS_IMPRESSIONS_DESKTOP_MAPS || 0) + (tot.BUSINESS_IMPRESSIONS_DESKTOP_SEARCH || 0) + (tot.BUSINESS_IMPRESSIONS_MOBILE_MAPS || 0) + (tot.BUSINESS_IMPRESSIONS_MOBILE_SEARCH || 0), rating, reviews };
  }));
  if (picks.ga) jobs.push(step("ga", async () => {
    const d = await gFetch(env, `${G(env, "GA_DATA_URL", "https://analyticsdata.googleapis.com")}/v1beta/${picks.ga.property}:runReport`, { method: "POST", body: {
      dateRanges: [{ startDate: from, endDate: to }], dimensions: [{ name: "sessionDefaultChannelGroup" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "keyEvents" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 12 } });
    const rows = (d.rows || []).map((r) => ({ channel: r.dimensionValues[0].value, sessions: Number(r.metricValues[0].value), users: Number(r.metricValues[1].value), key_events: Number(r.metricValues[2].value) }));
    return { rows, sessions: rows.reduce((a, r) => a + r.sessions, 0), users: rows.reduce((a, r) => a + r.users, 0), key_events: rows.reduce((a, r) => a + r.key_events, 0) };
  }));
  if (picks.sc) jobs.push(step("sc", async () => {
    const d = await gFetch(env, `${G(env, "SC_URL", "https://www.googleapis.com")}/webmasters/v3/sites/${encodeURIComponent(picks.sc.site)}/searchAnalytics/query`, { method: "POST",
      body: { startDate: from, endDate: to, dimensions: ["query"], rowLimit: 15 } });
    const rows = (d.rows || []).map((r) => ({ query: r.keys[0], clicks: r.clicks, impressions: r.impressions, position: Math.round(r.position * 10) / 10 }));
    return { rows, clicks: rows.reduce((a, r) => a + r.clicks, 0) };
  }));
  await Promise.all(jobs);
  return out;
}

/* ================================================================== Meta (Facebook / Instagram) */

const META_VER = (env) => env.META_API_VERSION || "v23.0";
const GRAPH = (env) => `${(env.META_GRAPH_URL || "https://graph.facebook.com").replace(/\/$/, "")}/${META_VER(env)}`;
const mKeys = (env) => !!(env.META_APP_ID && env.META_APP_SECRET);
async function mState(env) { return parse(await getSetting(env, "mk_meta"), {}); }
async function mSave(env, v) { await setSetting(env, "mk_meta", JSON.stringify(v)); }
async function graph(env, path, { token, method = "GET", params = {} } = {}) {
  const q = new URLSearchParams({ ...params, access_token: token });
  const res = await fetch(`${GRAPH(env)}/${path}${method === "GET" ? "?" + q : ""}`, method === "GET" ? {} : { method, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: q });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || d.error) throw new Stop(`Facebook: ${(d.error && (d.error.error_user_msg || d.error.message)) || res.status}`, res.status === 190 ? 409 : res.status);
  return d;
}
const META_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_read_user_content", "pages_manage_engagement", "read_insights",
  "instagram_basic", "instagram_content_publish", "ads_read", "business_management"];

async function metaConnect(env, user, url) {
  if (user.role !== "admin") return bad("Only an admin can connect Facebook.", 403);
  if (!mKeys(env)) return bad("Add META_APP_ID and META_APP_SECRET in Cloudflare first.", 409);
  const state = randomToken(18);
  await setSetting(env, "mk_oauth_state", JSON.stringify({ state, kind: "meta", user: user.id, at: Date.now() }));
  const q = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: `${url.origin}/api/marketing/public/meta/callback`, state, scope: META_SCOPES.join(","), response_type: "code" });
  return Response.redirect(`${env.META_DIALOG_URL || "https://www.facebook.com/" + META_VER(env) + "/dialog/oauth"}?${q}`, 302);
}
async function metaCallback(env, url) {
  try {
    await checkState(env, url, "meta");
    if (url.searchParams.get("error")) return back(url, "Facebook sign-in was cancelled.");
    const base = { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET };
    const short = await (await fetch(`${GRAPH(env)}/oauth/access_token?${new URLSearchParams({ ...base, redirect_uri: `${url.origin}/api/marketing/public/meta/callback`, code: url.searchParams.get("code") || "" })}`)).json();
    if (!short.access_token) return back(url, `Facebook didn't connect: ${(short.error && short.error.message) || "no access token"}.`);
    const long = await (await fetch(`${GRAPH(env)}/oauth/access_token?${new URLSearchParams({ ...base, grant_type: "fb_exchange_token", fb_exchange_token: short.access_token })}`)).json();
    const token = long.access_token || short.access_token;
    let name = null; try { name = (await graph(env, "me", { token, params: { fields: "name" } })).name; } catch {}
    const old = await mState(env);
    await mSave(env, { user_token: token, expires_at: long.expires_in ? Date.now() + long.expires_in * 1000 : null, name, connected_at: new Date().toISOString(), picks: old.picks || {} });
    return back(url, "Facebook is connected. Now pick the Page and ad account below.");
  } catch (e) { return back(url, String(e.message || e)); }
}
async function metaOptions(env) {
  const s = await mState(env), out = { pages: [], ads: [], errors: {} };
  if (!s.user_token) throw new Stop("Facebook isn't connected yet.", 409);
  try {
    const p = await graph(env, "me/accounts", { token: s.user_token, params: { fields: "id,name,instagram_business_account{id,username}", limit: "100" } });
    out.pages = (p.data || []).map((x) => ({ id: x.id, name: x.name, ig: x.instagram_business_account ? { id: x.instagram_business_account.id, username: x.instagram_business_account.username } : null }));
  } catch (e) { out.errors.pages = String(e.message || e); }
  try {
    const a = await graph(env, "me/adaccounts", { token: s.user_token, params: { fields: "id,name,account_status", limit: "100" } });
    out.ads = (a.data || []).map((x) => ({ id: x.id, name: x.name, active: x.account_status === 1 }));
  } catch (e) { out.errors.ads = String(e.message || e); }
  return out;
}
// A Page's own token (posting and reading reviews need it).
async function pageToken(env) {
  const s = await mState(env), p = s.picks && s.picks.page;
  if (!s.user_token || !p) throw new Stop("Pick a Facebook Page under Connections first.", 409);
  const d = await graph(env, p.id, { token: s.user_token, params: { fields: "access_token" } });
  return { id: p.id, token: d.access_token, ig: s.picks.ig || null };
}
async function metaData(env, from, to) {
  const s = await mState(env), out = {};
  if (!s.user_token) return out;
  const step = async (k, fn) => { try { out[k] = { ok: true, ...(await fn()) }; } catch (e) { out[k] = { ok: false, error: String(e.message || e) }; } };
  const jobs = [];
  if (s.picks && s.picks.page) jobs.push(step("fb", async () => {
    const pt = await pageToken(env);
    const d = await graph(env, pt.id, { token: pt.token, params: { fields: "name,followers_count,fan_count,overall_star_rating,rating_count,link" } });
    let ig = null;
    if (pt.ig) { try { const x = await graph(env, pt.ig.id, { token: pt.token, params: { fields: "username,followers_count,media_count" } }); ig = { username: x.username, followers: x.followers_count, posts: x.media_count }; } catch (e) { ig = { error: String(e.message || e) }; } }
    return { name: d.name, followers: d.followers_count ?? d.fan_count ?? null, rating: d.overall_star_rating ?? null, reviews: d.rating_count ?? null, link: d.link, ig };
  }));
  if (s.picks && s.picks.ad) jobs.push(step("fbads", async () => {
    const d = await graph(env, `${s.picks.ad.id}/insights`, { token: s.user_token, params: { fields: "spend,impressions,clicks,reach,actions", time_range: JSON.stringify({ since: from, until: to }) } });
    const r = (d.data || [])[0] || {};
    const act = (k) => Number(((r.actions || []).find((a) => a.action_type === k) || {}).value || 0);
    return { cost: r2(r.spend), impressions: Number(r.impressions || 0), clicks: Number(r.clicks || 0), reach: Number(r.reach || 0), leads: act("lead") + act("onsite_conversion.lead_grouped"), calls: act("click_to_call_call_confirm") };
  }));
  await Promise.all(jobs);
  return out;
}

/* ================================================================== dashboard */

async function dashboard(env, url) {
  const days = Math.min(400, Math.max(1, Number(url.searchParams.get("days")) || 30));
  const from = daysAgo(days - 1), to = nyToday();
  const key = new Request(`https://mk-cache.internal/dash/${days}/${to}`), cache = caches.default;
  if (url.searchParams.get("fresh") !== "1") { const hit = await cache.match(key).catch(() => null); if (hit) return hit; }
  const g = await gState(env), m = await mState(env);
  const [gd, md, own] = await Promise.all([
    g.refresh_token ? googleData(env, g.picks || {}, from, to) : {},
    m.user_token ? metaData(env, from, to) : {},
    (async () => {
      const rows = (await env.CRM_DB.prepare(`SELECT l.channel, l.sm8_uuid, j.id AS job_id, j.status FROM mk_leads l LEFT JOIN crm_jobs j ON j.sm8_uuid = l.sm8_uuid AND l.sm8_uuid IS NOT NULL WHERE l.created_at >= ? AND l.status <> 'spam'`).bind(from).all()).results;
      const by = {};
      for (const r of rows) { const c = (by[r.channel || "Not tracked"] ||= { leads: 0, booked: 0, value: 0 }); c.leads++; if (r.job_id && /work order|completed|invoice/i.test(r.status || "")) { c.booked++; try { c.value = r2(c.value + (await jobTotals(env, r.job_id)).totals.total); } catch {} } }
      return { total: rows.length, by };
    })(),
  ]);
  const resp = json({ days, from, to, google: gd, meta: md, leads: own, at: new Date().toISOString() });
  const c = resp.clone(); c.headers.set("Cache-Control", "public, max-age=1800"); await cache.put(key, c).catch(() => {});
  return resp;
}

/* ================================================================== reviews */

async function reviews(env) {
  const out = { google: { ok: false }, facebook: { ok: false }, items: [] };
  const g = await gState(env), m = await mState(env);
  if (g.refresh_token && g.picks && g.picks.gbp) {
    try {
      const d = await gFetch(env, `${G(env, "GBP_V4_URL", "https://mybusiness.googleapis.com")}/v4/${g.picks.gbp.account}/${g.picks.gbp.location}/reviews?pageSize=50&orderBy=updateTime desc`);
      const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
      out.google = { ok: true, rating: d.averageRating ?? null, total: d.totalReviewCount ?? null };
      for (const r of d.reviews || []) out.items.push({ where: "google", id: r.name, who: r.reviewer && r.reviewer.displayName, stars: STARS[r.starRating] || null, text: r.comment || "", at: r.createTime,
        reply: r.reviewReply ? { text: r.reviewReply.comment, at: r.reviewReply.updateTime } : null });
    } catch (e) { out.google = { ok: false, error: String(e.message || e) }; }
  }
  if (m.user_token && m.picks && m.picks.page) {
    try {
      const pt = await pageToken(env);
      const d = await graph(env, `${pt.id}/ratings`, { token: pt.token, params: { fields: "created_time,recommendation_type,review_text,rating,open_graph_story{id,comments.limit(5){message,from,created_time}}", limit: "50" } });
      out.facebook = { ok: true };
      for (const r of d.data || []) {
        const story = r.open_graph_story || {}, mine = ((story.comments && story.comments.data) || []).find((c) => c.from && c.from.id === pt.id);
        out.items.push({ where: "facebook", id: story.id || null, who: null, stars: r.rating || null, recommends: r.recommendation_type || null, text: r.review_text || "", at: r.created_time,
          reply: mine ? { text: mine.message, at: mine.created_time } : null });
      }
    } catch (e) { out.facebook = { ok: false, error: String(e.message || e) }; }
  }
  out.items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return json(out);
}

async function draftReply(request, env) {
  const b = (await readJson(request)) || {};
  const system = `You write replies to online reviews for Septic Specialists LLC, a family-owned septic company in Jacksonville and St. Augustine, Florida (pumping, inspections, repairs, drain fields, new systems).
Rules: warm, short (2–4 sentences), sound like a real local owner, not a template. Thank them by first name if given. For praise, mention the specific thing they liked.
For a complaint: stay calm, don't argue or admit fault or legal liability, don't discuss prices or private details, apologize for the experience, and invite them to call the office at (904) 999-0087 to make it right.
Never invent facts about the job. No hashtags, no emojis. Sign off "– The Septic Specialists team". Plain text only.`;
  const prompt = `Review (${b.stars ? b.stars + " stars" : b.recommends === "negative" ? "doesn't recommend" : "recommends"}${b.who ? `, from ${b.who}` : ""}):\n${String(b.text || "(no text, rating only)").slice(0, 3000)}\n${b.hint ? `\nOwner's note for the reply: ${String(b.hint).slice(0, 500)}` : ""}\nWrite the reply.`;
  return json({ draft: (await claudeText(env, system, prompt, 400)).trim() });
}

async function postReply(request, env) {
  const b = (await readJson(request)) || {}, text = clean(b.text, 4000);
  if (!text) return bad("Write the reply first.");
  if (b.where === "google") {
    const g = await gState(env);
    if (!/^accounts\/\d+\/locations\/\d+\/reviews\/[\w-]+$/.test(String(b.id || ""))) return bad("That review can't be found.");
    if (!g.picks || !g.picks.gbp || !String(b.id).startsWith(`${g.picks.gbp.account}/${g.picks.gbp.location}/`)) return bad("That review isn't on the connected Business Profile.");
    await gFetch(env, `${G(env, "GBP_V4_URL", "https://mybusiness.googleapis.com")}/v4/${b.id}/reply`, { method: "PUT", body: { comment: text } });
    return json({ ok: true });
  }
  if (b.where === "facebook") {
    if (!/^\d+(_\d+)?$/.test(String(b.id || ""))) return bad("Facebook doesn't allow a reply to this review from here. Reply on the Page.");
    const pt = await pageToken(env);
    await graph(env, `${b.id}/comments`, { token: pt.token, method: "POST", params: { message: text } });
    return json({ ok: true });
  }
  return bad("Pick a review.");
}

/* ================================================================== posts */

const PHOTO_MAX = 8 * 1024 * 1024;
async function uploadPhoto(request, env) {
  const fd = await request.formData().catch(() => null), f = fd && fd.get("photo");
  if (!f || typeof f === "string") return bad("Pick a photo.");
  if (!/^image\/(jpeg|png|webp)$/i.test(f.type)) return bad("Use a JPG, PNG or WebP photo.");
  if (f.size > PHOTO_MAX) return bad("That photo is over 8 MB. Use a smaller one.");
  const key = `mk/${randomToken(16)}.${f.type.split("/")[1].replace("jpeg", "jpg")}`;
  await env.CRM_FILES.put(key, f.stream(), { httpMetadata: { contentType: f.type } });
  return json({ key, url: `/api/marketing/public/photo/${key.slice(3)}` });
}
async function publicPhoto(env, name) {
  if (!/^[\w-]{10,80}\.(jpg|png|webp)$/.test(name)) return bad("Not found", 404);
  const obj = await env.CRM_FILES.get("mk/" + name);
  if (!obj) return bad("Not found", 404);
  return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata && obj.httpMetadata.contentType || "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
}

async function draftPost(request, env) {
  const b = (await readJson(request)) || {};
  const system = `You write social posts for Septic Specialists LLC, a family-owned septic company serving Jacksonville, St. Augustine and Northeast Florida (pumping, inspections, repairs, drain fields, new systems, ATU maintenance). Phone (904) 999-0087, septicspecialistsllc.com.
Write ONE post that works on Google Business Profile, Facebook and Instagram: 60–120 words, friendly and plain, useful to a homeowner (a tip, a job we just did, a season reminder), one clear call to action.
No made-up prices, promotions, statistics, awards or customer names. Up to 2 emojis and up to 4 local hashtags at the end. Plain text only.`;
  return json({ draft: (await claudeText(env, system, `What the post is about: ${String(b.topic || "a helpful septic care tip for this time of year").slice(0, 1500)}${b.current ? `\n\nImprove this draft, keep what's true:\n${String(b.current).slice(0, 2000)}` : ""}`, 500)).trim() });
}

async function publishPost(request, env, user, url) {
  const b = (await readJson(request)) || {}, text = clean(b.text, 3000);
  const to = Array.isArray(b.to) ? b.to.filter((x) => ["gbp", "fb", "ig"].includes(x)) : [];
  if (!text) return bad("Write the post first.");
  if (!to.length) return bad("Pick where to post it.");
  const photo = b.photo && /^mk\/[\w-]{10,80}\.(jpg|png|webp)$/.test(b.photo) ? b.photo : null;
  if (to.includes("ig") && !photo) return bad("Instagram needs a photo.");
  const photoUrl = photo ? `${url.origin}/api/marketing/public/photo/${photo.slice(3)}` : null;
  const cta = ["CALL", "LEARN_MORE", "BOOK"].includes(b.cta) ? b.cta : null, link = b.link && /^https:\/\//.test(b.link) ? String(b.link).slice(0, 500) : "https://septicspecialistsllc.com/";
  await ensureSchema(env);
  const results = {};
  const run = async (k, fn) => { try { results[k] = { ok: true, ...(await fn()) }; } catch (e) { results[k] = { ok: false, error: String(e.message || e) }; } };
  const jobs = [];
  if (to.includes("gbp")) jobs.push(run("gbp", async () => {
    const g = await gState(env); if (!g.picks || !g.picks.gbp) throw new Stop("Pick a Business Profile location under Connections first.");
    const body = { languageCode: "en-US", summary: text.slice(0, 1500), topicType: "STANDARD" };
    if (cta) body.callToAction = cta === "CALL" ? { actionType: "CALL" } : { actionType: cta, url: link };
    if (photoUrl) body.media = [{ mediaFormat: "PHOTO", sourceUrl: photoUrl }];
    const d = await gFetch(env, `${G(env, "GBP_V4_URL", "https://mybusiness.googleapis.com")}/v4/${g.picks.gbp.account}/${g.picks.gbp.location}/localPosts`, { method: "POST", body });
    return { id: d.name, link: d.searchUrl || null };
  }));
  if (to.includes("fb") || to.includes("ig")) {
    let pt = null;
    try { pt = await pageToken(env); } catch (e) { for (const k of to.filter((x) => x !== "gbp")) results[k] = { ok: false, error: String(e.message || e) }; }
    if (pt && to.includes("fb")) jobs.push(run("fb", async () => {
      const d = photoUrl ? await graph(env, `${pt.id}/photos`, { token: pt.token, method: "POST", params: { url: photoUrl, caption: text } })
        : await graph(env, `${pt.id}/feed`, { token: pt.token, method: "POST", params: { message: text, link } });
      return { id: d.post_id || d.id, link: `https://www.facebook.com/${d.post_id || d.id}` };
    }));
    if (pt && to.includes("ig")) jobs.push(run("ig", async () => {
      if (!pt.ig) throw new Stop("No Instagram business account is linked to that Facebook Page.");
      const c = await graph(env, `${pt.ig.id}/media`, { token: pt.token, method: "POST", params: { image_url: photoUrl, caption: text } });
      for (let i = 0; i < 6; i++) { // Instagram processes the photo first
        const st = await graph(env, c.id, { token: pt.token, params: { fields: "status_code" } }).catch(() => ({}));
        if (st.status_code === "FINISHED" || !st.status_code) break;
        if (st.status_code === "ERROR") throw new Stop("Instagram couldn't use that photo.");
        await new Promise((r) => setTimeout(r, 2000));
      }
      const p = await graph(env, `${pt.ig.id}/media_publish`, { token: pt.token, method: "POST", params: { creation_id: c.id } });
      return { id: p.id };
    }));
  }
  await Promise.all(jobs);
  await env.CRM_DB.prepare("INSERT INTO mk_posts (created_by, text, photo, cta, link, results) VALUES (?, ?, ?, ?, ?, ?)").bind(user.name, text, photo, cta, link, JSON.stringify(results)).run();
  return json({ results });
}
async function listPosts(env) {
  const rows = (await env.CRM_DB.prepare("SELECT * FROM mk_posts ORDER BY id DESC LIMIT 50").all()).results;
  return json({ posts: rows.map((p) => ({ ...p, results: parse(p.results, {}), photo_url: p.photo ? `/api/marketing/public/photo/${p.photo.slice(3)}` : null })) });
}

/* ================================================================== connections */

async function me(env, user) {
  const g = await gState(env), m = await mState(env);
  return json({ user: { name: user.name, admin: user.role === "admin" }, ai: !!env.ANTHROPIC_API_KEY,
    google: { keys: gKeys(env), ads_token: !!env.GOOGLE_ADS_DEVELOPER_TOKEN, connected: !!g.refresh_token, email: g.email || null, at: g.connected_at || null, picks: g.picks || {} },
    meta: { keys: mKeys(env), connected: !!m.user_token, name: m.name || null, at: m.connected_at || null, expires_at: m.expires_at || null,
      picks: m.picks ? { page: m.picks.page || null, ig: m.picks.ig || null, ad: m.picks.ad || null } : {} } });
}
async function savePicks(request, env, user, kind) {
  if (user.role !== "admin") return bad("Only an admin can change the connections.", 403);
  const b = (await readJson(request)) || {};
  if (kind === "google") {
    const g = await gState(env); if (!g.refresh_token) return bad("Connect Google first.", 409);
    const p = g.picks || {};
    for (const k of ["ads", "gbp", "ga", "sc"]) if (k in b) p[k] = b[k] && typeof b[k] === "object" ? b[k] : null;
    g.picks = p; await gSave(env, g);
  } else {
    const m = await mState(env); if (!m.user_token) return bad("Connect Facebook first.", 409);
    const p = m.picks || {};
    if ("page" in b) { p.page = b.page && b.page.id ? { id: String(b.page.id), name: String(b.page.name || "") } : null; p.ig = b.page && b.page.ig ? { id: String(b.page.ig.id), username: String(b.page.ig.username || "") } : null; }
    if ("ad" in b) p.ad = b.ad && b.ad.id ? { id: String(b.ad.id), name: String(b.ad.name || "") } : null;
    m.picks = p; await mSave(env, m);
  }
  return json({ ok: true });
}
async function disconnect(env, user, kind) {
  if (user.role !== "admin") return bad("Only an admin can disconnect.", 403);
  if (kind === "google") {
    const g = await gState(env);
    if (g.refresh_token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(g.refresh_token)}`, { method: "POST" }).catch(() => {});
    await setSetting(env, "mk_google", "{}");
  } else await setSetting(env, "mk_meta", "{}");
  return json({ ok: true });
}

// Portal tile counts.
export async function hubMarketing(env, user, out) {
  try {
    out.apps.marketing = !!(await accessOf(env, user)).apps.marketing;
    if (!out.apps.marketing) return;
    await ensureSchema(env);
    const r = await env.CRM_DB.prepare("SELECT COUNT(*) n, SUM(status = 'new') fresh FROM mk_leads WHERE created_at >= ?").bind(daysAgo(6)).first();
    out.marketing = { leads_week: r.n || 0, new_leads: r.fresh || 0 };
  } catch (e) { console.log("hub marketing", String(e)); }
}

/* ================================================================== routes */

export async function handleMarketing(request, env) {
  const url = new URL(request.url), path = url.pathname.replace(/^\/api\/marketing/, "") || "/", method = request.method;
  let m;
  try {
    if (!env.CRM_DB) return bad("The database isn't connected.", 503);
    // Public: sign-in returns (the owner's browser) and post photos (Google/Facebook fetch them).
    if ((m = path.match(/^\/public\/photo\/([\w.-]+)$/)) && method === "GET") return publicPhoto(env, m[1]);
    if (path === "/public/google/callback" && method === "GET") { await ensureSchema(env); return googleCallback(env, url); }
    if (path === "/public/meta/callback" && method === "GET") { await ensureSchema(env); return metaCallback(env, url); }
    if ((m = path.match(/^\/public\/hatch\/([0-9a-f]{64})$/)) && method === "POST") { await ensureSchema(env); return await hatchHook(request, env, m[1]); }
    const user = await currentUser(request, env);
    if (!user) return bad("Please log in.", 401);
    if (!(await accessOf(env, user)).apps.marketing) return bad("Your login doesn't have the Marketing app.", 403);
    if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) return bad("Forbidden", 403);
    await ensureSchema(env);
    if (path === "/me" && method === "GET") return me(env, user);
    if (path === "/dashboard" && method === "GET") return dashboard(env, url);
    if (path === "/leads" && method === "GET") return listLeads(env, url);
    if ((m = path.match(/^\/leads\/(\d+)$/)) && method === "PUT") return saveLead(request, env, +m[1]);
    if (path === "/reviews" && method === "GET") return reviews(env);
    if (path === "/reviews/draft" && method === "POST") return draftReply(request, env);
    if (path === "/reviews/reply" && method === "POST") return postReply(request, env);
    if (path === "/posts" && method === "GET") return listPosts(env);
    if (path === "/posts/draft" && method === "POST") return draftPost(request, env);
    if (path === "/posts" && method === "POST") return publishPost(request, env, user, url);
    if (path === "/photos" && method === "POST") return uploadPhoto(request, env);
    if (path === "/hatch" && method === "GET") return await hatchStatus(env, user, url);
    if (path === "/hatch/address" && method === "POST") return await hatchAddress(env, user, url);
    if (path === "/google/connect" && method === "GET") return googleConnect(env, user, url);
    if (path === "/google/options" && method === "GET") return json(await googleOptions(env));
    if (path === "/google/picks" && method === "PUT") return savePicks(request, env, user, "google");
    if (path === "/google/disconnect" && method === "POST") return disconnect(env, user, "google");
    if (path === "/meta/connect" && method === "GET") return metaConnect(env, user, url);
    if (path === "/meta/options" && method === "GET") return json(await metaOptions(env));
    if (path === "/meta/picks" && method === "PUT") return savePicks(request, env, user, "meta");
    if (path === "/meta/disconnect" && method === "POST") return disconnect(env, user, "meta");
    return bad("Not found", 404);
  } catch (e) {
    if (e instanceof Stop) return bad(e.message, e.code >= 400 && e.code < 600 ? e.code : 400);
    console.log("marketing", String(e && e.stack || e));
    return bad("Something went wrong: " + String(e.message || e).slice(0, 200), 500);
  }
}
