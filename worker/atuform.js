/**
 * Florida ATU biannual maintenance inspection report, filled out by the service tech on the phone (Service app → a tank record, or the CRM job).
 *   GET  /api/service/inspections                      office list (with what still has to be logged in DEP MARS / sent to the county / the owner)
 *   GET  /api/service/inspections/start?system=|job=   everything we already know, so the tech types as little as possible
 *   POST /api/service/inspections                      a finished report: saved, made into a PDF, put on the job, and marked on the ATU visit list
 *   GET  /api/service/inspections/:id/pdf  ·  /blank.pdf
 *   POST /api/service/inspections/:id/county           email the PDF to the county health department (a person presses Send; the tech who filled it out or the office)
 *   PATCH /api/service/inspections/:id                 office: dates logged in MARS / county / emailed, or void with a reason
 * Nothing goes out by itself: the county email is sent only when someone presses Send, and nothing is sent to the owner or DEP.
 */
import { closeByType } from "./workorders.js";
import * as PDFLibNS from "../crm/vendor/pdf-lib.min.js";
import { json, clean, readJson, randomToken, sendMail, validEmail, esc } from "./permits.js";
import { nyToday, addDays } from "./staff.js";
import { canSeeJob, systemNote, COMPANY } from "./crm.js";
import { Stop, all, one, run, intOrNull, okDate, addrKey } from "./service.js";
const PDFLib = PDFLibNS.PDFDocument ? PDFLibNS : PDFLibNS.default || globalThis.PDFLib;

export const INSPECTION_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS svc_inspections (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT UNIQUE, system_id INTEGER NOT NULL, job_id INTEGER, visit_id INTEGER, file_id INTEGER,
    kind TEXT NOT NULL, done_on TEXT NOT NULL, tech TEXT, overall TEXT, data TEXT NOT NULL, sigs TEXT,
    mars_on TEXT, county_on TEXT, emailed_on TEXT, voided TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
  `CREATE INDEX IF NOT EXISTS svc_inspections_sys ON svc_inspections(system_id)`,
];
export const KINDS = { r1: "Routine Biannual (1 of 2)", r2: "Routine Biannual (2 of 2)", repair: "Repair / Follow-Up" };
export const PARTS = [["aerator", "Aerator / Air Pump"], ["panel", "Control Panel & Audible/Visual Alarm"], ["floats", "Float Switches & Timers"], ["trash", "Trash / Pretreatment Tank", "Sludge/Scum Depth", "in."], ["aeration", "Aeration Chamber"],
  ["clarifier", "Clarifier / Settling Chamber"], ["pump", "Pump Tank / Dosing Pump"], ["chlorine", "Disinfection / Chlorinator", "Free Chlorine Residual", "mg/L"], ["dispersal", "Dispersal System (Drainfield / Drip / Spray)"], ["lids", "Access Lids & Risers"]];
const TEXT = { op_permit: 60, con_permit: 60, owner: 160, address: 200, city: 120, county: 40, model: 120, gpd: 20, entity: 120, me_permit: 60, tech: 100, license: 60, starts: 10, ends: 10, date: 10, time: 5, clarity: 300, repairs: 1500, deficiencies: 1500, advice: 1500, owner_name: 100 };
// County environmental health inboxes the office already sends septic paperwork to. Others are added in Settings.
export const COUNTY_EMAILS = { Alachua: "AlachuaEH@flhealth.gov", Clay: "ClayEH@flhealth.gov", Duval: "DuvalEH@flhealth.gov", Nassau: "NassauEH@flhealth.gov", "St. Johns": "SJCHD.EH@flhealth.gov", Volusia: "VolusiaOSTDSPermits@flhealth.gov" };
const cKey = (c) => String(c || "").toLowerCase().replace(/county/g, "").replace(/\bsaint\b/g, "st").replace(/[^a-z]/g, "").replace(/^stjohn$/, "stjohns");
export const countyEmail = (cfg, county) => { const k = cKey(county), e = Object.entries({ ...COUNTY_EMAILS, ...(cfg.county_emails || {}) }).find(([n]) => cKey(n) === k); return (k && e && e[1]) || ""; };
// Only ZIP codes that sit in one county. The tech sees the county on the form and can change it.
const ZIPS = { Duval: /^32(20[2-9]|21[0-24-9]|22[1-7]|233|244|246|25[024-8]|266|277)$/, "St. Johns": /^32(080|082|084|086|092|095|145|259)$/, Clay: /^32(003|043|065|068|073)$/, Nassau: /^32(011|034|097)$/, Putnam: /^32(148|177)$/, Volusia: /^327(20|24)$/, Flagler: /^32(110|137|164)$/ };
const zipCounty = (a) => { const z = (String(a).match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/) || [])[1]; return z ? (Object.entries(ZIPS).find(([, r]) => r.test(z)) || [""])[0] : ""; };
// The ATU itself, from the lines on the jobs done at this address (parts such as a replacement aerator don't count).
function unitFrom(names) {
  for (const n of names) {
    let m; if (/labor/i.test(n) && !/septic tank and installation/i.test(n)) continue;
    if ((m = n.match(/delta treatment\s+(\S+)[\s\S]*ecopod/i))) return `Delta ECOPOD ${m[1]}`;
    if ((m = n.match(/micro\s?fast\s*(\.\d+|0\.\d+)/i))) return `Bio-Microbics MicroFAST ${m[1].replace(/^\./, "0.")}`;
    if ((m = n.match(/norweco tnt (\d+)/i))) return `Norweco TNT ${m[1]}`;
    if ((m = n.match(/fuji clean cen\s?(\d+)/i))) return `Fuji Clean CEN${m[1]}`;
  }
  return "";
}
const parse = (s, d) => { try { return JSON.parse(s || "null") ?? d; } catch { return d; } };

