/**
 * Septic Specialists – Inventory app back end
 *
 *   /inventory/          the app (static files in /inventory)
 *   /api/inventory/*     this module
 *
 * Inventory data lives in its own D1 database (INV_DB = septic-inventory,
 * schema: inventory-db/schema.sql) and photos in its own R2 bucket
 * (INV_PHOTOS = inventory-photos). Only the logins are shared with Permit
 * Progress: the session is checked against its users table (DB).
 *
 * Who can do what
 *   admin, staff   everything
 *   crew           installers / techs: take materials out for a ServiceM8 job, pick job material
 *                  lists. They never see distributors, part numbers, costs or orders.
 *   inspector      no access
 *
 * Job material lists (inv_lists): the office builds a list of materials for a ServiceM8 job;
 * installers pick from it. Anything they can't get (not enough in stock, or they took less
 * than the list) emails the office. Every pull is tied to a ServiceM8 job and leaves a note
 * on that job in ServiceM8.
 *
 * Optional variables:
 *   INVENTORY_NOTIFY_TO   who gets low-stock and shortage alerts (comma separated; default LEAD_EMAIL_TO)
 *   SERVICEM8_API_KEY     (already set) for job cards
 */
import {
  currentUser, sendMail, mailHtml, mailText, json, bad, clean, nn, oneLine, validEmail, esc, sameOrigin, readJson, randomToken,
} from "./permits.js";

export const INV_OPTIONS = {
  units: ["each", "ft", "box", "bag", "roll", "case", "pair", "gal", "lb", "yd", "set"],
  locationKinds: ["Shop", "Yard", "Truck", "Trailer", "Other"],
  categories: ["Tanks & Risers", "Lids", "Pipe", "Fittings", "Pumps", "Floats & Alarms", "Electrical", "Filters", "ATU Parts", "Chambers & Drainfield", "Stone & Fill", "Chemicals", "Tools", "Safety", "Other"],
};
const MAX_PHOTO = 12 * 1024 * 1024;

const canUse = (u) => u && ["admin", "staff", "crew"].includes(u.role);
const isOffice = (u) => u && (u.role === "admin" || u.role === "staff");
const num = (v) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
};
const fmt = (n) => (n === null || n === undefined ? "" : String(Math.round(n * 1000) / 1000));
const isLow = (it) => it.min_qty !== null && it.min_qty !== undefined && it.qty <= it.min_qty;
const notifyList = (env) => String(env.INVENTORY_NOTIFY_TO || env.LEAD_EMAIL_TO || "").split(",").map((s) => s.trim()).filter(validEmail);

// Our own QR labels hold a link: <site>/inventory/#/item/12 or #/loc/3, so a phone's
// normal camera app opens the item straight away, and the in-app scanner reads them too.
function ownCode(code) {
  const m = /\/inventory\/?#\/(item|loc)\/(\d+)/.exec(code);
  return m ? { type: m[1], id: +m[2] } : null;
}
const codeVariants = (c) => {
  const v = [c];
  if (/^0\d{12}$/.test(c)) v.push(c.slice(1));        // EAN-13 with a leading 0 = UPC-A
  if (/^\d{12}$/.test(c)) v.push("0" + c);
  return v;
};

/* ------------------------------------------------------------------ router */

export async function handleInventory(request, env, ctx) {
  if (!env.INV_DB || !env.DB) return bad("Inventory database isn't connected (INV_DB binding missing).", 503);
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/inventory/, "") || "/";
  const method = request.method;
  if (method !== "GET" && method !== "HEAD" && !sameOrigin(request)) return bad("Forbidden", 403);

  try {
    const user = await currentUser(request, env);
    if (!user) return bad("Please log in.", 401);
    if (!canUse(user)) return bad("Your login doesn't have inventory access. Ask the office.", 403);
    const office = () => (isOffice(user) ? null : bad("Only office staff can do that.", 403));
    let m;

    if (path === "/meta" && method === "GET") return meta(env, user);
    if (path === "/items" && method === "GET") return listItems(env, user);
    if (path === "/items" && method === "POST") return office() || createItem(request, env, user);
    if ((m = path.match(/^\/items\/(\d+)$/))) {
      if (method === "GET") return getItem(env, +m[1], user);
      if (method === "PATCH") return office() || updateItem(request, env, user, +m[1]);
      if (method === "DELETE") return office() || removeItem(env, +m[1]);
    }
    if ((m = path.match(/^\/items\/(\d+)\/move$/)) && method === "POST") return moveItem(request, env, user, +m[1], url, ctx);
    if ((m = path.match(/^\/items\/(\d+)\/photo$/)) && method === "POST") return office() || uploadPhoto(request, env, +m[1]);
    if ((m = path.match(/^\/items\/(\d+)\/codes$/)) && method === "POST") return office() || addCode(request, env, +m[1]);
    if ((m = path.match(/^\/items\/(\d+)\/codes$/)) && method === "DELETE") return office() || removeCode(url, env, +m[1]);
    if ((m = path.match(/^\/photo\/(\d+)$/)) && method === "GET") return getPhoto(env, +m[1]);
    if (path === "/lookup" && method === "GET") return lookup(env, url);
    if (path === "/moves" && method === "GET") return office() || listMoves(env, url);

    if (path === "/jobs" && method === "GET") return listJobs(env, user, url);
    if (path === "/jobs/find" && method === "GET") return findJob(env, url);
    if ((m = path.match(/^\/jobs\/([0-9a-f-]{36})$/)) && method === "GET") return getJob(env, user, m[1]);
    if (path === "/lists" && method === "GET") return listLists(env, url);
    if (path === "/lists" && method === "POST") return office() || saveList(request, env, user, null);
    if ((m = path.match(/^\/lists\/(\d+)$/))) {
      if (method === "GET") return getList(env, user, +m[1]);
      if (method === "PATCH") return office() || saveList(request, env, user, +m[1]);
      if (method === "DELETE") return office() || closeList(env, +m[1]);
    }
    if ((m = path.match(/^\/lists\/(\d+)\/pick$/)) && method === "POST") return pickList(request, env, user, +m[1], url, ctx);
    if (path === "/templates" && method === "GET") return office() || listTemplates(env);
    if (path === "/templates" && method === "POST") return office() || saveTemplate(request, env, user, null);
    if ((m = path.match(/^\/templates\/(\d+)$/))) {
      if (method === "PATCH") return office() || saveTemplate(request, env, user, +m[1]);
      if (method === "DELETE") return office() || deleteTemplate(env, +m[1]);
    }

    if (path === "/locations" && method === "POST") return office() || saveLocation(request, env, null);
    if ((m = path.match(/^\/locations\/(\d+)$/)) && method === "PATCH") return office() || saveLocation(request, env, +m[1]);
    if (path === "/distributors" && method === "POST") return office() || saveDistributor(request, env, null);
    if ((m = path.match(/^\/distributors\/(\d+)$/)) && method === "PATCH") return office() || saveDistributor(request, env, +m[1]);

    if (path === "/orders" && method === "GET") return office() || listOrders(env);
    if (path === "/orders" && method === "POST") return office() || createOrder(request, env, user, url);
    if ((m = path.match(/^\/orders\/(\d+)$/)) && method === "GET") return office() || getOrder(env, +m[1]);
    if ((m = path.match(/^\/orders\/(\d+)\/receive$/)) && method === "POST") return office() || receiveOrder(request, env, user, +m[1]);
    if ((m = path.match(/^\/orders\/(\d+)\/cancel$/)) && method === "POST") return office() || cancelOrder(env, +m[1]);
    if (path === "/export.csv" && method === "GET") return office() || exportCsv(env);

    return bad("Not found", 404);
  } catch (e) {
    console.log("inventory error", path, String((e && e.stack) || e));
    return bad("Something went wrong. Please try again.", 500);
  }
}

