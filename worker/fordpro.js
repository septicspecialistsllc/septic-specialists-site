/**
 * Ford Pro Telematics → our GPS feed (the Fleet map and the CRM dispatch map).
 *
 * Ford Telematics REST API V2 (developerportal.ford.com → Technical Docs):
 *   POST https://api.fordpro.com/vehicle-status-api/token          form clientId, clientSecret → access_token
 *        (expires_in is a clock time in epoch ms; tokens last 5 minutes)
 *   GET  /vehicle-status-api/v3/vehicles?page=1&size=500             enrolled vehicles: vehicleUuid, vin, vehicleName
 *   GET  /vehicle-status-api/v2/vehicles/:vehicleUuid/status?signalFilter=a,b  (no filter = every signal)
 *        (a signal name Ford doesn't know fails the whole request with 400 "Invalid filters provided: [name]")
 *   Rate limit 100 requests/second per client.
 *
 * Credentials: a service account from developerportal.ford.com → Credential Management, kept in Cloudflare
 * secrets FORDPRO_CLIENT_ID / FORDPRO_CLIENT_SECRET (never in the database). The service account's API user
 * must be able to see the vehicles in Fleet Marketplace (groups), and each VIN must be on a paid Telematics product.
 *
 * Each Ford becomes GPS device "ford:<VIN>", linked by VIN to its truck in Fleet. Pulled every 5 minutes by the
 * cron, and at most once a minute while someone has a map open. Everything Ford sends is kept (latest values only) in
 * fleet_ford and shown on the truck's profile; the odometer also updates the truck's miles, which drives its service reminders.
 */
const HOST = "https://api.fordpro.com/vehicle-status-api";
const SIGNALS = ["position", "heading", "odometer", "speed", "ignition", ...["ignition status", "fuel level", "fuel range", "oil life", "oil life remaining", "tire pressure",
  "tire pressure status", "battery voltage", "battery charge", "coolant temp", "engine coolant temp", "engine speed", "engine hours", "engine idle hours", "outside temperature",
  "ambient temp", "def level", "diesel exhaust fluid level", "indicators", "indicator lights", "warning lights", "diagnostic trouble codes", "door status", "door lock status",
  "gear lever position", "parking brake status", "seat belt status", "brake fluid", "washer fluid", "trip fuel economy", "xev battery state of charge", "xev battery range"]
  .flatMap((x) => [x.replace(/ /g, "_"), x.replace(/ (\w)/g, (_, c) => c.toUpperCase())])].filter((x, i, a) => a.indexOf(x) === i);
const getS = async (env, k) => { const r = await env.DB.prepare("SELECT value FROM fleet_settings WHERE key = ?").bind(k).first(); return r ? r.value : null; };
const setS = (env, k, v) => (v === null || v === undefined || v === ""
  ? env.DB.prepare("DELETE FROM fleet_settings WHERE key = ?").bind(k).run()
  : env.DB.prepare("INSERT INTO fleet_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v)).run());
const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const toUtc = (t) => { const ms = Date.parse(t); return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 19).replace("T", " ") : null; };
const base = (env) => String(env.FORDPRO_API_BASE || HOST).replace(/\/$/, ""); // override for local testing only

export async function fordCfg(env) {
  const on = (await getS(env, "fordpro_on")) !== "0";
  const has_keys = !!(env.FORDPRO_CLIENT_ID && env.FORDPRO_CLIENT_SECRET);
  return { on, has_keys, ready: has_keys };
}
export async function fordSave(env, b) {
  await setS(env, "fordpro_on", b.on === false ? "0" : "");
  return { ok: true };
}

async function token(env, force) {
  if (!force) { try { const t = JSON.parse((await getS(env, "fordpro_token")) || "null"); if (t && t.exp > Date.now() + 20e3) return t.token; } catch {} }
  let wait = 500;
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${base(env)}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ clientId: env.FORDPRO_CLIENT_ID, clientSecret: env.FORDPRO_CLIENT_SECRET }) });
    const text = await r.text();
    if (r.status === 504 && i < 2) { await new Promise((x) => setTimeout(x, wait)); wait *= 2; continue; } // Ford: retry 504s with backoff
    if (!r.ok) throw new Error(r.status === 401 || r.status === 400 ? `Ford didn't accept the Client ID and secret (${r.status}).` : `Ford's sign-in answered ${r.status}: ${text.slice(0, 200)}`);
    let d = {}; try { d = JSON.parse(text); } catch {}
    if (!d.access_token) throw new Error("Ford answered without an access token.");
    // expires_in is an epoch-ms clock time here (not seconds); fall back to 5 minutes if it looks odd.
    const e = Number(d.expires_in), exp = e > 1e12 ? e : e > 0 && e < 1e6 ? Date.now() + e * 1000 : Date.now() + 5 * 60e3;
    await setS(env, "fordpro_token", JSON.stringify({ token: d.access_token, exp: Math.min(exp, Date.now() + 5 * 60e3) }));
    return d.access_token;
  }
  throw new Error("Ford's sign-in timed out.");
}