async function start(env, C, url, mayOpen) {
  let sid = intOrNull(url.searchParams.get("system")); const jid = intOrNull(url.searchParams.get("job"));
  if (jid) {
    if (!C.perms.jobs_all && !(await canSeeJob(env, C.user, jid))) throw new Stop("That job isn't on your schedule.", 403);
    const j = await one(env, "SELECT site_address, customer_id, lat, lng FROM crm_jobs WHERE id = ? AND active = 1", jid); if (!j || !/\d/.test(addrKey(j.site_address))) throw new Stop("This job has no street address yet.", 404);
    await run(env, "INSERT INTO svc_systems (addr_key, address, customer_id, lat, lng) VALUES (?, ?, ?, ?, ?) ON CONFLICT(addr_key) DO UPDATE SET active = 1", addrKey(j.site_address), j.site_address, j.customer_id, j.lat || null, j.lng || null);
    sid = (await one(env, "SELECT id FROM svc_systems WHERE addr_key = ?", addrKey(j.site_address))).id;
  }
  const s = await one(env, "SELECT s.*, c.name AS customer FROM svc_systems s LEFT JOIN crm_customers c ON c.id = s.customer_id WHERE s.id = ? AND s.active = 1", sid);
  if (!jid) await mayOpen(env, C, s); if (!s) throw new Stop("Not found.", 404);
  const k = await one(env, "SELECT * FROM svc_contracts WHERE system_id = ? AND status IN ('active', 'review') ORDER BY (status = 'active') DESC, ends DESC LIMIT 1", sid);
  const last = await one(env, "SELECT data, kind, done_on FROM svc_inspections WHERE system_id = ? AND voided IS NULL ORDER BY done_on DESC, id DESC LIMIT 1", sid), L = last ? parse(last.data, {}) : {};
  const mine = await one(env, "SELECT data FROM svc_inspections WHERE user_id = ? AND voided IS NULL ORDER BY id DESC LIMIT 1", C.user.id);
  let p = null; try { p = (await env.DB.prepare("SELECT permit_no, county, address FROM permits WHERE address LIKE ? ORDER BY id DESC LIMIT 20").bind(s.address.split(/\s+/).slice(0, 2).join(" ") + "%").all()).results.find((x) => { const a = addrKey(x.address), b = s.addr_key; return a === b || b.startsWith(a + " ") || a.startsWith(b + " "); }) || null; } catch (e) { console.log("inspection permit", String(e)); }
  // What the jobs at this address already say: the unit, its rated size, who's booked, when they checked in, and who the contact is.
  const near = (await all(env, "SELECT id, site_address, permit_id, sm8_uuid FROM crm_jobs WHERE active = 1 AND status IN ('Work Order', 'Completed') AND site_address LIKE ? ORDER BY id DESC", s.address.trim().split(/\s+/)[0] + "%")).filter((j) => addrKey(j.site_address) === s.addr_key).slice(0, 60);
  const lines = near.length ? (await all(env, `SELECT name FROM crm_job_items WHERE active = 1 AND qty > 0 AND job_id IN (${near.map(() => "?").join(",")}) ORDER BY id DESC`, ...near.map((j) => j.id))).map((r) => r.name) : [];
  const gpd = (lines.map((n) => (n.match(/\b(\d{3,4})\s*GPD\b/i) || [])[1]).find(Boolean)) || "", unit = unitFrom(lines);
  const visit = jid ? await one(env, "SELECT v.start_at, v.checked_in_at, t.name AS staff FROM crm_visits v LEFT JOIN crm_staff t ON t.id = v.staff_id WHERE v.job_id = ? AND v.active = 1 ORDER BY (v.checked_in_at IS NOT NULL) DESC, (substr(v.start_at, 1, 10) = ?) DESC, v.start_at DESC LIMIT 1", jid, nyToday()) : null;
  const who = jid ? await one(env, "SELECT first, last FROM crm_job_contacts WHERE job_id = ? AND active = 1 AND type = 'JOB' ORDER BY id LIMIT 1", jid) : null, contact = who ? [who.first, who.last].filter(Boolean).join(" ") : "";
  if (!p) for (const j of near) { try { p = await env.DB.prepare("SELECT permit_no, county FROM permits WHERE id = ? OR (sm8_job_uuid IS NOT NULL AND sm8_job_uuid = ?) ORDER BY id DESC LIMIT 1").bind(j.permit_id || -1, j.sm8_uuid || "-").first(); } catch {} if (p) break; }
  const early = visit && !visit.checked_in_at && String(visit.start_at).slice(0, 10) > nyToday(), at = visit && !early ? visit.checked_in_at || "" : "", field = C.user.role === "crew" || C.user.role === "driver";
  const parts = s.address.replace(/\s*\n\s*/g, ", ").split(","), used = k && k.status === "active";
  const routine = last && last.kind === "r1" && last.done_on >= addDays(nyToday(), -300) ? "r2" : "r1";
  return { system_id: s.id, job_id: jid, parts: PARTS, kinds: KINDS, dates_checked: !!used, dates_from: k ? (used ? "contract" : "job") : "", data: { op_permit: (k && k.op_permit_no) || L.op_permit || "", con_permit: s.permit_no || L.con_permit || (p && p.permit_no) || "", owner: s.customer || contact || L.owner || "", owner_name: contact, address: parts[0].trim(), city: parts.slice(1).join(",").trim(), county: L.county || (p && p.county) || zipCounty(s.address),
    model: s.brand || L.model || unit, gpd: L.gpd || gpd, entity: "Septic Specialists LLC", me_permit: C.cfg.me_permit || "", tech: (!field && visit && visit.staff) || C.user.name, ...(okDate(at.slice(0, 10)) && at.slice(0, 10) <= nyToday() ? { date: at.slice(0, 10), time: at.slice(11, 16) } : {}), license: (mine && parse(mine.data, {}).license) || "", starts: k ? k.starts : "", ends: k ? k.ends : "", kind: routine } };
}

