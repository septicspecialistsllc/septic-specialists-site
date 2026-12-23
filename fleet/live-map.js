/* Live map shared by Fleet (Map tab) and the CRM Dispatch board (Map view).
   Leaflet + OpenStreetMap. Draws GPS-tracked vehicles, open help requests, and job sites. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LJS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", LCSS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
  let loading = null;
  function load() {
    if (window.L) return Promise.resolve(window.L);
    if (!loading) loading = new Promise((res, rej) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = LCSS; document.head.appendChild(css);
      const st = document.createElement("style");
      st.textContent = `.ssm-v{display:flex;align-items:center;gap:4px;white-space:nowrap;font:700 12px/1 Archivo,system-ui,sans-serif}
.ssm-v i{width:16px;height:16px;border-radius:50%;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);flex:none}
.ssm-v span{background:#fff;border-radius:6px;padding:3px 6px;box-shadow:0 1px 4px rgba(0,0,0,.3);color:#1F3D0C}
.ssm-a{width:34px;height:34px;border-radius:50%;background:#C62828;color:#fff;display:flex;align-items:center;justify-content:center;font:900 20px/1 system-ui;border:3px solid #fff;box-shadow:0 0 0 0 rgba(198,40,40,.6);animation:ssmp 1.6s infinite}
@keyframes ssmp{0%{box-shadow:0 0 0 0 rgba(198,40,40,.6)}70%{box-shadow:0 0 0 18px rgba(198,40,40,0)}100%{box-shadow:0 0 0 0 rgba(198,40,40,0)}}
.ssm-j{width:26px;height:26px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center}
.ssm-j b{transform:rotate(45deg);color:#fff;font:800 11px/1 Archivo,system-ui}
.leaflet-popup-content{font:14px/1.4 Archivo,system-ui,sans-serif;margin:12px 14px}.leaflet-popup-content b{display:block;font-size:15px}
.leaflet-popup-content .pb{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.leaflet-popup-content .pb button,.leaflet-popup-content .pb a{border:1px solid #ccc;background:#fff;border-radius:8px;padding:5px 9px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;color:#1F3D0C}
.leaflet-popup-content .pb .red{background:#C62828;border-color:#C62828;color:#fff}`;
      document.head.appendChild(st);
      const s = document.createElement("script"); s.src = LJS; s.onload = () => res(window.L); s.onerror = () => { loading = null; rej(new Error("The map didn't load. Check the connection and try again.")); };
      document.head.appendChild(s);
    });
    return loading;
  }
  function create(el) {
    const L = window.L;
    const map = L.map(el, { zoomControl: true }).setView([30.33, -81.66], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(map);
    return map;
  }
  const STATE = { moving: ["#2E7D32", "Moving"], stopped: ["#EF8F00", "Stopped"], offline: ["#8A8F87", "No signal"] };
  const ago = (m) => (m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`);
  function vehicles(layer, list, { link = (v) => `/fleet/#/a/${v.id}` } = {}) {
    const L = window.L;
    layer.clearLayers();
    for (const v of list) {
      const [c, label] = STATE[v.state] || STATE.offline;
      const icon = L.divIcon({ className: "", iconSize: null, iconAnchor: [8, 8], html: `<div class="ssm-v"><i style="background:${c}"></i><span>${esc(v.unit_no ? "#" + v.unit_no : v.name)}</span></div>` });
      L.marker([v.lat, v.lng], { icon, zIndexOffset: v.state === "moving" ? 500 : 0 }).addTo(layer)
        .bindPopup(`<b>${esc(v.name)}</b>${label}${v.state === "moving" && v.speed ? ` · ${Math.round(v.speed)} mph` : ""} · ${ago(v.age_min)}
          ${v.driver ? `<br>Checked out to ${esc(v.driver)}` : ""}${v.battery !== null && v.battery !== undefined ? `<br>Tracker battery ${Math.round(v.battery)}%` : ""}
          <div class="pb"><a href="${link(v)}">Open</a><a href="https://www.google.com/maps/dir/?api=1&destination=${v.lat},${v.lng}" target="_blank" rel="noopener">Directions</a><button data-trail="${v.id}">Today's trail</button></div>`);
    }
  }
  function alerts(layer, list, { onAck, onResolve } = {}) {
    const L = window.L;
    layer.clearLayers();
    for (const a of list) {
      if (a.lat === null || a.lat === undefined) continue;
      const icon = L.divIcon({ className: "", iconSize: [34, 34], iconAnchor: [17, 17], html: `<div class="ssm-a">!</div>` });
      const when = new Date(a.at.replace(" ", "T") + "Z").toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      const m = L.marker([a.lat, a.lng], { icon, zIndexOffset: 1000 }).addTo(layer)
        .bindPopup(`<b style="color:#C62828">${esc(a.user_name)} needs help</b>${esc(a.kind)}${a.asset_name ? " · " + esc(a.asset_name) : ""} · ${when}
          ${a.note ? `<br>“${esc(a.note)}”` : ""}${a.phone ? `<br><a href="tel:${esc(a.phone)}">${esc(a.phone)}</a>` : ""}
          ${a.status === "Acknowledged" ? `<br><i>${esc(a.ack_by)}: ${esc(a.ack_note || "on it")}</i>` : ""}
          <div class="pb"><a href="https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lng}" target="_blank" rel="noopener">Directions</a>
          ${a.status === "Open" && onAck ? `<button class="red" data-ack="${a.id}">On it</button>` : ""}${onResolve ? `<button data-res="${a.id}">Resolved</button>` : ""}</div>`);
      m.on("popupopen", (e) => {
        const el = e.popup.getElement();
        const ack = el.querySelector("[data-ack]"), res = el.querySelector("[data-res]");
        if (ack) ack.onclick = () => onAck(a);
        if (res) res.onclick = () => onResolve(a);
      });
    }
  }
  function jobs(layer, visits, colorOf) {
    const L = window.L;
    layer.clearLayers();
    visits.filter((v) => v.lat && v.lng).forEach((v, i) => {
      const icon = L.divIcon({ className: "", iconSize: [26, 26], iconAnchor: [13, 26], html: `<div class="ssm-j" style="background:${colorOf(v)}"><b>${v.num ?? i + 1}</b></div>` });
      const t = (s) => { const h = +s.slice(11, 13), mm = s.slice(14, 16); return `${((h + 11) % 12) + 1}${mm !== "00" ? ":" + mm : ""}${h < 12 ? "am" : "pm"}`; };
      L.marker([v.lat, v.lng], { icon }).addTo(layer).bindPopup(`<b>#${esc(v.job_no)} ${esc(v.customer || "")}</b>${t(v.start_at)}–${t(v.end_at)} · ${esc(v.staff_name || "")}<br>${esc(v.site_address || "")}
        <div class="pb"><a href="/crm/#/job/${v.job_id}">Open job</a><a href="https://www.google.com/maps/dir/?api=1&destination=${v.lat},${v.lng}" target="_blank" rel="noopener">Directions</a></div>`);
    });
  }
  function trail(layer, points) {
    const L = window.L;
    layer.clearLayers();
    if (points.length < 2) return null;
    const line = L.polyline(points.map((p) => [p.lat, p.lng]), { color: "#1565C0", weight: 4, opacity: 0.8 }).addTo(layer);
    L.circleMarker([points[0].lat, points[0].lng], { radius: 6, color: "#1565C0", fillColor: "#fff", fillOpacity: 1 }).addTo(layer).bindTooltip("Start of day");
    return line.getBounds();
  }
  function fit(map, latlngs) {
    if (!latlngs.length) return;
    if (latlngs.length === 1) map.setView(latlngs[0], 13); else map.fitBounds(window.L.latLngBounds(latlngs), { padding: [40, 40], maxZoom: 14 });
  }
  window.SSMap = { load, create, vehicles, alerts, jobs, trail, fit, STATE };
})();
