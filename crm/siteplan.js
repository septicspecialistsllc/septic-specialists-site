/* Septic Specialists CRM — line-art site plan from county parcel data.
   layout() turns a parcel outline (lon/lat) into a list of drawing pieces on a letter page (points, y up);
   toSvg() shows it on screen and toPdf() draws the same pieces into a PDF. No aerial photos, lines only. */
(function () {
  "use strict";
  const PAGE_W = 612, PAGE_H = 792;
  const DRAW = { x0: 36, x1: 576, y0: 284, y1: 744 }; // drawing area above the title block (y0 moves down to fit the title block)
  const SCALES = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 1000, 2000];

  // Things that can be placed on the plan and dragged around (sizes in feet; well is round).
  const FEATURES = {
    well: { label: "WELL", short: "W", w: 4, h: 4, round: true, min: 9 },
    meter: { label: "WATER METER", short: "WM", w: 3, h: 3, min: 8 },
    tank: { label: "SEPTIC TANK", short: "ST", w: 6, h: 12 },
    dosing: { label: "DOSING TANK", short: "DT", w: 6, h: 8 },
    drainfield: { label: "DRAIN FIELD", short: "DF", w: 20, h: 40, dash: [5, 3] },
    shed: { label: "SHED", short: "SHED", w: 10, h: 12 },
    // Surface water: measured to the closest septic part.
    pond: { label: "POND", short: "POND", w: 40, h: 30, oval: true, shape: true, water: true },
    ditch: { label: "DITCH", short: "DITCH", w: 4, h: 80, water: true, ditch: true },
    standing: { label: "STANDING WATER", short: "SW", w: 25, h: 15, oval: true, shape: true, dash: [1.5, 2], water: true },
    nwell: { label: "NEIGHBOR WELL", short: "NW", w: 4, h: 4, round: true, min: 9, outside: true, many: true },
    nowell: { label: "VACANT LOT - NO WELL", textOnly: true, outside: true, many: true },
  };
  // Free-form shapes (pond, standing water): corner points in -0.5..0.5 of the width/height, drawn as a smooth curve.
  const DEFAULT_PTS = Array.from({ length: 8 }, (_, j) => [0.5 * Math.cos((j * Math.PI) / 4), 0.5 * Math.sin((j * Math.PI) / 4)]);
  function smooth(P, n = 8) { // closed Catmull-Rom curve through the points
    const out = [], N = P.length;
    for (let i = 0; i < N; i++) {
      const p0 = P[(i - 1 + N) % N], p1 = P[i], p2 = P[(i + 1) % N], p3 = P[(i + 2) % N];
      for (let t = 0; t < 1; t += 1 / n) {
        const t2 = t * t, t3 = t2 * t;
        out.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
      }
    }
    return out;
  }
  function toFeet(ring) {
    const lat0 = ring.reduce((s, p) => s + p[1], 0) / ring.length, lon0 = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const r = (lat0 * Math.PI) / 180;
    const fy = (111132.954 - 559.822 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r)) * 3.28084;
    const fx = (111412.84 * Math.cos(r) - 93.5 * Math.cos(3 * r)) * 3.28084;
    return { f: ([lon, lat]) => [(lon - lon0) * fx, (lat - lat0) * fy] };
  }
  const area = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; } return a / 2; };
  const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  function cleanRing(pts) {
    pts = pts.slice();
    if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) < 0.01) pts.pop();
    // Drop points that sit on a straight run or make a tiny jog, so every side gets one clean dimension.
    let changed = true;
    while (changed && pts.length > 3) {
      changed = false;
      for (let i = 0; i < pts.length && pts.length > 3; i++) {
        const a = pts[(i - 1 + pts.length) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
        const ab = dist(a, b), bc = dist(b, c);
        const cross = Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
        if (ab < 0.75 || (ab && bc && cross / (ab * bc) < Math.sin((2.5 * Math.PI) / 180) && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) > 0)) {
          pts.splice(i, 1); changed = true; i--;
        }
      }
    }
    if (area(pts) < 0) pts.reverse(); // counter-clockwise: the lot is on the left of every side
    return pts;
  }
  // Closest point on segment a–b to p.
  function segNear(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
    return [a[0] + t * dx, a[1] + t * dy];
  }
  // Shortest gap between two outlines (as closed rings), with the two end points.
  function gap(A, B) {
    let best = { d: Infinity };
    const edges = (R) => R.map((p, i) => [p, R[(i + 1) % R.length]]);
    for (const [P, Q, flip] of [[A, B, false], [B, A, true]]) for (const p of P) for (const [a, b] of edges(Q)) {
      const q = segNear(p, a, b), d = dist(p, q);
      if (d < best.d) best = flip ? { d, p: q, q: p } : { d, p, q };
    }
    return best;
  }
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }
  function inside([x, y], ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // Distance from a point along a direction to the lot line (or null).
  function ray(o, d, ring) {
    let best = null;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const den = d[0] * ey - d[1] * ex; if (Math.abs(den) < 1e-9) continue;
      const t = ((a[0] - o[0]) * ey - (a[1] - o[1]) * ex) / den;
      const u = ((a[0] - o[0]) * d[1] - (a[1] - o[1]) * d[0]) / den;
      if (t > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9 && (best === null || t < best)) best = t;
    }
    return best;
  }
  const typedFt = (v) => { const t = String(v).trim(); return /^[\d.]+$/.test(t) ? t + "'" : t; };
  const ft = (v) => (v >= 100 ? v.toFixed(1) : v.toFixed(1)).replace(/\.0$/, "") + "'";
  const wrap = (s, size, maxW) => {
    const words = String(s || "").split(/\s+/).filter(Boolean), out = []; let line = "";
    const per = maxW / (size * 0.52);
    for (const w of words) { if ((line + " " + w).trim().length > per && line) { out.push(line); line = w; } else line = (line + " " + w).trim(); }
    if (line) out.push(line);
    return out;
  };

  /* data: { parcel, ring:[[lon,lat]], buildings:[{ring}], point:[lon,lat], street }
     plan: { show_existing, proposed: { on, width, depth, setback, offset }, label }
     agent: { name, phone, email }   date: "MM/DD/YYYY" */
  /* ---------- keep measurements and labels from running over the drawing ---------- */
  // A text's box on the page (centre, half sizes, angle in radians).
  const tbox = (e, p = e.p) => {
    const w = e.s.length * e.size * (e.bold ? 0.6 : 0.55) + 2, h = e.size + 1.5, a = ((e.angle || 0) * Math.PI) / 180;
    const sh = e.anchor === "start" ? w / 2 : e.anchor === "end" ? -w / 2 : 0;
    return { cx: p[0] + Math.cos(a) * sh, cy: p[1] + Math.sin(a) * sh, hw: w / 2, hh: h / 2, a };
  };
  const rbox = (b, pad = 0) => ({ cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, hw: (b.x1 - b.x0) / 2 + pad, hh: (b.y1 - b.y0) / 2 + pad, a: 0 });
  const corners = (o) => { const c = Math.cos(o.a), sn = Math.sin(o.a); return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [o.cx + c * u * o.hw - sn * v * o.hh, o.cy + sn * u * o.hw + c * v * o.hh]); };
  function hits(A, B) { // do two boxes overlap? (separating axis test)
    const pa = corners(A), pb = corners(B);
    for (const o of [A, B]) for (const ang of [o.a, o.a + Math.PI / 2]) {
      const ax = [Math.cos(ang), Math.sin(ang)], pr = (ps) => ps.map((p) => p[0] * ax[0] + p[1] * ax[1]);
      const ra = pr(pa), rb = pr(pb);
      if (Math.max(...ra) <= Math.min(...rb) || Math.max(...rb) <= Math.min(...ra)) return false;
    }
    return true;
  }
  // The part [t0, t1] of segment a→b that lies inside box o (null if none).
  function inside01(a, b, o) {
    const c = Math.cos(-o.a), sn = Math.sin(-o.a);
    const L = (p) => [c * (p[0] - o.cx) - sn * (p[1] - o.cy), sn * (p[0] - o.cx) + c * (p[1] - o.cy)];
    const p = L(a), q = L(b), d = [q[0] - p[0], q[1] - p[1]];
    let t0 = 0, t1 = 1;
    for (const [pp, dd, h] of [[p[0], d[0], o.hw], [p[1], d[1], o.hh]]) {
      if (Math.abs(dd) < 1e-9) { if (pp < -h || pp > h) return null; continue; }
      let u = (-h - pp) / dd, v = (h - pp) / dd; if (u > v) [u, v] = [v, u];
      t0 = Math.max(t0, u); t1 = Math.min(t1, v); if (t0 >= t1) return null;
    }
    return [t0, t1];
  }
  function tidy(out, boxes, blocks) {
    const items = boxes.map((b) => rbox(b, -0.4)); // a hair inside, so lines that stop at an edge still touch it
    const placed = [];
    const solid = out.filter((e) => e.t === "line" && !e.dim);
    const cost = (B, own, mineItem) => {
      let c = 0;
      for (const P of placed) if (hits(B, P)) c += 100;
      for (const I of items) if (hits(B, I)) c += 80;
      if (mineItem) { // a name must sit closer to its own item than to any other one, or it reads as the wrong label
        const dTo = (I) => Math.hypot(Math.max(I.x0 - B.cx, 0, B.cx - I.x1), Math.max(I.y0 - B.cy, 0, B.cy - I.y1));
        const mine = dTo(mineItem); if (boxes.some((I) => I !== mineItem && dTo(I) < mine - 1)) c += 70;
      }
      for (const l of solid) if (inside01(l.a, l.b, B)) c += 30;
      for (const l of out) if (l.t === "line" && l.dim && l !== own && inside01(l.a, l.b, B)) c += 6;
      return c;
    };
    // 1. Fixed text (lot lengths, street, house, names that fit inside their item) are placed first.
    const texts = out.filter((e) => e.t === "text");
    for (const e of texts) if (!e.mv && !e.blk) placed.push(tbox(e));
    // Lot lengths first (they slide along their own side), then item names, then the distances.
    const slide = (e) => {
      const { a, b, n, off, sides = [1, -1] } = e.mv, mine = out.find((l) => l.t === "line" && l.a === a && l.b === b);
      let best = null, k = 0;
      for (const t of [0.5, 0.35, 0.65, 0.22, 0.78, 0.1, 0.9]) for (const side of sides) for (const o of [off, off + 5]) {
        const p = [a[0] + (b[0] - a[0]) * t + n[0] * o * side, a[1] + (b[1] - a[1]) * t + n[1] * o * side], B = tbox(e, p);
        const c = cost(B, mine) + k++ * 0.3; if (!best || c < best.c) best = { c, p, B };
        if (best.c < 1) break;
      }
      e.p = best.p; placed.push(best.B); return { B: best.B, mine };
    };
    for (const e of texts) if (e.mv && e.mv.solid) slide(e);
    // 2. Item names (with their sizes) try above, below, right and left of the item.
    const groups = {};
    for (const e of texts) if (e.blk && blocks[e.blk]) (groups[e.blk] ||= []).push(e);
    for (const [id, list] of Object.entries(groups)) {
      const I = blocks[id], bx = list.map((e) => tbox(e));
      const x0 = Math.min(...bx.map((b) => b.cx - b.hw)), x1 = Math.max(...bx.map((b) => b.cx + b.hw)), y0 = Math.min(...bx.map((b) => b.cy - b.hh)), y1 = Math.max(...bx.map((b) => b.cy + b.hh));
      const w = x1 - x0, h = y1 - y0, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, icx = (I.x0 + I.x1) / 2, icy = (I.y0 + I.y1) / 2;
      const spots = [[cx, cy], [icx, I.y1 + 2 + h / 2], [icx, I.y0 - 2 - h / 2], [I.x1 + 3 + w / 2, icy], [I.x0 - 3 - w / 2, icy],
        [I.x1 + 3 + w / 2, I.y1 + 2 + h / 2], [I.x0 - 3 - w / 2, I.y1 + 2 + h / 2], [I.x1 + 3 + w / 2, I.y0 - 2 - h / 2], [I.x0 - 3 - w / 2, I.y0 - 2 - h / 2]];
      for (const g of [4, 9]) spots.push([icx, I.y1 + g + h / 2], [icx, I.y0 - g - h / 2], [I.x1 + g + 1 + w / 2, icy], [I.x0 - g - 1 - w / 2, icy]);
      let best = null;
      spots.forEach(([sx, sy], k) => {
        const dx = sx - cx, dy = sy - cy, B = { cx: sx, cy: sy, hw: w / 2, hh: h / 2, a: 0 };
        const c = cost(B, null, I) + k * 0.5; if (!best || c < best.c) best = { c, dx, dy, B };
      });
      list.forEach((e) => (e.p = [e.p[0] + best.dx, e.p[1] + best.dy]));
      list.forEach((e) => placed.push(tbox(e)));
    }
    // 3. Distance labels slide along their line, either side, to a clear spot.
    const own = new Map();
    for (const e of texts) if (e.mv && !e.mv.solid) { const r = slide(e); if (r.mine) own.set(r.B, r.mine); }
    // 4. Measurement lines break where they cross an item or another label.
    const cutters = [...items, ...placed.map((P) => ({ ...P, hw: P.hw + 1, hh: P.hh + 0.5 }))];
    const owners = [...items.map(() => null), ...placed.map((P) => own.get(P) || null)];
    const res = [];
    for (const e of out) {
      if (!(e.t === "line" && e.dim) || e.dim === "through") { res.push(e); continue; }
      let keep = [[0, 1]];
      cutters.forEach((C, ci) => {
        if (owners[ci] === e) return;
        const r = inside01(e.a, e.b, C); if (!r) return;
        keep = keep.flatMap(([u, v]) => (r[1] <= u || r[0] >= v ? [[u, v]] : [[u, r[0]], [r[1], v]].filter(([x, y]) => y - x > 0.002)));
      });
      const P = (t) => [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t];
      const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]);
      keep.forEach(([u, v]) => { if ((v - u) * len >= 1.5) res.push({ ...e, a: P(u), b: P(v) }); });
    }
    out.length = 0; res.forEach((e) => out.push(e));
  }

  function layout(data, plan, agent, date) {
    plan = plan || {};
    const P = toFeet(data.ring);
    let lot = cleanRing(data.ring.map(P.f));
    // The side facing the street: the one closest to the address point on the road (else the longest side).
    let fi = 0;
    if (data.point) { const sp = P.f(data.point); let bd = Infinity; lot.forEach((a, i) => { const d = segDist(sp, a, lot[(i + 1) % lot.length]); if (d < bd) { bd = d; fi = i; } }); }
    else { let bl = 0; lot.forEach((a, i) => { const l = dist(a, lot[(i + 1) % lot.length]); if (l > bl) { bl = l; fi = i; } }); }
    if (Number.isInteger(plan.front_side)) fi = ((plan.front_side % lot.length) + lot.length) % lot.length;
    const A = lot[fi], B = lot[(fi + 1) % lot.length];
    const th = -Math.atan2(B[1] - A[1], B[0] - A[0]);
    const rot = ([x, y]) => [(x - A[0]) * Math.cos(th) - (y - A[1]) * Math.sin(th), (x - A[0]) * Math.sin(th) + (y - A[1]) * Math.cos(th)];
    lot = lot.map(rot);
    const frontLen = dist(lot[fi], lot[(fi + 1) % lot.length]);
    const blds = plan.show_existing === false ? [] : (data.buildings || []).map((b) => cleanRing(b.ring.map(P.f)).map(rot)).filter((r) => r.length >= 3);
    // Proposed house, measured from the street side.
    let house = null, fits = null, dims = [];
    const pr = plan.proposed || {};
    if (pr.on) {
      const w = +pr.width || 40, dpt = +pr.depth || 50, sb = +pr.setback || 25, off = +pr.offset || 0;
      const cx = frontLen / 2 + off;
      const fy = sb;
      house = [[cx - w / 2, fy], [cx + w / 2, fy], [cx + w / 2, fy + dpt], [cx - w / 2, fy + dpt]];
      fits = house.every((p) => inside(p, lot)) && [[cx, fy + dpt / 2]].every((p) => inside(p, lot));
      var overlaps = blds.some((b) => b.some((p) => inside(p, house)) || house.some((p) => inside(p, b)));
      const mid = fy + dpt / 2;
      const front = ray([cx, fy], [0, -1], lot), rear = ray([cx, fy + dpt], [0, 1], lot), left = ray([cx - w / 2, mid], [-1, 0], lot), right = ray([cx + w / 2, mid], [1, 0], lot);
      if (front !== null) dims.push({ a: [cx, fy - front], b: [cx, fy], label: ft(front) });
      if (rear !== null) dims.push({ a: [cx, fy + dpt], b: [cx, fy + dpt + rear], label: ft(rear) });
      if (left !== null) dims.push({ a: [cx - w / 2 - left, mid], b: [cx - w / 2, mid], label: ft(left) });
      if (right !== null) dims.push({ a: [cx + w / 2, mid], b: [cx + w / 2 + right, mid], label: ft(right) });
      house.size = [w, dpt];
    }
    // The title block (written top-down from y; returns where it ended). Run once with no-op pens to measure it.
    const titleBlock = (y, text, line, scaleFt) => {
      const p = data.parcel, L0 = D.x0 + 10;
      text([L0, y], plan.title === "AS-BUILT SITE PLAN" ? "AS-BUILT SITE PLAN" : "SITE PLAN", 15, { bold: true, anchor: "start" });
      text([D.x1 - 10, y], `SCALE: 1" = ${scaleFt}'`, 9, { bold: true, anchor: "end" });
      // Scale bar
      const sbFt = scaleFt * 2, sbx = D.x1 - 10 - 144, sby = y - 16;
      line([sbx, sby], [sbx + 144, sby], 1); [0, 0.5, 1].forEach((t) => { line([sbx + 144 * t, sby - 3], [sbx + 144 * t, sby + 3], 1); text([sbx + 144 * t, sby - 11], `${Math.round(sbFt * t)}'`, 7); });
      y -= 22;
      const rows = [
        ["Property address", p.site_address || ""], ["Owner of record", p.owner || ""], ["Owner mailing address", p.owner_address || ""],
        ["Parcel ID", [p.parcel_id, p.county ? p.county + " County" : ""].filter(Boolean).join("   ")],
        ["Section / Township / Range", [p.section, p.township, p.range].filter(Boolean).join(" / ")],
        ["Lot area", p.lot_sqft ? `${Number(p.lot_sqft).toLocaleString("en-US")} sq ft (${(p.lot_sqft / 43560).toFixed(2)} acres)` : `${Math.round(Math.abs(area(lot))).toLocaleString("en-US")} sq ft (from GIS outline)`],
      ];
      for (const [k2, v] of rows) { text([L0, y], k2 + ":", 8, { bold: true, anchor: "start" }); text([L0 + 138, y], v, 8, { anchor: "start" }); y -= 12; }
      const legal = wrap(p.legal || "", 8, D.x1 - L0 - 150);
      text([L0, y], "Legal description:", 8, { bold: true, anchor: "start" });
      (legal.length ? legal.slice(0, 3) : ["—"]).forEach((l, i) => text([L0 + 138, y - i * 11], l, 8, { anchor: "start" })); y -= Math.max(1, Math.min(3, legal.length)) * 11 + 4;
      const dir = plan.app && plan.app.directions ? wrap(plan.app.directions, 7, D.x1 - L0 - 150).slice(0, 3) : [];
      if (dir.length) { text([L0, y], "Directions:", 8, { bold: true, anchor: "start" }); dir.forEach((l, i) => text([L0 + 138, y - i * 9.5], l, 7, { anchor: "start" })); y -= dir.length * 9.5 + 3; }
      if (agent) { text([L0, y], "Prepared by:", 8, { bold: true, anchor: "start" }); text([L0 + 138, y], [agent.name, agent.phone, agent.email].filter(Boolean).join("  ·  "), 8, { anchor: "start" }); y -= 12; }
      text([L0, y], plan.title === "AS-BUILT SITE PLAN" ? "As-built date:" : "Date:", 8, { bold: true, anchor: "start" }); text([L0 + 138, y], date || "", 8, { anchor: "start" }); y -= 14;
      wrap(`Lot lines from the ${p.county || "county"} property appraiser parcel map (Florida statewide parcel data${p.tax_year ? ", " + p.tax_year + " roll" : ""}). Not a boundary survey; dimensions are approximate.${blds.length ? " Existing structures from FEMA building outlines (approximate)." : ""}`, 6.5, D.x1 - L0 - 10)
        .forEach((l) => { text([L0, y], l, 6.5, { anchor: "start" }); y -= 8.5; });
      return y;
    };
    const D = { ...DRAW };
    { const noop = () => {}; const used = 1000 - titleBlock(1000, noop, noop, 10); D.y0 = Math.min(DRAW.y0, 36 + 4 + used + 26); }
    // Fit to a standard engineer's scale.
    // A neighbor's well sits outside the lot: start it just off the left side, and keep it in the drawing.
    const lx = lot.map((p) => p[0]), ly = lot.map((p) => p[1]);
    let nIdx = 0;
    for (const f of plan.features || []) if (FEATURES[f.type] && FEATURES[f.type].outside) {
      // Neighbor wells start off the left side, notes off the right; each new one a little further up.
      if (f.x === undefined || f.y === undefined) { const n = nIdx; f.x = Math.round(f.type === "nowell" ? Math.max(...lx) + 30 : Math.min(...lx) - 25); f.y = Math.round((Math.min(...ly) + Math.max(...ly)) / 2 + (n % 4) * 25 - 25); }
      nIdx++;
      f.x = Math.min(Math.max(f.x, Math.min(...lx) - 150), Math.max(...lx) + 150); f.y = Math.min(Math.max(f.y, -30), Math.max(...ly) + 150);
    }
    const all = lot.concat(house || [], ...blds, (plan.features || []).filter((f) => FEATURES[f.type] && FEATURES[f.type].outside).map((f) => [f.x, f.y]));
    const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys, -24), maxY = Math.max(...ys);
    const availW = D.x1 - D.x0 - 48, availH = D.y1 - D.y0 - 70;
    const scaleFt = SCALES.find((s) => ((maxX - minX) * 72) / s <= availW && ((maxY - minY) * 72) / s <= availH) || 5000;
    const k = 72 / scaleFt;
    const ox = (D.x0 + D.x1) / 2 - ((minX + maxX) / 2) * k, oy = D.y0 + 46 + (availH - (maxY - minY) * k) / 2 - minY * k;
    const pg = ([x, y]) => [ox + x * k, oy + y * k];
    // Where a placed item goes when it's first ticked: spread around the middle of the lot.
    const cx0 = (Math.min(...lot.map((p) => p[0])) + Math.max(...lot.map((p) => p[0]))) / 2, cy0 = (Math.min(...lot.map((p) => p[1])) + Math.max(...lot.map((p) => p[1]))) / 2;
    const spot = { well: [-0.3, 0.3], meter: [-0.35, -0.42], tank: [0.15, 0.05], dosing: [0.3, 0.05], drainfield: [0.15, 0.3], shed: [-0.3, 0.38], pond: [-0.32, 0.12], ditch: [0.44, 0.2], standing: [-0.2, -0.22] };
    const spanX = maxX - minX, spanY = maxY - Math.max(minY, 0);

    const out = []; // {t:"line",a,b,w,dash} {t:"text",p,s,size,angle,bold,anchor}
    const line = (a, b, w = 1, dash, dim) => out.push({ t: "line", a, b, w, dash, dim: dim || false });
    const text = (p, s, size = 8, o = {}) => out.push({ t: "text", p, s: String(s), size, angle: o.angle || 0, bold: !!o.bold, anchor: o.anchor || "middle", mv: o.mv, blk: o.blk });
    const boxes = []; // item outlines on the page {x0,y0,x1,y1}: measurement lines break there and labels stay off them
    const blocks = {}; // item label blocks: id -> the item's box, so the label can move around it
    const poly = (r, w, dash) => r.forEach((p, i) => line(pg(p), pg(r[(i + 1) % r.length]), w, dash));

    // Lot lines with their lengths, written just outside each side.
    poly(lot, 1.6);
    lot.forEach((a, i) => {
      const b = lot[(i + 1) % lot.length], L = dist(a, b); if (L * k < 14) return;
      const pa = pg(a), pb = pg(b), mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2;
      let ang = (Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) * 180) / Math.PI;
      const nx = (pb[1] - pa[1]) / Math.hypot(pb[0] - pa[0], pb[1] - pa[1]), ny = -(pb[0] - pa[0]) / Math.hypot(pb[0] - pa[0], pb[1] - pa[1]); // outward (right of a ccw side)
      if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
      text([mx + nx * 8, my + ny * 8], ft(L), 8, { angle: ang, bold: true, mv: { a: pa, b: pb, n: [nx, ny], off: 8, sides: [1], solid: true } });
    });
    // Road in front.
    const fa = pg([Math.min(0, minX) - 25, 0]), fb = pg([Math.max(frontLen, maxX) + 25, 0]);
    line([fa[0], fa[1] - 18], [fb[0], fb[1] - 18], 0.6);
    line([fa[0], fa[1] - 62], [fb[0], fb[1] - 62], 0.6);
    line([fa[0], fa[1] - 40], [fb[0], fb[1] - 40], 0.5, [8, 5]);
    const stName = (data.street || String(data.parcel.site_street || "").replace(/^\s*\d+[A-Z]?\s+/i, "") || "STREET").toUpperCase();
    text([pg([frontLen / 2, 0])[0], fa[1] - 29], stName, 9, { bold: true });
    // Buildings already there.
    blds.forEach((r, i) => {
      poly(r, 1);
      const c = r.reduce((s, p) => [s[0] + p[0] / r.length, s[1] + p[1] / r.length], [0, 0]); const pc = pg(c);
      if (house) { const top = Math.max(...r.map((p) => pg(p)[1])); text([pc[0], top + 6], "EXISTING STRUCTURE", 6, { bold: true }); return; }
      text([pc[0], pc[1] + 3], i === 0 ? "EXISTING HOUSE" : "EXISTING", 6.5, { bold: true });
      text([pc[0], pc[1] - 6], "STRUCTURE", 6.5);
    });
    // Proposed house with its distances to the lot lines.
    if (house) {
      const hStart = out.length;
      { const hp = house.map(pg), hx = hp.map((q) => q[0]), hy = hp.map((q) => q[1]); out.push({ t: "hit", a: [Math.min(...hx), Math.min(...hy)], b: [Math.max(...hx), Math.max(...hy)] }); }
      poly(house, 1.4);
      { const hp = house.map(pg); boxes.push({ x0: Math.min(...hp.map((q) => q[0])), x1: Math.max(...hp.map((q) => q[0])), y0: Math.min(...hp.map((q) => q[1])), y1: Math.max(...hp.map((q) => q[1])) }); }
      for (let i = 0; i < 4; i++) { const a = house[i]; const b = house[(i + 2) % 4]; if (i < 2) line(pg(a), pg(b), 0.3, [2, 3]); }
      const c = pg([(house[0][0] + house[1][0]) / 2, (house[0][1] + house[2][1]) / 2]);
      text([c[0], c[1] + 4], plan.label || "HOUSE", 7, { bold: true });
      text([c[0], c[1] - 6], `${ft(house.size[0])} x ${ft(house.size[1])}`, 7);
      dims.forEach((d) => {
        const a = pg(d.a), b = pg(d.b); line(a, b, 0.5, [3, 2], true);
        const vx = b[0] - a[0], vy = b[1] - a[1], L = Math.hypot(vx, vy) || 1, nx = -vy / L, ny = vx / L;
        line([a[0] + nx * 3, a[1] + ny * 3], [a[0] - nx * 3, a[1] - ny * 3], 0.6); line([b[0] + nx * 3, b[1] + ny * 3], [b[0] - nx * 3, b[1] - ny * 3], 0.6);
        let ang = (Math.atan2(vy, vx) * 180) / Math.PI; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
        text([(a[0] + b[0]) / 2 + nx * 7, (a[1] + b[1]) / 2 + ny * 7], d.label, 7, { angle: ang, mv: { a, b, n: [nx, ny], off: 7 } });
      });
      for (let j = hStart; j < out.length; j++) out[j].fid = "house"; // drag the whole house (and its distances) on the drawing
    }
    // Well, water meter, tanks, drain field, shed — each one a group the screen lets you drag.
    const feats = [];
    // Outline (in feet) of every placed septic part, so the well and water meter can be measured to the closest one.
    const SEPTIC = ["tank", "dosing", "drainfield"];
    const outline = (f) => { const d = FEATURES[f.type]; const w = f.rot ? +f.h || d.h : +f.w || d.w, h = f.rot ? +f.w || d.w : +f.h || d.h;
      return [[f.x - w / 2, f.y - h / 2], [f.x + w / 2, f.y - h / 2], [f.x + w / 2, f.y + h / 2], [f.x - w / 2, f.y + h / 2]]; };
    for (const f of plan.features || []) {
      if (!FEATURES[f.type] || FEATURES[f.type].outside) continue;
      if (f.x === undefined || f.y === undefined) { const o = spot[f.type] || [0, 0]; f.x = Math.round(cx0 + o[0] * spanX); f.y = Math.round(cy0 + o[1] * spanY); }
      f.x = Math.min(Math.max(f.x, minX - 15), maxX + 15); f.y = Math.min(Math.max(f.y, -10), maxY + 15);
    }
    (plan.features || []).forEach((f, i) => {
      const def = FEATURES[f.type]; if (!def) return;
      if (def.textOnly) { // a note such as "VACANT LOT - NO WELL", with a dashed box around it
        const c = pg([f.x, f.y]), t = (f.label || def.label).toUpperCase(), size = 7, tw = t.length * size * 0.6 + 10, th = size + 8, start = out.length;
        out.push({ t: "hit", a: [c[0] - tw / 2 - 4, c[1] - th / 2 - 4], b: [c[0] + tw / 2 + 4, c[1] + th / 2 + 4] });
        const x0 = c[0] - tw / 2, x1 = c[0] + tw / 2, y0 = c[1] - th / 2, y1 = c[1] + th / 2;
        boxes.push({ x0, x1, y0, y1 });
        [[[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]].forEach(([a, b]) => line(a, b, 0.6, [3, 2]));
        text(c, t, size, { bold: true });
        for (let j = start; j < out.length; j++) out[j].fid = i;
        feats.push({ i, type: f.type, x: f.x, y: f.y, outside_ok: true, to_lot: null, to_house: null, to_septic: null });
        return;
      }
      const rot = f.rot && !def.shape;
      const w = (rot ? +f.h || def.h : +f.w || def.w), h = (rot ? +f.w || def.w : +f.h || def.h);
      const c = pg([f.x, f.y]), pw = Math.max(w * k, def.min || 0), ph = Math.max(h * k, def.min || 0);
      const ctrl = def.shape ? (Array.isArray(f.pts) && f.pts.length >= 3 ? f.pts : DEFAULT_PTS).map(([u, v]) => [f.x + u * w, f.y + v * h]) : null;
      const curve = ctrl ? smooth(ctrl) : null;
      const start = out.length;
      out.push({ t: "hit", a: [c[0] - pw / 2 - 6, c[1] - ph / 2 - 6], b: [c[0] + pw / 2 + 6, c[1] + ph / 2 + 14] });
      { const ib = { x0: c[0] - pw / 2, x1: c[0] + pw / 2, y0: c[1] - ph / 2, y1: c[1] + ph / 2 }; boxes.push(ib); blocks["f" + i] = ib; }
      if (def.round) out.push({ t: "circle", c, r: pw / 2, w: 1.1 });
      else if (curve) out.push({ t: "path", pts: curve.map(pg), w: 1.1, dash: def.dash });
      if (curve && f.type === "pond") for (const [dx, dy] of [[-0.25, 0.22], [0.12, -0.2]]) {
        const x = c[0] + dx * pw, y = c[1] + dy * ph, s2 = Math.min(pw, 24) * 0.18; line([x - s2, y], [x + s2, y], 0.4); line([x - s2 * 0.6, y - 2.5], [x + s2 * 0.6, y - 2.5], 0.4);
      }
      if (def.round || curve) {}
      else if (def.oval) {
        out.push({ t: "ellipse", c, rx: pw / 2, ry: ph / 2, w: 1.1, dash: def.dash });
        if (f.type === "pond") for (const [dx, dy] of [[-0.25, 0.22], [0.12, -0.2]]) { // a couple of water marks inside
          const x = c[0] + dx * pw, y = c[1] + dy * ph, s2 = Math.min(pw, 24) * 0.18; line([x - s2, y], [x + s2, y], 0.4); line([x - s2 * 0.6, y - 2.5], [x + s2 * 0.6, y - 2.5], 0.4);
        }
      } else if (def.ditch) {
        const x0 = c[0] - pw / 2, x1 = c[0] + pw / 2, y0 = c[1] - ph / 2, y1 = c[1] + ph / 2;
        if (pw >= ph) { line([x0, y0], [x1, y0], 1); line([x0, y1], [x1, y1], 1); line([x0, c[1]], [x1, c[1]], 0.4, [6, 3]); }
        else { line([x0, y0], [x0, y1], 1); line([x1, y0], [x1, y1], 1); line([c[0], y0], [c[0], y1], 0.4, [6, 3]); }
      } else {
        const x0 = c[0] - pw / 2, x1 = c[0] + pw / 2, y0 = c[1] - ph / 2, y1 = c[1] + ph / 2;
        [[[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]].forEach(([a, b]) => line(a, b, 1.1, def.dash));
        if (f.type === "drainfield") for (const t of [1, 3]) { const yy = f.rot ? null : y0 + (ph * t) / 4, xx = f.rot ? x0 + (pw * t) / 4 : null; if (yy !== null) line([x0 + 3, yy], [x1 - 3, yy], 0.4, [2, 2]); else line([xx, y0 + 3], [xx, y1 - 3], 0.4, [2, 2]); }
      }
      const name = (f.label || def.label) + (f.off ? " (OFF PAGE)" : ""), size = 6.5;
      // Size under the name for tanks, drain field and shed (e.g. 20' x 40').
      const dimTxt = !def.round && f.type !== "meter" ? (def.ditch ? `${ft(Math.max(w, h))} LONG` : `${ft(w)} x ${ft(h)}`) : "";
      const fitsInside = !def.round && name.length * size * 0.55 < pw - 4 && ph > size + 4;
      const fitsTwo = fitsInside && ph > size * 2 + 6 && dimTxt.length * 6 * 0.55 < pw - 4;
      if (fitsTwo) { text([c[0], c[1] + 3.5], name, size, { bold: true }); text([c[0], c[1] - 4.5], dimTxt, 6); }
      else if (fitsInside) { text([c[0], c[1]], name, size, { bold: true }); if (dimTxt) text([c[0], c[1] - ph / 2 - 6], dimTxt, 6, { blk: "f" + i }); }
      else { text([c[0], c[1] + ph / 2 + (dimTxt ? 13 : 6)], name, size, { bold: true, blk: "f" + i }); if (dimTxt) text([c[0], c[1] + ph / 2 + 5], dimTxt, 6, { blk: "f" + i }); }
      // Distance to the nearest lot line and to the house (proposed house, or the nearest existing building).
      const shape = def.round ? [[f.x, f.y]] : curve ? curve : def.oval ? Array.from({ length: 28 }, (_, j) => [f.x + (w / 2) * Math.cos((j * Math.PI) / 14), f.y + (h / 2) * Math.sin((j * Math.PI) / 14)])
        : [[f.x - w / 2, f.y - h / 2], [f.x + w / 2, f.y - h / 2], [f.x + w / 2, f.y + h / 2], [f.x - w / 2, f.y + h / 2]];
      const rad = def.round ? w / 2 : 0;
      const measure = (target) => {
        const g = gap(shape, target); if (!isFinite(g.d)) return null;
        if (rad) { const L = g.d || 1; g.p = [g.p[0] + ((g.q[0] - g.p[0]) * rad) / L, g.p[1] + ((g.q[1] - g.p[1]) * rad) / L]; g.d = Math.max(0, g.d - rad); }
        return g;
      };
      const inLot = shape.every((p) => inside(p, lot));
      const toLot = measure(lot);
      // The well, water meter and shed are measured to the lot line (and the septic), not to the house.
      const homes = def.outside || def.water || f.type === "well" || f.type === "meter" || f.type === "shed" ? [] : house ? [house] : blds;
      let toHouse = null;
      for (const hb of homes) { const g = measure(hb); if (g && (!toHouse || g.d < toHouse.d)) toHouse = g; }
      if (toHouse && homes.some((hb) => shape.some((p) => inside(p, hb)))) toHouse = { ...toHouse, d: 0 };
      if (plan.show_dists !== false) {
        const dim = (g) => {
          if (!g || g.d < 0.5) return;
          const a = pg(g.p), b = pg(g.q); if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 6) return;
          line(a, b, 0.45, [2, 2], true);
          const vx = b[0] - a[0], vy = b[1] - a[1], L = Math.hypot(vx, vy) || 1, nx = -vy / L, ny = vx / L;
          line([b[0] + nx * 2.5, b[1] + ny * 2.5], [b[0] - nx * 2.5, b[1] - ny * 2.5], 0.6);
          let ang = (Math.atan2(vy, vx) * 180) / Math.PI; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
          text([(a[0] + b[0]) / 2 + nx * 5, (a[1] + b[1]) / 2 + ny * 5], ft(g.d), 6, { angle: ang, mv: { a, b, n: [nx, ny], off: 5 } });
        };
        if (f.type === "drainfield") {
          // Drain field: a distance off every side, to the lot line or the house, whichever comes first.
          const obst = [lot, ...(house ? [house] : blds)];
          for (const [o, dv] of [[[f.x - w / 2, f.y], [-1, 0]], [[f.x + w / 2, f.y], [1, 0]], [[f.x, f.y - h / 2], [0, -1]], [[f.x, f.y + h / 2], [0, 1]]]) {
            let best = null; for (const R of obst) { const t = ray(o, dv, R); if (t !== null && (best === null || t < best)) best = t; }
            if (best !== null) dim({ p: o, q: [o[0] + dv[0] * best, o[1] + dv[1] * best], d: best });
          }
        } else if (!def.water) { if (!f.off) dim(toLot); dim(toHouse); }
      }
      let toSeptic = null;
      if (f.type === "well" || f.type === "meter" || f.type === "nwell" || def.water) {
        for (const o of plan.features || []) {
          if (!SEPTIC.includes(o.type) || o.x === undefined) continue;
          const g = measure(outline(o)); if (g && (!toSeptic || g.d < toSeptic.d)) toSeptic = { ...g, name: FEATURES[o.type].label.toLowerCase() };
        }
        // A well too far away to draw: its marker sits at the edge and the distance is the one typed in.
        if (f.off && toSeptic) toSeptic = { ...toSeptic, d: +f.dist || 0, typed: true };
        if (toSeptic && plan.show_dists !== false && toSeptic.d >= 0.5) {
          const a = pg(toSeptic.p), b = pg(toSeptic.q);
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= 6) {
            line(a, b, 0.6, [4, 2], "through"); // well / meter to septic: a straight run, allowed to cross things
            const vx = b[0] - a[0], vy = b[1] - a[1], L = Math.hypot(vx, vy) || 1, nx = -vy / L, ny = vx / L;
            line([b[0] + nx * 2.5, b[1] + ny * 2.5], [b[0] - nx * 2.5, b[1] - ny * 2.5], 0.7);
            let ang = (Math.atan2(vy, vx) * 180) / Math.PI; if (ang > 90) ang -= 180; if (ang <= -90) ang += 180;
            text([(a[0] + b[0]) / 2 + nx * 5, (a[1] + b[1]) / 2 + ny * 5], ft(toSeptic.d) + (toSeptic.typed ? " (NOT TO SCALE)" : ""), 6.5, { angle: ang, bold: true, mv: { a, b, n: [nx, ny], off: 5 } });
          }
        }
      }
      for (let j = start; j < out.length; j++) out[j].fid = i;
      // Direction to push the item to change each distance (unit vector from the target toward the item, in feet).
      const unit = (g) => { if (!g) return null; const vx = g.p[0] - g.q[0], vy = g.p[1] - g.q[1], L = Math.hypot(vx, vy); return L > 0.01 ? [vx / L, vy / L] : null; };
      const vec = { lot: unit(toLot), house: unit(toHouse), septic: toSeptic && !toSeptic.typed ? unit(toSeptic) : null };
      feats.push({ i, vec, ctrl: ctrl ? ctrl.map((q) => { const pp = pg(q); return [pp[0], PAGE_H - pp[1]]; }) : null, type: f.type, x: f.x, y: f.y, in_lot: inLot, outside_ok: !!def.outside, off: !!f.off, to_lot: f.off || def.water ? null : toLot ? Math.round(toLot.d * 10) / 10 : null, to_house: toHouse ? Math.round(toHouse.d * 10) / 10 : null, to_septic: toSeptic ? Math.round(toSeptic.d * 10) / 10 : null, septic_name: toSeptic ? toSeptic.name : null, house_kind: house ? "proposed" : blds.length ? "existing" : null });
    });
    // North arrow (turned with the drawing).
    const na = th + Math.PI / 2, nc = [D.x1 - 26, D.y1 - 34];
    const tip = [nc[0] + Math.cos(na) * 20, nc[1] + Math.sin(na) * 20], tail = [nc[0] - Math.cos(na) * 20, nc[1] - Math.sin(na) * 20];
    const l1 = [tip[0] - Math.cos(na - 0.45) * 10, tip[1] - Math.sin(na - 0.45) * 10], l2 = [tip[0] - Math.cos(na + 0.45) * 10, tip[1] - Math.sin(na + 0.45) * 10];
    line(tail, tip, 1.2); line(tip, l1, 1.2); line(tip, l2, 1.2);
    text([tip[0] + Math.cos(na) * 9, tip[1] + Math.sin(na) * 9], "N", 11, { bold: true });
    // Frame.
    [[D.x0, 36, D.x1, 36], [D.x1, 36, D.x1, D.y1 + 16], [D.x1, D.y1 + 16, D.x0, D.y1 + 16], [D.x0, D.y1 + 16, D.x0, 36], [D.x0, D.y0 - 8, D.x1, D.y0 - 8]]
      .forEach(([a, b, c, d]) => line([a, b], [c, d], 1));
    tidy(out, boxes, blocks);
    // Title block, sitting right above the bottom of the frame.
    titleBlock(D.y0 - 26, text, line, scaleFt);
    return { pieces: out, feats, frame: { k, ox, oy }, area: { ...D }, scaleFt, fits, overlaps: house ? overlaps : false, sides: lot.length, frontLen, lotArea: Math.abs(area(lot)) };
  }

  const escX = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function toSvg(L) {
    const Y = (y) => PAGE_H - y;
    const one = (e) => {
      if (e.t === "hit") return `<rect x="${e.a[0].toFixed(1)}" y="${Y(e.b[1]).toFixed(1)}" width="${(e.b[0] - e.a[0]).toFixed(1)}" height="${(e.b[1] - e.a[1]).toFixed(1)}" fill="transparent" stroke="none"/>`;
      if (e.t === "path") return `<path d="M${e.pts.map((q) => `${q[0].toFixed(1)} ${Y(q[1]).toFixed(1)}`).join("L")}Z" fill="none" stroke="#000" stroke-width="${e.w}" stroke-linejoin="round"${e.dash ? ` stroke-dasharray="${e.dash.join(" ")}"` : ""}/>`;
      if (e.t === "ellipse") return `<ellipse cx="${e.c[0].toFixed(1)}" cy="${Y(e.c[1]).toFixed(1)}" rx="${e.rx.toFixed(1)}" ry="${e.ry.toFixed(1)}" fill="none" stroke="#000" stroke-width="${e.w}"${e.dash ? ` stroke-dasharray="${e.dash.join(" ")}"` : ""}/>`;
      if (e.t === "circle") return `<circle cx="${e.c[0].toFixed(1)}" cy="${Y(e.c[1]).toFixed(1)}" r="${e.r.toFixed(1)}" fill="none" stroke="#000" stroke-width="${e.w}"/>`;
      if (e.t === "line") return `<line x1="${e.a[0].toFixed(1)}" y1="${Y(e.a[1]).toFixed(1)}" x2="${e.b[0].toFixed(1)}" y2="${Y(e.b[1]).toFixed(1)}" stroke="#000" stroke-width="${e.w}"${e.dash ? ` stroke-dasharray="${e.dash.join(" ")}"` : ""}/>`;
      const x = e.p[0].toFixed(1), y = Y(e.p[1]).toFixed(1);
      return `<text x="${x}" y="${y}" font-family="Helvetica,Arial,sans-serif" font-size="${e.size}"${e.bold ? ' font-weight="700"' : ""} text-anchor="${e.anchor}" dominant-baseline="central"${e.angle ? ` transform="rotate(${(-e.angle).toFixed(1)} ${x} ${y})"` : ""}>${escX(e.s)}</text>`;
    };
    let body = "", open = null;
    for (const e of L.pieces) {
      const f = e.fid === undefined ? null : e.fid;
      if (f !== open) { if (open !== null) body += "</g>"; if (f !== null) body += `<g data-feat="${f}" class="spfeat">`; open = f; }
      body += one(e);
    }
    if (open !== null) body += "</g>";
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE_W} ${PAGE_H}" style="background:#fff;width:100%;height:auto;display:block">${body}</svg>`;
  }
  // Draw onto a pdf-lib page (or a new page added to doc).
  async function toPdf(PDFLib, doc, L) {
    const page = doc.addPage([PAGE_W, PAGE_H]);
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica), bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    const black = PDFLib.rgb(0, 0, 0);
    const clean = (s) => String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/·/g, "-").replace(/[^\x20-\x7E\xA0-\xFF]/g, "");
    for (const e of L.pieces) {
      if (e.t === "hit") continue;
      if (e.t === "path") { page.drawSvgPath("M" + e.pts.map((q) => `${q[0].toFixed(2)} ${(-q[1]).toFixed(2)}`).join(" L") + " Z", { x: 0, y: 0, borderWidth: e.w, borderColor: black, borderDashArray: e.dash || undefined }); continue; }
      if (e.t === "ellipse") { page.drawEllipse({ x: e.c[0], y: e.c[1], xScale: e.rx, yScale: e.ry, borderWidth: e.w, borderColor: black, borderDashArray: e.dash || undefined }); continue; }
      if (e.t === "circle") { page.drawCircle({ x: e.c[0], y: e.c[1], size: e.r, borderWidth: e.w, borderColor: black }); continue; }
      if (e.t === "line") { page.drawLine({ start: { x: e.a[0], y: e.a[1] }, end: { x: e.b[0], y: e.b[1] }, thickness: e.w, color: black, dashArray: e.dash || undefined }); continue; }
      const f = e.bold ? bold : font, s = clean(e.s), w = f.widthOfTextAtSize(s, e.size);
      const a = (e.angle * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
      const shift = e.anchor === "middle" ? w / 2 : e.anchor === "end" ? w : 0, down = e.size * 0.35;
      page.drawText(s, { x: e.p[0] - c * shift + sn * down, y: e.p[1] - sn * shift - c * down, size: e.size, font: f, color: black, rotate: PDFLib.degrees(e.angle) });
    }
    return page;
  }
  window.SitePlan = { layout, toSvg, toPdf, FEATURES };
})();