async function call(env, path, tok) {
  const r = await fetch(base(env) + path, { headers: { Authorization: `Bearer ${tok.v}`, Accept: "application/json" } });
  if (r.status === 401 && !tok.fresh) { tok.v = await token(env, true); tok.fresh = true; return call(env, path, tok); }
  const text = await r.text();
  if (!r.ok) { const e = new Error(r.status === 403 ? "Ford says the service account can't see this vehicle (403). In Fleet Marketplace → Groups, add the API user to the group the trucks are in." : `Ford answered ${r.status} for ${path.split("?")[0]}: ${text.slice(0, 200)}`); e.status = r.status; e.body = text; throw e; }
  return JSON.parse(text);
}

// One vehicle's status with every signal Ford has. No filter asks for all of them; if Ford insists on a filter, ask for
// every name we know of and drop the ones it rejects (its 400 lists them), so an unknown name can't cost us the location.
async function status(env, id, tok) {
  const path = `/v2/vehicles/${encodeURIComponent(id)}/status`;
  if (!tok.signals) {
    try { const d = await call(env, path, tok); if (Object.keys(signalsOf(d)).length) return d; }
    catch (e) { if (e.status !== 400) throw e; }
  }
  let want = tok.signals || SIGNALS;
  for (;;) {
    try { return await call(env, `${path}?signalFilter=${want.join(",")}`, tok); }
    catch (e) {
      const m = e.status === 400 && /Invalid filters provided: \[([^\]]*)\]/i.exec(e.body || "");
      const bad = m ? m[1].split(",").map((x) => x.trim()) : [];
      const left = want.filter((x) => !bad.includes(x));
      if (left.length === want.length || !left.includes("position")) throw e;
      tok.signals = want = left;
    }
  }
}

// Enrolled vehicles (cached 30 minutes; refreshed sooner if a vehicle goes missing).
async function vehicles(env, tok, force) {
  if (!force) { try { const c = JSON.parse((await getS(env, "fordpro_vehicles")) || "null"); if (c && Date.now() - c.at < 30 * 60e3) return c.list; } catch {} }
  const list = [];
  for (let page = 1; page <= 20; page++) {
    const d = await call(env, `/v3/vehicles?page=${page}&size=500`, tok);
    for (const v of d.content || []) if (v.vehicleUuid) list.push({ id: v.vehicleUuid, vin: String(v.vin || "").toUpperCase(), info: v, name: v.vehicleName || [v.year, v.make, v.model].filter(Boolean).join(" ") || null });
    const p = d.page || {};
    if (!p.totalPages || page >= p.totalPages) break;
  }
  await setS(env, "fordpro_vehicles", JSON.stringify({ at: Date.now(), list }));
  return list;
}

