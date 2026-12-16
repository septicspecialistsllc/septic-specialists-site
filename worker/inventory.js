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
 *   crew           scan, take / add / count, add photos and barcodes (no edits, no orders)
 *   inspector      no access
 *
 * Optional variables:
 *   INVENTORY_NOTIFY_TO   who gets low-stock alerts (comma separated; default LEAD_EMAIL_TO)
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
    if (path === "/items" && method === "GET") return listItems(env);
    if (path === "/items" && method === "POST") return office() || createItem(request, env, user);
    if ((m = path.match(/^\/items\/(\d+)$/))) {
      if (method === "GET") return getItem(env, +m[1]);
      if (method === "PATCH") return office() || updateItem(request, env, user, +m[1]);
      if (method === "DELETE") return office() || removeItem(env, +m[1]);
    }
    if ((m = path.match(/^\/items\/(\d+)\/move$/)) && method === "POST") return moveItem(request, env, user, +m[1], url, ctx);
    if ((m = path.match(/^\/items\/(\d+)\/photo$/)) && method === "POST") return uploadPhoto(request, env, +m[1]);
    if ((m = path.match(/^\/items\/(\d+)\/codes$/)) && method === "POST") return addCode(request, env, +m[1]);
    if ((m = path.match(/^\/items\/(\d+)\/codes$/)) && method === "DELETE") return office() || removeCode(url, env, +m[1]);
    if ((m = path.match(/^\/photo\/(\d+)$/)) && method === "GET") return getPhoto(env, +m[1]);
    if (path === "/lookup" && method === "GET") return lookup(env, url);
    if (path === "/moves" && method === "GET") return listMoves(env, url);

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
    locations: locations.results, distributors: distributors.results,
    storage: !!env.INV_PHOTOS, email: !!env.RESEND_API_KEY,
  });
}

const ITEM_SELECT = `SELECT i.*, l.name AS location_name, d.name AS distributor_name,
  (SELECT group_concat(code, char(10)) FROM inv_codes c WHERE c.item_id = i.id) AS codes,
  (SELECT COALESCE(SUM(ol.qty), 0) FROM inv_order_lines ol JOIN inv_orders o ON o.id = ol.order_id
     WHERE ol.item_id = i.id AND o.status = 'Sent') AS on_order
  FROM inv_items i LEFT JOIN inv_locations l ON l.id = i.location_id LEFT JOIN inv_distributors d ON d.id = i.distributor_id`;

async function listItems(env) {
  const rows = (await env.INV_DB.prepare(`${ITEM_SELECT} WHERE i.active = 1 ORDER BY i.name COLLATE NOCASE`).all()).results;
  for (const r of rows) r.codes = r.codes ? r.codes.split("\n") : [];
  return json({ items: rows });
}

async function getItem(env, id) {
  const item = await env.INV_DB.prepare(`${ITEM_SELECT} WHERE i.id = ?`).bind(id).first();
  if (!item) return bad("Not found", 404);
  item.codes = item.codes ? item.codes.split("\n") : [];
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
  return v;
}

async function codeOwner(env, code) {
  const vs = codeVariants(code);
  return env.INV_DB.prepare(`SELECT c.item_id, i.name FROM inv_codes c JOIN inv_items i ON i.id = c.item_id WHERE c.code IN (${vs.map(() => "?").join(",")}) LIMIT 1`).bind(...vs).first();
}

async function createItem(request, env, user) {
  const b = await readJson(request);
  const v = itemValues(b);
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
  const q = num(b.qty);
  if (!kind || q === null || q < 0 || (kind !== "count" && q === 0)) return bad("Enter how many.");
  const job = oneLine(b.job_ref, 80) || null;
  const note = nn(b.note, 500);
  let newQty;
  if (kind === "take") {
    newQty = Math.round((item.qty - q) * 1000) / 1000;
    if (newQty < 0) return bad(`Only ${fmt(item.qty)} ${item.unit} on hand. If that's wrong, do a count first.`, 409);
  } else if (kind === "add") newQty = Math.round((item.qty + q) * 1000) / 1000;
  else newQty = q;
  const delta = kind === "take" ? -q : kind === "add" ? q : null;

  const stmts = [];
  if (kind === "count") {
    stmts.push(env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, job_ref, note, user_name)
      SELECT id, ? - qty, ?, 'count', ?, ?, ? FROM inv_items WHERE id = ?`).bind(q, q, job, note, user.name, id));
    stmts.push(env.INV_DB.prepare("UPDATE inv_items SET qty = ?, updated_at = datetime('now') WHERE id = ?").bind(q, id));
  } else {
    stmts.push(env.INV_DB.prepare(`INSERT INTO inv_moves (item_id, delta, qty_after, kind, job_ref, note, user_name)
      SELECT id, ?, qty + ?, ?, ?, ?, ? FROM inv_items WHERE id = ?`).bind(delta, delta, kind, job, note, user.name, id));
    stmts.push(env.INV_DB.prepare("UPDATE inv_items SET qty = qty + ?, updated_at = datetime('now') WHERE id = ?").bind(delta, id));
  }
  stmts.push(env.INV_DB.prepare("SELECT qty, min_qty, low_alerted_at FROM inv_items WHERE id = ?").bind(id));
  const res = await env.INV_DB.batch(stmts);
  const now = res[2].results[0];
  const low = isLow(now);
  let alerted = false;
  if (low && !now.low_alerted_at) {
    await env.INV_DB.prepare("UPDATE inv_items SET low_alerted_at = datetime('now') WHERE id = ?").bind(id).run();
    const to = notifyList(env);
    if (to.length) { alerted = true; ctx.waitUntil(lowStockEmail(env, url.origin, [{ ...item, qty: now.qty }], to, user)); }
  } else if (!low && now.low_alerted_at) {
    await env.INV_DB.prepare("UPDATE inv_items SET low_alerted_at = NULL WHERE id = ?").bind(id).run();
  }
  return json({ ok: true, qty: now.qty, low, alerted });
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
  <p style="margin:0">Thank you,<br>${esc(user.name)}<br>Septic Specialists LLC<br>2615 Dawin Rd N, Jacksonville, FL 32207<br>(904) 980-0493 · ${esc(user.email)}</p>
  </div></div>`;
  const text = [hi, "", `Septic Specialists would like to order the following${dist.account_no ? ` on account ${dist.account_no}` : ""}:`, "",
    ...lines.map((l) => `${fmt(l.qty)} ${l.unit}  ${l.dist_part_no ? "#" + l.dist_part_no + "  " : ""}${l.name}`), "",
    notes ? `Notes: ${notes}\n` : "", "Please reply to confirm availability, price and when it will be ready or delivered.", "",
    "Thank you,", user.name, "Septic Specialists LLC", "2615 Dawin Rd N, Jacksonville, FL 32207", `(904) 980-0493 · ${user.email}`].join("\n");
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
    ["on_order", "On order"], ["location_name", "Location"], ["bin", "Shelf / bin"], ["distributor_name", "Distributor"], ["dist_part_no", "Part #"],
    ["cost", "Unit cost"], ["codes", "Barcodes"], ["description", "Description"]];
  const cell = (v) => { const s = String(v ?? "").replace(/\n/g, " | "); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map((c) => c[1]).join(","), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(","))].join("\r\n");
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  return new Response("\ufeff" + csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="inventory-${day}.csv"`, "Cache-Control": "no-store" },
  });
}
