/* "Get help" button: used by the Staff dashboard and the Fleet app.
   Sends the employee's GPS location to the office (email + text), keeps updating it while help is on the way,
   and shows the office's reply ("On my way, 20 min"). Talks to /api/fleet/alerts. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (path, opt = {}) => {
    const res = await fetch("/api/fleet" + path, { method: opt.method || "GET", credentials: "same-origin", headers: opt.body ? { "Content-Type": "application/json" } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  };
  const fmt = (s) => (s ? new Date(s.replace(" ", "T") + "Z").toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "");
  let watchId = null, lastSent = 0, pollT = null, banners = new Set();

  if (!document.getElementById("ss-help-css")) {
    const st = document.createElement("style");
    st.id = "ss-help-css";
    st.textContent = `
.helpbtn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:58px;border:0;border-radius:14px;background:#C62828;color:#fff;font:inherit;font-weight:800;font-size:1.05rem;cursor:pointer;box-shadow:0 6px 16px rgba(198,40,40,.25)}
.helpbtn svg{width:24px;height:24px}
.help911{display:flex;gap:10px;align-items:center;background:#FDECEA;border:1px solid #F5C2BE;border-radius:12px;padding:10px 12px;margin-bottom:12px;color:#8E1B1B;font-weight:600}
.help911 a{margin-left:auto;background:#C62828;color:#fff;border-radius:10px;padding:8px 14px;text-decoration:none;font-weight:800;white-space:nowrap}
.hkinds{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.hkinds label{display:flex;align-items:center;justify-content:center;text-align:center;min-height:48px;border:2px solid var(--line,#ddd);border-radius:12px;font-weight:700;cursor:pointer;padding:4px}
.hkinds input{display:none}.hkinds input:checked+span{color:#fff}.hkinds label:has(input:checked){background:#C62828;border-color:#C62828;color:#fff}
.hloc{border-radius:10px;padding:10px 12px;margin:12px 0;font-weight:600;background:#F2F4EF}
.hloc.ok{background:#E8F5E9;color:#1B5E20}.hloc.bad{background:#FFF4E5;color:#8a5a00}
.helpbanner{border-radius:14px;padding:14px;margin-bottom:14px;background:#C62828;color:#fff}
.helpbanner.ack{background:#1565C0}.helpbanner b{display:block;font-size:1.05rem}.helpbanner .m{opacity:.92;font-size:.92rem;margin-top:4px}
.helpbanner button{margin-top:10px;background:#fff;color:#222;border:0;border-radius:10px;padding:8px 14px;font:inherit;font-weight:700;cursor:pointer}
@media (max-width:420px){.hkinds{grid-template-columns:1fr 1fr}}`;
    document.head.appendChild(st);
  }
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';

  function getPos(timeout = 15000) {
    return new Promise((res) => {
      if (!navigator.geolocation) return res({ error: "This phone can't share its location." });
      navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
        (e) => res({ error: e.code === 1 ? "Location is blocked for this site. Turn it on in your phone's settings, or tell the office where you are." : "Couldn't get your location." }),
        { enableHighAccuracy: true, timeout, maximumAge: 30000 });
    });
  }
  function startTracking(id) {
    if (watchId !== null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition((p) => {
      if (Date.now() - lastSent < 45000) return;
      lastSent = Date.now();
      api(`/alerts/${id}`, { method: "PATCH", body: { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy } }).catch(() => {});
    }, () => {}, { enableHighAccuracy: true, maximumAge: 20000 });
  }
  function stopTracking() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; }

  async function open({ assetId } = {}) {
    let info;
    try { info = await api("/alerts/mine"); } catch (e) { alert(e.message); return; }
    const out = info.out[0];
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate><div class="sh"><h2 style="color:#C62828">Get help</h2><button type="button" class="iconbtn" data-close aria-label="Close" style="font-size:22px">×</button></div><div class="body">
      <div class="help911">Anyone hurt or in danger? Call 911 first. <a href="tel:911">Call 911</a></div>
      <label class="f">What happened?</label>
      <div class="hkinds">${info.kinds.map((k, i) => `<label><input type="radio" name="kind" value="${esc(k)}" ${i === 0 ? "checked" : ""}><span>${esc(k)}</span></label>`).join("")}</div>
      <label class="f">Vehicle / equipment</label>
      <select class="i" name="asset_id"><option value="">None / not listed</option>${info.assets.map((a) => `<option value="${a.id}" ${(assetId ? a.id === assetId : out && a.id === out.id) ? "selected" : ""}>${esc(a.name)}${a.unit_no ? " #" + esc(a.unit_no) : ""}</option>`).join("")}</select>
      <label class="f">Anything else? (optional)</label><textarea class="i" name="note" rows="2" placeholder="e.g. Blown tire on I-295 south near exit 12"></textarea>
      <label class="f">Best number to reach you (optional)</label><input class="i" name="phone" type="tel" inputmode="tel" placeholder="Your phone on file is used if blank">
      <div class="hloc" id="hloc">Finding your location…</div><div class="errbox"></div></div>
      <div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit" style="background:#C62828;color:#fff">Send for help</button></div></form>`;
    document.body.appendChild(scrim);
    document.body.style.overflow = "hidden";
    const close = () => { scrim.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form"), loc = form.querySelector("#hloc");
    let pos = null;
    getPos().then((p) => {
      pos = p;
      if (p.error) { loc.className = "hloc bad"; loc.textContent = p.error + " You can still send it."; }
      else { loc.className = "hloc ok"; loc.textContent = `Location found${p.accuracy ? ` (within about ${Math.max(5, Math.round(p.accuracy))} m)` : ""}. It's sent with your request.`; }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Sending…";
      if (!pos) { loc.textContent = "Still finding your location…"; pos = await getPos(8000); }
      const f = Object.fromEntries(new FormData(form));
      try {
        const r = await api("/alerts", { method: "POST", body: { ...f, asset_id: f.asset_id || null, ...(pos && !pos.error ? pos : {}) } });
        close();
        startTracking(r.id);
        refresh();
        const t = document.createElement("div"); t.className = "toast"; t.textContent = "Help request sent to the office"; document.body.appendChild(t); setTimeout(() => t.remove(), 3500);
      } catch (x) { form.querySelector(".errbox").innerHTML = `<div class="err">${esc(x.message)} If you can't send it, call the office.</div>`; btn.disabled = false; btn.textContent = "Send for help"; }
    });
  }

  // Banner showing an open request and the office's reply. Mount it on a page; it refreshes itself.
  async function refresh() {
    if (!banners.size) return;
    let d;
    try { d = await api("/alerts/mine"); } catch { return; }
    const a = d.alerts.find((x) => x.status !== "Resolved");
    for (const el of banners) {
      if (!document.body.contains(el)) { banners.delete(el); continue; }
      el.innerHTML = a ? `<div class="helpbanner ${a.status === "Acknowledged" ? "ack" : ""}">
        <b>${a.status === "Acknowledged" ? `${esc(a.ack_by)} got your request` : "Help request sent — waiting for the office"}</b>
        <div class="m">${esc(a.kind)}${a.asset_name ? " · " + esc(a.asset_name) : ""} · sent ${fmt(a.at)}${a.lat !== null ? " · your location is being shared" : " · no location shared"}</div>
        ${a.ack_note ? `<div class="m" style="font-weight:700">“${esc(a.ack_note)}”</div>` : ""}
        <button type="button" data-ok="${a.id}">I'm OK now — cancel</button></div>` : "";
      const b = el.querySelector("[data-ok]");
      if (b) b.onclick = async () => { if (!confirm("Cancel the help request?")) return; await api(`/alerts/${b.dataset.ok}`, { method: "PATCH", body: { cancel: true } }).catch(() => {}); stopTracking(); refresh(); };
    }
    if (a) startTracking(a.id); else stopTracking();
    clearTimeout(pollT);
    pollT = setTimeout(refresh, a ? 15000 : 60000);
  }
  function mount(el) { banners.add(el); refresh(); }
  function button(label = "Vehicle or equipment trouble? Get help") { return `<button type="button" class="helpbtn" data-help>${ICON} ${esc(label)}</button>`; }
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-help]"); if (b) { e.preventDefault(); open({ assetId: +b.dataset.asset || null }); } });
  window.SSHelp = { open, mount, button };
})();
