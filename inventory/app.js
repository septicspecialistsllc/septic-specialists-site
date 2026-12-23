/* Inventory – Septic Specialists LLC
   Single-page app. Talks to /api/inventory/* (worker/inventory.js) and uses the
   Permit Progress logins (/api/permits/auth/*). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, meta: null, items: null, filter: { q: "", view: "all", loc: "", cat: "" }, mode: "lookup", lastScan: { code: "", t: 0 } };
  try { Object.assign(S.filter, JSON.parse(localStorage.getItem("invFilter") || "{}")); S.filter.q = ""; } catch {}
  try { S.mode = localStorage.getItem("invMode") || "lookup"; } catch {}

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value : o; const l = typeof o === "object" ? o.label : o;
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const isOffice = () => S.me && (S.me.role === "staff" || S.me.role === "admin");
  const isAdmin = () => S.me && S.me.role === "admin";
  const isCrew = () => S.me && S.me.role === "crew";
  // The job being pulled for. Kept until the end of the day on this phone.
  function loadJob() {
    try { const j = JSON.parse(localStorage.getItem("invJob") || "null");
      if (j && j.user === S.me.id && j.day === new Date().toDateString()) return j.job; } catch {}
    return null;
  }
  function setJob(job) {
    S.job = job;
    try { localStorage.setItem("invJob", JSON.stringify({ user: S.me.id, day: new Date().toDateString(), job })); } catch {}
  }
  const jobLabel = (j) => j ? `#${j.no}${j.customer ? " · " + j.customer : ""}` : "";
  const n = (v) => (v === null || v === undefined || v === "" ? "" : String(Math.round(Number(v) * 1000) / 1000));
  const isLow = (it) => it.min_qty !== null && it.min_qty !== undefined && Number(it.qty) <= Number(it.min_qty);
  const money = (v) => (v === null || v === undefined ? "" : "$" + Number(v).toFixed(2));
  const locName = (id) => (S.meta.locations.find((l) => l.id === id) || {}).name || "";
  const distOf = (id) => S.meta.distributors.find((d) => d.id === id);
  const lowItems = () => (S.items || []).filter(isLow);
  function when(s) {
    if (!s) return "";
    const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + "Z");
    if (isNaN(d)) return s;
    return d.toLocaleString("en-US", { month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined, hour: "numeric", minute: "2-digit" });
  }
  const photoUrl = (it) => it.photo_key ? `/api/inventory/photo/${it.id}?v=${encodeURIComponent(String(it.photo_key).split("/").pop())}` : "";
  const thumb = (it, cls = "thumb") => `<div class="${cls}">${it.photo_key ? `<img loading="lazy" src="${photoUrl(it)}" alt="">` : I.box}</div>`;
  const whereText = (it) => [it.location_name || locName(it.location_id), it.bin].filter(Boolean).join(" · ");
  // "Order on Amazon" for anything with a reorder link.
  const shopName = (it) => { let h = ""; try { h = new URL(it.order_url).hostname; } catch {} return /(^|\.)(amazon\.[a-z.]+|a\.co|amzn\.to)$/.test(h) ? "Amazon" : h.replace(/^www\./, "") || "the website"; };
  const orderLink = (it, cls = "btn ghost small") => (it.order_url && /^https?:/i.test(it.order_url) ? `<a class="${cls}" href="${esc(it.order_url)}" target="_blank" rel="noopener">${I.cart} Order on ${esc(shopName(it))}</a>` : "");
  const suggested = (it) => it.order_qty ? Number(it.order_qty) : Math.max(1, Math.ceil(Number(it.min_qty || 0) * 2 - Number(it.qty)) || 1);
  const itemLink = (id) => `${location.origin}/inventory/#/item/${id}`;
  const locLink = (id) => `${location.origin}/inventory/#/loc/${id}`;

  const I = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 9v6M10 9v6M13 9v6M17 9v6"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg>',
    cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 4h2l2.4 11h10.2L20 7H6.2"/><circle cx="9" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12h14"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>',
    cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    count: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m15 5-7 7 7 7"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z"/></svg>',
    job: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 4h6v3H9zM7 5H5v16h14V5h-2M9 12l2 2 4-4M9 17h6"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  };

  async function api(path, { method = "GET", body, raw, auth } = {}) {
    const res = await fetch((auth ? "/api/permits" : "/api/inventory") + path, {
      method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {},
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && !auth) { S.me = null; authScreen("login"); throw new Error(data.error || "Please log in."); }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  function toast(msg, ms = 2600) {
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  let actx;
  function beep(kind = "ok") {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const tones = kind === "alarm" ? [[880, 0], [660, 0.22], [880, 0.44], [660, 0.66]] : kind === "miss" ? [[300, 0]] : [[1320, 0]];
      for (const [f, at] of tones) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = f; o.type = kind === "alarm" ? "square" : "sine";
        g.gain.setValueAtTime(0.12, actx.currentTime + at); g.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + at + 0.18);
        o.connect(g).connect(actx.destination); o.start(actx.currentTime + at); o.stop(actx.currentTime + at + 0.2);
      }
    } catch {}
    try { navigator.vibrate && navigator.vibrate(kind === "alarm" ? [300, 120, 300, 120, 300] : kind === "miss" ? [80, 60, 80] : 60); } catch {}
  }

  /* ---------- sheets (modals) ---------- */
  function sheet(title, inner, { submit, submitLabel = "Save", danger, onClose, wide } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate ${wide ? 'style="width:min(760px,100%)"' : ""}><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${submit ? `<div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    let closed = false;
    const close = () => { if (closed) return; closed = true; scrim.remove(); if (!document.querySelector(".scrim,.scanner")) document.body.style.overflow = ""; onClose && onClose(); };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!submit) return;
      const btn = form.querySelector("button[type=submit]");
      const box = form.querySelector(".errbox");
      box.innerHTML = ""; btn.disabled = true;
      try { const keep = await submit(form, close); if (!keep) close(); }
      catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
    document.body.appendChild(scrim);
    document.body.style.overflow = "hidden";
    const first = form.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=file]),select,textarea");
    if (first && matchMedia("(min-width:761px)").matches) first.focus();
    return { el: form, close };
  }
  const val = (form, name) => { const el = form.elements[name]; return el ? (el.type === "checkbox" ? el.checked : el.value.trim()) : undefined; };

  /* ---------- shell ---------- */
  function shell(active, content, mainClass = "") {
    const low = lowItems().length;
    const badge = low ? `<span class="badge">${low}</span>` : "";
    const tab = (href, key, icon, label, extra = "") => `<a href="${href}" class="${active === key ? "on" : ""}">${icon}${label}${extra}</a>`;
    const navA = (href, key, label, extra = "") => `<a href="${href}" class="${active === key ? "on" : ""}">${label}${extra}</a>`;
    return `<header class="top"><a href="/portal/" title="Portal" aria-label="Portal" style="display:flex"><img src="/inventory/icon-192.png" alt=""></a><div class="brand">Inventory<small>Septic Specialists</small></div><a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a><div class="spacer"></div>
      <nav>${navA("#/", "scan", isCrew() ? "Job" : "Scan")}${navA("#/lists", "lists", "Lists")}${navA("#/items", "items", "Items")}${isOffice() ? navA("#/reorder", "reorder", "Reorder", badge) : ""}${navA("#/more", "more", "More")}</nav>
      <span class="who">${esc(S.me.name)}</span></header>
      <main class="${mainClass}">${content}</main>
      <nav class="tabs">${tab("#/", "scan", isCrew() ? I.job : I.scan, isCrew() ? "Job" : "Scan")}${tab("#/lists", "lists", I.clip, "Lists")}${tab("#/items", "items", I.list, "Items")}${isOffice() ? tab("#/reorder", "reorder", I.cart, "Reorder", badge) : ""}${tab("#/more", "more", I.more, "More")}</nav>`;
  }
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;
  const back = (href, label) => `<a class="back" href="${href}">${I.left} ${esc(label)}</a>`;
  async function loadItems() { S.items = (await api("/items")).items; return S.items; }
  async function loadMeta() { S.meta = await api("/meta"); }

  /* ---------- auth ---------- */
  function authScreen(kind) {
    const forms = {
      login: `<h1>Inventory</h1><p class="c">Log in with your Septic Specialists login</p>
        <label class="f">Email</label><input class="i" name="email" type="email" autocomplete="username" required>
        <label class="f">Password</label><input class="i" name="password" type="password" autocomplete="current-password" required>
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Log in</button>
        <div style="text-align:center"><button type="button" class="linkbtn" data-go="forgot">Forgot password?</button></div>`,
      forgot: `<h1>Reset password</h1><p class="c">We'll email you a reset link.</p>
        <label class="f">Email</label><input class="i" name="email" type="email" required>
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Email me a link</button>
        <div style="text-align:center"><button type="button" class="linkbtn" data-go="login">Back to log in</button></div>`,
    };
    $app.innerHTML = `<div class="auth"><form class="card" novalidate><img class="logo" src="/logo-300.webp" alt="Septic Specialists">${forms[kind]}</form></div>`;
    const form = $app.querySelector("form");
    form.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) authScreen(g.dataset.go); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const box = form.querySelector(".errbox"); const btn = form.querySelector("button.primary");
      box.innerHTML = ""; btn.disabled = true;
      const f = Object.fromEntries(new FormData(form));
      try {
        if (kind === "login") { await api("/auth/login", { method: "POST", body: f, auth: true }); await boot(); }
        if (kind === "forgot") { await api("/auth/forgot", { method: "POST", body: f, auth: true }); box.innerHTML = `<div class="note-info">If that email has a login, a reset link is on its way. The link opens Permit Progress; after setting your password, come back here.</div>`; }
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
  }

  /* ---------- scan home ---------- */
  const MODES = [["lookup", "Look up"], ["take", "Take out"], ["add", "Put in"], ["count", "Count"]];
  const modeHelp = {
    lookup: "Scan to open the item: see where it is, the photo and how many are left.",
    take: "Scan each item as you load it. Enter how many you took and the job.",
    add: "Scan each item you're putting back or stocking.",
    count: "Scan an item and enter how many are really there.",
  };
  function modeButtons() { return `<div class="modes">${MODES.map(([k, l]) => `<button type="button" data-mode="${k}" class="${S.mode === k ? "on" : ""}">${l}</button>`).join("")}</div>`; }
  function setMode(m) { S.mode = m; try { localStorage.setItem("invMode", m); } catch {} }

  async function showHome() {
    if (!S.items) { $app.innerHTML = shell("scan", loading()); await loadItems(); }
    const low = lowItems();
    $app.innerHTML = shell("scan", `
      <div class="pagehead"><h1>Scan</h1></div>
      <div class="scanhero">
        ${low.length ? `<a class="alarm" href="${isOffice() ? "#/reorder" : "#/items?low"}">${I.bell}<span>${low.length} item${low.length > 1 ? "s are" : " is"} low on stock</span>›</a>` : ""}
        ${modeButtons()}
        <button class="bigscan" id="go">${I.scan}Scan a barcode or QR<small id="mh">${esc(modeHelp[S.mode])}</small></button>
        <form id="manual" class="card" style="display:flex;gap:8px;padding:10px">
          <input class="i" name="code" placeholder="Type a code, part # or name" autocomplete="off" enterkeyhint="search">
          <button class="btn ghost">Go</button></form>
        <p style="color:var(--muted);font-size:.86rem;text-align:center">A handheld USB or Bluetooth scanner works too: just scan while this page is open.</p>
      </div>`);
    const main = $app.querySelector("main");
    main.addEventListener("click", (e) => {
      const m = e.target.closest("[data-mode]");
      if (m) { setMode(m.dataset.mode); main.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b === m)); main.querySelector("#mh").textContent = modeHelp[S.mode]; }
    });
    main.querySelector("#go").addEventListener("click", openScanner);
    main.querySelector("#manual").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = e.target.code.value.trim(); if (!v) return;
      e.target.code.value = "";
      handleCode(v, { typed: true });
    });
  }

  /* ---------- camera scanner ---------- */
  let scanner = null, scanEl = null, paused = false;
  function scanFormats() {
    const F = window.Html5QrcodeSupportedFormats;
    return F ? [F.QR_CODE, F.CODE_128, F.CODE_39, F.CODE_93, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.ITF, F.CODABAR, F.DATA_MATRIX] : undefined;
  }
  async function openScanner() {
    if (scanEl) return;
    scanEl = document.createElement("div");
    scanEl.className = "scanner";
    scanEl.innerHTML = `<div class="sbar"><b>Scan</b><button class="iconbtn" data-x aria-label="Close">${I.x}</button></div>
      ${modeButtons()}<div id="reader"></div><div class="hint">${esc(modeHelp[S.mode])}</div>
      <form><input name="code" placeholder="Or type the code" autocomplete="off" enterkeyhint="go"><button class="btn primary small">Go</button></form>`;
    document.body.appendChild(scanEl);
    document.body.style.overflow = "hidden";
    scanEl.addEventListener("click", (e) => {
      if (e.target.closest("[data-x]")) return closeScanner();
      const m = e.target.closest("[data-mode]");
      if (m) { setMode(m.dataset.mode); scanEl.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b === m)); scanEl.querySelector(".hint").textContent = modeHelp[S.mode]; }
    });
    scanEl.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault(); const v = e.target.code.value.trim(); if (!v) return; e.target.code.value = ""; e.target.code.blur(); handleCode(v, { typed: true });
    });
    const reader = scanEl.querySelector("#reader");
    for (let i = 0; i < 40 && !window.Html5Qrcode; i++) await new Promise((r) => setTimeout(r, 100));
    if (!window.Html5Qrcode) { reader.innerHTML = `<div class="camerr">The scanner didn't load. Check your connection and try again, or type the code below.</div>`; return; }
    try {
      scanner = new window.Html5Qrcode("reader", { formatsToSupport: scanFormats(), verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
      await scanner.start({ facingMode: "environment" }, {
        fps: 12, aspectRatio: window.innerHeight / window.innerWidth,
        qrbox: (w, h) => ({ width: Math.floor(Math.min(w * 0.85, 360)), height: Math.floor(Math.min(h * 0.4, 220)) }),
      }, onDecoded, () => {});
      paused = false;
    } catch (err) {
      const msg = String(err && (err.message || err));
      reader.innerHTML = `<div class="camerr">${/permission|NotAllowed/i.test(msg)
        ? "Camera access is blocked. Allow the camera for this site in your phone's settings (iPhone: Settings → Safari → Camera), then try again."
        : "Couldn't start the camera. " + esc(msg)}<br><br>You can still type a code below.</div>`;
      scanner = null;
    }
  }
  async function closeScanner() {
    const s = scanner; scanner = null;
    if (s) { try { await s.stop(); } catch {} try { s.clear(); } catch {} }
    if (scanEl) scanEl.remove();
    scanEl = null;
    if (!document.querySelector(".scrim")) document.body.style.overflow = "";
  }
  function pauseScan() { if (scanner && !paused) { try { scanner.pause(true); paused = true; } catch {} } }
  function resumeScan() { if (scanner && paused) { try { scanner.resume(); paused = false; } catch {} } }
  function onDecoded(text) {
    const now = Date.now();
    if (paused || (text === S.lastScan.code && now - S.lastScan.t < 2500)) return;
    S.lastScan = { code: text, t: now };
    pauseScan();
    const r = document.getElementById("reader");
    if (r) { const f = document.createElement("div"); f.className = "flash"; r.appendChild(f); setTimeout(() => f.remove(), 400); }
    handleCode(text, { camera: true });
  }

  // Handheld scanners type the code fast and press Enter.
  let kb = { buf: "", t: 0 };
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || !S.me || e.metaKey || e.ctrlKey || e.altKey) return;
    const now = Date.now();
    if (now - kb.t > 80) kb.buf = "";
    kb.t = now;
    if (e.key === "Enter") { if (kb.buf.length >= 4) { const c = kb.buf; kb.buf = ""; e.preventDefault(); handleCode(c, { wedge: true }); } return; }
    if (e.key.length === 1) kb.buf += e.key;
  });

  async function handleCode(code, how = {}) {
    let r;
    try { r = await api("/lookup?code=" + encodeURIComponent(code)); }
    catch (e) {
      // typed text that isn't a code: search by name
      toast(e.message); resumeScan(); return;
    }
    if (r.location_id) { beep(); await closeScanner(); location.hash = `#/loc/${r.location_id}`; return; }
    if (r.item_id) {
      beep();
      const mode = isCrew() ? "take" : S.mode;
      if (mode === "take" && isCrew() && !(S.job || loadJob())) {
        await closeScanner();
        return pickJob((j) => { setJob(j); toast(`Pulling for job #${j.no}. Scan again.`); if (location.hash === "#/" || !location.hash) route(); });
      }
      if (mode === "lookup") {
        await closeScanner();
        if (location.hash === `#/item/${r.item_id}`) route(); else location.hash = `#/item/${r.item_id}`;
        return;
      }
      const { item } = await api(`/items/${r.item_id}`);
      return moveSheet(item, mode, { fromScan: true });
    }
    // nothing matched
    if (how.typed) {
      const q = code.toLowerCase();
      if (!S.items) await loadItems();
      const hits = S.items.filter((i) => [i.name, i.dist_part_no, i.category, i.description].join(" ").toLowerCase().includes(q));
      if (hits.length === 1) { await closeScanner(); location.hash = `#/item/${hits[0].id}`; return; }
      if (hits.length > 1) { await closeScanner(); S.filter.q = code; location.hash = "#/items"; return; }
    }
    beep("miss");
    unknownCodeSheet(code);
  }

  function unknownCodeSheet(code) {
    if (!isOffice()) {
      sheet("Not in inventory", `<p>Nothing is saved with this code:</p><p style="font-family:ui-monospace,Menlo,monospace;background:var(--paper);border-radius:10px;padding:10px;margin:10px 0;word-break:break-all">${esc(code)}</p>
        <p>Try scanning the shelf label, search the <b>Items</b> tab, or ask the office to add it.</p>`, { onClose: resumeScan });
      return;
    }
    const s = sheet("New barcode", `<p>Nothing is saved with this code yet:</p>
      <p style="font-family:ui-monospace,Menlo,monospace;background:var(--paper);border-radius:10px;padding:10px;margin:10px 0;word-break:break-all">${esc(code)}</p>
      <div style="display:grid;gap:10px">
        ${isOffice() ? `<button type="button" class="btn primary block" data-a="new">${I.plus} Add a new item with this code</button>` : ""}
        <button type="button" class="btn ghost block" data-a="attach">Add this code to an existing item</button>
      </div>`, { onClose: resumeScan });
    s.el.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      if (a.dataset.a === "new") { await closeScanner(); s.close(); itemForm(null, { code }); }
      if (a.dataset.a === "attach") { if (!S.items) await loadItems(); s.close(); pickItem("Which item is this?", async (it) => { await api(`/items/${it.id}/codes`, { method: "POST", body: { code } }); S.items = null; toast(`Code saved to ${it.name}`); }); }
    });
  }

  function pickItem(title, onPick, { list } = {}) {
    const all = list || S.items || [];
    const row = (it) => `<button type="button" class="ic" data-id="${it.id}" style="width:100%;text-align:left;cursor:pointer;margin-bottom:8px">${thumb(it)}<div class="bd"><div class="nm">${esc(it.name)}</div><div class="where">${esc(whereText(it))}</div></div></button>`;
    const s = sheet(title, `<div class="search" style="margin-bottom:10px"><span>${I.search}</span><input class="i" name="q" type="search" placeholder="Search items" autocomplete="off"></div><div class="picklist">${all.slice(0, 60).map(row).join("")}</div>`, { onClose: resumeScan });
    const pl = s.el.querySelector(".picklist");
    s.el.elements.q.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
      pl.innerHTML = all.filter((it) => q.every((w) => [it.name, it.dist_part_no, it.category, whereText(it)].join(" ").toLowerCase().includes(w))).slice(0, 60).map(row).join("") || `<div class="empty">No match</div>`;
    });
    pl.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-id]"); if (!b) return;
      const it = all.find((x) => x.id === +b.dataset.id);
      try { await onPick(it); s.close(); } catch (err) { s.el.querySelector(".errbox").innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    });
  }

  /* ---------- take / put in / count ---------- */
  function moveSheet(item, kind, { fromScan, after } = {}) {
    const titles = { take: "Take out", add: "Put in", count: "Count" };
    const verbs = { take: "Take", add: "Add", count: "Save count" };
    const start = kind === "count" ? n(item.qty) : 1;
    let lowShown = false;
    let job = kind === "take" ? (S.job || loadJob()) : null;
    const jobRow = () => job
      ? `<div class="jobmini"><span class="jno">#${esc(job.no)}</span><span class="bd"><b>${esc(job.customer || "")}</b><small>${esc(job.address || "")}</small></span><button type="button" class="btn ghost small" data-a="job">Change</button></div>`
      : `<button type="button" class="btn ${isCrew() ? "primary" : "ghost"} block" data-a="job">${I.job} Pick the ServiceM8 job${isCrew() ? "" : " (optional)"}</button>`;
    const s = sheet(titles[kind], `
      <div class="mini">${thumb(item)}<div><b>${esc(item.name)}</b><small>${esc(n(item.qty))} ${esc(item.unit)} on hand${whereText(item) ? " · " + esc(whereText(item)) : ""}</small></div></div>
      <label class="f">${kind === "count" ? `How many are there now? (${esc(item.unit)})` : `How many? (${esc(item.unit)})`}</label>
      <div class="stepper"><button type="button" data-step="-1">−</button><input class="i" name="qty" type="number" inputmode="decimal" step="any" min="0" value="${esc(start)}"><button type="button" data-step="1">+</button></div>
      ${kind === "take" ? `<label class="f">For job</label><div class="jobslot">${jobRow()}</div>` : ""}
      <label class="f">Note <span style="text-transform:none;font-weight:500">(optional)</span></label><input class="i" name="note" placeholder="${kind === "count" ? "e.g. found 2 behind the rack" : "e.g. broken, returned to vendor"}">
      <div class="lowbox"></div>`, {
      submitLabel: verbs[kind],
      onClose: () => { resumeScan(); after && after(); },
      submit: async (f, close) => {
        if (lowShown) return false;
        if (kind === "take" && isCrew() && !job) throw new Error("Pick the ServiceM8 job these materials are for.");
        const r = await api(`/items/${item.id}/move`, { method: "POST", body: { kind, qty: val(f, "qty"), job_uuid: job ? job.uuid : null, note: val(f, "note") } });
        const it = S.items && S.items.find((x) => x.id === item.id);
        if (it) it.qty = r.qty;
        if (kind === "take" && (r.short > 0 || r.low)) {
          lowShown = true; beep("alarm");
          f.querySelector(".lowbox").innerHTML = r.short > 0
            ? `<div class="lowalert"><b>NOT ENOUGH IN STOCK</b>You took ${esc(n(r.taken))} of ${esc(n(Number(val(f, "qty"))))} ${esc(item.unit)} ${esc(item.name)}.<br>The office has been emailed about the other ${esc(n(r.short))}.</div>`
            : `<div class="lowalert"><b>LOW STOCK</b>${esc(item.name)}: only ${esc(n(r.qty))} ${esc(item.unit)} left${item.min_qty != null ? ` (alarm at ${esc(n(item.min_qty))})` : ""}.${r.alerted ? "<br>The office has been emailed." : ""}</div>`;
          const btn = f.querySelector("button[type=submit]"); btn.textContent = "OK"; btn.classList.add("dark"); btn.classList.remove("primary");
          f.querySelector("[data-close].ghost")?.remove();
          return true;
        }
        toast(`${kind === "take" ? "Took" : kind === "add" ? "Added" : "Counted"}: ${item.name} · now ${n(r.qty)} ${item.unit}`);
      },
    });
    s.el.addEventListener("click", (e) => {
      if (e.target.closest("[data-a=job]")) {
        return pickJob((j) => { job = j; setJob(j); s.el.querySelector(".jobslot").innerHTML = jobRow(); });
      }
      const b = e.target.closest("[data-step]"); if (!b) return;
      const inp = s.el.elements.qty; inp.value = Math.max(0, (Number(inp.value) || 0) + Number(b.dataset.step));
    });
    if (kind !== "count") setTimeout(() => s.el.elements.qty.select(), 50);
  }

  /* ---------- items ---------- */
  function filtered() {
    const f = S.filter;
    const q = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    return S.items.filter((it) => {
      if (f.view === "low" && !isLow(it)) return false;
      if (f.view === "nophoto" && it.photo_key) return false;
      if (f.loc && String(it.location_id) !== String(f.loc)) return false;
      if (f.cat && it.category !== f.cat) return false;
      if (q.length) {
        const hay = [it.name, it.category, it.location_name, it.bin, it.distributor_name, it.dist_part_no, it.description, ...(it.codes || [])].join(" ").toLowerCase();
        if (!q.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }
  function itemCard(it) {
    const low = isLow(it);
    const sub = [it.category, it.distributor_name].filter(Boolean).join(" · ");
    return `<a class="ic ${low ? "low" : ""}" href="#/item/${it.id}">${thumb(it)}<div class="bd"><div class="nm">${esc(it.name)}</div>
      ${whereText(it) ? `<div class="where">${esc(whereText(it))}</div>` : `<div class="where" style="color:var(--muted)">No location set</div>`}
      ${sub || it.on_order ? `<div class="sub">${it.on_order ? `<span class="pill onorder" style="padding:1px 7px">${esc(n(it.on_order))} on order</span> ` : ""}${esc(sub)}</div>` : ""}</div>
      <div class="qty ${low ? "low" : ""}"><b>${esc(n(it.qty))}</b><small>${esc(it.unit)}</small></div></a>`;
  }
  async function showItems() {
    if (location.hash.includes("?low")) S.filter.view = "low";
    if (!S.items) { $app.innerHTML = shell("items", loading()); await loadItems(); }
    const f = S.filter;
    const counts = { all: S.items.length, low: lowItems().length, nophoto: S.items.filter((i) => !i.photo_key).length };
    const chips = [["all", "All"], ["low", "Low stock"], ...(isOffice() ? [["nophoto", "Needs photo"]] : [])];
    const cats = [...new Set(S.items.map((i) => i.category).filter(Boolean))].sort();
    $app.innerHTML = shell("items", `
      <div class="pagehead"><h1>Items</h1><div class="search"><span>${I.search}</span><input class="i" id="q" type="search" placeholder="Search name, part #, shelf…" value="${esc(f.q)}"></div></div>
      <div class="chips">${chips.map(([k, l]) => `<button class="chip ${f.view === k ? "on" : ""}" data-view="${k}">${l}<b>${counts[k]}</b></button>`).join("")}</div>
      <div class="filters">
        <select class="i" id="loc">${opts(S.meta.locations.filter((l) => l.active).map((l) => ({ value: l.id, label: l.name })), f.loc, "All locations")}</select>
        <select class="i" id="cat">${opts(cats, f.cat, "All categories")}</select>
      </div>
      <div class="list" id="list"></div>
      ${isOffice() ? `<button class="btn primary fab" id="add">${I.plus} New item</button>` : ""}`);
    const draw = () => {
      const list = filtered();
      $app.querySelector("#list").innerHTML = list.length ? list.map(itemCard).join("")
        : `<div class="empty">${S.items.length ? "Nothing matches." : isOffice() ? "No items yet. Tap <b>New item</b>, or scan a product's barcode on the Scan tab to add it." : "No items yet."}</div>`;
    };
    const save = () => { try { localStorage.setItem("invFilter", JSON.stringify({ ...S.filter, q: "" })); } catch {} };
    draw();
    const main = $app.querySelector("main");
    main.querySelector("#q").addEventListener("input", (e) => { f.q = e.target.value; draw(); });
    main.querySelector("#loc").addEventListener("change", (e) => { f.loc = e.target.value; save(); draw(); });
    main.querySelector("#cat").addEventListener("change", (e) => { f.cat = e.target.value; save(); draw(); });
    main.addEventListener("click", (e) => {
      const c = e.target.closest("[data-view]");
      if (c) { f.view = c.dataset.view; save(); if (location.hash.includes("?")) history.replaceState(null, "", "#/items"); main.querySelectorAll("[data-view]").forEach((x) => x.classList.toggle("on", x === c)); draw(); }
    });
    main.querySelector("#add")?.addEventListener("click", () => itemForm(null));
  }

  async function showItem(id) {
    $app.innerHTML = shell("items", loading(), "detail");
    const { item: it, moves, orders } = await api(`/items/${id}`);
    const low = isLow(it);
    const dist = distOf(it.distributor_id);
    const kinds = { take: "Took", add: "Put in", count: "Counted", receive: "Received", adjust: "Adjusted" };
    const rows = [["Category", it.category], ["Distributor", it.distributor_name], ["Distributor part #", it.dist_part_no],
      ["Unit cost", money(it.cost)], ["Low alarm at", it.min_qty !== null ? `${n(it.min_qty)} ${it.unit}` : "Not set"],
      ["Usual order", it.order_qty ? `${n(it.order_qty)} ${it.unit}` : ""]].filter(([, v]) => v);
    $app.innerHTML = shell("items", `
      ${back("#/items", "Items")}
      <div class="hero">
        <div class="photo">${it.photo_key ? `<img src="${photoUrl(it)}" alt="${esc(it.name)}" data-zoom>` : I.box}
          ${isOffice() ? `<label class="btn small ${it.photo_key ? "ghost" : "primary"} pbtn">${I.cam} ${it.photo_key ? "Change photo" : "Add photo"}<input type="file" accept="image/*" capture="environment" hidden id="ph"></label>` : ""}</div>
        <div>
          <h1 style="font-size:1.6rem">${esc(it.name)}</h1>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${low ? `<span class="pill low">LOW STOCK</span>` : it.min_qty !== null ? `<span class="pill ok">Stock OK</span>` : ""}
            ${it.on_order ? `<span class="pill onorder">${esc(n(it.on_order))} on order</span>` : ""}</div>
          <div class="onhand ${low ? "low" : ""}"><b>${esc(n(it.qty))}</b><span>${esc(it.unit)} on hand</span></div>
          ${it.min_qty !== null ? `<div style="color:${low ? "var(--red)" : "var(--muted)"};font-weight:600;font-size:.92rem">Alarm at ${esc(n(it.min_qty))} ${esc(it.unit)}</div>` : ""}
          <a class="wherebox" href="${it.location_id ? `#/loc/${it.location_id}` : "javascript:void 0"}">${I.pin}<div><small>WHERE TO FIND IT</small><b>${esc(it.location_name || "No location set")}</b>${it.bin ? `<span style="font-weight:700">${esc(it.bin)}</span>` : ""}</div></a>
        </div>
      </div>
      <div class="moveact">
        <button class="btn dark" data-move="take">${I.minus} Take out</button>
        ${isOffice() ? `<button class="btn primary" data-move="add">${I.plus} Put in</button>
        <button class="btn ghost" data-move="count">${I.count} Count</button>` : ""}
      </div>
      <div class="cols"><div>
        <div class="card"><h3>Details ${isOffice() ? `<button class="btn ghost small act" data-a="edit">${I.edit} Edit</button>` : ""}</h3>
          <dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
          ${isOffice() && it.order_url ? `<div style="margin-top:12px">${orderLink(it, "btn primary small")}</div>` : ""}
          ${it.description ? `<p style="margin-top:10px;white-space:pre-wrap">${esc(it.description)}</p>` : ""}
          ${dist && isOffice() ? `<p style="margin-top:12px;font-size:.9rem;color:var(--muted)">Order from ${esc(dist.name)}${dist.email ? ` · ${esc(dist.email)}` : " (no order email saved)"}${dist.phone ? ` · <a href="tel:${esc(dist.phone)}">${esc(dist.phone)}</a>` : ""}</p>` : ""}
        </div>
        ${isOffice() ? `<div class="card"><h3>Barcodes <span class="count">${it.codes.length}</span><span class="act" style="display:flex;gap:6px"><button class="btn ghost small" data-a="label">${I.print} Label</button><button class="btn ghost small" data-a="code">${I.plus} Code</button></span></h3>
          ${it.codes.length ? `<ul class="codes">${it.codes.map((c) => `<li><span>${esc(c)}</span>${isOffice() ? `<button class="iconbtn" data-del="${esc(c)}" aria-label="Remove">${I.trash}</button>` : ""}</li>`).join("")}</ul>`
          : `<p class="none">No product barcodes saved. Print our QR label for the shelf or bin, or add the maker's barcode.</p>`}
        </div>` : ""}
      </div><div>
        <div class="card"><h3>History</h3>
          ${moves.length ? moves.map((m) => `<div class="mv"><div class="d ${m.delta < 0 ? "neg" : "pos"}">${m.kind === "count" ? "=" + esc(n(m.qty_after)) : (m.delta > 0 ? "+" : "") + esc(n(m.delta))}</div>
            <div class="t">${esc(kinds[m.kind] || m.kind)}${m.job_ref ? ` · Job ${esc(m.job_ref)}` : ""}${m.note ? ` · ${esc(m.note)}` : ""}<small>${esc(m.user_name || "")} · ${esc(when(m.created_at))} · left ${esc(n(m.qty_after))}</small></div></div>`).join("")
          : `<p class="none">No activity yet.</p>`}
        </div>
        ${orders.length ? `<div class="card"><h3>Orders</h3>${orders.map((o) => `<div class="mv"><div class="t"><a href="#/order/${o.id}">Order #${o.id}</a> · ${esc(n(o.qty))} from ${esc(o.distributor_name || "")}<small>${esc(o.status)} · ${esc(when(o.created_at))}</small></div></div>`).join("")}</div>` : ""}
      </div></div>`, "detail");
    const main = $app.querySelector("main");
    main.addEventListener("click", async (e) => {
      const mv = e.target.closest("[data-move]");
      if (mv) return moveSheet(it, mv.dataset.move, { after: () => showItem(id) });
      if (e.target.closest("[data-zoom]")) return sheet(it.name, `<img src="${photoUrl(it)}" style="width:100%;border-radius:12px">`);
      const del = e.target.closest("[data-del]");
      if (del && confirm(`Remove barcode ${del.dataset.del}?`)) { await api(`/items/${id}/codes?code=${encodeURIComponent(del.dataset.del)}`, { method: "DELETE" }); S.items = null; return showItem(id); }
      const a = e.target.closest("[data-a]"); if (!a) return;
      if (a.dataset.a === "edit") itemForm(it);
      if (a.dataset.a === "label") { S.labelPick = { items: [id], locs: [] }; location.hash = "#/labels"; }
      if (a.dataset.a === "code") codeSheet(it);
    });
    main.querySelector("#ph")?.addEventListener("change", async (e) => {
      const file = e.target.files[0]; if (!file) return;
      toast("Uploading photo…", 4000);
      try { await uploadPhoto(id, file); S.items = null; toast("Photo saved"); showItem(id); } catch (err) { toast(err.message, 4000); }
    });
  }

  function codeSheet(it) {
    const s = sheet("Add a barcode", `<p style="color:var(--muted)">Scan the maker's or distributor's barcode on the box, or type it. Any of its codes will find this item.</p>
      <label class="f">Barcode</label><div style="display:flex;gap:8px"><input class="i" name="code" autocomplete="off" placeholder="e.g. 012345678905"><button type="button" class="btn ghost" data-cam>${I.cam}</button></div>
      <div id="mini-reader" style="margin-top:10px;border-radius:12px;overflow:hidden"></div>`, {
      submitLabel: "Save barcode",
      onClose: () => stopMini(),
      submit: async (f) => { await api(`/items/${it.id}/codes`, { method: "POST", body: { code: val(f, "code") } }); S.items = null; toast("Barcode saved"); showItem(it.id); },
    });
    let mini = null;
    const stopMini = async () => { if (mini) { const m = mini; mini = null; try { await m.stop(); } catch {} try { m.clear(); } catch {} } };
    s.el.querySelector("[data-cam]").addEventListener("click", async () => {
      if (mini || !window.Html5Qrcode) return;
      mini = new window.Html5Qrcode("mini-reader", { formatsToSupport: scanFormats(), verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
      try {
        await mini.start({ facingMode: "environment" }, { fps: 12, qrbox: (w, h) => ({ width: Math.floor(w * 0.85), height: Math.floor(Math.min(h * 0.6, 160)) }) },
          (text) => { s.el.elements.code.value = text; beep(); stopMini(); }, () => {});
      } catch (err) { s.el.querySelector(".errbox").innerHTML = `<div class="err">Couldn't start the camera. Type the code instead.</div>`; mini = null; }
    });
  }

  async function shrink(file) {
    try {
      const bmp = await createImageBitmap(file);
      const max = 1400, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
      return blob || file;
    } catch { return file; }
  }
  async function uploadPhoto(id, file) {
    const fd = new FormData();
    const small = await shrink(file);
    fd.append("photo", small, "photo.jpg");
    return api(`/items/${id}/photo`, { method: "POST", raw: fd });
  }

  function itemForm(it, { code } = {}) {
    const o = S.meta.options;
    const isNew = !it;
    it = it || { unit: "each", location_id: S.filter.loc || "" };
    const s = sheet(isNew ? "New item" : "Edit item", `
      <label class="f">Name</label><input class="i" name="name" value="${esc(it.name)}" placeholder="e.g. 4&quot; PVC sch 40 – 90° elbow">
      ${isNew ? `<label class="f">Photo</label><label class="btn ghost block">${I.cam} <span id="phl">Take or choose a photo</span><input type="file" name="photo" accept="image/*" capture="environment" hidden></label>` : ""}
      <div class="grid2">
        <div><label class="f">Category</label><input class="i" name="category" list="cats" value="${esc(it.category)}" placeholder="Pick or type"><datalist id="cats">${o.categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist></div>
        <div><label class="f">Unit</label><select class="i" name="unit">${opts(o.units.includes(it.unit) ? o.units : [...o.units, it.unit], it.unit)}</select></div>
      </div>
      <div class="grid2">
        ${isNew ? `<div><label class="f">How many on hand now</label><input class="i" name="qty" type="number" inputmode="decimal" step="any" min="0" value="0"></div>` : ""}
        <div><label class="f">Low alarm at</label><input class="i" name="min_qty" type="number" inputmode="decimal" step="any" min="0" value="${esc(n(it.min_qty))}" placeholder="e.g. 4"></div>
        <div><label class="f">Usual order amount</label><input class="i" name="order_qty" type="number" inputmode="decimal" step="any" min="0" value="${esc(n(it.order_qty))}" placeholder="e.g. 10"></div>
      </div>
      <div class="grid2">
        <div><label class="f">Location</label><select class="i" name="location_id">${opts(S.meta.locations.filter((l) => l.active || l.id === it.location_id).map((l) => ({ value: l.id, label: l.name })), it.location_id, "— Pick —")}<option value="__new">+ Add a location…</option></select></div>
        <div><label class="f">Shelf / bin / spot</label><input class="i" name="bin" value="${esc(it.bin)}" placeholder="e.g. Rack A, shelf 3"></div>
      </div>
      <div class="grid2">
        <div><label class="f">Distributor</label><select class="i" name="distributor_id">${opts(S.meta.distributors.filter((d) => d.active || d.id === it.distributor_id).map((d) => ({ value: d.id, label: d.name })), it.distributor_id, "— Pick —")}<option value="__new">+ Add a distributor…</option></select></div>
        <div><label class="f">Their part #</label><input class="i" name="dist_part_no" value="${esc(it.dist_part_no)}"></div>
      </div>
      <label class="f">Reorder link</label><input class="i" name="order_url" inputmode="url" autocapitalize="off" autocomplete="off" value="${esc(it.order_url)}" placeholder="Paste the Amazon product link">
      <div class="grid2"><div><label class="f">Unit cost</label><input class="i" name="cost" inputmode="decimal" value="${esc(n(it.cost))}" placeholder="$"></div>
        ${isNew ? `<div><label class="f">Barcode</label><input class="i" name="code" value="${esc(code || "")}" placeholder="Optional"></div>` : ""}</div>
      <label class="f">Description / notes</label><textarea class="i" name="description" placeholder="Size, brand, what it's used for…">${esc(it.description)}</textarea>
      ${!isNew ? `<button type="button" class="btn danger small" data-remove style="margin-top:14px">${I.trash} Remove item</button>` : ""}`, {
      submitLabel: isNew ? "Add item" : "Save",
      submit: async (f) => {
        const body = {};
        for (const k of ["name", "category", "unit", "min_qty", "order_qty", "location_id", "bin", "distributor_id", "dist_part_no", "order_url", "cost", "description"]) body[k] = val(f, k);
        if (body.location_id === "__new" || body.distributor_id === "__new") throw new Error("Finish adding the new location or distributor first.");
        if (isNew) {
          body.qty = val(f, "qty"); body.code = val(f, "code");
          const r = await api("/items", { method: "POST", body });
          const ph = f.elements.photo.files[0];
          if (ph) { try { await uploadPhoto(r.id, ph); } catch (e) { toast("Item saved, but the photo didn't upload: " + e.message, 5000); } }
          S.items = null; await loadMeta();
          location.hash = `#/item/${r.id}`;
        } else {
          await api(`/items/${it.id}`, { method: "PATCH", body });
          S.items = null; await loadMeta(); showItem(it.id);
        }
      },
    });
    if (isNew) s.el.elements.photo.addEventListener("change", (e) => { s.el.querySelector("#phl").textContent = e.target.files[0] ? "Photo ready ✓" : "Take or choose a photo"; });
    for (const [field, kind] of [["location_id", "loc"], ["distributor_id", "dist"]]) {
      const sel = s.el.elements[field];
      let prev = sel.value;
      sel.addEventListener("change", () => {
        if (sel.value !== "__new") { prev = sel.value; return; }
        sel.value = prev;
        const done = async (newId) => { await loadMeta();
          const list = kind === "loc" ? S.meta.locations : S.meta.distributors;
          sel.innerHTML = opts(list.filter((x) => x.active).map((x) => ({ value: x.id, label: x.name })), newId, "— Pick —") + `<option value="__new">+ Add a ${kind === "loc" ? "location" : "distributor"}…</option>`;
          prev = String(newId); };
        kind === "loc" ? locationForm(null, done) : distributorForm(null, done);
      });
    }
    s.el.querySelector("[data-remove]")?.addEventListener("click", async () => {
      if (!confirm(`Remove "${it.name}" from inventory? Its history is kept.`)) return;
      await api(`/items/${it.id}`, { method: "DELETE" }); s.close(); S.items = null; location.hash = "#/items";
    });
  }


  /* ---------- ServiceM8 jobs ---------- */
  function visitText(v) {
    if (!v) return "";
    const d = new Date(String(v).replace(" ", "T"));
    return isNaN(d) ? v : d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function jobCardHtml(j, { change, link } = {}) {
    return `<div class="jobcard">
      <div class="jh"><span class="jno">#${esc(j.no)}</span><b>${esc(j.customer || "Customer not set")}</b>${change ? `<button type="button" class="btn ghost small" data-a="changejob">Change</button>` : ""}</div>
      ${j.address ? `<div class="ja">${I.pin}<span>${esc(j.address)}</span></div>` : ""}
      ${j.description ? `<div class="jd">${esc(j.description)}</div>` : ""}
      ${j.next_visit ? `<div class="jv">Scheduled ${esc(visitText(j.next_visit))}</div>` : ""}
      ${link ? `<a class="jl" href="#/job/${esc(j.uuid)}">Job card & materials pulled ›</a>` : ""}
    </div>`;
  }
  // Pick a ServiceM8 job by typing its job number. Installers / techs also see the jobs scheduled for them.
  async function pickJob(onPick, { title = "Which job is this for?" } = {}) {
    const s = sheet(title, `
      <label class="f" style="margin-top:0">ServiceM8 job number</label>
      <div style="display:flex;gap:8px"><input class="i" name="no" inputmode="numeric" placeholder="e.g. 1205" autocomplete="off" enterkeyhint="search" style="font-size:1.2rem;font-weight:700"><button type="button" class="btn primary" data-a="find">Look up</button></div>
      <div class="found" style="margin-top:12px"></div>
      ${isCrew() ? `<label class="f">Scheduled for you</label><div class="joblist">${loading()}</div>` : ""}`, { onClose: resumeScan });
    const found = s.el.querySelector(".found");
    let hit = null;
    const row = (j) => `<button type="button" class="jobrow" data-uuid="${esc(j.uuid)}"><span class="jno">#${esc(j.no)}</span><span class="bd"><b>${esc(j.customer || "—")}</b><small>${esc(j.address || "")}</small>${j.next_visit ? `<small class="when">${esc(visitText(j.next_visit))}</small>` : ""}</span>${j.open_lists ? `<span class="pill onorder">${j.open_lists} list${j.open_lists > 1 ? "s" : ""}</span>` : ""}</button>`;
    const find = async () => {
      const no = s.el.elements.no.value.trim().replace(/^#/, "");
      if (!no) return;
      found.innerHTML = loading();
      try {
        hit = (await api("/jobs/find?no=" + encodeURIComponent(no))).job;
        found.innerHTML = jobCardHtml(hit) + (hit.status !== "Work Order" ? `<div class="note-info" style="margin-top:8px">This job is a <b>${esc(hit.status)}</b> in ServiceM8, not a work order.</div>` : "")
          + `<button type="button" class="btn primary block" style="margin-top:10px" data-a="use">Use job #${esc(hit.no)}</button>`;
      } catch (e) { hit = null; found.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    };
    let mine = [];
    if (isCrew()) {
      api("/jobs").then((d) => { mine = d.mine; s.el.querySelector(".joblist").innerHTML = mine.map(row).join("") || `<p class="none">Nothing scheduled for you in ServiceM8 for the next two weeks. Type the job number above.</p>`; })
        .catch((e) => { s.el.querySelector(".joblist").innerHTML = `<div class="err">${esc(e.message)}</div>`; });
    }
    setTimeout(() => s.el.elements.no.focus(), 60);
    s.el.elements.no.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); find(); } });
    s.el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-a=find]")) return find();
      if (e.target.closest("[data-a=use]") && hit) { s.close(); return onPick(hit); }
      const r = e.target.closest("[data-uuid]"); if (!r) return;
      const j = mine.find((x) => x.uuid === r.dataset.uuid);
      if (j) { s.close(); await onPick(j); }
    });
  }

  async function showJob(uuid) {
    $app.innerHTML = shell("scan", loading());
    const { job, visits, lists, pulled } = await api(`/jobs/${uuid}`);
    const st = { Open: "s-requested", Picked: "s-passed", Short: "s-failed" };
    $app.innerHTML = shell("scan", `${back(isCrew() ? "#/" : "#/lists", isCrew() ? "Job" : "Lists")}
      ${jobCardHtml(job)}
      <div class="actions" style="margin-top:12px">${!isCrew() || S.job?.uuid !== uuid ? `<button class="btn primary" data-a="use">Pull materials for this job</button>` : ""}${isOffice() ? `<a class="btn ghost" href="#/list/new?job=${esc(uuid)}">${I.plus} Material list</a>` : ""}</div>
      ${visits.length ? `<div class="card"><h3>Scheduled</h3>${visits.map((v) => `<div class="mv"><div class="t">${esc(visitText(v.start))}<small>${esc(v.staff)}</small></div></div>`).join("")}</div>` : ""}
      <div class="card"><h3>Material lists <span class="count">${lists.length}</span></h3>
        ${lists.length ? lists.map((l) => `<a class="mv" href="#/list/${l.id}" style="text-decoration:none;color:inherit"><div class="t"><b>${esc(l.title || "Material list #" + l.id)}</b><small>${l.line_count} item${l.line_count === 1 ? "" : "s"} · ${esc(l.created_by || "")} · ${esc(when(l.created_at))}</small></div><span class="pill ${st[l.status] || ""}">${esc(l.status)}</span></a>`).join("") : `<p class="none">No material list for this job.</p>`}</div>
      <div class="card"><h3>Materials pulled <span class="count">${pulled.length}</span></h3>
        ${pulled.length ? pulled.map((m) => `<div class="mv"><div class="d ${m.delta < 0 ? "neg" : "pos"}">${m.delta > 0 ? "+" : ""}${esc(n(m.delta))}</div><div class="t"><a href="#/item/${m.item_id}" style="font-weight:700;text-decoration:none">${esc(m.name)}</a> ${esc(m.unit)}${m.list_id ? ` · list #${m.list_id}` : ""}<small>${esc(m.user_name || "")} · ${esc(when(m.created_at))}</small></div></div>`).join("") : `<p class="none">Nothing pulled for this job yet.</p>`}</div>`);
    $app.querySelector("[data-a=use]")?.addEventListener("click", () => { setJob(job); toast(`Pulling for job #${job.no}`); location.hash = "#/"; });
  }

  /* ---------- installer / tech home ---------- */
  async function showCrewHome() {
    S.job = S.job || loadJob();
    $app.innerHTML = shell("scan", `<div class="pagehead"><h1>Job</h1></div>
      ${S.job ? jobCardHtml(S.job, { change: true, link: true }) : `<div class="card" style="text-align:center;padding:26px"><h3 style="justify-content:center">Which job are you pulling materials for?</h3><p style="color:var(--muted);margin-bottom:14px">Pick it from ServiceM8 first. Everything you take is recorded on that job.</p><button class="btn primary block" data-a="changejob">${I.job} Choose job</button></div>`}
      <div id="joblists"></div>
      ${S.job ? `<button class="bigscan" id="go" style="margin-top:12px">${I.scan}Scan materials<small>Scan each item you take for job #${esc(S.job.no)}</small></button>
        <form id="manual" class="card" style="display:flex;gap:8px;padding:10px;margin-top:12px"><input class="i" name="code" placeholder="Or type a code or item name" autocomplete="off"><button class="btn ghost">Go</button></form>` : ""}`);
    const main = $app.querySelector("main");
    main.addEventListener("click", (e) => { if (e.target.closest("[data-a=changejob]")) pickJob((j) => { setJob(j); showCrewHome(); }); });
    main.querySelector("#go")?.addEventListener("click", openScanner);
    main.querySelector("#manual")?.addEventListener("submit", (e) => { e.preventDefault(); const v = e.target.code.value.trim(); if (!v) return; e.target.code.value = ""; handleCode(v, { typed: true }); });
    if (S.job) {
      try {
        const { lists } = await api(`/jobs/${S.job.uuid}`);
        const open = lists.filter((l) => l.status !== "Picked");
        const box = main.querySelector("#joblists");
        if (box) box.innerHTML = open.length ? `<div class="card" style="margin-top:12px"><h3>Material list${open.length > 1 ? "s" : ""} from the office</h3>${open.map((l) => `<a class="btn ${l.status === "Short" ? "ghost" : "primary"} block" style="margin-top:8px" href="#/list/${l.id}">${I.clip} ${esc(l.title || "Material list #" + l.id)} · ${l.line_count} item${l.line_count === 1 ? "" : "s"}${l.status === "Short" ? " (short)" : ""}</a>`).join("")}</div>` : "";
      } catch {}
    }
  }

  /* ---------- material lists ---------- */
  const listStatus = { Open: ["s-requested", "To pick"], Picked: ["s-passed", "Picked"], Short: ["s-failed", "Short"] };
  async function showLists() {
    $app.innerHTML = shell("lists", loading());
    const all = !!S.listsAll;
    const { lists } = await api("/lists" + (all ? "?all=1" : ""));
    const myJob = S.job || loadJob();
    $app.innerHTML = shell("lists", `<div class="pagehead"><h1>Material lists</h1><div class="grow"></div>${isOffice() ? `<a class="btn primary small" href="#/list/new">${I.plus} New list</a>` : ""}</div>
      <p style="color:var(--muted);margin:-6px 0 12px">${isOffice() ? "Lists of materials for a ServiceM8 job. Installers and techs pick from them; anything they can't get emails the office." : "Materials the office has set out for each job. Open one to pick it."}</p>
      <div class="chips"><button class="chip ${all ? "" : "on"}" data-all="0">To pick / short</button><button class="chip ${all ? "on" : ""}" data-all="1">All</button></div>
      <div class="list">${lists.length ? lists.map((l) => { const [cls, lab] = listStatus[l.status] || ["", l.status];
        return `<a class="pc" href="#/list/${l.id}"><div class="row1"><div class="addr">#${esc(l.job_no)} · ${esc(l.job_customer || "")}</div><span class="pill ${cls}">${esc(lab)}</span></div>
        <div class="sub">${esc(l.title || "")}${l.title ? " · " : ""}${l.line_count} item${l.line_count === 1 ? "" : "s"}${l.picked_total ? ` · ${esc(n(l.picked_total))} of ${esc(n(l.qty_total))} picked` : ""}${myJob && myJob.uuid === l.job_uuid ? " · <b>your job</b>" : ""}</div>
        <div class="sub">${esc(l.job_address || "")}</div></a>`; }).join("") : `<div class="empty">${isOffice() ? "No material lists yet. Tap <b>New list</b>, pick the ServiceM8 job and add what it needs." : "Nothing to pick right now."}</div>`}</div>`);
    $app.querySelector("main").addEventListener("click", (e) => { const c = e.target.closest("[data-all]"); if (c) { S.listsAll = c.dataset.all === "1"; showLists(); } });
  }

  async function showList(id) {
    $app.innerHTML = shell("lists", loading());
    const { list: l, lines } = await api(`/lists/${id}`);
    const [cls, lab] = listStatus[l.status] || ["", l.status];
    const job = { uuid: l.job_uuid, no: l.job_no, customer: l.job_customer, address: l.job_address, description: l.job_desc };
    const remaining = (x) => Math.max(0, x.qty - (x.picked_qty || 0));
    const pickable = lines.some((x) => remaining(x) > 0);
    $app.innerHTML = shell("lists", `${back("#/lists", "Material lists")}
      <div class="pagehead"><h1>${esc(l.title || "Material list #" + l.id)}</h1><span class="pill ${cls}">${esc(lab)}</span><div class="grow"></div>
        ${isOffice() ? `<button class="btn ghost small" data-a="edit">${I.edit} Edit</button><button class="btn ghost small" data-a="del">${I.trash}</button>` : ""}</div>
      ${jobCardHtml(job, { link: true })}
      ${l.notes ? `<div class="note-info" style="margin-top:10px">${esc(l.notes)}</div>` : ""}
      <div class="card" style="margin-top:12px"><h3>${pickable ? "Pick these" : "Materials"} <span class="count">${lines.length}</span></h3>
        <form id="pick">${lines.map((x) => { const rem = remaining(x); const def = Math.min(rem, x.on_hand); const shortStock = x.on_hand < rem;
          return `<div class="pk ${rem === 0 ? "done" : ""}">${thumb({ id: x.item_id, photo_key: x.photo_key })}
            <div class="bd"><b>${esc(x.name)}</b><div class="where">${esc([x.location_name, x.bin].filter(Boolean).join(" · ") || "No location set")}</div>
              <small>Need ${esc(n(x.qty))} ${esc(x.unit)}${x.picked_qty ? ` · ${esc(n(x.picked_qty))} picked` : ""}${rem > 0 ? ` · <span style="color:${shortStock ? "var(--red)" : "var(--muted)"};font-weight:${shortStock ? 800 : 500}">${esc(n(x.on_hand))} in stock</span>` : ""}</small></div>
            ${rem > 0 ? `<div class="pq"><input class="i q" name="l${x.id}" type="number" inputmode="decimal" min="0" step="any" value="${esc(n(def))}"><span class="u">${esc(x.unit)}</span></div>` : `<span class="pill s-passed">✓</span>`}</div>`; }).join("")}
        ${pickable ? `<label class="f">Note <span style="text-transform:none;font-weight:500">(optional)</span></label><input class="i" name="note" placeholder="e.g. took the last two, need more Friday">
          <div class="errbox"></div><button class="btn primary block" style="margin-top:12px">Take these for job #${esc(l.job_no)}</button>
          <p style="color:var(--muted);font-size:.85rem;margin-top:8px">If you take less than the list needs, the office gets an email right away.</p>` : ""}
        </form></div>
      ${l.picked_by ? `<p style="color:var(--muted);font-size:.86rem">Last picked by ${esc(l.picked_by)} · ${esc(when(l.picked_at))}</p>` : ""}
      <p style="color:var(--muted);font-size:.86rem">Made by ${esc(l.created_by || "")} · ${esc(when(l.created_at))}</p>`);
    const main = $app.querySelector("main");
    main.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      if (a.dataset.a === "edit") location.hash = `#/list/${id}/edit`;
      if (a.dataset.a === "del" && confirm("Delete this material list? Anything already taken stays recorded on the job.")) { await api(`/lists/${id}`, { method: "DELETE" }); location.hash = "#/lists"; }
    });
    const form = main.querySelector("#pick");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector("button.primary"); const box = form.querySelector(".errbox");
      const body = { note: val(form, "note"), lines: lines.filter((x) => remaining(x) > 0).map((x) => ({ id: x.id, qty: val(form, "l" + x.id) || 0 })) };
      const shortNow = lines.filter((x) => remaining(x) > 0 && Number(val(form, "l" + x.id) || 0) < remaining(x));
      if (shortNow.length && !confirm(`You're taking less than the list needs for ${shortNow.length} item${shortNow.length > 1 ? "s" : ""}. The office will be emailed. Continue?`)) return;
      btn.disabled = true; box.innerHTML = "";
      try {
        const r = await api(`/lists/${id}/pick`, { method: "POST", body });
        S.items = null;
        if (r.results.some((x) => x.low)) beep("alarm"); else beep();
        if (!S.job || S.job.uuid !== l.job_uuid) setJob(job);
        sheet(r.short.length ? "Taken – some items short" : "All taken", `
          ${r.short.length ? `<div class="lowalert"><b>SHORT</b>${r.short.map((x) => `${esc(x.name)}: ${esc(n(x.got))} of ${esc(n(x.need))} ${esc(x.unit)}`).join("<br>")}<br>The office has been emailed.</div>` : `<p>Everything on the list is recorded for job #${esc(l.job_no)}.</p>`}
          ${r.results.filter((x) => x.taken > 0).map((x) => `<div class="mv"><div class="d neg">-${esc(n(x.taken))}</div><div class="t">${esc(x.name)} ${esc(x.unit)}</div></div>`).join("")}
          <p style="color:var(--muted);font-size:.86rem;margin-top:10px">A note was added to the job in ServiceM8.</p>`, { onClose: () => showList(id) });
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
  }

  // Office: build or edit a list for a job.
  async function showListEdit(id, jobUuid) {
    $app.innerHTML = shell("lists", loading());
    if (!S.items) await loadItems();
    let list = null, lines = [], job = null;
    if (id) { const r = await api(`/lists/${id}`); list = r.list; lines = r.lines.map((x) => ({ item_id: x.item_id, qty: x.qty })); job = { uuid: list.job_uuid, no: list.job_no, customer: list.job_customer, address: list.job_address, description: list.job_desc }; }
    else if (jobUuid) { try { job = (await api(`/jobs/${jobUuid}`)).job; } catch {} }
    S.draftTitle = list?.title || ""; S.draftNotes = list?.notes || "";
    let templates = [];
    try { templates = (await api("/templates")).templates; } catch {}
    const applyTemplate = (t) => {
      let added = 0;
      for (const tl of t.lines) {
        const ex = lines.find((x) => x.item_id === tl.item_id);
        if (ex) ex.qty = Number(ex.qty) + Number(tl.qty); else { lines.push({ item_id: tl.item_id, qty: tl.qty }); added++; }
      }
      if (!S.draftTitle) S.draftTitle = t.name;
      if (t.notes && !S.draftNotes) S.draftNotes = t.notes;
      draw(); toast(`Added "${t.name}" (${t.lines.length} item${t.lines.length === 1 ? "" : "s"})`);
    };
    const draw = () => {
      const byId = (iid) => S.items.find((i) => i.id === iid) || { id: iid, name: "(removed item)", unit: "" };
      $app.innerHTML = shell("lists", `${back(id ? `#/list/${id}` : "#/lists", id ? "Back" : "Material lists")}
        <div class="pagehead"><h1>${id ? "Edit material list" : "New material list"}</h1></div>
        <div class="card"><h3>Job</h3>${job ? jobCardHtml(job, { change: !id }) : `<button class="btn primary block" data-a="changejob">${I.job} Pick the ServiceM8 job</button>`}</div>
        <div class="card"><h3>Add from a template <a class="btn ghost small act" href="#/templates">Manage</a></h3>
          ${templates.length ? `<div class="tplchips">${templates.map((t) => `<button type="button" class="tplchip" data-tpl="${t.id}"><b>${esc(t.name)}</b><small>${t.lines.length} item${t.lines.length === 1 ? "" : "s"}</small></button>`).join("")}</div>
            <p style="color:var(--muted);font-size:.84rem;margin-top:8px">Tap a template to add its materials. You can still change amounts or remove items below.</p>`
          : `<p class="none">No templates yet. Build this list, then tap <b>Save as template</b> at the bottom, or make one under <a href="#/templates">More → Templates</a>.</p>`}</div>
        <div class="card"><h3>Materials <span class="count">${lines.length}</span><button class="btn ghost small act" data-a="add">${I.plus} Add item</button></h3>
          ${lines.length ? lines.map((ln, k) => { const it = byId(ln.item_id); return `<div class="ro">${thumb(it)}<div class="bd"><b>${esc(it.name)}</b><small>${esc(n(it.qty))} in stock${whereText(it) ? " · " + esc(whereText(it)) : ""}</small></div>
            <input class="i q" data-k="${k}" type="number" inputmode="decimal" min="0" step="any" value="${esc(n(ln.qty))}"><span class="u">${esc(it.unit)}</span><button type="button" class="iconbtn" data-rm="${k}" aria-label="Remove">${I.trash}</button></div>`; }).join("")
          : `<p class="none">Add the materials this job needs.</p>`}</div>
        <div class="card"><label class="f" style="margin-top:0">Name <span style="text-transform:none;font-weight:500">(optional)</span></label><input class="i" id="title" value="${esc(S.draftTitle || "")}" placeholder="e.g. Drainfield install, Day 1">
          <label class="f">Notes for the crew <span style="text-transform:none;font-weight:500">(optional)</span></label><textarea class="i" id="notes" placeholder="e.g. Load the night before. Lids are in the yard.">${esc(S.draftNotes || "")}</textarea>
          <div class="errbox"></div><button class="btn primary block" style="margin-top:12px" data-a="save">${id ? "Save list" : "Save list for the crew"}</button>
          ${lines.length ? `<button type="button" class="btn ghost block" style="margin-top:8px" data-a="astpl">Save these materials as a template</button>` : ""}</div>`);
      $app.querySelector("main").addEventListener("click", onClick);
    };
    const keep = () => { const m = $app.querySelector("main"); if (!m) return; m.querySelectorAll("[data-k]").forEach((inp) => { lines[+inp.dataset.k].qty = Number(inp.value); }); S.draftTitle = m.querySelector("#title")?.value; S.draftNotes = m.querySelector("#notes")?.value; };
    async function onClick(e) {
      const t = e.target;
      const tp = t.closest("[data-tpl]");
      if (tp) { keep(); return applyTemplate(templates.find((x) => x.id === +tp.dataset.tpl)); }
      if (t.closest("[data-a=astpl]")) {
        keep();
        return sheet("Save as template", `<p style="color:var(--muted)">Saves these ${lines.length} items and amounts so you can add them to any job's list with one tap.</p>
          <label class="f">Template name</label><input class="i" name="name" value="${esc(S.draftTitle || "")}" placeholder="e.g. Aerobic pump swap, 1060 tank install">`, {
          submitLabel: "Save template",
          submit: async (f) => { await api("/templates", { method: "POST", body: { name: val(f, "name"), lines } }); templates = (await api("/templates")).templates; draw(); toast("Template saved"); },
        });
      }
      if (t.closest("[data-a=changejob]")) { keep(); pickJob((j) => { job = j; draw(); }, { title: "Which job is this list for?" }); }
      else if (t.closest("[data-a=add]")) { keep(); pickItem("Add an item", (it) => { const ex = lines.find((x) => x.item_id === it.id); if (ex) ex.qty += 1; else lines.push({ item_id: it.id, qty: 1 }); draw(); }); }
      else if (t.closest("[data-rm]")) { keep(); lines.splice(+t.closest("[data-rm]").dataset.rm, 1); draw(); }
      else if (t.closest("[data-a=save]")) {
        keep();
        const box = $app.querySelector(".errbox"); const btn = t.closest("[data-a=save]");
        if (!job) { box.innerHTML = `<div class="err">Pick the ServiceM8 job first.</div>`; return; }
        btn.disabled = true;
        try {
          const body = { job_uuid: job.uuid, title: S.draftTitle, notes: S.draftNotes, lines };
          const r = await api(id ? `/lists/${id}` : "/lists", { method: id ? "PATCH" : "POST", body });
          S.draftTitle = S.draftNotes = "";
          toast("Material list saved"); location.hash = `#/list/${r.id}`;
        } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; btn.disabled = false; }
      }
    }
    draw();
  }


  /* ---------- list templates ---------- */
  async function showTemplates() {
    $app.innerHTML = shell("more", loading());
    const { templates } = await api("/templates");
    $app.innerHTML = shell("more", `${back("#/more", "More")}
      <div class="pagehead"><h1>List templates</h1><div class="grow"></div><a class="btn primary small" href="#/template/new">${I.plus} New template</a></div>
      <p style="color:var(--muted);margin:-6px 0 12px">Common sets of materials, like a pump swap or a tank install. When you make a job's material list, tap a template to add all of its items at once.</p>
      <div class="list">${templates.length ? templates.map((t) => `<a class="pc" href="#/template/${t.id}"><div class="row1"><div class="addr">${esc(t.name)}</div><span class="pill">${t.lines.length} item${t.lines.length === 1 ? "" : "s"}</span></div>
        <div class="sub">${esc(t.lines.slice(0, 4).map((l) => `${n(l.qty)} ${l.name}`).join(" · "))}${t.lines.length > 4 ? " …" : ""}</div></a>`).join("") : `<div class="empty">No templates yet. Tap <b>New template</b>.</div>`}</div>`);
  }

  async function showTemplateEdit(id) {
    $app.innerHTML = shell("more", loading());
    if (!S.items) await loadItems();
    let t = { name: "", notes: "", lines: [] };
    if (id) { t = (await api("/templates")).templates.find((x) => x.id === id); if (!t) { location.hash = "#/templates"; return; } }
    const lines = t.lines.map((l) => ({ item_id: l.item_id, qty: l.qty }));
    let name = t.name, notes = t.notes || "";
    const keep = () => { const m = $app.querySelector("main"); if (!m) return; m.querySelectorAll("[data-k]").forEach((inp) => { lines[+inp.dataset.k].qty = Number(inp.value); }); name = m.querySelector("#tname").value; notes = m.querySelector("#tnotes").value; };
    const draw = () => {
      const byId = (iid) => S.items.find((i) => i.id === iid) || { id: iid, name: "(removed item)", unit: "" };
      $app.innerHTML = shell("more", `${back("#/templates", "Templates")}
        <div class="pagehead"><h1>${id ? "Edit template" : "New template"}</h1>${id ? `<div class="grow"></div><button class="btn ghost small" data-a="del">${I.trash} Delete</button>` : ""}</div>
        <div class="card"><label class="f" style="margin-top:0">Template name</label><input class="i" id="tname" value="${esc(name)}" placeholder="e.g. Aerobic pump swap">
          <label class="f">Notes for the crew <span style="text-transform:none;font-weight:500">(optional, copied onto the list)</span></label><textarea class="i" id="tnotes">${esc(notes)}</textarea></div>
        <div class="card"><h3>Materials <span class="count">${lines.length}</span><button class="btn ghost small act" data-a="add">${I.plus} Add item</button></h3>
          ${lines.length ? lines.map((ln, k) => { const it = byId(ln.item_id); return `<div class="ro">${thumb(it)}<div class="bd"><b>${esc(it.name)}</b><small>${esc(whereText(it))}</small></div>
            <input class="i q" data-k="${k}" type="number" inputmode="decimal" min="0" step="any" value="${esc(n(ln.qty))}"><span class="u">${esc(it.unit)}</span><button type="button" class="iconbtn" data-rm="${k}" aria-label="Remove">${I.trash}</button></div>`; }).join("")
          : `<p class="none">Add the materials this kind of job usually needs.</p>`}
          <div class="errbox"></div><button class="btn primary block" style="margin-top:12px" data-a="save">Save template</button></div>`);
      $app.querySelector("main").addEventListener("click", onClick);
    };
    async function onClick(e) {
      const tg = e.target;
      if (tg.closest("[data-a=add]")) { keep(); pickItem("Add an item", (it) => { const ex = lines.find((x) => x.item_id === it.id); if (ex) ex.qty += 1; else lines.push({ item_id: it.id, qty: 1 }); draw(); }); }
      else if (tg.closest("[data-rm]")) { keep(); lines.splice(+tg.closest("[data-rm]").dataset.rm, 1); draw(); }
      else if (tg.closest("[data-a=del]")) { if (confirm(`Delete the "${t.name}" template? Lists already made from it aren't changed.`)) { await api(`/templates/${id}`, { method: "DELETE" }); location.hash = "#/templates"; } }
      else if (tg.closest("[data-a=save]")) {
        keep();
        const box = $app.querySelector(".errbox"), btn = tg.closest("[data-a=save]"); btn.disabled = true;
        try { await api(id ? `/templates/${id}` : "/templates", { method: id ? "PATCH" : "POST", body: { name, notes, lines } }); toast("Template saved"); location.hash = "#/templates"; }
        catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; btn.disabled = false; }
      }
    }
    draw();
  }

  /* ---------- locations ---------- */
  async function showLocation(id) {
    $app.innerHTML = shell("items", loading());
    await loadItems();
    const loc = S.meta.locations.find((l) => l.id === id);
    if (!loc) { $app.innerHTML = shell("items", `${back("#/items", "Items")}<div class="empty">That location doesn't exist anymore.</div>`); return; }
    const list = S.items.filter((i) => i.location_id === id);
    const low = list.filter(isLow).length;
    $app.innerHTML = shell("items", `${back("#/locations", "Locations")}
      <div class="pagehead"><h1>${esc(loc.name)}</h1><span class="pill">${esc(loc.kind)}</span><div class="grow"></div>
        <button class="btn ghost small" data-a="label">${I.print} Print location QR</button>${isOffice() ? `<button class="btn ghost small" data-a="edit">${I.edit} Edit</button>` : ""}</div>
      ${loc.notes ? `<p style="color:var(--muted);margin:-6px 0 12px">${esc(loc.notes)}</p>` : ""}
      <p style="color:var(--muted);margin-bottom:10px">${list.length} item${list.length === 1 ? "" : "s"} here${low ? ` · <b style="color:var(--red)">${low} low</b>` : ""}</p>
      <div class="list">${list.length ? list.map(itemCard).join("") : `<div class="empty">Nothing is assigned to this location yet.</div>`}</div>`);
    $app.querySelector("main").addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      if (a.dataset.a === "label") { S.labelPick = { items: [], locs: [id] }; location.hash = "#/labels"; }
      if (a.dataset.a === "edit") locationForm(loc, () => showLocation(id));
    });
  }
  async function showLocations() {
    if (!S.items) { $app.innerHTML = shell("more", loading()); await loadItems(); }
    const cnt = (id) => S.items.filter((i) => i.location_id === id).length;
    $app.innerHTML = shell("more", `${back("#/more", "More")}
      <div class="pagehead"><h1>Locations</h1><div class="grow"></div>${isOffice() ? `<button class="btn primary small" data-a="add">${I.plus} Add location</button>` : ""}</div>
      <p style="color:var(--muted);margin:-6px 0 12px">The shop racks, yard, trucks and trailers where material is kept. Print a location QR for each rack or truck: scanning it lists everything stored there.</p>
      <div class="list">${S.meta.locations.length ? S.meta.locations.map((l) => `<a class="pc" href="#/loc/${l.id}"><div class="row1"><div class="addr">${esc(l.name)}</div><span class="pill ${l.active ? "" : "s-cancelled"}">${esc(l.kind)}${l.active ? "" : " · off"}</span></div>
        <div class="sub">${cnt(l.id)} item${cnt(l.id) === 1 ? "" : "s"}${l.notes ? " · " + esc(l.notes) : ""}</div></a>`).join("") : `<div class="empty">No locations yet.</div>`}</div>`);
    $app.querySelector("[data-a=add]")?.addEventListener("click", () => locationForm(null, () => showLocations()));
  }
  function locationForm(l, done) {
    const isNew = !l; l = l || { kind: "Shop", active: 1 };
    sheet(isNew ? "Add location" : "Edit location", `
      <label class="f">Name</label><input class="i" name="name" value="${esc(l.name)}" placeholder="e.g. Shop – Rack A, Truck 2, Pipe yard">
      <label class="f">Type</label><select class="i" name="kind">${opts(S.meta.options.locationKinds, l.kind)}</select>
      <label class="f">Notes</label><input class="i" name="notes" value="${esc(l.notes)}" placeholder="e.g. back wall, left of the roll-up door">
      ${!isNew ? `<label class="check"><input type="checkbox" name="active" ${l.active ? "checked" : ""}> In use</label>` : ""}`, {
      submit: async (f) => {
        const body = { name: val(f, "name"), kind: val(f, "kind"), notes: val(f, "notes"), active: isNew ? true : val(f, "active") };
        const r = await api(isNew ? "/locations" : `/locations/${l.id}`, { method: isNew ? "POST" : "PATCH", body });
        await loadMeta(); done && done(r.id);
      },
    });
  }

  /* ---------- distributors ---------- */
  async function showDistributors() {
    if (!S.items) { $app.innerHTML = shell("more", loading()); await loadItems(); }
    const cnt = (id) => S.items.filter((i) => i.distributor_id === id).length;
    $app.innerHTML = shell("more", `${back("#/more", "More")}
      <div class="pagehead"><h1>Distributors</h1><div class="grow"></div>${isOffice() ? `<button class="btn primary small" data-a="add">${I.plus} Add distributor</button>` : ""}</div>
      <p style="color:var(--muted);margin:-6px 0 12px">Where each material comes from. Restock orders are emailed to the order email saved here.</p>
      <div class="list">${S.meta.distributors.length ? S.meta.distributors.map((d) => `<button class="pc" data-id="${d.id}" style="text-align:left;cursor:pointer;width:100%;font:inherit"><div class="row1"><div class="addr">${esc(d.name)}</div>${d.active ? "" : `<span class="pill s-cancelled">off</span>`}</div>
        <div class="sub">${esc([d.contact_name, d.email || "No order email", d.phone, d.account_no ? "Acct " + d.account_no : ""].filter(Boolean).join(" · "))}</div>
        <div class="sub">${cnt(d.id)} item${cnt(d.id) === 1 ? "" : "s"}</div></button>`).join("") : `<div class="empty">No distributors yet.</div>`}</div>`);
    const main = $app.querySelector("main");
    main.querySelector("[data-a=add]")?.addEventListener("click", () => distributorForm(null, () => showDistributors()));
    main.addEventListener("click", (e) => { const b = e.target.closest("[data-id]"); if (b && isOffice()) distributorForm(S.meta.distributors.find((d) => d.id === +b.dataset.id), () => showDistributors()); });
  }
  function distributorForm(d, done) {
    const isNew = !d; d = d || { active: 1 };
    sheet(isNew ? "Add distributor" : "Edit distributor", `
      <label class="f">Company</label><input class="i" name="name" value="${esc(d.name)}" placeholder="e.g. Ferguson, Core & Main, Infiltrator">
      <div class="grid2"><div><label class="f">Contact / rep</label><input class="i" name="contact_name" value="${esc(d.contact_name)}"></div>
        <div><label class="f">Phone</label><input class="i" name="phone" type="tel" value="${esc(d.phone)}"></div></div>
      <label class="f">Order email</label><input class="i" name="email" type="email" value="${esc(d.email)}" placeholder="where restock orders go">
      <label class="f">Also CC <span style="text-transform:none;font-weight:500">(optional, separate with commas)</span></label><input class="i" name="cc_email" value="${esc(d.cc_email)}">
      <div class="grid2"><div><label class="f">Our account #</label><input class="i" name="account_no" value="${esc(d.account_no)}"></div>
        <div><label class="f">Website</label><input class="i" name="website" value="${esc(d.website)}" placeholder="optional"></div></div>
      <label class="f">Notes</label><textarea class="i" name="notes" placeholder="Delivery days, branch, pickup counter hours…">${esc(d.notes)}</textarea>
      ${!isNew ? `<label class="check"><input type="checkbox" name="active" ${d.active ? "checked" : ""}> Still buying from them</label>` : ""}`, {
      submit: async (f) => {
        const body = {}; for (const k of ["name", "contact_name", "phone", "email", "cc_email", "account_no", "website", "notes"]) body[k] = val(f, k);
        body.active = isNew ? true : val(f, "active");
        const r = await api(isNew ? "/distributors" : `/distributors/${d.id}`, { method: isNew ? "POST" : "PATCH", body });
        await loadMeta(); done && done(r.id);
      },
    });
  }

  /* ---------- reorder ---------- */
  async function showReorder() {
    if (!isOffice()) { location.hash = "#/items?low"; return; }
    $app.innerHTML = shell("reorder", loading());
    await loadItems();
    const low = lowItems();
    const groups = new Map();
    for (const it of low) { const k = it.distributor_id || 0; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
    const order = [...groups.keys()].sort((a, b) => (a === 0) - (b === 0) || (distOf(a)?.name || "").localeCompare(distOf(b)?.name || ""));
    const line = (it, checked = true) => `<div class="ro" data-item="${it.id}"><input type="checkbox" ${checked ? "checked" : ""}>${thumb(it)}
      <div class="bd"><b>${esc(it.name)}</b><small>${esc(n(it.qty))} left · alarm at ${esc(n(it.min_qty ?? ""))}${it.dist_part_no ? " · #" + esc(it.dist_part_no) : ""}${it.on_order ? ` · <span style="color:var(--water);font-weight:700">${esc(n(it.on_order))} already on order</span>` : ""}</small></div>
      <input class="i q" type="number" inputmode="decimal" min="0" step="any" value="${esc(n(suggested(it)))}"><span class="u">${esc(it.unit)}</span>${it.order_url ? `<div class="buy">${orderLink(it)}</div>` : ""}</div>`;
    $app.innerHTML = shell("reorder", `
      <div class="pagehead"><h1>Reorder</h1><div class="grow"></div><a class="btn ghost small" href="#/orders">Orders</a></div>
      ${low.length ? `<p style="color:var(--muted);margin:-6px 0 14px">Everything at or below its low alarm, grouped by distributor. Check the amounts, then email each order. For items with an order link, buy them there, then save the order here so you can tap Received when they arrive.</p>` : ""}
      ${!low.length ? `<div class="card" style="text-align:center;padding:30px"><h3 style="justify-content:center">Nothing is low right now 👍</h3><p style="color:var(--muted)">Items show up here when they reach their low alarm. You can still start an order from a distributor below.</p></div>` : ""}
      ${order.map((k) => { const d = distOf(k); const its = groups.get(k);
        return `<div class="card" data-dist="${k}"><h3>${esc(d ? d.name : "No distributor set")} <span class="count">${its.length}</span>
          </h3>
          ${d ? `<div class="distline">${esc(d.email || (its.some((i) => i.order_url) ? "Order these online with the links below" : "No order email saved – edit the distributor to add one"))}${d.account_no ? " · Acct " + esc(d.account_no) : ""}</div>` : `<div class="distline">Pick a distributor on these items so they can be ordered.</div>`}
          <div class="lines">${its.map((it) => line(it, !it.on_order)).join("")}</div>
          ${d ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px"><button class="btn ghost small" data-a="more">${I.plus} Add item</button><button class="btn primary" style="flex:1" data-a="send">${d.email ? `${I.mail} Email order to ${esc(d.name)}` : `${I.cart} I ordered these`}</button></div>` : ""}</div>`; }).join("")}
      ${S.meta.distributors.filter((d) => d.active && !groups.has(d.id)).length ? `<div class="card"><h3>Start another order</h3>
        <div style="display:flex;gap:8px"><select class="i" id="other">${opts(S.meta.distributors.filter((d) => d.active && !groups.has(d.id)).map((d) => ({ value: d.id, label: d.name })), "", "Pick a distributor")}</select><button class="btn ghost" id="startOther">Start</button></div></div>` : ""}`);
    const main = $app.querySelector("main");
    main.querySelector("#startOther")?.addEventListener("click", () => {
      const id = +main.querySelector("#other").value; if (!id) return;
      const its = S.items.filter((i) => i.distributor_id === id);
      if (!its.length) return toast("No items are set to that distributor yet. Set it on an item first.", 4000);
      pickItem(`Add from ${distOf(id).name}`, (it) => { orderSheet(id, [{ it, qty: suggested(it) }]); }, { list: its });
    });
    main.addEventListener("click", (e) => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      const card = a.closest("[data-dist]"); const did = +card.dataset.dist;
      if (a.dataset.a === "more") {
        const have = new Set([...card.querySelectorAll("[data-item]")].map((r) => +r.dataset.item));
        const its = S.items.filter((i) => !have.has(i.id) && (i.distributor_id === did));
        pickItem(`Add from ${distOf(did).name}`, (it) => { card.querySelector(".lines").insertAdjacentHTML("beforeend", line(it)); }, { list: its.length ? its : S.items.filter((i) => !have.has(i.id)) });
      }
      if (a.dataset.a === "send") {
        const lines = [...card.querySelectorAll("[data-item]")].filter((r) => r.querySelector("input[type=checkbox]").checked)
          .map((r) => ({ it: S.items.find((i) => i.id === +r.dataset.item), qty: Number(r.querySelector("input.q").value) })).filter((l) => l.qty > 0);
        if (!lines.length) return toast("Check at least one item with an amount.");
        orderSheet(did, lines);
      }
    });
  }
  function orderSheet(did, lines) {
    const d = distOf(did);
    sheet(`Order from ${d.name}`, `
      <dl class="kv" style="margin-bottom:10px"><dt>To</dt><dd>${esc(d.email || "No order email saved")}</dd>${d.cc_email ? `<dt>CC</dt><dd>${esc(d.cc_email)}</dd>` : ""}<dt>Copy to</dt><dd>${esc(S.me.email)}</dd>${d.account_no ? `<dt>Account</dt><dd>${esc(d.account_no)}</dd>` : ""}</dl>
      <table class="t order"><thead><tr><th style="text-align:right">Qty</th><th>Part #</th><th>Item</th></tr></thead><tbody>
      ${lines.map((l) => `<tr><td style="text-align:right;font-weight:800;white-space:nowrap">${esc(n(l.qty))} ${esc(l.it.unit)}</td><td>${esc(l.it.dist_part_no || "—")}</td><td>${esc(l.it.name)}</td></tr>`).join("")}</tbody></table>
      <label class="f">Notes for ${esc(d.name)} <span style="text-transform:none;font-weight:500">(optional)</span></label><textarea class="i" name="notes" placeholder="e.g. Will pick up Thursday morning / please deliver to the shop"></textarea>
      ${d.email ? `<label class="check"><input type="checkbox" name="send" checked> Email this order to ${esc(d.name)} now</label>` : lines.map((l) => orderLink(l.it, "btn ghost small")).filter(Boolean).length ? `<p style="margin:12px 0 0">Saving doesn't buy anything. Place the order on the website first.</p>` : ""}
      <p style="color:var(--muted);font-size:.85rem">${d.email ? "It's sent from info@septicspecialistsllc.com with replies coming to you. " : ""}When it arrives, open the order and tap <b>Received</b> to add it to stock.</p>`, {
      submitLabel: d.email ? "Send order" : "Save order", wide: true,
      submit: async (f) => {
        const send = !!(f.elements.send && f.elements.send.checked);
        const r = await api("/orders", { method: "POST", body: { distributor_id: did, notes: val(f, "notes"), send_email: send, lines: lines.map((l) => ({ item_id: l.it.id, qty: l.qty })) } });
        toast(send ? `Order emailed to ${d.name}` : "Order saved");
        S.items = null; location.hash = `#/order/${r.id}`;
      },
    });
  }

  async function showOrders() {
    $app.innerHTML = shell("reorder", loading());
    const { orders } = await api("/orders");
    const pc = { Sent: "s-requested", Received: "s-passed", Cancelled: "s-cancelled" };
    $app.innerHTML = shell("reorder", `${back("#/reorder", "Reorder")}<div class="pagehead"><h1>Orders</h1></div>
      <div class="list">${orders.length ? orders.map((o) => `<a class="pc" href="#/order/${o.id}"><div class="row1"><div class="addr">#${o.id} · ${esc(o.distributor_name || "")}</div><span class="pill ${pc[o.status] || ""}">${esc(o.status === "Sent" ? "Waiting" : o.status)}</span></div>
        <div class="sub">${o.line_count} item${o.line_count === 1 ? "" : "s"} · ${esc(when(o.created_at))} · ${esc(o.created_by || "")}${o.email_to ? " · emailed" : ""}</div></a>`).join("") : `<div class="empty">No orders yet.</div>`}</div>`);
  }
  async function showOrder(id) {
    $app.innerHTML = shell("reorder", loading());
    const { order: o, lines } = await api(`/orders/${id}`);
    $app.innerHTML = shell("reorder", `${back("#/orders", "Orders")}
      <div class="ph"><h1>Order #${o.id} · ${esc(o.distributor_name || "")}</h1>
        <div class="meta"><span class="pill ${o.status === "Received" ? "s-passed" : o.status === "Sent" ? "s-requested" : "s-cancelled"}">${esc(o.status === "Sent" ? "Waiting for delivery" : o.status)}</span>
        ${esc(when(o.created_at))} · ${esc(o.created_by || "")}${o.email_to ? ` · emailed to ${esc(o.email_to)}` : " · not emailed"}${o.received_at ? ` · received ${esc(when(o.received_at))}` : ""}</div></div>
      ${o.status === "Sent" ? `<div class="actions"><button class="btn primary" data-a="recv">Received – add to stock</button><button class="btn ghost" data-a="cancel">Cancel order</button></div>` : ""}
      <div class="card"><table class="t"><thead><tr><th style="text-align:right">Ordered</th>${o.status === "Received" ? `<th style="text-align:right">Received</th>` : ""}<th>Part #</th><th>Item</th></tr></thead><tbody>
        ${lines.map((l) => `<tr><td style="text-align:right;font-weight:800">${esc(n(l.qty))} ${esc(l.unit)}</td>${o.status === "Received" ? `<td style="text-align:right">${esc(n(l.received_qty))}</td>` : ""}<td>${esc(l.dist_part_no || "—")}</td><td><a href="#/item/${l.item_id}">${esc(l.name)}</a></td></tr>`).join("")}</tbody></table>
        ${o.notes ? `<p style="margin-top:12px"><b>Notes:</b> ${esc(o.notes)}</p>` : ""}
        ${o.email_status && o.email_status.startsWith("Failed") ? `<div class="err">${esc(o.email_status)}</div>` : ""}</div>`);
    $app.querySelector("main").addEventListener("click", async (e) => {
      const a = e.target.closest("[data-a]"); if (!a) return;
      if (a.dataset.a === "cancel" && confirm("Cancel this order? (This doesn't email the distributor.)")) { await api(`/orders/${id}/cancel`, { method: "POST" }); showOrder(id); }
      if (a.dataset.a === "recv") sheet("Received", `<p style="color:var(--muted);margin-bottom:8px">Change any amount that came in short. These get added to stock.</p>
        ${lines.map((l) => `<div class="ro"><div class="bd"><b>${esc(l.name)}</b><small>ordered ${esc(n(l.qty))} ${esc(l.unit)}</small></div><input class="i q" name="r${l.id}" type="number" inputmode="decimal" min="0" step="any" value="${esc(n(l.qty))}"><span class="u">${esc(l.unit)}</span></div>`).join("")}`, {
        submitLabel: "Add to stock",
        submit: async (f) => { await api(`/orders/${id}/receive`, { method: "POST", body: { lines: lines.map((l) => ({ id: l.id, received_qty: val(f, "r" + l.id) })) } }); S.items = null; toast("Added to stock"); showOrder(id); },
      });
    });
  }

  /* ---------- labels ---------- */
  function qrSvg(text) {
    const q = window.qrcode(0, "M"); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  }
  async function showLabels() {
    if (!S.items) { $app.innerHTML = shell("more", loading()); await loadItems(); }
    const pick = S.labelPick || { items: [], locs: [] }; S.labelPick = null;
    const selI = new Set(pick.items), selL = new Set(pick.locs);
    $app.innerHTML = shell("more", `${back("#/more", "More")}
      <div class="pagehead"><h1>Print labels</h1></div>
      <p style="color:var(--muted);margin:-6px 0 12px">Stick an item label on the shelf or bin where it lives. Scanning it opens the item (with the app's scanner, or just the phone's camera).</p>
      <div class="card">
        <label class="f" style="margin-top:0">Label size</label>
        <select class="i" id="size"><option value="5160">Small – Avery 5160 / 8160 (1" × 2⅝", 30 per sheet)</option><option value="5163">Large with photo – Avery 5163 / 8163 (2" × 4", 10 per sheet)</option></select>
        <label class="f">Items</label>
        <div style="display:flex;gap:8px;margin-bottom:8px"><select class="i" id="floc">${opts(S.meta.locations.map((l) => ({ value: l.id, label: l.name })), "", "All locations")}</select><button type="button" class="btn ghost small" id="all">Select shown</button><button type="button" class="btn ghost small" id="none">Clear</button></div>
        <div class="lblpick" id="ilist"></div>
        <label class="f">Location labels</label>
        <div class="lblpick" style="max-height:30vh">${S.meta.locations.map((l) => `<label class="check"><input type="checkbox" data-l="${l.id}" ${selL.has(l.id) ? "checked" : ""}> ${esc(l.name)}</label>`).join("") || `<p class="none">No locations yet.</p>`}</div>
        <button class="btn primary block" id="doprint" style="margin-top:14px">${I.print} Print <span id="cnt"></span></button>
        <p style="color:var(--muted);font-size:.85rem;margin-top:8px">In the print window set margins to <b>None</b> and scale to <b>100%</b>.</p>
      </div>`);
    const main = $app.querySelector("main");
    const drawItems = () => {
      const loc = main.querySelector("#floc").value;
      main.querySelector("#ilist").innerHTML = S.items.filter((i) => !loc || String(i.location_id) === loc)
        .map((i) => `<label class="check"><input type="checkbox" data-i="${i.id}" ${selI.has(i.id) ? "checked" : ""}> ${esc(i.name)} <small style="color:var(--muted)">${esc(whereText(i))}</small></label>`).join("") || `<p class="none">No items.</p>`;
      count();
    };
    const count = () => { const c = selI.size + selL.size; main.querySelector("#cnt").textContent = c ? `${c} label${c > 1 ? "s" : ""}` : ""; };
    drawItems();
    main.querySelector("#floc").addEventListener("change", drawItems);
    main.addEventListener("change", (e) => {
      const t = e.target;
      if (t.dataset.i) t.checked ? selI.add(+t.dataset.i) : selI.delete(+t.dataset.i);
      if (t.dataset.l) t.checked ? selL.add(+t.dataset.l) : selL.delete(+t.dataset.l);
      count();
    });
    main.querySelector("#all").addEventListener("click", () => { main.querySelectorAll("#ilist [data-i]").forEach((c) => { c.checked = true; selI.add(+c.dataset.i); }); count(); });
    main.querySelector("#none").addEventListener("click", () => { selI.clear(); selL.clear(); main.querySelectorAll("[data-i],[data-l]").forEach((c) => (c.checked = false)); count(); });
    main.querySelector("#doprint").addEventListener("click", async () => {
      const size = main.querySelector("#size").value;
      const labels = [
        ...S.items.filter((i) => selI.has(i.id)).map((i) => ({ qr: itemLink(i.id), name: i.name, where: whereText(i), photo: size === "5163" && i.photo_key ? photoUrl(i) : "" })),
        ...S.meta.locations.filter((l) => selL.has(l.id)).map((l) => ({ qr: locLink(l.id), name: l.name, where: "LOCATION · scan to see what's here", photo: "" })),
      ];
      if (!labels.length) return toast("Pick at least one label.");
      const per = size === "5163" ? 10 : 30;
      let html = "";
      for (let p = 0; p < labels.length; p += per) {
        html += `<div class="sheet${size}${p + per < labels.length ? " pgbreak" : ""}">${labels.slice(p, p + per).map((l) =>
          `<div class="lbl">${qrSvg(l.qr)}<div class="tx"><div class="n">${esc(l.name)}</div><div class="w">${esc(l.where)}</div></div>${l.photo ? `<img src="${l.photo}" alt="">` : ""}</div>`).join("")}</div>`;
      }
      const pr = document.getElementById("print");
      pr.innerHTML = html;
      await Promise.all([...pr.querySelectorAll("img")].map((im) => im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; })));
      window.print();
    });
  }

  /* ---------- history ---------- */
  async function showHistory() {
    $app.innerHTML = shell("more", loading());
    const { moves } = await api("/moves?limit=300");
    const kinds = { take: "Took", add: "Put in", count: "Counted", receive: "Received", adjust: "Adjusted" };
    $app.innerHTML = shell("more", `${back("#/more", "More")}<div class="pagehead"><h1>History</h1></div>
      <div class="card">${moves.length ? moves.map((m) => `<div class="mv"><div class="d ${m.delta < 0 ? "neg" : "pos"}">${m.kind === "count" ? "=" + esc(n(m.qty_after)) : (m.delta > 0 ? "+" : "") + esc(n(m.delta))}</div>
        <div class="t"><a href="#/item/${m.item_id}" style="font-weight:700;text-decoration:none">${esc(m.item_name)}</a> · ${esc(kinds[m.kind] || m.kind)}${m.job_ref ? ` · Job ${esc(m.job_ref)}` : ""}${m.note ? ` · ${esc(m.note)}` : ""}
        <small>${esc(m.user_name || "")} · ${esc(when(m.created_at))} · left ${esc(n(m.qty_after))} ${esc(m.unit)}</small></div></div>`).join("") : `<p class="none">Nothing yet.</p>`}</div>`);
  }

  /* ---------- more ---------- */
  function showMore() {
    const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
    $app.innerHTML = shell("more", `
      <div class="pagehead"><h1>More</h1></div>
      <div class="card more">
        <div style="padding-bottom:10px"><b>${esc(S.me.name)}</b><br><small style="color:var(--muted)">${esc(S.me.email)} · ${esc(isCrew() ? "Installer / Tech" : S.me.role)}</small></div>
        <a class="row" href="#/locations"><span>Locations<br><small>Shop racks, yard, trucks and trailers</small></span>›</a>
        ${isOffice() ? `<a class="row" href="#/distributors"><span>Distributors<br><small>Who you buy from and their order emails</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="#/templates"><span>List templates<br><small>Common sets of materials to add to a job's list in one tap</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="#/orders"><span>Orders<br><small>Restock orders sent and received</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="#/labels"><span>Print labels<br><small>QR labels for shelves, bins and locations</small></span>›</a>
        <a class="row" href="#/history"><span>History<br><small>Who took what, and for which job</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="/api/inventory/export.csv"><span>Export to spreadsheet<br><small>Download all items as a CSV file</small></span>↓</a>` : ""}
        ${isOffice() ? `<a class="row" href="/permits/"><span>Permit Progress<br><small>Permits and inspections</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="/permits/#/users"><span>Logins<br><small>Give installers and techs the "Installer / Tech" role</small></span>›</a>` : ""}
        <button class="row" data-act="pw"><span>Change password</span>›</button>
        ${!standalone ? `<button class="row" data-act="install"><span>Add to home screen<br><small>Use Inventory like an app on your phone</small></span>›</button>` : ""}
        <button class="row" data-act="logout" style="color:var(--red)"><span>Log out</span></button>
      </div>`);
    $app.querySelector("main").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "logout") { await api("/auth/logout", { method: "POST", auth: true }); S.me = null; S.items = null; authScreen("login"); }
      if (b.dataset.act === "pw") sheet("Change password", `<label class="f">Current password</label><input class="i" type="password" name="current" autocomplete="current-password">
          <label class="f">New password</label><input class="i" type="password" name="password" autocomplete="new-password" minlength="8">`, {
        submit: async (f) => { await api("/auth/password", { method: "POST", auth: true, body: { current: val(f, "current"), password: val(f, "password") } }); toast("Password changed"); } });
      if (b.dataset.act === "install") {
        if (S.installPrompt) { S.installPrompt.prompt(); S.installPrompt = null; return; }
        sheet("Add to home screen", `<p><b>iPhone / iPad (Safari):</b> tap the Share button <span style="font-size:1.2em">⬆︎</span>, then <b>Add to Home Screen</b>.</p>
          <p style="margin-top:12px"><b>Android (Chrome):</b> tap the ⋮ menu, then <b>Add to Home screen</b> or <b>Install app</b>.</p>
          <p style="margin-top:12px;color:var(--muted)">It opens full-screen like an app and stays logged in.</p>`);
      }
    });
  }

  /* ---------- router ---------- */
  async function route() {
    if (!S.me) return;
    if (scanEl) await closeScanner();
    document.querySelectorAll(".scrim").forEach((s) => s.remove());
    document.body.style.overflow = "";
    route.current = true;
    const h = location.hash.replace(/^#/, "") || "/";
    let m;
    try {
      if (h === "/") await (isCrew() ? showCrewHome() : showHome());
      else if (h === "/lists") await showLists();
      else if (h === "/templates" && isOffice()) await showTemplates();
      else if ((m = h.match(/^\/template\/(new|\d+)$/)) && isOffice()) await showTemplateEdit(m[1] === "new" ? null : +m[1]);
      else if ((m = h.match(/^\/list\/new(?:\?job=([0-9a-f-]{36}))?$/))) { if (isOffice()) await showListEdit(null, m[1]); else location.hash = "#/lists"; }
      else if ((m = h.match(/^\/list\/(\d+)\/edit$/))) { if (isOffice()) await showListEdit(+m[1]); else location.hash = `#/list/${m[1]}`; }
      else if ((m = h.match(/^\/list\/(\d+)$/))) await showList(+m[1]);
      else if ((m = h.match(/^\/job\/([0-9a-f-]{36})$/))) await showJob(m[1]);
      else if (h.startsWith("/items")) await showItems();
      else if ((m = h.match(/^\/item\/(\d+)/))) await showItem(+m[1]);
      else if ((m = h.match(/^\/loc\/(\d+)/))) await showLocation(+m[1]);
      else if (h === "/locations") await showLocations();
      else if (h === "/distributors" && isOffice()) await showDistributors();
      else if (h === "/reorder") await showReorder();
      else if (h === "/orders") await showOrders();
      else if ((m = h.match(/^\/order\/(\d+)/))) await showOrder(+m[1]);
      else if (h === "/labels" && isOffice()) await showLabels();
      else if (h === "/history" && isOffice()) await showHistory();
      else if (h === "/more") showMore();
      else location.hash = "#/";
      window.scrollTo(0, 0);
    } catch (e) {
      if (S.me) $app.innerHTML = shell("", `<div class="empty"><b>Couldn't load that.</b><br>${esc(e.message)}<br><br><button class="btn primary" onclick="location.reload()">Try again</button></div>`);
    }
  }

  async function boot() {
    let st;
    try { st = await api("/auth/status", { auth: true }); }
    catch (e) { $app.innerHTML = `<div class="auth"><div class="card"><h1>Can't connect</h1><p class="c" style="margin-top:8px">${esc(e.message)}</p><button class="btn primary block" onclick="location.reload()">Try again</button></div></div>`; return; }
    if (!st.user) return authScreen("login");
    S.me = st.user;
    S.job = loadJob();
    try { await loadMeta(); }
    catch (e) { $app.innerHTML = `<div class="auth"><div class="card"><img class="logo" src="/logo-300.webp" alt=""><h1>No inventory access</h1><p class="c" style="margin-top:8px">${esc(e.message)}</p><button class="btn ghost block" id="lo">Log in as someone else</button></div></div>`;
      document.getElementById("lo").onclick = async () => { await api("/auth/logout", { method: "POST", auth: true }); S.me = null; authScreen("login"); }; return; }
    route();
  }
  window.addEventListener("hashchange", route);
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installPrompt = e; });
  window.addEventListener("afterprint", () => { document.getElementById("print").innerHTML = ""; });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/inventory/sw.js", { scope: "/inventory/" }).catch(() => {});
  boot();
})();
