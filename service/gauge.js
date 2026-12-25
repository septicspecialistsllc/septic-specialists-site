/* Septic Specialists – live pump truck gauge. Used in the Pump truck app, the CRM dispatch board and the portal.
   TruckGauge.mount(element, { small, extra: () => gallons waiting on this phone, onChange }) asks /api/service/truck every 15 seconds while the screen is open. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])), num = (n) => (Number(n) || 0).toLocaleString("en-US");
  const css = `.tg{background:#fff;border:1px solid #DFE5D3;border-radius:16px;padding:14px 16px;margin:0 0 14px;color:#1F3D0C;text-align:left}.tg+.tg{margin-top:-4px}.tg a{color:inherit}
.tg .h{display:flex;justify-content:space-between;gap:10px;align-items:baseline;font-weight:700;font-size:.9rem}.tg .h span{font-weight:500;color:#5B6650;font-size:.8rem;text-align:right}
.tg .n{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin:6px 0 8px;font-variant-numeric:tabular-nums}.tg .n b{font-size:1.9rem;line-height:1;font-weight:800}.tg .n i{font-style:normal;color:#5B6650}.tg .n em{font-style:normal;font-weight:700;margin-left:auto}
.tg .tank{position:relative;height:46px;border-radius:23px;background:#EDF1E4;overflow:hidden;box-shadow:inset 0 0 0 2px #1F3D0C}.tg .lv{position:absolute;inset:0 auto 0 0;background:#8CC63F;transition:width .6s ease}.tg.warn .lv{background:#E9A820}.tg.full .lv{background:#B3382C}
.tg .tk{position:absolute;top:0;bottom:0;width:2px;background:rgba(31,61,12,.28)}.tg .sc{position:relative;height:16px;font-size:.72rem;color:#5B6650;margin-top:3px;font-variant-numeric:tabular-nums}.tg .sc span{position:absolute;transform:translateX(-50%)}.tg .sc span:first-child{transform:none}.tg .sc span:last-child{transform:translateX(-100%)}
.tg .m{margin-top:8px;font-size:.92rem}.tg .m b{font-weight:700}.tg .u{margin-top:4px;font-size:.78rem;color:#5B6650}.tg .bad{color:#9C2F25;font-weight:700}
.tg.sm{padding:11px 13px;margin:10px 0}.tg.sm .n b{font-size:1.35rem}.tg.sm .tank{height:26px}.tg.sm .sc{display:none}@media (prefers-reduced-motion:reduce){.tg .lv{transition:none}}`;
  const time = (iso) => { const d = new Date(iso.length > 19 ? iso : iso.replace(" ", "T") + "Z"), day = (x) => x.toLocaleDateString("en-US", { timeZone: "America/New_York" }), t = d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }); return day(d) === day(new Date()) ? t : d.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" }) + ", " + t; };
  const clock = (h) => { const [a, b] = h.split(":").map(Number); return `${((a + 11) % 12) + 1}:${String(b).padStart(2, "0")} ${a % 24 < 12 ? "AM" : "PM"}`; };
  const dname = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  function draw(d, o, stale) {
    const add = o.extra ? o.extra() : 0, shut = d.closed.includes(d.today), later = d.closed.filter((x) => x !== d.today);
    return d.trucks.map((t, i) => {
      if (t.stray) return `<div class="tg"><div class="bad">${num(t.on)} gallons logged with a truck number that isn't in Settings.</div></div>`;
      const on = t.on + (i ? 0 : add), room = Math.max(0, t.cap - on), pct = Math.min(100, Math.round(on / t.cap * 100)), lvl = pct >= 90 ? "full" : pct >= 65 ? "warn" : "", say = [];
      if (on > t.cap) say.push(`<span class="bad">${num(on - t.cap)} gallons over what the truck holds. Check the pick-ups or log the dump.</span>`);
      const n = t.next;
      if (n) { const what = `Next stop${n.address ? `, ${esc(n.address)}` : ""}: about ${num(n.gallons)} gal.`, ok = on + n.gallons <= t.cap; say.push(ok ? `<b>It fits.</b> ${what}` : shut ? `<b class="bad">Won't fit.</b> ${what} ${esc(d.dump || "The dump station")} is closed today.` : `<b class="bad">Dump first.</b> ${what}`); }
      if (on && t.to_dump && !shut) say.push(`${esc(d.dump)} is about ${t.to_dump.min} min away.`);
      if (shut) say.push(`<b>${esc(d.dump || "Dump station")} is closed today${later.length ? " and " + later.map(dname).join(", ") : ""}.</b>`); else if (later.length) say.push(`${esc(d.dump || "Dump station")} is closed ${later.map(dname).join(", ")}.`);
      return `<div class="tg ${o.small ? "sm" : ""} ${lvl}"><div class="h">Pump truck${t.name ? " " + esc(t.name) : ""}<span>${stale ? "No signal" : "Live"}</span></div>
        <div class="n"><b>${num(on)}</b><i>of ${num(t.cap)} gal</i><em>${room ? `Room for ${num(room)}` : "Full"}</em></div>
        <div class="tank" role="meter" aria-label="Gallons on the truck" aria-valuemin="0" aria-valuemax="${t.cap}" aria-valuenow="${Math.min(on, t.cap)}" aria-valuetext="${num(on)} of ${num(t.cap)} gallons"><div class="lv" style="width:${pct}%"></div>${[25, 50, 75].map((x) => `<div class="tk" style="left:${x}%"></div>`).join("")}</div>
        <div class="sc" aria-hidden="true">${[0, 25, 50, 75, 100].map((x) => `<span style="left:${x}%">${num(t.cap * x / 100)}</span>`).join("")}</div>
        ${say.length ? `<div class="m">${say.join(" ")}</div>` : ""}${o.link ? `<div class="m"><a href="${esc(o.link)}" style="font-weight:700">Pump schedule</a></div>` : ""}<div class="u">${add && !i ? `Includes ${num(add)} gal saved on this phone. ` : ""}${t.updated_at ? `Last logged ${esc(time(t.updated_at))}${t.updated_by ? " by " + esc(t.updated_by) : ""}` : "Nothing logged yet"}</div></div>`;
    }).join("");
  }
  let last = null;
  function mount(el, o = {}) {
    if (!el) return null; if (!document.getElementById("tg-css")) { const s = document.createElement("style"); s.id = "tg-css"; s.textContent = css; document.head.appendChild(s); }
    let stop = false, busy = false, timer = 0, html = "", sig = "";
    if (!last) { try { last = JSON.parse(sessionStorage.getItem("tg") || "null"); } catch {} }
    const paint = (stale) => { if (!last) return; const h = draw(last, o, stale); if (h === html) return; html = h;
      // Keep the bar itself so the level slides instead of jumping.
      const was = [...el.querySelectorAll(".lv")].map((x) => x.style.width); el.innerHTML = h; el.querySelectorAll(".lv").forEach((x, i) => { if (was[i] && was[i] !== x.style.width) { const to = x.style.width; x.style.transition = "none"; x.style.width = was[i]; void x.offsetWidth; x.style.transition = ""; x.style.width = to; } }); };
    async function tick() {
      clearTimeout(timer); if (stop) return; if (!el.isConnected) { end(); return; } if (document.hidden || busy) { timer = setTimeout(tick, 15000); return; }
      busy = true;
      try { const r = await fetch("/api/service/truck", { credentials: "same-origin" }); if (r.status === 401 || r.status === 403) { end(); el.innerHTML = ""; return; } if (!r.ok) throw new Error(r.status); last = await r.json(); try { sessionStorage.setItem("tg", JSON.stringify(last)); } catch {} if (el.isConnected) { paint(false); const s = JSON.stringify(last.trucks.map((t) => [t.on, t.pickups, t.updated_at])); if (sig && s !== sig && o.onChange) o.onChange(); sig = s; } }
      catch { paint(true); } finally { busy = false; }
      if (!stop) timer = setTimeout(tick, 15000);
    }
    const wake = () => { if (!document.hidden) tick(); }; function end() { stop = true; clearTimeout(timer); document.removeEventListener("visibilitychange", wake); removeEventListener("online", wake); }
    document.addEventListener("visibilitychange", wake); addEventListener("online", wake); paint(false); tick(); return { end, now: tick, data: () => last };
  }
  window.TruckGauge = { mount, clock };
})();