const signalsOf = (d) => { const s = (d && d.signals) || {}; return Array.isArray(s) ? Object.assign({}, ...s) : s; };
const val = (s) => (s && typeof s === "object" ? ("value" in s ? s.value : "status" in s ? s.status : s) : s);
// Find a latitude/longitude pair inside a position signal, however deeply Ford nests it.
function findPos(o, at, depth = 0) {
  if (!o || typeof o !== "object" || depth > 5) return null;
  const t = o.timestamp || o.updateTime || o.time || at, la = val(o.latitude ?? o.lat), ln = val(o.longitude ?? o.lng ?? o.lon);
  const ok = (x) => x !== null && x !== undefined && x !== "" && Number.isFinite(Number(x));
  if (ok(la) && ok(ln)) return Number(la) === 0 && Number(ln) === 0 ? null : { lat: Number(la), lng: Number(ln), at: t };
  for (const k of Object.keys(o)) { const f = findPos(o[k], t, depth + 1); if (f) return f; }
  return null;
}
// Status: signals is an object (or, in older examples, a list of one-key objects).
function readStatus(d, v) {
  const sig = signalsOf(d);
  const pos = findPos(sig.position) || findPos(d.position);
  if (!pos) return { ...v, noLocation: true, sig, answer: JSON.stringify(d).slice(0, 700) };
  const { lat, lng } = pos;
  const ign = val(sig[Object.keys(sig).find((k) => /^ignition(_?(status|state))?$/i.test(k))]);
  return { ...v, sig, vin: String(d.vin || v.vin).toUpperCase(), lat, lng,
    heading: Number.isFinite(Number(val(sig.heading))) && val(sig.heading) !== null ? Number(val(sig.heading)) : null,
    ignition: ign === undefined || ign === null ? null : /^(on|run|running|start|accessory|true|1)$/i.test(String(ign)) ? 1 : 0,
    at: toUtc(pos.at) || nowUtc() };
}

const miles = (a, b, c, d) => { const R = 3958.8, r = (x) => (x * Math.PI) / 180; const x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };

async function ingest(env, list) {
  const assets = (await env.DB.prepare("SELECT id, upper(trim(vin)) AS vin FROM fleet_assets WHERE active = 1 AND vin IS NOT NULL").all()).results;
  const byVin = new Map(assets.map((a) => [a.vin, a]));
  let saved = 0; const unmatched = [];
  for (const v of list) {
    if (v.noLocation || !v.vin) continue;
    const did = "ford:" + v.vin, asset = byVin.get(v.vin);
    if (!asset) unmatched.push(v.vin);
    let d = await env.DB.prepare("SELECT id, asset_id, last_at, last_lat, last_lng, active FROM fleet_gps_devices WHERE device_id = ?").bind(did).first();
    if (!d) {
      const r = await env.DB.prepare("INSERT INTO fleet_gps_devices (device_id, name, asset_id) VALUES (?, ?, ?)").bind(did, `Ford Pro · ${v.name || v.vin.slice(-6)}`, asset ? asset.id : null).run();
      d = { id: r.meta.last_row_id, asset_id: asset ? asset.id : null, last_at: null, active: 1 };
    } else if (!d.asset_id && asset) {
      await env.DB.prepare("UPDATE fleet_gps_devices SET asset_id = ? WHERE id = ?").bind(asset.id, d.id).run(); d.asset_id = asset.id;
    }
    if (!d.active || (d.last_at && v.at <= d.last_at)) continue; // nothing new since the last pull
    // Ford's status has no speed: work it out from the last position (only over a short gap).
    let mph = null;
    if (d.last_at && d.last_lat !== null && d.last_lat !== undefined) {
      const hrs = (Date.parse(v.at.replace(" ", "T") + "Z") - Date.parse(d.last_at.replace(" ", "T") + "Z")) / 36e5;
      if (hrs > 0 && hrs < 0.25) mph = Math.round(miles(d.last_lat, d.last_lng, v.lat, v.lng) / hrs);
    }
    if (v.ignition === 0) mph = 0;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO fleet_gps_points (device_id, asset_id, lat, lng, speed, heading, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(d.id, d.asset_id, v.lat, v.lng, mph, v.heading, v.at),
      env.DB.prepare("UPDATE fleet_gps_devices SET last_lat = ?, last_lng = ?, last_speed = ?, last_heading = ?, last_at = ?, ignition = COALESCE(?, ignition) WHERE id = ?")
        .bind(v.lat, v.lng, mph, v.heading, v.at, v.ignition, d.id),
    ]);
    saved++;
  }
  return { saved, unmatched };
}

