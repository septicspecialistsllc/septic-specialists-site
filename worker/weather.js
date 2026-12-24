/**
 * Weather history in the job diary (US National Weather Service, api.weather.gov: free, any use).
 *
 * Runs on the 5-minute cron, so booking and checking in never wait on the weather service:
 *   - Booked visit within the next 7 days → "Forecast for <day, time window>" note (once per booking time;
 *     a booking further out gets its note when it comes within 7 days; a move to a new time gets a new note).
 *   - Check-in → "Weather at check-in" note: what the nearest weather station measured, plus rain in the last 24 hours.
 * Two people booked on the same job at the same time only add one note.
 */

const UA = { "User-Agent": "SepticSpecialists-CRM/1.0 (info@septicspecialistsllc.com)", Accept: "application/geo+json" };
const NWS = "https://api.weather.gov";
const nyNow = () => new Date().toLocaleString("sv-SE", { timeZone: "America/New_York" }).slice(0, 19);
const addH = (ny, h) => { const d = new Date(ny.replace(" ", "T") + "Z"); d.setUTCHours(d.getUTCHours() + h); return d.toISOString().slice(0, 19).replace("T", " "); };
const cToF = (c) => (c == null ? null : Math.round(c * 9 / 5 + 32));
const kmhToMph = (k) => (k == null ? null : Math.round(k / 1.609344));
const mmToIn = (mm) => Math.round((mm / 25.4) * 100) / 100;
const hm = (s) => { const [h, m] = s.slice(11, 16).split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; };
const dayName = (s) => new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

