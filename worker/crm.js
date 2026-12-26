/**
 * Septic Specialists – CRM back end (replaces ServiceM8)
 *
 *   /crm/            the app (static files in /crm)
 *   /api/crm/*       this module
 *
 * Data: D1 database CRM_DB (septic-crm, schema crm-db/schema.sql); files in R2 bucket CRM_FILES.
 * Logins are the shared Permit Progress logins (users table in DB).
 *
 * Side-by-side with ServiceM8 (crm_settings.mode = 'sync', the default)
 *   - "Import from ServiceM8" copies everything over (staff, categories, badges, queues, templates,
 *     customers, contacts, jobs, job contacts, scheduled visits, notes, file list). Re-running it
 *     updates records instead of duplicating them. An hourly cron pulls in anything changed since.
 *   - Changes made here (status, queue, badges, notes, new jobs/customers, schedule) are also written to
 *     ServiceM8, so both stay in step until you switch over.
 *   - Things ServiceM8 doesn't have (permit link, schedule colours, check-in by our app) stay here only.
 * After cutover (mode = 'standalone') nothing is read from or written to ServiceM8.
 *
 * Who can do what
 *   admin, staff   everything (admin also runs the import and the cutover switch)
 *   crew           their own schedule; the jobs they're booked on: read, notes, photos, check in/out
 *   inspector      no access
 */
import {
  currentUser, json, bad, clean, nn, oneLine, validEmail, sameOrigin, readJson, randomToken, sendMail, mailHtml, mailText, esc,
} from "./permits.js";
import { hubStaff } from "./staff.js";
import { hubFleet } from "./fleet.js";
import { hubParalegal } from "./legal.js";
import { hubMarketing } from "./marketing.js";
import { hubService } from "./service.js";
import { hubNow } from "./frontpage.js";
import { accessOf } from "./staff.js";
import { syncWork, rekindVisit, closeByType, ensureWork } from "./workorders.js";
import { officeAssistant, claudeText } from "./assistant.js";
import { scanPermit, suggestEstimate } from "./permitscan.js";
import { parsePricing, parseRates, pricingFrom, priceLocked, repriceJob, syncLaborLine, saveRates, fillCosts } from "./pricing.js";
import { describeJob, autoQuote } from "./jobai.js";
import { permitMailIn, permitMailPage, permitMailKey, permitMailAct, permitMailNotifs, runPermitMail as readPermitMail } from "./permitmail.js";
import { listTemplates, jobLines, saveTemplate, editTemplate } from "./esttemplates.js";
import { handleTasks, dueTaskNotifications } from "./tasks.js";
import { handleAgents, agentNotifications } from "./agents.js";
import { permsFor, crmPermFor, jobOfPath, PERMS } from "./perms.js";
import * as PDFLibNS from "../crm/vendor/pdf-lib.min.js";
const PDFLib = PDFLibNS.PDFDocument ? PDFLibNS : PDFLibNS.default || globalThis.PDFLib;
import {
  stripeOn, publicPay, payQuote, payConfirm, surchargeLive, surchargeNotice, saveSurcharge, stripeWebhook, payLink, qboSummary, qboConnect, qboCallback, qboDisconnect, paymentsSetup, qboItems, qboSaveSettings,
  qboSyncJob, qboSyncPending, qboAfterInvoiceSent, qboAfterItemsChanged, qboAfterPayment, qboAfterPaymentDeleted,
} from "./payments.js";
import { tapInfo, tapToken, tapStart, tapQuote, tapDone, saveTap, safely } from "./tap.js";
import { collectVoice, collectKey, collectStatus, statementPage, collectionsOverview, saveCollectSettings, saveCustomerCollect, customerCollect, collectNow } from "./collections.js";

const TZ = "America/New_York";
const STATUSES = ["Quote", "Work Order", "Completed", "Unsuccessful"];
const MAX_FILE = 50 * 1024 * 1024;
const PAY_METHODS = ["Card", "Check", "Cash", "ACH / Bank transfer", "Financing", "Other"];
export const COMPANY = { name: "Septic Specialists LLC", phone: "(904) 999-0087", email: "info@septicspecialistsllc.com", web: "septicspecialistsllc.com" };
const PALETTE = ["#2E5A12", "#2F7FA8", "#A86A00", "#B4382B", "#6B4FA0", "#0E8A7A", "#C2551E", "#5A6652", "#8A6A3F", "#3D6FD1", "#9A3D7A", "#4D8B1F", "#1F6E5A", "#7A5C00", "#B0476A"];
// Import order matters: later resources look up earlier ones by ServiceM8 uuid.
const RESOURCES = ["staff", "category", "badge", "queue", "jobtemplate", "taxrate", "material", "company", "companycontact", "job", "jobcontact", "jobactivity", "jobmaterial", "jobpayment", "note", "attachment", "sms", "email"];
const SYNC_SKIP = new Set(["sms", "email"]); // no "changed since" filter: refreshed per job when it's opened instead
const RES_LABEL = {
  staff: "Staff", category: "Categories", badge: "Badges", queue: "Queues", jobtemplate: "Job templates", company: "Customers",
  companycontact: "Customer contacts", job: "Jobs", jobcontact: "Job contacts", jobactivity: "Schedule", note: "Notes", attachment: "File list",
  sms: "Texts", email: "Emails", taxrate: "Tax rates", material: "Materials (price list)", jobmaterial: "Job line items", jobpayment: "Payments",
};

// "Office view" = can see every job. Logins get their switches (role bundle + personal changes) on each request.
const isOffice = (u) => u && (u.perms ? !!u.perms.jobs_all : (u.role === "admin" || u.role === "staff"));
const can = (u, k) => !!(u && u.perms && u.perms[k]);
const isField = (u) => u && (u.role === "crew" || u.role === "driver");
async function loadPerms(env, user) {
  let raw = null;
  try { const r = await env.DB.prepare("SELECT access FROM users WHERE id = ?").bind(user.id).first(); raw = r && r.access; } catch {}
  user.perms = permsFor(user.role, raw);
  return user;
}
const isAdmin = (u) => u && u.role === "admin";
const canUse = (u) => u && ["admin", "staff", "crew", "driver"].includes(u.role);
const intOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
const numOrNull = (v) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const okDateTime = (s) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(String(s || ""));
const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
const sm8Date = (s) => (!s || String(s).startsWith("0000") ? null : String(s));
const fullName = (c) => [c.first, c.last].filter(Boolean).join(" ").trim();

// ServiceM8 times are Jacksonville local; the CRM's own timestamps are UTC. Convert local → UTC "YYYY-MM-DD HH:MM:SS".
export function nyToUtc(s) {
  if (!s || String(s).startsWith("0000")) return null;
  const guess = Date.parse(String(s).slice(0, 19).replace(" ", "T") + "Z");
  if (isNaN(guess)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asLocal = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  return new Date(guess - (asLocal - guess)).toISOString().slice(0, 19).replace("T", " ");
}
const utcNow = () => new Date().toISOString().slice(0, 19).replace("T", " ");

export function nyNowString() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export async function getSetting(env, key, dflt = null) {
  const r = await env.CRM_DB.prepare("SELECT value FROM crm_settings WHERE key = ?").bind(key).first();
  return r ? r.value : dflt;
}
export async function setSetting(env, key, value) {
  await env.CRM_DB.prepare("INSERT INTO crm_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value === null ? null : String(value)).run();
}
const syncOn = async (env) => !!env.SERVICEM8_API_KEY && (await getSetting(env, "mode", "sync")) === "sync";

async function runBatches(env, stmts, size = 80) {
  for (let i = 0; i < stmts.length; i += size) await env.CRM_DB.batch(stmts.slice(i, i + size));
}

/* ------------------------------------------------------------------ ServiceM8 */

async function sm8(env, method, path, body) {
  const res = await fetch((env.SERVICEM8_API_BASE || "https://api.servicem8.com/api_1.0/") + path, {
    method,
    headers: { "X-API-Key": env.SERVICEM8_API_KEY, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`ServiceM8 ${method} ${path.split("?")[0]}: ${res.status} ${(await res.text()).slice(0, 160)}`);
  return res;
}
// Best-effort write-through while running side by side. Returns a warning string on failure.
async function pushSM8(env, method, path, body) {
  if (!(await syncOn(env))) return { skipped: true };
  try {
    const res = await sm8(env, method, path, body);
    return { ok: true, uuid: res.headers.get("x-record-uuid") };
  } catch (e) {
    console.log("crm sm8 push failed", String(e));
    return { ok: false, warning: "Saved here, but ServiceM8 didn't take the change: " + String(e.message || e).slice(0, 160) };
  }
}

/* ------------------------------------------------------------------ router */

export async function handleCrm(request, env, ctx) {
  if (!env.CRM_DB || !env.DB) return bad("The CRM database isn't connected (CRM_DB binding missing).", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/crm/, "") || "/";
  await loadDepositDefault(env).catch(() => {});
  const method = request.method;
  if (method !== "GET" && method !== "HEAD" && !path.startsWith("/public/twilio/") && path !== "/public/stripe/webhook" && path !== "/public/permit-mail" && !sameOrigin(request)) return bad("Forbidden", 403);

  try {
    // Customer-facing quote / invoice link (no login; the token is random per job).
    let pm;
    if ((pm = path.match(/^\/public\/doc\/([0-9a-f]{64})$/)) && method === "GET") return publicDoc(env, pm[1], url);
    if ((pm = path.match(/^\/public\/doc\/([0-9a-f]{64})\/approve$/)) && method === "POST") return approveEstimate(request, env, pm[1], url, ctx);
    if (path === "/public/twilio/sms" && method === "POST") return twilioInbound(request, env, ctx);
    if (path === "/public/twilio/status" && method === "POST") return twilioStatus(request, env);
    // Online payments (Stripe) and the QuickBooks sign-in return (checked by its one-time state value).
    if ((pm = path.match(/^\/public\/pay\/([0-9a-f]{64})$/)) && method === "GET") return publicPay(env, pm[1], url);
    if ((pm = path.match(/^\/public\/pay\/([0-9a-f]{64})\/quote$/)) && method === "POST") return payQuote(request, env, pm[1]);
    if ((pm = path.match(/^\/public\/pay\/([0-9a-f]{64})\/confirm$/)) && method === "POST") return payConfirm(request, env, pm[1], url, ctx);
    if (path === "/public/permit-mail" && method === "POST") return permitMailIn(request, env);
    if (path === "/public/stripe/webhook" && method === "POST") return stripeWebhook(request, env, ctx);
    if (path === "/public/qbo/callback" && method === "GET") return qboCallback(env, url);
    // Payment reminder calls (Twilio voice) and the customer's "what you owe" page.
    if (path === "/public/twilio/collect/voice" && method === "POST") return collectVoice(request, env, url);
    if (path === "/public/twilio/collect/key" && method === "POST") return collectKey(request, env, url);
    if (path === "/public/twilio/collect/status" && method === "POST") return collectStatus(request, env);
    if ((pm = path.match(/^\/public\/statement\/([0-9a-f]{64})$/)) && method === "GET") return statementPage(env, pm[1], url);

    const user = await currentUser(request, env);
    if (!user) return bad("Please log in.", 401);
    await loadPerms(env, user);
    if (path === "/hub" && method === "GET") return hub(env, user);
    // Office routes: the login needs that switch, and without "See all jobs" only on jobs they're booked on.
    const need = crmPermFor(path, method);
    if (need) {
      if (!can(user, need)) return bad(`You don't have permission for that (${(PERMS.find((p) => p.key === need) || {}).label || need}). Ask the office.`, 403);
      if (!isOffice(user)) {
        const jid = await jobOfPath(env, path);
        if (jid === -1) return bad("Not found.", 404);
        if (jid && !(await canSeeJob(env, user, jid))) return bad("That job isn't on your schedule.", 403);
      }
    }
    // Truck receipts (sand pit now; dump station later) and the pits / dump stations they're sent to.
    if (path === "/driver/setup" && method === "GET") return driverSetup(env, user);
    if (path === "/driver/jobs" && method === "GET") return driverJobs(env, url);
    if (path === "/driver/board" && method === "GET") return driverBoard(env, user);
    if (path === "/driver/cancel-loads" && method === "POST") return cancelLoads(request, env, user);
    const vm = path.match(/^\/receipts\/(\d+)\/void$/);
    if (vm && method === "POST") return voidReceipt(request, env, user, +vm[1]);
    const sandm = path.match(/^\/jobs\/(\d+)\/sand$/);
    if (sandm && method === "PUT") return setSandNeeded(request, env, +sandm[1]);
    if (path === "/receipts" && method === "GET") return listReceipts(env, user, url);
    if (path === "/receipts" && method === "POST") return createReceipt(request, env, user);
    const rm = path.match(/^\/receipts\/(\d+)\/(pdf|file)$/);
    if (rm && rm[2] === "pdf" && method === "POST") return receiptPdf(request, env, user, +rm[1]);
    if (rm && rm[2] === "file" && method === "GET") return receiptFile(env, user, +rm[1]);
    // Work tracking: office sees everyone (with revenue); each employee sees their own board.
    if (path === "/stats/team" && method === "GET") return teamStats(env, url);
    if (path === "/stats/me" && method === "GET") return myStats(env, user, url);
    const stm = path.match(/^\/stats\/staff\/(\d+)$/);
    if (stm && method === "GET") return staffStats(env, url, +stm[1], true);
    if (path === "/stats/work-types" && method === "PUT") return saveWorkTypes(request, env);
    if (path === "/suppliers" && method === "GET") return listSuppliers(env, url);
    if (path === "/suppliers" && method === "POST") return saveSupplier(request, env, null);
    const supm = path.match(/^\/suppliers\/(\d+)$/);
    if (supm && method === "PATCH") return saveSupplier(request, env, +supm[1]);
    if (path === "/receipt-options" && method === "PUT") return saveReceiptOptions(request, env);
    // Suggestions: anyone with a login can send one; admins see and answer them.
    if (path === "/suggestions" && method === "POST") return sendSuggestion(request, env, user);
    if (path === "/suggestions" && method === "GET") return listSuggestions(env, user);
    const sm = path.match(/^\/suggestions\/(\d+)(?:\/files\/(\d+))?$/);
    if (sm && !sm[2] && method === "PATCH") return isAdmin(user) ? updateSuggestion(request, env, +sm[1]) : bad("Only an admin can do that.", 403);
    if (sm && sm[2] && method === "GET") return suggestionFile(env, user, +sm[1], +sm[2]);
    if (!canUse(user)) return bad("Your login doesn't have CRM access. Ask the office.", 403);
    // Classified routes were checked above; anything else marked office-only needs "See all jobs".
    const office = () => (need || isOffice(user) ? null : bad("Only office staff can do that.", 403));
    const admin = () => (isAdmin(user) ? null : bad("Only an admin can do that.", 403));
    let m;

    { const tr = await handleTasks(request, env, user, path, method, url, ctx); if (tr) return tr; }
    { const ar = path.startsWith("/agents") && (office() || (await handleAgents(request, env, user, path, method, { boardData }, ctx))); if (ar) return ar; }
    if (path === "/meta" && method === "GET") return meta(env, user);
    if (path === "/home" && method === "GET") return home(env, user);
    if (path === "/assistant" && method === "POST") return office() || officeAssistant(request, env, user, { boardData, teamStats, propertyLookup });
    if (path === "/assistant/chats" && method === "GET") return office() || listChats(env, user);
    if (path === "/assistant/chats" && method === "POST") return office() || saveChat(request, env, user);
    if ((m = path.match(/^\/assistant\/chats\/(\d+)$/))) {
      if (method === "GET") return office() || getChat(env, user, +m[1]);
      if (method === "DELETE") return office() || (await env.CRM_DB.prepare("DELETE FROM crm_assistant_chats WHERE id = ? AND user_id = ?").bind(+m[1], user.id).run(), json({ ok: true }));
    }
    if (path === "/my" && method === "GET") return mySchedule(env, user, url);
    if (path === "/my/dash" && method === "GET") return myDashboard(env, user);

    if (path === "/jobs" && method === "GET") return office() || listJobs(env, url);
    if (path === "/jobs" && method === "POST") return office() || createJob(request, env, user);
    // Upload a permit (DEP 4016): read it, then the app makes the job card and estimate from it.
    if (path === "/permit-scan" && method === "POST") return office() || scanPermit(request, env, nyNowString().slice(0, 10));
    if (path === "/permit-scan/estimate" && method === "POST") return office() || suggestEstimate(request, env);
    if (path === "/jobs/next-no" && method === "GET") return office() || json({ next: await nextJobNo(env) });
    if ((m = path.match(/^\/jobs\/(\d+)$/))) {
      if (method === "GET") return getJob(env, user, +m[1]);
      if (method === "PATCH") return office() || updateJob(request, env, user, +m[1]);
    }
    if ((m = path.match(/^\/jobs\/no\/(\d+)$/)) && method === "GET") {
      const j = await env.CRM_DB.prepare("SELECT id FROM crm_jobs WHERE job_no = ? ORDER BY active DESC LIMIT 1").bind(+m[1]).first();
      return j ? json({ id: j.id }) : bad(`No job #${m[1]}.`, 404);
    }
    if ((m = path.match(/^\/jobs\/(\d+)\/notes$/)) && method === "POST") return addNote(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/email$/)) && method === "POST") return office() || sendJobEmail(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/sms$/)) && method === "POST") return logJobSms(request, env, user, +m[1], url);
    if ((m = path.match(/^\/jobs\/(\d+)\/texts$/)) && method === "GET") return jobTexts(env, user, +m[1]);
    if (path === "/texts" && method === "GET") return office() || listTexts(env, url);
    if ((m = path.match(/^\/texts\/(\d+)$/)) && method === "PATCH") return office() || moveText(request, env, user, +m[1]);
    if (path === "/texts/test" && method === "POST") return admin() || testText(request, env, user, url);
    if ((m = path.match(/^\/jobs\/(\d+)\/files$/)) && method === "POST") return uploadFiles(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/visits$/)) && method === "POST") return office() || saveVisit(request, env, user, null, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/contacts$/)) && method === "POST") return office() || saveJobContact(request, env, +m[1], null);
    if ((m = path.match(/^\/contacts\/(\d+)$/)) && method === "PATCH") return office() || saveJobContact(request, env, null, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/permit$/)) && method === "POST") return office() || linkPermit(request, env, user, +m[1]);

    if (path === "/invoicing" && method === "GET") return office() || invoicing(env, url);
    if ((m = path.match(/^\/jobs\/(\d+)\/items$/)) && method === "POST") return office() || saveItem(request, env, user, null, +m[1], ctx);
    if ((m = path.match(/^\/jobs\/(\d+)\/pricing$/)) && method === "PUT") return office() || savePricing(request, env, user, +m[1], ctx);
    if (path === "/permit-mail" && method === "GET") return office() || permitMailPage(env);
    if (path === "/permit-mail/key" && method === "POST") return isAdmin(user) ? permitMailKey(request, env) : bad("Only an admin can connect a mailbox.", 403);
    if ((m = path.match(/^\/permit-mail\/(\d+)$/)) && method === "POST") return office() || permitMailAct(request, env, +m[1], { createJob, systemNote });
    if (path === "/describe" && method === "POST") return office() || describeJob(request, env);
    if ((m = path.match(/^\/jobs\/(\d+)\/auto-quote$/)) && method === "POST") return office() || autoQuote(request, env, +m[1]);
    if (path === "/estimate-templates" && method === "GET") return office() || listTemplates(env);
    if ((m = path.match(/^\/estimate-templates\/job\/(\d+)$/)) && method === "GET") return office() || jobLines(env, +m[1]);
    if ((m = path.match(/^\/estimate-templates\/(\d+)$/)) && (method === "PATCH" || method === "DELETE")) return office() || editTemplate(request, env, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/save-template$/)) && method === "POST") return office() || saveTemplate(request, env, user, +m[1]);
    if (path === "/crew-rates" && method === "PUT") return office() || saveRates(request, env, setSetting);
    if ((m = path.match(/^\/items\/(\d+)$/))) {
      if (method === "PATCH") return office() || saveItem(request, env, user, +m[1], null, ctx);
      if (method === "DELETE") return office() || deleteItem(env, user, +m[1], ctx);
    }
    if ((m = path.match(/^\/jobs\/(\d+)\/payments$/)) && method === "POST") return office() || addPayment(request, env, user, +m[1], ctx);
    if ((m = path.match(/^\/payments\/(\d+)$/)) && method === "DELETE") return office() || deletePayment(env, user, +m[1], ctx);
    if ((m = path.match(/^\/jobs\/(\d+)\/paylink$/)) && method === "POST") return office() || payLink(env, +m[1], url, ensureToken);
    if ((m = path.match(/^\/jobs\/(\d+)\/qbo$/)) && method === "POST") return office() || qboSyncJob(env, +m[1]);
    // Take payment on site (the "take_card" switch and own-jobs check are applied above).
    if ((m = path.match(/^\/jobs\/(\d+)\/tap(?:\/(quote|done))?$/))) {
      if (method === "GET" && !m[2]) return safely(() => tapInfo(env, +m[1], url));
      if (method === "POST") return await safely(() => (m[2] === "quote" ? tapQuote(request, env, +m[1]) : m[2] === "done" ? tapDone(request, env, +m[1], ctx) : tapStart(request, env, user, +m[1], ctx)));
    }
    if (path === "/tap/token" && method === "POST") return await safely(() => tapToken(env));
    if (path === "/tap/settings" && method === "PUT") return admin() || await saveTap(request, env);
    if (path === "/payments/surcharge" && method === "PUT") return admin() || saveSurcharge(request, env);
    if (path === "/payments/setup" && method === "GET") return admin() || paymentsSetup(env, url);
    if (path === "/qbo/connect" && method === "GET") return admin() || qboConnect(env, user, url);
    if (path === "/qbo/disconnect" && method === "POST") return admin() || qboDisconnect(env, user);
    if (path === "/qbo/items" && method === "GET") return admin() || qboItems(env);
    if (path === "/qbo/settings" && method === "PUT") return admin() || qboSaveSettings(request, env);
    if (path === "/qbo/sync" && method === "POST") return admin() || json(await qboSyncPending(env, { manual: true }));
    if ((m = path.match(/^\/jobs\/(\d+)\/doc$/)) && method === "GET") return office() || jobDoc(env, +m[1], url);
    if ((m = path.match(/^\/jobs\/(\d+)\/send$/)) && method === "POST") return office() || sendDoc(request, env, user, +m[1], url, ctx);
    if ((m = path.match(/^\/jobs\/(\d+)\/send\/draft$/)) && method === "POST") return office() || draftDocMessage(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/send-text$/)) && method === "POST") return office() || textDoc(request, env, user, +m[1], url, ctx);
    if ((m = path.match(/^\/jobs\/(\d+)\/deposit$/)) && method === "PUT") return office() || saveDeposit(request, env, user, +m[1]);
    if (path === "/doc-preview" && method === "POST") return office() || docPreview(request, env, url);
    if ((m = path.match(/^\/jobs\/(\d+)\/doc\.pdf$/)) && method === "GET") return office() || jobDocPdf(env, +m[1], url);
    if (path === "/property" && method === "GET") return office() || propertyLookup(env, url);
    if (path === "/property/directions" && method === "GET") return office() || directionsTo(env, url);
    if (path === "/signature" && method === "GET") return office() || getSignature(env);
    if (path === "/signature" && method === "PUT") return isAdmin(user) ? saveSignature(request, env) : bad("Only an admin can do that.", 403);
    if ((m = path.match(/^\/jobs\/(\d+)\/parcel$/)) && method === "PUT") return office() || saveParcel(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/asbuilt$/)) && method === "GET") return getAsBuilt(env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/asbuilt$/)) && method === "POST") return saveAsBuilt(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/asbuilt\/lookup$/)) && method === "POST") return asBuiltLookup(request, env, user, +m[1], url);
    if (path === "/forms" && method === "GET") return listForms(env, url, user);
    if (path === "/forms" && method === "POST") return office() || uploadForm(request, env, user);
    if ((m = path.match(/^\/forms\/(\d+)$/)) && method === "PATCH") return office() || saveForm(request, env, +m[1]);
    if ((m = path.match(/^\/forms\/(\d+)\/pdf$/)) && method === "GET") return formPdf(env, +m[1]);
    if (path === "/materials" && method === "GET") return office() || listMaterials(env, url);
    if (path === "/materials" && method === "POST") return office() || saveMaterial(request, env, null);
    if ((m = path.match(/^\/materials\/(\d+)$/)) && method === "PATCH") return office() || saveMaterial(request, env, +m[1]);
    if ((m = path.match(/^\/materials\/(\d+)\/photo$/))) {
      if (method === "GET") return office() || materialPhoto(env, +m[1]);
      if (method === "POST") return office() || saveMaterialPhoto(request, env, +m[1]);
      if (method === "DELETE") return office() || deleteMaterialPhoto(env, +m[1]);
    }
    if (path === "/schedule" && method === "GET") return office() || schedule(env, url);
    if (path === "/unscheduled" && method === "GET") return office() || unscheduled(env, url);
    if (path === "/dispatch/lists" && method === "GET") return office() || dispatchLists(env);
    if (path === "/dispatch/route" && method === "POST") return office() || dispatchRoute(request, env);
    if (path === "/notifications" && method === "GET") return office() || notifications(env, user);
    if (path === "/notifications/seen" && method === "POST") return office() || (await setSetting(env, `notif_seen:${user.id}`, utcNow()), json({ ok: true }));
    if (path === "/texts/webhook" && method === "GET") return admin() || twilioWebhook(env, url, false);
    if (path === "/texts/webhook" && method === "POST") return admin() || twilioWebhook(env, url, true);
    if ((m = path.match(/^\/visits\/(\d+)$/))) {
      if (method === "PATCH") return office() || saveVisit(request, env, user, +m[1], null);
      if (method === "DELETE") return office() || deleteVisit(env, user, +m[1], url);
    }
    if ((m = path.match(/^\/visits\/(\d+)\/(checkin|checkout)$/)) && method === "POST") return checkInOut(env, user, +m[1], m[2]);

    if (path === "/customers" && method === "GET") return office() || listCustomers(env, url);
    if (path === "/customers" && method === "POST") return office() || saveCustomer(request, env, user, null);
    if ((m = path.match(/^\/customers\/(\d+)$/))) {
      if (method === "GET") return office() || getCustomer(env, +m[1], user);
      if (method === "PATCH") return office() || saveCustomer(request, env, user, +m[1]);
    }
    // Payment reminders
    if (path === "/collections" && method === "GET") return office() || collectionsOverview(env);
    if (path === "/collections/settings" && method === "PUT") return admin() || saveCollectSettings(request, env);
    if (path === "/collections/bulk" && method === "PATCH") return office() || saveCustomerCollect(request, env, null);
    if ((m = path.match(/^\/customers\/(\d+)\/collect$/))) {
      if (method === "GET") return office() || customerCollect(env, +m[1]);
      if (method === "PATCH") return office() || saveCustomerCollect(request, env, +m[1]);
    }
    if ((m = path.match(/^\/customers\/(\d+)\/collect\/now$/)) && method === "POST") return office() || collectNow(request, env, user, +m[1], url);

    if ((m = path.match(/^\/files\/(\d+)$/)) && method === "GET") return getFile(env, user, +m[1], url);
    if ((m = path.match(/^\/files\/(\d+)$/)) && method === "DELETE") return deleteFile(env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/permit-doc\/(\d+)$/)) && method === "GET") return jobPermitDoc(env, user, +m[1], +m[2], url);
    if ((m = path.match(/^\/jobs\/(\d+)\/checkin-now$/)) && method === "POST") return checkInNow(env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/work-done$/)) && method === "PUT") return saveWorkDone(request, env, user, +m[1]);
    if ((m = path.match(/^\/jobs\/(\d+)\/work-done\/draft$/)) && method === "POST") return draftWorkDone(request, env, user, +m[1]);

    if ((m = path.match(/^\/staff\/(\d+)$/)) && method === "PATCH") return admin() || saveStaff(request, env, +m[1]);
    if (path === "/staff" && method === "POST") return admin() || saveStaff(request, env, null);
    if (path === "/settings" && method === "PATCH") return office() || saveSettings(request, env, user);
    if (path === "/import/status" && method === "GET") return office() || importStatus(env);
    if (path === "/import/step" && method === "POST") return admin() || importStep(request, env);
    if (path === "/import/changes" && method === "POST") return admin() || json(await syncChanges(env));

    return bad("Not found", 404);
  } catch (e) {
    console.log("crm error", path, String((e && e.stack) || e));
    if (/row write limit|exceeded D1/i.test(String(e))) return bad("Saving is paused: the Cloudflare account hit its free daily limit. It resets at 7pm Eastern, or right away on the Workers Paid plan.", 503);
    return bad("Something went wrong. Please try again.", 500);
  }
}

/* ------------------------------------------------------------------ meta & home */

export async function myStaff(env, user) {
  return env.CRM_DB.prepare(
    "SELECT * FROM crm_staff WHERE active = 1 AND (user_id = ? OR (email IS NOT NULL AND lower(email) = lower(?)) OR lower(name) = lower(?)) ORDER BY user_id = ? DESC LIMIT 1"
  ).bind(user.id, user.email, user.name, user.id).first();
}

async function meta(env, user) {
  const q = (sql) => env.CRM_DB.prepare(sql).all().then((r) => r.results);
  const [staff, categories, badges, queues, templates, settings] = await Promise.all([
    q("SELECT id, name, email, mobile, job_title, color, user_id, on_schedule, active FROM crm_staff ORDER BY active DESC, name"),
    q("SELECT id, name, color, active FROM crm_categories ORDER BY active DESC, name"),
    q("SELECT id, name, color, active FROM crm_badges ORDER BY active DESC, name"),
    q("SELECT * FROM crm_queues ORDER BY active DESC, sort, name"),
    can(user, "jobs_edit") ? q("SELECT id, name, category_id, description FROM crm_templates WHERE active = 1 ORDER BY name") : [],
    q("SELECT key, value FROM crm_settings WHERE key IN ('mode','last_sync','imported_at','invoice_terms','quote_terms','sms_notify_email','agent','doc_layout','photo_reminder_min','crew_rates')"),
  ]);
  const taxRates = await q("SELECT id, name, rate, active FROM crm_tax_rates ORDER BY active DESC, name").catch(() => []);
  const me = await myStaff(env, user);
  const s = Object.fromEntries(settings.map((r) => [r.key, r.value]));
  const logins = isAdmin(user) ? (await env.DB.prepare("SELECT id, name, email, role FROM users WHERE active = 1 ORDER BY name").all()).results : [];
  return json({
    statuses: STATUSES, staff, categories, badges, queues, templates, logins, tax_rates: taxRates, pay_methods: PAY_METHODS,
    invoice_terms: s.invoice_terms || DEFAULT_TERMS.invoice, quote_terms: s.quote_terms || DEFAULT_TERMS.quote, doc_layout: parseLayout(s.doc_layout), sms_notify_email: s.sms_notify_email || COMPANY.email, photo_reminder_min: s.photo_reminder_min == null ? 10 : Number(s.photo_reminder_min),
    agent: { ...DEFAULT_AGENT, ...(s.agent ? JSON.parse(s.agent) : {}) },
    mode: s.mode || "sync", last_sync: s.last_sync || null, imported_at: s.imported_at || null,
    sm8_connected: !!env.SERVICEM8_API_KEY, my_staff_id: me ? me.id : null, apps: (await accessOf(env, user)).apps, today: nyNowString().slice(0, 10),
    sms_enabled: twilioOn(env), sms_from: env.TWILIO_FROM || null, perms: user.perms, role: user.role, default_deposit_pct: DEP.pct, crew_rates: can(user, "billing") ? parseRates(s.crew_rates) : null,
    stripe_enabled: stripeOn(env), qbo: can(user, "payments") || can(user, "billing") ? await qboSummary(env) : null,
    unread_texts: isOffice(user) && can(user, "texts") ? await env.CRM_DB.prepare("SELECT COUNT(*) n FROM crm_messages WHERE unread = 1").first().then((r) => r.n).catch(() => 0) : 0,
  });
}

async function home(env, user) {
  const today = nyNowString().slice(0, 10);
  if (!isOffice(user)) return mySchedule(env, user, new URL("https://x/?day=" + today));
  const one = (sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).first();
  const [counts, queueCounts, todayVisits, unsched, recent] = await Promise.all([
    env.CRM_DB.prepare("SELECT status, COUNT(*) n FROM crm_jobs WHERE active = 1 GROUP BY status").all(),
    env.CRM_DB.prepare("SELECT queue_id, COUNT(*) n, SUM(CASE WHEN queue_until IS NOT NULL AND queue_until < ? THEN 1 ELSE 0 END) overdue FROM crm_jobs WHERE active = 1 AND queue_id IS NOT NULL AND status IN ('Quote','Work Order') GROUP BY queue_id").bind(today).all(),
    visitsBetween(env, today + " 00:00:00", today + " 23:59:59"),
    one(`SELECT COUNT(*) n FROM crm_jobs j WHERE j.active = 1 AND j.status = 'Work Order' AND j.queue_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= ?)`, today),
    env.CRM_DB.prepare(`${JOB_SELECT} WHERE j.active = 1 ORDER BY j.updated_at DESC LIMIT 8`).all(),
  ]);
  const inv = await env.CRM_DB.prepare(
    `SELECT SUM(CASE WHEN status = 'Completed' AND invoice_sent = 0 THEN 1 ELSE 0 END) ready,
            SUM(CASE WHEN invoice_sent = 1 AND paid = 0 AND ifnull(total,0) > 0 THEN 1 ELSE 0 END) unpaid,
            SUM(CASE WHEN invoice_sent = 1 AND paid = 0 AND ifnull(total,0) > 0 THEN total - amount_paid ELSE 0 END) owed,
            SUM(CASE WHEN status = 'Quote' AND quote_sent = 0 THEN 1 ELSE 0 END) quotes_to_send
     FROM crm_jobs WHERE active = 1`).first();
  return json({
    today,
    status_counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
    queue_counts: queueCounts.results,
    today_visits: todayVisits,
    unscheduled_work_orders: unsched ? unsched.n : 0,
    texts: await env.CRM_DB.prepare(
      `SELECT m.id, m.job_id, m.from_addr, m.body, m.sent_at, j.job_no, c.name AS customer FROM crm_messages m
       LEFT JOIN crm_jobs j ON j.id = m.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
       WHERE m.unread = 1 ORDER BY m.sent_at DESC LIMIT 8`).all().then((r) => r.results).catch(() => []),
    invoicing: { ready: inv.ready || 0, unpaid: inv.unpaid || 0, owed: Math.round((inv.owed || 0) * 100) / 100, quotes_to_send: inv.quotes_to_send || 0 },
    recent: recent.results,
  });
}

/* ------------------------------------------------------------------ portal (/portal) */

// One summary for the home page that opens the CRM, Permits and Inventory. Each part is
// filled only for the apps this login can open, and a part that fails is left out.
async function hub(env, user) {
  const office = isOffice(user), inspector = user.role === "inspector", crew = !office && !inspector && canUse(user);
  const today = nyNowString().slice(0, 10);
  const out = { user: { name: user.name, role: user.role }, today, perms: user.perms,
    apps: { crm: office || crew, permits: office || inspector, inventory: office || user.role === "crew", driver: office || crew, helper: office || crew } };
  const safe = async (fn) => { try { return await fn(); } catch (e) { console.log("hub", String(e)); return null; } };
  // A tech or installer with extra permissions still gets their own day on the front page.
  if (office && !isField(user)) {
    out.crm = await safe(async () => {
      const one = (sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).first().then((r) => (r ? r.n : 0));
      return {
        quotes: await one("SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND status = 'Quote'"),
        work_orders: await one("SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND status = 'Work Order'"),
        to_schedule: await one(`SELECT COUNT(*) n FROM crm_jobs j WHERE j.active = 1 AND j.status = 'Work Order'
          AND NOT EXISTS (SELECT 1 FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= ?)`, today),
        visits_today: await one("SELECT COUNT(*) n FROM crm_visits WHERE active = 1 AND start_at BETWEEN ? AND ?", today + " 00:00:00", today + " 23:59:59"),
        unpaid: await one("SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND invoice_sent = 1 AND paid = 0 AND ifnull(total,0) > 0"),
        to_invoice: await one("SELECT COUNT(*) n FROM crm_jobs WHERE active = 1 AND status = 'Completed' AND invoice_sent = 0"),
        imported: !!(await getSetting(env, "imported_at")),
      };
    });
  } else if (crew || isField(user)) {
    out.crm = await safe(async () => {
      const d = await (await myDashboard(env, user)).json();
      if (!d.me) return { my_today: 0, linked: false };
      return { linked: true, my_today: d.summary.today, done_today: d.summary.done_today, week_ahead: d.summary.week_ahead,
        next: d.summary.on_site || d.summary.next, on_site: !!d.summary.on_site, week: d.week,
        upcoming: d.upcoming.filter((v) => !v.checked_out_at).slice(0, 4), activity: d.activity.slice(0, 5) };
    });
  }
  if (office || inspector) {
    out.permits = await safe(async () => {
      const mine = inspector ? " AND i.inspector_id = ?" : "";
      const b = inspector ? [user.inspector_id || -1] : [];
      const one = (sql, ...x) => env.DB.prepare(sql).bind(...x).first().then((r) => (r ? r.n : 0));
      return {
        open: office ? await one("SELECT COUNT(*) n FROM permits WHERE archived = 0 AND ifnull(status,'') NOT IN ('Finalized','Cancelled')") : null,
        waiting_final: office ? await one("SELECT COUNT(*) n FROM permits WHERE archived = 0 AND status = 'Waiting on Final'") : null,
        requested: await one(`SELECT COUNT(*) n FROM inspections i JOIN permits p ON p.id = i.permit_id WHERE p.archived = 0 AND i.status = 'Requested'${mine}`, ...b),
        scheduled: await one(`SELECT COUNT(*) n FROM inspections i JOIN permits p ON p.id = i.permit_id WHERE p.archived = 0 AND i.status = 'Scheduled'${mine}`, ...b),
      };
    });
  }
  if ((office || crew) && env.INV_DB) {
    out.inventory = await safe(async () => {
      const one = (sql) => env.INV_DB.prepare(sql).first().then((r) => (r ? r.n : 0));
      return {
        low: office ? await one("SELECT COUNT(*) n FROM inv_items WHERE active = 1 AND min_qty IS NOT NULL AND qty <= min_qty") : null,
        open_lists: await one("SELECT COUNT(*) n FROM inv_lists WHERE status = 'Open'"),
        items: await one("SELECT COUNT(*) n FROM inv_items WHERE active = 1"),
      };
    });
  }
  if (out.apps.driver) out.trucks = await safe(async () => { const b = await boardData(env); return { pit_runs: b.pit_runs.length, pit_done: b.pit_done.length }; });
  await hubStaff(env, user, out);
  await hubFleet(env, user, out);
  await hubParalegal(env, user, out);
  await hubMarketing(env, user, out);
  await hubService(env, user, out);
  await hubNow(env, user, out);
  return json(out);
}

/* ------------------------------------------------------------------ jobs */

const JOB_SELECT = `SELECT j.id, j.job_no, j.status, j.site_address, j.description, j.category_id, j.queue_id, j.queue_staff_id, j.queue_until,
  j.total, j.quote_sent, j.invoice_sent, j.paid, j.job_date, j.completion_date, j.updated_at, j.customer_id, j.permit_id,
  c.name AS customer, (SELECT group_concat(badge_id) FROM crm_job_badges b WHERE b.job_id = j.id) AS badge_ids,
  (SELECT MIN(start_at) FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.end_at >= strftime('%Y-%m-%d %H:%M:%S','now','-5 hours')) AS next_visit
  FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id`;

async function listJobs(env, url) {
  const p = url.searchParams;
  const where = ["j.active = 1"], bind = [];
  const q = clean(p.get("q"), 100);
  if (q) {
    const n = q.replace(/^#/, "");
    if (/^\d+$/.test(n)) { where.push("(j.job_no = ? OR j.site_address LIKE ? OR c.name LIKE ?)"); bind.push(+n, `%${q}%`, `%${q}%`); }
    else {
      where.push(`(c.name LIKE ? OR j.site_address LIKE ? OR j.description LIKE ? OR j.po_number LIKE ?
        OR EXISTS (SELECT 1 FROM crm_job_contacts x WHERE x.job_id = j.id AND (x.first || ' ' || ifnull(x.last,'') LIKE ? OR x.email LIKE ? OR x.mobile LIKE ? OR x.phone LIKE ?)))`);
      for (let i = 0; i < 8; i++) bind.push(`%${q}%`);
    }
  }
  if (STATUSES.includes(p.get("status"))) { where.push("j.status = ?"); bind.push(p.get("status")); }
  else if (p.get("status") === "open") where.push("j.status IN ('Quote','Work Order')");
  if (p.get("queue") === "none") where.push("j.queue_id IS NULL");
  else if (intOrNull(p.get("queue"))) { where.push("j.queue_id = ?"); bind.push(+p.get("queue")); }
  if (intOrNull(p.get("category"))) { where.push("j.category_id = ?"); bind.push(+p.get("category")); }
  if (intOrNull(p.get("badge"))) { where.push("EXISTS (SELECT 1 FROM crm_job_badges b WHERE b.job_id = j.id AND b.badge_id = ?)"); bind.push(+p.get("badge")); }
  if (intOrNull(p.get("customer"))) { where.push("j.customer_id = ?"); bind.push(+p.get("customer")); }
  if (p.get("quote_sent") === "0") where.push("j.status = 'Quote' AND j.quote_sent = 0");
  if (p.get("unpaid") === "1") where.push("j.status = 'Completed' AND j.paid = 0 AND ifnull(j.total,0) > 0");
  const limit = Math.min(500, intOrNull(p.get("limit")) || 150);
  const sort = p.get("sort") === "no" ? "j.job_no DESC" : "j.updated_at DESC";
  const rows = await env.CRM_DB.prepare(`${JOB_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${sort} LIMIT ${limit}`).bind(...bind).all();
  return json({ jobs: rows.results });
}

async function nextJobNo(env) {
  const r = await env.CRM_DB.prepare("SELECT MAX(job_no) n FROM crm_jobs").first();
  const floor = intOrNull(await getSetting(env, "job_no_floor")) || 0;
  return Math.max((r && r.n) || 0, floor) + 1;
}

export async function canSeeJob(env, user, jobId) {
  if (isOffice(user)) return true;
  const me = await myStaff(env, user);
  if (!me) return false;
  const r = await env.CRM_DB.prepare("SELECT 1 FROM crm_visits WHERE job_id = ? AND staff_id = ? AND active = 1 LIMIT 1").bind(jobId, me.id).first();
  return !!r;
}

async function getJob(env, user, id) {
  if (!(await canSeeJob(env, user, id))) return bad("That job isn't on your schedule.", 403);
  const job = await env.CRM_DB.prepare(`SELECT j.*, c.name AS customer, ifnull(c.no_deposit, 0) AS cust_no_deposit FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?`).bind(id).first();
  if (!job) return bad("Job not found.", 404);
  try { await refreshJobMessages(env, job); } catch (e) { console.log("crm messages refresh", String(e)); }
  if (isOffice(user)) { try { await env.CRM_DB.prepare("UPDATE crm_messages SET unread = 0 WHERE job_id = ? AND unread = 1").bind(id).run(); } catch {} }
  delete job.raw;
  const q = (sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).all().then((r) => r.results);
  const [contacts, badges, visits, notes, files, customer] = await Promise.all([
    q("SELECT id, type, first, last, email, phone, mobile FROM crm_job_contacts WHERE job_id = ? AND active = 1 ORDER BY type = 'JOB' DESC, id", id),
    q("SELECT badge_id FROM crm_job_badges WHERE job_id = ?", id),
    q("SELECT v.*, s.name AS staff FROM crm_visits v LEFT JOIN crm_staff s ON s.id = v.staff_id WHERE v.job_id = ? AND v.active = 1 ORDER BY v.start_at DESC", id),
    q("SELECT id, body, author, kind, created_at FROM crm_notes WHERE job_id = ? ORDER BY created_at DESC, id DESC LIMIT 300", id),
    q("SELECT id, name, mime, size, uploaded_by, created_at, tag, r2_key IS NOT NULL AS stored FROM crm_files WHERE job_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC", id),
    job.customer_id ? env.CRM_DB.prepare("SELECT id, name, email, phone, mobile, billing_address FROM crm_customers WHERE id = ?").bind(job.customer_id).first() : null,
  ]);

  // Permit Progress: linked permit, else one that names this ServiceM8 job / job number.
  let permit = null;
  try {
    // permit_id set = the office picked it (wins); 0 = they said "no permit" (don't guess);
    // empty = find it by the ServiceM8 job or job number.
    if (job.permit_id > 0) {
      permit = await env.DB.prepare(`SELECT p.id, p.permit_no, p.status, p.inspection_stage, p.county, p.system_type, p.archived, p.permit_date, p.inspector_type, p.created_at, i.name AS inspector
        FROM permits p LEFT JOIN inspectors i ON i.id = p.inspector_id WHERE p.id = ?`).bind(job.permit_id).first();
    } else if (job.permit_id !== 0) {
      permit = await env.DB.prepare(
        `SELECT p.id, p.permit_no, p.status, p.inspection_stage, p.county, p.system_type, p.archived, p.permit_date, p.inspector_type, p.created_at, i.name AS inspector
         FROM permits p LEFT JOIN inspectors i ON i.id = p.inspector_id
         WHERE (p.sm8_job_uuid IS NOT NULL AND p.sm8_job_uuid = ?) OR (p.job_no IS NOT NULL AND trim(replace(p.job_no,'#','')) = ?)
         ORDER BY p.archived ASC, p.id DESC LIMIT 1`
      ).bind(job.sm8_uuid || "-", String(job.job_no || "-")).first();
    }
    if (permit) permit.inspections = (await env.DB.prepare("SELECT kind, status, scheduled_date, result_date FROM inspections WHERE permit_id = ? ORDER BY id DESC LIMIT 6").bind(permit.id).all()).results;
    // Quick links at the top of the job: the newest permit document, site plan and as-built.
    if (permit) permit.top_docs = (await env.DB.prepare(`SELECT d.id, d.name, d.category, d.external_url FROM documents d
        WHERE d.permit_id = ? AND d.category IN ('permit','application','asbuilt')
          AND d.id = (SELECT MAX(x.id) FROM documents x WHERE x.permit_id = d.permit_id AND x.category = d.category)
        ORDER BY CASE d.category WHEN 'permit' THEN 0 WHEN 'application' THEN 1 ELSE 2 END`).bind(permit.id).all()).results;
  } catch (e) { console.log("crm permit lookup", String(e)); }

  // Inventory: material lists and pulls for this job.
  let materials = null;
  if (env.INV_DB && job.sm8_uuid) {
    try {
      const lists = (await env.INV_DB.prepare("SELECT id, title, status, created_at FROM inv_lists WHERE job_uuid = ? AND status <> 'Deleted' ORDER BY id DESC").bind(job.sm8_uuid).all()).results;
      const pulls = (await env.INV_DB.prepare(
        `SELECT m.created_at, -m.delta AS qty, i.name, i.unit, m.user_name FROM inv_moves m JOIN inv_items i ON i.id = m.item_id
         WHERE m.job_uuid = ? ORDER BY m.id DESC LIMIT 40`).bind(job.sm8_uuid).all()).results;
      materials = { lists, pulls };
    } catch (e) { console.log("crm inventory lookup", String(e)); materials = { lists: [], pulls: [] }; }
  }
  let billing = null;
  if (can(user, "billing") || can(user, "payments")) {
    const [items, payments] = await Promise.all([
      q(`SELECT i.id, i.material_id, i.name, i.qty, i.price, ${priceLocked(job) ? "i.cost" : "CASE WHEN ifnull(i.cost, 0) = 0 AND i.no_cost = 0 AND mt.cost > 0 THEN mt.cost ELSE i.cost END AS cost"}, i.price_mode, i.margin, i.no_cost, i.kind, i.tax_rate_id, ifnull(t.rate, 0) AS tax_rate
         FROM crm_job_items i LEFT JOIN crm_tax_rates t ON t.id = i.tax_rate_id LEFT JOIN crm_materials mt ON mt.id = i.material_id WHERE i.job_id = ? AND i.active = 1 ORDER BY i.sort, i.id`, id),
      q("SELECT id, amount, method, note, paid_at, recorded_by, stripe_id IS NOT NULL AND ifnull(note, '') NOT LIKE '%Tapped on site%' AS online, qbo_id, qbo_error FROM crm_payments WHERE job_id = ? AND active = 1 ORDER BY paid_at, id", id),
    ]);
    billing = { items, payments, totals: totalsOf(items, payments, job), pricing: can(user, "billing") ? parsePricing(job.pricing) : null, price_locked: priceLocked(job),
      qbo: { invoice_id: job.qbo_invoice_id || null, synced_at: job.qbo_synced_at || null, error: job.qbo_error || null, stale: !!job.qbo_invoice_id && Math.abs((job.qbo_synced_total || 0) - (job.total || 0)) > 0.005 } };
  } else {
    for (const k of ["total", "amount_paid", "paid", "invoice_sent", "quote_sent", "doc_token", "qbo_invoice_id", "qbo_synced_total", "qbo_synced_at", "qbo_error"]) delete job[k];
  }
  // On-site payments: someone who may take a payment sees what's due now, nothing else about the money.
  const pay_due = can(user, "take_card") && stripeOn(env) ? await jobTotals(env, id).then(({ totals }) => ({ due: dueNow(totals), deposit: totals.deposit_due >= 0.5, paid: totals.total > 0 && totals.balance <= 0.005 })) : null;
  delete job.pricing;
  // Without estimate rights (payments only): no costs or margins.
  if (billing && !can(user, "billing")) for (const i of billing.items) for (const k of ["cost", "margin", "price_mode", "no_cost"]) delete i[k];
  // Installers / service techs (no estimate or payment rights): a plain list of the work, no prices, agreements or permits.
  const field = !can(user, "billing") && !can(user, "payments");
  let work_items = null;
  if (field) {
    work_items = (await q("SELECT name, qty FROM crm_job_items WHERE job_id = ? AND active = 1 ORDER BY sort, id", id))
      .filter((it) => !/\b(agreements?|contracts?|permits?|deposits?|discount|surcharge|fees?|tax|warranty|financ\w*)\b/i.test(it.name))
      .map((it) => ({ name: it.name, qty: Number(it.qty) || 1 }));
    // Field crew: only the permit number and the permit / site plan / as-built documents (no status, fees or inspections).
    if (!isOffice(user)) permit = permit && permit.top_docs && permit.top_docs.length
      ? { id: permit.id, permit_no: permit.permit_no, crew: true, top_docs: permit.top_docs.map((x) => ({ id: x.id, name: x.name, category: x.category, external_url: x.external_url, url: `/api/crm/jobs/${id}/permit-doc/${x.id}` })) }
      : null;
    for (const k of ["quote_date", "work_order_date", "repeat", "repeat_next", "repeat_parent", "approved_at", "approved_name", "approved_total", "approved_ip", "approved_sig_key", "deposit_type", "deposit_value", "cust_no_deposit"]) delete job[k];
  }
  const diary = await buildDiary(env, job, { notes, files: field ? files : files, visits, office: isOffice(user), field });
  const filesOut = field ? files.filter((f) => !FIELD_HIDE.test(f.name.replace(/[_-]+/g, " "))) : files;
  let parcel = null, asbuilt = null;
  try {
    const pr = await env.CRM_DB.prepare("SELECT address, data, plan, created_at, asbuilt_at, asbuilt_by FROM crm_parcels WHERE job_id = ?").bind(id).first();
    if (pr) parcel = { address: pr.address, ...JSON.parse(pr.data), plan: pr.plan ? JSON.parse(pr.plan) : null, looked_up_at: pr.created_at };
    if (pr && pr.asbuilt_at) asbuilt = { at: pr.asbuilt_at, by: pr.asbuilt_by };
  } catch (e) { console.log("crm parcel read", String(e)); }
  const sand = (await sandStatus(env, [id]).catch((e) => { console.log("sand status", String(e)); return {}; }))[id] || null;
  return json({ pay_due, job, customer, contacts, badge_ids: badges.map((b) => b.badge_id), visits, notes: field ? notes.filter((n) => !FIELD_HIDE.test(n.body)) : notes, files: filesOut, diary, parcel, asbuilt, permit, materials, billing, sand, work_items, field, can_edit: can(user, "jobs_edit"),
    can: { edit: can(user, "jobs_edit"), schedule: can(user, "schedule"), billing: can(user, "billing"), payments: can(user, "payments"), take: can(user, "take_card"), texts: can(user, "texts"), all: isOffice(user) } });
}

const JOB_FIELDS = ["status", "category_id", "site_address", "billing_address", "description", "work_done", "po_number", "queue_id", "queue_staff_id", "queue_until", "customer_id", "total", "quote_sent", "invoice_sent", "paid", "permit_id"];

function jobValues(b) {
  const v = {};
  if ("status" in b) { if (!STATUSES.includes(b.status)) throw new Error("bad status"); v.status = b.status; }
  for (const k of ["category_id", "queue_id", "queue_staff_id", "customer_id", "permit_id"]) if (k in b) v[k] = intOrNull(b[k]);
  for (const [k, n] of [["site_address", 400], ["billing_address", 400], ["po_number", 80]]) if (k in b) v[k] = nn(oneLine(b[k], n), n);
  for (const k of ["description", "work_done"]) if (k in b) v[k] = nn(b[k], 8000);
  if ("queue_until" in b) v.queue_until = okDate(b.queue_until) ? b.queue_until : null;
  if ("total" in b) v.total = numOrNull(b.total);
  for (const k of ["quote_sent", "invoice_sent", "paid"]) if (k in b) v[k] = b[k] ? 1 : 0;
  return v;
}

async function idToUuid(env, table, id) {
  if (!id) return "";
  const r = await env.CRM_DB.prepare(`SELECT sm8_uuid FROM ${table} WHERE id = ?`).bind(id).first();
  return (r && r.sm8_uuid) || "";
}

async function sm8JobBody(env, v) {
  const out = {};
  if ("status" in v) out.status = v.status;
  if ("site_address" in v) out.job_address = v.site_address || "";
  if ("billing_address" in v) out.billing_address = v.billing_address || "";
  if ("description" in v) out.job_description = v.description || "";
  if ("work_done" in v) out.work_done_description = v.work_done || "";
  if ("po_number" in v) out.purchase_order_number = v.po_number || "";
  if ("category_id" in v) out.category_uuid = await idToUuid(env, "crm_categories", v.category_id);
  if ("queue_id" in v) out.queue_uuid = await idToUuid(env, "crm_queues", v.queue_id);
  if ("queue_staff_id" in v) out.queue_assigned_staff_uuid = await idToUuid(env, "crm_staff", v.queue_staff_id);
  if ("queue_until" in v) out.queue_expiry_date = v.queue_until ? v.queue_until + " 00:00:00" : "";
  if ("customer_id" in v) out.company_uuid = await idToUuid(env, "crm_customers", v.customer_id);
  return out;
}

async function updateJob(request, env, user, id) {
  const job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(id).first();
  if (!job) return bad("Job not found.", 404);
  const b = await readJson(request);
  let v;
  try { v = jobValues(b); } catch { return bad("That status isn't allowed."); }
  if (v.status && v.status !== job.status) {
    const today = nyNowString().slice(0, 10);
    if (v.status === "Work Order" && !job.work_order_date) v.work_order_date = today;
    if (v.status === "Completed" && !job.completion_date) v.completion_date = today;
  }
  // Moving into a queue: set its default "due back" date if none was given.
  if (v.queue_id && v.queue_id !== job.queue_id && !("queue_until" in b)) {
    const qd = await env.CRM_DB.prepare("SELECT default_days FROM crm_queues WHERE id = ?").bind(v.queue_id).first();
    if (qd && qd.default_days) {
      const d = new Date(nyNowString().slice(0, 10) + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + qd.default_days);
      v.queue_until = d.toISOString().slice(0, 10);
    }
  }
  if (v.queue_id === null) { v.queue_staff_id = null; v.queue_until = null; }
  const keys = Object.keys(v).filter((k) => JOB_FIELDS.includes(k) || k === "work_order_date" || k === "completion_date");
  const warnings = [];
  if (keys.length) {
    await env.CRM_DB.prepare(`UPDATE crm_jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`)
      .bind(...keys.map((k) => v[k]), id).run();
    const changes = [];
    if (v.status && v.status !== job.status) changes.push(`Status: ${job.status} → ${v.status}`);
    if ("queue_id" in v && v.queue_id !== job.queue_id) {
      const qn = v.queue_id ? (await env.CRM_DB.prepare("SELECT name FROM crm_queues WHERE id = ?").bind(v.queue_id).first() || {}).name : null;
      changes.push(qn ? `Moved to queue: ${qn}` : "Removed from queue");
    }
    if (changes.length) await systemNote(env, id, user, changes.join(" · "));
    if (job.sm8_uuid) {
      const body = await sm8JobBody(env, v);
      if (Object.keys(body).length) {
        const r = await pushSM8(env, "POST", `job/${job.sm8_uuid}.json`, body);
        if (r.warning) warnings.push(r.warning);
      }
    }
  }
  if (Array.isArray(b.badge_ids)) {
    const ids = [...new Set(b.badge_ids.map(intOrNull).filter(Boolean))];
    await env.CRM_DB.batch([
      env.CRM_DB.prepare("DELETE FROM crm_job_badges WHERE job_id = ?").bind(id),
      ...ids.map((bid) => env.CRM_DB.prepare("INSERT OR IGNORE INTO crm_job_badges (job_id, badge_id) VALUES (?, ?)").bind(id, bid)),
    ]);
    if (job.sm8_uuid) {
      const uu = [];
      for (const bid of ids) { const u = await idToUuid(env, "crm_badges", bid); if (u) uu.push(u); }
      const r = await pushSM8(env, "POST", `job/${job.sm8_uuid}.json`, { badges: JSON.stringify(uu) });
      if (r.warning) warnings.push(r.warning);
    }
  }
  return json({ ok: true, warnings });
}

export async function createJob(request, env, user) {
  const b = await readJson(request);
  let customerId = intOrNull(b.customer_id);
  const warnings = [];
  if (!customerId && b.new_customer && clean(b.new_customer.name, 160)) {
    const r = await insertCustomer(env, b.new_customer, user);
    customerId = r.id; if (r.warning) warnings.push(r.warning);
  }
  let v;
  try { v = jobValues({ status: "Quote", ...b, customer_id: customerId }); } catch { return bad("That status isn't allowed."); }
  if (!v.site_address && !customerId) return bad("Add a customer or a job address.");
  const tpl = intOrNull(b.template_id) ? await env.CRM_DB.prepare("SELECT * FROM crm_templates WHERE id = ?").bind(+b.template_id).first() : null;
  if (tpl) {
    if (!v.description) v.description = tpl.description || tpl.name;
    if (!v.category_id && tpl.category_id) v.category_id = tpl.category_id;
  }
  // The customer's billing address carries over; the job only brings its own site address.
  if (customerId && !v.billing_address) { const cb = await env.CRM_DB.prepare("SELECT billing_address, address FROM crm_customers WHERE id = ?").bind(customerId).first(); if (cb) v.billing_address = cb.billing_address || cb.address || null; }
  const today = nyNowString().slice(0, 10);
  let jobNo = null, sm8Uuid = null;
  if (await syncOn(env)) {
    // Create it in ServiceM8 first so both systems share the job number.
    const body = { status: v.status, job_address: v.site_address || "", billing_address: v.billing_address || "", job_description: v.description || "",
      purchase_order_number: v.po_number || "", category_uuid: await idToUuid(env, "crm_categories", v.category_id),
      company_uuid: await idToUuid(env, "crm_customers", customerId), date: today + " 00:00:00" };
    try {
      const res = await sm8(env, "POST", "job.json", body);
      sm8Uuid = res.headers.get("x-record-uuid");
      if (sm8Uuid) {
        const j = await (await sm8(env, "GET", `job/${sm8Uuid}.json`)).json();
        jobNo = intOrNull(j.generated_job_id);
      }
    } catch (e) {
      warnings.push("Created here, but ServiceM8 didn't take the new job: " + String(e.message || e).slice(0, 160));
    }
  }
  if (!jobNo) jobNo = await nextJobNo(env);
  const r = await env.CRM_DB.prepare(
    `INSERT INTO crm_jobs (job_no, sm8_uuid, customer_id, status, category_id, site_address, billing_address, description, po_number, queue_id, job_date, quote_date, work_order_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(jobNo, sm8Uuid, customerId, v.status, v.category_id || null, v.site_address || null, v.billing_address || null, v.description || null, v.po_number || null,
    v.queue_id || null, today, v.status === "Quote" ? today : null, v.status === "Work Order" ? today : null).run();
  const id = r.meta.last_row_id;
  // Job contact = the customer's main contact (or the inline new customer).
  const c = b.contact || (b.new_customer ? b.new_customer : null);
  let contact = c && (c.first || c.name || c.email || c.mobile) ? c : null;
  if (!contact && customerId) {
    const cc = await env.CRM_DB.prepare("SELECT first, last, email, phone, mobile FROM crm_customer_contacts WHERE customer_id = ? AND active = 1 ORDER BY is_primary DESC, id LIMIT 1").bind(customerId).first();
    const cu = await env.CRM_DB.prepare("SELECT name, email, phone, mobile FROM crm_customers WHERE id = ?").bind(customerId).first();
    contact = cc || (cu ? { name: cu.name, email: cu.email, phone: cu.phone, mobile: cu.mobile } : null);
  }
  if (contact) {
    for (const type of ["JOB", "BILLING"]) {
      const fake = new Request("https://x", { method: "POST", body: JSON.stringify({ ...contact, type }) });
      const res = await saveJobContact(fake, env, id, null);
      const d = await res.json(); if (d.warnings) warnings.push(...d.warnings);
    }
  }
  await systemNote(env, id, user, `Job created${tpl ? ` from template "${tpl.name}"` : ""}`);
  return json({ ok: true, id, job_no: jobNo, warnings: [...new Set(warnings)] });
}

export async function saveJobContact(request, env, jobId, contactId) {
  const b = await readJson(request);
  let first = clean(b.first, 80), last = clean(b.last, 80);
  if (!first && !last && b.name) { const parts = clean(b.name, 160).split(/\s+/); first = parts.shift() || ""; last = parts.join(" "); }
  const email = clean(b.email, 160);
  if (email && !validEmail(email)) return bad("That email address doesn't look right.");
  const vals = { type: clean(b.type || "JOB", 40).toUpperCase(), first: nn(first, 80), last: nn(last, 80), email: nn(email, 160), phone: nn(b.phone, 40), mobile: nn(b.mobile, 40) };
  let row;
  if (contactId) {
    row = await env.CRM_DB.prepare("SELECT * FROM crm_job_contacts WHERE id = ?").bind(contactId).first();
    if (!row) return bad("Contact not found.", 404);
    await env.CRM_DB.prepare("UPDATE crm_job_contacts SET type=?, first=?, last=?, email=?, phone=?, mobile=? WHERE id = ?")
      .bind(vals.type, vals.first, vals.last, vals.email, vals.phone, vals.mobile, contactId).run();
    jobId = row.job_id;
  } else {
    const r = await env.CRM_DB.prepare("INSERT INTO crm_job_contacts (job_id, type, first, last, email, phone, mobile) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, vals.type, vals.first, vals.last, vals.email, vals.phone, vals.mobile).run();
    contactId = r.meta.last_row_id;
  }
  const job = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  const warnings = [];
  if (job && job.sm8_uuid) {
    const body = { job_uuid: job.sm8_uuid, type: vals.type, first: vals.first || "", last: vals.last || "", email: vals.email || "", phone: vals.phone || "", mobile: vals.mobile || "" };
    const r = row && row.sm8_uuid ? await pushSM8(env, "POST", `jobcontact/${row.sm8_uuid}.json`, body) : await pushSM8(env, "POST", "jobcontact.json", body);
    if (r.uuid && !(row && row.sm8_uuid)) await env.CRM_DB.prepare("UPDATE crm_job_contacts SET sm8_uuid = ? WHERE id = ?").bind(r.uuid, contactId).run();
    if (r.warning) warnings.push(r.warning);
  }
  return json({ ok: true, id: contactId, warnings });
}

// Staff app → Archive / Restore: turn the person on or off in ServiceM8 too (if they're linked to it).
export async function sm8SetStaffActive(env, staffId, active) {
  const st = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_staff WHERE id = ?").bind(staffId).first();
  if (!st || !st.sm8_uuid) return { skipped: true };
  const r = await pushSM8(env, "POST", `staff/${st.sm8_uuid}.json`, { active: active ? 1 : 0 });
  return r && r.warning ? { warning: r.warning } : { ok: true };
}

/* ---- "Take site photos" text: once per visit, N minutes after check-in, only if no photos have gone on the job since.
   Setting photo_reminder_min (default 10; 0 turns it off). Runs on the 5-minute cron. ---- */
export async function runPhotoReminders(env, origin) {
  const min = Number(await getSetting(env, "photo_reminder_min", "10"));
  if (!(min > 0)) return { off: true };
  const now = nyNowString(), sinceNy = (m) => { const d = new Date(now.replace(" ", "T") + "Z"); d.setUTCMinutes(d.getUTCMinutes() - m); return d.toISOString().slice(0, 19).replace("T", " "); };
  const rows = (await env.CRM_DB.prepare(`SELECT v.id, v.job_id, v.checked_in_at, s.name AS staff, s.mobile, j.job_no, j.site_address, c.name AS customer
      FROM crm_visits v JOIN crm_staff s ON s.id = v.staff_id JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
      WHERE v.active = 1 AND v.checked_in_at IS NOT NULL AND v.checked_out_at IS NULL AND v.photo_reminded_at IS NULL
        AND v.checked_in_at <= ? AND v.checked_in_at >= ? LIMIT 20`).bind(sinceNy(min), sinceNy(180)).all()).results;
  let sent = 0, skipped = 0;
  for (const v of rows) {
    await env.CRM_DB.prepare("UPDATE crm_visits SET photo_reminded_at = ? WHERE id = ?").bind(now, v.id).run();
    const ph = await env.CRM_DB.prepare(`SELECT COUNT(*) n FROM crm_files WHERE job_id = ? AND deleted_at IS NULL AND created_at >= ?
        AND (mime LIKE 'image/%' OR lower(name) LIKE '%.jpg' OR lower(name) LIKE '%.jpeg' OR lower(name) LIKE '%.png' OR lower(name) LIKE '%.heic')`).bind(v.job_id, nyToUtc(v.checked_in_at)).first();
    if ((ph && ph.n) || !v.mobile || !twilioOn(env)) { skipped++; continue; }
    const first = String(v.staff || "").split(" ")[0];
    const r = await twilioSend(env, e164(v.mobile), `Hi ${first}, you're checked in at job #${v.job_no}${v.customer ? ` (${v.customer})` : ""}. Please take site photos: before you start, during, and when you're done.\n${origin}/crm/#/job/${v.job_id}`, origin);
    if (r.ok) sent++; else console.log("photo reminder", v.id, r.error);
  }
  return { checked: rows.length, sent, skipped };
}

/* ---- Completed work: what goes on the invoice under "Work done". Crew on the job and the office can write it. ---- */
async function saveWorkDone(request, env, user, id) {
  if (!(await canSeeJob(env, user, id))) return bad("That job isn't on your schedule.", 403);
  const job = await env.CRM_DB.prepare("SELECT id, sm8_uuid, work_done FROM crm_jobs WHERE id = ?").bind(id).first();
  if (!job) return bad("Job not found.", 404);
  const b = (await readJson(request)) || {};
  const text = String(b.work_done ?? "").replace(/\r\n/g, "\n").trim().slice(0, 8000) || null;
  if ((text || null) === (job.work_done || null)) return json({ ok: true, work_done: text, warnings: [] });
  await env.CRM_DB.prepare("UPDATE crm_jobs SET work_done = ?, updated_at = datetime('now') WHERE id = ?").bind(text, id).run();
  await systemNote(env, id, user, text ? `Completed work ${job.work_done ? "updated" : "written"} for the invoice` : "Completed work cleared");
  const warnings = [];
  if (job.sm8_uuid) { const r = await pushSM8(env, "POST", `job/${job.sm8_uuid}.json`, { work_done_description: text || "" }); if (r && r.warning) warnings.push(r.warning); }
  return json({ ok: true, work_done: text, warnings });
}

// AI draft of the completed work, written for the customer's invoice from what's on the job (no prices).
async function draftWorkDone(request, env, user, id) {
  if (!(await canSeeJob(env, user, id))) return bad("That job isn't on your schedule.", 403);
  const b = (await readJson(request)) || {};
  const one = (sql, ...a) => env.CRM_DB.prepare(sql).bind(...a).first().catch(() => null);
  const all = (sql, ...a) => env.CRM_DB.prepare(sql).bind(...a).all().then((r) => r.results).catch(() => []);
  const job = await one(`SELECT j.*, c.name AS customer, k.name AS category FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
      LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.id = ?`, id);
  if (!job) return bad("Job not found.", 404);
  const [items, notes, sys, tasks, visits, photos, receipts] = await Promise.all([
    all("SELECT name, qty FROM crm_job_items WHERE job_id = ? AND active = 1 ORDER BY sort, id", id),
    all("SELECT body, author, created_at FROM crm_notes WHERE job_id = ? AND kind = 'note' ORDER BY id DESC LIMIT 25", id),
    all("SELECT body FROM crm_notes WHERE job_id = ? AND kind = 'system' AND (body LIKE 'Checklist done:%' OR body LIKE 'Filled form:%' OR body LIKE 'Checked %') ORDER BY id DESC LIMIT 25", id),
    all("SELECT title, done_at FROM crm_tasks WHERE job_id = ? AND audience = 'field' ORDER BY id", id),
    all(`SELECT v.start_at, v.checked_in_at, v.checked_out_at, s.name AS staff FROM crm_visits v LEFT JOIN crm_staff s ON s.id = v.staff_id
         WHERE v.job_id = ? AND v.active = 1 ORDER BY v.start_at`, id),
    all("SELECT tag, COUNT(*) n FROM crm_files WHERE job_id = ? AND deleted_at IS NULL AND (mime LIKE 'image/%' OR tag IS NOT NULL) GROUP BY tag", id),
    all("SELECT material, loads, cu_yds, tons FROM crm_receipts WHERE job_id = ? AND voided_at IS NULL", id),
  ]);
  const strip = (t) => String(t || "").replace(/\$\s?[\d,]+(\.\d+)?/g, "").replace(/\s+\(pit receipt [^)]*\)/gi, "").trim();
  const facts = [
    `Job #${job.job_no}${job.category ? ` (${job.category})` : ""} at ${job.site_address || "the customer's property"}.`,
    job.description ? `What the customer asked for / the job description:\n${strip(job.description).slice(0, 2500)}` : "",
    items.length ? `Line items on the job (names only):\n${items.map((i) => `- ${strip(i.name).slice(0, 300)}${i.qty && i.qty !== 1 ? ` × ${+Number(i.qty).toFixed(2)}` : ""}`).join("\n")}` : "",
    tasks.length ? `Crew checklist:\n${tasks.map((t) => `- ${t.title}${t.done_at ? " (done)" : " (not ticked)"}`).join("\n")}` : "",
    visits.length ? `Visits:\n${visits.map((v) => `- ${v.start_at.slice(0, 10)}${v.staff ? `, ${v.staff}` : ""}${v.checked_in_at ? `, on site ${v.checked_in_at.slice(11, 16)}–${(v.checked_out_at || "").slice(11, 16) || "?"}` : ""}`).join("\n")}` : "",
    receipts.length ? `Material delivered (truck receipts): ${receipts.map((r) => [r.loads ? `${r.loads} load${r.loads == 1 ? "" : "s"}` : "", r.cu_yds ? `${r.cu_yds} cu yd` : "", r.tons ? `${r.tons} tons` : "", r.material || ""].filter(Boolean).join(" ")).join("; ")}` : "",
    photos.length ? `Photos taken: ${photos.map((p) => `${p.n} ${p.tag || "untagged"}`).join(", ")}` : "",
    notes.length ? `Crew and office notes (newest first):\n${notes.map((n) => `- ${strip(n.body).slice(0, 600)}`).join("\n")}` : "",
    sys.length ? `Job log:\n${sys.map((x) => `- ${x.body.slice(0, 200)}`).join("\n")}` : "",
    b.hint ? `What the tech says they did (most important, use it):\n${String(b.hint).slice(0, 2000)}` : "",
    b.current ? `Current draft to improve (keep anything true in it):\n${String(b.current).slice(0, 3000)}` : "",
  ].filter(Boolean).join("\n\n");
  const system = `You write the "Work completed" section of a septic company's invoice (Septic Specialists LLC, Jacksonville / St. Augustine, Florida).
Write for the homeowner: clear, professional, plain words, past tense, first person plural ("We pumped…").
Use ONLY facts given. Never invent measurements, gallons, depths, part numbers, findings or recommendations that aren't in the facts. Leave out prices, money, receipt numbers, permits fees and internal office talk.
Format: a short line of what the visit was, then 3–8 bullet points ("• ") of the work done, then (only if the notes mention it) one line starting "Notes:" with findings or recommendations for the customer.
Keep it under 140 words. Plain text only, no markdown headings or asterisks.`;
  let text;
  try { text = await claudeText(env, system, `Facts from the job:\n\n${facts}\n\nWrite the completed work for the invoice.`, 600); }
  catch (e) { return bad(String(e.message || e), 503); }
  text = text.replace(/\*\*/g, "").replace(/^#+\s*/gm, "").trim();
  return json({ draft: text });
}

// Delete a photo/file from a job's diary. The office (and anyone who can edit jobs) can delete any;
// installers and techs can delete what they uploaded themselves. The file stays in storage, just off the job.
async function deleteFile(env, user, id) {
  const f = await env.CRM_DB.prepare("SELECT * FROM crm_files WHERE id = ? AND deleted_at IS NULL").bind(id).first();
  if (!f) return bad("That file is already gone.", 404);
  if (f.job_id && !(await canSeeJob(env, user, f.job_id))) return bad("Not allowed.", 403);
  if (!(isOffice(user) || can(user, "jobs_edit") || (f.uploaded_by && f.uploaded_by === user.name)))
    return bad("You can delete photos you took. Ask the office to delete this one.", 403);
  await env.CRM_DB.prepare("UPDATE crm_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?").bind(user.name, id).run();
  const warnings = [];
  if (f.sm8_uuid) { const r = await pushSM8(env, "DELETE", `attachment/${f.sm8_uuid}.json`); if (r && r.warning) warnings.push(r.warning); }
  if (f.job_id) await systemNote(env, f.job_id, user, `Deleted ${/^image\//.test(f.mime || "") || /\.(jpe?g|png|heic|webp|avif)$/i.test(f.name) ? "photo" : "file"}: ${f.name}`);
  return json({ ok: true, warnings });
}

export async function systemNote(env, jobId, user, body) {
  await env.CRM_DB.prepare("INSERT INTO crm_notes (job_id, body, author, kind) VALUES (?, ?, ?, 'system')").bind(jobId, body, user ? user.name : "System").run();
}

async function addNote(request, env, user, jobId) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const b = await readJson(request);
  const body = clean(b.body, 8000);
  if (!body) return bad("Write a note first.");
  const r = await env.CRM_DB.prepare("INSERT INTO crm_notes (job_id, body, author) VALUES (?, ?, ?)").bind(jobId, body, user.name).run();
  await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
  const job = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  const warnings = [];
  if (job && job.sm8_uuid) {
    const p = await pushSM8(env, "POST", "note.json", { related_object: "job", related_object_uuid: job.sm8_uuid, note: `${body}\n— ${user.name} (CRM)` });
    if (p.uuid) await env.CRM_DB.prepare("UPDATE crm_notes SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, r.meta.last_row_id).run();
    if (p.warning) warnings.push(p.warning);
  }
  return json({ ok: true, id: r.meta.last_row_id, warnings });
}

/* ------------------------------------------------------------------ files */

const safeName = (n) => clean(String(n || "file").replace(/[\\/:*?"<>|]+/g, "-"), 140) || "file";
const MIME = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", txt: "text/plain", csv: "text/csv", mp4: "video/mp4", mov: "video/quicktime" };

async function uploadFiles(request, env, user, jobId) {
  if (!env.CRM_FILES) return bad("File storage isn't connected (CRM_FILES binding missing).", 503);
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  let form;
  try { form = await request.formData(); } catch { return bad("Upload failed. Please try again."); }
  const files = form.getAll("file").filter((f) => f && typeof f === "object" && f.size);
  if (!files.length) return bad("Pick a file or take a photo.");
  const saved = [], tags = form.getAll("tag").map((t) => clean(t, 40) || null);
  for (const [i, f] of files.slice(0, 20).entries()) {
    if (f.size > MAX_FILE) return bad(`${f.name} is over 50 MB.`);
    const name = safeName(f.name);
    const key = `job-${jobId}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    const mime = f.type || MIME[(name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
    await env.CRM_FILES.put(key, f.stream(), { httpMetadata: { contentType: mime } });
    const tag = tags[i] || null;
    const r = await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by, tag) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, name, key, mime, f.size, user.name, tag).run();
    saved.push({ id: r.meta.last_row_id, name, tag });
  }
  const formName = clean(form.get("form_name"), 160);
  await systemNote(env, jobId, user, formName ? `Filled form: ${formName}` : `Added ${saved.length === 1 ? "file" : saved.length + " files"}: ${saved.map((s) => s.name).join(", ")}`);
  return json({ ok: true, saved });
}

async function getFile(env, user, id, url) {
  const f = await env.CRM_DB.prepare("SELECT * FROM crm_files WHERE id = ?").bind(id).first();
  if (!f || (f.deleted_at && !isOffice(user))) return bad("File not found.", 404);
  if (f.job_id ? !(await canSeeJob(env, user, f.job_id)) : f.customer_id && !isOffice(user)) return bad("Not allowed.", 403);
  if (!env.CRM_FILES) return bad("File storage isn't connected.", 503);
  // ServiceM8 attachment not copied yet: pull it in now and keep it.
  if (!f.r2_key && f.sm8_uuid) {
    if (!env.SERVICEM8_API_KEY) return bad("This file is still in ServiceM8, which isn't connected.", 503);
    const res = await sm8(env, "GET", `Attachment/${f.sm8_uuid}.file`);
    const buf = await res.arrayBuffer();
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    const mime = MIME[ext] || (res.headers.get("Content-Type") || "application/octet-stream").split(";")[0];
    const key = `job-${f.job_id}/sm8-${f.sm8_uuid}-${safeName(f.name)}`;
    await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: mime } });
    await env.CRM_DB.prepare("UPDATE crm_files SET r2_key = ?, mime = ?, size = ? WHERE id = ?").bind(key, mime, buf.byteLength, id).run();
    f.r2_key = key; f.mime = mime;
  }
  const obj = await env.CRM_FILES.get(f.r2_key);
  if (!obj) return bad("File is missing from storage.", 404);
  const dl = url.searchParams.get("dl") === "1";
  return new Response(obj.body, {
    headers: {
      "Content-Type": f.mime || "application/octet-stream",
      "Content-Disposition": `${dl ? "attachment" : "inline"}; filename="${f.name.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
}

/* ------------------------------------------------------------------ permits link */

async function linkPermit(request, env, user, jobId) {
  const b = await readJson(request);
  const job = await env.CRM_DB.prepare("SELECT j.*, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  let permitId = intOrNull(b.permit_id);
  if (b.create) {
    const contact = await env.CRM_DB.prepare("SELECT first, last, email, phone, mobile FROM crm_job_contacts WHERE job_id = ? AND active = 1 ORDER BY type = 'JOB' DESC LIMIT 1").bind(jobId).first() || {};
    const r = await env.DB.prepare(
      `INSERT INTO permits (address, job_no, status, customer_name, customer_phone, customer_email, sm8_job_uuid) VALUES (?, ?, 'Application', ?, ?, ?, ?)`
    ).bind(job.site_address, String(job.job_no || ""), job.customer || fullName(contact) || null, contact.mobile || contact.phone || null, contact.email || null, job.sm8_uuid || null).run();
    permitId = r.meta.last_row_id;
    await env.DB.prepare("INSERT INTO notes (permit_id, body, author, kind) VALUES (?, ?, ?, 'system')").bind(permitId, `Permit started from CRM job #${job.job_no}`, user.name).run();
  }
  let newPermit = null;
  if (permitId) {
    newPermit = await env.DB.prepare("SELECT id, permit_no, sm8_job_uuid, job_no FROM permits WHERE id = ?").bind(permitId).first();
    if (!newPermit) return bad("Permit not found.", 404);
  } else if (!b.none) return bad("Pick a permit.");
  // The permit this job showed before (if it's being swapped out): unhook it from this job.
  const oldId = intOrNull(b.old_permit_id);
  if (oldId && oldId !== permitId) {
    const old = await env.DB.prepare("SELECT id, sm8_job_uuid, job_no FROM permits WHERE id = ?").bind(oldId).first();
    if (old) {
      if (job.sm8_uuid && old.sm8_job_uuid === job.sm8_uuid) await env.DB.prepare("UPDATE permits SET sm8_job_uuid = NULL WHERE id = ?").bind(oldId).run();
      if (old.job_no && String(old.job_no).replace(/\D/g, "") === String(job.job_no)) await env.DB.prepare("UPDATE permits SET job_no = NULL WHERE id = ?").bind(oldId).run();
      await env.DB.prepare("INSERT INTO notes (permit_id, body, author, kind) VALUES (?, ?, ?, 'system')").bind(oldId, `Unlinked from CRM job #${job.job_no} (wrong permit)`, user.name).run();
    }
  }
  if (newPermit && !b.create) {
    if (job.sm8_uuid && !newPermit.sm8_job_uuid) await env.DB.prepare("UPDATE permits SET sm8_job_uuid = ? WHERE id = ?").bind(job.sm8_uuid, permitId).run();
    if (!newPermit.job_no && job.job_no) await env.DB.prepare("UPDATE permits SET job_no = ? WHERE id = ?").bind(String(job.job_no), permitId).run();
    await env.DB.prepare("INSERT INTO notes (permit_id, body, author, kind) VALUES (?, ?, ?, 'system')").bind(permitId, `Linked to CRM job #${job.job_no}`, user.name).run();
  }
  await env.CRM_DB.prepare("UPDATE crm_jobs SET permit_id = ?, updated_at = datetime('now') WHERE id = ?").bind(permitId || 0, jobId).run();
  await systemNote(env, jobId, user, b.create ? "Permit record started in Permit Progress"
    : !permitId ? "Permit removed from this job"
    : oldId && oldId !== permitId ? `Permit changed to ${newPermit.permit_no || "#" + permitId}` : `Linked to permit ${newPermit.permit_no || "#" + permitId}`);
  return json({ ok: true, permit_id: permitId || null });
}

/* ------------------------------------------------------------------ pipeline & schedule */

async function visitsBetween(env, from, to, staffId) {
  const rows = await env.CRM_DB.prepare(
    `SELECT v.id, v.job_id, v.staff_id, v.start_at, v.end_at, v.note, v.checked_in_at, v.checked_out_at, v.grp, v.kind,
       j.job_no, j.status, j.site_address, j.description, j.category_id, j.lat, j.lng, c.name AS customer
     FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
     WHERE v.active = 1 AND v.start_at <= ? AND v.end_at >= ? ${staffId ? "AND v.staff_id = ?" : ""}
     ORDER BY v.start_at`
  ).bind(to, from, ...(staffId ? [staffId] : [])).all();
  return rows.results;
}

async function schedule(env, url) {
  const from = url.searchParams.get("from"), to = url.searchParams.get("to");
  if (!okDate(from) || !okDate(to)) return bad("Pick dates.");
  return json({ visits: await visitsBetween(env, from + " 00:00:00", to + " 23:59:59") });
}

async function unscheduled(env, url) {
  const today = nyNowString().slice(0, 10);
  const status = url.searchParams.get("status") === "Quote" ? "Quote" : "Work Order";
  const rows = await env.CRM_DB.prepare(
    `${JOB_SELECT} WHERE j.active = 1 AND j.status = ?
     AND NOT EXISTS (SELECT 1 FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= ?)
     ORDER BY j.queue_id IS NOT NULL, j.updated_at DESC LIMIT 200`
  ).bind(status, today).all();
  return json({ jobs: rows.results });
}

// Dispatch side lists: jobs booked from today on (with their next booking), and jobs completed in the last 30 days.
async function dispatchLists(env) {
  const today = nyNowString().slice(0, 10), ago = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const booked = (await env.CRM_DB.prepare(`SELECT j.id, j.job_no, j.status, j.site_address, j.description, c.name AS customer, MIN(v.start_at) AS next_visit,
      GROUP_CONCAT(DISTINCT s.name) AS staff FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_staff s ON s.id = v.staff_id
      WHERE v.active = 1 AND j.active = 1 AND v.start_at >= ? GROUP BY j.id ORDER BY next_visit LIMIT 200`).bind(today + " 00:00:00").all()).results;
  const done = (await env.CRM_DB.prepare(`SELECT j.id, j.job_no, j.status, j.site_address, j.description, j.completion_date, c.name AS customer
      FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.active = 1 AND j.status = 'Completed' AND j.completion_date >= ? ORDER BY j.completion_date DESC LIMIT 200`).bind(ago).all()).results;
  return json({ booked, completed: done });
}

async function mySchedule(env, user, url) {
  const me = await myStaff(env, user);
  if (!me) return json({ me: null, visits: [], note: "Your login isn't matched to a staff member yet. Ask the office to link it under More → Staff." });
  const day = okDate(url.searchParams.get("day")) ? url.searchParams.get("day") : nyNowString().slice(0, 10);
  const days = Math.min(14, intOrNull(url.searchParams.get("days")) || 1);
  const end = new Date(day + "T12:00:00Z"); end.setUTCDate(end.getUTCDate() + days - 1);
  return json({ me: { id: me.id, name: me.name }, day, visits: await visitsBetween(env, day + " 00:00:00", end.toISOString().slice(0, 10) + " 23:59:59", me.id) });
}

// A field login's own dashboard: today, the week ahead, this week's work and their recent activity.
async function myDashboard(env, user) {
  const me = await myStaff(env, user);
  const today = nyNowString().slice(0, 10);
  const add = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  if (!me) return json({ me: null, note: "Your login isn't matched to your name on the schedule yet. Ask the office to link it (Staff app → your name → Access, or CRM → More → Staff)." });
  const since = add(today, -14);
  const q = (sql, ...b) => env.CRM_DB.prepare(sql).bind(...b).all().then((r) => r.results).catch((e) => { console.log("my dash", String(e)); return []; });
  const [upcoming, done, notes, files, receipts] = await Promise.all([
    visitsBetween(env, today + " 00:00:00", add(today, 6) + " 23:59:59", me.id),
    q(`SELECT v.id, v.job_id, v.kind, v.start_at, v.checked_in_at, v.checked_out_at, j.job_no, j.site_address, c.name AS customer
       FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
       WHERE v.active = 1 AND v.staff_id = ? AND v.start_at >= ? AND v.start_at < ? ORDER BY v.start_at DESC LIMIT 60`, me.id, since + " 00:00:00", today + " 23:59:59"),
    q(`SELECT n.id, n.job_id, n.body, n.created_at, j.job_no FROM crm_notes n LEFT JOIN crm_jobs j ON j.id = n.job_id
       WHERE n.kind = 'note' AND n.author = ? AND n.created_at >= ? ORDER BY n.id DESC LIMIT 30`, user.name, since),
    q(`SELECT f.id, f.job_id, f.name, f.mime, f.created_at, j.job_no FROM crm_files f LEFT JOIN crm_jobs j ON j.id = f.job_id
       WHERE f.uploaded_by = ? AND f.created_at >= ? AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 30`, user.name, since),
    q(`SELECT id, kind, receipt_no, job_id, receipt_date, supplier_name, loads, material, created_at FROM crm_receipts
       WHERE user_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 30`, user.id, since),
  ]);
  // Notes, files and receipts are stamped in UTC; check-ins in New York time. Put everything in New York time.
  const ny = (utc) => { try { return new Date(String(utc).replace(" ", "T") + "Z").toLocaleString("sv-SE", { timeZone: TZ }).slice(0, 16); } catch { return utc; } };
  const act = [];
  for (const v of done) {
    if (v.checked_out_at) act.push({ at: String(v.checked_out_at).slice(0, 16), type: "done", job_id: v.job_id, job_no: v.job_no, text: `Finished ${VISIT_KINDS[v.kind] && v.kind !== "job" ? VISIT_KINDS[v.kind].toLowerCase() : "job"} at ${v.customer || v.site_address || "#" + v.job_no}` });
    else if (v.checked_in_at) act.push({ at: String(v.checked_in_at).slice(0, 16), type: "in", job_id: v.job_id, job_no: v.job_no, text: `Checked in at ${v.customer || v.site_address || "#" + v.job_no}` });
  }
  // A truck receipt also leaves a diary note and a PDF: show it once.
  const rcpt = /^(pit|dump|pump-?out)?\s*receipt\b|\breceipt [\w-]+\.pdf$/i;
  for (const n of notes) if (!rcpt.test(n.body)) act.push({ at: ny(n.created_at), type: "note", job_id: n.job_id, job_no: n.job_no, text: String(n.body).slice(0, 160) });
  for (const f of files) if (!rcpt.test(f.name)) act.push({ at: ny(f.created_at), type: /^image\//.test(f.mime || "") ? "photo" : "file", job_id: f.job_id, job_no: f.job_no, text: f.name, file_id: f.id });
  for (const r of receipts) act.push({ at: ny(r.created_at), type: "receipt", job_id: r.job_id, text: `${r.kind === "pump" ? "Pump-out" : r.kind === "dump" ? "Dump" : "Pit"} receipt #${r.receipt_no}${r.supplier_name ? " · " + r.supplier_name : ""}${r.loads ? ` · ${+r.loads} load${r.loads == 1 ? "" : "s"}` : ""}` });
  act.sort((a, b) => b.at.localeCompare(a.at));
  let week = null;
  try { const R = periodRange(new URL("https://x/?period=week")); const { rows } = await computeStats(env, R, me.id); const r = rows[0] || {};
    week = { from: R.from, to: R.to, jobs: r.jobs || 0, installs: r.installs || 0, service: r.service || 0, pumpouts: r.pumpouts || 0, loads: r.loads || 0, hours: r.hours || 0, completed: r.completed || 0 }; } catch (e) { console.log("my week", String(e)); }
  const todays = upcoming.filter((v) => v.start_at.slice(0, 10) <= today);
  return json({ me: { id: me.id, name: me.name, job_title: me.job_title || null, color: me.color || null }, today,
    summary: { today: todays.length, done_today: todays.filter((v) => v.checked_out_at).length, on_site: todays.find((v) => v.checked_in_at && !v.checked_out_at) || null,
      next: todays.find((v) => !v.checked_in_at) || upcoming.find((v) => v.start_at.slice(0, 10) > today) || null, week_ahead: upcoming.length },
    upcoming, week, activity: act.slice(0, 40), perms: user.perms });
}

export const VISIT_KINDS = { job: "Job visit", pump: "Pump-out", service: "Service call", atu: "ATU maintenance", install: "Install", dump: "Dump truck" };
// Bookings can have several staff: one visit row each, linked by grp. Times, note and kind move together;
// each person's row can be moved to another person on its own (dragging on the dispatch board).
export async function saveVisit(request, env, user, visitId, jobId) {
  const b = (await readJson(request)) || {};
  const ids = Array.isArray(b.staff_ids) ? [...new Set(b.staff_ids.map(intOrNull).filter(Boolean))] : null;
  const out = async (res) => ({ res, data: await res.clone().json().catch(() => ({})) });
  if (!visitId) {
    if (!ids || ids.length <= 1) return saveVisitCore(env, user, null, jobId, ids && ids.length ? { ...b, staff_id: ids[0] } : b);
    const grp = randomToken().slice(0, 12), made = [], warnings = [];
    for (const sid of ids) {
      const { res, data } = await out(await saveVisitCore(env, user, null, jobId, { ...b, staff_id: sid }, { grp }));
      if (!res.ok) return res;
      made.push(data.id); warnings.push(...(data.warnings || []));
    }
    return json({ ok: true, id: made[0], ids: made, warnings });
  }
  const old = await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE id = ? AND active = 1").bind(visitId).first();
  if (!old) return bad("That booking is gone.", 404);
  const members = old.grp ? (await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE grp = ? AND active = 1").bind(old.grp).all()).results : [old];
  const shared = {}; for (const k of ["start_at", "end_at", "note", "kind", "loads"]) if (k in b) shared[k] = b[k];
  const warnings = [];
  // This person's row (may also change who it's for).
  const { res, data } = await out(await saveVisitCore(env, user, old.id, null, { ...shared, ...(b.staff_id && !ids ? { staff_id: b.staff_id } : {}) }));
  if (!res.ok) return res;
  warnings.push(...(data.warnings || []));
  // Everyone else on the booking gets the same time / note / kind.
  if (Object.keys(shared).length) for (const m of members) if (m.id !== old.id) {
    const r2 = await out(await saveVisitCore(env, user, m.id, null, shared)); warnings.push(...(r2.data.warnings || []));
  }
  // Add or remove people.
  if (ids && ids.length) {
    const cur = (await env.CRM_DB.prepare(old.grp ? "SELECT * FROM crm_visits WHERE grp = ? AND active = 1" : "SELECT * FROM crm_visits WHERE id = ? AND active = 1").bind(old.grp || old.id).all()).results;
    let grp = old.grp;
    const adds = ids.filter((sid) => !cur.some((m) => m.staff_id === sid));
    if (adds.length && !grp) { grp = randomToken().slice(0, 12); await env.CRM_DB.prepare("UPDATE crm_visits SET grp = ? WHERE id = ?").bind(grp, old.id).run(); }
    const base = cur.find((m) => m.id === old.id) || cur[0];
    for (const sid of adds) {
      const r3 = await out(await saveVisitCore(env, user, null, base.job_id, { staff_id: sid, start_at: base.start_at, end_at: base.end_at, note: base.note, kind: base.kind }, { grp }));
      if (!r3.res.ok) return r3.res; warnings.push(...(r3.data.warnings || []));
    }
    for (const m of cur) if (!ids.includes(m.staff_id)) await removeVisitRow(env, user, m, warnings);
  }
  return json({ ok: true, id: old.id, warnings });
}

export async function saveVisitCore(env, user, visitId, jobId, b, { grp } = {}) {
  let old = null;
  if (visitId) {
    old = await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE id = ? AND active = 1").bind(visitId).first();
    if (!old) return bad("That booking is gone.", 404);
    jobId = old.job_id;
  }
  const start = b.start_at ?? old?.start_at, end = b.end_at ?? old?.end_at;
  if (!okDateTime(start) || !okDateTime(end)) return bad("Pick a start and end time.");
  const s = start.length === 16 ? start + ":00" : start, e = end.length === 16 ? end + ":00" : end;
  if (e <= s) return bad("The end time has to be after the start.");
  const staffId = "staff_id" in b ? intOrNull(b.staff_id) : old?.staff_id;
  if (!staffId) return bad("Pick who's doing it.");
  const note = "note" in b ? nn(b.note, 1000) : old?.note ?? null;
  const kind = "kind" in b ? (VISIT_KINDS[b.kind] ? b.kind : "job") : old?.kind || "job";
  const job = await env.CRM_DB.prepare("SELECT id, job_no, sm8_uuid, status FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  // Clash check (warn, don't block: two-person jobs are normal).
  const clash = await env.CRM_DB.prepare(
    `SELECT v.start_at, v.end_at, j.job_no FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id
     WHERE v.active = 1 AND v.staff_id = ? AND v.start_at < ? AND v.end_at > ? AND v.id <> ? LIMIT 1`
  ).bind(staffId, e, s, visitId || -1).first();
  let id = visitId;
  if (visitId) {
    await env.CRM_DB.prepare("UPDATE crm_visits SET staff_id = ?, start_at = ?, end_at = ?, note = ?, kind = ? WHERE id = ?").bind(staffId, s, e, note, kind, visitId).run();
    if (kind !== (old.kind || "job")) await rekindVisit(env, visitId).catch((x) => console.log("work order kind", String(x)));
  } else {
    const r = await env.CRM_DB.prepare("INSERT INTO crm_visits (job_id, staff_id, start_at, end_at, note, created_by, kind, grp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, staffId, s, e, note, user.name, kind, grp || null).run();
    id = r.meta.last_row_id;
    // Booking a quote turns it into a work order, like ServiceM8 does.
    if (job.status === "Quote" && b.make_work_order !== false) {
      await env.CRM_DB.prepare("UPDATE crm_jobs SET status = 'Work Order', work_order_date = ifnull(work_order_date, ?) WHERE id = ?").bind(s.slice(0, 10), jobId).run();
      if (job.sm8_uuid) await pushSM8(env, "POST", `job/${job.sm8_uuid}.json`, { status: "Work Order" });
    }
  }
  // Dump truck bookings can set the loads needed on the job at the same time.
  if (kind === "dump" && b.loads !== undefined && b.loads !== null && b.loads !== "") {
    const n = parseFloat(b.loads);
    if (isFinite(n) && n >= 0) await env.CRM_DB.prepare("UPDATE crm_jobs SET sand_needed = ? WHERE id = ?").bind(r2(n), jobId).run();
  }
  await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
  await syncWork(env, jobId).catch((x) => console.log("work order", String(x)));
  const staff = await env.CRM_DB.prepare("SELECT name, sm8_uuid FROM crm_staff WHERE id = ?").bind(staffId).first();
  await systemNote(env, jobId, user, `${visitId ? "Rescheduled" : "Scheduled"}${kind !== "job" ? " " + VISIT_KINDS[kind].toLowerCase() : ""}: ${staff ? staff.name : "staff"}, ${s.slice(0, 16)} – ${e.slice(11, 16)}`);
  const warnings = [];
  if (job.sm8_uuid) {
    const body = { job_uuid: job.sm8_uuid, staff_uuid: staff?.sm8_uuid || "", start_date: s, end_date: e, activity_was_scheduled: 1 };
    const vrow = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_visits WHERE id = ?").bind(id).first();
    const r = vrow && vrow.sm8_uuid ? await pushSM8(env, "POST", `jobactivity/${vrow.sm8_uuid}.json`, body) : await pushSM8(env, "POST", "jobactivity.json", body);
    if (r.uuid && !(vrow && vrow.sm8_uuid)) await env.CRM_DB.prepare("UPDATE crm_visits SET sm8_uuid = ? WHERE id = ?").bind(r.uuid, id).run();
    if (r.warning) warnings.push(r.warning);
  }
  if (clash) warnings.push(`Heads up: ${staff ? staff.name : "they"} already has job #${clash.job_no} from ${clash.start_at.slice(11, 16)} to ${clash.end_at.slice(11, 16)}.`);
  return json({ ok: true, id, warnings });
}

async function removeVisitRow(env, user, v, warnings) {
  await env.CRM_DB.prepare("UPDATE crm_visits SET active = 0 WHERE id = ?").bind(v.id).run();
  const st = v.staff_id ? await env.CRM_DB.prepare("SELECT name FROM crm_staff WHERE id = ?").bind(v.staff_id).first() : null;
  await systemNote(env, v.job_id, user, `Removed booking ${v.start_at.slice(0, 16)}${st ? " (" + st.name + ")" : ""}`);
  if (v.sm8_uuid) { const r = await pushSM8(env, "DELETE", `jobactivity/${v.sm8_uuid}.json`); if (r.warning) warnings.push(r.warning); }
}
export async function deleteVisit(env, user, id, url) {
  const v = await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE id = ? AND active = 1").bind(id).first();
  if (!v) return bad("That booking is gone.", 404);
  const all = url && url.searchParams.get("all") === "1" && v.grp;
  const rows = all ? (await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE grp = ? AND active = 1").bind(v.grp).all()).results : [v];
  const warnings = [];
  for (const r of rows) await removeVisitRow(env, user, r, warnings);
  return json({ ok: true, warnings });
}

// The crew's way to open the permit, site plan or as-built from a job they're on (they can't open Permit Progress).
async function jobPermitDoc(env, user, jobId, docId, url) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const job = await env.CRM_DB.prepare("SELECT id, job_no, sm8_uuid, permit_id FROM crm_jobs WHERE id = ?").bind(jobId).first();
  const doc = await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND category IN ('permit','application','asbuilt')").bind(docId).first();
  if (!job || !doc) return bad("Not found", 404);
  const p = await env.DB.prepare("SELECT id, sm8_job_uuid, job_no FROM permits WHERE id = ?").bind(doc.permit_id).first();
  const linked = p && (job.permit_id > 0 ? job.permit_id === p.id
    : job.permit_id !== 0 && ((p.sm8_job_uuid && p.sm8_job_uuid === job.sm8_uuid) || (p.job_no && String(p.job_no).replace("#", "").trim() === String(job.job_no))));
  if (!linked) return bad("That document isn't on this job's permit.", 403);
  if (!doc.r2_key) return doc.external_url ? Response.redirect(doc.external_url, 302) : bad("Not found", 404);
  const obj = env.DOCS && (await env.DOCS.get(doc.r2_key));
  if (!obj) return bad("File is missing from storage.", 404);
  const mime = doc.mime || "application/octet-stream", inline = /^(application\/pdf|image\/)/i.test(mime) && url.searchParams.get("dl") !== "1";
  return new Response(obj.body, { headers: { "Content-Type": mime, "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(doc.name)}`, "Cache-Control": "private, max-age=300" } });
}

// Crew back on a job with no open booking of their own (second trip, call-back): book them now for 2 hours and check them in.
async function checkInNow(env, user, jobId) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const me = await myStaff(env, user);
  if (!me) return bad("Your login isn't linked to anyone on the schedule. Ask the office to link you in Staff → Access.");
  const now = nyNowString(), today = now.slice(0, 10);
  const open = await env.CRM_DB.prepare(`SELECT id FROM crm_visits WHERE job_id = ? AND staff_id = ? AND active = 1 AND checked_out_at IS NULL AND substr(start_at, 1, 10) = ? ORDER BY start_at LIMIT 1`).bind(jobId, me.id, today).first();
  let id = open && open.id;
  if (!id) {
    const end = new Date(now.replace(" ", "T") + "Z"); end.setUTCHours(end.getUTCHours() + 2);
    const res = await saveVisitCore(env, user, null, jobId, { staff_id: me.id, start_at: now.slice(0, 16), end_at: end.toISOString().slice(0, 16).replace("T", " "), note: "Added on site by " + user.name, make_work_order: false });
    const data = await res.clone().json();
    if (!res.ok) return res;
    id = data.id;
  }
  return checkInOut(env, user, id, "checkin");
}

async function checkInOut(env, user, id, which) {
  const v = await env.CRM_DB.prepare("SELECT * FROM crm_visits WHERE id = ? AND active = 1").bind(id).first();
  if (!v) return bad("That booking is gone.", 404);
  if (!isOffice(user)) {
    const me = await myStaff(env, user);
    if (!me || me.id !== v.staff_id) return bad("That isn't your booking.", 403);
  }
  const now = nyNowString();
  if (which === "checkin") await env.CRM_DB.prepare("UPDATE crm_visits SET checked_in_at = ? WHERE id = ?").bind(now, id).run();
  else await env.CRM_DB.prepare("UPDATE crm_visits SET checked_out_at = ?, checked_in_at = ifnull(checked_in_at, ?) WHERE id = ?").bind(now, now, id).run();
  await systemNote(env, v.job_id, user, which === "checkin" ? `Checked in (${now.slice(11, 16)})` : `Checked out (${now.slice(11, 16)})`);
  return json({ ok: true, at: now, job_id: v.job_id, visit_id: v.id });
}

/* ------------------------------------------------------------------ customers */

async function listCustomers(env, url) {
  const q = clean(url.searchParams.get("q"), 100);
  const where = ["c.active = 1"], bind = [];
  if (q) {
    where.push(`(c.name LIKE ? OR c.email LIKE ? OR c.phone LIKE ? OR c.mobile LIKE ? OR c.address LIKE ?
      OR EXISTS (SELECT 1 FROM crm_customer_contacts x WHERE x.customer_id = c.id AND (x.first || ' ' || ifnull(x.last,'') LIKE ? OR x.email LIKE ? OR x.mobile LIKE ? OR x.phone LIKE ?)))`);
    for (let i = 0; i < 9; i++) bind.push(`%${q}%`);
  }
  const rows = await env.CRM_DB.prepare(
    `SELECT c.id, c.name, c.email, c.phone, c.mobile, c.address,
       (SELECT COUNT(*) FROM crm_jobs j WHERE j.customer_id = c.id AND j.active = 1) AS jobs,
       (SELECT MAX(j.updated_at) FROM crm_jobs j WHERE j.customer_id = c.id) AS last_job
     FROM crm_customers c WHERE ${where.join(" AND ")} ORDER BY ${q ? "c.name" : "last_job DESC"} LIMIT 150`
  ).bind(...bind).all();
  return json({ customers: rows.results });
}

export const runPermitMail = (env) => readPermitMail(env, { createJob, systemNote });

// The same customer entered more than once (ServiceM8 made a new record per site for some builders): same name, and the
// same phone, email or billing address. "Vance, Hayden" and "Hayden Vance" are the same name.
const nameKey = (s) => String(s || "").toLowerCase().replace(/\(deleted\)/g, "").replace(/[^a-z0-9 ,&]/g, "").split(/[\s,]+/).filter(Boolean).sort().join(" ");
async function sameCustomer(env, c) {
  const key = nameKey(c.name), digits = (s) => String(s || "").replace(/\D/g, "").slice(-10), low = (s) => String(s || "").trim().toLowerCase();
  const first = key.split(" ").sort((a, b) => b.length - a.length)[0]; if (!first || first.length < 3) return [];
  const rows = (await env.CRM_DB.prepare("SELECT id, name, email, phone, mobile, address, billing_address FROM crm_customers WHERE id <> ? AND name LIKE ? AND (active = 1 OR EXISTS (SELECT 1 FROM crm_jobs j WHERE j.customer_id = crm_customers.id AND j.active = 1)) LIMIT 100").bind(c.id, `%${first}%`).all()).results;
  const phones = [digits(c.phone), digits(c.mobile)].filter((x) => x.length === 10), bill = low(c.billing_address || c.address);
  return rows.filter((r) => nameKey(r.name) === key && ([r.phone, r.mobile].some((p) => phones.includes(digits(p))) || (low(c.email) && low(r.email) === low(c.email)) || (bill && low(r.billing_address || r.address) === bill)));
}

async function getCustomer(env, id, user) {
  const c = await env.CRM_DB.prepare("SELECT * FROM crm_customers WHERE id = ?").bind(id).first();
  if (!c) return bad("Customer not found.", 404);
  delete c.raw;
  const also = await sameCustomer(env, c), ids = [id, ...also.map((x) => x.id)].slice(0, 60), inIds = ids.map(() => "?").join(","), in45 = ids.slice(0, 45).map(() => "?").join(",");
  const [contacts, jobs, docs] = await Promise.all([
    env.CRM_DB.prepare("SELECT * FROM crm_customer_contacts WHERE customer_id = ? AND active = 1 ORDER BY is_primary DESC, id").bind(id).all(),
    env.CRM_DB.prepare(`${JOB_SELECT.replace("j.total,", "j.total, ifnull(j.amount_paid, 0) AS amount_paid, j.invoice_date, j.created_at,")} WHERE j.customer_id IN (${inIds}) AND j.active = 1 ORDER BY COALESCE(j.completion_date, j.job_date, j.created_at) DESC, j.id DESC LIMIT 1000`).bind(...ids).all(),
    // The customer's folder: papers filed to the customer, and the PDFs on any of their jobs.
    env.CRM_DB.prepare(`SELECT f.id, f.name, f.tag, f.created_at, f.uploaded_by, f.job_id, j.job_no, j.site_address FROM crm_files f LEFT JOIN crm_jobs j ON j.id = f.job_id WHERE f.deleted_at IS NULL
      AND (f.customer_id IN (${in45}) OR (f.job_id IN (SELECT id FROM crm_jobs WHERE active = 1 AND customer_id IN (${in45})) AND (f.mime = 'application/pdf' OR lower(f.name) LIKE '%.pdf'))) ORDER BY f.created_at DESC, f.id DESC LIMIT 300`).bind(...ids.slice(0, 45), ...ids.slice(0, 45)).all(),
  ]);
  const out = { customer: c, contacts: contacts.results, jobs: jobs.results, docs: docs.results, also: also.map((x) => ({ id: x.id, name: x.name, address: x.address })) };
  if (can(user, "billing") || can(user, "payments")) out.money = await customerMoney(env, ids, inIds);
  else for (const j of out.jobs) { delete j.amount_paid; }
  return json(out);
}

// Billed = finished or invoiced work. Owed = the same rule the payment reminders use. Estimates count only as "open estimates".
async function customerMoney(env, ids, inIds) {
  const r = await env.CRM_DB.prepare(`SELECT
      SUM(CASE WHEN j.status = 'Completed' OR (j.status = 'Work Order' AND j.invoice_sent = 1) THEN ifnull(j.total, 0) ELSE 0 END) AS billed,
      SUM(ifnull(j.amount_paid, 0)) AS paid,
      SUM(CASE WHEN j.status <> 'Quote' AND ifnull(j.invoice_sent, 0) = 1 AND ifnull(j.total, 0) - ifnull(j.amount_paid, 0) > 0.5 THEN j.total - ifnull(j.amount_paid, 0) ELSE 0 END) AS owed,
      SUM(CASE WHEN j.status <> 'Quote' AND ifnull(j.invoice_sent, 0) = 1 AND ifnull(j.total, 0) - ifnull(j.amount_paid, 0) > 0.5 THEN 1 ELSE 0 END) AS owed_n,
      SUM(CASE WHEN j.status = 'Completed' AND ifnull(j.invoice_sent, 0) = 0 AND ifnull(j.total, 0) - ifnull(j.amount_paid, 0) > 0.5 THEN j.total - ifnull(j.amount_paid, 0) ELSE 0 END) AS not_invoiced,
      SUM(CASE WHEN j.status = 'Work Order' AND ifnull(j.invoice_sent, 0) = 0 THEN ifnull(j.total, 0) ELSE 0 END) AS booked,
      SUM(CASE WHEN j.status = 'Quote' THEN ifnull(j.total, 0) ELSE 0 END) AS quoted
    FROM crm_jobs j WHERE j.customer_id IN (${inIds}) AND j.active = 1 AND j.status <> 'Unsuccessful'`).bind(...ids).first();
  const years = (await env.CRM_DB.prepare(`SELECT substr(p.paid_at, 1, 4) AS year, SUM(p.amount) AS paid FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id WHERE p.active = 1 AND j.active = 1 AND j.customer_id IN (${inIds}) GROUP BY 1 ORDER BY 1 DESC LIMIT 6`).bind(...ids).all()).results;
  for (const k of Object.keys(r)) r[k] = r2(r[k] || 0);
  return { ...r, years: years.filter((y) => /^\d{4}$/.test(y.year || "")).map((y) => ({ year: y.year, paid: r2(y.paid) })) };
}

async function insertCustomer(env, b, user) {
  const name = clean(b.name, 160);
  const email = clean(b.email, 160);
  if (email && !validEmail(email)) throw new Error("bad email");
  const r = await env.CRM_DB.prepare(
    "INSERT INTO crm_customers (name, is_individual, email, phone, mobile, address, billing_address, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(name, b.is_individual === false || b.is_individual === 0 ? 0 : 1, nn(email, 160), nn(b.phone, 40), nn(b.mobile, 40), nn(oneLine(b.address, 400), 400),
    nn(oneLine(b.billing_address || b.address, 400), 400), nn(b.notes, 4000)).run();
  const id = r.meta.last_row_id;
  const parts = name.split(/\s+/);
  const ccr = await env.CRM_DB.prepare("INSERT INTO crm_customer_contacts (customer_id, first, last, email, phone, mobile, type, is_primary) VALUES (?, ?, ?, ?, ?, ?, 'BILLING', 1)")
    .bind(id, clean(b.first, 80) || parts[0] || null, clean(b.last, 80) || parts.slice(1).join(" ") || null, nn(email, 160), nn(b.phone, 40), nn(b.mobile, 40)).run();
  let warning = null;
  if (await syncOn(env)) {
    const p = await pushSM8(env, "POST", "company.json", { name, address: oneLine(b.address, 400) || "", billing_address: oneLine(b.billing_address || b.address, 400) || "", is_individual: b.is_individual === false ? 0 : 1 });
    if (p.uuid) {
      await env.CRM_DB.prepare("UPDATE crm_customers SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, id).run();
      const pc = await pushSM8(env, "POST", "companycontact.json", { company_uuid: p.uuid, first: clean(b.first, 80) || parts[0] || "", last: clean(b.last, 80) || parts.slice(1).join(" "), email: email || "", phone: clean(b.phone, 40), mobile: clean(b.mobile, 40), type: "BILLING", is_primary_contact: 1 });
      if (pc.uuid) await env.CRM_DB.prepare("UPDATE crm_customer_contacts SET sm8_uuid = ? WHERE id = ?").bind(pc.uuid, ccr.meta.last_row_id).run();
    }
    warning = p.warning || null;
  }
  return { id, warning };
}

async function saveCustomer(request, env, user, id) {
  const b = await readJson(request);
  if (!id) {
    if (!clean(b.name, 160)) return bad("Enter the customer's name.");
    try {
      const r = await insertCustomer(env, b, user);
      if (b.no_deposit === true || b.no_deposit === 1 || b.no_deposit === "1") await env.CRM_DB.prepare("UPDATE crm_customers SET no_deposit = 1 WHERE id = ?").bind(r.id).run();
      return json({ ok: true, id: r.id, warnings: r.warning ? [r.warning] : [] });
    }
    catch { return bad("That email address doesn't look right."); }
  }
  const c = await env.CRM_DB.prepare("SELECT * FROM crm_customers WHERE id = ?").bind(id).first();
  if (!c) return bad("Customer not found.", 404);
  const v = {};
  if ("name" in b) { v.name = clean(b.name, 160); if (!v.name) return bad("Enter the customer's name."); }
  if ("email" in b) { const e = clean(b.email, 160); if (e && !validEmail(e)) return bad("That email address doesn't look right."); v.email = e || null; }
  for (const k of ["phone", "mobile"]) if (k in b) v[k] = nn(b[k], 40);
  for (const k of ["address", "billing_address"]) if (k in b) v[k] = nn(oneLine(b[k], 400), 400);
  if ("notes" in b) v.notes = nn(b.notes, 4000);
  if ("no_deposit" in b) v.no_deposit = b.no_deposit === true || b.no_deposit === 1 || b.no_deposit === "1" ? 1 : 0;
  const keys = Object.keys(v);
  if (keys.length) await env.CRM_DB.prepare(`UPDATE crm_customers SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => v[k]), id).run();
  const warnings = [];
  if (c.sm8_uuid) {
    const body = {};
    if ("name" in v) body.name = v.name;
    if ("address" in v) body.address = v.address || "";
    if ("billing_address" in v) body.billing_address = v.billing_address || "";
    if (Object.keys(body).length) { const r = await pushSM8(env, "POST", `company/${c.sm8_uuid}.json`, body); if (r.warning) warnings.push(r.warning); }
  }
  return json({ ok: true, warnings });
}

/* ------------------------------------------------------------------ staff & settings */

async function saveStaff(request, env, id) {
  const b = await readJson(request);
  const v = {};
  if ("name" in b) { v.name = clean(b.name, 120); if (!v.name) return bad("Enter a name."); }
  if ("email" in b) v.email = nn(b.email, 160);
  if ("mobile" in b) v.mobile = nn(b.mobile, 40);
  if ("job_title" in b) v.job_title = nn(b.job_title, 80);
  if ("color" in b) v.color = /^#[0-9a-f]{6}$/i.test(b.color || "") ? b.color : null;
  if ("user_id" in b) v.user_id = intOrNull(b.user_id);
  if ("on_schedule" in b) v.on_schedule = b.on_schedule ? 1 : 0;
  if ("active" in b) v.active = b.active ? 1 : 0;
  if (!id) {
    if (!v.name) return bad("Enter a name.");
    const r = await env.CRM_DB.prepare("INSERT INTO crm_staff (name, email, mobile, job_title, color, user_id) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(v.name, v.email || null, v.mobile || null, v.job_title || null, v.color || PALETTE[Math.floor(Math.random() * PALETTE.length)], v.user_id || null).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  const keys = Object.keys(v);
  if (keys.length) await env.CRM_DB.prepare(`UPDATE crm_staff SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map((k) => v[k]), id).run();
  return json({ ok: true });
}

async function saveSettings(request, env, user) {
  const b = await readJson(request);
  if ("mode" in b && !isAdmin(user)) return bad("Only an admin can do that.", 403);
  if (b.mode === "sync" || b.mode === "standalone") await setSetting(env, "mode", b.mode);
  if ("invoice_terms" in b) await setSetting(env, "invoice_terms", clean(b.invoice_terms, 2000));
  if (b.agent && typeof b.agent === "object") {
    const a = {}; for (const k of Object.keys(DEFAULT_AGENT)) a[k] = clean(b.agent[k], 160);
    if (a.email && !validEmail(a.email)) return bad("That email address doesn't look right.");
    await setSetting(env, "agent", JSON.stringify(a));
  }
  if ("sms_notify_email" in b) { const e = clean(b.sms_notify_email, 160); if (e && !validEmail(e)) return bad("That email address doesn't look right."); await setSetting(env, "sms_notify_email", e || null); }
  if ("quote_terms" in b) await setSetting(env, "quote_terms", clean(b.quote_terms, 2000));
  if ("photo_reminder_min" in b) {
    const n = Math.round(Number(b.photo_reminder_min));
    if (!Number.isFinite(n) || n < 0 || n > 240) return bad("The photo reminder has to be 0 (off) to 240 minutes.");
    await setSetting(env, "photo_reminder_min", String(n));
  }
  if ("default_deposit_pct" in b) {
    const n = Number(b.default_deposit_pct);
    if (!Number.isFinite(n) || n < 0 || n > 100) return bad("The deposit has to be a percent from 0 to 100.");
    await setSetting(env, "default_deposit_pct", String(Math.round(n * 100) / 100)); DEP.at = 0;
  }
  if (b.doc_layout && typeof b.doc_layout === "object") await setSetting(env, "doc_layout", JSON.stringify(parseLayout(b.doc_layout)));
  return json({ ok: true });
}

/* ------------------------------------------------------------------ import from ServiceM8 */

async function importStatus(env) {
  const counts = {};
  for (const [k, t] of [["staff", "crm_staff"], ["customers", "crm_customers"], ["jobs", "crm_jobs"], ["visits", "crm_visits"], ["notes", "crm_notes"], ["files", "crm_files"]])
    counts[k] = (await env.CRM_DB.prepare(`SELECT COUNT(*) n FROM ${t}`).first()).n;
  const s = Object.fromEntries((await env.CRM_DB.prepare("SELECT key, value FROM crm_settings").all()).results.map((r) => [r.key, r.value]));
  return json({ resources: RESOURCES.map((r) => ({ id: r, label: RES_LABEL[r] })), counts, mode: s.mode || "sync", last_sync: s.last_sync || null, imported_at: s.imported_at || null, sm8_connected: !!env.SERVICEM8_API_KEY });
}

// One page (up to 1,000 records) of one ServiceM8 resource. The app calls this repeatedly,
// following next_cursor, then moves on to the next resource. Upserts by ServiceM8 uuid.
async function importStep(request, env) {
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected (SERVICEM8_API_KEY missing).", 503);
  const b = await readJson(request);
  if (!RESOURCES.includes(b.resource)) return bad("Unknown resource.");
  const cursor = /^[0-9a-f-]{8,40}$|^-1$/i.test(String(b.cursor || "-1")) ? String(b.cursor || "-1") : "-1";
  const since = b.since && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(b.since) ? b.since : null;
  if (b.resource === RESOURCES[0] && cursor === "-1") await setSetting(env, "import_max_edit", null);
  let r;
  try { r = await importPage(env, b.resource, cursor, since); }
  catch (e) {
    if (!SYNC_SKIP.has(b.resource)) throw e;
    // Message history isn't switched on for this ServiceM8 account/key: skip it, don't stop the import.
    r = { resource: b.resource, count: 0, next_cursor: null, skipped: String(e.message || e).slice(0, 160) };
  }
  // Newest ServiceM8 change seen anywhere in this import = where the hourly sync picks up.
  const seen = await getSetting(env, "import_max_edit");
  if (r.max_edit && (!seen || r.max_edit > seen)) await setSetting(env, "import_max_edit", r.max_edit);
  if (b.resource === RESOURCES[RESOURCES.length - 1] && !r.next_cursor) {
    await setSetting(env, "imported_at", nyNowString());
    await setSetting(env, "last_sync", nyNowString());
    const newest = (await getSetting(env, "import_max_edit")) || r.max_edit;
    const prev = await getSetting(env, "sync_since");
    if (newest && (!prev || newest > prev)) await setSetting(env, "sync_since", newest);
  }
  return json(r);
}

async function importPage(env, resource, cursor, since) {
  const filters = [];
  if (resource === "note" || resource === "attachment") filters.push("related_object eq 'job'");
  if (resource === "sms" || resource === "email") filters.push("related_object eq job"); // these two take unquoted values (per ServiceM8 docs)
  if (resource === "jobactivity") filters.push("activity_was_scheduled eq 1");
  if (since && resource !== "sms" && resource !== "email") filters.push(`edit_date gt '${since}'`);
  const qs = `cursor=${encodeURIComponent(cursor)}${filters.length ? "&%24filter=" + encodeURIComponent(filters.join(" and ")) : ""}`;
  const res = await sm8(env, "GET", `${resource}.json?${qs}`);
  const next = res.headers.get("x-next-cursor");
  const rows = await res.json();
  const list = Array.isArray(rows) ? rows : [];
  const stmts = [];
  const D = env.CRM_DB;
  const sub = (table) => `(SELECT id FROM ${table} WHERE sm8_uuid = ?)`;
  let maxEdit = null;
  const takeEdit = (x) => { if (x.edit_date && (!maxEdit || x.edit_date > maxEdit)) maxEdit = x.edit_date; };
  // Jobs: remember each job's status before this page, to log status changes made in ServiceM8.
  const prev = new Map();
  if (resource === "job") {
    const ids = list.map((x) => x && x.uuid).filter(Boolean);
    for (let k = 0; k < ids.length; k += 90) {
      const chunk = ids.slice(k, k + 90);
      const rows = await D.prepare(`SELECT id, sm8_uuid, status, sm8_edit_date FROM crm_jobs WHERE sm8_uuid IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
      for (const r of rows.results) prev.set(r.sm8_uuid, r);
    }
  }
  let i = 0;
  for (const x of list) {
    if (!x || !x.uuid) continue;
    takeEdit(x);
    const active = x.active === 0 || x.active === "0" ? 0 : 1;
    switch (resource) {
      case "staff": {
        const name = fullName(x) || x.email || "Staff";
        stmts.push(D.prepare(`INSERT INTO crm_staff (sm8_uuid, name, email, mobile, job_title, color, active, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, email=excluded.email, mobile=excluded.mobile, job_title=excluded.job_title, active=CASE WHEN crm_staff.archived_at IS NOT NULL THEN 0 ELSE excluded.active END, raw=excluded.raw
          WHERE crm_staff.name IS NOT excluded.name OR crm_staff.email IS NOT excluded.email OR crm_staff.mobile IS NOT excluded.mobile OR crm_staff.job_title IS NOT excluded.job_title OR crm_staff.active IS NOT excluded.active OR crm_staff.raw IS NOT excluded.raw`)
          .bind(x.uuid, name, x.email || null, x.mobile || null, x.job_title || null, PALETTE[(i++) % PALETTE.length], active, JSON.stringify(x)));
        break;
      }
      case "category":
        stmts.push(D.prepare(`INSERT INTO crm_categories (sm8_uuid, name, color, active) VALUES (?, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, active=excluded.active
          WHERE crm_categories.name IS NOT excluded.name OR crm_categories.active IS NOT excluded.active`).bind(x.uuid, x.name || "Category", x.colour || x.color || null, active));
        break;
      case "badge":
        stmts.push(D.prepare(`INSERT INTO crm_badges (sm8_uuid, name, active) VALUES (?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, active=excluded.active
          WHERE crm_badges.name IS NOT excluded.name OR crm_badges.active IS NOT excluded.active`).bind(x.uuid, x.name || "Badge", active));
        break;
      case "queue":
        stmts.push(D.prepare(`INSERT INTO crm_queues (sm8_uuid, name, requires_assignment, default_days, active) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, requires_assignment=excluded.requires_assignment, default_days=excluded.default_days, active=excluded.active
          WHERE crm_queues.name IS NOT excluded.name OR crm_queues.requires_assignment IS NOT excluded.requires_assignment OR crm_queues.default_days IS NOT excluded.default_days OR crm_queues.active IS NOT excluded.active`)
          .bind(x.uuid, x.name || "Queue", x.requires_assignment == 1 ? 1 : 0, intOrNull(x.default_timeframe), active));
        break;
      case "jobtemplate":
        stmts.push(D.prepare(`INSERT INTO crm_templates (sm8_uuid, name, category_id, description, active, raw) VALUES (?, ?, ${sub("crm_categories")}, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, category_id=excluded.category_id, description=excluded.description, active=excluded.active, raw=excluded.raw
          WHERE crm_templates.name IS NOT excluded.name OR crm_templates.category_id IS NOT excluded.category_id OR crm_templates.description IS NOT excluded.description OR crm_templates.active IS NOT excluded.active OR crm_templates.raw IS NOT excluded.raw`)
          .bind(x.uuid, x.name || "Template", x.category_uuid || "", x.job_description || x.description || null, active, JSON.stringify(x)));
        break;
      case "taxrate":
        stmts.push(D.prepare(`INSERT INTO crm_tax_rates (sm8_uuid, name, rate, active) VALUES (?, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, rate=excluded.rate, active=excluded.active
          WHERE crm_tax_rates.name IS NOT excluded.name OR crm_tax_rates.rate IS NOT excluded.rate OR crm_tax_rates.active IS NOT excluded.active`)
          .bind(x.uuid, x.name || "Tax", numOrNull(x.rate) || 0, active));
        break;
      case "material":
        stmts.push(D.prepare(`INSERT INTO crm_materials (sm8_uuid, name, item_number, description, price, cost, tax_rate_id, active, raw)
          VALUES (?, ?, ?, ?, ?, ?, ${sub("crm_tax_rates")}, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, item_number=excluded.item_number, description=excluded.description, price=excluded.price,
            cost=excluded.cost, tax_rate_id=excluded.tax_rate_id, active=excluded.active, raw=excluded.raw, updated_at=datetime('now')
          WHERE crm_materials.name IS NOT excluded.name OR crm_materials.item_number IS NOT excluded.item_number OR crm_materials.description IS NOT excluded.description OR crm_materials.price IS NOT excluded.price OR crm_materials.cost IS NOT excluded.cost OR crm_materials.tax_rate_id IS NOT excluded.tax_rate_id OR crm_materials.active IS NOT excluded.active OR crm_materials.raw IS NOT excluded.raw`)
          .bind(x.uuid, x.name || "Item", x.item_number || null, x.item_description || null, numOrNull(x.price) || 0, numOrNull(x.cost), x.tax_rate_uuid || "", active, JSON.stringify(x)));
        break;
      case "jobmaterial":
        stmts.push(D.prepare(`INSERT INTO crm_job_items (sm8_uuid, job_id, material_id, name, qty, price, cost, tax_rate_id, sort, active)
          SELECT ?, j.id, ${sub("crm_materials")}, ?, ?, ?, ?, ${sub("crm_tax_rates")}, ?, ? FROM crm_jobs j WHERE j.sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET job_id=excluded.job_id, material_id=excluded.material_id, name=excluded.name, qty=excluded.qty, price=excluded.price,
            cost=excluded.cost, tax_rate_id=excluded.tax_rate_id, sort=excluded.sort, active=excluded.active
          WHERE crm_job_items.job_id IS NOT excluded.job_id OR crm_job_items.material_id IS NOT excluded.material_id OR crm_job_items.name IS NOT excluded.name OR crm_job_items.qty IS NOT excluded.qty OR crm_job_items.price IS NOT excluded.price OR crm_job_items.cost IS NOT excluded.cost OR crm_job_items.tax_rate_id IS NOT excluded.tax_rate_id OR crm_job_items.sort IS NOT excluded.sort OR crm_job_items.active IS NOT excluded.active`)
          .bind(x.uuid, x.material_uuid || "", x.name || "Item", numOrNull(x.quantity) ?? 1, numOrNull(x.price) || 0, numOrNull(x.cost), x.tax_rate_uuid || "",
            intOrNull(x.sort_order) || 0, active, x.job_uuid || ""));
        break;
      case "jobpayment":
        stmts.push(D.prepare(`INSERT INTO crm_payments (sm8_uuid, job_id, amount, method, note, paid_at, recorded_by, active)
          SELECT ?, id, ?, ?, ?, ?, 'ServiceM8', ? FROM crm_jobs WHERE sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET amount=excluded.amount, method=excluded.method, note=excluded.note, paid_at=excluded.paid_at, active=excluded.active
          WHERE crm_payments.amount IS NOT excluded.amount OR crm_payments.method IS NOT excluded.method OR crm_payments.note IS NOT excluded.note OR crm_payments.paid_at IS NOT excluded.paid_at OR crm_payments.active IS NOT excluded.active`)
          .bind(x.uuid, numOrNull(x.amount) || 0, x.method || null, x.note || null, (sm8Date(x.timestamp) || nyNowString()).slice(0, 10), active, x.job_uuid || ""));
        break;
      case "sms":
      case "email":
        stmts.push(messageUpsert(D, resource, x));
        break;
      case "company":
        stmts.push(D.prepare(`INSERT INTO crm_customers (sm8_uuid, name, is_individual, email, phone, address, billing_address, active, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name, is_individual=excluded.is_individual, email=ifnull(excluded.email, crm_customers.email),
            phone=ifnull(excluded.phone, crm_customers.phone), address=excluded.address, billing_address=excluded.billing_address, active=excluded.active, raw=excluded.raw, updated_at=datetime('now')
          WHERE crm_customers.name IS NOT excluded.name OR crm_customers.is_individual IS NOT excluded.is_individual OR crm_customers.address IS NOT excluded.address OR crm_customers.billing_address IS NOT excluded.billing_address OR crm_customers.active IS NOT excluded.active OR crm_customers.raw IS NOT excluded.raw`)
          .bind(x.uuid, x.name || "Customer", x.is_individual == 0 ? 0 : 1, x.email || null, x.phone || null, oneLine(x.address, 400) || null, oneLine(x.billing_address, 400) || null, active, JSON.stringify(x)));
        break;
      case "companycontact":
        stmts.push(D.prepare(`INSERT INTO crm_customer_contacts (sm8_uuid, customer_id, first, last, email, phone, mobile, type, is_primary, active)
          SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ? FROM crm_customers WHERE sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET customer_id=excluded.customer_id, first=excluded.first, last=excluded.last, email=excluded.email, phone=excluded.phone,
            mobile=excluded.mobile, type=excluded.type, is_primary=excluded.is_primary, active=excluded.active
          WHERE crm_customer_contacts.customer_id IS NOT excluded.customer_id OR crm_customer_contacts.first IS NOT excluded.first OR crm_customer_contacts.last IS NOT excluded.last OR crm_customer_contacts.email IS NOT excluded.email OR crm_customer_contacts.phone IS NOT excluded.phone OR crm_customer_contacts.mobile IS NOT excluded.mobile OR crm_customer_contacts.type IS NOT excluded.type OR crm_customer_contacts.is_primary IS NOT excluded.is_primary OR crm_customer_contacts.active IS NOT excluded.active`)
          .bind(x.uuid, x.first || null, x.last || null, x.email || null, x.phone || null, x.mobile || null, x.type || null, x.is_primary_contact == 1 ? 1 : 0, active, x.company_uuid || ""));
        if (active && (x.email || x.mobile || x.phone))
          stmts.push(D.prepare(`UPDATE crm_customers SET email = ifnull(email, ?1), phone = ifnull(phone, ?2), mobile = ifnull(mobile, ?3)
            WHERE sm8_uuid = ?4 AND ((email IS NULL AND ?1 IS NOT NULL) OR (phone IS NULL AND ?2 IS NOT NULL) OR (mobile IS NULL AND ?3 IS NOT NULL))`)
            .bind(x.email || null, x.phone || null, x.mobile || null, x.company_uuid || ""));
        break;
      case "job": {
        const before = prev.get(x.uuid);
        if (before && x.edit_date && before.sm8_edit_date === x.edit_date) break; // unchanged since last time: no writes
        if (before && x.status && before.status !== x.status) {
          const approved = before.status === "Quote" && x.status === "Work Order";
          stmts.push(D.prepare("INSERT INTO crm_notes (job_id, body, author, kind, created_at) VALUES (?, ?, 'ServiceM8', 'system', ?)")
            .bind(before.id, `Status: ${before.status} → ${x.status}${approved ? " · quote approved" : ""} (in ServiceM8)`, nyToUtc(x.edit_date) || utcNow()));
        }
        let badges = [];
        try { badges = JSON.parse(x.badges || "[]"); } catch {}
        const raw = { ...x }; // keep everything ServiceM8 had
        stmts.push(D.prepare(`INSERT INTO crm_jobs (sm8_uuid, job_no, customer_id, status, category_id, site_address, billing_address, lat, lng, description, work_done, po_number,
            queue_id, queue_staff_id, queue_until, job_date, quote_date, work_order_date, completion_date, total, quote_sent, invoice_sent, paid, active, sm8_edit_date, raw, updated_at)
          VALUES (?, ?, ${sub("crm_customers")}, ?, ${sub("crm_categories")}, ?, ?, ?, ?, ?, ?, ?, ${sub("crm_queues")}, ${sub("crm_staff")}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ifnull(?, datetime('now')))
          ON CONFLICT(sm8_uuid) DO UPDATE SET job_no=excluded.job_no, customer_id=excluded.customer_id, status=excluded.status, category_id=excluded.category_id,
            site_address=excluded.site_address, billing_address=excluded.billing_address, lat=excluded.lat, lng=excluded.lng, description=excluded.description,
            work_done=excluded.work_done, po_number=excluded.po_number, queue_id=excluded.queue_id, queue_staff_id=excluded.queue_staff_id, queue_until=excluded.queue_until,
            job_date=excluded.job_date, quote_date=excluded.quote_date, work_order_date=excluded.work_order_date, completion_date=excluded.completion_date,
            total=excluded.total, quote_sent=MAX(crm_jobs.quote_sent, excluded.quote_sent), invoice_sent=MAX(crm_jobs.invoice_sent, excluded.invoice_sent), paid=MAX(crm_jobs.paid, excluded.paid), active=excluded.active,
            sm8_edit_date=excluded.sm8_edit_date, raw=excluded.raw, updated_at=excluded.updated_at
          WHERE crm_jobs.job_no IS NOT excluded.job_no OR crm_jobs.customer_id IS NOT excluded.customer_id OR crm_jobs.status IS NOT excluded.status OR crm_jobs.category_id IS NOT excluded.category_id OR crm_jobs.site_address IS NOT excluded.site_address OR crm_jobs.billing_address IS NOT excluded.billing_address OR crm_jobs.lat IS NOT excluded.lat OR crm_jobs.lng IS NOT excluded.lng OR crm_jobs.description IS NOT excluded.description OR crm_jobs.work_done IS NOT excluded.work_done OR crm_jobs.po_number IS NOT excluded.po_number OR crm_jobs.queue_id IS NOT excluded.queue_id OR crm_jobs.queue_staff_id IS NOT excluded.queue_staff_id OR crm_jobs.queue_until IS NOT excluded.queue_until OR crm_jobs.job_date IS NOT excluded.job_date OR crm_jobs.quote_date IS NOT excluded.quote_date OR crm_jobs.work_order_date IS NOT excluded.work_order_date OR crm_jobs.completion_date IS NOT excluded.completion_date OR crm_jobs.total IS NOT excluded.total OR crm_jobs.active IS NOT excluded.active OR crm_jobs.sm8_edit_date IS NOT excluded.sm8_edit_date OR crm_jobs.raw IS NOT excluded.raw`)
          .bind(x.uuid, intOrNull(x.generated_job_id), x.company_uuid || "", STATUSES.includes(x.status) ? x.status : (x.status || "Quote"), x.category_uuid || "",
            oneLine(x.job_address, 400) || null, oneLine(x.billing_address, 400) || null, numOrNull(x.lat), numOrNull(x.lng), x.job_description || null, x.work_done_description || null,
            x.purchase_order_number || null, x.queue_uuid || "", x.queue_assigned_staff_uuid || "", sm8Date(x.queue_expiry_date) ? String(x.queue_expiry_date).slice(0, 10) : null,
            sm8Date(x.date) ? String(x.date).slice(0, 10) : null, sm8Date(x.quote_date) ? String(x.quote_date).slice(0, 10) : null,
            sm8Date(x.work_order_date) ? String(x.work_order_date).slice(0, 10) : null, sm8Date(x.completion_date) ? String(x.completion_date).slice(0, 10) : null,
            numOrNull(x.total_invoice_amount), x.quote_sent == 1 || x.quote_sent === true ? 1 : 0, x.invoice_sent == 1 || x.invoice_sent === true ? 1 : 0,
            // payment_received = paid in full. (payment_processed only means approved for accounting.)
            x.payment_received == 1 || x.payment_received === true ? 1 : 0, active, x.edit_date || null, JSON.stringify(raw), sm8Date(x.edit_date)));
        stmts.push(D.prepare(`DELETE FROM crm_job_badges WHERE job_id = ${sub("crm_jobs")}`).bind(x.uuid));
        for (const bu of Array.isArray(badges) ? badges : [])
          stmts.push(D.prepare(`INSERT OR IGNORE INTO crm_job_badges (job_id, badge_id) SELECT j.id, b.id FROM crm_jobs j, crm_badges b WHERE j.sm8_uuid = ? AND b.sm8_uuid = ?`).bind(x.uuid, String(bu)));
        break;
      }
      case "jobcontact":
        stmts.push(D.prepare(`INSERT INTO crm_job_contacts (sm8_uuid, job_id, type, first, last, email, phone, mobile, active)
          SELECT ?, id, ?, ?, ?, ?, ?, ?, ? FROM crm_jobs WHERE sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET job_id=excluded.job_id, type=excluded.type, first=excluded.first, last=excluded.last, email=excluded.email,
            phone=excluded.phone, mobile=excluded.mobile, active=excluded.active
          WHERE crm_job_contacts.job_id IS NOT excluded.job_id OR crm_job_contacts.type IS NOT excluded.type OR crm_job_contacts.first IS NOT excluded.first OR crm_job_contacts.last IS NOT excluded.last OR crm_job_contacts.email IS NOT excluded.email OR crm_job_contacts.phone IS NOT excluded.phone OR crm_job_contacts.mobile IS NOT excluded.mobile OR crm_job_contacts.active IS NOT excluded.active`)
          .bind(x.uuid, (x.type || "JOB").toUpperCase(), x.first || null, x.last || null, x.email || null, x.phone || null, x.mobile || null, active, x.job_uuid || ""));
        break;
      case "jobactivity":
        if (!(x.activity_was_scheduled == 1) || !sm8Date(x.start_date) || !sm8Date(x.end_date)) break;
        stmts.push(D.prepare(`INSERT INTO crm_visits (sm8_uuid, job_id, staff_id, start_at, end_at, active, created_by)
          SELECT ?, j.id, ${sub("crm_staff")}, ?, ?, ?, 'ServiceM8' FROM crm_jobs j WHERE j.sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET job_id=excluded.job_id, staff_id=excluded.staff_id, start_at=excluded.start_at, end_at=excluded.end_at, active=excluded.active
          WHERE crm_visits.job_id IS NOT excluded.job_id OR crm_visits.staff_id IS NOT excluded.staff_id OR crm_visits.start_at IS NOT excluded.start_at OR crm_visits.end_at IS NOT excluded.end_at OR crm_visits.active IS NOT excluded.active`)
          .bind(x.uuid, x.staff_uuid || "", String(x.start_date).slice(0, 19), String(x.end_date).slice(0, 19), active, x.job_uuid || ""));
        break;
      case "note":
        if (!active || !x.note) break;
        stmts.push(D.prepare(`INSERT INTO crm_notes (sm8_uuid, job_id, body, author, kind, created_at)
          SELECT ?, id, ?, 'ServiceM8', 'sm8', ? FROM crm_jobs WHERE sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET body=excluded.body
          WHERE crm_notes.body IS NOT excluded.body`)
          .bind(x.uuid, String(x.note).slice(0, 20000), sm8Date(x.create_date) || sm8Date(x.edit_date) || nyNowString(), x.related_object_uuid || ""));
        break;
      case "attachment": {
        if (!active) { stmts.push(D.prepare("UPDATE crm_files SET deleted_at = COALESCE(deleted_at, datetime('now')), deleted_by = COALESCE(deleted_by, 'ServiceM8') WHERE sm8_uuid = ?").bind(x.uuid)); break; }
        const nm = x.attachment_name || "attachment";
        const ext = String(x.file_type || "").replace(/^\./, "").toLowerCase();
        const name = ext && !nm.toLowerCase().endsWith("." + ext) ? `${nm}.${ext}` : nm;
        stmts.push(D.prepare(`INSERT INTO crm_files (sm8_uuid, job_id, name, mime, uploaded_by, created_at)
          SELECT ?, id, ?, ?, 'ServiceM8', ? FROM crm_jobs WHERE sm8_uuid = ?
          ON CONFLICT(sm8_uuid) DO UPDATE SET name=excluded.name
          WHERE crm_files.name IS NOT excluded.name`)
          .bind(x.uuid, safeName(name), MIME[ext] || null, sm8Date(x.timestamp) || nyNowString(), x.related_object_uuid || ""));
        break;
      }
    }
  }
  await runBatches(env, stmts);
  if (!next) {
    await setSetting(env, "done_" + resource, nyNowString());
    if (resource === "jobpayment") await refreshPaid(env);
  }
  return { resource, count: list.length, next_cursor: next || null, max_edit: maxEdit };
}

// Pull in everything changed in ServiceM8 since the last sync (cron, hourly, while mode = sync).
export async function syncChanges(env) {
  if (!env.CRM_DB || !(await syncOn(env))) return { skipped: true };
  if (!(await getSetting(env, "imported_at"))) return { skipped: true, reason: "not imported yet" };
  const since = await getSetting(env, "sync_since");
  if (!since) return { skipped: true, reason: "no sync point" };
  const started = Date.now();
  let newest = since;
  const out = {};
  for (const res of RESOURCES) {
    if (SYNC_SKIP.has(res)) continue;
    let cursor = "-1", n = 0, pages = 0;
    const full = !(await getSetting(env, "done_" + res)); // added after the first import: bring it all in once
    do {
      const r = await importPage(env, res, cursor, full ? null : since);
      n += r.count; cursor = r.next_cursor; pages++;
      if (r.max_edit && r.max_edit > newest) newest = r.max_edit;
    } while (cursor && pages < 20 && Date.now() - started < 25000);
    out[res] = n;
  }
  await setSetting(env, "sync_since", newest);
  await setSetting(env, "last_sync", nyNowString());
  await refreshPaid(env);
  return { ok: true, since, changed: out };
}

/* ------------------------------------------------------------------ invoicing */

// How estimates and invoices look: which columns show, titles, logo, colour (More → Estimate & invoice layout).
const COLS = ["item", "qty", "price", "tax", "amount"];
function parseLayout(raw) {
  let o = raw; if (typeof raw === "string") { try { o = JSON.parse(raw); } catch { o = {}; } }
  o = o && typeof o === "object" ? o : {};
  const one = (x, title) => {
    x = x && typeof x === "object" ? x : {};
    const cols = {}; for (const c of COLS) cols[c] = !(x.cols && x.cols[c] === false);
    return { title: clean(x.title, 40) || title, cols, desc: x.desc !== false, subtotal: x.subtotal !== false };
  };
  return { logo: o.logo !== false, accent: /^#[0-9a-f]{6}$/i.test(o.accent || "") ? o.accent : "#8DC63F", contact: o.contact !== false, quote: one(o.quote, "Estimate"), invoice: one(o.invoice, "Invoice") };
}
const DEFAULT_TERMS = {
  invoice: "Payment is due on receipt. Checks payable to Septic Specialists LLC. Thank you for your business!",
  quote: "This estimate is good for 30 days. To accept, approve and sign it online below, reply to this email or call us at (904) 999-0087.",
};
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Deposit asked for on estimates unless the job sets its own: a percent of the total (0 = none). Default 50%.
let DEP = { pct: 50, at: 0 };
async function loadDepositDefault(env) {
  if (Date.now() - DEP.at < 60e3) return DEP.pct;
  try { const v = await getSetting(env, "default_deposit_pct"); DEP = { pct: v === null || v === undefined ? 50 : Math.max(0, Math.min(100, Number(v) || 0)), at: Date.now() }; }
  catch { DEP.at = Date.now(); }
  return DEP.pct;
}
// The default applies to estimates (and work orders approved online), never to other work orders or invoices.
// A customer can be set to "no deposits" on their profile; a job's own deposit setting still wins.
const usesDefaultDeposit = (job) => !job.deposit_type && !job.cust_no_deposit && (job.status === "Quote" || (job.status === "Work Order" && !!job.approved_at));

function totalsOf(items, payments, job) {
  let subtotal = 0, tax = 0;
  for (const i of items) { const line = Number(i.qty) * Number(i.price); subtotal += line; tax += line * (Number(i.tax_rate) || 0) / 100; }
  const paid = payments.reduce((a, p) => a + Number(p.amount || 0), 0);
  // No line items (e.g. an older ServiceM8 job): fall back to the job's total.
  const total = items.length ? r2(subtotal + tax) : r2(job.total || 0);
  // Deposit: a set amount or a percent of the total; it's covered once payments reach it.
  let deposit = 0;
  if (usesDefaultDeposit(job) && DEP.pct > 0) deposit = r2(total * DEP.pct / 100);
  else if (job.deposit_type === "percent" && Number(job.deposit_value) > 0) deposit = r2(total * Math.min(100, Number(job.deposit_value)) / 100);
  else if (job.deposit_type === "amount" && Number(job.deposit_value) > 0) deposit = r2(Math.min(Number(job.deposit_value), total || Number(job.deposit_value)));
  const deposit_due = deposit ? Math.max(0, r2(deposit - paid)) : 0;
  return { subtotal: r2(items.length ? subtotal : total), tax: r2(tax), total, paid: r2(paid), balance: r2(total - paid), from_items: items.length > 0,
    deposit, deposit_due, deposit_label: deposit ? (usesDefaultDeposit(job) ? `${DEP.pct}%` : job.deposit_type === "percent" ? `${+Number(job.deposit_value).toFixed(2)}%` : "") : "",
    deposit_default: usesDefaultDeposit(job) };
}
// What a customer pays now: the deposit while it's still owed, unless they choose to pay it all.
export const dueNow = (t, full) => (!full && t.deposit_due >= 0.5 ? t.deposit_due : Math.max(0, t.balance));

async function saveDeposit(request, env, user, jobId) {
  const b = (await readJson(request)) || {};
  let type = b.type === "percent" ? "percent" : b.type === "amount" ? "amount" : b.type === "none" ? "none" : null;
  let value = type && type !== "none" ? Number(b.value) : null;
  if (b.type === "on") { // the switch on the job: use the estimate default where it applies, else the default percent on this job
    const j = await env.CRM_DB.prepare("SELECT j.*, ifnull(c.no_deposit, 0) AS cust_no_deposit FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first();
    if (DEP.pct > 0 && usesDefaultDeposit({ ...j, deposit_type: null })) { type = null; value = null; } else { type = "percent"; value = DEP.pct || 50; }
  }
  if (type && type !== "none" && !(value > 0)) return bad("Enter the deposit amount.");
  if (type === "percent" && value > 100) return bad("A percentage can't be over 100.");
  await env.CRM_DB.prepare("UPDATE crm_jobs SET deposit_type = ?, deposit_value = ?, updated_at = datetime('now') WHERE id = ?").bind(type, value ? r2(value) : null, jobId).run();
  const { totals } = await jobTotals(env, jobId);
  await systemNote(env, jobId, user, type === "none" ? "No deposit on this job" : type ? `Deposit set: ${type === "percent" ? `${+value}% (${money(totals.deposit)})` : money(totals.deposit)}` : `Deposit back to the default${totals.deposit ? ` (${totals.deposit_label}, ${money(totals.deposit)})` : ""}`);
  return json({ ok: true, totals });
}

export async function jobTotals(env, jobId) {
  const job = await env.CRM_DB.prepare("SELECT j.*, ifnull(c.no_deposit, 0) AS cust_no_deposit FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first();
  const items = (await env.CRM_DB.prepare(
    `SELECT i.*, ifnull(t.rate, 0) AS tax_rate, t.name AS tax_name, m.item_number FROM crm_job_items i
     LEFT JOIN crm_tax_rates t ON t.id = i.tax_rate_id LEFT JOIN crm_materials m ON m.id = i.material_id
     WHERE i.job_id = ? AND i.active = 1 ORDER BY i.sort, i.id`).bind(jobId).all()).results;
  const payments = (await env.CRM_DB.prepare("SELECT * FROM crm_payments WHERE job_id = ? AND active = 1 ORDER BY paid_at, id").bind(jobId).all()).results;
  return { job, items, payments, totals: totalsOf(items, payments, job || {}) };
}

// Keep crm_jobs.total / amount_paid / paid in step after line items or payments change.
async function recalc(env, jobId) {
  const { totals } = await jobTotals(env, jobId);
  await env.CRM_DB.prepare("UPDATE crm_jobs SET total = ?, amount_paid = ?, paid = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(totals.total, totals.paid, totals.total > 0 && totals.balance <= 0.005 ? 1 : 0, jobId).run();
  return totals;
}
async function refreshPaid(env) {
  await env.CRM_DB.prepare(
    `UPDATE crm_jobs SET amount_paid = (SELECT ifnull(SUM(amount), 0) FROM crm_payments p WHERE p.job_id = crm_jobs.id AND p.active = 1)
     WHERE id IN (SELECT DISTINCT job_id FROM crm_payments)
       AND amount_paid IS NOT (SELECT ifnull(SUM(amount), 0) FROM crm_payments p WHERE p.job_id = crm_jobs.id AND p.active = 1)`).run();
  // A job with a price is paid only when its recorded payments cover the total (both ways: a raised total reopens it).
  await env.CRM_DB.prepare("UPDATE crm_jobs SET paid = (ifnull(amount_paid, 0) >= total - 0.005) WHERE ifnull(total, 0) > 0 AND paid <> (ifnull(amount_paid, 0) >= total - 0.005)").run();
}

async function invoicing(env, url) {
  const view = url.searchParams.get("view") || "ready";
  const where = {
    ready: "j.status = 'Completed' AND j.invoice_sent = 0",
    unpaid: "j.invoice_sent = 1 AND j.paid = 0 AND ifnull(j.total, 0) > 0",
    paid: "j.paid = 1",
    quotes: "j.status = 'Quote' AND j.quote_sent = 0",
  }[view];
  if (!where) return bad("Unknown view.");
  const q = clean(url.searchParams.get("q"), 80);
  const bind = [];
  let extra = "";
  if (q) { const n = q.replace(/^#/, ""); extra = /^\d+$/.test(n) ? " AND j.job_no = ?" : " AND (c.name LIKE ? OR j.site_address LIKE ?)"; if (/^\d+$/.test(n)) bind.push(+n); else bind.push(`%${q}%`, `%${q}%`); }
  const order = view === "paid" ? "j.updated_at DESC" : view === "unpaid" ? "j.invoice_date, j.job_no" : "j.updated_at DESC";
  const rows = await env.CRM_DB.prepare(
    `SELECT j.id, j.job_no, j.status, j.site_address, j.total, j.amount_paid, j.invoice_date, j.completion_date, j.quote_date, j.updated_at, c.name AS customer,
       (SELECT COUNT(*) FROM crm_job_items i WHERE i.job_id = j.id AND i.active = 1) AS items
     FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
     WHERE j.active = 1 AND ${where}${extra} ORDER BY ${order} LIMIT 300`).bind(...bind).all();
  const sum = rows.results.reduce((a, r) => a + (view === "unpaid" ? (r.total || 0) - (r.amount_paid || 0) : r.total || 0), 0);
  return json({ view, jobs: rows.results, sum: r2(sum) });
}

// ServiceM8 checks displayed_amount (the unit price shown on the invoice) against price, so send both,
// ex-tax, the way the CRM keeps them.
async function itemSm8Body(env, job, v) {
  const price = String(Number(v.price) || 0), cost = v.cost === null || v.cost === undefined ? "" : String(v.cost);
  return {
    job_uuid: job.sm8_uuid, name: v.name, quantity: String(v.qty), price, cost,
    displayed_amount: price, displayed_amount_is_tax_inclusive: "false", displayed_cost: cost,
    material_uuid: (await idToUuid(env, "crm_materials", v.material_id)) || (await fallbackMaterial(env, v.name)), tax_rate_uuid: await idToUuid(env, "crm_tax_rates", v.tax_rate_id),
  };
}

// ServiceM8 wants every line tied to a price-list item. A hand-typed line: use the item with the same name,
// otherwise ServiceM8's own "Custom Amount" catch-all (the line keeps its own description and price).
async function fallbackMaterial(env, name) {
  const first = String(name || "").split(/\s*\(pit receipt/)[0].trim();
  const same = first && await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_materials WHERE sm8_uuid IS NOT NULL AND lower(trim(name)) = lower(?) LIMIT 1").bind(first).first();
  if (same) return same.sm8_uuid;
  const any = await env.CRM_DB.prepare(`SELECT sm8_uuid FROM crm_materials WHERE sm8_uuid IS NOT NULL AND name IN ('Custom Amount', 'Septic miscellaneous services -', 'Custom Service UPDATE')
      ORDER BY CASE name WHEN 'Custom Amount' THEN 0 WHEN 'Septic miscellaneous services -' THEN 1 ELSE 2 END LIMIT 1`).first();
  return any ? any.sm8_uuid : "";
}

// Line items saved here that ServiceM8 didn't take (it was down, or turned one away): send them again.
// Runs after the regular sync, a few at a time.
export async function retryUnsyncedItems(env, limit = 25) {
  if (!(await syncOn(env))) return { skipped: true };
  const rows = (await env.CRM_DB.prepare(`SELECT i.*, j.sm8_uuid AS job_sm8 FROM crm_job_items i JOIN crm_jobs j ON j.id = i.job_id
      WHERE i.active = 1 AND i.sm8_uuid IS NULL AND j.sm8_uuid IS NOT NULL AND i.created_at >= datetime('now', '-60 days') ORDER BY i.id LIMIT ?`).bind(limit).all()).results;
  let sent = 0; const errors = [];
  for (const it of rows) {
    const r = await pushSM8(env, "POST", "jobmaterial.json", await itemSm8Body(env, { sm8_uuid: it.job_sm8 }, it));
    if (r.ok && r.uuid) { await env.CRM_DB.prepare("UPDATE crm_job_items SET sm8_uuid = ? WHERE id = ? AND sm8_uuid IS NULL").bind(r.uuid, it.id).run(); sent++; }
    else if (r.warning) errors.push(`#${it.id}: ${r.warning.slice(0, 120)}`);
  }
  return { tried: rows.length, sent, errors: errors.slice(0, 3) };
}

// Margin, crew days and how labor is charged on this estimate; then every line that follows a margin is repriced.
async function savePricing(request, env, user, jobId, ctx) {
  const job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const b = await readJson(request);
  if (priceLocked(job) && !b.force) return bad("This estimate is already approved or invoiced, so its prices weren't changed.", 409);
  const { p, error } = pricingFrom(b, parsePricing(job.pricing));
  if (error) return bad(error);
  await env.CRM_DB.prepare("UPDATE crm_jobs SET pricing = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(p), jobId).run();
  const warnings = [], fake = (body) => new Request("https://x", { method: "POST", body: JSON.stringify(body) });
  const keep = async (res) => { const d = await res.json(); if (!res.ok) throw new Error(d.error || "labor line"); if (d.warnings) warnings.push(...d.warnings); };
  await syncLaborLine(env, jobId, p, {
    save: async (id, body) => keep(await saveItem(fake(body), env, user, id, jobId, ctx, { reprice: false })),
    remove: async (id) => keep(await deleteItem(env, user, id, ctx, { reprice: false })),
  });
  await fillCosts(env, jobId);
  const r = await repriceJob(env, jobId, p, pushItem(env, job));
  const totals = await recalc(env, jobId);
  qboAfterItemsChanged(env, ctx, jobId);
  return json({ ok: true, pricing: p, changed: r.changed, totals, warnings: [...new Set([...warnings, ...r.warnings])] });
}
// Send a line whose price changed to ServiceM8 (when both are running).
const pushItem = (env, job) => async (it) => {
  if (!job.sm8_uuid || !it.sm8_uuid) return null;
  return (await pushSM8(env, "POST", `jobmaterial/${it.sm8_uuid}.json`, await itemSm8Body(env, job, it))).warning || null;
};
async function repriceAfter(env, jobId) {
  const job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job || !job.pricing || priceLocked(job)) return [];
  await fillCosts(env, jobId);
  return (await repriceJob(env, jobId, parsePricing(job.pricing), pushItem(env, job))).warnings;
}

export async function saveItem(request, env, user, itemId, jobId, ctx, { reprice = true } = {}) {
  const b = await readJson(request);
  let old = null;
  if (itemId) {
    old = await env.CRM_DB.prepare("SELECT * FROM crm_job_items WHERE id = ? AND active = 1").bind(itemId).first();
    if (!old) return bad("That line is gone.", 404);
    jobId = old.job_id;
  }
  const job = await env.CRM_DB.prepare("SELECT id, sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const v = {
    material_id: "material_id" in b ? intOrNull(b.material_id) : old?.material_id ?? null,
    name: "name" in b ? clean(b.name, 300) : old?.name,
    qty: "qty" in b ? numOrNull(b.qty) : old?.qty,
    price: "price" in b ? numOrNull(b.price) : old?.price,
    cost: "cost" in b ? numOrNull(b.cost) : old?.cost ?? null,
    tax_rate_id: "tax_rate_id" in b ? intOrNull(b.tax_rate_id) : old?.tax_rate_id ?? null,
    price_mode: ["job", "margin", "manual"].includes(b.price_mode) ? b.price_mode : old?.price_mode ?? null,
    margin: "margin" in b ? numOrNull(b.margin) : old?.margin ?? null,
    no_cost: "no_cost" in b ? (b.no_cost ? 1 : 0) : old?.no_cost ?? 0,
    kind: old ? old.kind : b.kind === "labor" ? "labor" : null,
  };
  if (v.cost !== null && v.cost !== undefined && v.cost < 0) return bad("The cost can't be less than zero.");
  if (v.price_mode === "margin" && !(v.margin >= 0 && v.margin <= 95)) return bad("The margin has to be from 0 to 95 percent.");
  if (v.price_mode !== "margin") v.margin = null;
  // A price typed somewhere that doesn't know about margins counts as a manual price.
  if (old && !("price_mode" in b) && "price" in b && v.price !== old.price) { v.price_mode = "manual"; v.margin = null; }
  // Picked from the price list: fill in what wasn't given.
  if (v.material_id && !old) {
    const mat = await env.CRM_DB.prepare("SELECT * FROM crm_materials WHERE id = ?").bind(v.material_id).first();
    if (mat) {
      if (!v.name) v.name = mat.name;
      if (v.price === null || v.price === undefined) v.price = mat.price;
      if (v.cost === null || v.cost === undefined) v.cost = mat.cost;
      if (!("tax_rate_id" in b)) v.tax_rate_id = mat.tax_rate_id;
    }
  }
  if (v.price_mode === "margin" && v.cost > 0) v.price = globalThis.CrmPricing.priceFor(v.cost, v.margin);
  if (!v.name) return bad("Enter what the line is for.");
  if (v.qty === null || v.qty === undefined) v.qty = 1;
  if (v.price === null || v.price === undefined) return bad("Enter a price.");
  let id = itemId;
  if (itemId) {
    await env.CRM_DB.prepare("UPDATE crm_job_items SET material_id=?, name=?, qty=?, price=?, cost=?, tax_rate_id=?, price_mode=?, margin=?, no_cost=? WHERE id = ?")
      .bind(v.material_id, v.name, v.qty, v.price, v.cost, v.tax_rate_id, v.price_mode, v.margin, v.no_cost, itemId).run();
  } else {
    const sort = ((await env.CRM_DB.prepare("SELECT MAX(sort) n FROM crm_job_items WHERE job_id = ?").bind(jobId).first()) || {}).n || 0;
    const r = await env.CRM_DB.prepare("INSERT INTO crm_job_items (job_id, material_id, name, qty, price, cost, tax_rate_id, sort, price_mode, margin, no_cost, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, v.material_id, v.name, v.qty, v.price, v.cost, v.tax_rate_id, sort + 1, v.price_mode, v.margin, v.no_cost, v.kind).run();
    id = r.meta.last_row_id;
  }
  const warnings = [];
  if (job.sm8_uuid) {
    const body = await itemSm8Body(env, job, v);
    const r = old && old.sm8_uuid ? await pushSM8(env, "POST", `jobmaterial/${old.sm8_uuid}.json`, body) : await pushSM8(env, "POST", "jobmaterial.json", body);
    if (r.uuid && !(old && old.sm8_uuid)) await env.CRM_DB.prepare("UPDATE crm_job_items SET sm8_uuid = ? WHERE id = ?").bind(r.uuid, id).run();
    if (r.warning) warnings.push(r.warning);
  }
  if (reprice) warnings.push(...await repriceAfter(env, jobId));
  const totals = await recalc(env, jobId);
  qboAfterItemsChanged(env, ctx, jobId);
  return json({ ok: true, id, totals, warnings });
}

export async function deleteItem(env, user, id, ctx, { reprice = true } = {}) {
  const it = await env.CRM_DB.prepare("SELECT * FROM crm_job_items WHERE id = ? AND active = 1").bind(id).first();
  if (!it) return bad("That line is gone.", 404);
  await env.CRM_DB.prepare("UPDATE crm_job_items SET active = 0 WHERE id = ?").bind(id).run();
  const warnings = [];
  if (it.sm8_uuid) { const r = await pushSM8(env, "DELETE", `jobmaterial/${it.sm8_uuid}.json`); if (r.warning) warnings.push(r.warning); }
  if (reprice) {
    // Taking the labor line off takes the crew days off too.
    if (it.kind === "labor") {
      const j = await env.CRM_DB.prepare("SELECT pricing FROM crm_jobs WHERE id = ?").bind(it.job_id).first();
      await env.CRM_DB.prepare("UPDATE crm_jobs SET pricing = ? WHERE id = ?").bind(JSON.stringify({ ...parsePricing(j && j.pricing), labor: [] }), it.job_id).run();
    }
    warnings.push(...await repriceAfter(env, it.job_id));
  }
  const totals = await recalc(env, it.job_id);
  qboAfterItemsChanged(env, ctx, it.job_id);
  return json({ ok: true, totals, warnings });
}

async function addPayment(request, env, user, jobId, ctx) {
  const b = await readJson(request);
  const amount = numOrNull(b.amount);
  if (!amount || amount <= 0) return bad("Enter the amount paid.");
  const method = PAY_METHODS.includes(b.method) ? b.method : "Other";
  const paidAt = okDate(b.paid_at) ? b.paid_at : nyNowString().slice(0, 10);
  const r = await recordPayment(env, jobId, { amount, method, note: clean(b.note, 300), paidAt, by: user.name }, ctx);
  if (r.error) return bad(r.error, 404);
  return json({ ok: true, totals: r.totals, warnings: r.warnings });
}

// One place that records a payment (office "Record payment" and Stripe): job totals, diary, ServiceM8, QuickBooks.
export async function recordPayment(env, jobId, { amount, method, note, paidAt, by, stripeId, onsite }, ctx) {
  const job = await env.CRM_DB.prepare("SELECT id, sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return { error: "Job not found." };
  if (stripeId && await env.CRM_DB.prepare("SELECT id FROM crm_payments WHERE stripe_id = ?").bind(stripeId).first()) return { duplicate: true };
  const r = stripeId
    ? await env.CRM_DB.prepare("INSERT INTO crm_payments (job_id, amount, method, note, paid_at, recorded_by, stripe_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, r2(amount), method, nn(note, 300), paidAt, by, stripeId).run()
    : await env.CRM_DB.prepare("INSERT INTO crm_payments (job_id, amount, method, note, paid_at, recorded_by) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(jobId, r2(amount), method, nn(note, 300), paidAt, by).run();
  const payId = r.meta.last_row_id;
  const totals = await recalc(env, jobId);
  await systemNote(env, jobId, { name: by }, `Payment recorded: $${r2(amount).toFixed(2)} (${method})${onsite ? " on site" : stripeId ? " online by the customer" : ""}${totals.balance <= 0.005 ? " · paid in full" : ` · $${totals.balance.toFixed(2)} still owed`}`);
  const warnings = [];
  if (job.sm8_uuid) {
    const p = await pushSM8(env, "POST", "jobpayment.json", { job_uuid: job.sm8_uuid, amount: String(r2(amount)), method, note: clean(note, 300), timestamp: paidAt + " 12:00:00" });
    if (p.uuid) await env.CRM_DB.prepare("UPDATE crm_payments SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, payId).run();
    if (p.warning) warnings.push(p.warning);
  }
  qboAfterPayment(env, ctx, payId);
  return { ok: true, id: payId, totals, warnings };
}

async function deletePayment(env, user, id, ctx) {
  const p = await env.CRM_DB.prepare("SELECT * FROM crm_payments WHERE id = ? AND active = 1").bind(id).first();
  if (!p) return bad("That payment is gone.", 404);
  await env.CRM_DB.prepare("UPDATE crm_payments SET active = 0 WHERE id = ?").bind(id).run();
  const totals = await recalc(env, p.job_id);
  await systemNote(env, p.job_id, user, `Payment removed: $${Number(p.amount).toFixed(2)} (${p.method || ""})`);
  const warnings = [];
  if (p.sm8_uuid) { const r = await pushSM8(env, "DELETE", `jobpayment/${p.sm8_uuid}.json`); if (r.warning) warnings.push(r.warning); }
  qboAfterPaymentDeleted(env, ctx, p);
  if (p.stripe_id) warnings.push("This was a card payment through Stripe. Removing it here doesn't refund the customer – do refunds in Stripe.");
  return json({ ok: true, totals, warnings });
}

/* materials (price list) */

async function listMaterials(env, url) {
  const q = clean(url.searchParams.get("q"), 80);
  const all = url.searchParams.get("all") === "1";
  const where = [all ? "1=1" : "m.active = 1"], bind = [];
  if (q) { where.push("(m.name LIKE ? OR m.item_number LIKE ? OR m.description LIKE ?)"); bind.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const rows = await env.CRM_DB.prepare(
    `SELECT m.id, m.name, m.item_number, m.description, m.price, m.cost, m.tax_rate_id, m.active, m.photo_key, t.name AS tax_name, t.rate AS tax_rate
     FROM crm_materials m LEFT JOIN crm_tax_rates t ON t.id = m.tax_rate_id WHERE ${where.join(" AND ")} ORDER BY m.active DESC, m.name LIMIT ${q ? 60 : 1000}`).bind(...bind).all();
  // photo: a short stamp that changes with each new picture (used in the picture's address), or null.
  return json({ materials: rows.results.map(({ photo_key, ...r }) => ({ ...r, photo: photo_key ? photo_key.split("/").pop() : null })) });
}

async function saveMaterial(request, env, id) {
  const b = await readJson(request);
  const old = id ? await env.CRM_DB.prepare("SELECT * FROM crm_materials WHERE id = ?").bind(id).first() : null;
  if (id && !old) return bad("Not found.", 404);
  const v = {
    name: "name" in b ? clean(b.name, 200) : old.name,
    item_number: "item_number" in b ? nn(b.item_number, 80) : old.item_number,
    description: "description" in b ? nn(b.description, 2000) : old.description,
    price: "price" in b ? numOrNull(b.price) : old.price,
    cost: "cost" in b ? numOrNull(b.cost) : old.cost,
    tax_rate_id: "tax_rate_id" in b ? intOrNull(b.tax_rate_id) : old.tax_rate_id,
    active: "active" in b ? (b.active ? 1 : 0) : old ? old.active : 1,
  };
  if (!v.name) return bad("Enter a name.");
  if (v.price === null || v.price === undefined) v.price = 0;
  if (id) {
    await env.CRM_DB.prepare("UPDATE crm_materials SET name=?, item_number=?, description=?, price=?, cost=?, tax_rate_id=?, active=?, updated_at=datetime('now') WHERE id = ?")
      .bind(v.name, v.item_number, v.description, v.price, v.cost, v.tax_rate_id, v.active, id).run();
  } else {
    const r = await env.CRM_DB.prepare("INSERT INTO crm_materials (name, item_number, description, price, cost, tax_rate_id, active) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(v.name, v.item_number, v.description, v.price, v.cost, v.tax_rate_id, v.active).run();
    id = r.meta.last_row_id;
  }
  const warnings = [];
  if (await syncOn(env)) {
    const body = { name: v.name, item_number: v.item_number || "", item_description: v.description || "", price: String(v.price), cost: v.cost === null ? "" : String(v.cost),
      tax_rate_uuid: await idToUuid(env, "crm_tax_rates", v.tax_rate_id), active: v.active };
    const r = old && old.sm8_uuid ? await pushSM8(env, "POST", `material/${old.sm8_uuid}.json`, body) : await pushSM8(env, "POST", "material.json", body);
    if (r.uuid && !(old && old.sm8_uuid)) await env.CRM_DB.prepare("UPDATE crm_materials SET sm8_uuid = ? WHERE id = ?").bind(r.uuid, id).run();
    if (r.warning) warnings.push(r.warning);
  }
  return json({ ok: true, id, warnings });
}

const MAX_MAT_PHOTO = 12 * 1024 * 1024;
const PHOTO_MIME = /^image\/(jpeg|png|webp|gif|heic|heif)$/i;

async function saveMaterialPhoto(request, env, id) {
  if (!env.CRM_FILES) return bad("File storage isn't connected.", 503);
  const old = await env.CRM_DB.prepare("SELECT id, photo_key FROM crm_materials WHERE id = ?").bind(id).first();
  if (!old) return bad("Not found.", 404);
  let form; try { form = await request.formData(); } catch { return bad("The picture didn't come through. Try again."); }
  const f = form.get("photo");
  if (!f || typeof f !== "object" || !f.size) return bad("Choose a picture.");
  if (!PHOTO_MIME.test(f.type || "")) return bad("That file isn't a picture. Use a JPG or PNG.");
  if (f.size > MAX_MAT_PHOTO) return bad("That picture is over 12 MB.");
  const key = `material-${id}/${Date.now()}-${randomToken().slice(0, 8)}`;
  await env.CRM_FILES.put(key, f.stream(), { httpMetadata: { contentType: f.type } });
  await env.CRM_DB.prepare("UPDATE crm_materials SET photo_key = ?, updated_at = datetime('now') WHERE id = ?").bind(key, id).run();
  if (old.photo_key) await env.CRM_FILES.delete(old.photo_key).catch(() => {});
  return json({ ok: true, photo: key.split("/").pop() });
}

async function deleteMaterialPhoto(env, id) {
  const old = await env.CRM_DB.prepare("SELECT photo_key FROM crm_materials WHERE id = ?").bind(id).first();
  if (!old) return bad("Not found.", 404);
  await env.CRM_DB.prepare("UPDATE crm_materials SET photo_key = NULL, updated_at = datetime('now') WHERE id = ?").bind(id).run();
  if (old.photo_key && env.CRM_FILES) await env.CRM_FILES.delete(old.photo_key).catch(() => {});
  return json({ ok: true });
}

async function materialPhoto(env, id) {
  const m = await env.CRM_DB.prepare("SELECT photo_key FROM crm_materials WHERE id = ?").bind(id).first();
  const obj = m && m.photo_key && env.CRM_FILES ? await env.CRM_FILES.get(m.photo_key) : null;
  if (!obj) return bad("No picture.", 404);
  const type = (obj.httpMetadata && obj.httpMetadata.contentType) || "image/jpeg";
  return new Response(obj.body, { headers: { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=604800" } });
}

/* quote / invoice document */

const money = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const prettyDate = (s) => (s ? new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");

export async function docData(env, jobId) {
  const d = await jobTotals(env, jobId);
  if (!d.job) return null;
  const [customer, contacts] = await Promise.all([
    d.job.customer_id ? env.CRM_DB.prepare("SELECT * FROM crm_customers WHERE id = ?").bind(d.job.customer_id).first() : null,
    env.CRM_DB.prepare("SELECT * FROM crm_job_contacts WHERE job_id = ? AND active = 1 ORDER BY type = 'BILLING' DESC, type = 'JOB' DESC, id").bind(jobId).all().then((r) => r.results),
  ]);
  const billing = contacts.find((c) => c.type === "BILLING") || contacts[0] || {};
  const terms = {
    invoice: (await getSetting(env, "invoice_terms")) || DEFAULT_TERMS.invoice,
    quote: (await getSetting(env, "quote_terms")) || DEFAULT_TERMS.quote,
  };
  return { ...d, customer, billing, terms, layout: parseLayout(await getSetting(env, "doc_layout")) };
}

function docHtml(d, type, origin, { forCustomer, payUrl, payFullUrl, justPaid, sig, token, feeNote } = {}) {
  const j = d.job, t = d.totals;
  const isQuote = type === "quote";
  const L = d.layout || parseLayout(null), LT = isQuote ? L.quote : L.invoice, C = LT.cols;
  const title = LT.title;
  const billName = (d.customer && d.customer.name) || [d.billing.first, d.billing.last].filter(Boolean).join(" ") || "";
  const billAddr = j.billing_address || (d.customer && (d.customer.billing_address || d.customer.address)) || j.site_address || "";
  const dateStr = isQuote ? (j.quote_date || j.job_date || nyNowString().slice(0, 10)) : (j.invoice_date || j.completion_date || nyNowString().slice(0, 10));
  const ncol = COLS.filter((c) => C[c]).length;
  const cell = { item: (i) => `<td>${esc(i.name)}${i.item_number ? `<div class="sm">${esc(i.item_number)}</div>` : ""}</td>`, qty: (i) => `<td class="n">${esc(+Number(i.qty).toFixed(3))}</td>`,
    price: (i) => `<td class="n">${money(i.price)}</td>`, tax: (i) => `<td class="n">${Number(i.tax_rate) ? esc(i.tax_rate) + "%" : "—"}</td>`, amount: (i) => `<td class="n">${money(i.qty * i.price)}</td>` };
  const head = { item: "<th>Description</th>", qty: '<th class="n">Qty</th>', price: '<th class="n">Price</th>', tax: '<th class="n">Tax</th>', amount: '<th class="n">Amount</th>' };
  const lines = d.items.length ? d.items.map((i) => `<tr>${COLS.filter((c) => C[c]).map((c) => cell[c](i)).join("")}</tr>`).join("")
    : `<tr><td colspan="${Math.max(1, ncol - (C.amount ? 1 : 0))}">${esc(j.description || j.work_done || "Services")}</td>${C.amount ? `<td class="n">${money(t.total)}</td>` : ""}</tr>`;
  const pays = !isQuote && d.payments.length ? d.payments.map((p) => `<tr><td>Payment ${esc(prettyDate(p.paid_at))}${p.method ? " · " + esc(p.method) : ""}</td><td class="n">−${money(p.amount)}</td></tr>`).join("") : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} #${esc(j.job_no)} · ${esc(COMPANY.name)}</title><meta name="robots" content="noindex">
<style>
*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1B2416;margin:0;background:#EEF2E8;font-size:14px;line-height:1.45}
.page{max-width:820px;margin:24px auto;background:#fff;padding:40px 44px;border-radius:12px;box-shadow:0 10px 30px -18px rgba(31,61,12,.5)}
.top{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;border-bottom:4px solid ${L.accent};padding-bottom:18px}.coname{font-size:22px;font-weight:800;color:#1F3D0C}
.top img{height:70px}.co{text-align:right;color:#5A6652;font-size:13px}.co b{color:#1F3D0C;font-size:15px}
h1{font-size:30px;color:#1F3D0C;margin:22px 0 4px;letter-spacing:.02em}
.meta{display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;margin:16px 0 22px}.meta div{font-size:13px}.meta .l{color:#5A6652;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin-bottom:3px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#5A6652;border-bottom:2px solid #DDE5D3;padding:8px 6px}
td{padding:9px 6px;border-bottom:1px solid #EEF2E8;vertical-align:top}.n{text-align:right;white-space:nowrap}.sm{color:#5A6652;font-size:12px}
.tot{margin-left:auto;width:320px;margin-top:14px}.tot td{border:0;padding:5px 6px}.tot .big td{font-size:18px;font-weight:700;color:#1F3D0C;border-top:2px solid #1F3D0C;padding-top:9px}
.due td{font-size:18px;font-weight:700;color:${t.balance > 0.005 ? "#B4382B" : "#2E5A12"}}
.terms{margin-top:28px;padding:14px 16px;background:#F6F8F2;border-radius:10px;color:#3d4a35;font-size:13px;white-space:pre-wrap}
.desc{margin:0 0 16px;white-space:pre-wrap;color:#3d4a35}
.bar{max-width:820px;margin:16px auto 0;display:flex;gap:10px;justify-content:flex-end;padding:0 4px}
.bar button,.bar a{background:#1F3D0C;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer;text-decoration:none;font-size:14px}
.bar a.pay{background:#8DC63F;color:#1F3D0C}.paybox{margin-top:22px;text-align:center}.paybox a{display:inline-block;background:#8DC63F;color:#1F3D0C;font-weight:800;font-size:17px;padding:14px 26px;border-radius:12px;text-decoration:none}
.paybox .sm{margin-top:8px}.paybox a.alt{display:inline;background:none;color:#1F3D0C;font-size:14px;padding:0;text-decoration:underline;font-weight:700}.dep td{color:#3d4a35}.thanks{max-width:820px;margin:14px auto 0;background:#E7F4D6;border:1px solid #8DC63F;color:#1F3D0C;border-radius:10px;padding:12px 16px;font-weight:600}
.appr{margin-top:22px;border:2px solid #8DC63F;border-radius:12px;padding:16px 18px;background:#FBFDF7}.appr .l{color:#5A6652;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700;margin-bottom:6px}
.appr.done{border-color:#2E5A12}.appr .sig{max-width:320px;max-height:110px;margin-top:8px;border-bottom:1px solid #1B2416}
.appr input#ap-name{width:100%;max-width:420px;font-size:16px;padding:10px 12px;border:1px solid #C7D3BA;border-radius:8px;margin:4px 0 12px}
.padwrap{position:relative;max-width:520px}.padwrap canvas{width:100%;height:150px;border:1.5px dashed #8DC63F;border-radius:10px;background:#fff;touch-action:none;display:block}
.padwrap #ap-clear{position:absolute;top:8px;right:8px;background:#fff;border:1px solid #C7D3BA;border-radius:8px;padding:4px 10px;cursor:pointer}.padwrap .sm{position:absolute;left:12px;bottom:8px;pointer-events:none}
.depnote{background:#F4F8EC;border:1px solid #D5E5BC;border-radius:10px;padding:10px 12px;margin:0 0 12px;font-size:14px}.appr .ck{display:flex;gap:8px;align-items:flex-start;margin:12px 0;font-size:14px}.appr .ck input{margin-top:3px;width:18px;height:18px}
#ap-go{background:#8DC63F;color:#1F3D0C;font-weight:800;font-size:17px;padding:13px 24px;border:0;border-radius:12px;cursor:pointer}#ap-go:disabled{opacity:.6}.appr .err{color:#B4382B;font-weight:600;margin-top:8px}
@media print{.appr:not(.done){display:none}}
.paidstamp{display:inline-block;border:3px solid #2E5A12;color:#2E5A12;font-weight:800;padding:4px 12px;border-radius:8px;transform:rotate(-4deg);margin-left:12px;font-size:16px;vertical-align:middle}
@media print{body{background:#fff}.page{box-shadow:none;margin:0;padding:0;max-width:none}.bar,.paybox,.thanks{display:none}}
@media (max-width:600px){.page{padding:22px 18px;margin:0;border-radius:0}.meta{grid-template-columns:1fr 1fr}.tot{width:100%}.top img{height:52px}}
</style></head><body>
<div class="bar">${payUrl ? `<a class="pay" href="${esc(payUrl)}">Pay ${t.deposit_due >= 0.5 ? "deposit " : ""}${money(dueNow(t))} online</a>` : ""}<button onclick="window.print()">Print / Save as PDF</button></div>
${justPaid ? `<div class="thanks">Thank you! Your payment is going through. You'll get a receipt by email, and this page shows it as paid once it's recorded (bank payments take a few business days).</div>` : ""}
<div class="page">
<div class="top">${L.logo ? `<img src="${esc(origin)}/logo-300.png" alt="${esc(COMPANY.name)}">` : `<div class="coname">${esc(COMPANY.name)}</div>`}<div class="co"><b>${esc(COMPANY.name)}</b><br>${esc(COMPANY.phone)}<br>${esc(COMPANY.email)}<br>${esc(COMPANY.web)}</div></div>
<h1>${title} #${esc(j.job_no)}${!isQuote && t.total > 0 && t.balance <= 0.005 ? '<span class="paidstamp">PAID</span>' : ""}</h1>
<div class="meta"><div><div class="l">${isQuote ? "Prepared for" : "Bill to"}</div><b>${esc(billName)}</b><br>${esc(billAddr)}${L.contact && d.billing.email ? `<br>${esc(d.billing.email)}` : ""}</div>
<div><div class="l">Job address</div>${esc(j.site_address || "—")}</div>
<div><div class="l">Date</div>${esc(prettyDate(dateStr))}${j.po_number ? `<div class="l" style="margin-top:8px">PO #</div>${esc(j.po_number)}` : ""}</div></div>
${!LT.desc ? "" : isQuote && j.description ? `<p class="desc">${esc(j.description)}</p>` : !isQuote && j.work_done ? `<p class="desc">${esc(j.work_done)}</p>` : ""}
${ncol ? `<table><thead><tr>${COLS.filter((c) => C[c]).map((c) => head[c]).join("")}</tr></thead><tbody>${lines}</tbody></table>` : ""}
<table class="tot">${LT.subtotal ? `<tr><td>Subtotal</td><td class="n">${money(t.subtotal)}</td></tr>` : ""}${t.tax ? `<tr><td>Tax</td><td class="n">${money(t.tax)}</td></tr>` : ""}
<tr class="big"><td>Total</td><td class="n">${money(t.total)}</td></tr>${t.deposit ? `<tr class="dep"><td>Deposit${t.deposit_label ? ` (${esc(t.deposit_label)})` : ""}${t.deposit_due < 0.005 ? " · paid ✓" : ""}</td><td class="n">${money(t.deposit)}</td></tr>` : ""}${pays}${!isQuote && d.payments.length ? `<tr class="due"><td>Balance due</td><td class="n">${money(Math.max(0, t.balance))}</td></tr>` : ""}</table>
${payUrl ? `<div class="paybox"><a href="${esc(payUrl)}">Pay ${t.deposit_due >= 0.5 ? "the deposit, " : ""}${money(dueNow(t))} online</a>${payFullUrl && t.deposit_due >= 0.5 && t.balance - t.deposit_due >= 0.5 ? `<div class="sm" style="margin-top:8px"><a class="alt" href="${esc(payFullUrl)}">or pay the full ${money(t.balance)}</a></div>` : ""}<div class="sm">Card or bank transfer · secure checkout by Stripe</div>${feeNote ? `<div class="sm">${esc(feeNote)}</div>` : ""}</div>` : ""}
<div class="terms">${esc(isQuote ? d.terms.quote : d.terms.invoice)}</div>
${isQuote ? approvalHtml(d, { forCustomer, sig, token }) : ""}
</div></body></html>`;
}

// Live preview for the layout settings: a recent job with line items, drawn with the unsaved layout.
async function docPreview(request, env, url) {
  const b = (await readJson(request)) || {};
  const type = b.type === "quote" ? "quote" : "invoice";
  const pick = await env.CRM_DB.prepare(`SELECT j.id FROM crm_jobs j WHERE j.active = 1 AND EXISTS (SELECT 1 FROM crm_job_items i WHERE i.job_id = j.id AND i.active = 1)
    ORDER BY (SELECT COUNT(*) FROM crm_job_items i WHERE i.job_id = j.id AND i.active = 1) >= 2 DESC, j.updated_at DESC LIMIT 1`).first();
  if (!pick) return new Response("<p style='font:15px sans-serif;padding:20px'>Add line items to a job to see a preview.</p>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
  const d = await docData(env, pick.id);
  d.layout = parseLayout(b.layout);
  if (typeof b.terms === "string") d.terms = { ...d.terms, [type]: b.terms };
  return new Response(docHtml(d, type, url.origin), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

// The job's text conversation (oldest first) for the chat window; opening it marks replies read.
async function jobTexts(env, user, jobId) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const rows = (await env.CRM_DB.prepare("SELECT id, direction, to_addr, from_addr, body, sent_by, via, status, attachments, sent_at FROM crm_messages WHERE job_id = ? AND channel = 'sms' ORDER BY sent_at DESC LIMIT 200").bind(jobId).all()).results.reverse();
  if (isOffice(user)) await env.CRM_DB.prepare("UPDATE crm_messages SET unread = 0 WHERE job_id = ? AND channel = 'sms' AND unread = 1").bind(jobId).run().catch(() => {});
  return json({ messages: rows.map((m) => ({ ...m, attachments: m.attachments ? JSON.parse(m.attachments) : [] })), twilio: twilioOn(env) });
}

/* ---------- notifications (the bell): new texts and emails, approvals, online payments, permit inspections, suggestions ---------- */
async function notifications(env, user) {
  // First time: only the last day counts as new.
  const seen = (await getSetting(env, `notif_seen:${user.id}`)) || new Date(Date.now() - 864e5).toISOString().slice(0, 19).replace("T", " ");
  const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 19).replace("T", " ");
  const q = (db, sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results).catch(() => []);
  const short = (t, n = 140) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  const items = [];
  for (const m of await q(env.CRM_DB, `SELECT m.id, m.job_id, m.channel, m.from_addr, m.subject, m.body, m.sent_at, m.unread, j.job_no, c.name AS customer FROM crm_messages m
      LEFT JOIN crm_jobs j ON j.id = m.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE m.direction = 'in' AND m.sent_at >= ? ORDER BY m.sent_at DESC LIMIT 40`, since)) {
    const sms = m.channel === "sms";
    items.push({ kind: sms ? "text" : "email", at: m.sent_at, title: `${sms ? "Text" : "Email"} from ${m.customer || m.from_addr || "unknown"}${m.job_no ? ` · #${m.job_no}` : ""}`,
      body: short(sms ? m.body : (m.subject ? m.subject + " — " : "") + (m.body || "")), href: m.job_id ? `#/job/${m.job_id}` : "#/texts?view=unmatched", unread_msg: !!m.unread });
  }
  for (const j of await q(env.CRM_DB, `SELECT j.id, j.job_no, j.approved_at, j.approved_name, j.approved_total FROM crm_jobs j WHERE j.approved_at >= ? ORDER BY j.approved_at DESC LIMIT 20`, since))
    items.push({ kind: "approved", at: j.approved_at, title: `Estimate #${j.job_no} approved`, body: `${j.approved_name} signed it online${j.approved_total ? ` (${money(j.approved_total)})` : ""}.`, href: `#/job/${j.id}` });
  for (const p of await q(env.CRM_DB, `SELECT p.amount, p.created_at, p.job_id, j.job_no, c.name AS customer FROM crm_payments p JOIN crm_jobs j ON j.id = p.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
      WHERE p.active = 1 AND p.stripe_id IS NOT NULL AND p.created_at >= ? ORDER BY p.created_at DESC LIMIT 20`, since))
    items.push({ kind: "paid", at: p.created_at, title: `Payment received · #${p.job_no}`, body: `${p.customer || "Customer"} paid ${money(p.amount)}.`, href: `#/job/${p.job_id}` });
  for (const i of await q(env.DB, `SELECT i.id, i.permit_id, i.kind, i.status, i.scheduled_date, i.result_notes, i.updated_at, p.address FROM inspections i JOIN permits p ON p.id = i.permit_id
      WHERE i.updated_at >= ? AND i.updated_at > i.created_at ORDER BY i.updated_at DESC LIMIT 20`, since))
    items.push({ kind: "inspection", at: i.updated_at, title: `${i.kind} inspection: ${i.status}`, body: short(`${i.address || ""}${i.scheduled_date ? " · " + i.scheduled_date : ""}${i.result_notes ? " · " + i.result_notes : ""}`), href: `/permits/#/p/${i.permit_id}` });
  for (const m of await q(env.DB, `SELECT m.inspection_id, m.permit_id, m.user_name, m.role, m.body, m.created_at, p.address FROM inspection_messages m JOIN permits p ON p.id = m.permit_id
      WHERE m.created_at >= ? AND (m.user_id IS NULL OR m.user_id <> ?) ORDER BY m.created_at DESC LIMIT 20`, since, user.id))
    items.push({ kind: "inspection", at: m.created_at, title: `Inspection message from ${m.user_name || "inspector"}`, body: short(`${m.address || ""}: ${m.body || ""}`), href: `/permits/#/p/${m.permit_id}?chat=${m.inspection_id}` });
  if (isAdmin(user)) for (const g of await q(env.CRM_DB, `SELECT id, user_name, area, body, created_at FROM crm_suggestions WHERE created_at >= ? ORDER BY created_at DESC LIMIT 10`, since))
    items.push({ kind: "suggestion", at: g.created_at, title: `Suggestion from ${g.user_name || "someone"}`, body: short(g.body), href: "/portal/#suggestions" });
  if (can(user, "jobs_edit")) try { items.push(...(await permitMailNotifs(env, since))); } catch (e) { console.log("permit mail notifs", String(e)); }
  if (can(user, "assistant")) items.push(...(await agentNotifications(env, since)));
  try { items.push(...(await dueTaskNotifications(env, user))); } catch (e) { console.log("task notifs", String(e)); }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const list = items.slice(0, 40).map((n) => ({ ...n, new: String(n.at) > seen }));
  return json({ items: list, count: list.filter((n) => n.new).length });
}

/* ---------- Twilio: make sure customer replies come to the CRM ---------- */
async function twilioWebhook(env, url, fix) {
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) return bad("Twilio isn't set up (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM).", 503);
  const auth = { Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`) };
  const base = env.TWILIO_API_BASE || "https://api.twilio.com", mbase = env.TWILIO_MSG_BASE || "https://messaging.twilio.com";
  const want = `${url.origin}/api/crm/public/twilio/sms`;
  const tj = async (res) => { const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(`Twilio ${res.status}: ${d.message || "error"}`); return d; };
  try {
    const nums = await tj(await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(env.TWILIO_FROM)}`, { headers: auth }));
    const n = (nums.incoming_phone_numbers || [])[0];
    if (!n) return bad(`Twilio doesn't list ${env.TWILIO_FROM} on this account.`, 404);
    // A2P numbers sit in a Messaging Service; its "incoming messages" setting can override the number's own webhook.
    let svc = null;
    try {
      const svcs = await tj(await fetch(`${mbase}/v1/Services?PageSize=50`, { headers: auth }));
      for (const sv of svcs.services || []) {
        const pn = await tj(await fetch(`${mbase}/v1/Services/${sv.sid}/PhoneNumbers?PageSize=200`, { headers: auth }));
        if ((pn.phone_numbers || []).some((p) => p.sid === n.sid || p.phone_number === n.phone_number)) { svc = sv; break; }
      }
    } catch (e) { console.log("twilio services", String(e)); }
    const svcOk = !svc || svc.use_inbound_webhook_on_number || svc.inbound_request_url === want;
    const state = { number: n.phone_number, number_sms_url: n.sms_url || "", want, number_ok: n.sms_url === want,
      service: svc ? { name: svc.friendly_name, sid: svc.sid, inbound_url: svc.inbound_request_url || "", defers_to_number: !!svc.use_inbound_webhook_on_number } : null };
    state.ok = state.number_ok && svcOk;
    if (!fix || state.ok) return json(state);
    await tj(await fetch(`${base}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers/${n.sid}.json`, { method: "POST", headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ SmsUrl: want, SmsMethod: "POST" }) }));
    if (svc && !svcOk) await tj(await fetch(`${mbase}/v1/Services/${svc.sid}`, { method: "POST", headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ UseInboundWebhookOnNumber: "true" }) }));
    return json({ ...state, fixed: true, ok: true, number_sms_url: want, number_ok: true, service: svc ? { ...state.service, defers_to_number: true } : null });
  } catch (e) { return bad(String(e.message || e), 502); }
}

/* ---------- office assistant: saved conversations (each login sees only its own) ---------- */
async function listChats(env, user) {
  const rows = (await env.CRM_DB.prepare("SELECT id, title, updated_at FROM crm_assistant_chats WHERE user_id = ? ORDER BY updated_at DESC LIMIT 60").bind(user.id).all()).results;
  return json({ chats: rows });
}
async function getChat(env, user, id) {
  const c = await env.CRM_DB.prepare("SELECT * FROM crm_assistant_chats WHERE id = ? AND user_id = ?").bind(id, user.id).first();
  if (!c) return bad("That chat isn't there any more.", 404);
  let messages = []; try { messages = JSON.parse(c.messages); } catch {}
  return json({ id: c.id, title: c.title, messages });
}
async function saveChat(request, env, user) {
  const b = (await readJson(request)) || {};
  const msgs = (Array.isArray(b.messages) ? b.messages : []).filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string").slice(-80)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 12000), ...(m.looked_at ? { looked_at: m.looked_at } : {}), ...(Array.isArray(m.actions) && m.actions.length ? { actions: m.actions.slice(0, 10) } : {}) }));
  if (!msgs.length) return bad("Nothing to save.");
  let body = JSON.stringify(msgs); if (body.length > 400000) return bad("This chat is too long to save. Start a new one.");
  const first = msgs.find((m) => m.role === "user");
  const title = clean(first ? first.content.replace(/\s+/g, " ") : "Chat", 80);
  const id = intOrNull(b.id);
  if (id) {
    const r = await env.CRM_DB.prepare("UPDATE crm_assistant_chats SET messages = ?, title = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?").bind(body, title, id, user.id).run();
    if (r.meta.changes) return json({ ok: true, id });
  }
  const r = await env.CRM_DB.prepare("INSERT INTO crm_assistant_chats (user_id, title, messages) VALUES (?, ?, ?)").bind(user.id, title, body).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

/* ---------- PDF copy of an estimate / invoice (same layout settings) ---------- */
async function docPdf(env, d, type, origin, sigDataUrl) {
  const L = d.layout || parseLayout(null), LT = type === "quote" ? L.quote : L.invoice, C = LT.cols, j = d.job, t = d.totals;
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica), bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const hex = (h) => PDFLib.rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
  const ink = hex("#1B2416"), green = hex("#1F3D0C"), grey = hex("#5A6652"), accent = hex(L.accent), line = hex("#DDE5D3");
  const W = 612, H = 792, M = 44;
  const clean2 = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[·•]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
  const wrap = (s, f, size, width) => {
    const out = [];
    for (const para of clean2(s).split("\n")) {
      let cur = "";
      for (const w of para.split(/\s+/)) { const tr = cur ? cur + " " + w : w; if (f.widthOfTextAtSize(tr, size) > width && cur) { out.push(cur); cur = w; } else cur = tr; }
      out.push(cur);
    }
    return out;
  };
  let page = doc.addPage([W, H]), y = H - M;
  const T = (s, x, yy, size = 10, f = font, color = ink, align = "left") => { const str = clean2(s); const w = f.widthOfTextAtSize(str, size); page.drawText(str, { x: align === "right" ? x - w : x, y: yy, size, font: f, color }); };
  const need = (h) => { if (y - h < M + 20) { page = doc.addPage([W, H]); y = H - M; } };
  // Header
  let logoDrawn = false;
  if (L.logo && env.ASSETS) {
    try { const res = await env.ASSETS.fetch(new Request(origin + "/logo-300.png")); if (res.ok) { const img = await doc.embedPng(await res.arrayBuffer()); const h = 56, w = (img.width / img.height) * h; page.drawImage(img, { x: M, y: y - h, width: w, height: h }); logoDrawn = true; } } catch {}
  }
  if (!logoDrawn) T(COMPANY.name, M, y - 22, 18, bold, green);
  T(COMPANY.name, W - M, y - 10, 11, bold, green, "right"); T(COMPANY.phone, W - M, y - 24, 9, font, grey, "right"); T(COMPANY.email, W - M, y - 36, 9, font, grey, "right"); T(COMPANY.web, W - M, y - 48, 9, font, grey, "right");
  y -= 66; page.drawRectangle({ x: M, y, width: W - 2 * M, height: 3, color: accent }); y -= 34;
  T(`${LT.title} #${j.job_no}`, M, y, 22, bold, green); y -= 26;
  // Who / where / when
  const billName = (d.customer && d.customer.name) || [d.billing.first, d.billing.last].filter(Boolean).join(" ") || "";
  const billAddr = j.billing_address || (d.customer && (d.customer.billing_address || d.customer.address)) || j.site_address || "";
  const dateStr = type === "quote" ? (j.quote_date || j.job_date || nyNowString().slice(0, 10)) : (j.invoice_date || j.completion_date || nyNowString().slice(0, 10));
  const colW = (W - 2 * M) / 3, metas = [[type === "quote" ? "PREPARED FOR" : "BILL TO", [billName, billAddr, L.contact ? d.billing.email || "" : ""]], ["JOB ADDRESS", [j.site_address || "-"]], ["DATE", [prettyDate(dateStr), j.po_number ? "PO # " + j.po_number : ""]]];
  let lowest = y;
  metas.forEach(([lab, vals], k) => {
    let yy = y; T(lab, M + k * colW, yy, 7.5, bold, grey); yy -= 13;
    vals.filter(Boolean).forEach((v, vi) => wrap(v, vi === 0 && k === 0 ? bold : font, 9.5, colW - 10).forEach((l) => { T(l, M + k * colW, yy, 9.5, vi === 0 && k === 0 ? bold : font); yy -= 12; }));
    lowest = Math.min(lowest, yy);
  });
  y = lowest - 10;
  const desc = LT.desc ? (type === "quote" ? j.description : j.work_done) : "";
  if (desc) { for (const l of wrap(desc, font, 9.5, W - 2 * M)) { need(14); T(l, M, y, 9.5, font, hex("#3d4a35")); y -= 12.5; } y -= 8; }
  // Line items
  const cols = COLS.filter((c) => C[c]);
  if (cols.length) {
    const nums = cols.filter((c) => c !== "item"), numW = 70, itemW = W - 2 * M - nums.length * numW;
    const xOf = (c) => c === "item" ? M : M + itemW + nums.indexOf(c) * numW + numW; // right edge for numbers
    const headRow = () => { need(24); cols.forEach((c) => c === "item" ? T("DESCRIPTION", M + 4, y, 7.5, bold, grey) : T(c.toUpperCase(), xOf(c) - 4, y, 7.5, bold, grey, "right")); y -= 6; page.drawRectangle({ x: M, y, width: W - 2 * M, height: 1.5, color: line }); y -= 14; };
    headRow();
    const rows = d.items.length ? d.items : [{ name: j.description || j.work_done || "Services", qty: 1, price: t.total, tax_rate: 0 }];
    for (const i of rows) {
      const nameLines = C.item ? wrap(i.name, font, 9.5, itemW - 10) : [""];
      if (y - nameLines.length * 12 < M + 30) { page = doc.addPage([W, H]); y = H - M; headRow(); }
      const vals = { qty: String(+Number(i.qty).toFixed(3)), price: money(i.price), tax: Number(i.tax_rate) ? i.tax_rate + "%" : "-", amount: money(i.qty * i.price) };
      nameLines.forEach((l, k) => T(l, M + 4, y - k * 12, 9.5));
      nums.forEach((c) => T(vals[c], xOf(c) - 4, y, 9.5, font, ink, "right"));
      y -= nameLines.length * 12 + 6; page.drawRectangle({ x: M, y: y + 2, width: W - 2 * M, height: 0.6, color: line }); y -= 8;
    }
  }
  // Totals
  const tot = []; if (LT.subtotal) tot.push(["Subtotal", money(t.subtotal)]); if (t.tax) tot.push(["Tax", money(t.tax)]);
  need(90); y -= 4;
  for (const [a, b] of tot) { T(a, W - M - 220, y, 10); T(b, W - M - 4, y, 10, font, ink, "right"); y -= 15; }
  page.drawRectangle({ x: W - M - 224, y: y + 9, width: 224, height: 1.5, color: green }); y -= 6;
  T("Total", W - M - 220, y, 13, bold, green); T(money(t.total), W - M - 4, y, 13, bold, green, "right"); y -= 18;
  if (t.deposit) { T(`Deposit${t.deposit_label ? ` (${t.deposit_label})` : ""}${t.deposit_due < 0.005 ? " - paid" : " due"}`, W - M - 220, y, 10.5, bold); T(money(t.deposit), W - M - 4, y, 10.5, bold, ink, "right"); y -= 16; }
  if (type !== "quote" && d.payments.length) {
    for (const p of d.payments) { T(`Payment ${prettyDate(p.paid_at)}${p.method ? " - " + p.method : ""}`, W - M - 220, y, 9.5); T("-" + money(p.amount), W - M - 4, y, 9.5, font, ink, "right"); y -= 14; }
    T("Balance due", W - M - 220, y, 12, bold); T(money(Math.max(0, t.balance)), W - M - 4, y, 12, bold, ink, "right"); y -= 18;
  }
  // Terms
  const terms = wrap(type === "quote" ? d.terms.quote : d.terms.invoice, font, 9, W - 2 * M - 24);
  need(terms.length * 11.5 + 30); y -= 10;
  page.drawRectangle({ x: M, y: y - terms.length * 11.5 - 8, width: W - 2 * M, height: terms.length * 11.5 + 18, color: hex("#F6F8F2") });
  terms.forEach((l) => { T(l, M + 12, y, 9, font, hex("#3d4a35")); y -= 11.5; }); y -= 22;
  // Approval
  if (type === "quote" && j.approved_at) {
    need(146);
    const when = new Date(String(j.approved_at).replace(" ", "T") + "Z").toLocaleString("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    page.drawRectangle({ x: M, y: y - 124, width: W - 2 * M, height: 138, borderColor: green, borderWidth: 1.5 });
    T("APPROVED", M + 14, y - 4, 8, bold, grey); y -= 20;
    wrap(`${j.approved_name} approved and signed this estimate on ${when}${j.approved_total !== null && j.approved_total !== undefined ? ` (total ${money(j.approved_total)})` : ""}.`, font, 10, W - 2 * M - 28).forEach((l) => { T(l, M + 14, y, 10); y -= 13; });
    if (sigDataUrl) {
      try { const img = await doc.embedPng(Uint8Array.from(atob(sigDataUrl.split(",")[1]), (c) => c.charCodeAt(0))); const h = 54, w = Math.min(260, (img.width / img.height) * h); page.drawImage(img, { x: M + 14, y: y - h, width: w, height: h }); } catch {}
    }
    page.drawRectangle({ x: M + 14, y: y - 58, width: 260, height: 0.8, color: ink });
    T("Signature", M + 14, y - 70, 7.5, font, grey);
  }
  doc.setTitle(`${LT.title} #${j.job_no} - ${COMPANY.name}`); doc.setAuthor(COMPANY.name);
  return doc.save();
}

async function jobDocPdf(env, jobId, url) {
  const d = await docData(env, jobId); if (!d) return bad("Job not found.", 404);
  const type = url.searchParams.get("type") === "quote" ? "quote" : "invoice";
  const bytes = await docPdf(env, d, type, url.origin, await approvalSig(env, d.job));
  return new Response(bytes, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${type === "quote" ? "Estimate" : "Invoice"}-${d.job.job_no}.pdf"`, "Cache-Control": "no-store" } });
}

// Estimate approval: the signed block, or (for the customer) the sign-and-approve form.
function approvalHtml(d, { forCustomer, sig, token }) {
  const j = d.job, t = d.totals;
  if (j.approved_at) {
    const changed = j.approved_total !== null && j.approved_total !== undefined && Math.abs(j.approved_total - t.total) > 0.005;
    return `<div class="appr done"><div class="l">Approved</div><b>${esc(j.approved_name)}</b> approved and signed this estimate on ${esc(new Date(String(j.approved_at).replace(" ", "T") + "Z").toLocaleString("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))}${j.approved_total !== null ? ` (total ${money(j.approved_total)})` : ""}.
      ${sig ? `<div><img class="sig" src="${sig}" alt="Signature of ${esc(j.approved_name)}"></div>` : ""}${changed ? `<div class="sm">The estimate has changed since it was approved (now ${money(t.total)}).</div>` : ""}</div>`;
  }
  if (!forCustomer) return `<div class="appr"><div class="l">Approval</div>Not approved yet. The customer can approve and sign from the emailed link.</div>`;
  if (j.status === "Unsuccessful") return "";
  return `<div class="appr" id="approve"><div class="l">Approve this estimate</div>
<p>To go ahead with the work, type your name, sign below and tap <b>${t.deposit_due >= 0.5 && d.stripe ? "Approve and pay deposit" : "Approve estimate"}</b>.</p>
${t.deposit_due >= 0.5 ? `<div class="depnote"><b>Deposit: ${money(t.deposit_due)}</b>${t.deposit_label ? ` (${esc(t.deposit_label)} of the estimate)` : ""} to get you on the schedule. ${d.stripe ? "After you approve, you'll go straight to a secure page to pay it by card or bank, or you can choose to pay later." : `Our office will call you about paying it, or call us at ${esc(COMPANY.phone)}.`}</div>` : ""}
<label>Full name<br><input id="ap-name" autocomplete="name" maxlength="120"></label>
<div class="padwrap"><canvas id="ap-pad" aria-label="Sign here with your finger or mouse"></canvas><button type="button" id="ap-clear">Clear</button><span class="sm">Sign here</span></div>
<label class="ck"><input type="checkbox" id="ap-ok"> I approve this estimate (${money(t.total)}) and the terms above, and authorize Septic Specialists to do the work.</label>
<button type="button" id="ap-go">${t.deposit_due >= 0.5 && d.stripe ? "Approve and pay deposit" : "Approve estimate"}</button><div id="ap-err" class="err" role="alert"></div></div>
<script>(function(){var c=document.getElementById("ap-pad"),x=c.getContext("2d"),drawn=false,last=null;
var w0=0;function pen(){x.lineWidth=2.4;x.lineCap="round";x.lineJoin="round";x.strokeStyle="#111";}
function size(){var r=c.getBoundingClientRect(),k=window.devicePixelRatio||1;if(Math.round(r.width)===w0)return;w0=Math.round(r.width);
var keep=drawn?c.toDataURL():null;c.width=r.width*k;c.height=r.height*k;x.setTransform(k,0,0,k,0,0);pen();
if(keep){var im=new Image();im.onload=function(){x.drawImage(im,0,0,r.width,r.height);};im.src=keep;}}
size();window.addEventListener("resize",size);
function pos(e){var r=c.getBoundingClientRect();return[e.clientX-r.left,e.clientY-r.top];}
c.addEventListener("pointerdown",function(e){e.preventDefault();c.setPointerCapture(e.pointerId);last=pos(e);drawn=true;});
c.addEventListener("pointermove",function(e){if(!last)return;var p=pos(e);x.beginPath();x.moveTo(last[0],last[1]);x.lineTo(p[0],p[1]);x.stroke();last=p;});
c.addEventListener("pointerup",function(){last=null;});c.addEventListener("pointercancel",function(){last=null;});
document.getElementById("ap-clear").onclick=function(){x.clearRect(0,0,c.width,c.height);drawn=false;};
document.getElementById("ap-go").onclick=function(){var err=document.getElementById("ap-err"),b=this;err.textContent="";
var name=document.getElementById("ap-name").value.trim();
if(name.length<2){err.textContent="Type your full name.";return;}if(!drawn){err.textContent="Please sign in the box.";return;}
if(!document.getElementById("ap-ok").checked){err.textContent="Tick the box to approve.";return;}
b.disabled=true;b.textContent="Sending…";
fetch(location.pathname+"/approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:name,agree:true,signature:c.toDataURL("image/png")})})
.then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||"Something went wrong.");if(j.pay_url)location.href=j.pay_url;else location.reload();});})
.catch(function(e){err.textContent=e.message;b.disabled=false;b.textContent=${JSON.stringify(t.deposit_due >= 0.5 && d.stripe ? "Approve and pay deposit" : "Approve estimate")};});};})();</script>`;
}

export async function ensureToken(env, job) {
  if (job.doc_token) return job.doc_token;
  const t = randomToken();
  await env.CRM_DB.prepare("UPDATE crm_jobs SET doc_token = ? WHERE id = ?").bind(t, job.id).run();
  return t;
}

async function jobDoc(env, jobId, url) {
  const d = await docData(env, jobId);
  if (!d) return bad("Job not found.", 404);
  const type = url.searchParams.get("type") === "quote" ? "quote" : "invoice";
  return new Response(docHtml(d, type, url.origin, { sig: await approvalSig(env, d.job) }), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

async function publicDoc(env, token, url) {
  const j = await env.CRM_DB.prepare("SELECT id FROM crm_jobs WHERE doc_token = ? AND active = 1").bind(token).first();
  if (!j) return new Response("This link has expired. Please call " + COMPANY.phone + ".", { status: 404, headers: { "Content-Type": "text/plain" } });
  const d = await docData(env, j.id);
  const type = url.searchParams.get("type") === "quote" ? "quote" : "invoice";
  // Invoices: pay what's due (the deposit first, if one is still owed). Estimates: pay the deposit once it's approved.
  d.stripe = stripeOn(env);
  const payUrl = !stripeOn(env) ? null
    : type === "invoice" && d.totals.balance >= 0.5 ? `${url.origin}/api/crm/public/pay/${token}`
    : type === "quote" && d.job.approved_at && d.totals.deposit_due >= 0.5 ? `${url.origin}/api/crm/public/pay/${token}?doc=quote` : null;
  const payFullUrl = payUrl && type === "invoice" ? `${url.origin}/api/crm/public/pay/${token}?full=1` : null;
  const sc = payUrl ? await surchargeLive(env) : null;
  return new Response(docHtml(d, type, url.origin, { forCustomer: true, payUrl, payFullUrl, feeNote: sc ? surchargeNotice(sc) : null, justPaid: url.searchParams.get("paid") === "1", sig: await approvalSig(env, d.job), token }), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" },
  });
}

async function sendDoc(request, env, user, jobId, url, ctx) {
  const b = await readJson(request);
  const type = b.type === "quote" ? "quote" : "invoice";
  const d = await docData(env, jobId);
  if (!d) return bad("Job not found.", 404);
  const to = String(b.to || d.billing.email || (d.customer && d.customer.email) || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  if (!to.length || !to.every(validEmail)) return bad("Enter the customer's email address.");
  if (d.totals.total <= 0 && type === "invoice") return bad("Add line items (or a total) before sending the invoice.");
  const token = await ensureToken(env, d.job);
  const link = `${url.origin}/api/crm/public/doc/${token}?type=${type}`;
  const name = [d.billing.first].filter(Boolean).join(" ") || (d.customer && d.customer.name ? d.customer.name.split(" ")[0] : "");
  const title = type === "quote" ? `Estimate #${d.job.job_no}` : `Invoice #${d.job.job_no}`;
  const rows = [["Job", `#${d.job.job_no}`], ["Address", d.job.site_address || ""], ["Total", money(d.totals.total)],
    ...(type === "invoice" && d.totals.paid ? [["Paid", money(d.totals.paid)], ["Balance due", money(Math.max(0, d.totals.balance))]] : [])];
  const msg = clean(b.message, 3000) || (type === "quote"
    ? `Thanks for choosing Septic Specialists. Here's your estimate for the work we discussed. You can review it and approve it online with your signature.`
    : `Thank you for your business. Here's your invoice for the work we completed.`);
  const payOnline = type === "invoice" && stripeOn(env) && d.totals.balance >= 0.5;
  const sc = payOnline ? await surchargeLive(env) : null;
  const paras = [`Hi${name ? " " + name : ""},`, msg, ...(payOnline ? ["You can pay online by card or bank transfer from the invoice page." + (sc ? " " + surchargeNotice(sc) : "")] : [])];
  const btn = { href: link, label: type === "quote" ? (d.job.approved_at ? "View your estimate" : "Review & approve your estimate") : payOnline ? "View & pay your invoice" : "View your invoice" };
  // Photos and documents picked from the job (or just uploaded to it) go along as attachments.
  const ids = (Array.isArray(b.attach_ids) ? b.attach_ids : []).map((x) => intOrNull(x)).filter(Boolean).slice(0, 15);
  const attachments = [], names = [];
  if (ids.length) {
    if (!env.CRM_FILES) return bad("File storage isn't connected.", 503);
    let total = 0;
    const rows2 = (await env.CRM_DB.prepare(`SELECT * FROM crm_files WHERE job_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`).bind(jobId, ...ids).all()).results;
    for (const f of rows2) {
      let buf;
      if (f.r2_key) { const o = await env.CRM_FILES.get(f.r2_key); if (o) buf = await o.arrayBuffer(); }
      else if (f.sm8_uuid && env.SERVICEM8_API_KEY) { try { buf = await (await sm8(env, "GET", `Attachment/${f.sm8_uuid}.file`)).arrayBuffer(); } catch {} }
      if (!buf) return bad(`Couldn't load ${f.name} to attach it.`, 404);
      total += buf.byteLength;
      if (total > 30 * 1024 * 1024) return bad("The attachments are over 30 MB together. Pick fewer or smaller files.");
      attachments.push({ filename: f.name, content: b64(buf) }); names.push(f.name);
    }
  }
  const r = await sendMail(env, {
    to, cc: b.copy_me && validEmail(user.email) ? [user.email] : undefined, replyTo: COMPANY.email, attachments,
    subject: `${title} from Septic Specialists`, html: mailHtml(title, rows, paras, btn), text: mailText(title, rows, paras, btn),
  });
  if (!r.ok) return bad("The email didn't go out: " + r.error, 502);
  const today = nyNowString().slice(0, 10);
  if (type === "invoice") await env.CRM_DB.prepare("UPDATE crm_jobs SET invoice_sent = 1, invoice_date = ifnull(invoice_date, ?), updated_at = datetime('now') WHERE id = ?").bind(today, jobId).run();
  else await env.CRM_DB.prepare("UPDATE crm_jobs SET quote_sent = 1, quote_date = ifnull(quote_date, ?), updated_at = datetime('now') WHERE id = ?").bind(today, jobId).run();
  await logMessage(env, jobId, { channel: "email", to: to.join(", "), from: COMPANY.email, subject: `${title} from Septic Specialists`,
    body: `${paras.join("\n\n")}\n\n${btn.label}: ${link}${names.length ? `\n\nAttached: ${names.join(", ")}` : ""}`, sent_by: user.name, via: "crm" });
  await sm8DiaryNote(env, jobId, `${title} emailed from the CRM by ${user.name} to ${to.join(", ")} (${money(d.totals.total)})${names.length ? ` with ${names.length} attachment${names.length > 1 ? "s" : ""}` : ""}`);
  if (type === "invoice") qboAfterInvoiceSent(env, ctx, jobId);
  return json({ ok: true, link });
}


// Text the estimate or invoice: a short message plus the link (where an estimate can be approved and signed).
async function textDoc(request, env, user, jobId, url, ctx) {
  const b = (await readJson(request)) || {};
  const type = b.type === "quote" ? "quote" : "invoice";
  const d = await docData(env, jobId);
  if (!d) return bad("Job not found.", 404);
  const to = e164(b.to);
  if (!to || to.length < 11) return bad("Pick who to text.");
  if (type === "invoice" && d.totals.total <= 0) return bad("Add line items (or a total) before sending the invoice.");
  const token = await ensureToken(env, d.job);
  const link = `${url.origin}/api/crm/public/doc/${token}?type=${type}`;
  const first = d.billing.first || (d.customer && d.customer.name ? d.customer.name.split(" ")[0] : "");
  const payOnline = type === "invoice" && stripeOn(env) && d.totals.balance >= 0.5;
  const msg = clean(b.message, 1200) || (type === "quote"
    ? `Hi${first ? " " + first : ""}, here's your estimate from Septic Specialists for ${money(d.totals.total)}. You can review it and approve it with your signature here:`
    : `Hi${first ? " " + first : ""}, here's your invoice from Septic Specialists for ${money(Math.max(0, d.totals.balance || d.totals.total))}.${payOnline ? " You can view and pay it online here:" : " You can view it here:"}`);
  const body = `${msg}\n${link}`;
  const today = nyNowString().slice(0, 10);
  const mark = async () => {
    if (type === "invoice") await env.CRM_DB.prepare("UPDATE crm_jobs SET invoice_sent = 1, invoice_date = ifnull(invoice_date, ?), updated_at = datetime('now') WHERE id = ?").bind(today, jobId).run();
    else await env.CRM_DB.prepare("UPDATE crm_jobs SET quote_sent = 1, quote_date = ifnull(quote_date, ?), updated_at = datetime('now') WHERE id = ?").bind(today, jobId).run();
    if (type === "invoice") qboAfterInvoiceSent(env, ctx, jobId);
  };
  const title = `${type === "quote" ? "Estimate" : "Invoice"} #${d.job.job_no}`;
  if (b.via_phone || !twilioOn(env)) {
    await logMessage(env, jobId, { channel: "sms", to, body, sent_by: user.name, via: "phone" });
    await sm8DiaryNote(env, jobId, `${title} texted from ${user.name}'s phone (CRM) to ${to}`);
    await mark();
    return json({ ok: true, via: "phone", body });
  }
  const r = await twilioSend(env, to, body, url.origin);
  if (!r.ok) return bad(r.error, 502);
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, sent_by, via, ext_id, status, sent_at)
    VALUES (?, 'sms', 'out', ?, ?, ?, ?, 'twilio', ?, ?, ?)`).bind(jobId, to, env.TWILIO_FROM || null, body, user.name, r.sid, r.status || "queued", utcNow()).run();
  await mark();
  await sm8DiaryNote(env, jobId, `${title} texted from the CRM by ${user.name} to ${to} (${money(d.totals.total)})`);
  return json({ ok: true, via: "twilio" });
}

// AI-written message for an emailed estimate or invoice (the office can edit it before sending).
async function draftDocMessage(request, env, user, jobId) {
  const b = (await readJson(request)) || {};
  const type = b.type === "quote" ? "quote" : "invoice";
  const d = await docData(env, jobId);
  if (!d) return bad("Job not found.", 404);
  const first = d.billing.first || (d.customer && d.customer.name ? d.customer.name.split(" ")[0] : "");
  const facts = [
    `Document: ${type === "quote" ? "Estimate" : "Invoice"} #${d.job.job_no}`, `Customer: ${(d.customer && d.customer.name) || [d.billing.first, d.billing.last].filter(Boolean).join(" ") || "unknown"}`,
    `Job address: ${d.job.site_address || ""}`, d.job.description ? `Job description: ${d.job.description}` : "", d.job.work_done && type === "invoice" ? `Work done: ${d.job.work_done}` : "",
    `Line items:\n${d.items.map((i) => `- ${+Number(i.qty).toFixed(2)} x ${i.name} @ ${money(i.price)}`).join("\n") || "- (none)"}`,
    `Total: ${money(d.totals.total)}`, type === "invoice" && d.totals.paid ? `Paid so far: ${money(d.totals.paid)}; balance due: ${money(Math.max(0, d.totals.balance))}` : "",
    type === "invoice" && stripeOn(env) && d.totals.balance >= 0.5 ? "They can pay online by card or bank transfer from the invoice page (mention this once)." : "",
    d.totals.deposit_due >= 0.5 ? `A deposit of ${money(d.totals.deposit_due)}${d.totals.deposit_label ? ` (${d.totals.deposit_label} of the total)` : ""} is due${type === "quote" ? " once they approve, to get on the schedule" : " now"}${stripeOn(env) ? "; they can pay it online from the " + (type === "quote" ? "estimate page after approving" : "invoice page") : ""} (mention this once, clearly).` : "",
    type === "quote" ? "They can review the estimate and approve it online with their signature from the link (mention this once)." : "",
    b.notes ? `Extra notes from the office to work in: ${clean(b.notes, 600)}` : "",
  ].filter(Boolean).join("\n");
  if (b.channel === "sms") {
    try {
      const t = await claudeText(env, `You write short, friendly, professional text messages for Septic Specialists LLC, a family-owned septic company in Jacksonville and St. Augustine, FL. Write ONE text of at most 280 characters, plain text, no emojis, no link (a link is added after it automatically). Start with "Hi ${first || "there"},". Say what the ${type === "quote" ? "estimate" : "invoice"} is for in a few words and the next step (${type === "quote" ? "review and approve it online with their signature" : stripeOn(env) && d.totals.balance >= 0.5 ? "view and pay it online" : "view it"}). End right before the link (e.g. ending with "here:"). Never invent prices, dates or promises.`, facts, 200);
      return json({ message: t.replace(/https?:\/\/\S+/g, "").trim() });
    } catch (e) { return bad(e.message, 502); }
  }
  try {
    const text = await claudeText(env,
      `You write short, warm, professional customer emails for Septic Specialists LLC, a family-owned septic company (installs, repairs, pumping, inspections) in Jacksonville and St. Augustine, FL. Office phone ${COMPANY.phone}.
Write ONLY the body paragraphs: no greeting line (the email already starts "Hi ${first || "there"},"), no sign-off or signature, no subject line. 2 to 3 short paragraphs, plain text, no markdown, no bullet lists. Briefly say what the ${type === "quote" ? "estimate" : "invoice"} covers in plain words (don't list every line or repeat every price; the total is shown separately), the clear next step, and that they can reply or call with questions. Be accurate to the facts given; never invent dates, prices, warranties or promises.`,
      facts, 500);
    return json({ message: text.replace(/^(hi|hello|dear)[^\n]*\n+/i, "").replace(/\n+(thanks|thank you|best|sincerely|regards)[^\n]*\n*[^\n]*$/i, "").trim() });
  } catch (e) { return bad(e.message, 502); }
}

// The customer approves an estimate and signs it from the emailed link.
async function approveEstimate(request, env, token, url, ctx) {
  const j = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE doc_token = ? AND active = 1").bind(token).first();
  if (!j) return bad("This link has expired. Please call " + COMPANY.phone + ".", 404);
  if (j.approved_at) return bad("This estimate was already approved.", 409);
  if (j.status === "Unsuccessful") return bad("This estimate is no longer open. Please call " + COMPANY.phone + ".", 409);
  const b = (await readJson(request)) || {};
  const name = clean(b.name, 120);
  if (!name || name.length < 2) return bad("Type your full name.");
  if (!b.agree) return bad("Tick the box to approve the estimate.");
  const m = String(b.signature || "").match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m || m[1].length < 800) return bad("Please sign in the box.");
  if (m[1].length > 600000) return bad("That signature is too large. Clear it and sign again.");
  const d = await docData(env, j.id);
  const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  const now = utcNow(), ip = request.headers.get("CF-Connecting-IP") || "";
  let key = null;
  if (env.CRM_FILES) {
    key = `job-${j.id}/estimate-approval-${Date.now()}.png`;
    await env.CRM_FILES.put(key, bytes, { httpMetadata: { contentType: "image/png" } });
  }
  await env.CRM_DB.prepare("UPDATE crm_jobs SET approved_at = ?, approved_name = ?, approved_sig_key = ?, approved_ip = ?, approved_total = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(now, name, key, ip, d.totals.total, j.id).run();
  const bot = { name: `${name} (customer)` };
  // Keep a signed copy of the estimate (PDF) on the job, so it shows in the diary.
  let pdfName = null;
  if (env.CRM_FILES) {
    try {
      const d2 = await docData(env, j.id);
      const pdf = await docPdf(env, d2, "quote", url.origin, `data:image/png;base64,${m[1]}`);
      pdfName = safeName(`Estimate ${j.job_no} - signed by ${name}.pdf`);
      const pkey = `job-${j.id}/${Date.now()}-signed-estimate.pdf`;
      await env.CRM_FILES.put(pkey, pdf, { httpMetadata: { contentType: "application/pdf" } });
      await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)").bind(j.id, pdfName, pkey, "application/pdf", pdf.length, `${name} (customer, online)`).run();
    } catch (e) { console.log("signed estimate pdf", String(e)); }
  }
  let moved = false;
  if (j.status === "Quote") {
    await env.CRM_DB.prepare("UPDATE crm_jobs SET status = 'Work Order', work_order_date = ifnull(work_order_date, ?) WHERE id = ?").bind(nyNowString().slice(0, 10), j.id).run();
    if (j.sm8_uuid) ctx.waitUntil(pushSM8(env, "POST", `job/${j.sm8_uuid}.json`, { status: "Work Order" }).catch(() => {}));
    moved = true;
  }
  const text = `Estimate approved online and signed by ${name} (${money(d.totals.total)}).${moved ? " Job moved to Work Order." : ""}${pdfName ? ` Signed copy saved: ${pdfName}` : ""}`;
  await systemNote(env, j.id, bot, text);
  ctx.waitUntil(sm8DiaryNote(env, j.id, text).catch(() => {}));
  // Let the office know, and send the customer a confirmation.
  const office = (await getSetting(env, "sms_notify_email")) || env.LEAD_EMAIL_TO || COMPANY.email;
  const link = `${url.origin}/api/crm/public/doc/${token}?type=quote`;
  // Deposit (the estimate default, or what the office set on the job): send them straight to pay it.
  const after = await jobTotals(env, j.id);
  const dep = after.totals.deposit_due >= 0.5 ? after.totals.deposit_due : 0;
  const payUrl = dep && stripeOn(env) ? `${url.origin}/api/crm/public/pay/${token}?doc=quote` : null;
  const rows = [["Job", `#${j.job_no}`], ["Address", j.site_address || ""], ["Approved by", name], ["Total", money(d.totals.total)], ...(dep ? [["Deposit due", `${money(dep)}${after.totals.deposit_label ? ` (${after.totals.deposit_label})` : ""}`]] : [])];
  ctx.waitUntil(sendMail(env, { to: String(office).split(/[,;\s]+/).filter(validEmail), subject: `Estimate #${j.job_no} approved by ${name}`,
    html: mailHtml(`Estimate #${j.job_no} approved`, rows, [`${name} approved and signed the estimate online.${moved ? " The job is now a Work Order and ready to schedule." : ""}`], { href: `${url.origin}/crm/#/job/${j.id}`, label: "Open the job" }),
    text: mailText(`Estimate #${j.job_no} approved`, rows, [`${name} approved and signed the estimate online.`], { href: `${url.origin}/crm/#/job/${j.id}`, label: "Open the job" }) }).catch(() => {}));
  const cust = d.billing.email || (d.customer && d.customer.email);
  if (cust && validEmail(cust)) {
    const paras = [`Hi ${name.split(" ")[0]},`, `Thank you for approving your estimate. We've received your signed approval and our office will be in touch to schedule the work.`,
      ...(dep ? [payUrl ? `A deposit of ${money(dep)} gets you on the schedule. If you didn't pay it when you signed, you can pay it securely by card or bank with the button below.` : `A deposit of ${money(dep)} gets you on the schedule; our office will call you about it.`] : []),
      `If you have any questions, just reply to this email or call ${COMPANY.phone}.`];
    ctx.waitUntil(sendMail(env, { to: [cust], replyTo: COMPANY.email, subject: `Estimate #${j.job_no} approved — thank you`, html: mailHtml(`Estimate #${j.job_no} approved`, rows, paras, payUrl ? { href: payUrl, label: `Pay the ${money(dep)} deposit` } : { href: link, label: "View your signed estimate" }), text: mailText(`Estimate #${j.job_no} approved`, rows, paras, payUrl ? { href: payUrl, label: `Pay the ${money(dep)} deposit` } : { href: link, label: "View your signed estimate" }) }).catch(() => {}));
  }
  return json({ ok: true, pay_url: payUrl, deposit: dep });
}

async function approvalSig(env, job) {
  if (!job.approved_sig_key || !env.CRM_FILES) return null;
  const o = await env.CRM_FILES.get(job.approved_sig_key); if (!o) return null;
  return "data:image/png;base64," + b64(await o.arrayBuffer());
}

/* ------------------------------------------------------------------ diary, texts & emails */

const stripHtml = (h) => String(h || "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
  .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/\n{3,}/g, "\n\n").trim();

function messageUpsert(D, kind, x) {
  const isSms = kind === "sms";
  const body = isSms ? x.message : (x.message_text || stripHtml(x.message_html));
  return D.prepare(`INSERT INTO crm_messages (sm8_uuid, job_id, channel, direction, to_addr, from_addr, cc, subject, body, sent_by, via, opened_at, bounced, sent_at)
      SELECT ?, j.id, ?, ?, ?, ?, ?, ?, ?, (SELECT name FROM crm_staff WHERE sm8_uuid = ?), 'servicem8', ?, ?, ? FROM crm_jobs j WHERE j.sm8_uuid = ?
      ON CONFLICT(sm8_uuid) DO UPDATE SET opened_at = excluded.opened_at, bounced = excluded.bounced, body = excluded.body
          WHERE crm_messages.opened_at IS NOT excluded.opened_at OR crm_messages.bounced IS NOT excluded.bounced OR crm_messages.body IS NOT excluded.body`)
    .bind(x.uuid, kind, x.direction === "inbound" ? "in" : "out", isSms ? x.to_phone || null : x.to_email || null, isSms ? x.from_phone || null : x.from_email || null,
      isSms ? null : x.cc_email || null, isSms ? null : x.subject || null, String(body || "").slice(0, 20000), x.sent_by_staff_uuid || "",
      !isSms && sm8Date(x.first_opened_at) ? nyToUtc(x.first_opened_at) : null, !isSms && (x.bounced == 1 || x.bounced === true) ? 1 : 0,
      nyToUtc(x.timestamp) || utcNow(), x.related_object_uuid || "");
}

// Pull this job's texts and emails from ServiceM8 when the job is opened (quick; skipped if ServiceM8 says no).
async function refreshJobMessages(env, job) {
  if (!job.sm8_uuid || !(await syncOn(env))) return;
  const off = await getSetting(env, "msg_api_off_until");
  if (off && off > utcNow()) return;
  const D = env.CRM_DB, stmts = [];
  for (const kind of ["sms", "email"]) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
      const res = await fetch((env.SERVICEM8_API_BASE || "https://api.servicem8.com/api_1.0/") + `${kind}.json?%24filter=${encodeURIComponent(`related_object_uuid eq ${job.sm8_uuid}`)}`,
        { headers: { "X-API-Key": env.SERVICEM8_API_KEY, Accept: "application/json" }, signal: ctl.signal });
      clearTimeout(t);
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        console.log("crm messages api off", kind, res.status, (await res.text()).slice(0, 160));
        await setSetting(env, "msg_api_off_until", new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 19).replace("T", " "));
        return;
      }
      if (!res.ok) continue;
      const rows = await res.json();
      for (const x of Array.isArray(rows) ? rows : []) if (x && x.uuid) stmts.push(messageUpsert(D, kind, x));
    } catch (e) { console.log("crm messages fetch", kind, String(e)); }
  }
  if (stmts.length) { try { await runBatches(env, stmts); } catch (e) { console.log("crm messages save", String(e)); } }
}

// What installers / service techs don't see in the diary: estimates, invoices, money, permits, agreements, office tasks.
const FIELD_HIDE = /\b(liens?|notice (to owner|of commencement)|demand letter|court papers|estimates?|invoices?|quotes?|quoted|payments?|paid|deposits?|refund|surcharge|balance|owed|stripe|quickbooks|qbo|permits?|agreements?|contracts?|repeat(s|ing)?|application)\b|\$\s?\d|^(Task|Reminder) (added|done)|^Linked to permit|\/api\/crm\/public\//i;
async function buildDiary(env, job, { notes, files, visits, office, field }) {
  const items = [];
  const at = (utc) => (utc ? utc.replace(" ", "T") + "Z" : null);
  for (const n of notes) {
    if (!office && /^Payment |^Invoice #|^Quote #/.test(n.body)) continue;
    if (field && FIELD_HIDE.test(n.body)) continue;
    if (n.kind === "system" && /^(Added (file|\d+ files)|Filled form:)/.test(n.body)) continue; // the photo/file/form itself is in the diary
    items.push({ type: n.kind === "system" ? "system" : "note", at: at(n.kind === "sm8" ? nyToUtc(n.created_at) : n.created_at), by: n.author, body: n.body, sm8: n.kind === "sm8" });
  }
  for (const f of files) {
    if (field && FIELD_HIDE.test(f.name.replace(/[_-]+/g, " "))) continue;
    const sm8 = f.uploaded_by === "ServiceM8";
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    const image = /^image\//.test(f.mime || "") || ["jpg", "jpeg", "png", "gif", "webp", "heic"].includes(ext);
    items.push({ type: "file", at: at(sm8 ? nyToUtc(f.created_at) : f.created_at), by: f.uploaded_by, file_id: f.id, name: f.name, tag: f.tag || null, image, heic: ext === "heic" });
  }
  for (const v of visits) {
    if (v.created_by !== "ServiceM8") continue; // CRM bookings already have a diary line
    items.push({ type: "booking", at: at(nyToUtc(v.start_at)), by: v.staff, start_at: v.start_at, end_at: v.end_at, staff: v.staff, done: !!v.checked_out_at });
  }
  let msgs = [];
  try { msgs = (await env.CRM_DB.prepare("SELECT * FROM crm_messages WHERE job_id = ? ORDER BY sent_at DESC LIMIT 300").bind(job.id).all()).results; }
  catch (e) { console.log("crm messages read", String(e)); }
  for (const m of msgs) {
    if (field && (FIELD_HIDE.test(m.subject || "") || FIELD_HIDE.test(m.body || "") || (m.attachments && FIELD_HIDE.test(m.attachments)))) continue;
    items.push({ type: m.channel, at: at(m.sent_at), by: m.direction === "in" ? "Customer" : m.sent_by || (m.via === "servicem8" ? "ServiceM8" : ""),
      direction: m.direction, to: m.to_addr, from: m.from_addr, subject: m.subject, body: m.body, via: m.via, opened_at: at(m.opened_at), bounced: !!m.bounced,
      status: m.status || null, unread: !!m.unread,
      attachments: m.attachments ? JSON.parse(m.attachments) : [] });
  }
  if (office) {
    const pays = (await env.CRM_DB.prepare("SELECT * FROM crm_payments WHERE job_id = ? AND active = 1 AND recorded_by = 'ServiceM8'").bind(job.id).all()).results;
    for (const p of pays) items.push({ type: "system", at: at(nyToUtc(p.paid_at + " 12:00:00")), by: "ServiceM8", body: `Payment received: $${Number(p.amount).toFixed(2)}${p.method ? " (" + p.method + ")" : ""}${p.note ? " · " + p.note : ""}` });
  }
  items.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  return items;
}

async function fileBytes(env, f) {
  if (!f.r2_key && f.sm8_uuid && env.SERVICEM8_API_KEY) {
    const res = await sm8(env, "GET", `Attachment/${f.sm8_uuid}.file`);
    const buf = await res.arrayBuffer();
    const key = `job-${f.job_id}/sm8-${f.sm8_uuid}-${safeName(f.name)}`;
    const mime = MIME[(f.name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
    await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: mime } });
    await env.CRM_DB.prepare("UPDATE crm_files SET r2_key = ?, mime = ?, size = ? WHERE id = ?").bind(key, mime, buf.byteLength, f.id).run();
    return buf;
  }
  const obj = f.r2_key ? await env.CRM_FILES.get(f.r2_key) : null;
  return obj ? obj.arrayBuffer() : null;
}
function b64(buf) {
  const bytes = new Uint8Array(buf); let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function logMessage(env, jobId, m) {
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, cc, subject, body, sent_by, via, attachments, sent_at)
    VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(jobId, m.channel, m.to || null, m.from || null, m.cc || null, m.subject || null, m.body || null,
    m.sent_by || null, m.via, m.attachments && m.attachments.length ? JSON.stringify(m.attachments) : null, utcNow()).run();
  await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
}

// Leave a copy in the ServiceM8 job diary too, while both run side by side.
async function sm8DiaryNote(env, jobId, text) {
  const job = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (job && job.sm8_uuid) await pushSM8(env, "POST", "note.json", { related_object: "job", related_object_uuid: job.sm8_uuid, note: text });
}

async function sendJobEmail(request, env, user, jobId) {
  const b = await readJson(request);
  const job = await env.CRM_DB.prepare("SELECT * FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const to = String(b.to || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  if (!to.length || !to.every(validEmail)) return bad("Enter a valid email address to send to.");
  const subject = clean(b.subject, 200);
  const body = clean(b.body, 10000);
  if (!subject) return bad("Add a subject.");
  if (!body) return bad("Write a message.");
  const ids = Array.isArray(b.file_ids) ? b.file_ids.map(intOrNull).filter(Boolean).slice(0, 10) : [];
  const attachments = [], names = [];
  let total = 0;
  for (const fid of ids) {
    const f = await env.CRM_DB.prepare("SELECT * FROM crm_files WHERE id = ? AND job_id = ? AND deleted_at IS NULL").bind(fid, jobId).first();
    if (!f) continue;
    const buf = await fileBytes(env, f);
    if (!buf) continue;
    total += buf.byteLength;
    if (total > 15 * 1024 * 1024) return bad("Those attachments are over 15 MB together. Pick fewer files.");
    attachments.push({ filename: f.name, content: b64(buf) }); names.push(f.name);
  }
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1B2416;max-width:640px">${esc(body).replace(/\n/g, "<br>")}
    <p style="margin-top:22px;color:#5A6652;font-size:13px">${esc(user.name)}<br>${esc(COMPANY.name)} · ${esc(COMPANY.phone)}<br>${esc(COMPANY.web)}</p></div>`;
  const text = `${body}\n\n${user.name}\n${COMPANY.name} · ${COMPANY.phone}\n${COMPANY.web}`;
  const cc = b.copy_me && validEmail(user.email) ? [user.email] : undefined;
  const r = await sendMail(env, { to, cc, replyTo: COMPANY.email, subject, html, text, attachments });
  if (!r.ok) return bad("The email didn't go out: " + r.error, 502);
  await logMessage(env, jobId, { channel: "email", to: to.join(", "), from: COMPANY.email, cc: cc ? cc.join(", ") : null, subject, body, sent_by: user.name, via: "crm", attachments: names });
  await sm8DiaryNote(env, jobId, `Email sent from the CRM by ${user.name} to ${to.join(", ")}\nSubject: ${subject}\n\n${body}${names.length ? `\n\nAttached: ${names.join(", ")}` : ""}`);
  return json({ ok: true });
}

// Texts: through Twilio when it's set up (real two-way texting), otherwise the user's phone sends it and this logs it.
async function logJobSms(request, env, user, jobId, url) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const b = await readJson(request);
  const to = e164(b.to), body = clean(b.body, 1600);
  if (!to || !body) return bad("Pick who to text and write the message.");
  if (b.via_phone || !twilioOn(env)) {
    await logMessage(env, jobId, { channel: "sms", to, body, sent_by: user.name, via: "phone" });
    await sm8DiaryNote(env, jobId, `Text sent from ${user.name}'s phone (CRM) to ${to}:\n${body}`);
    return json({ ok: true, via: "phone" });
  }
  const r = await twilioSend(env, to, body, url.origin);
  if (!r.ok) return bad(r.error, 502);
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, sent_by, via, ext_id, status, sent_at)
    VALUES (?, 'sms', 'out', ?, ?, ?, ?, 'twilio', ?, ?, ?)`).bind(jobId, to, env.TWILIO_FROM || null, body, user.name, r.sid, r.status || "queued", utcNow()).run();
  await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
  await sm8DiaryNote(env, jobId, `Text sent by ${user.name} from the CRM to ${to}:\n${body}`);
  return json({ ok: true, via: "twilio" });
}

/* ------------------------------------------------------------------ Twilio */

export const twilioOn = (env) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID));
export function e164(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return d.length >= 8 && String(p).trim().startsWith("+") ? "+" + d : "";
}
const last10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);

export async function twilioSend(env, to, body, origin, mediaUrls = []) {
  const form = new URLSearchParams({ To: to, Body: body, StatusCallback: `${origin}/api/crm/public/twilio/status` });
  if (env.TWILIO_MESSAGING_SERVICE_SID) form.set("MessagingServiceSid", env.TWILIO_MESSAGING_SERVICE_SID); else form.set("From", env.TWILIO_FROM);
  for (const m of mediaUrls) form.append("MediaUrl", m);
  try {
    const res = await fetch(`${env.TWILIO_API_BASE || "https://api.twilio.com"}/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST", body: form,
      headers: { Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`), "Content-Type": "application/x-www-form-urlencoded" },
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      const why = { 21610: "That number has replied STOP, so texts to it are blocked until they reply START.", 21211: "That isn't a valid phone number.",
        21614: "That number can't receive texts (likely a landline).", 30034: "Your Twilio number isn't approved for texting yet (A2P 10DLC registration)." }[d.code];
      return { ok: false, error: why || `Twilio didn't send it: ${d.message || res.status}` };
    }
    return { ok: true, sid: d.sid, status: d.status };
  } catch (e) { return { ok: false, error: "Couldn't reach Twilio. Try again." }; }
}

// Twilio signs every webhook: base64(HMAC-SHA1(auth token, full URL + each POST param name+value, sorted by name)).
export async function twilioVerify(request, env, params) {
  const sig = request.headers.get("X-Twilio-Signature") || "";
  if (!sig || !env.TWILIO_AUTH_TOKEN) return false;
  const data = request.url + [...params.keys()].sort().map((k) => k + params.get(k)).join("");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TWILIO_AUTH_TOKEN), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  const expected = btoa(String.fromCharCode(...mac));
  if (expected.length !== sig.length) return false;
  let diff = 0; for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
const twiml = () => new Response('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', { headers: { "Content-Type": "text/xml" } });

// Which job is this text about? 1) the job we last texted this number from, 2) an open job with this contact number,
// 3) the newest job for a customer with this number. Otherwise it waits in Texts → Not on a job.
async function jobForNumber(env, phone) {
  const n = last10(phone);
  if (n.length < 10) return 0;
  const D = env.CRM_DB;
  const lastOut = await D.prepare(`SELECT job_id FROM crm_messages WHERE channel = 'sms' AND job_id > 0 AND substr(replace(replace(replace(replace(to_addr,'+',''),'-',''),' ',''),'(',''), -10) = ? ORDER BY sent_at DESC LIMIT 1`).bind(n).first();
  if (lastOut) return lastOut.job_id;
  const digits = (col) => `substr(replace(replace(replace(replace(replace(ifnull(${col},''),'+',''),'-',''),' ',''),'(',''),')',''), -10)`;
  const byJob = await D.prepare(`SELECT j.id FROM crm_job_contacts x JOIN crm_jobs j ON j.id = x.job_id
     WHERE x.active = 1 AND j.active = 1 AND (${digits("x.mobile")} = ?1 OR ${digits("x.phone")} = ?1)
     ORDER BY j.status IN ('Quote','Work Order') DESC, j.updated_at DESC LIMIT 1`).bind(n).first();
  if (byJob) return byJob.id;
  const byCust = await D.prepare(`SELECT j.id FROM crm_customers c JOIN crm_jobs j ON j.customer_id = c.id
     WHERE j.active = 1 AND (${digits("c.mobile")} = ?1 OR ${digits("c.phone")} = ?1
       OR EXISTS (SELECT 1 FROM crm_customer_contacts cc WHERE cc.customer_id = c.id AND (${digits("cc.mobile")} = ?1 OR ${digits("cc.phone")} = ?1)))
     ORDER BY j.updated_at DESC LIMIT 1`).bind(n).first();
  return byCust ? byCust.id : 0;
}

async function twilioInbound(request, env, ctx) {
  const params = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, params))) return new Response("Forbidden", { status: 403 });
  const from = e164(params.get("From")) || params.get("From") || "";
  const body = String(params.get("Body") || "").slice(0, 5000);
  const sid = params.get("MessageSid") || params.get("SmsSid") || null;
  if (sid && (await env.CRM_DB.prepare("SELECT 1 FROM crm_messages WHERE ext_id = ?").bind(sid).first())) return twiml(); // Twilio retry
  const jobId = await jobForNumber(env, from);
  // Photos the customer texted: saved on the job (and shown in the diary).
  const names = [];
  const nMedia = Math.min(10, parseInt(params.get("NumMedia") || "0", 10) || 0);
  for (let i = 0; i < nMedia; i++) {
    const mUrl = params.get(`MediaUrl${i}`), type = params.get(`MediaContentType${i}`) || "application/octet-stream";
    if (!mUrl || !env.CRM_FILES) continue;
    try {
      const res = await fetch(mUrl, { headers: { Authorization: "Basic " + btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`) }, redirect: "follow" });
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/heic": "heic", "video/mp4": "mp4", "application/pdf": "pdf" }[type] || "bin";
      const name = `Text from ${from.slice(-4)} ${nyNowString().slice(0, 16).replace(/[: ]/g, "-")}${nMedia > 1 ? "-" + (i + 1) : ""}.${ext}`;
      const key = `${jobId ? "job-" + jobId : "texts"}/${Date.now()}-${i}-${safeName(name)}`;
      await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: type } });
      if (jobId) await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, 'Customer (text)')").bind(jobId, name, key, type, buf.byteLength).run();
      names.push(name);
    } catch (e) { console.log("twilio media", String(e)); }
  }
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, via, ext_id, status, unread, attachments, sent_at)
    VALUES (?, 'sms', 'in', ?, ?, ?, 'twilio', ?, 'received', 1, ?, ?)`).bind(jobId, params.get("To") || null, from, body, sid, names.length ? JSON.stringify(names) : null, utcNow()).run();
  if (jobId) await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
  ctx.waitUntil((async () => {
    const job = jobId ? await env.CRM_DB.prepare("SELECT j.job_no, j.site_address, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first() : null;
    if (jobId) await sm8DiaryNote(env, jobId, `Text from customer (${from}):\n${body}${names.length ? `\n[${names.length} photo${names.length > 1 ? "s" : ""}]` : ""}`);
    const to = (await getSetting(env, "sms_notify_email")) || COMPANY.email;
    const origin = new URL(request.url).origin;
    const title = job ? `Text from ${job.customer || from} · job #${job.job_no}` : `Text from ${from} (not matched to a job)`;
    const link = { href: job ? `${origin}/crm/#/job/${jobId}` : `${origin}/crm/#/texts?view=unmatched`, label: job ? "Open the job" : "Open Texts" };
    await sendMail(env, { to: [to], subject: title, html: mailHtml(title, [["From", from], ["Job", job ? `#${job.job_no} ${job.site_address || ""}` : "—"]], [body || "(photo)"], link),
      text: mailText(title, [["From", from]], [body || "(photo)"], link) });
  })().catch((e) => console.log("twilio notify", String(e))));
  return twiml();
}

async function twilioStatus(request, env) {
  const params = new URLSearchParams(await request.text());
  if (!(await twilioVerify(request, env, params))) return new Response("Forbidden", { status: 403 });
  const sid = params.get("MessageSid"), st = params.get("MessageStatus");
  if (sid && st) await env.CRM_DB.prepare("UPDATE crm_messages SET status = ? WHERE ext_id = ? AND status IS NOT ?").bind(st, sid, st).run();
  return new Response("", { status: 204 });
}

async function listTexts(env, url) {
  const view = url.searchParams.get("view") || "unread";
  const where = { unread: "m.unread = 1", unmatched: "m.job_id = 0", all: "m.via IN ('twilio','phone','servicem8')" }[view] || "m.unread = 1";
  let rows;
  try {
    rows = await env.CRM_DB.prepare(
      `SELECT m.id, m.job_id, m.direction, m.to_addr, m.from_addr, m.body, m.sent_at, m.status, m.unread, m.via, m.sent_by, m.attachments, j.job_no, j.site_address, c.name AS customer
       FROM crm_messages m LEFT JOIN crm_jobs j ON j.id = m.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
       WHERE m.channel = 'sms' AND ${where} ORDER BY m.sent_at DESC LIMIT 200`).all();
  } catch (e) { console.log("crm texts", String(e)); return json({ texts: [], sms_enabled: twilioOn(env), setup_pending: true }); }
  return json({ texts: rows.results, sms_enabled: twilioOn(env) });
}

async function moveText(request, env, user, id) {
  const b = await readJson(request);
  const m = await env.CRM_DB.prepare("SELECT * FROM crm_messages WHERE id = ?").bind(id).first();
  if (!m) return bad("Not found.", 404);
  if ("read" in b) await env.CRM_DB.prepare("UPDATE crm_messages SET unread = ? WHERE id = ?").bind(b.read ? 0 : 1, id).run();
  if (b.job_no) {
    const j = await env.CRM_DB.prepare("SELECT id FROM crm_jobs WHERE job_no = ? ORDER BY active DESC LIMIT 1").bind(intOrNull(String(b.job_no).replace(/\D/g, ""))).first();
    if (!j) return bad(`No job #${b.job_no}.`, 404);
    // Move this text and any other unmatched texts from the same number; their photos follow.
    const others = (await env.CRM_DB.prepare("SELECT id, attachments FROM crm_messages WHERE job_id = 0 AND channel = 'sms' AND from_addr = ?").bind(m.from_addr).all()).results;
    for (const o of [m, ...others.filter((x) => x.id !== m.id)]) {
      await env.CRM_DB.prepare("UPDATE crm_messages SET job_id = ? WHERE id = ?").bind(j.id, o.id).run();
      const files = o.attachments ? JSON.parse(o.attachments) : [];
      for (const name of files) {
        const list = await env.CRM_FILES.list({ prefix: "texts/" });
        const obj = list.objects.find((x) => x.key.endsWith(safeName(name)));
        if (obj) await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, 'Customer (text)')")
          .bind(j.id, name, obj.key, (obj.httpMetadata && obj.httpMetadata.contentType) || null, obj.size).run();
      }
    }
    await systemNote(env, j.id, user, `Text${others.length > 1 ? "s" : ""} from ${m.from_addr} moved to this job`);
    return json({ ok: true, job_id: j.id });
  }
  return json({ ok: true });
}

async function testText(request, env, user, url) {
  if (!twilioOn(env)) return bad("Twilio isn't connected yet. Add the Twilio secrets in Cloudflare first.", 400);
  const b = await readJson(request);
  const to = e164(b.to);
  if (!to) return bad("Enter your mobile number.");
  const r = await twilioSend(env, to, "Septic Specialists CRM: texting is working. Reply to this text to check replies come back.", url.origin);
  if (!r.ok) return bad(r.error, 502);
  await env.CRM_DB.prepare(`INSERT INTO crm_messages (job_id, channel, direction, to_addr, from_addr, body, sent_by, via, ext_id, status, sent_at) VALUES (0, 'sms', 'out', ?, ?, ?, ?, 'twilio', ?, ?, ?)`)
    .bind(to, env.TWILIO_FROM || null, "Test text from the CRM", user.name, r.sid, r.status || "queued", utcNow()).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ forms library */

const FORM_CATS = ["Permits", "Agreements", "Checklists", "Reports", "Other"];

async function listForms(env, url, user) {
  const all = url.searchParams.get("all") === "1" && isOffice(user);
  let rows = [];
  try { rows = (await env.CRM_DB.prepare(`SELECT id, name, category, pages, fields, active, updated_at FROM crm_forms ${all ? "" : "WHERE active = 1"} ORDER BY category, name`).all()).results; }
  catch (e) { console.log("crm forms", String(e)); }
  return json({ forms: rows.map((f) => ({ ...f, fields: f.fields ? JSON.parse(f.fields) : [] })), categories: FORM_CATS });
}

async function uploadForm(request, env, user) {
  let form;
  try { form = await request.formData(); } catch { return bad("Upload failed. Please try again."); }
  const f = form.get("file");
  const name = clean(form.get("name"), 160);
  if (!f || typeof f !== "object" || !f.size) return bad("Pick the PDF form to upload.");
  if (!name) return bad("Give the form a name.");
  if (f.size > 25 * 1024 * 1024) return bad("That file is over 25 MB.");
  const buf = await f.arrayBuffer();
  if (new TextDecoder().decode(new Uint8Array(buf.slice(0, 5))) !== "%PDF-") return bad("That isn't a PDF. (Photos are turned into a PDF in the app before upload.)");
  const key = `forms/${Date.now()}-${randomToken().slice(0, 8)}-${safeName(name)}.pdf`;
  await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: "application/pdf" } });
  const cat = FORM_CATS.includes(form.get("category")) ? form.get("category") : "Other";
  const r = await env.CRM_DB.prepare("INSERT INTO crm_forms (name, category, r2_key, pages, fields, created_by) VALUES (?, ?, ?, ?, '[]', ?)")
    .bind(name, cat, key, intOrNull(form.get("pages")), user.name).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

async function saveForm(request, env, id) {
  const b = await readJson(request);
  const f = await env.CRM_DB.prepare("SELECT id FROM crm_forms WHERE id = ?").bind(id).first();
  if (!f) return bad("Form not found.", 404);
  const v = {};
  if ("name" in b) { v.name = clean(b.name, 160); if (!v.name) return bad("Give the form a name."); }
  if ("category" in b) v.category = FORM_CATS.includes(b.category) ? b.category : "Other";
  if ("active" in b) v.active = b.active ? 1 : 0;
  if ("pages" in b) v.pages = intOrNull(b.pages);
  if ("fields" in b) {
    if (!Array.isArray(b.fields) || b.fields.length > 400) return bad("Too many fields.");
    const num = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x) * 100) / 100 : null);
    v.fields = JSON.stringify(b.fields.map((x) => ({
      id: clean(x.id, 40), kind: x.kind === "box" ? "box" : "acro", name: clean(x.name, 200), type: clean(x.type, 20),
      label: clean(x.label, 120), source: clean(x.source, 40), text: clean(x.text, 500),
      page: intOrNull(x.page), x: num(x.x), y: num(x.y), w: num(x.w), size: num(x.size),
    })));
  }
  const keys = Object.keys(v);
  if (keys.length) await env.CRM_DB.prepare(`UPDATE crm_forms SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...keys.map((k) => v[k]), id).run();
  return json({ ok: true });
}

async function formPdf(env, id) {
  const f = await env.CRM_DB.prepare("SELECT r2_key, name FROM crm_forms WHERE id = ?").bind(id).first();
  if (!f) return bad("Form not found.", 404);
  const obj = await env.CRM_FILES.get(f.r2_key);
  if (!obj) return bad("The form file is missing.", 404);
  return new Response(obj.body, { headers: { "Content-Type": "application/pdf", "Cache-Control": "private, max-age=300" } });
}

/* ------------------------------------------------------------------ property lookup (permits & site plans) */

// Who signs permit applications for the company (More → Permit applications).
const DEFAULT_AGENT = { name: "Aqua Breeze Plumbing and AC", phone: "904-999-0087", email: "info@septicspecialistsllc.com", submitted_by: "Aqua Breeze Plumbing and AC", title: "Contractor", address: "2615 Dawin Rd N, Jacksonville, FL 32207" };
// Florida Department of Revenue county numbers.
const FL_COUNTY = { 11: "Alachua", 12: "Baker", 13: "Bay", 14: "Bradford", 15: "Brevard", 16: "Broward", 17: "Calhoun", 18: "Charlotte", 19: "Citrus", 20: "Clay", 21: "Collier", 22: "Columbia",
  23: "Miami-Dade", 24: "DeSoto", 25: "Dixie", 26: "Duval", 27: "Escambia", 28: "Flagler", 29: "Franklin", 30: "Gadsden", 31: "Gilchrist", 32: "Glades", 33: "Gulf", 34: "Hamilton", 35: "Hardee",
  36: "Hendry", 37: "Hernando", 38: "Highlands", 39: "Hillsborough", 40: "Holmes", 41: "Indian River", 42: "Jackson", 43: "Jefferson", 44: "Lafayette", 45: "Lake", 46: "Lee", 47: "Leon",
  48: "Levy", 49: "Liberty", 50: "Madison", 51: "Manatee", 52: "Marion", 53: "Martin", 54: "Monroe", 55: "Nassau", 56: "Okaloosa", 57: "Okeechobee", 58: "Orange", 59: "Osceola",
  60: "Palm Beach", 61: "Pasco", 62: "Pinellas", 63: "Polk", 64: "Putnam", 65: "St. Johns", 66: "St. Lucie", 67: "Santa Rosa", 68: "Sarasota", 69: "Seminole", 70: "Sumter",
  71: "Suwannee", 72: "Taylor", 73: "Union", 74: "Volusia", 75: "Wakulla", 76: "Walton", 77: "Washington" };
const PARCELS_URL = "https://services9.arcgis.com/Gh9awoU677aKree0/arcgis/rest/services/Florida_Statewide_Cadastral/FeatureServer/0/query";
const STRUCTURES_URL = "https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0/query";
const GEOCODER_URL = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
const PARCEL_FIELDS = "CO_NO,PARCEL_ID,ALT_KEY,OWN_NAME,OWN_ADDR1,OWN_ADDR2,OWN_CITY,OWN_STATE,OWN_STATE_,OWN_ZIPCD,PHY_ADDR1,PHY_ADDR2,PHY_CITY,PHY_ZIPCD,S_LEGAL,TWN,RNG,SEC,LND_SQFOOT,ACT_YR_BLT,TOT_LVG_AR,DOR_UC,ASMNT_YR,NO_BULDNG";

async function getJsonT(u, ms = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(u, { signal: ctl.signal, headers: { Accept: "application/json" } }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
const sqlq = (v) => String(v).replace(/'/g, "''");
function ringCentroid(ring) { let x = 0, y = 0; for (const [a, b] of ring) { x += a; y += b; } return [x / ring.length, y / ring.length]; }
function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Biggest outer ring of an ArcGIS polygon (lon/lat).
const mainRing = (g) => (g && g.rings ? g.rings.slice().sort((a, b) => b.length - a.length)[0] : null);

export async function propertyLookup(env, url) {
  const address = clean(url.searchParams.get("address"), 200);
  if (!address) return bad("Enter the property address.");
  const parcelsUrl = env.GIS_PARCELS_URL || PARCELS_URL, structUrl = env.GIS_STRUCTURES_URL || STRUCTURES_URL, geoUrl = env.GEOCODER_URL || GEOCODER_URL;
  // 1) Where is it? (Census geocoder; puts the point on the street, which also tells us the road side of the lot)
  let point = null, matched = null, street = "";
  try {
    const g = await getJsonT(`${geoUrl}?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`, 7000);
    const m = g && g.result && g.result.addressMatches && g.result.addressMatches[0];
    if (m) {
      point = [m.coordinates.x, m.coordinates.y]; matched = m.matchedAddress;
      const c = m.addressComponents || {};
      street = [c.preDirection, c.preType, c.streetName, c.suffixType, c.suffixDirection].filter(Boolean).join(" ");
    }
  } catch (e) { console.log("geocode", String(e)); }
  if (!point) { // backup: Esri's public geocoder
    try {
      const g = await getJsonT(`${env.GEOCODER2_URL || "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates"}?${new URLSearchParams({ SingleLine: address, f: "json", outSR: "4326", maxLocations: "1", countryCode: "USA", outFields: "StAddr" })}`, 7000);
      const c = g && g.candidates && g.candidates[0];
      if (c && c.score >= 80) { point = [c.location.x, c.location.y]; matched = c.address; street = String((c.attributes && c.attributes.StAddr) || "").replace(/^\s*\d+[A-Z]?\s+/i, ""); }
    } catch (e) { console.log("geocode2", String(e)); }
  }
  // 2) Which parcel? First by the county's site address, then by the map point.
  const num = (address.match(/^\s*(\d+[A-Z]?)\b/i) || [])[1];
  const word = (address.replace(/^\s*\d+[A-Z]?\s+/i, "").replace(/^(N|S|E|W|NE|NW|SE|SW|North|South|East|West)\s+/i, "").match(/^[A-Za-z0-9']+/) || [])[0];
  const zip = (address.match(/\b(3[234]\d{3})\b/) || [])[1];
  const q = async (params) => { const r = await getJsonT(`${parcelsUrl}?${new URLSearchParams({ outFields: PARCEL_FIELDS, returnGeometry: "true", outSR: "4326", f: "json", ...params })}`, 15000); if (r && r.error) throw new Error("GIS: " + (r.error.message || "error")); return r; };
  // The map-point search uses the layer's spatial index and is fast; a text search on the site address
  // has to scan the whole state (millions of parcels), so it's only a last resort, kept to one ZIP code.
  let feats = [], lastErr = null;
  if (point) {
    try {
      feats = (await q({ geometry: `${point[0]},${point[1]}`, geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
        distance: "60", units: "esriSRUnit_Meter", where: "1=1", resultRecordCount: "40" })).features || [];
      if (num) { const exact = feats.filter((f) => String(f.attributes.PHY_ADDR1 || "").trim().startsWith(num + " ")); if (exact.length) feats = exact; }
    } catch (e) { lastErr = e; console.log("parcel point query", String(e)); }
  }
  if (!feats.length && num && word && (zip || matched)) {
    try {
      const z = zip || (String(matched).match(/\b(3[234]\d{3})\b/) || [])[1];
      if (z) {
        const where = `PHY_ZIPCD = ${+z} AND PHY_ADDR1 LIKE '${sqlq(num)} ${sqlq(word.toUpperCase())}%'`;
        feats = (await q({ where, resultRecordCount: "25" })).features || [];
      }
    } catch (e) { lastErr = e; console.log("parcel text query", String(e)); }
  }
  if (!feats.length && lastErr) return bad(String(lastErr).includes("Abort") ? "The state's parcel map is slow right now. Try Look up again in a minute." : "The state's parcel map didn't answer. Try again in a minute.", 502);
  feats = feats.filter((f) => mainRing(f.geometry));
  if (!feats.length) return bad(`Couldn't find a parcel for "${address}". Check the house number and street, or add the ZIP code.`, 404);
  // Several matches (same address in two counties, or a split lot): take the one nearest the map point.
  if (feats.length > 1 && point) {
    const d = (f) => { const [cx, cy] = ringCentroid(mainRing(f.geometry)); return (cx - point[0]) ** 2 + (cy - point[1]) ** 2; };
    feats.sort((a, b) => (inRing(point, mainRing(b.geometry)) - inRing(point, mainRing(a.geometry))) || d(a) - d(b));
  }
  const f = feats[0], a = f.attributes, ring = mainRing(f.geometry).map(([x, y]) => [Math.round(x * 1e7) / 1e7, Math.round(y * 1e7) / 1e7]);
  // 3) Buildings already on the lot (FEMA USA Structures).
  let buildings = [], buildingsFailed = false;
  try {
    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
    const env4326 = `${Math.min(...xs)},${Math.min(...ys)},${Math.max(...xs)},${Math.max(...ys)}`;
    const b = await getJsonT(`${structUrl}?${new URLSearchParams({ geometry: env4326, geometryType: "esriGeometryEnvelope", inSR: "4326", spatialRel: "esriSpatialRelIntersects",
      outFields: "OCC_CLS,PRIM_OCC,SQFEET", returnGeometry: "true", outSR: "4326", geometryPrecision: "7", f: "json", resultRecordCount: "50" })}`, 15000);
    if (b && b.error) throw new Error("GIS: " + (b.error.message || "error"));
    buildings = (b.features || []).map((x) => ({ ring: mainRing(x.geometry), use: x.attributes.PRIM_OCC || x.attributes.OCC_CLS || "", sqft: x.attributes.SQFEET || null }))
      .filter((x) => x.ring && inRing(ringCentroid(x.ring), ring));
  } catch (e) { buildingsFailed = true; console.log("structures", String(e)); }
  const ownerCityLine = [a.OWN_CITY, [String(a.OWN_STATE_ || "").trim() || (a.OWN_STATE || "").slice(0, 2), a.OWN_ZIPCD].filter(Boolean).join(" ")].filter((x) => String(x).trim()).join(", ");
  const siteCityLine = [a.PHY_CITY, ["FL", a.PHY_ZIPCD].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const parcel = {
    source: "Florida Statewide Cadastral (FL Dept. of Revenue / county property appraiser)", tax_year: a.ASMNT_YR || null,
    county: FL_COUNTY[a.CO_NO] || "", parcel_id: String(a.PARCEL_ID || "").trim(), alt_key: String(a.ALT_KEY || "").trim(),
    owner: String(a.OWN_NAME || "").trim(),
    owner_street: [a.OWN_ADDR1, a.OWN_ADDR2].map((x) => String(x || "").trim()).filter(Boolean).join(", "), owner_city: String(a.OWN_CITY || "").trim(),
    owner_state: String(a.OWN_STATE_ || "").trim() || String(a.OWN_STATE || "").trim().slice(0, 2), owner_zip: a.OWN_ZIPCD ? String(a.OWN_ZIPCD) : "",
    owner_address: [[a.OWN_ADDR1, a.OWN_ADDR2].map((x) => String(x || "").trim()).filter(Boolean).join(", "), ownerCityLine].filter(Boolean).join(", "),
    site_street: String(a.PHY_ADDR1 || "").trim(), site_city: String(a.PHY_CITY || "").trim(), site_zip: a.PHY_ZIPCD ? String(a.PHY_ZIPCD) : "",
    site_address: [String(a.PHY_ADDR1 || "").trim(), siteCityLine].filter(Boolean).join(", "),
    legal: String(a.S_LEGAL || "").replace(/\s+/g, " ").trim(),
    section: String(a.SEC || "").trim(), township: String(a.TWN || "").trim(), range: String(a.RNG || "").trim(),
    lot_sqft: a.LND_SQFOOT || null, year_built: a.ACT_YR_BLT || null, living_sqft: a.TOT_LVG_AR || null, use_code: a.DOR_UC || null,
  };
  // The state roll is yearly; where the county publishes its own current records, take the owner from there.
  const live = await liveOwner(env, a.CO_NO, parcel.parcel_id, ring).catch((e) => { console.log("live owner", String(e)); return null; });
  if (live && live.owner) {
    parcel.owner_roll = parcel.owner;
    parcel.owner = live.owner;
    if (live.street || live.city) {
      parcel.owner_street = live.street; parcel.owner_city = live.city; parcel.owner_state = live.state; parcel.owner_zip = live.zip;
      parcel.owner_address = [live.street, [live.city, [live.state, live.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ");
    }
    parcel.owner_source = live.source;
    if (live.legal_lines && live.legal_lines.length) Object.assign(parcel, legalParts(live.legal_lines), { legal: live.legal_lines.join(" ") });
    if (live.bedrooms) parcel.bedrooms = live.bedrooms;
    if (live.baths) parcel.baths = live.baths;
    if (live.heated_sqft) parcel.heated_sqft = live.heated_sqft;
    if (live.card_url) parcel.card_url = live.card_url;
  }
  return json({ ok: true, address, matched, street, point, parcel, ring, buildings, buildings_failed: buildingsFailed, others: feats.length - 1 });
}

async function saveParcel(request, env, user, jobId) {
  const b = await readJson(request);
  if (!b || !b.parcel || !Array.isArray(b.ring) || b.ring.length < 3) return bad("Look up the property first.");
  const data = JSON.stringify({ parcel: b.parcel, ring: b.ring, buildings: Array.isArray(b.buildings) ? b.buildings.slice(0, 20) : [], point: b.point || null, street: clean(b.street, 120), matched: clean(b.matched, 200) });
  if (data.length > 400000) return bad("That property outline is too detailed to save.");
  const plan = b.plan ? JSON.stringify(b.plan).slice(0, 4000) : null;
  await env.CRM_DB.prepare(`INSERT INTO crm_parcels (job_id, address, data, plan) VALUES (?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET address = excluded.address, data = excluded.data, plan = excluded.plan, updated_at = datetime('now')`).bind(jobId, clean(b.address, 200), data, plan).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ as-built site plan */
// Installers and techs booked on the job (and the office) redraw the permit site plan as it was really
// installed. Same lot outline and items as the permit plan; saved separately, plus a PDF on the job and the permit.
async function getAsBuilt(env, user, jobId) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const job = await env.CRM_DB.prepare("SELECT id, job_no, site_address, permit_id FROM crm_jobs WHERE id = ?").bind(jobId).first();
  if (!job) return bad("Job not found.", 404);
  const pr = await env.CRM_DB.prepare("SELECT address, data, plan, asbuilt, asbuilt_at, asbuilt_by FROM crm_parcels WHERE job_id = ?").bind(jobId).first();
  const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
  return json({ job, parcel: pr ? { address: pr.address, ...parse(pr.data) } : null, permit_plan: pr ? parse(pr.plan) : null,
    asbuilt: pr ? parse(pr.asbuilt) : null, asbuilt_at: pr ? pr.asbuilt_at : null, asbuilt_by: pr ? pr.asbuilt_by : null });
}

// No permit site plan on the job yet: look the property up so the as-built has a lot to draw on.
async function asBuiltLookup(request, env, user, jobId, url) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  const b = (await readJson(request)) || {};
  const address = clean(b.address, 200);
  if (!address) return bad("Type the property address.");
  const res = await propertyLookup(env, new URL(`${url.origin}/x?address=${encodeURIComponent(address)}`));
  if (!res.ok) return res;
  const r = await res.json();
  const data = JSON.stringify({ parcel: r.parcel, ring: r.ring, buildings: Array.isArray(r.buildings) ? r.buildings.slice(0, 20) : [], buildings_failed: !!r.buildings_failed, point: r.point || null, street: clean(r.street, 120), matched: clean(r.matched, 200) });
  if (data.length > 400000) return bad("That property outline is too detailed to save.");
  // Keep any permit site plan that is already there; only fill in the property if there's none.
  await env.CRM_DB.prepare(`INSERT INTO crm_parcels (job_id, address, data) VALUES (?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET address = excluded.address, data = excluded.data, updated_at = datetime('now') WHERE crm_parcels.plan IS NULL`).bind(jobId, address, data).run();
  return getAsBuilt(env, user, jobId);
}

async function saveAsBuilt(request, env, user, jobId) {
  if (!(await canSeeJob(env, user, jobId))) return bad("That job isn't on your schedule.", 403);
  let form; try { form = await request.formData(); } catch { return bad("That didn't come through. Try again."); }
  let plan; try { plan = JSON.parse(String(form.get("plan") || "")); } catch { return bad("The as-built drawing didn't come through."); }
  const planText = JSON.stringify(plan);
  if (planText.length > 60000) return bad("That drawing is too detailed to save.");
  const pr = await env.CRM_DB.prepare("SELECT job_id FROM crm_parcels WHERE job_id = ?").bind(jobId).first();
  if (!pr) return bad("Look up the property first.");
  await env.CRM_DB.prepare("UPDATE crm_parcels SET asbuilt = ?, asbuilt_at = datetime('now'), asbuilt_by = ?, updated_at = datetime('now') WHERE job_id = ?").bind(planText, user.name, jobId).run();
  // The PDF: on the job's files, and in the permit's documents under As-Built Site Plan.
  const pdf = form.get("file");
  const saved = { job_file: null, permit_doc: null };
  if (pdf && typeof pdf === "object" && pdf.size) {
    if (pdf.size > MAX_FILE) return bad("The PDF is over 50 MB.");
    const job = await env.CRM_DB.prepare("SELECT job_no, permit_id FROM crm_jobs WHERE id = ?").bind(jobId).first();
    const name = safeName(`As-built site plan job ${job.job_no || jobId} ${nyNowString().slice(0, 10)}.pdf`);
    const buf = await pdf.arrayBuffer();
    if (env.CRM_FILES) {
      const key = `job-${jobId}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
      await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: "application/pdf" } });
      const r = await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)").bind(jobId, name, key, "application/pdf", buf.byteLength, user.name).run();
      saved.job_file = r.meta.last_row_id;
    }
    if (job.permit_id && env.DOCS) {
      try {
        const key = `permit-${job.permit_id}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
        await env.DOCS.put(key, buf, { httpMetadata: { contentType: "application/pdf" } });
        const r = await env.DB.prepare("INSERT INTO documents (permit_id, category, name, r2_key, mime, size, uploaded_by) VALUES (?, 'asbuilt', ?, ?, 'application/pdf', ?, ?)")
          .bind(job.permit_id, name, key, buf.byteLength, user.name).run();
        await env.DB.prepare("INSERT INTO notes (permit_id, author, body, kind) VALUES (?, ?, ?, 'system')").bind(job.permit_id, user.name, `As-built site plan saved: ${name}`).run().catch(() => {});
        await env.DB.prepare("UPDATE permits SET updated_at = datetime('now') WHERE id = ?").bind(job.permit_id).run();
        saved.permit_doc = r.meta.last_row_id;
      } catch (e) { console.log("as-built to permit", String(e)); }
    }
  }
  await systemNote(env, jobId, user, `As-built site plan saved${saved.permit_doc ? " (also on the permit)" : ""}`);
  return json({ ok: true, ...saved });
}

/* ------------------------------------------------------------------ suggestions (team portal) */

const SUGGEST_AREAS = ["CRM", "Permits", "Inventory", "Portal", "Phone app", "Other"];
const SUGGEST_STATUS = ["New", "Planned", "Done", "Not now"];
const SUGGEST_TYPES = /^(image\/|application\/pdf$|application\/msword$|application\/vnd\.openxmlformats-officedocument\.|application\/vnd\.ms-excel$|text\/plain$|text\/csv$|video\/)/;

async function sendSuggestion(request, env, user) {
  let fd; try { fd = await request.formData(); } catch { return bad("Couldn't read that suggestion."); }
  const body = clean(fd.get("body"), 4000), area = SUGGEST_AREAS.includes(fd.get("area")) ? fd.get("area") : "Other";
  if (!body || body.length < 3) return bad("Write your suggestion first.");
  const files = fd.getAll("file").filter((f) => f && typeof f === "object" && f.size);
  if (files.length > 6) return bad("Attach up to 6 files.");
  let total = 0;
  for (const f of files) {
    total += f.size;
    if (f.size > 20 * 1024 * 1024) return bad(`${f.name} is over 20 MB.`);
    if (!SUGGEST_TYPES.test(f.type || "") && !/\.(jpe?g|png|heic|heif|webp|gif|pdf|docx?|xlsx?|txt|csv|mov|mp4)$/i.test(f.name || "")) return bad(`${f.name}: attach a photo, PDF or document.`);
  }
  if (total > 40 * 1024 * 1024) return bad("Those files are over 40 MB together.");
  const stamp = Date.now(), saved = [], attachments = [];
  for (const [i, f] of files.entries()) {
    const name = clean(f.name, 120).replace(/[\\/:*?"<>|]+/g, "-") || `file-${i + 1}`;
    const key = `suggestions/${stamp}-${user.id}-${i}-${name}`;
    const buf = await f.arrayBuffer();
    await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: f.type || "application/octet-stream" } });
    saved.push({ key, name, type: f.type || "", size: f.size });
    if (buf.byteLength <= 8 * 1024 * 1024 && attachments.reduce((a, x) => a + x.size, 0) + buf.byteLength <= 25 * 1024 * 1024) attachments.push({ filename: name, content: b64(buf), size: buf.byteLength });
  }
  const r = await env.CRM_DB.prepare("INSERT INTO crm_suggestions (user_id, user_name, user_email, area, body, files) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(user.id || null, user.name || "", user.email || "", area, body, JSON.stringify(saved)).run();
  // Let the office know (best effort).
  try {
    const to = (env.LEAD_EMAIL_TO || COMPANY.email).split(",").map((x) => x.trim()).filter(Boolean);
    const text = `${user.name} sent a suggestion for ${area}:\n\n${body}\n\n${saved.length ? `Files: ${saved.map((f) => f.name).join(", ")}\n\n` : ""}See all suggestions: https://septicspecialistsllc.com/portal/#/suggestions`;
    await sendMail(env, { to, replyTo: validEmail(user.email) ? user.email : COMPANY.email, subject: `Suggestion (${area}) from ${user.name}`,
      html: `<p><b>${esc(user.name)}</b> sent a suggestion for <b>${esc(area)}</b>:</p><p style="white-space:pre-wrap">${esc(body)}</p>${saved.length ? `<p>Files: ${saved.map((f) => esc(f.name)).join(", ")}</p>` : ""}<p><a href="https://septicspecialistsllc.com/portal/#/suggestions">See all suggestions</a></p>`,
      text, attachments: attachments.map(({ filename, content }) => ({ filename, content })) });
  } catch (e) { console.log("suggestion email", String(e)); }
  return json({ ok: true, id: r.meta.last_row_id });
}

async function listSuggestions(env, user) {
  const admin = isAdmin(user);
  const rows = (await env.CRM_DB.prepare(`SELECT id, user_name, area, body, files, status, reply, created_at FROM crm_suggestions
    ${admin ? "" : "WHERE user_id = ?"} ORDER BY id DESC LIMIT 300`).bind(...(admin ? [] : [user.id])).all()).results;
  return json({ admin, areas: SUGGEST_AREAS, statuses: SUGGEST_STATUS,
    items: rows.map((r) => ({ ...r, files: (JSON.parse(r.files || "[]")).map((f, i) => ({ i, name: f.name, type: f.type, size: f.size })) })) });
}

async function updateSuggestion(request, env, id) {
  const b = await readJson(request); if (!b) return bad("Nothing to change.");
  const sets = [], vals = [];
  if (b.status !== undefined) { if (!SUGGEST_STATUS.includes(b.status)) return bad("Unknown status."); sets.push("status = ?"); vals.push(b.status); }
  if (b.reply !== undefined) { sets.push("reply = ?"); vals.push(clean(b.reply, 2000) || null); }
  if (!sets.length) return bad("Nothing to change.");
  await env.CRM_DB.prepare(`UPDATE crm_suggestions SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...vals, id).run();
  return json({ ok: true });
}

async function suggestionFile(env, user, id, i) {
  const r = await env.CRM_DB.prepare("SELECT user_id, files FROM crm_suggestions WHERE id = ?").bind(id).first();
  if (!r || (!isAdmin(user) && r.user_id !== user.id)) return bad("Not found.", 404);
  const f = JSON.parse(r.files || "[]")[i]; if (!f) return bad("Not found.", 404);
  const obj = await env.CRM_FILES.get(f.key); if (!obj) return bad("That file is gone.", 404);
  return new Response(obj.body, { headers: { "Content-Type": f.type || "application/octet-stream", "Content-Disposition": `inline; filename="${f.name.replace(/"/g, "")}"`, "Cache-Control": "private, max-age=300" } });
}

// County property appraiser layers that are kept current (the statewide roll is updated once a year).
const LIVE_OWNER = {
  26: { // Duval: City of Jacksonville / Duval County Property Appraiser
    url: "https://maps.coj.net/coj/rest/services/CityBiz/Parcels/MapServer/0/query", source: "Duval County Property Appraiser (current record)",
    idWhere: (id) => { const re = String(id).replace(/[^0-9]/g, ""); return re ? `RE = '${re}' OR RE = '${re.slice(0, 6)} ${re.slice(6)}'` : null; },
    map: (x) => ({ owner: [x.LNAMEOWNER, x.LNAME2].map((v) => String(v || "").trim()).filter(Boolean).join(" & "),
      street: [x.MAILADDR1, x.MAILADDR2, x.MAILADDR3].map((v) => String(v || "").trim()).filter(Boolean).join(", "),
      city: String(x.MAILCITY || "").trim(), state: String(x.MAILSTATE || "").trim(), zip: String(x.MAILZIP || "").trim().replace(/^(\d{5})(\d{4})$/, "$1-$2"),
      legal_lines: [x.LEGAL1, x.LEGAL2, x.LEGAL3, x.LEGAL4, x.LEGAL5].map((v) => String(v || "").replace(/\s+/g, " ").trim()).filter(Boolean) }),
    // The property appraiser's record card lists the bedrooms (the GIS layer doesn't).
    card: (re) => `https://paopropertysearch.coj.net/Basic/Detail.aspx?RE=${encodeURIComponent(String(re).replace(/[^0-9]/g, ""))}`,
  },
};
async function liveOwner(env, coNo, parcelId, ring) {
  const cfg = LIVE_OWNER[coNo]; if (!cfg) return null;
  const url = (env.LIVE_OWNER_URL && coNo === 26) ? env.LIVE_OWNER_URL : cfg.url;
  const ask = async (params) => {
    const r = await getJsonT(`${url}?${new URLSearchParams({ outFields: "*", returnGeometry: "false", f: "json", ...params })}`, 8000);
    if (r && r.error) throw new Error("county GIS: " + (r.error.message || "error"));
    return (r && r.features) || [];
  };
  // A point inside the lot (the outline's center, or a point just inside its first corner).
  let pt = ringCentroid(ring);
  if (!inRing(pt, ring)) { const c = ringCentroid(ring); pt = [ring[0][0] + (c[0] - ring[0][0]) * 0.1, ring[0][1] + (c[1] - ring[0][1]) * 0.1]; }
  let feats = [];
  try { feats = await ask({ geometry: `${pt[0]},${pt[1]}`, geometryType: "esriGeometryPoint", inSR: "4326", spatialRel: "esriSpatialRelIntersects", where: "1=1" }); }
  catch (e) { console.log("live owner point", String(e)); }
  const w = cfg.idWhere(parcelId);
  if (!feats.length && w) feats = await ask({ where: w });
  if (!feats.length) return null;
  const want = String(parcelId).replace(/[^0-9]/g, "");
  const f = feats.find((x) => String(x.attributes.RE || "").replace(/[^0-9]/g, "") === want) || feats[0];
  console.log("live owner fields", Object.keys(f.attributes).join(","));
  const out = { ...cfg.map(f.attributes), source: cfg.source };
  if (cfg.card) Object.assign(out, await recordCard(env.RECORD_CARD_URL ? env.RECORD_CARD_URL + "?RE=" + String(f.attributes.RE || parcelId).replace(/[^0-9]/g, "") : cfg.card(f.attributes.RE || parcelId)).catch((e) => { console.log("record card", String(e)); return {}; }));
  return out;
}

/* ------------------------------------------------------------------ truck receipts (sand pit / dump station) */

const RECEIPT_DEFAULTS = { materials: ["Sand", "Fill dirt", "Topsoil", "Limerock", "Gravel", "Clay", "Mulch"], trucks: [] };
async function receiptOptions(env) {
  const raw = await getSetting(env, "receipt_opts");
  let o = {}; try { o = raw ? JSON.parse(raw) : {}; } catch {}
  return { materials: Array.isArray(o.materials) && o.materials.length ? o.materials : RECEIPT_DEFAULTS.materials, trucks: Array.isArray(o.trucks) ? o.trucks : [] };
}
async function saveReceiptOptions(request, env) {
  const b = await readJson(request);
  const list = (x) => [...new Set((Array.isArray(x) ? x : String(x || "").split(/\n|,/)).map((v) => clean(v, 60)).filter(Boolean))].slice(0, 60);
  const o = { materials: list(b.materials), trucks: list(b.trucks) };
  if (!o.materials.length) o.materials = RECEIPT_DEFAULTS.materials;
  await setSetting(env, "receipt_opts", JSON.stringify(o));
  return json({ ok: true, ...o });
}
async function listSuppliers(env, url) {
  const all = url.searchParams.get("all") === "1";
  const rows = (await env.CRM_DB.prepare(`SELECT * FROM crm_suppliers ${all ? "" : "WHERE active = 1"} ORDER BY kind, name`).all()).results;
  return json({ suppliers: rows });
}
async function saveSupplier(request, env, id) {
  const b = await readJson(request); if (!b) return bad("Nothing to save.");
  const v = { name: clean(b.name, 120), kind: b.kind === "dump" ? "dump" : "pit", email: clean(b.email, 300), phone: clean(b.phone, 40), address: clean(b.address, 200), notes: clean(b.notes, 1000), active: b.active === false || b.active === 0 ? 0 : 1 };
  if (!v.name) return bad("Give the supplier a name.");
  const emails = v.email ? v.email.split(/[,;\s]+/).filter(Boolean) : [];
  if (emails.some((e) => !validEmail(e))) return bad("That email address doesn't look right.");
  v.email = emails.join(", ") || null;
  if (id) await env.CRM_DB.prepare("UPDATE crm_suppliers SET name=?, kind=?, email=?, phone=?, address=?, notes=?, active=? WHERE id=?").bind(v.name, v.kind, v.email, v.phone || null, v.address || null, v.notes || null, v.active, id).run();
  else id = (await env.CRM_DB.prepare("INSERT INTO crm_suppliers (name, kind, email, phone, address, notes, active) VALUES (?,?,?,?,?,?,?)").bind(v.name, v.kind, v.email, v.phone || null, v.address || null, v.notes || null, v.active).run()).meta.last_row_id;
  return json({ ok: true, id });
}
async function driverSetup(env, user) {
  const [opts, sup, last] = await Promise.all([
    receiptOptions(env),
    env.CRM_DB.prepare("SELECT id, name, kind, email, phone, address FROM crm_suppliers WHERE active = 1 ORDER BY name").all(),
    env.CRM_DB.prepare("SELECT truck, supplier_id, material FROM crm_receipts WHERE user_id = ? ORDER BY id DESC LIMIT 1").bind(user.id).first(),
  ]);
  return json({ me: { name: user.name, role: user.role }, office: isOffice(user), ...opts, suppliers: sup.results, last: last || null });
}
// Jobs a driver can pick: today's and upcoming bookings first, then open work orders; or a search.
async function driverJobs(env, url) {
  const q = clean(url.searchParams.get("q"), 100).replace(/^#/, "");
  const sel = `SELECT j.id, j.job_no, j.status, j.site_address, c.name AS customer,
    (SELECT MIN(start_at) FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= ?) AS next_visit
    FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id`;
  const today = nyNowString().slice(0, 10) + " 00:00:00";
  let rows;
  if (q) {
    const isNo = /^\d+$/.test(q);
    rows = (await env.CRM_DB.prepare(`${sel} WHERE j.active = 1 AND (${isNo ? "j.job_no = ? OR " : ""}j.site_address LIKE ? OR c.name LIKE ?) ORDER BY ${isNo ? "(j.job_no = ?) DESC, " : ""}j.job_no DESC LIMIT 25`)
      .bind(today, ...(isNo ? [+q] : []), `%${q}%`, `%${q}%`, ...(isNo ? [+q] : [])).all()).results;
  } else {
    rows = (await env.CRM_DB.prepare(`${sel} WHERE j.active = 1 AND j.status IN ('Work Order','Quote')
      ORDER BY CASE WHEN next_visit IS NULL THEN 1 ELSE 0 END, next_visit, j.job_no DESC LIMIT 40`).bind(today).all()).results;
  }
  return json({ jobs: rows });
}
const mdY = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : String(d || ""); };
const streetOnly = (a) => String(a || "").split(",")[0].trim();
async function listReceipts(env, user, url) {
  const jobId = intOrNull(url.searchParams.get("job_id"));
  const mine = !isOffice(user) || url.searchParams.get("mine") === "1";
  const where = [], bind = [];
  if (jobId) { where.push("(r.job_id = ? OR (',' || trim(r.job_ids, '[]') || ',') LIKE ?)"); bind.push(jobId, `%,${jobId},%`); }
  if (mine) { where.push("r.user_id = ?"); bind.push(user.id); }
  const rows = (await env.CRM_DB.prepare(`SELECT r.*, j.job_no FROM crm_receipts r LEFT JOIN crm_jobs j ON j.id = r.job_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY r.id DESC LIMIT 60`).bind(...bind).all()).results;
  return json({ receipts: rows });
}
async function createReceipt(request, env, user) {
  const b = await readJson(request); if (!b) return bad("Nothing to save.");
  const kind = ["pit", "dump", "pump"].includes(b.kind) ? b.kind : null;
  if (kind !== "pit") return bad("Only sand pit receipts are set up so far.");
  const jobId = intOrNull(b.job_id);
  const job = jobId && (await env.CRM_DB.prepare("SELECT j.id, j.job_no, j.site_address, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ?").bind(jobId).first());
  if (!job) return bad("Pick the job first.");
  const sup = intOrNull(b.supplier_id) && (await env.CRM_DB.prepare("SELECT id, name, kind FROM crm_suppliers WHERE id = ?").bind(+b.supplier_id).first());
  if (!sup) return bad("Pick the sand pit.");
  const num = (x) => { const n = parseFloat(x); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
  const loads = num(b.loads);
  if (!loads) return bad("How many loads?");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? b.date : nyNowString().slice(0, 10);
  const truck = clean(b.truck, 30);
  if (!truck) return bad("Enter the truck number.");
  const opts = await receiptOptions(env);
  const material = clean(b.material, 60) || "Sand";
  // Receipt no. = job number - how many receipts this job has had (1418-1, 1418-2, …).
  const n = (await env.CRM_DB.prepare("SELECT COUNT(*) AS n FROM crm_receipts WHERE job_id = ? AND kind = 'pit'").bind(job.id).first()).n + 1;
  const receiptNo = `${job.job_no}-R${n}`; // R, so it can't be mistaken for work order 1210-1
  const r = await env.CRM_DB.prepare(`INSERT INTO crm_receipts (kind, receipt_no, job_id, job_ids, supplier_id, supplier_name, receipt_date, truck, driver_name, user_id, customer, job_site, material, loads, cu_yds, tons, hours, equipment, received_by, notes)
    VALUES ('pit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(receiptNo, job.id, JSON.stringify([job.id]), sup.id, sup.name, date, truck, clean(b.driver_name, 80) || user.name, user.id,
      clean(b.customer, 120) || job.customer || "", clean(b.job_site, 160) || streetOnly(job.site_address), material, loads,
      num(b.cu_yds), num(b.tons), num(b.hours), clean(b.equipment, 80) || null, clean(b.received_by, 80) || null, clean(b.notes, 500) || null).run();
  // Remember new trucks and materials for the drop-downs.
  if (!opts.trucks.includes(truck) || !opts.materials.includes(material)) {
    await setSetting(env, "receipt_opts", JSON.stringify({ materials: opts.materials.includes(material) ? opts.materials : [...opts.materials, material], trucks: opts.trucks.includes(truck) ? opts.trucks : [...opts.trucks, truck].slice(-40) }));
  }
  const rec = await env.CRM_DB.prepare("SELECT r.*, j.job_no FROM crm_receipts r LEFT JOIN crm_jobs j ON j.id = r.job_id WHERE r.id = ?").bind(r.meta.last_row_id).first();
  // More loads delivered than are on the invoice? Add the extra as a new line.
  let extra = null;
  try { extra = await addExtraSandLine(env, user, job.id, rec); } catch (e) { console.log("extra sand line", String(e)); }
  // Last load delivered: the dump truck's work order closes by itself. It can be reopened if they need more.
  let closed = [];
  try { const st = (await sandStatus(env, [job.id]))[job.id]; if (st.needed > 0 && st.remaining <= 0) closed = await closeByType(env, user, job.id, "sand", "All loads delivered"); } catch (e) { console.log("sand work order", String(e)); }
  return json({ ok: true, receipt: rec, extra, closed });
}
// The filled receipt PDF (made on the phone): kept on the job card and emailed to the pit.
async function receiptPdf(request, env, user, id) {
  const rec = await env.CRM_DB.prepare("SELECT * FROM crm_receipts WHERE id = ?").bind(id).first();
  if (!rec || (!isOffice(user) && rec.user_id !== user.id)) return bad("Not found.", 404);
  // Two ways in: JSON with the PDF as base64 (the phone app sends this — its web view can't post files reliably),
  // or a multipart form with a "file" field (older pages).
  let buf, wantEmail;
  if ((request.headers.get("Content-Type") || "").includes("application/json")) {
    let body; try { body = await request.json(); } catch { return bad("That receipt didn't come through. Try again."); }
    const b64 = String(body.pdf_b64 || "").replace(/^data:[^,]*,/, "");
    if (!b64) return bad("The receipt PDF is missing.");
    if (b64.length > 14 * 1024 * 1024) return bad("That receipt is too big.");
    try { buf = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer; } catch { return bad("That receipt didn't come through. Try again."); }
    wantEmail = body.email === "1" || body.email === true;
  } else {
    let form; try { form = await request.formData(); } catch { return bad("That receipt didn't come through. Try again."); }
    const f = form.get("file");
    if (!f || typeof f !== "object" || !f.size) return bad("The receipt PDF is missing.");
    if (f.size > 10 * 1024 * 1024) return bad("That receipt is too big.");
    buf = await f.arrayBuffer();
    wantEmail = form.get("email") === "1";
  }
  if (!buf.byteLength) return bad("The receipt PDF is missing.");
  const label = rec.kind === "pit" ? "Pit receipt" : rec.kind === "dump" ? "Dump receipt" : "Pump-out receipt";
  const name = safeName(`${label} ${rec.receipt_no}.pdf`);
  const out = { ok: true };
  if (!rec.file_id) {
    const key = `job-${rec.job_id}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: "application/pdf" } });
    const fr = await env.CRM_DB.prepare("INSERT INTO crm_files (job_id, name, r2_key, mime, size, uploaded_by) VALUES (?, ?, ?, 'application/pdf', ?, ?)").bind(rec.job_id, name, key, buf.byteLength, user.name).run();
    await env.CRM_DB.prepare("UPDATE crm_receipts SET file_id = ? WHERE id = ?").bind(fr.meta.last_row_id, id).run();
    const note = `${label} ${rec.receipt_no}: ${rec.loads} load${rec.loads === 1 ? "" : "s"} of ${rec.material || "material"} from ${rec.supplier_name || "the pit"} · truck ${rec.truck || "?"} · ${rec.driver_name || user.name}`;
    const nr = await env.CRM_DB.prepare("INSERT INTO crm_notes (job_id, body, author) VALUES (?, ?, ?)").bind(rec.job_id, note, user.name).run();
    await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(rec.job_id).run();
    try {
      const job = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_jobs WHERE id = ?").bind(rec.job_id).first();
      if (job && job.sm8_uuid) { const p = await pushSM8(env, "POST", "note.json", { related_object: "job", related_object_uuid: job.sm8_uuid, note: `${note}\n— ${user.name} (CRM)` }); if (p.uuid) await env.CRM_DB.prepare("UPDATE crm_notes SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, nr.meta.last_row_id).run(); }
    } catch (e) { console.log("receipt sm8 note", String(e)); }
    out.file_id = fr.meta.last_row_id;
  }
  if (wantEmail) {
    const sup = rec.supplier_id && (await env.CRM_DB.prepare("SELECT name, email FROM crm_suppliers WHERE id = ?").bind(rec.supplier_id).first());
    const to = sup && sup.email ? sup.email.split(/[,;\s]+/).filter(validEmail) : [];
    if (!to.length) out.email = `No email saved for ${rec.supplier_name || "this supplier"} — add one under More → Suppliers.`;
    else {
      const rows = [["Receipt no.", rec.receipt_no], ["Date", mdY(rec.receipt_date)], ["Truck #", rec.truck], ["Driver", rec.driver_name], ["Job no.", (await env.CRM_DB.prepare("SELECT job_no FROM crm_jobs WHERE id = ?").bind(rec.job_id).first() || {}).job_no], ["Customer", rec.customer], ["Material", rec.material], ["Job site", rec.job_site], ["Loads", rec.loads]];
      try {
        await sendMail(env, { to, replyTo: COMPANY.email, subject: `${label} ${rec.receipt_no} – ${COMPANY.name}`,
          html: mailHtml(`${label} ${rec.receipt_no}`, rows, [`Attached is our ${label.toLowerCase()} for ${mdY(rec.receipt_date)}.`, `Questions: ${COMPANY.phone} · ${COMPANY.email}`]),
          text: mailText(`${label} ${rec.receipt_no}`, rows, [`Attached is our ${label.toLowerCase()} for ${mdY(rec.receipt_date)}.`]),
          attachments: [{ filename: name, content: b64(buf) }] });
        await env.CRM_DB.prepare("UPDATE crm_receipts SET emailed_to = ?, emailed_at = datetime('now') WHERE id = ?").bind(to.join(", "), id).run();
        out.emailed_to = to.join(", ");
      } catch (e) { out.email = `The email didn't send (${e.message}). The receipt is saved on the job.`; }
    }
  }
  return json(out);
}
async function receiptFile(env, user, id) {
  const rec = await env.CRM_DB.prepare("SELECT r.user_id, f.r2_key, f.name FROM crm_receipts r JOIN crm_files f ON f.id = r.file_id WHERE r.id = ?").bind(id).first();
  if (!rec || (!isOffice(user) && rec.user_id !== user.id)) return bad("Not found.", 404);
  const obj = await env.CRM_FILES.get(rec.r2_key); if (!obj) return bad("That file is gone.", 404);
  return new Response(obj.body, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${rec.name.replace(/"/g, "")}"`, "Cache-Control": "private, max-age=300" } });
}

/* ------------------------------------------------------------------ work tracking (day / week / month) */

const WORK_TYPES = { install: "Installs", service: "Service calls", pump: "Pump-outs", other: "Other" };
const guessType = (name) => /install/i.test(name) ? "install" : /pump/i.test(name) ? "pump" : /repair|maint|warrant|service|after|call/i.test(name) ? "service" : "other";
export async function workTypes(env) {
  const cats = (await env.CRM_DB.prepare("SELECT id, name FROM crm_categories").all()).results;
  let saved = {}; try { saved = JSON.parse((await getSetting(env, "work_types")) || "{}"); } catch {}
  const map = {};
  for (const c of cats) map[c.id] = WORK_TYPES[saved[c.id]] ? saved[c.id] : guessType(c.name);
  return { map, cats: cats.map((c) => ({ ...c, type: map[c.id] })) };
}
async function saveWorkTypes(request, env) {
  const b = await readJson(request); const out = {};
  for (const [k, v] of Object.entries((b && b.map) || {})) if (WORK_TYPES[v] && /^\d+$/.test(k)) out[k] = v;
  await setSetting(env, "work_types", JSON.stringify(out));
  return json({ ok: true });
}
// The period around a date: day, week (Mon–Sun) or month. Times are Jacksonville local, like the schedule.
export function periodRange(url) {
  const kind = ["day", "week", "month"].includes(url.searchParams.get("period")) ? url.searchParams.get("period") : "week";
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("date") || "") ? url.searchParams.get("date") : nyNowString().slice(0, 10);
  const d = new Date(anchor + "T12:00:00Z"), iso = (x) => x.toISOString().slice(0, 10);
  let from, to;
  if (kind === "day") from = to = anchor;
  else if (kind === "week") { const dow = (d.getUTCDay() + 6) % 7; const a = new Date(d); a.setUTCDate(d.getUTCDate() - dow); const b = new Date(a); b.setUTCDate(a.getUTCDate() + 6); from = iso(a); to = iso(b); }
  else { from = anchor.slice(0, 8) + "01"; const b = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)); to = iso(b); }
  const days = []; for (let x = new Date(from + "T12:00:00Z"); iso(x) <= to; x.setUTCDate(x.getUTCDate() + 1)) days.push(iso(x));
  // Count work that has happened: nothing booked later than right now.
  const now = nyNowString(), toTs = (to + " 23:59:59") < now ? to + " 23:59:59" : now;
  return { kind, anchor, from, to, days, fromTs: from + " 00:00:00", toTs };
}
// Hours on a booking; a booking that runs over several days counts as 8 hours a day.
const hoursBetween = (a, b) => { const t = (Date.parse(String(b).replace(" ", "T") + "Z") - Date.parse(String(a).replace(" ", "T") + "Z")) / 3600000; return !isFinite(t) || t <= 0 ? 0 : t <= 14 ? t : Math.min(Math.ceil(t / 24), 30) * 8; };
// Login (Permit Progress user) → schedule name, for truck receipts.
export async function userStaffMap(env, staff) {
  const users = (await env.DB.prepare("SELECT id, email, name FROM users").all()).results;
  const m = {};
  for (const u of users) {
    const s = staff.find((x) => x.user_id === u.id) || staff.find((x) => x.email && u.email && x.email.toLowerCase() === u.email.toLowerCase()) || staff.find((x) => x.name.toLowerCase() === String(u.name || "").toLowerCase());
    if (s) m[u.id] = s.id;
  }
  return m;
}
// Everything for one period, worked out per employee.
async function computeStats(env, R, onlyStaffId) {
  const { map } = await workTypes(env);
  const staff = (await env.CRM_DB.prepare("SELECT id, name, job_title, color, active, email, user_id FROM crm_staff").all()).results;
  const visits = (await env.CRM_DB.prepare(`SELECT v.staff_id, v.job_id, v.kind, v.start_at, v.end_at, j.job_no, j.category_id, j.status, j.site_address, c.name AS customer
     FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_customers c ON c.id = j.customer_id
     WHERE v.active = 1 AND v.staff_id IS NOT NULL AND v.start_at BETWEEN ? AND ?`).bind(R.fromTs, R.toTs).all()).results;
  // Revenue: completed jobs in the period, split by each person's hours on the job.
  const done = (await env.CRM_DB.prepare(`SELECT j.id, j.job_no, j.total, j.completion_date, j.category_id, j.site_address, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
     WHERE j.status = 'Completed' AND j.active = 1 AND j.completion_date BETWEEN ? AND ? AND ifnull(j.total, 0) != 0`).bind(R.fromTs, R.toTs).all()).results;
  const shares = {};
  if (done.length) {
    const ids = done.map((j) => j.id);
    const jv = [];
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      jv.push(...(await env.CRM_DB.prepare(`SELECT job_id, staff_id, start_at, end_at FROM crm_visits WHERE active = 1 AND staff_id IS NOT NULL AND job_id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all()).results);
    }
    for (const j of done) {
      const vs = jv.filter((v) => v.job_id === j.id);
      const per = {}; let tot = 0;
      for (const v of vs) { const h = hoursBetween(v.start_at, v.end_at) || 1; per[v.staff_id] = (per[v.staff_id] || 0) + h; tot += h; }
      shares[j.id] = { job: j, per, tot };
    }
  }
  const receipts = (await env.CRM_DB.prepare("SELECT user_id, kind, loads, receipt_date, job_id, receipt_no FROM crm_receipts WHERE voided_at IS NULL AND receipt_date BETWEEN ? AND ?").bind(R.from, R.to).all()).results;
  const u2s = receipts.length ? await userStaffMap(env, staff) : {};
  const blank = () => ({ jobs: { install: new Set(), service: new Set(), pump: new Set(), other: new Set() }, visits: 0, hours: 0, loads: 0, receipts: 0, revenue: 0, completed: 0, daily: Object.fromEntries(R.days.map((d) => [d, { jobs: new Set(), revenue: 0, loads: 0, hours: 0 }])), list: {} });
  const by = {};
  const get = (sid) => (by[sid] = by[sid] || blank());
  for (const v of visits) {
    if (onlyStaffId && v.staff_id !== onlyStaffId) continue;
    const S0 = get(v.staff_id), t = { pump: "pump", atu: "service", service: "service", install: "install", dump: "other" }[v.kind] || map[v.category_id] || "other", day = v.start_at.slice(0, 10), h = hoursBetween(v.start_at, v.end_at);
    S0.jobs[t].add(v.job_id); S0.visits++; S0.hours += h;
    if (S0.daily[day]) { S0.daily[day].jobs.add(v.job_id); S0.daily[day].hours += h; }
    const L = (S0.list[v.job_id] = S0.list[v.job_id] || { job_id: v.job_id, job_no: v.job_no, customer: v.customer, street: String(v.site_address || "").split(",")[0], type: t, status: v.status, dates: new Set(), hours: 0, revenue: 0, loads: 0 });
    L.dates.add(day); L.hours += h;
  }
  for (const { job, per, tot } of Object.values(shares)) {
    for (const [sid, h] of Object.entries(per)) {
      if (onlyStaffId && +sid !== onlyStaffId) continue;
      const amt = (job.total * h) / (tot || 1), S0 = get(+sid), day = String(job.completion_date).slice(0, 10);
      S0.revenue += amt; S0.completed++;
      if (S0.daily[day]) S0.daily[day].revenue += amt;
      const L = (S0.list[job.id] = S0.list[job.id] || { job_id: job.id, job_no: job.job_no, customer: job.customer, street: String(job.site_address || "").split(",")[0], type: map[job.category_id] || "other", status: "Completed", dates: new Set(), hours: 0, revenue: 0, loads: 0 });
      L.revenue += amt; L.completed = day;
    }
  }
  for (const r of receipts) {
    const sid = u2s[r.user_id]; if (!sid || (onlyStaffId && sid !== onlyStaffId)) continue;
    const S0 = get(sid); S0.loads += +r.loads || 0; S0.receipts++;
    if (S0.daily[r.receipt_date]) S0.daily[r.receipt_date].loads += +r.loads || 0;
    if (r.job_id && S0.list[r.job_id]) S0.list[r.job_id].loads += +r.loads || 0;
  }
  const unassigned = Object.values(shares).filter((x) => !x.tot).reduce((a, x) => a + (x.job.total || 0), 0);
  const rows = Object.entries(by).map(([sid, S0]) => {
    const st = staff.find((x) => x.id === +sid) || { name: "Unknown" };
    return { staff_id: +sid, name: st.name, job_title: st.job_title, color: st.color, active: st.active,
      installs: S0.jobs.install.size, service: S0.jobs.service.size, pumpouts: S0.jobs.pump.size, other: S0.jobs.other.size,
      jobs: new Set([...S0.jobs.install, ...S0.jobs.service, ...S0.jobs.pump, ...S0.jobs.other]).size,
      visits: S0.visits, hours: Math.round(S0.hours * 10) / 10, loads: S0.loads, receipts: S0.receipts, completed: S0.completed, revenue: Math.round(S0.revenue * 100) / 100,
      daily: R.days.map((d) => ({ date: d, jobs: S0.daily[d].jobs.size, hours: Math.round(S0.daily[d].hours * 10) / 10, loads: S0.daily[d].loads, revenue: Math.round(S0.daily[d].revenue) })),
      list: Object.values(S0.list).map((L) => ({ ...L, dates: [...L.dates].sort(), hours: Math.round(L.hours * 10) / 10, revenue: Math.round(L.revenue * 100) / 100 })).sort((a, b) => String(b.dates[b.dates.length - 1] || b.completed || "").localeCompare(String(a.dates[a.dates.length - 1] || a.completed || ""))),
    };
  }).sort((a, b) => b.revenue - a.revenue || b.jobs - a.jobs);
  return { rows, unassigned: Math.round(unassigned) };
}
const periodOut = (R) => ({ period: R.kind, date: R.anchor, from: R.from, to: R.to, days: R.days });
async function teamStats(env, url) {
  const R = periodRange(url);
  const { rows, unassigned } = await computeStats(env, R);
  const total = (k) => Math.round(rows.reduce((a, r) => a + (r[k] || 0), 0) * 100) / 100;
  const wt = await workTypes(env);
  return json({ ...periodOut(R), rows: rows.map(({ list, ...r }) => r), unassigned_revenue: unassigned, types: WORK_TYPES, categories: wt.cats,
    totals: { installs: total("installs"), service: total("service"), pumpouts: total("pumpouts"), loads: total("loads"), hours: total("hours"), revenue: total("revenue") + unassigned } });
}
async function staffStats(env, url, staffId, withRevenue) {
  const R = periodRange(url);
  const st = await env.CRM_DB.prepare("SELECT id, name, job_title, color FROM crm_staff WHERE id = ?").bind(staffId).first();
  if (!st) return bad("Not found.", 404);
  const { rows } = await computeStats(env, R, staffId);
  let row = rows[0] || { staff_id: staffId, name: st.name, installs: 0, service: 0, pumpouts: 0, other: 0, jobs: 0, visits: 0, hours: 0, loads: 0, receipts: 0, completed: 0, revenue: 0, daily: R.days.map((d) => ({ date: d, jobs: 0, hours: 0, loads: 0, revenue: 0 })), list: [] };
  row = { ...row, name: st.name, job_title: st.job_title, color: st.color };
  if (!withRevenue) { delete row.revenue; row.daily = row.daily.map(({ revenue, ...d }) => d); row.list = row.list.map(({ revenue, ...l }) => l); }
  return json({ ...periodOut(R), staff: row, show_revenue: withRevenue, types: WORK_TYPES });
}
async function myStats(env, user, url) {
  const me = await myStaff(env, user);
  if (!me) return bad("Your login isn't linked to your name on the schedule yet. Ask the office.", 404);
  return staffStats(env, url, me.id, isOffice(user));
}

/* ---- legal description → lot / block / subdivision / plat book & page ---- */
// Duval legal lines look like: "23-70 06-3S-28E" · "OAK PARK HEIGHTS" · "S 75 FT LOT 14 BLK 2".
function legalParts(lines) {
  const L = lines.map((x) => x.toUpperCase());
  const all = L.join(" ");
  const pb = all.match(/^\s*(\d{1,3})-(\d{1,3})\b/) || all.match(/\bPB\s*(\d+)\s*(?:PG|P)\s*(\d+)/);
  const lotM = all.match(/((?:[NSEW]{1,2}\s+[\d.\/]+\s*FT\s+(?:OF\s+)?)?)LOTS?\s+([0-9A-Z]+(?:\s*(?:,|&|AND|TO|THRU)\s*[0-9A-Z]+)*)/);
  const blk = (all.match(/\b(?:BLK|BLOCK)\s+([0-9A-Z]+)\b/) || [])[1] || "";
  const sub = L.find((x) => /[A-Z]{3}/.test(x) && !/\bLOTS?\b|\bBLK\b|\bBLOCK\b|^\s*\d+-\d+\s+\d+-\d+[NS]-\d+[EW]|\bPT\b|\bRECD\b|\bO\/R\b|\bFT\b/.test(x)) || "";
  return {
    lot: lotM ? (lotM[1] ? `${lotM[1].replace(/\s+/g, " ").trim().replace(/\s+OF$/, "")} OF ${lotM[2]}` : lotM[2]) : "",
    block: blk, subdivision: sub.replace(/\s+/g, " ").trim(),
    plat_book: pb ? pb[1] : "", plat_page: pb ? pb[2] : "",
  };
}
// Bedrooms (and heated area) from the property appraiser's record card.
async function recordCard(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 7000);
  let html;
  try { const r = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "Mozilla/5.0 (Septic Specialists permit helper)", Accept: "text/html" } }); if (!r.ok) throw new Error("HTTP " + r.status); html = await r.text(); }
  finally { clearTimeout(t); }
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, "|").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s*\|\s*(\|\s*)*/g, " | ");
  const num = (re) => { const m = text.match(re); return m ? Math.round(parseFloat(m[1])) : null; };
  const out = {
    bedrooms: num(/\bBedrooms?\s*\|\s*(?:[A-Z]?\d*\s*\|\s*)?(\d+(?:\.\d+)?)/i) ?? num(/\bBedrooms?\s*[:|]?\s*(\d+(?:\.\d+)?)/i),
    baths: num(/\bBaths?\s*\|\s*(?:[A-Z]?\d*\s*\|\s*)?(\d+(?:\.\d+)?)/i),
    heated_sqft: (() => { const m = text.match(/\bHeated\s+Area\s*\|?\s*([\d,]+)/i); return m ? parseInt(m[1].replace(/,/g, ""), 10) || null : null; })(),
    card_url: url,
  };
  console.log("record card", url, JSON.stringify({ bedrooms: out.bedrooms, baths: out.baths, heated: out.heated_sqft }), (text.match(/.{0,80}Bedroom.{0,80}/i) || [""])[0]);
  return out;
}

/* ---- dispatch map: one road-following route line per person for the day (OSRM), starting at the shop ---- */
const SHOP_ADDRESS = "2615 Dawin Rd N, Jacksonville, FL 32207";
async function shopPoint(env) {
  const saved = await getSetting(env, "shop_point", "");
  if (saved) { try { const p = JSON.parse(saved); if (p && p.addr === SHOP_ADDRESS) return [p.lng, p.lat]; } catch {} }
  try {
    const g = await getJsonT(`${env.GEOCODER_URL || GEOCODER_URL}?address=${encodeURIComponent(SHOP_ADDRESS)}&benchmark=Public_AR_Current&format=json`, 7000);
    const m = g && g.result && g.result.addressMatches && g.result.addressMatches[0];
    if (m) { await setSetting(env, "shop_point", JSON.stringify({ addr: SHOP_ADDRESS, lng: m.coordinates.x, lat: m.coordinates.y })); return [m.coordinates.x, m.coordinates.y]; }
  } catch (e) { console.log("shop geocode", String(e)); }
  return null;
}
async function dispatchRoute(request, env) {
  const b = (await readJson(request)) || {};
  let pts = (Array.isArray(b.stops) ? b.stops : []).map((p) => [Number(p[0]), Number(p[1])]).filter((p) => isFinite(p[0]) && isFinite(p[1]) && p[0] && p[1]).slice(0, 25);
  const shop = b.from_shop ? await shopPoint(env) : null;
  if (shop) pts = [shop, ...pts];
  if (pts.length < 2) return json({ coords: pts.map((p) => [p[1], p[0]]), miles: 0, minutes: 0, legs: [], shop: shop && [shop[1], shop[0]] });
  const key = new Request("https://route-cache.internal/v1/" + pts.map((p) => p[0].toFixed(5) + "," + p[1].toFixed(5)).join(";"));
  const cache = caches.default, hit = await cache.match(key).catch(() => null);
  if (hit) return hit;
  let route = null;
  for (const base of env.OSRM_URL ? [env.OSRM_URL] : OSRM_URLS) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch(`${base}${pts.map((p) => p[0] + "," + p[1]).join(";")}?overview=full&geometries=geojson`, { signal: ctl.signal, headers: { "User-Agent": "SepticSpecialists-CRM/1.0 (info@septicspecialistsllc.com)" } });
      clearTimeout(t);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const r = await res.json(); route = r && r.routes && r.routes[0];
      if (route) break;
    } catch (e) { console.log("osrm route", base, String(e)); }
  }
  const out = route
    ? { coords: route.geometry.coordinates.map((c) => [+c[1].toFixed(5), +c[0].toFixed(5)]), miles: +(route.distance / 1609.344).toFixed(1), minutes: Math.round(route.duration / 60),
        legs: route.legs.map((l) => ({ miles: +(l.distance / 1609.344).toFixed(1), minutes: Math.round(l.duration / 60) })), shop: shop && [shop[1], shop[0]] }
    : { coords: pts.map((p) => [p[1], p[0]]), rough: true, legs: [], shop: shop && [shop[1], shop[0]] };
  const resp = json(out);
  if (route) { const c = resp.clone(); c.headers.set("Cache-Control", "public, max-age=604800"); await cache.put(key, c).catch(() => {}); }
  return resp;
}

/* ---- directions from the nearest major intersection (OpenStreetMap: Overpass + OSRM) ---- */
// The main Overpass server often refuses Cloudflare; try the public mirrors in turn.
const OVERPASS_URLS = ["https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass-api.de/api/interpreter"];
// Free OSRM route servers, tried in turn (the first one turns Cloudflare away).
const OSRM_URLS = ["https://routing.openstreetmap.de/routed-car/route/v1/driving/", "https://router.project-osrm.org/route/v1/driving/"];
const mi = (m) => { const x = m / 1609.344; return x < 0.1 ? `${Math.max(50, Math.round((m * 3.28084) / 50) * 50)} ft` : `${x < 1 ? x.toFixed(1) : x.toFixed(1)} mi`; };
const compass = (b) => ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"][Math.round(((b % 360) + 360) % 360 / 45) % 8];
const ROAD_ABBR = [[/\bNorth\b/g, "N"], [/\bSouth\b/g, "S"], [/\bEast\b/g, "E"], [/\bWest\b/g, "W"], [/\bBoulevard\b/g, "Blvd"], [/\bRoad\b/g, "Rd"], [/\bStreet\b/g, "St"],
  [/\bDrive\b/g, "Dr"], [/\bAvenue\b/g, "Ave"], [/\bParkway\b/g, "Pkwy"], [/\bHighway\b/g, "Hwy"], [/\bLane\b/g, "Ln"], [/\bCourt\b/g, "Ct"], [/\bCircle\b/g, "Cir"], [/^Saint\b/g, "St."]];
const roadName = (s) => ROAD_ABBR.reduce((t, [re, r]) => t.replace(re, r), String(s || ""));
async function directionsTo(env, url) {
  const lat = parseFloat(url.searchParams.get("lat")), lng = parseFloat(url.searchParams.get("lng"));
  const label = clean(url.searchParams.get("label"), 120) || "the property";
  const street = clean(url.searchParams.get("street"), 120);
  if (!isFinite(lat) || !isFinite(lng)) return bad("Look up the property first.");
  // 1) The nearest crossing of two major roads: FDOT's functional-classification roads first, OpenStreetMap as a backup.
  let inter = await fdotIntersection(env, lat, lng).catch((e) => { console.log("fdot roads", String(e)); return null; });
  if (!inter) inter = await osmIntersection(env, lat, lng).catch((e) => { console.log("osm roads", String(e)); return null; });
  if (!inter) return bad("Couldn't find a major intersection nearby. Type the directions instead.", 404);
  // 2) Drive from there to the property.
  let route = null;
  for (const base of env.OSRM_URL ? [env.OSRM_URL] : OSRM_URLS) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
      const res = await fetch(`${base}${inter.pt[0]},${inter.pt[1]};${lng},${lat}?steps=true&overview=false`, { signal: ctl.signal, headers: { "User-Agent": "SepticSpecialists-CRM/1.0 (info@septicspecialistsllc.com)", Accept: "application/json" } });
      clearTimeout(t);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const r = await res.json();
      route = r && r.routes && r.routes[0];
      if (route) break;
    } catch (e) { console.log("osrm", base, String(e)); }
  }
  if (!route) {
    // No route service: give the general way from the intersection.
    const dx = (lng - inter.pt[0]) * Math.cos((lat * Math.PI) / 180), dy = lat - inter.pt[1], miles = (Math.hypot(dx, dy) * 69.05).toFixed(1);
    const dir = compass((Math.atan2(dx, dy) * 180) / Math.PI);
    const text = `From the intersection of ${inter.names[0]} and ${inter.names[1]}, the property is about ${miles} mi to the ${dir}: ${label}${street ? " on " + street : ""}.`;
    return json({ ok: true, directions: text, from: inter.names, miles: +miles, rough: true });
  }
  const steps = route.legs[0].steps;
  const parts = [`From the intersection of ${inter.names[0]} and ${inter.names[1]}`];
  steps.forEach((st, i) => {
    const m = st.maneuver || {}, name = roadName(st.name) || "the road", next = steps[i + 1], dist = st.distance;
    if (m.type === "depart") parts[0] += `, head ${compass(m.bearing_after)} on ${name} for ${mi(dist)}`;
    else if (m.type === "arrive") parts.push(`${label} is on the ${m.modifier === "left" || m.modifier === "slight left" || m.modifier === "sharp left" ? "left" : m.modifier === "right" || m.modifier === "slight right" || m.modifier === "sharp right" ? "right" : "road ahead"}`);
    else if (m.type === "roundabout" || m.type === "rotary") parts.push(`at the roundabout take exit ${m.exit || 1} onto ${name} and go ${mi(dist)}`);
    else if (dist < 15 && next && next.maneuver && next.maneuver.type !== "arrive") return;
    else if (m.type === "new name" || (m.type === "continue" && (!m.modifier || m.modifier === "straight"))) parts.push(`continue onto ${name} for ${mi(dist)}`);
    else if (!m.modifier || m.modifier === "straight") parts.push(`continue straight onto ${name} for ${mi(dist)}`);
    else if (m.modifier === "uturn") parts.push(`make a U-turn onto ${name} and go ${mi(dist)}`);
    else parts.push(`${m.type === "fork" ? "keep" : m.type === "merge" ? "merge" : "turn"} ${m.modifier} onto ${name} and go ${mi(dist)}`);
  });
  const text = parts.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(". ") + ".";
  return json({ ok: true, directions: text, from: inter.names, miles: Math.round((route.distance / 1609.344) * 10) / 10 });
}

// FDOT functional classification roads (statewide, kept by the state) — arterials and collectors, not interstates.
const FDOT_FUNCLASS_URL = "https://services1.arcgis.com/O1JpcwDW8sjYuddV/arcgis/rest/services/Functional_Classification_TDA/FeatureServer/0/query";
const MAJOR_FC = new Set([2, 6, 7, 14, 16, 17]);
const isMajor = (v) => { const n = parseInt(String(v ?? "").match(/\d+/) || "", 10); if (n) return MAJOR_FC.has(n); return /principal|minor arterial|major collector|urban collector/i.test(String(v || "")) && !/interstate|freeway|expressway/i.test(String(v || "")); };
function segCross(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s2 = [d[0] - c[0], d[1] - c[1]], den = r[0] * s2[1] - r[1] * s2[0];
  if (Math.abs(den) < 1e-14) return null;
  const t = ((c[0] - a[0]) * s2[1] - (c[1] - a[1]) * s2[0]) / den, u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6 ? [a[0] + t * r[0], a[1] + t * r[1]] : null;
}
async function streetIntersectionName(env, pt) {
  const r = await getJsonT(`${env.REVGEO_URL || "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode"}?${new URLSearchParams({ location: `${pt[0]},${pt[1]}`, featureTypes: "StreetInt", f: "json" })}`, 7000);
  const a = r && r.address && (r.address.Address || r.address.Match_addr || "");
  const parts = String(a).split(/\s*&\s*/).map((x) => roadName(x.replace(/,.*$/, "").trim())).filter(Boolean);
  return parts.length >= 2 ? parts.slice(0, 2) : null;
}
async function fdotIntersection(env, lat, lng) {
  const url = env.FDOT_ROADS_URL || FDOT_FUNCLASS_URL;
  for (const km of [2.5, 6, 12]) {
    const dLat = km / 111, dLng = km / (111 * Math.cos((lat * Math.PI) / 180));
    const r = await getJsonT(`${url}?${new URLSearchParams({ geometry: `${lng - dLng},${lat - dLat},${lng + dLng},${lat + dLat}`, geometryType: "esriGeometryEnvelope", inSR: "4326",
      spatialRel: "esriSpatialRelIntersects", where: "1=1", outFields: "*", returnGeometry: "true", outSR: "4326", geometryPrecision: "6", resultRecordCount: "2000", f: "json" })}`, 12000);
    if (r && r.error) throw new Error(r.error.message || "FDOT roads error");
    const feats = (r.features || []);
    if (feats[0]) console.log("fdot fields", Object.keys(feats[0].attributes).join(","), JSON.stringify(feats[0].attributes).slice(0, 200));
    const fcKey = feats[0] && Object.keys(feats[0].attributes).find((k) => /^FUNCLASS$/i.test(k) || /FUNC.*CLASS|FC_?CODE/i.test(k));
    const idKey = feats[0] && Object.keys(feats[0].attributes).find((k) => /^ROADWAY$/i.test(k) || /ROAD.?ID|ROADWAY/i.test(k));
    const roads = feats.filter((f) => f.geometry && f.geometry.paths && (!fcKey || isMajor(f.attributes[fcKey])));
    // Segments bucketed on a small grid so only nearby pieces are compared.
    const G = 0.004, grid = new Map(), cand = [];
    roads.forEach((f, fi) => {
      const rid = idKey ? String(f.attributes[idKey]) : String(fi);
      for (const path of f.geometry.paths) for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i], seg = { a, b, rid };
        const x0 = Math.floor(Math.min(a[0], b[0]) / G), x1 = Math.floor(Math.max(a[0], b[0]) / G), y0 = Math.floor(Math.min(a[1], b[1]) / G), y1 = Math.floor(Math.max(a[1], b[1]) / G);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
          const k = x + ":" + y, list = grid.get(k) || [];
          for (const o of list) if (o.rid !== rid) { const p = segCross(a, b, o.a, o.b); if (p) cand.push(p); }
          list.push(seg); grid.set(k, list);
        }
      }
    });
    if (!cand.length) continue;
    const dd = (p) => ((p[0] - lng) * Math.cos((lat * Math.PI) / 180)) ** 2 + (p[1] - lat) ** 2;
    cand.sort((p, q) => dd(p) - dd(q));
    // Name the crossing (try the closest few until one has two street names).
    for (const p of cand.slice(0, 4)) {
      const names = await streetIntersectionName(env, p).catch(() => null);
      if (names) return { pt: p, names };
    }
  }
  return null;
}
async function osmIntersection(env, lat, lng) {
  for (const radius of [2500, 6000]) {
    const q = `[out:json][timeout:20];way(around:${radius},${lat},${lng})[highway~"^(trunk|primary|secondary)$"][name];out body;>;out skel qt;`;
    let d = null;
    for (const base of env.OVERPASS_URL ? [env.OVERPASS_URL] : OVERPASS_URLS) {
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
        const r = await fetch(`${base}?data=${encodeURIComponent(q)}`, { headers: { "User-Agent": "SepticSpecialists-CRM/1.0 (info@septicspecialistsllc.com)", Accept: "application/json" }, signal: ctl.signal });
        clearTimeout(t);
        const txt = await r.text();
        if (!r.ok || txt.trim().startsWith("<")) throw new Error("HTTP " + r.status + " " + txt.slice(0, 160).replace(/\s+/g, " "));
        d = JSON.parse(txt); break;
      } catch (e) { console.log("overpass", base, String(e)); }
    }
    if (!d) return null;
    const nodes = {}, names = {};
    for (const el of d.elements || []) if (el.type === "node") nodes[el.id] = [el.lon, el.lat];
    for (const el of d.elements || []) if (el.type === "way") for (const n of el.nodes || []) (names[n] = names[n] || new Set()).add(roadName(el.tags.name));
    let best = null;
    for (const [id, set] of Object.entries(names)) {
      if (set.size < 2 || !nodes[id]) continue;
      const [x, y] = nodes[id], dd = (x - lng) ** 2 * Math.cos((lat * Math.PI) / 180) ** 2 + (y - lat) ** 2;
      if (!best || dd < best.dd) best = { dd, pt: nodes[id], names: [...set].slice(0, 2) };
    }
    if (best) return best;
  }
  return null;
}

/* ---- the signature stamped on permit applications ---- */
async function getSignature(env) { return json({ signature: (await getSetting(env, "signature")) || null }); }
async function saveSignature(request, env) {
  const b = await readJson(request);
  const sig = b && b.signature;
  if (sig === null || sig === "") { await env.CRM_DB.prepare("DELETE FROM crm_settings WHERE key = 'signature'").run(); return json({ ok: true }); }
  if (typeof sig !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return bad("That signature image didn't come through.");
  if (sig.length > 400000) return bad("That signature image is too big. Try a smaller picture.");
  await setSetting(env, "signature", sig);
  return json({ ok: true });
}

/* ------------------------------------------------------------------ sand / fill loads (dump truck scheduling) */

// A quote line counts as sand/fill when it names the material and a load size (e.g. "18 Cyd A3 Septic sand").
const SAND_MAT = /\b(sand|fill|dirt|topsoil|lime ?rock|clay)\b/i, SAND_LOAD = /\b(c?u?\.? ?yds?|cyd|yards?|loads?)\b/i;
const isSandLine = (it) => it && SAND_MAT.test(it.name || "") && SAND_LOAD.test(it.name || "") && !/discount|credit/i.test(it.name || "");
export async function sandStatus(env, jobIds) {
  const out = {};
  if (!jobIds.length) return out;
  for (let i = 0; i < jobIds.length; i += 80) {
    const ids = jobIds.slice(i, i + 80), ph = ids.map(() => "?").join(",");
    const [items, rec, jobs] = await Promise.all([
      env.CRM_DB.prepare(`SELECT job_id, name, qty, price FROM crm_job_items WHERE active = 1 AND job_id IN (${ph}) AND (name LIKE '%sand%' OR name LIKE '%fill%' OR name LIKE '%dirt%' OR name LIKE '%topsoil%' OR name LIKE '%rock%' OR name LIKE '%clay%') ORDER BY sort, id`).bind(...ids).all(),
      env.CRM_DB.prepare(`SELECT job_id, SUM(loads) AS loads, COUNT(*) AS n FROM crm_receipts WHERE kind = 'pit' AND voided_at IS NULL AND job_id IN (${ph}) GROUP BY job_id`).bind(...ids).all(),
      env.CRM_DB.prepare(`SELECT id, sand_needed FROM crm_jobs WHERE id IN (${ph})`).bind(...ids).all(),
    ]);
    for (const id of ids) {
      const lines = items.results.filter((x) => x.job_id === id && isSandLine(x) && (x.qty || 0) > 0);
      const quoted = lines.reduce((a, x) => a + (+x.qty || 0), 0);
      const manual = (jobs.results.find((x) => x.id === id) || {}).sand_needed;
      const r = rec.results.find((x) => x.job_id === id) || { loads: 0, n: 0 };
      const needed = manual !== null && manual !== undefined ? +manual : quoted;
      out[id] = { quoted: r2(quoted), manual: manual ?? null, needed: r2(needed), billed: r2(quoted), delivered: r2(+r.loads || 0), receipts: r.n,
        remaining: r2(Math.max(0, needed - (+r.loads || 0))), material: lines[0] ? lines[0].name.replace(/\s+/g, " ").trim() : null, price: lines[0] ? lines[0].price : null };
    }
  }
  return out;
}
async function setSandNeeded(request, env, jobId) {
  const b = await readJson(request);
  const v = b && b.needed !== "" && b.needed !== null && b.needed !== undefined ? parseFloat(b.needed) : null;
  if (v !== null && (!isFinite(v) || v < 0 || v > 500)) return bad("Enter the number of loads.");
  await env.CRM_DB.prepare("UPDATE crm_jobs SET sand_needed = ?, updated_at = datetime('now') WHERE id = ?").bind(v, jobId).run();
  return json({ ok: true, sand: (await sandStatus(env, [jobId]))[jobId] });
}
// After a pit receipt: if more loads have gone to the job than the invoice has, add a line for the extra.
async function addExtraSandLine(env, user, jobId, rec) {
  const st = (await sandStatus(env, [jobId]))[jobId];
  if (!st) return null;
  const extra = r2(st.delivered - st.billed);
  if (extra <= 0) return null;
  const job = await env.CRM_DB.prepare("SELECT id, sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
  const base = (st.material || `18 Cyd ${rec.material || "sand"}`).replace(/^extra (loads? of )?/i, "");
  const name = `Extra load${extra === 1 ? "" : "s"} of ${base} (pit receipt ${rec.receipt_no})`;
  const price = st.price ?? 0;
  const sort = ((await env.CRM_DB.prepare("SELECT MAX(sort) n FROM crm_job_items WHERE job_id = ?").bind(jobId).first()) || {}).n || 0;
  const r = await env.CRM_DB.prepare("INSERT INTO crm_job_items (job_id, name, qty, price, sort) VALUES (?, ?, ?, ?, ?)").bind(jobId, name, extra, price, sort + 1).run();
  const totals = await recalc(env, jobId);
  if (job && job.sm8_uuid) {
    try {
      const p = await pushSM8(env, "POST", "jobmaterial.json", await itemSm8Body(env, job, { name, qty: extra, price, cost: null, material_id: null, tax_rate_id: null }));
      if (p.uuid) await env.CRM_DB.prepare("UPDATE crm_job_items SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, r.meta.last_row_id).run();
    } catch (e) { console.log("extra sand sm8", String(e)); }
  }
  await env.CRM_DB.prepare("INSERT INTO crm_notes (job_id, body, author) VALUES (?, ?, ?)")
    .bind(jobId, `Added to the invoice: ${extra} extra load${extra === 1 ? "" : "s"} (${st.delivered} delivered, ${st.billed} on the invoice)${price ? "" : " — no sand price on this job, so the line is $0: set the price."}`, user.name).run();
  return { qty: extra, price, name, total: totals.total };
}

/* ---- truck board: scheduled pit runs & pump-outs, and what's been done ---- */
export async function boardData(env) {
  await ensureWork(env);
  const today = nyNowString().slice(0, 10), weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const up = `v.job_id = j.id AND v.active = 1 AND v.start_at >= '${today} 00:00:00'`;
  const nextVisit = `(SELECT MIN(start_at) FROM crm_visits v WHERE ${up})`;
  // Dump truck bookings come first for pit runs; any booking still counts for jobs with sand on the quote.
  const nextDump = `ifnull((SELECT MIN(start_at) FROM crm_visits v WHERE ${up} AND v.kind = 'dump'), ${nextVisit})`;
  const pumpVisit = (col) => `(SELECT v.${col} FROM crm_visits v WHERE ${up} AND (v.kind = 'pump' OR (ifnull(v.kind, 'job') = 'job' AND j.category_id IN (__PC__))) ORDER BY v.start_at LIMIT 1)`;
  // Pit runs: open jobs with sand/fill on the quote (or loads set by hand) that still need loads.
  const cand = (await env.CRM_DB.prepare(`SELECT j.id, j.job_no, j.status, j.site_address, c.name AS customer, ${nextDump} AS next_visit,
    EXISTS (SELECT 1 FROM crm_visits v WHERE ${up} AND v.kind = 'dump') AS dump_booked FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
    WHERE j.active = 1 AND (j.status IN ('Work Order', 'Quote') OR EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'sand' AND w.status = 'Open')) AND (j.sand_needed > 0 OR EXISTS (SELECT 1 FROM crm_visits v WHERE ${up} AND v.kind = 'dump')
      OR EXISTS (SELECT 1 FROM crm_job_items i WHERE i.job_id = j.id AND i.active = 1 AND i.qty > 0 AND (i.name LIKE '%sand%' OR i.name LIKE '%fill%' OR i.name LIKE '%dirt%')))`).all()).results;
  const st = await sandStatus(env, cand.map((x) => x.id)), wos = (await env.CRM_DB.prepare("SELECT w.id, w.job_id, w.seq, w.status FROM crm_work_orders w WHERE w.type = 'sand' AND w.status <> 'Cancelled' ORDER BY w.seq").all()).results;
  // The driver closed it: off the board until someone opens more. Opened by the crew: on the board even before it's booked.
  const sandWo = (id) => { const L = wos.filter((w) => w.job_id === id), o = L.find((w) => w.status === "Open"); return { open: o || null, closed: !o && L.length > 0 }; };
  // Only jobs with a visit booked from today on show up; unscheduled jobs stay off the truck board.
  const pit_runs = cand.map((x) => ({ ...x, wo: sandWo(x.id) })).filter((x) => (x.next_visit || x.wo.open) && !x.wo.closed && st[x.id] && (st[x.id].remaining > 0 || (x.dump_booked && !st[x.id].needed))).map((x) => ({ ...x, ...st[x.id] }))
    .sort((a, b) => String(a.next_visit || "9").localeCompare(String(b.next_visit || "9")) || b.job_no - a.job_no);
  // Pump-outs: work orders in a pump-out category with a booking coming up.
  const { map } = await workTypes(env);
  const pumpCats = Object.entries(map).filter(([, t]) => t === "pump").map(([id]) => +id);
  const pc = pumpCats.length ? pumpCats.join(",") : "-1";
  const pumpouts = (await env.CRM_DB.prepare(`SELECT * FROM (SELECT j.id, j.job_no, j.site_address, c.name AS customer, ${pumpVisit("start_at")} AS next_visit, ${pumpVisit("id")} AS visit_id
    FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.active = 1 AND j.status IN ('Work Order', 'Quote')) WHERE visit_id IS NOT NULL ORDER BY next_visit LIMIT 100`.replaceAll("__PC__", pc)).all()).results;
  const pit_done = (await env.CRM_DB.prepare(`SELECT r.id, r.receipt_no, r.receipt_date, r.loads, r.material, r.supplier_name, r.truck, r.driver_name, r.customer, r.job_site, r.file_id, j.job_no, r.job_id
    FROM crm_receipts r LEFT JOIN crm_jobs j ON j.id = r.job_id WHERE r.kind = 'pit' AND r.voided_at IS NULL AND r.receipt_date >= ? ORDER BY r.id DESC LIMIT 100`).bind(weekAgo).all()).results;
  const pump_done = (await env.CRM_DB.prepare(`SELECT j.id, j.job_no, j.site_address, c.name AS customer, j.completion_date FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id
    WHERE j.active = 1 AND j.status = 'Completed' AND (j.category_id IN (${pc}) OR EXISTS (SELECT 1 FROM crm_visits v WHERE v.job_id = j.id AND v.active = 1 AND v.kind = 'pump'))
      AND j.completion_date >= ? ORDER BY j.completion_date DESC LIMIT 100`).bind(weekAgo + " 00:00:00").all()).results;
  return { pit_runs, pumpouts, pit_done, pump_done };
}
async function driverBoard(env, user) { await syncWork(env).catch((e) => console.log("work orders", String(e)));
  let { pit_runs, pit_done } = await boardData(env); const when = await env.CRM_DB.prepare("SELECT v.job_id, v.start_at, v.loads, s.name AS driver, s.user_id FROM crm_visits v LEFT JOIN crm_staff s ON s.id = v.staff_id WHERE v.active = 1 AND v.kind = 'dump' AND v.start_at >= ? ORDER BY v.start_at").bind(nyNowString().slice(0, 10)).all().then((r) => r.results), meS = await myStaff(env, user); const bare = pit_runs.filter((x) => !x.wo.open && x.status === "Work Order");
  // Sand on the estimate with a visit booked: the dump truck gets its own work order to close.
  if (bare.length) { await env.CRM_DB.batch(bare.slice(0, 60).map((x) => env.CRM_DB.prepare("INSERT INTO crm_work_orders (job_id, seq, type, made, created_by) SELECT ?1, ifnull(MAX(seq), 0) + 1, 'sand', 'booking', 'Estimate' FROM crm_work_orders WHERE job_id = ?1 HAVING NOT EXISTS (SELECT 1 FROM crm_work_orders WHERE job_id = ?1 AND type = 'sand')").bind(x.id))); ({ pit_runs, pit_done } = await boardData(env)); }
  for (const x of pit_runs) { x.runs = when.filter((w) => w.job_id === x.id).slice(0, 4).map((w) => ({ at: w.start_at, loads: w.loads, driver: w.driver, mine: !!(meS && w.driver === meS.name) })); x.mine = x.runs.some((r) => r.mine); }
  // With more than one dump truck, each driver sees his own runs first.
  pit_runs.sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0));
  return json({ pit_runs, pit_done, office: isOffice(user) }); }

// A job note, copied to ServiceM8 while it's still in use.
async function jobNote(env, user, jobId, text) {
  const nr = await env.CRM_DB.prepare("INSERT INTO crm_notes (job_id, body, author) VALUES (?, ?, ?)").bind(jobId, text, user.name).run();
  await env.CRM_DB.prepare("UPDATE crm_jobs SET updated_at = datetime('now') WHERE id = ?").bind(jobId).run();
  try {
    const job = await env.CRM_DB.prepare("SELECT sm8_uuid FROM crm_jobs WHERE id = ?").bind(jobId).first();
    if (job && job.sm8_uuid) { const p = await pushSM8(env, "POST", "note.json", { related_object: "job", related_object_uuid: job.sm8_uuid, note: `${text}\n— ${user.name} (CRM)` }); if (p.uuid) await env.CRM_DB.prepare("UPDATE crm_notes SET sm8_uuid = ? WHERE id = ?").bind(p.uuid, nr.meta.last_row_id).run(); }
  } catch (e) { console.log("job note sm8", String(e)); }
}
// Cancel some (or all the rest) of a job's scheduled loads: lowers the loads needed, never below what's been delivered.
async function cancelLoads(request, env, user) {
  const b = await readJson(request) || {};
  const jobId = intOrNull(b.job_id), reason = clean(b.reason, 300);
  const st = jobId && (await sandStatus(env, [jobId]))[jobId];
  if (!st) return bad("Job not found.", 404);
  if (!reason) return bad("Say why the loads are cancelled.");
  const n = b.loads === "all" || b.loads === undefined ? st.remaining : parseFloat(b.loads);
  if (!isFinite(n) || n <= 0) return bad("How many loads to cancel?");
  const cut = Math.min(n, st.remaining);
  if (cut <= 0) return bad("There are no loads left to cancel on this job.");
  const needed = r2(Math.max(st.delivered, st.needed - cut));
  await env.CRM_DB.prepare("UPDATE crm_jobs SET sand_needed = ? WHERE id = ?").bind(needed, jobId).run();
  await jobNote(env, user, jobId, `Cancelled ${cut} load${cut === 1 ? "" : "s"} of sand/fill (${needed} now needed, ${st.delivered} delivered): ${reason}`);
  return json({ ok: true, cancelled: cut, needed });
}
// Cancel a scheduled pump-out: takes the next booking off the schedule (and off ServiceM8).
export async function cancelPumpout(request, env, user) {
  const b = await readJson(request) || {};
  const jobId = intOrNull(b.job_id), reason = clean(b.reason, 300);
  if (!reason) return bad("Say why the pump-out is cancelled.");
  const today = nyNowString().slice(0, 10);
  const v = await env.CRM_DB.prepare(`SELECT * FROM crm_visits WHERE job_id = ? AND active = 1 AND start_at >= ? ${b.visit_id ? "AND id = ?" : ""} ORDER BY start_at LIMIT 1`)
    .bind(jobId, today + " 00:00:00", ...(b.visit_id ? [intOrNull(b.visit_id)] : [])).first();
  if (!v) return bad("That pump-out isn't booked any more.", 404);
  await env.CRM_DB.prepare("UPDATE crm_visits SET active = 0 WHERE id = ?").bind(v.id).run();
  const warnings = [];
  if (v.sm8_uuid) { const r = await pushSM8(env, "DELETE", `jobactivity/${v.sm8_uuid}.json`); if (r.warning) warnings.push(r.warning); }
  await jobNote(env, user, jobId, `Pump-out cancelled (was booked ${v.start_at.slice(0, 16)}): ${reason}`);
  return json({ ok: true, warnings });
}
// Void a pit receipt entered by mistake: it stays on file but no longer counts as loads delivered.
async function voidReceipt(request, env, user, id) {
  const b = await readJson(request) || {};
  const reason = clean(b.reason, 300);
  if (!reason) return bad("Say why the receipt is voided.");
  const rec = await env.CRM_DB.prepare("SELECT * FROM crm_receipts WHERE id = ? AND voided_at IS NULL").bind(id).first();
  if (!rec) return bad("That receipt is already voided or gone.", 404);
  await env.CRM_DB.prepare("UPDATE crm_receipts SET voided_at = datetime('now'), void_reason = ? WHERE id = ?").bind(reason, id).run();
  const extra = await env.CRM_DB.prepare("SELECT id FROM crm_job_items WHERE job_id = ? AND active = 1 AND name LIKE ?").bind(rec.job_id, `%pit receipt ${rec.receipt_no})%`).first();
  await jobNote(env, user, rec.job_id, `Voided pit receipt ${rec.receipt_no} (${rec.loads} load${rec.loads === 1 ? "" : "s"}): ${reason}${extra ? ". It added an extra-load line to the invoice: check the invoice and remove it if it no longer applies." : ""}`);
  return json({ ok: true, extra_line: !!extra });
}