/* ------------------------------------------------------------------ lists */

async function meta(env, user) {
  const [locations, distributors, cats] = await Promise.all([
    env.INV_DB.prepare("SELECT * FROM inv_locations ORDER BY active DESC, name").all(),
    env.INV_DB.prepare("SELECT * FROM inv_distributors ORDER BY active DESC, name").all(),
    env.INV_DB.prepare("SELECT DISTINCT category FROM inv_items WHERE category IS NOT NULL AND active = 1").all(),
  ]);
  const categories = [...new Set([...INV_OPTIONS.categories, ...cats.results.map((r) => r.category)])];
  return json({
    user, options: { ...INV_OPTIONS, categories },
    locations: locations.results, distributors: isOffice(user) ? distributors.results : [],
    servicem8: !!env.SERVICEM8_API_KEY,
    storage: !!env.INV_PHOTOS, email: !!env.RESEND_API_KEY,
  });
}

const ITEM_SELECT = `SELECT i.*, l.name AS location_name, d.name AS distributor_name,
  (SELECT group_concat(code, char(10)) FROM inv_codes c WHERE c.item_id = i.id) AS codes,
  (SELECT COALESCE(SUM(ol.qty), 0) FROM inv_order_lines ol JOIN inv_orders o ON o.id = ol.order_id
     WHERE ol.item_id = i.id AND o.status = 'Sent') AS on_order
  FROM inv_items i LEFT JOIN inv_locations l ON l.id = i.location_id LEFT JOIN inv_distributors d ON d.id = i.distributor_id`;

// Installers and techs never get supplier, part number, cost or order details.
const OFFICE_ONLY = ["distributor_id", "distributor_name", "dist_part_no", "order_url", "cost", "on_order", "order_qty", "low_alerted_at"];
function forUser(item, user) {
  if (!item || isOffice(user)) return item;
  for (const k of OFFICE_ONLY) delete item[k];
  return item;
}

async function listItems(env, user) {
  const rows = (await env.INV_DB.prepare(`${ITEM_SELECT} WHERE i.active = 1 ORDER BY i.name COLLATE NOCASE`).all()).results;
  for (const r of rows) { r.codes = r.codes ? r.codes.split("\n") : []; forUser(r, user); }
  return json({ items: rows });
}

async function getItem(env, id, user) {
  const item = await env.INV_DB.prepare(`${ITEM_SELECT} WHERE i.id = ?`).bind(id).first();
  if (!item) return bad("Not found", 404);
  item.codes = item.codes ? item.codes.split("\n") : [];
  if (!isOffice(user)) {
    forUser(item, user);
    const moves = (await env.INV_DB.prepare("SELECT id, delta, qty_after, kind, job_ref, job_uuid, note, user_name, created_at FROM inv_moves WHERE item_id = ? ORDER BY id DESC LIMIT 20").bind(id).all()).results;
    return json({ item, moves, orders: [] });
  }
  const moves = (await env.INV_DB.prepare("SELECT * FROM inv_moves WHERE item_id = ? ORDER BY id DESC LIMIT 60").bind(id).all()).results;
  const orders = (await env.INV_DB.prepare(
    `SELECT o.id, o.status, o.created_at, ol.qty, d.name AS distributor_name FROM inv_order_lines ol
     JOIN inv_orders o ON o.id = ol.order_id LEFT JOIN inv_distributors d ON d.id = o.distributor_id
     WHERE ol.item_id = ? ORDER BY o.id DESC LIMIT 10`).bind(id).all()).results;
  return json({ item, moves, orders });
}

async function listMoves(env, url) {
  const limit = Math.min(500, +url.searchParams.get("limit") || 200);
  const rows = (await env.INV_DB.prepare(
    `SELECT m.*, i.name AS item_name, i.unit FROM inv_moves m JOIN inv_items i ON i.id = m.item_id ORDER BY m.id DESC LIMIT ?`
  ).bind(limit).all()).results;
  return json({ moves: rows });
}

/* ------------------------------------------------------------------ items */

