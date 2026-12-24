/**
 * Ford Pro Telematics → our GPS feed (the Fleet map and the CRM dispatch map).
 *
 * Ford Telematics REST API V2 (developerportal.ford.com → Technical Docs):
 *   POST https://api.fordpro.com/vehicle-status-api/token          form clientId, clientSecret → access_token
 *        (expires_in is a clock time in epoch ms; tokens last 5 minutes)
 *   GET  /vehicle-status-api/v3/vehicles?page=1&size=500             enrolled vehicles: vehicleUuid, vin, vehicleName
 *   GET  /vehicle-status-api/v2/vehicles/:vehicleUuid/status?signalFilter=position,heading,ignitionStatus,odometer
 *        (a signal name Ford doesn't know fails the whole request with 400 "Invalid filters provided: [name]")
 *   Rate limit 100 requests/second per client.
 *
 * Credentials: a service account from developerportal.ford.com → Credential Management, kept in Cloudflare
 * secrets FORDPRO_CLIENT_ID / FORDPRO_CLIENT_SECRET (never in the database). The service account's API user
 * must be able to see the vehicles in Fleet Marketplace (groups), and each VIN must be on a paid Telematics product.
 *
 * Each Ford becomes GPS device "ford:<VIN>", linked by VIN to its truck in Fleet. Pulled every 5 minutes by the
 * cron, and at most once a minute while someone has a map open.
 */
const HOST = "https://api.fordpro.com/vehicle-status-api";
const SIGNALS = ["position", "heading", "ignitionStatus", "odometer"];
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
  if (!r.ok) { const e = new Error(r.status === 403 ? "Ford says the service account can't see this vehicle (403). In Fleet Marketplace → Groups, add the API user to the group the trucks are in." : `Ford answered ${r.status} for ${path.split("?")[0]}: ${text.slice(0, 200)}`); e.status = r.status; throw e; }
  return JSON.parse(text);
}

// One vehicle's status. If Ford rejects a signal name, drop it and ask again, so an optional signal can't cost us the location.
async function status(env, id, tok) {
  let want = tok.signals || SIGNALS;
  for (;;) {
    try { return await call(env, `/v2/vehicles/${encodeURIComponent(id)}/status?signalFilter=${want.join(",")}`, tok); }
    catch (e) {
      const m = e.status === 400 && /Invalid filters provided: \[([^\]]*)\]/i.exec(e.message);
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
    for (const v of d.content || []) if (v.vehicleUuid) list.push({ id: v.vehicleUuid, vin: String(v.vin || "").toUpperCase(), name: v.vehicleName || [v.year, v.make, v.model].filter(Boolean).join(" ") || null });
    const p = d.page || {};
    if (!p.totalPages || page >= p.totalPages) break;
  }
  await setS(env, "fordpro_vehicles", JSON.stringify({ at: Date.now(), list }));
  return list;
}

const val = (s) => (s && typeof s === "object" && "value" in s ? s.value : s);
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
  let sig = d.signals || {};
  if (Array.isArray(sig)) sig = Object.assign({}, ...sig);
  const pos = findPos(sig.position) || findPos(d.position);
  if (!pos) return { ...v, noLocation: true, answer: JSON.stringify(d).slice(0, 700) };
  const { lat, lng } = pos;
  const ign = val(sig.ignitionStatus ?? sig.ignition_status);
  return { ...v, vin: String(d.vin || v.vin).toUpperCase(), lat, lng,
    heading: Number.isFinite(Number(val(sig.heading))) && val(sig.heading) !== null ? Number(val(sig.heading)) : null,
    ignition: ign === undefined || ign === null ? null : /^(on|run|running|start|accessory)$/i.test(String(ign)) ? 1 : 0,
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
    if (tok.signals) summary.not_available = SIGNALS.filter((x) => !tok.signals.includes(x));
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
