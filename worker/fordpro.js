/**
 * Ford Pro Telematics → our GPS feed (the Fleet map and the CRM dispatch map).
 *
 * Ford's fleet API is OAuth2 client credentials: a "service account" made in the Ford Pro
 * developer portal (developerportal.ford.com → Credential Management) gives a Client ID and secret.
 * Those live in Cloudflare secrets FORDPRO_CLIENT_ID / FORDPRO_CLIENT_SECRET, never in the database.
 * The token address and the Vehicle Status address come from Ford's docs inside that portal and
 * are saved in Fleet → Map → GPS trackers → Ford Pro.
 *
 * Each Ford vehicle becomes a GPS device "ford:<VIN>", linked by VIN to the truck in Fleet, so it
 * shows on both maps with trails like any other tracker. Pulled every 5 minutes by the cron, and at
 * most once a minute while someone has a map open.
 */
const KEYS = ["fordpro_token_url", "fordpro_status_url", "fordpro_scope", "fordpro_method", "fordpro_body", "fordpro_on"];
const getS = async (env, k) => { const r = await env.DB.prepare("SELECT value FROM fleet_settings WHERE key = ?").bind(k).first(); return r ? r.value : null; };
const setS = (env, k, v) => (v === null || v === undefined || v === ""
  ? env.DB.prepare("DELETE FROM fleet_settings WHERE key = ?").bind(k).run()
  : env.DB.prepare("INSERT INTO fleet_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v)).run());
const nowUtc = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const isUrl = (u) => /^https:\/\/[^\s]+$/i.test(String(u || "").trim()) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(String(u || "").trim());

export async function fordCfg(env) {
  const v = {};
  for (const k of KEYS) v[k.replace("fordpro_", "")] = await getS(env, k);
  return { ...v, on: v.on !== "0", method: v.method === "POST" ? "POST" : "GET", has_keys: !!(env.FORDPRO_CLIENT_ID && env.FORDPRO_CLIENT_SECRET),
    ready: !!(env.FORDPRO_CLIENT_ID && env.FORDPRO_CLIENT_SECRET && isUrl(v.token_url) && isUrl(v.status_url)) };
}

export async function fordSave(env, b) {
  for (const k of ["token_url", "status_url"]) if (b[k] && !isUrl(b[k])) return { error: `The ${k === "token_url" ? "token" : "vehicle status"} address must start with https://` };
  if (b.body) { try { JSON.parse(String(b.body).replace(/"?\{\{vins\}\}"?/g, "[]")); } catch { return { error: "The request body isn't valid JSON." }; } }
  await setS(env, "fordpro_token_url", String(b.token_url || "").trim());
  await setS(env, "fordpro_status_url", String(b.status_url || "").trim());
  await setS(env, "fordpro_scope", String(b.scope || "").trim());
  await setS(env, "fordpro_method", b.method === "POST" ? "POST" : "");
  await setS(env, "fordpro_body", b.method === "POST" ? String(b.body || "").trim() : "");
  await setS(env, "fordpro_on", b.on === false ? "0" : "");
  await env.DB.prepare("DELETE FROM fleet_settings WHERE key = 'fordpro_token'").run();
  return { ok: true };
}

async function token(env, cfg, force) {
  if (!force) {
    try { const t = JSON.parse((await getS(env, "fordpro_token")) || "null"); if (t && t.exp > Date.now() + 60e3) return t.token; } catch {}
  }
  const form = new URLSearchParams({ grant_type: "client_credentials" });
  if (cfg.scope) form.set("scope", cfg.scope);
  // Some OAuth servers want the client in the body, others as Basic auth: try the body first.
  const tries = [
    { body: (() => { const f = new URLSearchParams(form); f.set("client_id", env.FORDPRO_CLIENT_ID); f.set("client_secret", env.FORDPRO_CLIENT_SECRET); return f; })(), headers: {} },
    { body: form, headers: { Authorization: "Basic " + btoa(`${env.FORDPRO_CLIENT_ID}:${env.FORDPRO_CLIENT_SECRET}`) } },
  ];
  let last = "";
  for (const t of tries) {
    const r = await fetch(cfg.token_url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...t.headers }, body: t.body });
    const text = await r.text();
    if (r.ok) {
      let d = {}; try { d = JSON.parse(text); } catch {}
      if (d.access_token) {
        await setS(env, "fordpro_token", JSON.stringify({ token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 1800) * 1000 }));
        return d.access_token;
      }
      last = "Ford answered without an access token.";
    } else last = `Ford's sign-in answered ${r.status}: ${text.slice(0, 300)}`;
  }
  throw new Error(last);
}