function itemValues(b) {
  const v = {};
  const text = { name: 160, description: 1000, category: 80, unit: 20, bin: 80, dist_part_no: 80 };
  for (const [k, max] of Object.entries(text)) if (k in b) v[k] = k === "description" ? nn(b[k], max) : (oneLine(b[k], max) || null);
  for (const k of ["min_qty", "order_qty", "cost"]) if (k in b) v[k] = num(b[k]);
  for (const k of ["location_id", "distributor_id"]) if (k in b) v[k] = b[k] ? +b[k] || null : null;
  if ("unit" in v && !v.unit) v.unit = "each";
  if ("order_url" in b) {
    // Pasted from the Amazon app it can come with words around it: keep the link itself.
    const raw = String(b.order_url || "").trim(), m = raw.match(/https?:\/\/[^\s"'<>]+/i) || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(raw) ? ["https://" + raw] : null);
    let u = null; try { u = m ? new URL(m[0]).href.slice(0, 1000) : null; } catch {}
    if (raw && !u) v.error = "That reorder link doesn't look right. Copy the web address of the product page and paste it in.";
    v.order_url = u;
  }
  return v;
}

async function codeOwner(env, code) {
  const vs = codeVariants(code);
  return env.INV_DB.prepare(`SELECT c.item_id, i.name FROM inv_codes c JOIN inv_items i ON i.id = c.item_id WHERE c.code IN (${vs.map(() => "?").join(",")}) LIMIT 1`).bind(...vs).first();
}

async function createItem(request, env, user) {
  const b = await readJson(request);
  const v = itemValues(b);
  if (v.error) return bad(v.error);
  if (!v.name) return bad("Give the item a name.");
  const qty = num(b.qty) ?? 0;
  const code = oneLine(b.code, 200);
  if (code) {
    if (ownCode(code)) return bad("That's one of our own item labels, not a product barcode.");
    const owner = await codeOwner(env, code);
    if (owner) return bad(`That barcode already belongs to "${owner.name}".`, 409);
  }
  v.qty = qty;
  const cols = Object.keys(v);
  const r = await env.INV_DB.prepare(`INSERT INTO inv_items (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .bind(...cols.map((c) => v[c])).run();
  const id = r.meta.last_row_id;
  const stmts = [env.INV_DB.prepare("INSERT INTO inv_moves (item_id, delta, qty_after, kind, note, user_name) VALUES (?, ?, ?, 'count', 'Item added', ?)").bind(id, qty, qty, user.name)];
  if (code) stmts.push(env.INV_DB.prepare("INSERT INTO inv_codes (code, item_id) VALUES (?, ?)").bind(code, id));
  await env.INV_DB.batch(stmts);
  return json({ ok: true, id });
}

async function updateItem(request, env, user, id) {
  const before = await env.INV_DB.prepare("SELECT * FROM inv_items WHERE id = ?").bind(id).first();
  if (!before) return bad("Not found", 404);
  const v = itemValues(await readJson(request));
  if (v.error) return bad(v.error);
  if ("name" in v && !v.name) return bad("Give the item a name.");
  const cols = Object.keys(v).filter((k) => (before[k] ?? null) !== (v[k] ?? null));
  if (!cols.length) return json({ ok: true });
  await env.INV_DB.prepare(`UPDATE inv_items SET ${cols.map((c) => c + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`)
    .bind(...cols.map((c) => v[c]), id).run();
  // Raising the qty above a new min (or removing the min) clears a past alert.
  const after = { ...before, ...v };
  if (before.low_alerted_at && !isLow(after)) await env.INV_DB.prepare("UPDATE inv_items SET low_alerted_at = NULL WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

async function removeItem(env, id) {
  await env.INV_DB.prepare("UPDATE inv_items SET active = 0, updated_at = datetime('now') WHERE id = ?").bind(id).run();
  await env.INV_DB.prepare("DELETE FROM inv_codes WHERE item_id = ?").bind(id).run();
  return json({ ok: true });
}

async function moveItem(request, env, user, id, url, ctx) {
  const item = await env.INV_DB.prepare("SELECT * FROM inv_items WHERE id = ? AND active = 1").bind(id).first();
  if (!item) return bad("Not found", 404);
  const b = await readJson(request);
  const kind = ["take", "add", "count"].includes(b.kind) ? b.kind : null;
  if (!kind) return bad("Enter how many.");
  if (kind !== "take" && !isOffice(user)) return bad("Only office staff can put stock back or count it.", 403);
  const q = num(b.qty);
  if (q === null || q < 0 || (kind !== "count" && q === 0)) return bad("Enter how many.");
  const job = await jobFromBody(env, b);
  if (kind === "take" && !isOffice(user) && !job.uuid) return bad("Pick the ServiceM8 job these materials are for.");
  const note = nn(b.note, 500);

  if (kind === "take") {
    // The office gets a hard stop; installers take what's there and the office is told about the rest.
    if (q > item.qty && isOffice(user)) return bad(`Only ${fmt(item.qty)} ${item.unit} on hand. If that's wrong, do a count first.`, 409);
    const r = await takeStock(env, user, item, q, { job, note }, url, ctx);
    if (r.short > 0) {
      ctx.waitUntil(shortageEmail(env, url.origin, user, job, [{ item, wanted: q, got: r.taken, onHand: item.qty }], null));
    }
    if (job.uuid && r.taken > 0) ctx.waitUntil(jobNote(env, job.uuid, `Materials pulled by ${user.name} (inventory app):\n• ${fmt(r.taken)} ${item.unit} ${item.name}${r.short > 0 ? `\n  SHORT ${fmt(r.short)} – office notified` : ""}`));
    return json({ ok: true, qty: r.qty, taken: r.taken, short: r.short, low: r.low, alerted: r.alerted });
  }

  const delta = kind === "add" ? q : null;
  const stmts = [];
  if (kind === "count") {
    stmts.push(env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, job_ref, job_uuid, note, user_name)
      SELECT id, ? - qty, ?, 'count', ?, ?, ?, ? FROM inv_items WHERE id = ?`).bind(q, q, job.ref, job.uuid, note, user.name, id));
    stmts.push(env.INV_DB.prepare("UPDATE inv_items SET qty = ?, updated_at = datetime('now') WHERE id = ?").bind(q, id));
  } else {
    stmts.push(env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, job_ref, job_uuid, note, user_name)
      SELECT id, ?, qty + ?, 'add', ?, ?, ?, ? FROM inv_items WHERE id = ?`).bind(delta, delta, job.ref, job.uuid, note, user.name, id));
    stmts.push(env.INV_DB.prepare("UPDATE inv_items SET qty = qty + ?, updated_at = datetime('now') WHERE id = ?").bind(delta, id));
  }
  stmts.push(env.INV_DB.prepare("SELECT qty, min_qty, low_alerted_at FROM inv_items WHERE id = ?").bind(id));
  const res = await env.INV_DB.batch(stmts);
  const now = res[2].results[0];
  const low = isLow(now);
  if (!low && now.low_alerted_at) await env.INV_DB.prepare("UPDATE inv_items SET low_alerted_at = NULL WHERE id = ?").bind(id).run();
  return json({ ok: true, qty: now.qty, low, alerted: false });
}

// Take up to q (never below zero). Records the move against the job, sends the low-stock alarm once.
async function takeStock(env, user, item, q, { job, note, listId }, url, ctx) {
  const taken = Math.max(0, Math.min(q, item.qty));
  const short = Math.round((q - taken) * 1000) / 1000;
  if (taken <= 0) return { taken: 0, short, qty: item.qty, low: isLow(item), alerted: false };
  const res = await env.INV_DB.batch([
    env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, job_ref, job_uuid, list_id, note, user_name)
      SELECT id, ?, MAX(qty - ?, 0), 'take', ?, ?, ?, ?, ? FROM inv_items WHERE id = ?`).bind(-taken, taken, job.ref, job.uuid, listId || null, note || null, user.name, item.id),
    env.INV_DB.prepare("UPDATE inv_items SET qty = MAX(qty - ?, 0), updated_at = datetime('now') WHERE id = ?").bind(taken, item.id),
    env.INV_DB.prepare("SELECT qty, min_qty, low_alerted_at FROM inv_items WHERE id = ?").bind(item.id),
  ]);
  const now = res[2].results[0];
  const low = isLow(now);
  let alerted = false;
  if (low && !now.low_alerted_at) {
    await env.INV_DB.prepare("UPDATE inv_items SET low_alerted_at = datetime('now') WHERE id = ?").bind(item.id).run();
    const to = notifyList(env);
    if (to.length) {
      alerted = true;
      const d = item.distributor_id ? await env.INV_DB.prepare("SELECT name FROM inv_distributors WHERE id = ?").bind(item.distributor_id).first() : null;
      ctx.waitUntil(lowStockEmail(env, url.origin, [{ ...item, qty: now.qty, distributor_name: d && d.name }], to, user));
    }
  }
  return { taken, short, qty: now.qty, low, alerted };
}

async function lowStockEmail(env, origin, items, to, user) {
  const one = items.length === 1;
  const rows = items.map((it) => [it.name, `${fmt(it.qty)} ${it.unit} left (alarm at ${fmt(it.min_qty)})${it.distributor_name ? " · " + it.distributor_name : ""}`]);
  const paras = [one
    ? `${items[0].name} is down to ${fmt(items[0].qty)} ${items[0].unit}${user ? ` after ${user.name} took some` : ""}.`
    : `${items.length} items are at or below their low-stock alarm.`];
  const button = { href: `${origin}/inventory/#/reorder`, label: "Open the reorder list" };
  const r = await sendMail(env, {
    to, subject: one ? `Low stock: ${items[0].name}` : `Low stock: ${items.length} items need reordering`,
    html: mailHtml("Low stock alarm", rows, paras, button), text: mailText("Low stock alarm", rows, paras, button),
  });
  if (!r.ok) console.log("low stock email failed", r.error);
  return r;
}

// Weekday morning digest of everything that's low (called from the 6:30am cron in index.js).
export async function inventoryMorningDigest(env, origin) {
  if (!env.INV_DB) return;
  const to = notifyList(env);
  if (!to.length) return;
  let rows;
  try {
    rows = (await env.INV_DB.prepare(`SELECT i.*, d.name AS distributor_name FROM inv_items i LEFT JOIN inv_distributors d ON d.id = i.distributor_id
      WHERE i.active = 1 AND i.min_qty IS NOT NULL AND i.qty <= i.min_qty
      AND NOT EXISTS (SELECT 1 FROM inv_order_lines ol JOIN inv_orders o ON o.id = ol.order_id WHERE ol.item_id = i.id AND o.status = 'Sent')
      ORDER BY d.name, i.name`).all()).results;
  } catch (e) { return; } // tables not created yet
  if (rows.length) await lowStockEmail(env, origin, rows, to, null);
}

/* ------------------------------------------------------------------ photos & codes */

async function uploadPhoto(request, env, id) {
  if (!env.INV_PHOTOS) return bad("Photo storage isn't connected.", 503);
  const item = await env.INV_DB.prepare("SELECT id, photo_key FROM inv_items WHERE id = ?").bind(id).first();
  if (!item) return bad("Not found", 404);
  let form;
  try { form = await request.formData(); } catch { return bad("The photo didn't come through. Try again."); }
  const f = form.get("photo");
  if (!f || typeof f !== "object" || !("arrayBuffer" in f)) return bad("Choose a photo.");
  if (f.size > MAX_PHOTO) return bad("That photo is too big (over 12 MB).");
  const mime = /^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(f.type) ? f.type : "image/jpeg";
  const key = `inventory/item-${id}/${Date.now()}-${randomToken().slice(0, 8)}`;
  await env.INV_PHOTOS.put(key, f.stream(), { httpMetadata: { contentType: mime } });
  await env.INV_DB.prepare("UPDATE inv_items SET photo_key = ?, updated_at = datetime('now') WHERE id = ?").bind(key, id).run();
  if (item.photo_key) await env.INV_PHOTOS.delete(item.photo_key).catch(() => {});
  return json({ ok: true });
}

async function getPhoto(env, id) {
  const item = await env.INV_DB.prepare("SELECT photo_key FROM inv_items WHERE id = ?").bind(id).first();
  if (!item || !item.photo_key || !env.INV_PHOTOS) return bad("No photo", 404);
  const obj = await env.INV_PHOTOS.get(item.photo_key);
  if (!obj) return bad("No photo", 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "image/jpeg",
      "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff",
    },
  });
}

async function addCode(request, env, id) {
  const b = await readJson(request);
  const code = oneLine(b.code, 200);
  if (!code) return bad("Scan or type the barcode.");
  if (ownCode(code)) return bad("That's one of our own labels, not a product barcode.");
  const owner = await codeOwner(env, code);
  if (owner && owner.item_id !== id) return bad(`That barcode already belongs to "${owner.name}".`, 409);
  if (!owner) await env.INV_DB.prepare("INSERT INTO inv_codes (code, item_id) VALUES (?, ?)").bind(code, id).run();
  return json({ ok: true });
}

async function removeCode(url, env, id) {
  await env.INV_DB.prepare("DELETE FROM inv_codes WHERE item_id = ? AND code = ?").bind(id, url.searchParams.get("code") || "").run();
  return json({ ok: true });
}

async function lookup(env, url) {
  const code = oneLine(url.searchParams.get("code"), 300);
  if (!code) return bad("No code.");
  const own = ownCode(code);
  if (own && own.type === "item") {
    const it = await env.INV_DB.prepare("SELECT id FROM inv_items WHERE id = ? AND active = 1").bind(own.id).first();
    return json(it ? { item_id: it.id } : { code, notFound: true });
  }
  if (own && own.type === "loc") return json({ location_id: own.id });
  const owner = await codeOwner(env, code);
  if (owner) return json({ item_id: owner.item_id });
  // also match a distributor part number typed or scanned from their label
  const byPart = await env.INV_DB.prepare("SELECT id FROM inv_items WHERE active = 1 AND dist_part_no = ? COLLATE NOCASE LIMIT 1").bind(code).first();
  if (byPart) return json({ item_id: byPart.id });
  return json({ code, notFound: true });
}

/* ------------------------------------------------------------------ locations & distributors */

async function saveLocation(request, env, id) {
  const b = await readJson(request);
  const v = {
    name: oneLine(b.name, 100), kind: INV_OPTIONS.locationKinds.includes(b.kind) ? b.kind : "Other",
    notes: nn(b.notes, 500), active: b.active === false ? 0 : 1,
  };
  if (!v.name) return bad("Name the location.");
  if (id) {
    await env.INV_DB.prepare("UPDATE inv_locations SET name=?, kind=?, notes=?, active=? WHERE id=?").bind(v.name, v.kind, v.notes, v.active, id).run();
    return json({ ok: true, id });
  }
  const r = await env.INV_DB.prepare("INSERT INTO inv_locations (name, kind, notes, active) VALUES (?,?,?,?)").bind(v.name, v.kind, v.notes, v.active).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

async function saveDistributor(request, env, id) {
  const b = await readJson(request);
  const v = {
    name: oneLine(b.name, 120), contact_name: oneLine(b.contact_name, 100) || null,
    email: oneLine(b.email, 200) || null, cc_email: oneLine(b.cc_email, 300) || null,
    phone: oneLine(b.phone, 40) || null, account_no: oneLine(b.account_no, 60) || null,
    website: oneLine(b.website, 200) || null, notes: nn(b.notes, 1000), active: b.active === false ? 0 : 1,
  };
  if (!v.name) return bad("Enter the distributor's name.");
  if (v.email && !validEmail(v.email)) return bad("The order email doesn't look right.");
  if (v.cc_email && !v.cc_email.split(",").map((s) => s.trim()).every(validEmail)) return bad("A CC email doesn't look right (separate several with commas).");
  const cols = Object.keys(v);
  if (id) {
    await env.INV_DB.prepare(`UPDATE inv_distributors SET ${cols.map((c) => c + " = ?").join(", ")} WHERE id = ?`).bind(...cols.map((c) => v[c]), id).run();
    return json({ ok: true, id });
  }
  const r = await env.INV_DB.prepare(`INSERT INTO inv_distributors (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).bind(...cols.map((c) => v[c])).run();
  return json({ ok: true, id: r.meta.last_row_id });
}

/* ------------------------------------------------------------------ restock orders */

function orderEmail(dist, lines, notes, user) {
  const th = (t, right) => `<th style="text-align:${right ? "right" : "left"};padding:8px 10px;border-bottom:2px solid #8DC63F;color:#1F3D0C;font-size:13px">${t}</th>`;
  const td = (t, right) => `<td style="text-align:${right ? "right" : "left"};padding:8px 10px;border-bottom:1px solid #DDE5D3;vertical-align:top">${t}</td>`;
  const rows = lines.map((l) => `<tr>${td(`<b>${esc(fmt(l.qty))}</b>`, true)}${td(esc(l.unit))}${td(esc(l.dist_part_no || "—"))}${td(esc(l.name))}</tr>`).join("");
  const hi = dist.contact_name ? `Hi ${esc(dist.contact_name.split(" ")[0])},` : "Hello,";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;max-width:640px">
  <div style="background:#1F3D0C;color:#fff;padding:14px 18px;border-radius:10px 10px 0 0;font-weight:700">Septic Specialists LLC</div>
  <div style="border:1px solid #DDE5D3;border-top:0;padding:18px;border-radius:0 0 10px 10px">
  <p style="margin:0 0 12px">${hi}</p>
  <p style="margin:0 0 12px">Septic Specialists would like to order the following${dist.account_no ? ` on account <b>${esc(dist.account_no)}</b>` : ""}:</p>
  <table style="border-collapse:collapse;width:100%;margin:6px 0 14px;font-size:14px"><thead><tr>${th("Qty", true)}${th("Unit")}${th("Part #")}${th("Item")}</tr></thead><tbody>${rows}</tbody></table>
  ${notes ? `<p style="margin:0 0 12px"><b>Notes:</b> ${esc(notes).replace(/\n/g, "<br>")}</p>` : ""}
  <p style="margin:0 0 12px">Please reply to confirm availability, price and when it will be ready or delivered.</p>
  <p style="margin:0">Thank you,<br>${esc(user.name)}<br>Septic Specialists LLC<br>2615 Dawin Rd N, Jacksonville, FL 32207<br>(904) 999-0087 · ${esc(user.email)}</p>
  </div></div>`;
  const text = [hi, "", `Septic Specialists would like to order the following${dist.account_no ? ` on account ${dist.account_no}` : ""}:`, "",
    ...lines.map((l) => `${fmt(l.qty)} ${l.unit}  ${l.dist_part_no ? "#" + l.dist_part_no + "  " : ""}${l.name}`), "",
    notes ? `Notes: ${notes}\n` : "", "Please reply to confirm availability, price and when it will be ready or delivered.", "",
    "Thank you,", user.name, "Septic Specialists LLC", "2615 Dawin Rd N, Jacksonville, FL 32207", `(904) 999-0087 · ${user.email}`].join("\n");
  return { html, text };
}

async function createOrder(request, env, user, url) {
  const b = await readJson(request);
  const dist = await env.INV_DB.prepare("SELECT * FROM inv_distributors WHERE id = ?").bind(+b.distributor_id || 0).first();
  if (!dist) return bad("Pick a distributor.");
  const wanted = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ item_id: +l.item_id, qty: num(l.qty) })).filter((l) => l.item_id && l.qty > 0);
  if (!wanted.length) return bad("Add at least one item with a quantity.");
  const items = (await env.INV_DB.prepare(`SELECT * FROM inv_items WHERE id IN (${wanted.map(() => "?").join(",")})`).bind(...wanted.map((l) => l.item_id)).all()).results;
  const lines = wanted.map((l) => ({ ...items.find((i) => i.id === l.item_id), qty: l.qty })).filter((l) => l.name);
  const notes = nn(b.notes, 2000);
  const send = b.send_email !== false;
  if (send && !validEmail(dist.email)) return bad(`${dist.name} has no order email saved. Add it under Distributors, or save without emailing.`);

  let emailStatus = "Not emailed";
  if (send) {
    const { html, text } = orderEmail(dist, lines, notes, user);
    const cc = [...String(dist.cc_email || "").split(",").map((s) => s.trim()).filter(validEmail), ...(validEmail(user.email) ? [user.email] : [])];
    const r = await sendMail(env, {
      to: dist.email, cc, replyTo: validEmail(user.email) ? user.email : undefined,
      subject: `Order from Septic Specialists${dist.account_no ? " (acct " + dist.account_no + ")" : ""} – ${lines.length} item${lines.length > 1 ? "s" : ""}`,
      html, text,
    });
    if (!r.ok) return bad(`The email didn't send: ${r.error}. Nothing was saved, so you can try again.`, 502);
    emailStatus = `Sent ${new Date().toISOString()}`;
  }
  const r = await env.INV_DB.prepare("INSERT INTO inv_orders (distributor_id, status, email_to, email_status, notes, created_by) VALUES (?, 'Sent', ?, ?, ?, ?)")
    .bind(dist.id, send ? dist.email : null, emailStatus, notes, user.name).run();
  const orderId = r.meta.last_row_id;
  await env.INV_DB.batch(lines.map((l) => env.INV_DB.prepare("INSERT INTO inv_order_lines (order_id, item_id, qty) VALUES (?, ?, ?)").bind(orderId, l.id, l.qty)));
  return json({ ok: true, id: orderId, emailed: send });
}

