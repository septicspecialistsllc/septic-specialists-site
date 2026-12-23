/**
 * One-time import of clean product photos into the inventory.
 * worker/item-photos.json: distributor part number (or "id:<item id>") -> picture addresses, best first.
 * Runs a few at a time on the 5-minute cron. Each entry is done once, so a photo someone changes later
 * is never overwritten. The replaced photo stays in storage (old_key) so it can be put back.
 */
import PHOTOS from "./item-photos.json";

const PER_RUN = 20, TRIES = 3, MAX = 12 * 1024 * 1024;

function imageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e) return "image/png";
  if (String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}
async function grab(url) {
  const res = await fetch(url, { headers: { Accept: "image/jpeg,image/png,image/webp", "User-Agent": "Mozilla/5.0 (compatible; SepticSpecialistsInventory/1.0)" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer()), type = imageType(buf);
  if (!type || buf.length < 1500 || buf.length > MAX) throw new Error("not a usable picture");
  return { buf, type };
}

export async function runPhotoImport(env, photos = PHOTOS) {
  if (!env.INV_DB || !env.INV_PHOTOS) return { saved: 0 };
  const db = env.INV_DB;
  await db.prepare("CREATE TABLE IF NOT EXISTS inv_photo_import (part TEXT PRIMARY KEY, item_id INTEGER, url TEXT, old_key TEXT, new_key TEXT, tries INTEGER NOT NULL DEFAULT 0, error TEXT, done_at TEXT)").run();
  const log = new Map((await db.prepare("SELECT part, tries, done_at FROM inv_photo_import").all()).results.map((r) => [r.part, r]));
  const todo = Object.keys(photos).filter((k) => { const r = log.get(k); return !r || (!r.done_at && r.tries < TRIES); }).slice(0, PER_RUN);
  let saved = 0; const errors = [];
  for (const part of todo) {
    const item = part.startsWith("id:") ? await db.prepare("SELECT id, photo_key FROM inv_items WHERE id = ? AND active = 1").bind(+part.slice(3)).first()
      : await db.prepare("SELECT id, photo_key FROM inv_items WHERE dist_part_no = ? AND active = 1 ORDER BY id LIMIT 1").bind(part).first();
    let got = null, url = null, err = item ? "" : "no such item";
    if (item) for (const u of photos[part]) { try { got = await grab(u); url = u; break; } catch (e) { err = String(e.message || e).slice(0, 120); } }
    if (!got) {
      errors.push(`${part}: ${err}`);
      await db.prepare("INSERT INTO inv_photo_import (part, item_id, tries, error) VALUES (?, ?, 1, ?) ON CONFLICT(part) DO UPDATE SET tries = tries + 1, error = excluded.error").bind(part, item ? item.id : null, err).run();
      continue;
    }
    const key = `inventory/item-${item.id}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    await env.INV_PHOTOS.put(key, got.buf, { httpMetadata: { contentType: got.type } });
    await db.batch([
      db.prepare("UPDATE inv_items SET photo_key = ?, updated_at = datetime('now') WHERE id = ?").bind(key, item.id),
      db.prepare("INSERT INTO inv_photo_import (part, item_id, url, old_key, new_key, tries, done_at) VALUES (?, ?, ?, ?, ?, 1, datetime('now')) ON CONFLICT(part) DO UPDATE SET item_id = excluded.item_id, url = excluded.url, old_key = excluded.old_key, new_key = excluded.new_key, error = NULL, done_at = excluded.done_at")
        .bind(part, item.id, url, item.photo_key || null, key),
    ]);
    saved++;
  }
  return { saved, left: Object.keys(photos).length - log.size, errors };
}