async function save(env, C, b, mayOpen) {
  const cid = clean(b.client_id, 60); if (cid) { const x = await one(env, "SELECT id FROM svc_inspections WHERE client_id = ?", cid); if (x) return { ok: true, id: x.id, already: true }; }
  const s = await one(env, "SELECT * FROM svc_systems WHERE id = ? AND active = 1", intOrNull(b.system_id)), jid = intOrNull(b.job_id); let cust = s && s.customer_id; if (!s) throw new Stop("Property not found.", 404);
  if (jid) { if (!C.perms.jobs_all && !(await canSeeJob(env, C.user, jid))) throw new Stop("That job isn't on your schedule.", 403); const j = await one(env, "SELECT site_address, customer_id FROM crm_jobs WHERE id = ?", jid); if (!j || addrKey(j.site_address) !== s.addr_key) throw new Stop("That job is for a different address."); cust = j.customer_id || cust; }
  else await mayOpen(env, C, s);
  const i = b.data || {}, d = { status: {}, reading: {}, note: {} };
  for (const [k, n] of Object.entries(TEXT)) d[k] = clean(i[k], n);
  d.kind = KINDS[i.kind] ? i.kind : null; d.overall = ["ok", "deficient"].includes(i.overall) ? i.overall : null; d.owner_got = ["signed", "door", "email"].includes(i.owner_got) ? i.owner_got : null;
  for (const [k, label, reading] of PARTS) { const v = i.status && i.status[k]; if (!["pass", "fail", "na"].includes(v)) throw new Stop(`Mark ${label} as Pass, Fail or N/A.`); d.status[k] = v; d.note[k] = clean(i.note && i.note[k], 300); if (reading) d.reading[k] = clean(i.reading && i.reading[k], 20); }
  if (!d.kind) throw new Stop("Pick the inspection type."); if (!d.owner) throw new Stop("Enter the owner's name."); if (!d.address) throw new Stop("Enter the service address."); if (!d.tech) throw new Stop("Enter the technician's name.");
  if (!okDate(d.date) || d.date > nyToday()) throw new Stop("Check the inspection date."); for (const k of ["starts", "ends"]) if (d[k] && !okDate(d[k])) throw new Stop("Check the contract dates.");
  if (!d.overall) throw new Stop("Mark the overall system status.");
  const failed = PARTS.filter(([k]) => d.status[k] === "fail");
  if ((failed.length || d.overall === "deficient") && !d.repairs && !d.deficiencies) throw new Stop("Something failed. Write what was repaired today, or what still needs fixing.");
  if (!d.owner_got) throw new Stop("Say how the owner got their copy.");
  const sig = (v) => (/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v || "") && v.length < 250000 ? v : null), sigs = { tech: sig(b.sig_tech), owner: d.owner_got === "signed" ? sig(b.sig_owner) : null };
  if (!sigs.tech) throw new Stop("Sign the report first."); if (d.owner_got === "signed" && !sigs.owner) throw new Stop("Have the owner sign, or pick how they'll get their copy.");
  const id = (await run(env, "INSERT INTO svc_inspections (client_id, system_id, job_id, kind, done_on, tech, overall, data, sigs, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", cid || null, s.id, jid, d.kind, d.date, d.tech, d.overall, JSON.stringify(d), JSON.stringify(sigs), C.user.id)).meta.last_row_id;
  // The visit list feeds the state and county report. A routine inspection takes the nearest planned visit off the to-do list.
  const work = clean([KINDS[d.kind] + " inspection.", d.overall === "ok" ? "Operating in compliance." : "Deficiency found, repair required.", d.repairs && "Repairs: " + d.repairs, d.deficiencies && "Needs: " + d.deficiencies].filter(Boolean).join(" "), 1000);
  let v = jid ? await one(env, "SELECT id FROM svc_atu_visits WHERE job_id = ?", jid) : null;
  if (!v && d.kind !== "repair") v = await one(env, "SELECT id FROM svc_atu_visits WHERE system_id = ? AND done_on IS NULL AND due_on BETWEEN ? AND ? ORDER BY abs(julianday(due_on) - julianday(?)) LIMIT 1", s.id, addDays(d.date, -120), addDays(d.date, 120), d.date);
  if (v) await run(env, "UPDATE svc_atu_visits SET done_on = ?, tech = ?, work = ?, job_id = ifnull(job_id, ?) WHERE id = ?", d.date, d.tech, work, jid, v.id);
  else v = { id: (await run(env, "INSERT INTO svc_atu_visits (system_id, job_id, done_on, tech, work) VALUES (?, ?, ?, ?, ?)", s.id, jid, d.date, d.tech, work)).meta.last_row_id };
  await run(env, "UPDATE svc_inspections SET visit_id = ? WHERE id = ?", v.id, id);
  await run(env, "UPDATE svc_systems SET system_type = ifnull(system_type, 'ATU'), brand = ifnull(brand, ?) WHERE id = ?", d.model || null, s.id);
  if (d.op_permit) await run(env, "UPDATE svc_contracts SET op_permit_no = ? WHERE system_id = ? AND op_permit_no IS NULL AND status IN ('active', 'review')", d.op_permit, s.id);
  if (jid) await closeByType(env, C.user, jid, "atu", "Inspection report filled out").catch((e) => console.log("atu work order", String(e)));
  // The PDF goes in the customer's folder, and on the job when there is one.
  let filed = false;
  if (jid || cust) try {
    const buf = await pdf(d, sigs), name = `ATU inspection ${d.date}.pdf`, key = `${jid ? "job-" + jid : "customer-" + cust}/${Date.now()}-${randomToken().slice(0, 8)}-${name}`;
    await env.CRM_FILES.put(key, buf, { httpMetadata: { contentType: "application/pdf" } });
    const f = await run(env, "INSERT INTO crm_files (job_id, customer_id, name, r2_key, mime, size, uploaded_by, tag) VALUES (?, ?, ?, ?, 'application/pdf', ?, ?, 'ATU inspection')", jid, cust || null, name, key, buf.byteLength, C.user.name);
    await run(env, "UPDATE svc_inspections SET file_id = ? WHERE id = ?", f.meta.last_row_id, id); filed = true; if (jid) await systemNote(env, jid, C.user, `ATU inspection report filled out: ${d.overall === "ok" ? "operating in compliance" : "DEFICIENCY FOUND, repair required"}${failed.length ? ". Failed: " + failed.map((x) => x[1]).join(", ") : ""}`);
  } catch (e) { console.log("inspection pdf", String((e && e.stack) || e)); }
  return { ok: true, id, on_job: filed && !!jid, in_folder: filed && !!cust, county: d.county, county_to: countyEmail(C.cfg, d.county), missing: missing(d) };
}
const missing = (d) => [["op_permit", "operating permit number"], ["me_permit", "your maintenance permit number"], ["license", "technician's license number"]].filter(([k]) => !d[k]).map((x) => x[1]);