async function listOrders(env) {
  const rows = (await env.INV_DB.prepare(`SELECT o.*, d.name AS distributor_name,
      (SELECT COUNT(*) FROM inv_order_lines ol WHERE ol.order_id = o.id) AS line_count
      FROM inv_orders o LEFT JOIN inv_distributors d ON d.id = o.distributor_id ORDER BY CASE o.status WHEN 'Sent' THEN 0 ELSE 1 END, o.id DESC LIMIT 200`).all()).results;
  return json({ orders: rows });
}

async function getOrder(env, id) {
  const order = await env.INV_DB.prepare("SELECT o.*, d.name AS distributor_name, d.email AS distributor_email FROM inv_orders o LEFT JOIN inv_distributors d ON d.id = o.distributor_id WHERE o.id = ?").bind(id).first();
  if (!order) return bad("Not found", 404);
  const lines = (await env.INV_DB.prepare(`SELECT ol.*, i.name, i.unit, i.dist_part_no, i.qty AS on_hand, i.photo_key IS NOT NULL AS has_photo, i.updated_at
    FROM inv_order_lines ol JOIN inv_items i ON i.id = ol.item_id WHERE ol.order_id = ?`).bind(id).all()).results;
  return json({ order, lines });
}

async function receiveOrder(request, env, user, id) {
  const order = await env.INV_DB.prepare("SELECT * FROM inv_orders WHERE id = ?").bind(id).first();
  if (!order) return bad("Not found", 404);
  if (order.status !== "Sent") return bad("This order was already closed.", 409);
  const b = await readJson(request);
  const got = new Map((Array.isArray(b.lines) ? b.lines : []).map((l) => [+l.id, num(l.received_qty)]));
  const lines = (await env.INV_DB.prepare("SELECT * FROM inv_order_lines WHERE order_id = ?").bind(id).all()).results;
  const stmts = [];
  for (const l of lines) {
    const q = got.has(l.id) ? got.get(l.id) ?? 0 : l.qty;
    stmts.push(env.INV_DB.prepare("UPDATE inv_order_lines SET received_qty = ? WHERE id = ?").bind(q, l.id));
    if (q > 0) {
      stmts.push(env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, note, user_name)
        SELECT id, ?, qty + ?, 'receive', ?, ? FROM inv_items WHERE id = ?`).bind(q, q, `Order #${id} received`, user.name, l.item_id));
      stmts.push(env.INV_DB.prepare(`UPDATE inv_items SET qty = qty + ?, updated_at = datetime('now'),
        low_alerted_at = CASE WHEN min_qty IS NULL OR qty + ? > min_qty THEN NULL ELSE low_alerted_at END WHERE id = ?`).bind(q, q, l.item_id));
    }
  }
  stmts.push(env.INV_DB.prepare("UPDATE inv_orders SET status = 'Received', received_at = datetime('now') WHERE id = ?").bind(id));
  await env.INV_DB.batch(stmts);
  return json({ ok: true });
}

