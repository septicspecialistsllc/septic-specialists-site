/**
 * Fleet jobs on the 5-minute cron:
 *  - Emails the office once when a Ford's tire or battery goes low or its oil life drops under 10%, and again only if it gets worse
 *    or comes back after being fixed.
 *  - Gives trucks with no picture a white stock photo. Done once per truck, so a picture someone picks or removes later sticks.
 */
import { warningsOf } from "./fordpro.js";
import { sendMail, mailHtml, mailText } from "./permits.js";

const notifyTo = (env) => String(env.FLEET_NOTIFY_TO || env.STAFF_NOTIFY_TO || env.LEAD_EMAIL_TO || "info@septicspecialistsllc.com").split(",").map((s) => s.trim()).filter(Boolean);

export async function runFordAlerts(env, site, send = sendMail) {
  if (!env.DB) return { sent: 0 };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS fleet_ford_alerts (vin TEXT NOT NULL, kind TEXT NOT NULL, level INTEGER NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (vin, kind))").run();
  const trucks = (await env.DB.prepare("SELECT a.id, a.name, a.unit_no, upper(trim(a.vin)) AS vin, f.signals FROM fleet_assets a JOIN fleet_ford f ON f.vin = upper(trim(a.vin)) WHERE a.active = 1").all()).results;
  let sent = 0;
  for (const t of trucks) {
    let sig = {}; try { sig = JSON.parse(t.signals || "{}"); } catch {}
    const now = warningsOf(sig), near = warningsOf(sig, true);
    const known = (await env.DB.prepare("SELECT kind, level FROM fleet_ford_alerts WHERE vin = ?").bind(t.vin).all()).results;
    // Fixed (with a little room, so a tire sitting right at the limit doesn't email every cold morning).
    for (const k of known) if (!near.some((w) => w.kind === k.kind)) await env.DB.prepare("DELETE FROM fleet_ford_alerts WHERE vin = ? AND kind = ?").bind(t.vin, k.kind).run();
    // Claim each new or worse warning first, so two runs at once can't both email it.
    const fresh = [];
    for (const w of now) {
      const r = await env.DB.prepare("INSERT INTO fleet_ford_alerts (vin, kind, level) VALUES (?, ?, ?) ON CONFLICT(vin, kind) DO UPDATE SET level = excluded.level, at = datetime('now') WHERE excluded.level > level").bind(t.vin, w.kind, w.level).run();
      if (r.meta.changes) fresh.push(w);
    }
    if (!fresh.length) continue;
    const who = `${t.name}${t.unit_no ? ` #${t.unit_no}` : ""} (VIN …${t.vin.slice(-5)})`;
    const rows = [["Truck", who], ...now.map((w) => [w.what, w.detail])];
    const button = { href: `${site}/fleet/#/a/${t.id}`, label: "Open in Fleet" };
    const has = (f) => fresh.some((w) => f(w.kind)), parts = [has((k) => k.startsWith("tire")) && "tire pressure", has((k) => k === "battery") && "battery voltage", has((k) => k === "oil") && "oil life"].filter(Boolean);
    const heading = "Low " + (parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " : "") + parts[parts.length - 1];
    let r; try { r = await send(env, { to: notifyTo(env), subject: `${heading}: ${who}`, html: mailHtml(heading, rows, [], button), text: mailText(heading, rows, [], button) }); } catch (e) { r = { ok: false, error: String(e) }; }
    if (r && r.ok) { sent++; continue; }
    console.log("ford alert mail failed", r && r.error);
    for (const w of fresh) { // put it back the way it was, so the next run tries again
      const k = known.find((x) => x.kind === w.kind);
      await (k ? env.DB.prepare("UPDATE fleet_ford_alerts SET level = ? WHERE vin = ? AND kind = ?").bind(k.level, t.vin, w.kind) : env.DB.prepare("DELETE FROM fleet_ford_alerts WHERE vin = ? AND kind = ?").bind(t.vin, w.kind)).run();
    }
  }
  return { sent };
}

// White trucks, public domain (CC0), by HJUdall on Wikimedia Commons.
const W = "https://thumb.wikimedia.org/wikipedia/commons/thumb/", U = "https://upload.wikimedia.org/wikipedia/commons/thumb/";
const STOCK = [
  { make: /ford/i, model: /f-?\s?350/i, name: "Stock photo - Ford F-350.jpg", path: "b/b2/2026_Ford_F-350_Super_Duty_XLT_Crew_Cab_in_Oxford_White%2C_front_left.jpg/1280px-2026_Ford_F-350_Super_Duty_XLT_Crew_Cab_in_Oxford_White%2C_front_left.jpg" },
  { make: /ford/i, model: /f-?\s?250/i, name: "Stock photo - Ford F-250.jpg", path: "7/7f/24_Ford_F-250_Super_Duty_XLT.jpg/1280px-24_Ford_F-250_Super_Duty_XLT.jpg" },
  { make: /ram|dodge/i, model: /3500/, name: "Stock photo - Ram 3500.jpg", path: "d/d8/22_Ram_3500_Tradesman.jpg/1280px-22_Ram_3500_Tradesman.jpg" },
];
async function grab(url) {
  const res = await fetch(url, { headers: { Accept: "image/jpeg", "User-Agent": "SepticSpecialistsFleet/1.0 (https://septicspecialistsllc.com; info@septicspecialistsllc.com)" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`photo site answered ${res.status}`);
  const b = new Uint8Array(await res.arrayBuffer());
  if (b[0] !== 0xff || b[1] !== 0xd8 || b.length < 5000 || b.length > 8e6) throw new Error("not a usable picture");
  return b;
}
export async function runStockPhotos(env, get = grab) {
  const files = env.FLEET_FILES || env.CRM_FILES;
  if (!env.DB || !files) return { saved: 0 };
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS fleet_stock_photos (asset_id INTEGER PRIMARY KEY, tries INTEGER NOT NULL DEFAULT 0, error TEXT, done_at TEXT)").run();
  const list = (await env.DB.prepare("SELECT a.id, a.make, a.model FROM fleet_assets a LEFT JOIN fleet_stock_photos s ON s.asset_id = a.id WHERE a.active = 1 AND a.photo_id IS NULL AND (s.asset_id IS NULL OR (s.done_at IS NULL AND s.tries < 6)) LIMIT 5").all()).results;
  let saved = 0; const errors = [];
  for (const a of list) {
    const p = STOCK.find((x) => x.make.test(a.make || "") && x.model.test(a.model || "")); if (!p) continue;
    let b = null, err = "";
    for (const host of [W, U]) { try { b = await get(host + p.path); break; } catch (e) { err = String(e.message || e).slice(0, 150); } }
    if (!b) { errors.push(`${a.id}: ${err}`); await env.DB.prepare("INSERT INTO fleet_stock_photos (asset_id, tries, error) VALUES (?, 1, ?) ON CONFLICT(asset_id) DO UPDATE SET tries = tries + 1, error = excluded.error").bind(a.id, err).run(); continue; }
    const key = `fleet/${a.id}/photo/stock-${Date.now()}.jpg`;
    await files.put(key, b, { httpMetadata: { contentType: "image/jpeg" } });
    const id = (await env.DB.prepare("INSERT INTO fleet_files (asset_id, kind, ref_id, name, r2_key, mime, size, by_name) VALUES (?, 'photo', NULL, ?, ?, 'image/jpeg', ?, 'Stock photo')").bind(a.id, p.name, key, b.length).run()).meta.last_row_id;
    await env.DB.prepare("UPDATE fleet_assets SET photo_id = ? WHERE id = ? AND photo_id IS NULL").bind(id, a.id).run();
    await env.DB.prepare("INSERT INTO fleet_stock_photos (asset_id, tries, done_at) VALUES (?, 1, datetime('now')) ON CONFLICT(asset_id) DO UPDATE SET tries = tries + 1, error = NULL, done_at = datetime('now')").bind(a.id).run();
    saved++;
  }
  return { saved, errors };
}
