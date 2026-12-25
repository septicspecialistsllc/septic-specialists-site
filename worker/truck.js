/**
 * Septic Specialists – the pump truck: how full it is right now, the day's run with drive and dump times,
 * and where another pump-out fits. Part of /api/service/* (service.js does the login and permissions).
 *
 *   GET /truck                      live gauge (the page asks again every 15 seconds)
 *   GET /plan?day=                  the day's run, timed stop by stop
 *   GET /fit                        pump-outs that still need a time
 *   GET /fit?job= | ?address=&gallons=   best openings in the next days
 *
 * How full: gallons from pick-ups logged and not dumped yet. There is no sensor, so it's as current as the last pick-up logged.
 * Drive times: OSRM (OpenStreetMap roads, no live traffic) plus the "truck and traffic" percentage in Settings, kept in svc_drives.
 * Nothing here changes a booking or messages a customer.
 */
import { all, one, run, okDate, intOrNull, addrKey, Stop } from "./service.js";
import { clean } from "./permits.js";
import { TYPES, syncWork } from "./workorders.js";
import { nyToday, addDays } from "./staff.js";
import { getSetting, setSetting, myStaff } from "./crm.js";

export const TRUCK_SCHEMA = [`CREATE TABLE IF NOT EXISTS svc_drives (k TEXT PRIMARY KEY, mins REAL NOT NULL, miles REAL NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')))`];
const SHOP = "2615 Dawin Rd N, Jacksonville, FL 32207";
const nowMin = () => { const t = new Date().toLocaleString("sv-SE", { timeZone: "America/New_York" }); return +t.slice(11, 13) * 60 + +t.slice(14, 16); };
const toMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3, 5), hhmm = (m) => { m = Math.max(0, Math.round(m)); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const street = (a) => String(a || "").split(",")[0], norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Bookings parked on the "Holding" person don't have a driver yet.
const holding = (name) => !name || /^holding\b/i.test(name);

/* ------------------------------------------------------------------ places and drive times */

async function getJson(u, ms) { const c = new AbortController(), t = setTimeout(() => c.abort(), ms); try { const r = await fetch(u, { signal: c.signal, headers: { "User-Agent": "SepticSpecialists-CRM/1.0 (info@septicspecialistsllc.com)" } }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); } finally { clearTimeout(t); } }
async function geocode(env, address) {
  try { const g = await getJson(`${env.GEOCODER_URL || "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"}?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`, 6000), m = g.result.addressMatches[0]; return m ? { lat: m.coordinates.y, lng: m.coordinates.x } : null; }
  catch (e) { console.log("truck geocode", String(e)); return null; }
}
let geoWait = 0;
async function savedPoint(env, key, address) {
  try { const p = JSON.parse((await getSetting(env, key)) || "null"); if (p && p.lat && (key === "shop_point" || p.addr === address)) return { lat: p.lat, lng: p.lng }; } catch {}
  if (Date.now() < geoWait) return null;
  const g = await geocode(env, address); if (!g) { geoWait = Date.now() + 6e4; return null; }
  await setSetting(env, key, JSON.stringify({ addr: address, ...g })); return g;
}
async function places(env) {
  const f = await one(env, "SELECT name, address FROM crm_suppliers WHERE kind = 'dump' AND active = 1 ORDER BY (name LIKE '%JEA%') DESC, name LIMIT 1");
  const [shop, at] = await Promise.all([savedPoint(env, "shop_point", SHOP), f && f.address ? savedPoint(env, "dump_point", f.address) : null]);
  return { shop, dump: f ? { name: f.name, address: f.address, ...(at || {}) } : null };
}
const pk = (p) => `${(+p.lat).toFixed(4)},${(+p.lng).toFixed(4)}`;
const straight = (a, b) => { const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2; return 7917.5 * Math.asin(Math.sqrt(x)); };
let roadWait = 0;
// Returns (a, b) => { min, miles }. Anything the road service can't answer is guessed from the straight line and marked rough.
async function drives(env, points, pad) {
  const P = [...new Map(points.filter((p) => p && p.lat && p.lng).map((p) => [pk(p), p])).values()].slice(0, 60), keys = P.flatMap((a) => P.filter((b) => b !== a).map((b) => pk(a) + ">" + pk(b))), got = new Map();
  if (keys.length) for (const r of await all(env, "SELECT k, mins, miles FROM svc_drives WHERE k IN (SELECT value FROM json_each(?))", JSON.stringify(keys))) got.set(r.k, r);
  if (keys.some((k) => !got.has(k)) && Date.now() > roadWait) {
    const path = P.map((p) => `${(+p.lng).toFixed(5)},${(+p.lat).toFixed(5)}`).join(";"); let t = null;
    for (const base of env.OSRM_TABLE_URL ? [env.OSRM_TABLE_URL] : ["https://router.project-osrm.org/table/v1/driving/", "https://routing.openstreetmap.de/routed-car/table/v1/driving/"]) {
      try { t = await getJson(`${base}${path}?annotations=duration,distance`, 6000); if (t && t.durations && t.distances) break; t = null; } catch (e) { console.log("drive table", base, String(e)); }
    }
    if (t) {
      const rows = []; P.forEach((a, i) => P.forEach((b, j) => { const s = t.durations[i][j], d = t.distances[i][j]; if (i !== j && s !== null && d !== null) { const r = { k: pk(a) + ">" + pk(b), mins: +(s / 60).toFixed(1), miles: +(d / 1609.344).toFixed(1) }; rows.push(r); got.set(r.k, r); } }));
      await run(env, "INSERT OR REPLACE INTO svc_drives (k, mins, miles) SELECT json_extract(value, '$.k'), json_extract(value, '$.mins'), json_extract(value, '$.miles') FROM json_each(?)", JSON.stringify(rows));
    } else roadWait = Date.now() + 6e4;
  }
  return (a, b) => {
    if (!a || !b || !a.lat || !b.lat) return { min: 0, miles: 0, rough: true }; if (pk(a) === pk(b)) return { min: 0, miles: 0 };
    const r = got.get(pk(a) + ">" + pk(b)); if (r) return { min: Math.round(r.mins * (1 + pad / 100)), miles: r.miles };
    const m = straight(a, b) * 1.35; return { min: Math.round(m / 32 * 60 * (1 + pad / 100)), miles: +m.toFixed(1), rough: true };
  };
}

/* ------------------------------------------------------------------ what's booked, and how many gallons to expect */

const visitSql = (where) => `SELECT v.id, v.start_at, v.end_at, v.staff_id, v.checked_in_at, v.checked_out_at, t.name AS staff, t.user_id, j.id AS job_id, j.job_no, j.status, j.site_address, j.lat, j.lng, c.name AS customer, w.id AS wo_id, w.seq AS wo_seq, w.status AS wo_status
  FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_staff t ON t.id = v.staff_id LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_categories k ON k.id = j.category_id LEFT JOIN crm_work_orders w ON w.id = v.wo_id
  WHERE v.active = 1 AND j.active = 1 AND (v.kind = 'pump' OR (k.name LIKE 'Pump%' AND ifnull(v.kind, 'job') = 'job')) AND ${where} ORDER BY v.start_at, v.id`;
// Best guess first: the tank record, then what we pumped there last time, then the job's line items, then the usual stop.
async function withGallons(env, C, rows) {
  if (!rows.length) return rows;
  const keys = JSON.stringify([...new Set(rows.map((r) => addrKey(r.site_address)))]), jobs = JSON.stringify([...new Set(rows.map((r) => r.job_id))]);
  const [tanks, past, items] = await Promise.all([all(env, "SELECT addr_key, tank_gallons, dosing_gallons, lid_note, access_note FROM svc_systems WHERE active = 1 AND addr_key IN (SELECT value FROM json_each(?))", keys),
    all(env, "SELECT address, collected_on, SUM(gallons) AS gallons FROM svc_hauls WHERE voided IS NULL GROUP BY address, collected_on ORDER BY collected_on DESC LIMIT 1500"),
    all(env, "SELECT job_id, name, qty FROM crm_job_items WHERE active = 1 AND qty > 0 AND job_id IN (SELECT value FROM json_each(?))", jobs)]);
  const T = new Map(tanks.map((t) => [t.addr_key, t])), H = new Map(); for (const h of past) if (!H.has(addrKey(h.address))) H.set(addrKey(h.address), h.gallons);
  return rows.map((r) => {
    const key = addrKey(r.site_address), t = T.get(key) || {}, rec = t.tank_gallons ? t.tank_gallons + (t.dosing_gallons || 0) : 0;
    let line = 0; for (const i of items) if (i.job_id === r.job_id) { const m = /pump|additional/i.test(i.name) && i.name.match(/(\d[\d,]{2,6})\s*gal/i); if (m) line += parseInt(m[1].replace(/,/g, ""), 10) * (/additional/i.test(i.name) ? i.qty : 1); }
    if (line > 20000) line = 0;
    return { ...r, lid_note: t.lid_note || null, access_note: t.access_note || null, gallons: Math.round(rec || H.get(key) || line || C.cfg.stop_gallons), from: rec ? "tank record" : H.get(key) ? "last pump-out" : line ? "the job" : "a guess" };
  });
}
// Two people booked on one job is still one stop.
function stopsOf(rows) {
  const out = [];
  for (const r of rows) { if (holding(r.staff)) continue; const x = out.find((o) => o.job_id === r.job_id && r.start_at < o.end_at); if (x) { x.visit_ids.push(r.id); x.people.push(r.staff_id); if (!x.staff.includes(r.staff)) x.staff += ", " + r.staff; x.checked_in_at ||= r.checked_in_at; x.checked_out_at ||= r.checked_out_at; } else out.push({ ...r, visit_ids: [r.id], people: [r.staff_id] }); }
  return out.map((s) => ({ ...s, ws: toMin(s.start_at.slice(11, 16)), we: s.end_at.slice(0, 10) > s.start_at.slice(0, 10) ? 1439 : toMin(s.end_at.slice(11, 16)) }));
}

/* ------------------------------------------------------------------ trucks */

const truckList = (cfg) => (cfg.trucks && cfg.trucks.length ? cfg.trucks : [{ name: "", gallons: cfg.truck_gallons }]);
async function onBoard(env, cfg) {
  const open = await all(env, "SELECT id, address, gallons, truck, driver, user_id, job_id, collected_on, created_at FROM svc_hauls WHERE load_id IS NULL AND voided IS NULL ORDER BY id");
  const last = await one(env, "SELECT truck, driver, created_at FROM svc_loads ORDER BY id DESC LIMIT 1"), L = truckList(cfg), many = L.length > 1;
  const trucks = L.map((t) => { const h = many ? open.filter((x) => norm(x.truck) === norm(t.name)) : open, n = h[h.length - 1]; return { name: t.name || (n && n.truck) || (last && last.truck) || "", cap: t.gallons, on: h.reduce((s, x) => s + x.gallons, 0), hauls: h, updated_at: n ? n.created_at : last && last.created_at, updated_by: n ? n.driver : last && last.driver }; });
  if (many) { const lost = open.filter((x) => !L.some((t) => norm(t.name) === norm(x.truck))); if (lost.length) trucks.push({ name: "Not matched to a truck", stray: true, cap: 0, on: lost.reduce((s, x) => s + x.gallons, 0), hauls: lost }); }
  return trucks;
}
// One truck: every pump-out is its run. More than one: a driver's stops go to the truck that driver logged last.
async function split(env, trucks, stops) {
  const T = trucks.filter((t) => !t.stray); if (T.length === 1) return [stops];
  const last = new Map((await all(env, "SELECT user_id, truck, MAX(id) FROM svc_hauls WHERE voided IS NULL AND user_id IS NOT NULL GROUP BY user_id")).map((r) => [r.user_id, norm(r.truck)]));
  return T.map((t, i) => stops.filter((s) => { const k = T.findIndex((x) => norm(x.name) === last.get(s.user_id)); return (k < 0 ? 0 : k) === i; }));
}

/* ------------------------------------------------------------------ timing a run */

// Decides where to dump: as few dumps as possible (each one is billed as a full truck), then the least driving.
function dumpPoints(E, stops, from, on) {
  const memo = new Map(), at = (i) => (i < 0 ? from : stops[i]);
  const go = (i, load) => {
    const k = i + "|" + load; if (memo.has(k)) return memo.get(k);
    let r;
    if (i === stops.length) { const home = E.shop ? E.d(at(i - 1), E.shop).min : 0; r = load && E.endDump && E.cap - load < E.minRoom ? { cost: 300 + E.d(at(i - 1), E.dump).min + (E.shop ? E.d(E.dump, E.shop).min : 0), dump: true } : { cost: home, dump: false }; }
    else {
      const g = Math.min(stops[i].gallons, E.cap), stay = load + g <= E.cap ? E.d(at(i - 1), stops[i]).min + go(i + 1, load + g).cost : Infinity, trip = load ? 300 + E.d(at(i - 1), E.dump).min + E.d(E.dump, stops[i]).min + go(i + 1, g).cost : Infinity;
      r = trip < stay ? { cost: trip, dump: true } : { cost: stay, dump: false };
    }
    memo.set(k, r); return r;
  };
  go(0, on); const out = []; let load = on; for (let i = 0; i <= stops.length; i++) { const d = memo.get(i + "|" + load).dump; out.push(d); if (i < stops.length) load = (d ? 0 : load) + Math.min(stops[i].gallons, E.cap); } return out;
}
// E: { d, shop, dump, cap, minRoom, closed, pumpMin, dumpMin, endDump = empty a nearly full truck before going home }. now = null for a day that hasn't started.
// The cheapest dump times come first. If they put a dump after closing or make a customer late, every other set of dump times is tried,
// including going home nearly full and dumping in the morning.
export function timeRun(E, list, opt) {
  const base = runOnce(E, list, opt), hurt = (r) => r.legs.filter((l) => l.hours).length * 1e6 + r.legs.reduce((a, l) => a + (l.late || 0), 0) * 1e3 + r.dumps * 300 + r.drive + (E.endDump && r.end_on && E.cap - r.end_on < E.minRoom ? 400 : 0), n = base.stops;
  if (E.quick || n > 7 || E.closed || !base.legs.some((l) => l.hours || l.late)) return base;
  let best = base; for (let m = 0; m < 2 ** (n + 1); m++) { const r = runOnce(E, list, opt, Array.from({ length: n + 1 }, (_, i) => !!(m >> i & 1))); if (r && hurt(r) < hurt(best)) best = r; } return best;
}
function runOnce(E, list, { from, on, now = null, fresh = true }, forced) {
  // A tank bigger than the truck takes more than one trip.
  let stops = list.flatMap((s) => { if (s.gallons <= E.cap || E.closed) return [s]; const n = Math.ceil(s.gallons / E.cap); return Array.from({ length: n }, (_, i) => ({ ...s, gallons: i < n - 1 ? E.cap : s.gallons - E.cap * (n - 1), part: i + 1, parts: n })); });
  const nofit = [], canDump = !E.closed && E.dump && E.dump.lat; let load = on;
  if (!canDump) stops = stops.filter((s) => { if (load + s.gallons > E.cap) { nofit.push(s); return false; } load += s.gallons; return true; });
  if (forced && !canDump) return null;
  if (forced) { let l = on; for (let i = 0; i <= stops.length; i++) { if (forced[i]) { if (!l) return null; l = 0; } if (i < stops.length && (l += stops[i].gallons) > E.cap) return null; } }
  const D = forced || (canDump ? dumpPoints(E, stops, from, on) : stops.map(() => false).concat(false)), legs = []; let t, at = from, mins = 0, miles = 0, dumps = 0, rough = false; load = on;
  const go = (to) => { const x = E.d(at, to); if (x.rough) rough = true; mins += x.min; miles += x.miles; at = to; return x; };
  const lead = !stops.length ? 0 : D[0] ? E.d(from, E.dump).min + E.dumpMin + E.d(E.dump, stops[0]).min : E.d(from, stops[0]).min;
  const first = stops.length ? (stops[0].ws ?? E.dayStart) - lead : now ?? E.dayStart; t = now === null ? first : fresh ? Math.max(now, first) : now;
  // No point getting to the dump station before it opens.
  if (D[0] && E.open) t = Math.max(t, toMin(E.open) - E.d(from, E.dump).min);
  const leave = t;
  const dump = () => { const x = go(E.dump), eta = Math.max(t + x.min, E.open ? toMin(E.open) : 0); t = eta + E.dumpMin; dumps++; legs.push({ dump: true, name: E.dump.name, address: E.dump.address, drive: x.min, miles: x.miles, eta: hhmm(eta), done: hhmm(t), gallons: load, hours: (E.close && t > toMin(E.close)) || undefined }); load = 0; };
  stops.forEach((s, i) => {
    if (D[i]) dump();
    const x = go(s), eta = t + x.min, start = s.ws === undefined || s.ws === null ? eta : Math.max(eta, s.ws); load += s.gallons;
    const work = s.here !== undefined ? Math.max(5, E.pumpMin - s.here) : E.pumpMin; t = start + work;
    const late = s.we !== undefined && s.we !== null && eta > s.we;
    legs.push({ ...slim(s), drive: x.min, miles: x.miles, eta: hhmm(eta), wait: Math.max(0, start - eta), begin: hhmm(start), leave: hhmm(t), on: load, late: late ? eta - s.we : 0, here: s.here !== undefined, suggest: late && eta < 1380 ? hhmm(Math.floor(eta / 30) * 30) : null });
  });
  if (D[stops.length]) dump();
  const finish = t; let home = null; if (E.shop && legs.length) { const x = go(E.shop); home = { drive: x.min, miles: x.miles, eta: hhmm(t + x.min) }; }
  return { stops: stops.length, legs, home, leave: hhmm(leave), finish, drive: mins, miles: Math.round(miles), dumps, end_on: load, nofit: nofit.map(slim), rough };
}
const slim = (s) => ({ job_id: s.job_id, job_no: s.job_no, no: s.wo_seq ? `${s.job_no}-${s.wo_seq}` : String(s.job_no ?? ""), with: s.with, pump_done: s.wo_status === "Done", customer: s.customer, site_address: s.site_address, lat: s.lat, lng: s.lng, staff: s.staff, visit_ids: s.visit_ids, start_at: s.start_at, end_at: s.end_at, gallons: s.gallons, from: s.from, lid_note: s.lid_note, access_note: s.access_note, part: s.part, parts: s.parts, isNew: s.isNew });
// Would another order save real time? Only checked for up to 6 stops.
function better(E0, stops, opt, base) {
  const E = { ...E0, quick: true };
  if (stops.length < 2 || stops.length > 6 || stops[0].here !== undefined) return null; const free = stops.map((s) => ({ ...s, ws: null, we: null })), cost = (r) => r.drive + r.dumps * E.dumpMin; let best = null;
  const walk = (left, done) => { if (!left.length) { const r = timeRun(E, done, opt); if (!best || cost(r) < cost(best.r)) best = { r, done }; return; } left.forEach((s, i) => walk([...left.slice(0, i), ...left.slice(i + 1)], [...done, s])); };
  walk(free, []); const save = cost(base) - cost(best.r); return save >= 15 ? { save, order: best.done.map((s) => street(s.site_address)) } : null;
}

/* ------------------------------------------------------------------ the days */

const closedOn = (cfg, day) => (cfg.dump_closed || []).includes(day);
const env0 = (C, P, d, cap, day) => ({ d, shop: P.shop, dump: P.dump, cap, minRoom: Math.min(C.cfg.stop_gallons, cap), closed: closedOn(C.cfg, day), pumpMin: C.cfg.pump_minutes, dumpMin: C.cfg.dump_minutes, dayStart: toMin(C.cfg.day_start), dayEnd: toMin(C.cfg.day_end), open: C.cfg.dump_open, close: C.cfg.dump_close });

// Everything from today through `last`, day by day, so what's left on the truck carries into the next day.
async function outlook(env, C, last) {
  const today = nyToday(), P = await places(env), trucks = await onBoard(env, C.cfg), T = trucks.filter((t) => !t.stray);
  const rows = await withGallons(env, C, stopsOf(await all(env, visitSql("v.start_at >= ? AND v.start_at < ?"), today, addDays(last, 1))));
  const pulled = await all(env, "SELECT h.id, h.job_id, h.address, h.gallons, h.truck, h.created_at, h.load_id, l.discharged_at, j.lat, j.lng FROM svc_hauls h LEFT JOIN svc_loads l ON l.id = h.load_id LEFT JOIN crm_jobs j ON j.id = h.job_id WHERE h.voided IS NULL AND h.collected_on = ? ORDER BY h.id", today);
  const loads = await all(env, "SELECT id, truck, facility, discharged_at, gallons FROM svc_loads WHERE discharged_at >= ? AND discharged_at < ? ORDER BY discharged_at", today, addDays(today, 1));
  const days = []; for (let d = today; d <= last; d = addDays(d, 1)) days.push(d);
  const carry = T.map((t) => t.on), out = {};
  for (const day of days) {
    const runs = await split(env, trucks, rows.filter((r) => r.start_at.startsWith(day))); out[day] = [];
    for (let i = 0; i < T.length; i++) {
      const all0 = runs[i], done = [], missed = [], left = []; let from = P.shop, now = null, fresh = true;
      if (day === today) {
        now = nowMin();
        for (const s of all0) { const h = pulled.filter((x) => (x.job_id ? x.job_id === s.job_id : addrKey(x.address) === addrKey(s.site_address)));
          if (h.length && done.some((x) => x.job_id === s.job_id)) continue; if (h.length) done.push({ ...slim(s), pumped: h.reduce((a, x) => a + x.gallons, 0) }); else if (s.checked_out_at || s.status === "Completed" || s.wo_status === "Done" || now > s.we + 60) missed.push(slim(s)); else { if (s.checked_in_at && s.checked_in_at.startsWith(today)) s.here = Math.max(0, now - toMin(s.checked_in_at.slice(11, 16))); left.push(s); } }
        const at = left.find((s) => s.here !== undefined), ours = (x) => T.length === 1 || norm(x.truck) === norm(T[i].name), last = pulled.filter(ours).pop(), ld = loads.filter(ours).pop();
        if (at) { left.splice(left.indexOf(at), 1); left.unshift(at); from = at; fresh = false; } else if (last && !last.discharged_at) { if (last.lat && last.lng) from = last; } else if (ld && P.dump && P.dump.lat) from = P.dump;
      } else left.push(...all0);
      const placed = left.filter((s) => s.lat && s.lng), nomap = left.filter((s) => !(s.lat && s.lng));
      out[day].push({ i, truck: T[i].name, cap: T[i].cap, from, now, fresh, start_on: carry[i], stops: placed, nomap, done, missed });
    }
    const day0 = out[day]; for (const r of day0) { const d = await drives(env, [P.shop, P.dump, r.from, ...r.stops], C.cfg.drive_pad); r.E = env0(C, P, d, r.cap, day); r.E.endDump = r.stops.length > 0 || (r.now !== null && r.now < r.E.dayEnd); r.opt = { from: r.from, on: r.start_on, now: r.now, fresh: r.fresh }; r.run = timeRun(r.E, r.stops, r.opt); carry[r.i] = r.run.end_on + r.nomap.reduce((a, s) => a + s.gallons, 0); if (carry[r.i] > r.cap) carry[r.i] = 0; }
  }
  return { today, P, trucks, out };
}
const upcomingClosed = (cfg, today) => (cfg.dump_closed || []).filter((d) => d >= today && d <= addDays(today, 7)).sort();
const seesAll = (C) => C.perms.schedule || C.perms.jobs_all;
async function mine(env, C) { if (seesAll(C)) return () => true; const me = await myStaff(env, C.user); return (s) => !!me && s.people.includes(me.id); }

async function gauge(env, C) {
  const O = await outlook(env, C, nyToday()), ok = await mine(env, C), J = O.out[O.today];
  return { at: new Date().toISOString(), today: O.today, dump: O.P.dump && O.P.dump.name, closed: upcomingClosed(C.cfg, O.today), trucks: O.trucks.map((t, i) => {
    const o = { name: t.name, cap: t.cap, on: t.on, room: Math.max(0, t.cap - t.on), pickups: t.hauls.length, updated_at: t.updated_at, updated_by: t.updated_by, stray: t.stray }; if (t.stray) return o;
    const r = J[i], n = r.stops[0], see = n && ok(n); if (n) { const l = r.run.legs.find((x) => !x.dump); o.next = { gallons: n.gallons, fits: t.on + n.gallons <= t.cap, guess: n.from === "a guess", address: see ? street(n.site_address) : null, eta: l ? l.eta : null }; }
    if (t.on && O.P.dump && O.P.dump.lat && r.from) { const x = r.E.d(r.from, O.P.dump); if (x.min) o.to_dump = { min: x.min, miles: x.miles }; }
    return o; }) };
}

function mapsLink(P, r) {
  const L = r.run.legs; if (!L.length) return null; const pt = (p) => `${p.lat},${p.lng}`, pts = L.map((l) => (l.dump ? P.dump : l)).filter((p) => p && p.lat), end = P.shop || pts[pts.length - 1];
  return { url: "https://www.google.com/maps/dir/?" + new URLSearchParams({ api: 1, travelmode: "driving", ...(r.now === null && P.shop ? { origin: pt(P.shop) } : {}), destination: pt(end), waypoints: (P.shop ? pts : pts.slice(0, -1)).slice(0, 9).map(pt).join("|") }), partial: pts.length > 9 };
}
async function plan(env, C, url) {
  const day = url.searchParams.get("day") || nyToday(); if (!okDate(day)) throw new Stop("Pick a day."); const today = nyToday();
  if (day < today) throw new Stop("Pick today or a later day. Past pick-ups are in the hauling log."); if (day > addDays(today, 60)) throw new Stop("Pick a day in the next 60 days.");
  const O = await outlook(env, C, day), ok = await mine(env, C);
  // Who else is on the same job that day (a service tech for a pump change, the install crew).
  const crew = await all(env, `SELECT v.job_id, v.start_at, s.name AS staff, j.job_no, w.seq, w.type FROM crm_visits v JOIN crm_work_orders w ON w.id = v.wo_id JOIN crm_jobs j ON j.id = v.job_id LEFT JOIN crm_staff s ON s.id = v.staff_id WHERE v.active = 1 AND w.type <> 'pump' AND w.status = 'Open' AND v.start_at >= ? AND v.start_at < ? ORDER BY v.start_at`, day, addDays(day, 1));
  for (const r of O.out[day]) for (const x of [...r.stops, ...r.run.legs, ...r.done, ...r.missed, ...r.nomap]) { const L = crew.filter((c) => c.job_id === x.job_id); if (x.job_id && L.length) x.with = L.map((c) => ({ no: `${c.job_no}-${c.seq}`, label: TYPES[c.type], staff: c.staff, at: c.start_at })); }
  const runs = O.out[day].filter((r) => seesAll(C) || [...r.stops, ...r.nomap].some(ok)).map((r) => ({ truck: r.truck, cap: r.cap, start_on: r.start_on, ...r.run, finish: hhmm(r.run.finish), over: r.run.legs.length > 0 && r.run.finish > r.E.dayEnd, nomap: r.nomap.map(slim), done: r.done, missed: r.missed, better: better(r.E, r.stops, r.opt, r.run), map: mapsLink(O.P, r) }));
  const wait = C.perms.schedule ? (await all(env, visitSql("v.start_at >= ? AND v.start_at < ?"), day, addDays(day, 1))).filter((r) => holding(r.staff)).map((r) => ({ job_id: r.job_id, job_no: r.job_no, customer: r.customer, site_address: r.site_address, start_at: r.start_at })) : [];
  return { day, today, runs, waiting: [...new Map(wait.map((w) => [w.job_id, w])).values()], closed: closedOn(C.cfg, day), dump: O.P.dump && { name: O.P.dump.name, address: O.P.dump.address, mapped: !!O.P.dump.lat }, fee: C.cfg.dump_fee_jea, can_move: C.perms.schedule && !!C.apps.crm, uses: { pump: C.cfg.pump_minutes, dump: C.cfg.dump_minutes, pad: C.cfg.drive_pad } };
}

async function fit(env, C, url) {
  const id = intOrNull(url.searchParams.get("job")), typed = clean(url.searchParams.get("address"), 200), today = nyToday();
  if (!id && !typed) {
    const rows = await all(env, `SELECT j.id AS job_id, j.job_no, j.site_address, j.lat, j.lng, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id LEFT JOIN crm_categories k ON k.id = j.category_id WHERE j.active = 1 AND ((j.status = 'Work Order' AND k.name LIKE 'Pump%' AND NOT EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'pump' AND w.status = 'Done')) OR EXISTS (SELECT 1 FROM crm_work_orders w WHERE w.job_id = j.id AND w.type = 'pump' AND w.status = 'Open'))
      AND NOT EXISTS (SELECT 1 FROM crm_visits v LEFT JOIN crm_staff t ON t.id = v.staff_id LEFT JOIN crm_work_orders w ON w.id = v.wo_id WHERE v.job_id = j.id AND v.active = 1 AND v.start_at >= ? AND t.name NOT LIKE 'Holding%' AND (w.type = 'pump' OR w.id IS NULL)) ORDER BY j.updated_at DESC LIMIT 80`, today);
    return { jobs: (await withGallons(env, C, rows)).map((r) => ({ job_id: r.job_id, job_no: r.job_no, customer: r.customer, site_address: r.site_address, gallons: r.gallons, from: r.from, mapped: !!(r.lat && r.lng) })), can_book: C.perms.schedule && !!C.apps.crm };
  }
  let s;
  if (id) { s = await one(env, "SELECT j.id AS job_id, j.job_no, j.site_address, j.lat, j.lng, c.name AS customer FROM crm_jobs j LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.id = ? AND j.active = 1", id); if (!s) throw new Stop("That job is gone.", 404); [s] = await withGallons(env, C, [s]); }
  else { [s] = await withGallons(env, C, [{ job_id: 0, site_address: typed }]); }
  if (!(s.lat && s.lng)) { const g = await geocode(env, s.site_address); if (!g) throw new Stop("Couldn't find that address on the map. Check the street, city and ZIP."); Object.assign(s, g); }
  const gal = intOrNull(url.searchParams.get("gallons")); if (gal !== null) { if (gal < 1 || gal > 20000) throw new Stop("Check the gallons."); s.gallons = gal; s.from = "you typed it"; }
  const O = await outlook(env, C, addDays(today, 12)), found = [];
  for (const [n, day] of Object.keys(O.out).entries()) {
    if (new Date(day + "T12:00:00Z").getUTCDay() === 0 || closedOn(C.cfg, day)) continue;
    for (const r of O.out[day]) {
      if (r.stops.some((x) => x.job_id === s.job_id && s.job_id)) continue;
      if (day === today && r.now > r.E.dayEnd - 60) continue;
      const d = await drives(env, [O.P.shop, O.P.dump, r.from, ...r.stops, s], C.cfg.drive_pad), E = { ...r.E, d, endDump: true }, base = timeRun(E, r.stops, r.opt), wasLate = new Map(base.legs.filter((l) => !l.dump).map((l) => [l.job_id, l.late]));
      for (let i = 0; i <= r.stops.length; i++) {
        if (i === 0 && r.stops[0] && r.stops[0].here !== undefined) continue;
        const list = [...r.stops.slice(0, i), { ...s, isNew: true, ws: i === 0 && day !== today ? E.dayStart : null, we: null }, ...r.stops.slice(i)], x = timeRun(E, list, r.opt), me = x.legs.find((l) => l.isNew);
        if (!me || x.nofit.length > base.nofit.length || toMin(me.begin) < E.dayStart || x.legs.some((l) => l.isNew && toMin(l.leave) > E.dayEnd)) continue;
        if (x.legs.some((l) => !l.dump && !l.isNew && l.late > (wasLate.get(l.job_id) || 0)) || (x.legs.some((l) => l.hours) && !base.legs.some((l) => l.hours))) continue;
        const pos = x.legs.indexOf(me), before = x.legs.slice(0, pos).filter((l) => !l.dump).pop(), start = Math.floor(toMin(me.begin) / 30) * 30, extra = x.drive - base.drive, dumps = x.dumps - base.dumps;
        found.push({ day, truck: r.truck, arrive: me.begin, start: hhmm(start), end: hhmm(start + 120), extra, dumps, dump_before: !!(x.legs[pos - 1] && x.legs[pos - 1].dump), after: before ? street(before.site_address) : null, others: r.stops.length, finish: hhmm(x.finish), over: x.finish > E.dayEnd, staff_id: r.stops[0] ? r.stops[0].people[0] : null, staff: r.stops[0] ? r.stops[0].staff.split(", ")[0] : null, score: extra + dumps * 45 + n * 4 + (x.finish > E.dayEnd ? 60 : 0) });
      }
    }
  }
  found.sort((a, b) => a.score - b.score); const slots = []; for (const f of found) if (slots.length < 5 && slots.filter((x) => x.day === f.day).length < 2) slots.push(f);
  const who = await all(env, `SELECT t.id, t.name, COUNT(v.id) n FROM crm_staff t LEFT JOIN crm_visits v ON v.staff_id = t.id AND v.active = 1 AND v.start_at >= ? AND v.job_id IN (SELECT j.id FROM crm_jobs j JOIN crm_categories k ON k.id = j.category_id WHERE k.name LIKE 'Pump%') WHERE t.active = 1 AND t.on_schedule = 1 AND t.name NOT LIKE 'Holding%' GROUP BY t.id ORDER BY n DESC, t.name`, addDays(today, -90));
  return { stop: { job_id: s.job_id, job_no: s.job_no, customer: s.customer, site_address: s.site_address, gallons: s.gallons, from: s.from }, slots, staff: who.map((w) => ({ id: w.id, name: w.name })), can_book: !!s.job_id && C.perms.schedule && !!C.apps.crm };
}

export async function handleTruck(env, C, path, url, need) {
  if (path === "/truck") return gauge(env, C);
  if (path === "/plan" || path === "/fit") await syncWork(env);
  if (path === "/plan") return plan(env, C, url);
  if (path === "/fit") { need("schedule"); return fit(env, C, url); }
  return null;
}