async function cancelOrder(env, id) {
  await env.INV_DB.prepare("UPDATE inv_orders SET status = 'Cancelled' WHERE id = ? AND status = 'Sent'").bind(id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ export */

async function exportCsv(env) {
  const rows = (await env.INV_DB.prepare(`${ITEM_SELECT} WHERE i.active = 1 ORDER BY i.name COLLATE NOCASE`).all()).results;
  const cols = [["name", "Item"], ["category", "Category"], ["qty", "On hand"], ["unit", "Unit"], ["min_qty", "Low alarm at"], ["order_qty", "Usual order"],
    ["on_order", "On order"], ["location_name", "Location"], ["bin", "Shelf / bin"], ["distributor_name", "Distributor"], ["dist_part_no", "Part #"], ["order_url", "Reorder link"],
    ["cost", "Unit cost"], ["codes", "Barcodes"], ["description", "Description"]];
  const cell = (v) => { const s = String(v ?? "").replace(/\n/g, " | "); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map((c) => c[1]).join(","), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(","))].join("\r\n");
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  return new Response("\ufeff" + csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="inventory-${day}.csv"`, "Cache-Control": "no-store" },
  });
}

/* ------------------------------------------------------------------ ServiceM8 job cards */

async function sm8Get(env, path) {
  const res = await fetch("https://api.servicem8.com/api_1.0/" + path, { headers: { "X-API-Key": env.SERVICEM8_API_KEY, Accept: "application/json" } });
  if (!res.ok) throw new Error(`ServiceM8 ${path.split("?")[0]}: ${res.status}`);
  return res.json();
}
const f = (s) => encodeURIComponent(s);
// Small edge cache so the app doesn't hit ServiceM8 on every tap.
async function cached(key, seconds, load) {
  const cache = caches.default;
  const req = new Request("https://inventory-cache.internal/" + key);
  const hit = await cache.match(req);
  if (hit) return hit.json();
  const data = await load();
  await cache.put(req, new Response(JSON.stringify(data), { headers: { "Cache-Control": `max-age=${seconds}`, "Content-Type": "application/json" } }));
  return data;
}
const ymdNY = (d) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

async function companyName(env, uuid) {
  if (!uuid) return "";
  return cached(`company-${uuid}`, 3600, async () => {
    const rows = await sm8Get(env, `company.json?%24filter=${f(`uuid eq '${uuid}'`)}`);
    return (rows[0] && rows[0].name) || "";
  });
}
async function staffList(env) {
  return cached("staff-v1", 3600, async () => (await sm8Get(env, `staff.json?%24filter=${f("active eq 1")}`))
    .map((s) => ({ uuid: s.uuid, name: [s.first, s.last].filter(Boolean).join(" "), email: String(s.email || "").toLowerCase() })));
}
async function staffFor(env, user) {
  const staff = await staffList(env);
  const email = String(user.email || "").toLowerCase();
  const name = String(user.name || "").toLowerCase().trim();
  return staff.find((s) => s.email && s.email === email) || staff.find((s) => s.name.toLowerCase() === name) || null;
}
async function jobSummary(env, j) {
  return {
    uuid: j.uuid, no: j.generated_job_id || "", customer: await companyName(env, j.company_uuid).catch(() => ""),
    address: oneLine(j.job_address, 200) || "", description: String(j.job_description || "").trim().slice(0, 600), status: j.status,
  };
}
// The CRM (CRM_DB) keeps a copy of every ServiceM8 job, so look there first; ServiceM8 is the fallback.
async function crmJobCard(env, uuid) {
  if (!env.CRM_DB) return null;
  try {
    const j = await env.CRM_DB.prepare(
      `SELECT j.job_no, j.site_address, j.description, j.status, c.name AS customer FROM crm_jobs j
       LEFT JOIN crm_customers c ON c.id = j.customer_id WHERE j.sm8_uuid = ? AND j.active = 1 LIMIT 1`).bind(uuid).first();
    return j ? { uuid, no: String(j.job_no || ""), customer: j.customer || "", address: oneLine(j.site_address, 200) || "",
      description: String(j.description || "").trim().slice(0, 600), status: j.status } : null;
  } catch { return null; }
}
async function jobCard(env, uuid) {
  const local = await crmJobCard(env, uuid);
  if (local) return local;
  return cached(`job-${uuid}`, 120, async () => {
    const j = (await sm8Get(env, `job.json?%24filter=${f(`uuid eq '${uuid}'`)}`))[0];
    return j && String(j.active) !== "0" ? jobSummary(env, j) : null;
  });
}
async function openListsFor(env, uuids) {
  if (!uuids.length) return {};
  const rows = (await env.INV_DB.prepare(`SELECT job_uuid, COUNT(*) AS n FROM inv_lists WHERE status IN ('Open','Short') AND job_uuid IN (${uuids.map(() => "?").join(",")}) GROUP BY job_uuid`).bind(...uuids).all()).results;
  return Object.fromEntries(rows.map((l) => [l.job_uuid, l.n]));
}

// Pulls are tied to a job by its ServiceM8 uuid; the job number and name are looked up, not trusted from the browser.
async function jobFromBody(env, b) {
  const uuid = /^[0-9a-f-]{36}$/i.test(String(b.job_uuid || "")) ? String(b.job_uuid).toLowerCase() : null;
  if (uuid && env.SERVICEM8_API_KEY) {
    const j = await jobCard(env, uuid).catch(() => null);
    if (j) return { uuid, ref: oneLine(`#${j.no}${j.customer ? " " + j.customer : ""}`, 80), card: j };
  }
  return { uuid: null, ref: oneLine(b.job_ref, 80) || null, card: null };
}

// Look a job up by its ServiceM8 job number.
async function findJob(env, url) {
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected.", 503);
  const no = String(url.searchParams.get("no") || "").replace(/[^0-9A-Za-z-]/g, "").slice(0, 20);
  if (!no) return bad("Enter the job number.");
  const rows = (await sm8Get(env, `job.json?%24filter=${f(`generated_job_id eq '${no}'`)}`)).filter((j) => String(j.active) !== "0");
  if (!rows.length) return bad(`No job #${no} in ServiceM8.`, 404);
  const job = await jobSummary(env, rows[0]);
  job.open_lists = (await openListsFor(env, [job.uuid]))[job.uuid] || 0;
  return json({ job });
}

// "My jobs": scheduled for this person in ServiceM8 from yesterday through the next two weeks.
async function listJobs(env, user, url) {
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected.", 503);
  let mine = [];
  try {
    const me = await staffFor(env, user);
    if (me) {
      const now = new Date();
      const from = ymdNY(new Date(now.getTime() - 86400000)), to = ymdNY(new Date(now.getTime() + 14 * 86400000));
      const acts = await cached(`acts-${me.uuid}-${from}`, 300, () => sm8Get(env, `jobactivity.json?%24filter=${f(`active eq 1 and staff_uuid eq '${me.uuid}' and start_date gt '${from} 00:00:00' and start_date lt '${to} 23:59:59'`)}`));
      const next = {};
      for (const a of acts) if (String(a.activity_was_scheduled) === "1" && (!next[a.job_uuid] || a.start_date < next[a.job_uuid])) next[a.job_uuid] = a.start_date;
      const uuids = Object.keys(next).slice(0, 25);
      const cards = (await Promise.all(uuids.map((u) => jobCard(env, u).catch(() => null)))).filter((j) => j && j.status !== "Completed" && j.status !== "Unsuccessful");
      const lists = await openListsFor(env, cards.map((j) => j.uuid));
      mine = cards.map((j) => ({ ...j, next_visit: next[j.uuid], open_lists: lists[j.uuid] || 0 })).sort((a, b) => a.next_visit.localeCompare(b.next_visit));
    }
  } catch (e) { console.log("my jobs failed", String(e)); }
  return json({ mine });
}

async function getJob(env, user, uuid) {
  if (!env.SERVICEM8_API_KEY) return bad("ServiceM8 isn't connected.", 503);
  const job = await jobCard(env, uuid);
  if (!job) return bad("That job wasn't found in ServiceM8.", 404);
  const [acts, staff, lists, pulled] = await Promise.all([
    sm8Get(env, `jobactivity.json?%24filter=${f(`job_uuid eq '${uuid}' and active eq 1`)}`).catch(() => []),
    staffList(env).catch(() => []),
    env.INV_DB.prepare(`SELECT l.*, (SELECT COUNT(*) FROM inv_list_lines x WHERE x.list_id = l.id) AS line_count FROM inv_lists l WHERE job_uuid = ? AND status != 'Deleted' ORDER BY id DESC`).bind(uuid).all(),
    env.INV_DB.prepare(`SELECT m.id, m.delta, m.kind, m.user_name, m.created_at, m.list_id, i.name, i.unit, i.id AS item_id FROM inv_moves m JOIN inv_items i ON i.id = m.item_id WHERE m.job_uuid = ? ORDER BY m.id DESC LIMIT 200`).bind(uuid).all(),
  ]);
  const names = Object.fromEntries(staff.map((s) => [s.uuid, s.name]));
  const visits = acts.filter((a) => String(a.activity_was_scheduled) === "1").map((a) => ({ start: a.start_date, staff: names[a.staff_uuid] || "" }))
    .sort((a, b) => a.start.localeCompare(b.start));
  return json({ job, visits, lists: lists.results, pulled: pulled.results });
}

async function jobNote(env, jobUuid, note) {
  if (!env.SERVICEM8_API_KEY || !jobUuid) return;
  const res = await fetch("https://api.servicem8.com/api_1.0/note.json", {
    method: "POST", headers: { "X-API-Key": env.SERVICEM8_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ related_object: "job", related_object_uuid: jobUuid, note }),
  });
  if (!res.ok) console.log("servicem8 note failed", res.status, (await res.text()).slice(0, 200));
}