// Email the finished report to the county. The tech can send their own report, only to that county's saved address; the office can type another.
async function toCounty(env, C, i, b) {
  const office = C.perms.jobs_all && C.perms.texts; if (!office && i.user_id !== C.user.id) throw new Stop("Only the office or the tech who filled it out can send it.", 403);
  if (i.voided) throw new Stop("That report was voided.", 409); if (i.county_on && !b.again) throw new Stop(`It already went to the county on ${i.county_on}.`, 409);
  const d = parse(i.data, {}), saved = countyEmail(C.cfg, d.county), to = office ? clean(b.to, 200) || saved : saved; if (!to) throw new Stop(d.county ? `There's no email saved for ${d.county} County. Ask the office to add it in Settings.` : "The report doesn't say which county it's in."); if (!validEmail(to)) throw new Stop("Check the county's email address.");
  // Claimed first so two people can't send it twice; put back if the email fails.
  const was = i.county_on; if (!(await run(env, "UPDATE svc_inspections SET county_on = ?, county_to = ? WHERE id = ? AND county_on IS ?", nyToday(), to, i.id, was)).meta.changes) throw new Stop("Someone else just sent it.", 409);
  const back = (e) => run(env, "UPDATE svc_inspections SET county_on = ?, county_to = ? WHERE id = ?", was, i.county_to || null, i.id).then(() => { throw new Stop("The email didn't go out: " + e, 502); });
  const where = [d.address, d.city].filter(Boolean).join(", "), us = `${d.date.slice(5, 7)}/${d.date.slice(8, 10)}/${d.date.slice(0, 4)}`, L = [["Property", where], ["Owner or lessee", d.owner], ["Operating permit", d.op_permit], ["Date of inspection", us], ["Type", KINDS[d.kind]], ["Result", d.overall === "ok" ? "Operating in compliance" : "Deficiency found, repair required"], ["Technician", d.tech]].filter(([, v]) => v), note = clean(b.note, 1000);
  let file; try { const u = await pdf(d, parse(i.sigs, {}), { ...i, county_on: nyToday() }); let s = ""; for (let n = 0; n < u.length; n += 0x8000) s += String.fromCharCode.apply(null, u.subarray(n, n + 0x8000)); file = btoa(s); } catch (e) { console.log("county pdf", String(e)); return back("the PDF couldn't be made"); }
  const intro = "Hello,\n\nAttached is the aerobic treatment unit maintenance inspection report for the property below, for your records.", end = `Please reply to this email with any questions.\n\nThank you,\n${COMPANY.name}\n${COMPANY.phone}`;
  const r = await sendMail(env, { to, cc: [COMPANY.email], replyTo: COMPANY.email, subject: `ATU maintenance inspection report: ${where}`, text: [intro, L.map(([k, v]) => `${k}: ${v}`).join("\n"), note, end].filter(Boolean).join("\n\n"),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1B2416">${esc(intro).replace(/\n/g, "<br>")}<table style="margin:14px 0">${L.map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#5A6652">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join("")}</table>${note ? `<p>${esc(note).replace(/\n/g, "<br>")}</p>` : ""}${esc(end).replace(/\n/g, "<br>")}</div>`,
    attachments: [{ filename: `ATU inspection ${clean(d.address, 60).replace(/[^\w .-]+/g, " ")} ${d.date}.pdf`, content: file }] });
  if (!r.ok) return back(r.error);
  if (i.job_id) await systemNote(env, i.job_id, C.user, `ATU inspection report emailed to ${d.county ? d.county + " County" : "the county"} (${to})`).catch(() => {});
  return { ok: true, to };
}

/* ---------- the report as a PDF (blank when d is null) ---------- */
export async function pdf(d, sigs = {}, o = {}) {
  const blank = !d; d = d || { status: {}, reading: {}, note: {} };
  const doc = await PDFLib.PDFDocument.create(), F = await doc.embedFont(PDFLib.StandardFonts.Helvetica), B = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold), c = (r, g, b) => PDFLib.rgb(r, g, b), ink = c(.1, .14, .09), green = c(.12, .24, .05), grey = c(.35, .4, .32), rule = c(.6, .66, .55);
  doc.setTitle("Florida ATU Biannual Maintenance Inspection Report"); const W = 612, M = 42, R = W - M; let pg, y;
  const safe = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[•·]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");
  const page = () => { pg = doc.addPage([W, 792]); y = 752; }, need = (h) => { if (y - h < 40) page(); };
  const T = (s, x, yy, size = 9.5, f = F, color = ink) => pg.drawText(safe(s).replace(/\n/g, " "), { x, y: yy, size, font: f, color }), line = (x1, x2, yy) => pg.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: .6, color: rule });
  const wrap = (s, w, size = 9.5) => { const out = []; for (const para of safe(s).split("\n")) { let cur = ""; for (let word of para.split(/\s+/)) { while (F.widthOfTextAtSize(word, size) > w) { let n = word.length; while (F.widthOfTextAtSize(word.slice(0, n), size) > w) n--; if (cur) { out.push(cur); cur = ""; } out.push(word.slice(0, n)); word = word.slice(n); } const t = cur ? cur + " " + word : word; if (F.widthOfTextAtSize(t, size) > w && cur) { out.push(cur); cur = word; } else cur = t; } out.push(cur); } return out; };
  const box = (on, label, x, yy) => { pg.drawRectangle({ x, y: yy - 1, width: 8.5, height: 8.5, borderWidth: .8, borderColor: ink }); if (on) { pg.drawLine({ start: { x: x + 1.5, y: yy + .5 }, end: { x: x + 7, y: yy + 6 }, thickness: 1.4, color: ink }); pg.drawLine({ start: { x: x + 7, y: yy + .5 }, end: { x: x + 1.5, y: yy + 6 }, thickness: 1.4, color: ink }); } T(label, x + 12, yy, 9); return x + 18 + F.widthOfTextAtSize(label, 9); };
  const head = (s) => { need(46); y -= 8; pg.drawRectangle({ x: M, y: y - 5, width: R - M, height: 17, color: c(.92, .96, .87) }); T(s, M + 5, y, 10, B, green); y -= 21; };
  const field = (label, v, x = M, x2 = R) => { T(label + ":", x, y, 9, B, grey); const a = x + B.widthOfTextAtSize(label + ":", 9) + 5; const L = wrap(v || "", x2 - a - 2); T(L[0] || "", a, y); line(a, x2, y - 3); return L.slice(1); };
  const row = (...f) => { const n = f.length, w = (R - M - 14 * (n - 1)) / n; let more = []; f.forEach(([l, v], i) => { const x = M + i * (w + 14), rest = field(l, v, x, x + w); if (rest.length) more.push([x, w, rest]); }); y -= 17; const deep = Math.max(0, ...more.map((m) => m[2].length)); for (let i = 0; i < deep; i++) { need(14); for (const [x, , r] of more) if (r[i]) T(r[i], x + 10, y); y -= 13; } };
  const area = (label, v) => { need(48); T(label + ":", M, y, 9, B, grey); y -= 14; const L = v ? wrap(v, R - M - 4) : blank ? ["", ""] : ["None"]; for (const s of L) { need(16); T(s, M + 2, y); line(M, R, y - 3); y -= 15; } y -= 3; };
  const md = (s) => (okDate(s) ? `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}` : s || "");
  const hm = (s) => { const m = /^(\d\d):(\d\d)$/.exec(s || ""); return m ? `${(+m[1] + 11) % 12 + 1}:${m[2]} ${+m[1] < 12 ? "AM" : "PM"}` : s; };
  page();
  T("FLORIDA ATU BIANNUAL MAINTENANCE INSPECTION REPORT", M, y, 14, B, green); y -= 14; T("Rule 62-6.012, F.A.C.  -  DEP MARS reporting", M, y, 9, F, grey); y -= 12; T("Septic Specialists LLC  -  2615 Dawin Rd N, Jacksonville, FL 32207  -  (904) 999-0087", M, y, 9, F, grey); y -= 8;
  if (o.voided) { T("VOID: " + o.voided, M, y - 8, 11, B, c(.75, .1, .1)); y -= 18; }
  head("1. PERMIT & PROPERTY IDENTIFICATION"); row(["OSTDS Operating Permit No. (DEP 4081)", d.op_permit]); row(["Construction Permit No. (if available)", d.con_permit]); row(["Property Owner / Lessee Name", d.owner]); row(["Service Address", d.address]); row(["City / State / ZIP", d.city], ["County", d.county]); row(["System Manufacturer & Model", d.model]); row(["Rated Capacity (GPD)", d.gpd]);
  head("2. MAINTENANCE ENTITY & CONTRACT INFORMATION"); row(["Maintenance Entity Name", blank ? "Septic Specialists LLC" : d.entity]); row(["DEP Maintenance Service Permit No. (DEP 4066)", d.me_permit]); row(["Technician / Operator Name", d.tech]); row(["License / Certification No.", d.license]); row(["Active Maintenance Contract Period", d.starts || d.ends ? `${md(d.starts)} to ${md(d.ends)}` : blank ? "____________________ to ____________________" : ""]);
  T("Inspection Type:", M, y, 9, B, grey); let x = M + 82; for (const [k, l] of Object.entries(KINDS)) x = box(d.kind === k, l, x, y) + 4; y -= 17; row(["Date of Inspection", md(d.date)], ["Time", hm(d.time)]);
  head("3. MECHANICAL, ELECTRICAL & TANK COMPONENT CHECKLIST"); const c1 = M + 4, c2 = M + 176, c3 = M + 306;
  T("Component", c1, y, 9, B, grey); T("Status", c2, y, 9, B, grey); T("Readings / Notes & Maintenance Performed", c3, y, 9, B, grey); y -= 5; line(M, R, y); y -= 12;
  for (const [k, label, reading, unit] of PARTS) { const L = wrap(label, c2 - c1 - 8, 9), notes = [...(reading ? [`${reading}: ${d.reading[k] || (blank ? "________" : "not taken")} ${d.reading[k] || blank ? unit : ""}`] : []), ...(d.note[k] ? wrap(d.note[k], R - c3 - 4, 9) : [])], h = Math.max(L.length, notes.length, 1) * 11 + 5; need(h + 4);
    L.forEach((s, i) => T(s, c1, y - i * 11, 9, B)); let bx = c2; for (const [v, l] of [["pass", "Pass"], ["fail", "Fail"], ["na", "N/A"]]) bx = box(d.status[k] === v, l, bx, y); notes.forEach((s, i) => T(s, c3, y - i * 11, 9)); y -= h - 2; line(M, R, y); y -= 12; }
  head("4. EFFLUENT VISUAL & COMPLIANCE SUMMARY"); row(["Effluent Clarity / Odor", d.clarity]); T("Overall System Status:", M, y, 9, B, grey); x = box(d.overall === "ok", "Operating in Compliance", M + 108, y); box(d.overall === "deficient", "Deficiency Found - Repair Required", x + 8, y); y -= 19;
  area("Repairs / Parts Replaced Today", d.repairs); area("Deficiencies Noted & Corrective Action Required (if any)", d.deficiencies); area("Owner Notification / Care Recommendations", d.advice);
  need(190); head("5. SIGNATURES & SUBMITTAL VERIFICATION");
  const sign = async (label, img, name, date) => { y -= 26; T(label + ":", M, y, 9, B, grey); const a = M + B.widthOfTextAtSize(label + ":", 9) + 6; if (img) { const p = await doc.embedPng(img), k = Math.min(170 / p.width, 34 / p.height); pg.drawImage(p, { x: a, y: y - 2, width: p.width * k, height: p.height * k }); } line(a, 420, y - 3); T("Date:", 432, y, 9, B, grey); T(date, 462, y); line(460, R, y - 3); if (name) T(name, a, y - 12, 8, F, grey); y -= 18; };
  await sign("Inspector Signature", sigs.tech, d.tech, md(d.date)); await sign("Owner / Representative Signature", sigs.owner, sigs.owner ? d.owner_name : "", sigs.owner ? md(d.date) : "");
  T("If owner unavailable:", M, y, 9, F, grey); x = box(d.owner_got === "door", "Left at door", M + 98, y); box(!!o.emailed_on, `Emailed to owner on ${o.emailed_on ? md(o.emailed_on) : "____________"}`, x + 8, y); y -= 19;
  T("DEP MARS Submission:", M, y, 9, B, grey); box(!!o.mars_on, `Logged in DEP MARS Portal     Date: ${o.mars_on ? md(o.mars_on) : "____________"}`, M + 210, y); y -= 17; T("County Health Dept Copy (if locally required):", M, y, 9, B, grey); box(!!o.county_on, `Submitted     Date: ${o.county_on ? md(o.county_on) : "____________"}`, M + 210, y);
  const ps = doc.getPages(); ps.forEach((p, i) => p.drawText(`Page ${i + 1} of ${ps.length}`, { x: R - 50, y: 22, size: 8, font: F, color: grey }));
  return doc.save();
}

export async function handleInspections(request, env, C, path, method, url, need, mayOpen) {
  let m; const send = (b, name) => new Response(b, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, no-store" } });
  if (path === "/inspections" && method === "GET") { need("jobs_all"); return json({ today: nyToday(), me_permit: C.cfg.me_permit || "", items: await all(env, "SELECT i.id, i.system_id, i.job_id, i.kind, i.done_on, i.tech, i.overall, i.mars_on, i.county_on, i.county_to, i.emailed_on, i.voided, json_extract(i.data, '$.county') AS county, json_extract(i.data, '$.owner_got') AS owner_got, s.address, c.name AS customer FROM svc_inspections i JOIN svc_systems s ON s.id = i.system_id LEFT JOIN crm_customers c ON c.id = s.customer_id ORDER BY i.done_on DESC, i.id DESC LIMIT 200") }); }
  if ((m = path.match(/^\/inspections\/(\d+)\/county$/))) { const i = await one(env, "SELECT * FROM svc_inspections WHERE id = ?", +m[1]); if (!i) throw new Stop("Not found.", 404); if (method === "POST") return json(await toCounty(env, C, i, await readJson(request)));
    if (method === "GET") { if (i.user_id !== C.user.id) need("jobs_all"); const d = parse(i.data, {}); return json({ county: d.county, to: countyEmail(C.cfg, d.county), sent: i.county_on, sent_to: i.county_to, can_edit: !!(C.perms.jobs_all && C.perms.texts), overall: d.overall, missing: missing(d) }); } }
  if (path === "/inspections/start" && method === "GET") return json(await start(env, C, url, mayOpen));
  if (path === "/inspections" && method === "POST") return json(await save(env, C, await readJson(request), mayOpen));
  if (path === "/inspections/blank.pdf" && method === "GET") return send(await pdf(null), "ATU inspection blank.pdf");
  if ((m = path.match(/^\/inspections\/(\d+)(\/pdf)?$/))) {
    const i = await one(env, "SELECT * FROM svc_inspections WHERE id = ?", +m[1]); if (!i) throw new Stop("Not found.", 404);
    if (m[2] && method === "GET") { if (i.user_id !== C.user.id) await mayOpen(env, C, await one(env, "SELECT * FROM svc_systems WHERE id = ?", i.system_id)); return send(await pdf(parse(i.data, null), parse(i.sigs, {}), i), `ATU inspection ${i.done_on}.pdf`); }
    if (!m[2] && method === "PATCH") {
      need("jobs_all", "jobs_edit"); const b = await readJson(request); if (i.voided) throw new Stop("That report was voided.", 409);
      if ("void" in b) { const why = clean(b.void, 200); if (!why) throw new Stop("Say why."); await run(env, "UPDATE svc_inspections SET voided = ? WHERE id = ?", `${why} (${C.user.name}, ${nyToday()})`, i.id);
        await run(env, "DELETE FROM svc_atu_visits WHERE id = ? AND due_on IS NULL", i.visit_id); await run(env, "UPDATE svc_atu_visits SET done_on = NULL, tech = NULL, work = NULL, job_id = NULL WHERE id = ?", i.visit_id); if (i.job_id) await systemNote(env, i.job_id, C.user, `ATU inspection report voided: ${why}`); return json({ ok: true }); }
      for (const k of ["mars_on", "county_on", "emailed_on"]) if (k in b) { if (b[k] && (!okDate(b[k]) || b[k] > nyToday())) throw new Stop("Check the date."); await run(env, `UPDATE svc_inspections SET ${k} = ? WHERE id = ?`, b[k] || null, i.id); }
      return json({ ok: true });
    }
  }
  return null;
}
