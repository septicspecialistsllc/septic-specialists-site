/* Septic Specialists CRM — margin math for estimates. Used by the app (preview) and the Worker (saved prices).
   Gross margin % = (price − cost) / price.   Markup % = (price − cost) / cost. */
(() => {
  const n = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const r2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
  const MAX = 95;
  const okMargin = (m) => n(m) !== null && n(m) >= 0 && n(m) <= MAX;
  const toMarkup = (m) => (okMargin(m) ? (100 * m) / (100 - m) : null);
  const toMargin = (k) => (n(k) !== null && k >= 0 ? (100 * k) / (100 + Number(k)) : null);
  // Sell price for a cost at a margin: whole dollars (rounded up) from $20, cents below that.
  const priceFor = (cost, m) => { const p = Number(cost) / (1 - Number(m) / 100); return p >= 20 ? Math.ceil(r2(p) - 0.005) : r2(p); };
  const marginOf = (price, cost) => (n(price) > 0 && n(cost) !== null ? (100 * (price - cost)) / price : null);
  const hasCost = (i) => n(i.cost) > 0 || !!i.no_cost;
  const missing = (i) => !hasCost(i) && Number(i.qty) * Number(i.price) > 0; // $0 and discount lines don't need a cost
  const laborCost = (p) => r2(((p && p.labor) || []).reduce((t, l) => t + (n(l.days) || 0) * (n(l.rate) || 0), 0));

  // What each line should sell for. Returns [{ id, price }] for lines whose price changes.
  function reprice(items, p) {
    p = p || {};
    const target = okMargin(p.target) ? Number(p.target) : null, L = laborCost(p);
    const follows = (i) => (!i.price_mode || i.price_mode === "job") && n(i.cost) > 0 && Number(i.qty) > 0;
    const base = items.filter((i) => follows(i) && i.kind !== "labor").reduce((t, i) => t + i.qty * i.cost, 0);
    const load = p.labor_mode === "spread" && base > 0 ? 1 + L / base : 1; // labor spread over the lines by their cost
    const out = [];
    for (const i of items) {
      let price = null;
      if (i.price_mode === "margin" && okMargin(i.margin) && n(i.cost) > 0) price = priceFor(i.cost, i.margin);
      else if (target !== null && follows(i)) price = priceFor(i.cost * (i.kind === "labor" ? 1 : load), target);
      if (price !== null && Math.abs(price - Number(i.price)) > 0.004) out.push({ id: i.id, price });
    }
    return out;
  }
  // The job's numbers before tax.
  function summary(items, p) {
    p = p || {};
    const L = laborCost(p), line = items.some((i) => i.kind === "labor");
    let sell = 0, mats = 0, labor = 0; const miss = [];
    for (const i of items) {
      sell += i.qty * i.price;
      if (i.kind === "labor") labor += i.qty * (n(i.cost) || 0); else mats += i.qty * (i.no_cost ? 0 : n(i.cost) || 0);
      if (missing(i)) miss.push(i.id);
    }
    if (!line) labor = L;
    const cost = mats + labor, profit = sell - cost;
    return { sell: r2(sell), materials: r2(mats), labor: r2(labor), cost: r2(cost), profit: r2(profit), margin: sell > 0 ? r2((100 * profit) / sell) : null, markup: cost > 0 ? r2((100 * profit) / cost) : null, missing: miss };
  }
  globalThis.CrmPricing = { MAX, okMargin, toMarkup, toMargin, priceFor, marginOf, hasCost, missing, laborCost, reprice, summary };
})();