/* ------------------------------------------------------------------ job material lists */

const LIST_SELECT = `SELECT l.*, (SELECT COUNT(*) FROM inv_list_lines x WHERE x.list_id = l.id) AS line_count,
  (SELECT COALESCE(SUM(x.qty), 0) FROM inv_list_lines x WHERE x.list_id = l.id) AS qty_total,
  (SELECT COALESCE(SUM(MIN(x.picked_qty, x.qty)), 0) FROM inv_list_lines x WHERE x.list_id = l.id) AS picked_total FROM inv_lists l`;

async function listLists(env, url) {
  const all = url.searchParams.get("all") === "1";
  const rows = (await env.INV_DB.prepare(`${LIST_SELECT} WHERE l.status ${all ? "!= 'Deleted'" : "IN ('Open','Short')"} ORDER BY CASE l.status WHEN 'Short' THEN 0 WHEN 'Open' THEN 1 ELSE 2 END, l.id DESC LIMIT 300`).all()).results;
  return json({ lists: rows });
}

async function getList(env, user, id) {
  const list = await env.INV_DB.prepare(`${LIST_SELECT} WHERE l.id = ?`).bind(id).first();
  if (!list || list.status === "Deleted") return bad("Not found", 404);
  const lines = (await env.INV_DB.prepare(`SELECT x.*, i.name, i.unit, i.qty AS on_hand, i.photo_key, i.bin, i.min_qty, i.location_id, loc.name AS location_name
    FROM inv_list_lines x JOIN inv_items i ON i.id = x.item_id LEFT JOIN inv_locations loc ON loc.id = i.location_id WHERE x.list_id = ? ORDER BY loc.name, i.bin, i.name`).bind(id).all()).results;
  return json({ list, lines });
}