async function statusCall(env, cfg, tok) {
  const init = { method: cfg.method, headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" } };
  if (cfg.method === "POST") {
    const vins = (await env.DB.prepare("SELECT vin FROM fleet_assets WHERE active = 1 AND vin IS NOT NULL AND length(trim(vin)) = 17").all()).results.map((r) => r.vin.trim().toUpperCase());
    init.headers["Content-Type"] = "application/json";
    init.body = String(cfg.body || '{"vins": {{vins}}}').replace(/"?\{\{vins\}\}"?/g, JSON.stringify(vins));
  }
  return fetch(cfg.status_url, init);
}

/* ---- read whatever shape Ford sends: find each vehicle's VIN and its latest position ---- */
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/i;
const n = (v) => { if (v === null || v === undefined || v === "") return null; const x = Number(typeof v === "object" && v !== null && "value" in v ? v.value : v); return Number.isFinite(x) ? x : null; };
function findKey(o, test, depth = 0) {
  if (!o || typeof o !== "object" || depth > 5) return undefined;
  for (const [k, v] of Object.entries(o)) if (test(k, v)) return v;
  for (const v of Object.values(o)) { if (v && typeof v === "object") { const r = findKey(v, test, depth + 1); if (r !== undefined) return r; } }
  return undefined;
}
function vinOf(o) {
  for (const [k, v] of Object.entries(o)) if (/^vin$|vehicle_?vin|^vinNumber$/i.test(k) && typeof v === "string" && VIN_RE.test(v.trim())) return v.trim().toUpperCase();
  return null;
}
function readVehicle(o) {
  const vin = vinOf(o); if (!vin) return null;
  const lat = n(findKey(o, (k, v) => /^(lat|latitude)$/i.test(k) && n(v) !== null));
  const lng = n(findKey(o, (k, v) => /^(lng|lon|long|longitude)$/i.test(k) && n(v) !== null));
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return { vin, name: nameOf(o), noLocation: true };
  const heading = n(findKey(o, (k, v) => /^(heading|bearing|direction|course)$/i.test(k) && n(v) !== null));
  let speed = null;
  const mph = findKey(o, (k, v) => /speed.*mph|mph.*speed/i.test(k) && n(v) !== null);
  const kph = findKey(o, (k, v) => /speed.*(kph|kmh|km)|^speed$/i.test(k) && n(v) !== null);
  if (mph !== undefined) speed = n(mph); else if (kph !== undefined) speed = n(kph) * 0.621371; // Ford reports km/h unless it says mph
  const ign = findKey(o, (k) => /ignition/i.test(k));
  const igv = ign && typeof ign === "object" ? ign.value ?? ign.status ?? ign.state : ign;
  const ignition = igv === undefined || igv === null ? null : /^(on|run|running|start|true|1|acc|accessory)$/i.test(String(igv).trim()) ? 1 : 0;
  const t = findKey(o, (k, v) => /(timestamp|time|updated|date)/i.test(k) && typeof v === "string" && !isNaN(Date.parse(v)));
  const odo = n(findKey(o, (k, v) => /odometer/i.test(k) && n(v) !== null));
  return { vin, name: nameOf(o), lat, lng, heading, speed, ignition, at: t ? new Date(Date.parse(t)).toISOString().slice(0, 19).replace("T", " ") : nowUtc(), odometer: odo };
}
const nameOf = (o) => { const v = findKey(o, (k, x) => /^(name|vehicleName|nickname|displayName|label)$/i.test(k) && typeof x === "string"); return v ? String(v).slice(0, 80) : null; };
export function parseVehicles(data) {
  const out = new Map();
  const walk = (o, depth) => {
    if (!o || typeof o !== "object" || depth > 8) return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, depth + 1)); return; }
    const v = readVehicle(o);
    if (v) { const prev = out.get(v.vin); if (!prev || (!v.noLocation && (prev.noLocation || v.at > prev.at))) out.set(v.vin, v); return; }
    Object.values(o).forEach((x) => walk(x, depth + 1));
  };
  walk(data, 0);
  return [...out.values()];
}