// One pull. `minGapSec`: skip if another pull happened that recently (the maps call this on every refresh).
export async function fordPull(env, { minGapSec = 0, raw = false } = {}) {
  const cfg = await fordCfg(env);
  if (!cfg.ready) return { skipped: "not set up" };
  if (!cfg.on && !raw) return { skipped: "off" };
  if (minGapSec) { const last = await getS(env, "fordpro_last_try"); if (last && Date.now() - Number(last) < minGapSec * 1000) return { skipped: "recent" }; }
  await setS(env, "fordpro_last_try", String(Date.now()));
  const started = nowUtc();
  try {
    const tok = { v: await token(env, false) };
    const list = await vehicles(env, tok, raw);
    const results = [], errors = [];
    // A few at a time: well under Ford's 100 requests a second.
    for (let i = 0; i < list.length; i += 6) {
      await Promise.all(list.slice(i, i + 6).map(async (v) => {
        try { results.push(readStatus(await status(env, v.id, tok), v)); }
        catch (e) { errors.push(`${v.name || v.vin}: ${e.message}`); if (e.status === 404) await setS(env, "fordpro_vehicles", ""); }
      }));
    }
    const res = await ingest(env, results);
    const summary = { ok: true, at: started, vehicles: list.length, located: results.filter((v) => !v.noLocation).length, saved: res.saved, unmatched: res.unmatched, errors: errors.slice(0, 5) };
    const none = results.find((v) => v.noLocation);
    if (none) summary.no_location_answer = none.answer; // what Ford sent, to tell "no data yet" from "layout changed"
    try { summary.miles = await saveProfiles(env, results); } catch (e) { summary.profile_error = String(e.message || e).slice(0, 300); }
    summary.signals = [...new Set(results.flatMap((v) => Object.keys(v.sig || {})))].sort();
    if (!list.length) summary.note = "Ford returned no vehicles. Check that the trucks are on a paid Telematics product and that the API user is in their group in Fleet Marketplace.";
    await setS(env, "fordpro_last", JSON.stringify(summary));
    return raw ? { ...summary, parsed: results.slice(0, 50).map(({ vin, name, lat, lng, at, noLocation, ignition }) => ({ vin, name, lat, lng, at, noLocation, ignition })) } : summary;
  } catch (e) {
    const summary = { ok: false, at: started, error: String(e.message || e).slice(0, 600) };
    await setS(env, "fordpro_last", JSON.stringify(summary));
    console.log("ford pro", summary.error);
    return summary;
  }
}

export async function fordStatus(env) {
  const cfg = await fordCfg(env);
  let last = null; try { last = JSON.parse((await getS(env, "fordpro_last")) || "null"); } catch {}
  const devices = (await env.DB.prepare(`SELECT d.id, d.device_id, d.name, d.asset_id, d.last_at, a.name AS asset_name FROM fleet_gps_devices d
    LEFT JOIN fleet_assets a ON a.id = d.asset_id WHERE d.device_id LIKE 'ford:%' ORDER BY a.name IS NULL, a.name`).all()).results;
  return { ...cfg, last, devices };
}

/* ------------------------------------------------------------------ truck profiles */