async function saveList(request, env, user, id) {
  const b = await readJson(request);
  const lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ item_id: +l.item_id, qty: num(l.qty) })).filter((l) => l.item_id && l.qty > 0);
  if (!lines.length) return bad("Add at least one item with a quantity.");
  const notes = nn(b.notes, 1000);
  const title = oneLine(b.title, 100) || null;
  if (id) {
    const cur = await env.INV_DB.prepare("SELECT * FROM inv_lists WHERE id = ?").bind(id).first();
    if (!cur || cur.status === "Deleted") return bad("Not found", 404);
    const old = (await env.INV_DB.prepare("SELECT * FROM inv_list_lines WHERE list_id = ?").bind(id).all()).results;
    const picked = Object.fromEntries(old.map((o) => [o.item_id, o.picked_qty || 0]));
    const stmts = [env.INV_DB.prepare("DELETE FROM inv_list_lines WHERE list_id = ?").bind(id)];
    for (const l of lines) stmts.push(env.INV_DB.prepare("INSERT INTO inv_list_lines (list_id, item_id, qty, picked_qty) VALUES (?, ?, ?, ?)").bind(id, l.item_id, l.qty, picked[l.item_id] || 0));
    const done = lines.every((l) => (picked[l.item_id] || 0) >= l.qty);
    const anyPicked = lines.some((l) => picked[l.item_id] > 0);
    const status = done ? "Picked" : anyPicked && cur.status === "Short" ? "Short" : "Open";
    stmts.push(env.INV_DB.prepare("UPDATE inv_lists SET notes = ?, title = ?, status = ? WHERE id = ?").bind(notes, title, status, id));
    await env.INV_DB.batch(stmts);
    return json({ ok: true, id });
  }
  const uuid = String(b.job_uuid || "").toLowerCase();
  const job = /^[0-9a-f-]{36}$/.test(uuid) ? await jobCard(env, uuid) : null;
  if (!job) return bad("Pick the ServiceM8 job.");
  const r = await env.INV_DB.prepare(`INSERT INTO inv_lists (job_uuid, job_no, job_customer, job_address, job_desc, title, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(uuid, job.no, job.customer, job.address, job.description.slice(0, 400), title, notes, user.name).run();
  const listId = r.meta.last_row_id;
  await env.INV_DB.batch(lines.map((l) => env.INV_DB.prepare("INSERT INTO inv_list_lines (list_id, item_id, qty, picked_qty) VALUES (?, ?, ?, 0)").bind(listId, l.item_id, l.qty)));
  return json({ ok: true, id: listId });
}

async function closeList(env, id) {
  await env.INV_DB.prepare("UPDATE inv_lists SET status = 'Deleted' WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

async function pickList(request, env, user, id, url, ctx) {
  const list = await env.INV_DB.prepare("SELECT * FROM inv_lists WHERE id = ?").bind(id).first();
  if (!list || list.status === "Deleted") return bad("Not found", 404);
  const b = await readJson(request);
  const want = new Map((Array.isArray(b.lines) ? b.lines : []).map((l) => [+l.id, num(l.qty) ?? 0]));
  const note = nn(b.note, 500);
  const lines = (await env.INV_DB.prepare("SELECT x.*, i.name, i.unit, i.qty AS on_hand, i.min_qty, i.distributor_id, i.low_alerted_at, i.id AS iid FROM inv_list_lines x JOIN inv_items i ON i.id = x.item_id WHERE x.list_id = ?").bind(id).all()).results;
  const job = { uuid: list.job_uuid, ref: oneLine(`#${list.job_no}${list.job_customer ? " " + list.job_customer : ""}`, 80) };
  const results = [], shortages = [];
  for (const l of lines) {
    const remaining = Math.max(0, l.qty - (l.picked_qty || 0));
    if (!want.has(l.id) && remaining === 0) continue;
    const q = want.has(l.id) ? want.get(l.id) : 0;
    let r = { taken: 0, short: 0, qty: l.on_hand, low: false };
    if (q > 0) {
      const item = await env.INV_DB.prepare("SELECT * FROM inv_items WHERE id = ?").bind(l.item_id).first();
      r = await takeStock(env, user, item, q, { job, note, listId: id }, url, ctx);
      if (r.taken > 0) await env.INV_DB.prepare("UPDATE inv_list_lines SET picked_qty = COALESCE(picked_qty, 0) + ? WHERE id = ?").bind(r.taken, l.id).run();
    }
    const got = (l.picked_qty || 0) + r.taken;
    results.push({ id: l.id, name: l.name, unit: l.unit, taken: r.taken, need: l.qty, got, low: r.low });
    if (got < l.qty) shortages.push({ item: l, wanted: remaining, got: r.taken, onHand: l.on_hand, need: l.qty, total: got });
  }
  const status = shortages.length ? "Short" : "Picked";
  await env.INV_DB.prepare("UPDATE inv_lists SET status = ?, picked_by = ?, picked_at = datetime('now') WHERE id = ?").bind(status, user.name, id).run();
  if (shortages.length) ctx.waitUntil(shortageEmail(env, url.origin, user, { ...job, card: { no: list.job_no, customer: list.job_customer, address: list.job_address } }, shortages, id));
  const pulled = results.filter((r) => r.taken > 0);
  if (pulled.length || shortages.length) ctx.waitUntil(jobNote(env, list.job_uuid, [
    `Materials pulled by ${user.name} from material list #${id} (inventory app):`,
    ...pulled.map((r) => `• ${fmt(r.taken)} ${r.unit} ${r.name}`),
    ...(shortages.length ? ["SHORT – office notified:", ...shortages.map((s) => `• ${s.item.name}: has ${fmt(s.total)} of ${fmt(s.need)} ${s.item.unit}`)] : []),
  ].join("\n")));
  return json({ ok: true, status, results, short: shortages.map((s) => ({ name: s.item.name, unit: s.item.unit, need: s.need, got: s.total })) });
}