async function ingest(env, list) {
  const assets = (await env.DB.prepare("SELECT id, name, upper(trim(vin)) AS vin FROM fleet_assets WHERE active = 1 AND vin IS NOT NULL").all()).results;
  const byVin = new Map(assets.map((a) => [a.vin, a]));
  let saved = 0; const unmatched = [];
  for (const v of list) {
    if (v.noLocation) continue;
    const did = "ford:" + v.vin, asset = byVin.get(v.vin);
    if (!asset) unmatched.push(v.vin);
    let d = await env.DB.prepare("SELECT id, asset_id, last_at, active FROM fleet_gps_devices WHERE device_id = ?").bind(did).first();
    if (!d) {
      const r = await env.DB.prepare("INSERT INTO fleet_gps_devices (device_id, name, asset_id) VALUES (?, ?, ?)").bind(did, v.name ? `Ford Pro · ${v.name}` : `Ford Pro · ${v.vin.slice(-6)}`, asset ? asset.id : null).run();
      d = { id: r.meta.last_row_id, asset_id: asset ? asset.id : null, last_at: null, active: 1 };
    } else if (!d.asset_id && asset) {
      await env.DB.prepare("UPDATE fleet_gps_devices SET asset_id = ? WHERE id = ?").bind(asset.id, d.id).run(); d.asset_id = asset.id;
    }
    if (!d.active || (d.last_at && v.at <= d.last_at)) continue; // same reading as last time
    await env.DB.batch([
      env.DB.prepare("INSERT INTO fleet_gps_points (device_id, asset_id, lat, lng, speed, heading, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(d.id, d.asset_id, v.lat, v.lng, v.speed, v.heading, v.at),
      env.DB.prepare("UPDATE fleet_gps_devices SET last_lat = ?, last_lng = ?, last_speed = ?, last_heading = ?, last_at = ?, ignition = COALESCE(?, ignition) WHERE id = ?")
        .bind(v.lat, v.lng, v.speed, v.heading, v.at, v.ignition, d.id),
    ]);
    saved++;
  }
  return { saved, unmatched };
}

// One pull. `minGapSec`: skip if another pull happened that recently (the map calls this on every refresh).
export async function fordPull(env, { minGapSec = 0, raw = false } = {}) {
  const cfg = await fordCfg(env);
  if (!cfg.ready || (!cfg.on && !raw)) return { skipped: cfg.ready ? "off" : "not set up" };
  if (minGapSec) {
    const last = await getS(env, "fordpro_last_try");
    if (last && Date.now() - Number(last) < minGapSec * 1000) return { skipped: "recent" };
  }
  await setS(env, "fordpro_last_try", String(Date.now()));
  const started = nowUtc();
  try {
    let tok = await token(env, cfg, false);
    let r = await statusCall(env, cfg, tok);
    if (r.status === 401) { tok = await token(env, cfg, true); r = await statusCall(env, cfg, tok); }
    const text = await r.text();
    if (!r.ok) throw new Error(`Ford's vehicle status answered ${r.status}: ${text.slice(0, 400)}`);
    let data; try { data = JSON.parse(text); } catch { throw new Error("Ford sent something that isn't JSON."); }
    const vehicles = parseVehicles(data);
    const res = await ingest(env, vehicles);
    const summary = { ok: true, at: started, vehicles: vehicles.length, located: vehicles.filter((v) => !v.noLocation).length, saved: res.saved, unmatched: res.unmatched };
    await setS(env, "fordpro_last", JSON.stringify(summary));
    return raw ? { ...summary, sample: text.slice(0, 4000), parsed: vehicles.slice(0, 25) } : summary;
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
  const { token_url, status_url, scope, method, body, on, has_keys, ready } = cfg;
  return { token_url, status_url, scope, method, body, on, has_keys, ready, last, devices };
}