let made = null;
const ensure = (env) => (made ||= env.DB.prepare(`CREATE TABLE IF NOT EXISTS fleet_ford (
    vin TEXT PRIMARY KEY, info TEXT, signals TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run().catch((e) => { made = null; throw e; }));

// "tirePressure" / "TIRE_PRESSURE" → "Tire pressure"
const label = (k) => { const t = String(k).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase(); return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/\b(vin|abs|def|dtc|ev|xev|gps|rpm|id|uuid)\b/gi, (x) => x.toUpperCase()); };
const isNum = (x) => x !== null && x !== "" && typeof x !== "boolean" && Number.isFinite(Number(x));
const round = (x, d) => Number(Number(x).toFixed(d));
// Metric → what the shop uses, but only when Ford says which unit it sent.
function us(value, unit) {
  const u = String(unit || "").toLowerCase().replace(/[^a-z%/]/g, "");
  if (!isNum(value)) return { value, unit: "" };
  const n = Number(value);
  if (/^(km|kilometers?|kilometres?)$/.test(u)) return { value: round(n * 0.621371, 1), unit: "mi" };
  if (/^(mi|miles?)$/.test(u)) return { value: round(n, 1), unit: "mi" };
  if (/^(km\/h|kph|kmh|kmph|kilometersperhour)$/.test(u)) return { value: round(n * 0.621371, 0), unit: "mph" };
  if (/^(kpa|kilopascals?)$/.test(u)) return { value: round(n * 0.145038, 0), unit: "psi" };
  if (/^(bar)$/.test(u)) return { value: round(n * 14.5038, 0), unit: "psi" };
  if (/^(c|celsius|degc|degreescelsius|degreecelsius)$/.test(u)) return { value: round(n * 1.8 + 32, 0), unit: "°F" };
  if (/^(l|liters?|litres?)$/.test(u)) return { value: round(n * 0.264172, 1), unit: "gal" };
  if (/^(s|sec|secs|seconds?)$/.test(u)) return { value: round(n / 3600, 0), unit: "hours" };
  if (/^(percent|percentage|pct|%)$/.test(u)) return { value: round(n, 0), unit: "%" };
  return { value: round(n, 2), unit: unit || "" };
}
// Ford's status feed is metric and doesn't label its units (checked against real answers, Dec 2026).
const UNIT = { odometer: "km", tirePressure: "kPa", fuelLevel: "%", oilLifeRemaining: "%", batteryVoltage: "V", totalEngineTime: "sec" };
const META = /^(timestamp|updateTime|time|unit|units|uom)$/i, PLACE = /^(position|location|gps|lat|lng|lon|latitude|longitude|altitude|heading|compass)/i;
// Whatever shape a signal has → plain rows for the profile.
function rowsOf(key, s, out = [], ctx = {}, depth = 0) {
  if (s === null || s === undefined || s === "" || depth > 5 || out.length > 200) return out;
  if (typeof s !== "object") { out.push({ label: key, ...(typeof s === "boolean" ? { value: s ? "Yes" : "No", unit: "" } : us(s, ctx.unit)), at: ctx.at || null }); return out; }
  if (Array.isArray(s)) {
    if (!s.length) { out.push({ label: key, value: "None", unit: "", at: ctx.at || null }); return out; }
    if (s.every((x) => typeof x !== "object")) { out.push({ label: key, value: s.join(", "), unit: "", at: ctx.at || null }); return out; }
    s.forEach((x, i) => { const tag = x && (x.vehicleWheel || x.wheel || x.vehicleDoor || x.door || x.name || x.code || x.type); rowsOf(`${key} · ${tag ? label(tag) : i + 1}`, x, out, ctx, depth + 1); });
    return out;
  }
  const c = { unit: s.unit || s.units || s.uom || ctx.unit, at: s.timestamp || s.updateTime || s.time || ctx.at };
  const main = "value" in s ? "value" : "status" in s ? "status" : null;
  if (main) rowsOf(key, s[main], out, c, depth + 1);
  for (const k of Object.keys(s)) if (k !== main && k !== "vehicleBattery" && !META.test(k) && !(depth && /^(vehicleWheel|wheel|vehicleDoor|door)$/.test(k))) rowsOf(`${key} · ${label(k)}`, s[k], out, c, depth + 1);
  return out;
}
// Miles from Ford's odometer (kilometers unless Ford labels it miles), with the time Ford read it.
function odometer(sig) {
  const o = sig.odometer, x = rowsOf("o", o, [], { unit: UNIT.odometer }).find((y) => isNum(y.value));
  return x && x.unit === "mi" && x.value > 0 ? { miles: Math.floor(x.value), at: toUtc(x.at) || nowUtc() } : null;
}
// Tire pressures in psi next to the door-sticker pressure. Low: 10% under; very low: 25% under (where the dash light comes on).
function tires(sig) {
  return (Array.isArray(sig.tirePressure) ? sig.tirePressure : []).filter((t) => t && isNum(t.value)).map((t) => {
    const unit = t.unit || UNIT.tirePressure, psi = us(t.value, unit).value, want = isNum(t.wheelPlacardValue) && Number(t.wheelPlacardValue) > 0 ? us(t.wheelPlacardValue, unit).value : null;
    const ratio = want ? Number(t.value) / Number(t.wheelPlacardValue) : null;
    return { wheel: label(t.wheel || t.vehicleWheel || "Tire"), psi, want, status: ratio === null ? null : ratio <= 0.75 ? "very low" : ratio <= 0.9 ? "low" : "ok", at: toUtc(t.timestamp) };
  });
}

// 12-volt battery (the weakest one, if Ford reports two). Under 12.2 V is about half charged or less; under 11.8 V it may not start.
function battery(sig) {
  const l = (Array.isArray(sig.batteryVoltage) ? sig.batteryVoltage : [sig.batteryVoltage]).filter((x) => isNum(val(x)) && Number(val(x)) > 3 && Number(val(x)) < 20);
  if (!l.length) return null;
  const x = l.reduce((m, y) => (Number(val(y)) < Number(val(m)) ? y : m)), n = Number(val(x));
  return { volts: Math.floor(n * 10) / 10, status: n < 11.8 ? "very low" : n < 12.2 ? "low" : "ok", at: toUtc(x.timestamp) };
}
// What needs attention on a truck. `near` uses slightly looser limits, to tell "fixed" from "right at the edge".
export function warningsOf(sig, near = false) {
  const out = [];
  for (const t of Array.isArray(sig.tirePressure) ? sig.tirePressure : []) {
    if (!t || !isNum(t.value) || !(Number(t.wheelPlacardValue) > 0)) continue;
    const ratio = Number(t.value) / Number(t.wheelPlacardValue); if (ratio > (near ? 0.93 : 0.9)) continue;
    const wheel = label(t.wheel || t.vehicleWheel || "A"), unit = t.unit || UNIT.tirePressure, very = ratio <= 0.75;
    out.push({ kind: "tire:" + (t.wheel || t.vehicleWheel || "?"), level: very ? 2 : 1, what: `${wheel} tire`, short: `${very ? "Very low" : "Low"} tire`, detail: `${us(t.value, unit).value} psi, should be ${us(t.wheelPlacardValue, unit).value}${very ? " (very low)" : ""}` });
  }
  const b = battery(sig);
  if (b && b.volts < (near ? 12.4 : 12.2)) out.push({ kind: "battery", level: b.status === "very low" ? 2 : 1, what: "Battery", short: `Battery ${b.volts} V`, detail: `${b.volts} volts, should be 12.4 or more${b.status === "very low" ? " (very low)" : ""}` });
  const oil = val(sig.oilLifeRemaining);
  if (isNum(oil) && Number(oil) < (near ? 15 : 10)) out.push({ kind: "oil", level: Number(oil) <= 0 ? 2 : 1, what: "Oil life", short: `Oil ${Math.round(oil)}%`, detail: `${Math.round(oil)}% left` });
  return out;
}
// Warnings, tires and oil life for every truck on Ford Pro, by VIN (equipment list, Service due, Problems).
export async function fordHealth(env) {
  await ensure(env);
  const m = new Map();
  for (const r of (await env.DB.prepare("SELECT vin, signals FROM fleet_ford").all()).results) { try { const sig = JSON.parse(r.signals || "{}"), oil = val(sig.oilLifeRemaining); m.set(r.vin, { warnings: warningsOf(sig), tires: tires(sig), battery: battery(sig), oil: isNum(oil) ? Math.round(oil) : null }); } catch {} }
  return m;
}

async function saveProfiles(env, list) {
  await ensure(env);
  const have = new Map((await env.DB.prepare("SELECT vin, info, signals FROM fleet_ford").all()).results.map((r) => [r.vin, r]));
  const assets = new Map((await env.DB.prepare("SELECT id, upper(trim(vin)) AS vin, year, make, model, plate, meter, meter_type FROM fleet_assets WHERE active = 1 AND vin IS NOT NULL").all()).results.map((a) => [a.vin, a]));
  const out = {}, dayOf = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(t.replace(" ", "T") + "Z"));
  for (const v of list) {
    if (!v.vin) continue;
    const old = have.get(v.vin), info = JSON.stringify(v.info || {});
    // Keep the last known value of anything Ford leaves out this time.
    let prev = {}; try { prev = JSON.parse((old && old.signals) || "{}"); } catch {}
    const signals = JSON.stringify({ ...prev, ...Object.fromEntries(Object.entries(v.sig || {}).filter(([, x]) => x !== null && x !== undefined)) });
    if (!old || old.info !== info || old.signals !== signals)
      await env.DB.prepare("INSERT INTO fleet_ford (vin, info, signals, updated_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(vin) DO UPDATE SET info = excluded.info, signals = excluded.signals, updated_at = excluded.updated_at").bind(v.vin, info, signals).run();
    const a = assets.get(v.vin); if (!a) continue;
    // Fill blanks on the profile; never overwrite what the office typed.
    const f = v.info || {}, plate = f.licensePlate || f.licensePlateNumber || f.plate, fill = {};
    if (!a.year && isNum(f.year || f.modelYear)) fill.year = Number(f.year || f.modelYear);
    if (!a.make && typeof f.make === "string" && f.make) fill.make = f.make;
    if (!a.model && typeof f.model === "string" && f.model) fill.model = f.model;
    if (!a.plate && typeof plate === "string" && plate) fill.plate = plate;
    const ks = Object.keys(fill);
    if (ks.length) await env.DB.prepare(`UPDATE fleet_assets SET ${ks.map((k) => k + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`).bind(...ks.map((k) => fill[k]), a.id).run();
    const o = odometer(v.sig || {}); if (!o || a.meter_type !== "miles") continue;
    out[v.vin.slice(-6)] = o.miles;
    if (a.meter !== null && a.meter !== undefined && o.miles <= a.meter) continue; // never roll the miles back
    await env.DB.prepare("UPDATE fleet_assets SET meter = ?, meter_at = ? WHERE id = ? AND (meter IS NULL OR meter < ?)").bind(o.miles, o.at, a.id, o.miles).run();
    // One line a day in the readings list, kept at the day's latest miles.
    const day = await env.DB.prepare("SELECT id, at FROM fleet_meter WHERE asset_id = ? AND source = 'Ford Pro' ORDER BY id DESC LIMIT 1").bind(a.id).first();
    if (day && dayOf(day.at) === dayOf(o.at))
      await env.DB.prepare("UPDATE fleet_meter SET value = ?, at = ? WHERE id = ?").bind(o.miles, o.at, day.id).run();
    else await env.DB.prepare("INSERT INTO fleet_meter (asset_id, value, source, user_name, at) VALUES (?, ?, 'Ford Pro', 'Automatic', ?)").bind(a.id, o.miles, o.at).run();
  }
  return out;
}

// For the truck's profile page. Location is left out here: the map has it, with its own permission.
export async function fordProfile(env, vin) {
  if (!vin) return null;
  await ensure(env);
  const r = await env.DB.prepare("SELECT * FROM fleet_ford WHERE vin = ?").bind(String(vin).trim().toUpperCase()).first();
  if (!r) return null;
  let info = {}, sig = {}; try { info = JSON.parse(r.info || "{}"); sig = JSON.parse(r.signals || "{}"); } catch {}
  const rows = [], about = [];
  for (const k of Object.keys(sig)) if (!PLACE.test(k) && k !== "odometer" && k !== "tirePressure") rowsOf(label(k), sig[k], rows, { unit: UNIT[k] }); // miles and tires have their own boxes
  for (const k of Object.keys(info)) if (!PLACE.test(k) && !/uuid$|Id$|^id$|^vin$/i.test(k)) rowsOf(label(k), info[k], about);
  for (const x of rows) x.at = toUtc(x.at);
  return { warnings: warningsOf(sig), tires: tires(sig), rows: rows.slice(0, 200), about: about.slice(0, 60), updated_at: r.updated_at };
}