async function getJ(env, url, ms = 8000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal, cf: { cacheTtl: 600 } });
    if (!res.ok) throw new Error(`NWS ${res.status} ${url.replace(NWS, "")}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

// The NWS forecast grid and nearest station for a spot (cached a week: they don't move).
async function gridFor(env, lat, lng) {
  const k = `${(+lat).toFixed(3)},${(+lng).toFixed(3)}`;
  const key = new Request("https://wx-cache.internal/point/" + k), cache = caches.default;
  const hit = await cache.match(key).catch(() => null);
  if (hit) return hit.json();
  const p = await getJ(env, `${env.NWS_URL || NWS}/points/${k}`);
  const pr = p.properties || {};
  let station = null;
  try {
    const st = await getJ(env, pr.observationStations);
    const f = (st.features || [])[0];
    if (f) station = { id: f.properties.stationIdentifier, name: f.properties.name };
  } catch (e) { console.log("wx stations", String(e)); }
  const out = { hourly: pr.forecastHourly, station, town: pr.relativeLocation && pr.relativeLocation.properties ? `${pr.relativeLocation.properties.city}, ${pr.relativeLocation.properties.state}` : null };
  await cache.put(key, new Response(JSON.stringify(out), { headers: { "Cache-Control": "public, max-age=604800", "Content-Type": "application/json" } })).catch(() => {});
  return out;
}

const windOf = (s) => { const n = String(s || "").match(/\d+/g); return n ? Math.max(...n.map(Number)) : null; };

// Forecast note text for a visit window (NY local "YYYY-MM-DD HH:MM:SS").
async function forecastText(env, g, start, end) {
  const d = await getJ(env, g.hourly);
  const s = start.slice(0, 13), e = end.slice(0, 13) > start.slice(0, 13) ? end.slice(0, 13) : start.slice(0, 13);
  const hrs = (d.properties.periods || []).filter((p) => { const t = p.startTime.slice(0, 13).replace("T", " "); return t >= s && t <= e; });
  if (!hrs.length) return null;
  const temps = hrs.map((p) => p.temperature), pops = hrs.map((p) => (p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value) || 0);
  const winds = hrs.map((p) => windOf(p.windSpeed)).filter((x) => x != null);
  const words = [...new Set(hrs.map((p) => p.shortForecast))];
  const t1 = Math.min(...temps), t2 = Math.max(...temps), rain = Math.max(...pops), wind = winds.length ? Math.max(...winds) : null;
  return `🌤 Forecast for ${dayName(start)}, ${hm(start)}–${hm(end)}: ${words.slice(0, 3).join(", then ")}. ${t1 === t2 ? `${t1}°F` : `${t1}–${t2}°F`}, ${rain}% chance of rain${wind != null ? `, wind up to ${wind} mph` : ""}.${g.town ? ` (NWS forecast near ${g.town})` : ""}`;
}

// What the nearest station measured, plus rain over the last 24 hours.
async function currentText(env, g) {
  if (!g.station) return null;
  const since = new Date(Date.now() - 24 * 3600e3).toISOString().slice(0, 19) + "Z";
  const obs = await getJ(env, `${env.NWS_URL || NWS}/stations/${g.station.id}/observations?start=${since}&limit=60`);
  const list = (obs.features || []).map((f) => f.properties).filter((p) => p && p.timestamp);
  if (!list.length) return null;
  const now = list.find((p) => p.temperature && p.temperature.value != null) || list[0];
  const perHour = new Map(); // top-of-hour rain totals (stations repeat specials in between)
  for (const p of list) if (p.precipitationLastHour && p.precipitationLastHour.value != null) {
    const h = p.timestamp.slice(0, 13); perHour.set(h, Math.max(perHour.get(h) || 0, p.precipitationLastHour.value));
  }
  const rain24 = perHour.size ? mmToIn([...perHour.values()].reduce((a, b) => a + b, 0)) : null;
  const t = cToF(now.temperature && now.temperature.value), rh = now.relativeHumidity && now.relativeHumidity.value != null ? Math.round(now.relativeHumidity.value) : null;
  const w = kmhToMph(now.windSpeed && now.windSpeed.value), gst = kmhToMph(now.windGust && now.windGust.value);
  const age = Math.round((Date.now() - Date.parse(now.timestamp)) / 60000);
  const bits = [now.textDescription || null, t != null ? `${t}°F` : null, rh != null ? `humidity ${rh}%` : null,
    w != null ? `wind ${w} mph${gst ? ` gusting ${gst}` : ""}` : null].filter(Boolean);
  return `🌤 Weather at check-in: ${bits.join(", ")}.${rain24 != null ? ` Rain in the last 24 hours: ${rain24 ? rain24 + " in" : "none"}.` : ""} (${g.station.name}${age > 90 ? `, reading from ${Math.round(age / 60)} h ago` : ""})`;
}

export async function runWeatherNotes(env, systemNote) {
  const D = env.CRM_DB, now = nyNow(), done = { forecasts: 0, checkins: 0, skipped: 0 };
  const W = { name: "Weather" };
  // 1) check-ins in the last 2 hours with no weather yet
  const ins = (await D.prepare(`SELECT v.id, v.job_id, v.checked_in_at, j.lat, j.lng FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id
      WHERE v.active = 1 AND v.checked_in_at IS NOT NULL AND v.wx_checkin_at IS NULL AND v.checked_in_at >= ? ORDER BY v.checked_in_at LIMIT 12`).bind(addH(now, -2)).all()).results;
  for (const v of ins) {
    const mark = (val) => D.prepare("UPDATE crm_visits SET wx_checkin_at = ? WHERE id = ?").bind(val, v.id).run();
    if (!v.lat || !v.lng) { await mark("no-location"); done.skipped++; continue; }
    // someone else on this job already got a check-in reading within the hour
    const twin = await D.prepare("SELECT 1 FROM crm_visits WHERE job_id = ? AND id <> ? AND wx_checkin_at LIKE '20%' AND wx_checkin_at >= ? LIMIT 1").bind(v.job_id, v.id, addH(now, -1)).first();
    if (twin) { await mark(now); continue; }
    try { const g = await gridFor(env, v.lat, v.lng); const txt = await currentText(env, g); if (txt) { await systemNote(env, v.job_id, W, txt); done.checkins++; } await mark(now); }
    catch (e) { console.log("wx checkin", v.id, String(e)); }
  }
  // 2) bookings in the next 7 days whose forecast isn't recorded for their current time
  const ups = (await D.prepare(`SELECT v.id, v.job_id, v.start_at, v.end_at, j.lat, j.lng FROM crm_visits v JOIN crm_jobs j ON j.id = v.job_id
      WHERE v.active = 1 AND v.checked_in_at IS NULL AND v.start_at >= ? AND v.start_at < ? AND (v.wx_forecast_for IS NULL OR v.wx_forecast_for <> v.start_at)
      ORDER BY v.start_at LIMIT 15`).bind(now.slice(0, 13) + ":00:00", addH(now, 24 * 7 - 1)).all()).results;
  for (const v of ups) {
    const mark = () => D.prepare("UPDATE crm_visits SET wx_forecast_for = ? WHERE id = ?").bind(v.start_at, v.id).run();
    if (!v.lat || !v.lng) { await mark(); done.skipped++; continue; }
    const twin = await D.prepare("SELECT 1 FROM crm_visits WHERE job_id = ? AND id <> ? AND active = 1 AND start_at = ? AND wx_forecast_for = start_at LIMIT 1").bind(v.job_id, v.id, v.start_at).first();
    if (twin) { await mark(); continue; }
    try {
      const g = await gridFor(env, v.lat, v.lng); const txt = await forecastText(env, g, v.start_at, v.end_at || v.start_at);
      if (txt) { await systemNote(env, v.job_id, W, txt); done.forecasts++; await mark(); }
      else if (v.start_at < addH(now, 24 * 5)) await mark(); // the hourly forecast reaches ~6 days; further out, try again later
    }
    catch (e) { console.log("wx forecast", v.id, String(e)); }
  }
  return done;
}