async function shortageEmail(env, origin, user, job, shortages, listId) {
  const to = notifyList(env);
  if (!to.length) return;
  const c = job.card || {};
  const head = c.no ? `Job #${c.no}${c.customer ? " – " + c.customer : ""}` : job.ref || "No job";
  const rows = [
    ["Job", head], ...(c.address ? [["Address", c.address]] : []), ["Pulled by", user.name],
    ...shortages.map((s) => [s.item.name, s.need !== undefined
      ? `Has ${fmt(s.total)} of ${fmt(s.need)} ${s.item.unit} (short ${fmt(s.need - s.total)}). ${fmt(s.onHand)} were in stock.`
      : `Needed ${fmt(s.wanted)} ${s.item.unit}, got ${fmt(s.got)}. Only ${fmt(s.onHand)} were in stock.`]),
  ];
  const paras = [`${user.name} couldn't get everything needed for ${head}.`];
  const button = { href: `${origin}/inventory/#${listId ? "/list/" + listId : "/reorder"}`, label: listId ? "Open the material list" : "Open the reorder list" };
  const r = await sendMail(env, {
    to, subject: `Short on materials: ${head}`,
    html: mailHtml("Materials short for a job", rows, paras, button), text: mailText("Materials short for a job", rows, paras, button),
  });
  if (!r.ok) console.log("shortage email failed", r.error);
}

/* ------------------------------------------------------------------ list templates */

async function listTemplates(env) {
  const [t, l] = await Promise.all([
    env.INV_DB.prepare("SELECT * FROM inv_templates WHERE active = 1 ORDER BY name COLLATE NOCASE").all(),
    env.INV_DB.prepare(`SELECT tl.template_id, tl.item_id, tl.qty, i.name, i.unit FROM inv_template_lines tl
      JOIN inv_templates t ON t.id = tl.template_id JOIN inv_items i ON i.id = tl.item_id WHERE t.active = 1 AND i.active = 1 ORDER BY tl.id`).all(),
  ]);
  const by = {};
  for (const x of l.results) (by[x.template_id] ||= []).push({ item_id: x.item_id, qty: x.qty, name: x.name, unit: x.unit });
  return json({ templates: t.results.map((x) => ({ ...x, lines: by[x.id] || [] })) });
}

async function saveTemplate(request, env, user, id) {
  const b = await readJson(request);
  const name = oneLine(b.name, 100);
  if (!name) return bad("Name the template, e.g. \"Aerobic pump swap\".");
  const seen = new Set();
  const lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ item_id: +l.item_id, qty: num(l.qty) }))
    .filter((l) => l.item_id && l.qty > 0 && !seen.has(l.item_id) && seen.add(l.item_id));
  if (!lines.length) return bad("Add at least one item with a quantity.");
  const notes = nn(b.notes, 1000);
  if (id) {
    const cur = await env.INV_DB.prepare("SELECT id FROM inv_templates WHERE id = ? AND active = 1").bind(id).first();
    if (!cur) return bad("Not found", 404);
    await env.INV_DB.batch([
      env.INV_DB.prepare("UPDATE inv_templates SET name = ?, notes = ?, updated_at = datetime('now') WHERE id = ?").bind(name, notes, id),
      env.INV_DB.prepare("DELETE FROM inv_template_lines WHERE template_id = ?").bind(id),
      ...lines.map((l) => env.INV_DB.prepare("INSERT INTO inv_template_lines (template_id, item_id, qty) VALUES (?, ?, ?)").bind(id, l.item_id, l.qty)),
    ]);
    return json({ ok: true, id });
  }
  const r = await env.INV_DB.prepare("INSERT INTO inv_templates (name, notes, created_by) VALUES (?, ?, ?)").bind(name, notes, user.name).run();
  const tid = r.meta.last_row_id;
  await env.INV_DB.batch(lines.map((l) => env.INV_DB.prepare("INSERT INTO inv_template_lines (template_id, item_id, qty) VALUES (?, ?, ?)").bind(tid, l.item_id, l.qty)));
  return json({ ok: true, id: tid });
}

async function deleteTemplate(env, id) {
  await env.INV_DB.prepare("UPDATE inv_templates SET active = 0 WHERE id = ?").bind(id).run();
  return json({ ok: true });
}
