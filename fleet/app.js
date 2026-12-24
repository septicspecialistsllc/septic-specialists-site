/* Septic Specialists – Fleet & equipment.
   Scan a QR tag or VIN, check equipment out and in with photos and miles / hours, report problems,
   and (office) keep maintenance schedules and service history. Talks to /api/fleet/* (worker/fleet.js). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, assets: null, lastScan: { code: "", t: 0 } };

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value ?? o.id : o; const l = typeof o === "object" ? o.label ?? o.name : o;
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const fmtDate = (s) => (s ? new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
  const fmtDT = (s) => { if (!s) return ""; const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z"); return isNaN(d) ? s : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
  const localDay = (s) => { if (!s) return ""; const d = new Date(s.replace(" ", "T") + "Z"); return d.toLocaleDateString("en-CA", { timeZone: "America/New_York" }); };
  const unit = (t) => (t === "hours" ? "hrs" : t === "miles" ? "mi" : "");
  const meterTxt = (n, t) => (n === null || n === undefined || t === "none" ? "–" : `${Math.round(n).toLocaleString("en-US")} ${unit(t)}`);
  const money = (v) => (v === null || v === undefined || v === "" ? "" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const fileUrl = (id) => `/api/fleet/file/${id}`;
  const mg = () => S.me && S.me.manage;
  const canMap = () => S.me && (S.me.manage || S.me.office);
  const today = () => (S.me && S.me.today) || new Date().toISOString().slice(0, 10);
  const field = (label, html) => `<div><label class="f">${label}</label>${html}</div>`;
  const inp = (name, val = "", extra = "") => `<input class="i" name="${name}" value="${esc(val ?? "")}" ${extra}>`;
  const ta = (name, val = "", extra = "") => `<textarea class="i" name="${name}" ${extra}>${esc(val ?? "")}</textarea>`;
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;
  function toast(msg, ms = 2800) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), ms); }
  function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(); o.frequency.value = 1050; o.connect(c.destination); o.start(); o.stop(c.currentTime + 0.08); } catch {} if (navigator.vibrate) navigator.vibrate(40); }

  const I = {
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m15 5-7 7 7 7"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 6h12v10H2zM14 9h4l3 3v4h-7"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/></svg>',
    dig: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 18h11v-5H8l-2 3H3zM14 13l3-7 4 4-2 2"/><circle cx="6" cy="19.5" r="1.5"/><circle cx="12" cy="19.5" r="1.5"/></svg>',
    tool: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L4 12l8-8z"/></svg>',
    cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11 12 4l9 7v9h-6v-6H9v6H3z"/></svg>',
    wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3z"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  };
  const kindIcon = (k) => (k === "Heavy equipment" ? I.dig : /tool/i.test(k || "") ? I.tool : I.truck);

  async function api(path, { method = "GET", body, raw, base = "/api/fleet" } = {}) {
    const res = await fetch(base + path, { method, credentials: "same-origin", headers: body && !raw ? { "Content-Type": "application/json" } : {}, body: raw || (body ? JSON.stringify(body) : undefined) });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && base === "/api/fleet") { S.me = null; login(); throw new Error(data.error || "Please log in."); }
    if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; throw e; }
    return data;
  }
  const apiAuth = (path, o = {}) => api(path, { ...o, base: "/api/permits/auth" });

  function sheet(title, inner, { submit, submitLabel = "Save", onOpen, foot } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${foot !== undefined ? `<div class="foot">${foot}</div>` : submit ? `<div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    const close = () => { scrim.remove(); if (!document.querySelector(".scrim") && !document.querySelector(".scanner")) document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form");
    const err = (m) => { form.querySelector(".errbox").innerHTML = m ? `<div class="err">${esc(m)}</div>` : ""; if (m) form.querySelector(".errbox").scrollIntoView({ block: "nearest" }); };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!submit) return;
      const btn = e.submitter || form.querySelector("button[type=submit]");
      err(""); btn.disabled = true; const old = btn.textContent; btn.textContent = "Saving…";
      try { const r = await submit(Object.fromEntries(new FormData(form)), form, btn); if (r !== false) close(); }
      catch (x) { err(x.message); }
      finally { btn.disabled = false; btn.textContent = old; }
    });
    document.body.appendChild(scrim);
    document.body.style.overflow = "hidden";
    onOpen && onOpen(form, close, err);
    return { form, close, err };
  }

  /* ---------- photos: take several, shrink, send ---------- */
  const photoField = (key, label, hint = "") => `<div class="photof" data-key="${key}"><label class="f">${label}</label>
    <input type="file" accept="image/*" capture="environment" multiple hidden data-pin="${key}">
    <button type="button" class="photobtn" data-pbtn="${key}">${I.cam} Take a photo</button>${hint ? `<div class="mini">${esc(hint)}</div>` : ""}<div class="thumbs" data-thumbs="${key}"></div></div>`;
  function wirePhotos(form) {
    form._photos = {};
    form.querySelectorAll(".photof").forEach((box) => {
      const key = box.dataset.key, input = box.querySelector("input"), thumbs = box.querySelector(".thumbs");
      form._photos[key] = [];
      const draw = () => {
        thumbs.innerHTML = form._photos[key].map((f, i) => `<div class="t" style="background-image:url(${f._url})"><button type="button" data-rm="${i}" aria-label="Remove">×</button></div>`).join("");
        box.querySelector(".photobtn").innerHTML = `${I.cam} ${form._photos[key].length ? "Add another photo" : "Take a photo"}`;
      };
      box.querySelector(".photobtn").onclick = () => input.click();
      input.onchange = () => { for (const f of input.files) { f._url = URL.createObjectURL(f); form._photos[key].push(f); } input.value = ""; draw(); };
      thumbs.addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { form._photos[key].splice(+b.dataset.rm, 1); draw(); } });
    });
  }
  async function shrink(file) {
    if (!/^image\//.test(file.type) || /gif|svg/.test(file.type)) return file;
    try {
      const bmp = await createImageBitmap(file);
      const max = 1600, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
      return blob ? new File([blob], (file.name || "photo").replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
    } catch { return file; }
  }
  async function addPhotos(fd, form, key, as) { for (const f of form._photos[key] || []) fd.append(as || key, await shrink(f)); }

  /* ---------- shell ---------- */
  function shell(active, inner) {
    const nav = mg()
      ? [["#/", "home", "Equipment", I.home], ["#/map", "map", "Map", I.map], ["#/due", "due", "Service due", I.wrench], ["#/problems", "problems", "Problems", I.warn], ["#/log", "log", "Who used what", I.list], ["#/tags", "tags", "Print tags", I.scan]]
      : canMap() ? [["#/", "home", "Home", I.home], ["#/map", "map", "Map", I.map], ["#/log", "log", "My history", I.list]]
      : [["#/", "home", "Home", I.home], ["#/log", "log", "My history", I.list]];
    const tabs = mg() ? nav.filter((n) => n[1] !== "tags" && n[1] !== "problems").map((n) => (n[1] === "due" ? [n[0], n[1], "Due", n[3]] : n[1] === "log" ? [n[0], n[1], "Used", n[3]] : n)) : nav;
    return `<header class="top"><a href="/portal/" title="Portal" aria-label="Portal" style="display:flex"><img src="/logo-300.webp" alt=""></a><div class="brand">Septic Specialists<small>Fleet</small></div>
      <nav>${nav.map(([h, k, l]) => `<a href="${h}" class="${active === k ? "on" : ""}">${l}</a>`).join("")}</nav>
      <a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a><div class="spacer"></div>
      <button class="btn small" style="background:var(--lime);color:var(--forest)" data-scan>${I.scan} Scan</button></header>
      <main class="${mg() ? "wide" : ""}">${inner}</main>
      <nav class="tabs">${tabs.slice(0, 2).map(([h, k, l, ic]) => `<a href="${h}" class="${active === k ? "on" : ""}">${ic}${l}</a>`).join("")}
        <a href="javascript:void 0" data-scan style="color:var(--forest)">${I.scan}Scan</a>
        ${tabs.slice(2).map(([h, k, l, ic]) => `<a href="${h}" class="${active === k ? "on" : ""}">${ic}${l}</a>`).join("")}</nav>`;
  }
  document.addEventListener("click", (e) => { if (e.target.closest("[data-scan]")) { e.preventDefault(); openScanner(); } });

  /* ---------- auth ---------- */
  function login() {
    $app.innerHTML = `<div class="auth"><form class="card" novalidate><img class="logo" src="/logo-300.webp" alt="Septic Specialists"><h1>Fleet & equipment</h1><p class="c">Log in with your Septic Specialists team login</p>
      <label class="f">Email</label><input class="i" name="email" type="email" autocomplete="username" required>
      <label class="f">Password</label><input class="i" name="password" type="password" autocomplete="current-password" required>
      <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Log in</button>
      <p class="c" style="margin-top:12px"><a href="/staff/">Forgot password?</a></p></form></div>`;
    const form = $app.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await apiAuth("/login", { method: "POST", body: Object.fromEntries(new FormData(form)) }); await boot(); }
      catch (x) { form.querySelector(".errbox").innerHTML = `<div class="err">${esc(x.message)}</div>`; }
    });
  }

  /* ---------- home ---------- */
  const statusPill = (a) => a.co_user || a.open_by ? `<span class="pill info">Out · ${esc((a.co_user || a.open_by).split(" ")[0])}</span>`
    : a.status === "Available" ? `<span class="pill ok">Available</span>` : `<span class="pill bad">${esc(a.status)}</span>`;
  const duePill = (a) => (a.due === "overdue" ? `<span class="pill bad">Service overdue</span>` : a.due === "soon" ? `<span class="pill warn">Service due soon</span>` : "");
  const thumb = (a, cls = "thumb") => `<div class="${cls}" ${a.photo_id ? `style="background-image:url(${fileUrl(a.photo_id)})"` : ""}>${a.photo_id ? "" : kindIcon(a.kind)}</div>`;
  // Light red tile: something on it needs attention (open problem, down, overdue service, low tire, low battery, low oil life).
  const hasIssue = (a) => !!((a.warnings || []).length || a.open_issues || (a.status && a.status !== "Available") || (mg() && a.due === "overdue"));
  const warnPills = (a) => (a.warnings || []).map((w) => `<span class="pill bad">${esc(w)}</span>`).join("");
  const acard = (a) => `<a class="acard${hasIssue(a) ? " issue" : ""}" href="#/a/${a.id}" data-s="${esc([a.name, a.unit_no, a.make, a.model, a.vin, a.plate, a.kind, a.co_user].join(" ").toLowerCase())}">${thumb(a)}
    <div class="sp"><b>${esc(a.name)}</b><div class="mini">${esc([a.unit_no && "#" + a.unit_no, a.year, a.make, a.model].filter(Boolean).join(" "))}</div>
    <div class="mini">${a.meter_type !== "none" ? esc(meterTxt(a.meter, a.meter_type)) : esc(a.kind)}</div>
    <div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">${statusPill(a)}${warnPills(a)}${mg() ? duePill(a) : ""}${a.open_issues ? `<span class="pill warn">${a.open_issues} problem${a.open_issues > 1 ? "s" : ""}</span>` : ""}</div></div></a>`;

  async function home() {
    $app.innerHTML = shell("home", loading());
    const [{ assets }, my] = await Promise.all([api("/assets"), api("/mine")]);
    S.assets = assets;
    const out = assets.filter((a) => a.co_id).length, down = assets.filter((a) => a.status !== "Available").length;
    const due = assets.filter((a) => a.due === "overdue" || a.due === "soon").length, probs = assets.reduce((n, a) => n + a.open_issues + (a.low_tires ? 1 : 0) + (a.low_battery ? 1 : 0), 0);
    const kinds = [...new Set(assets.map((a) => a.kind))];
    const main = $app.querySelector("main");
    main.innerHTML = `
      <div id="helpban"></div>
      ${!mg() ? `<div style="margin-bottom:14px">${window.SSHelp ? window.SSHelp.button() : ""}</div>` : ""}
      ${!mg() || my.out.length ? `<div class="card"><h3>${my.out.length ? "Checked out to you" : "Start your day"}</h3>
        ${my.out.map((c) => `<div class="rowi"><div class="sp"><b>${esc(c.name)}</b><div class="mini">Since ${esc(fmtDT(c.out_at))}${c.out_meter !== null ? " · out at " + esc(meterTxt(c.out_meter, c.meter_type)) : ""}${localDay(c.out_at) < today() ? ` · <b style="display:inline;color:var(--red)">out overnight</b>` : ""}</div></div>
          <div class="acts"><a class="btn ghost small" href="#/a/${c.asset_id}">Open</a><button class="btn primary small" data-in="${c.asset_id}">Check in</button></div></div>`).join("")}
        <button class="scanbtn" data-scan style="margin-top:${my.out.length ? 12 : 0}px">${I.scan} Scan to check out</button>
        <p class="mini" style="margin:8px 0 0">Scan the QR tag on the equipment or the VIN sticker in the door, or pick it below.</p></div>` : ""}
      ${my.assigned.length ? `<div class="card"><h3>Assigned to you <span class="count">${my.assigned.length}</span></h3><div class="agrid">${my.assigned.map((x) => ({ ...x, ...(assets.find((y) => y.id === x.id) || {}) })).map((a) => `<a class="acard${hasIssue(a) ? " issue" : ""}" href="#/a/${a.id}">${thumb(a)}<div class="sp"><b>${esc(a.name)}</b><div class="mini">${esc(a.unit_no ? "#" + a.unit_no : a.kind)}</div><div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap">${statusPill(a)}${warnPills(a)}</div></div></a>`).join("")}</div></div>` : ""}
      ${mg() ? `<div class="kpis"><div class="kpi"><b>${out}</b><span>Checked out now</span></div><a class="kpi ${due ? "warn" : ""}" href="#/due"><b>${due}</b><span>Service due</span></a>
        <a class="kpi ${probs ? "warn" : ""}" href="#/problems"><b>${probs}</b><span>Problems</span></a><div class="kpi ${down ? "bad" : ""}"><b>${down}</b><span>Down / out of service</span></div></div>` : ""}
      <div class="pagehead" style="margin-top:14px"><h1 style="font-size:1.3rem">Equipment</h1><div class="grow"></div>${mg() ? `<button class="btn primary small" id="add">${I.plus} Add equipment</button>` : ""}</div>
      <div class="filters"><input class="i" id="q" placeholder="Search name, unit #, VIN, plate" style="flex:2;min-height:42px">
        <select class="i" id="k" style="flex:1;min-height:42px">${opts(kinds, "", "All types")}</select></div>
      <div class="agrid" id="grid">${assets.map(acard).join("")}</div>
      ${assets.length ? "" : `<div class="card"><p>No equipment yet.${mg() ? " Add your trucks, trailers and machines — scan the VIN to fill in the year, make and model." : " The office hasn't added any yet."}</p></div>`}`;
    const filter = () => {
      const q = main.querySelector("#q").value.trim().toLowerCase(), k = main.querySelector("#k").value;
      main.querySelectorAll("#grid .acard").forEach((el) => { const a = assets.find((x) => `#/a/${x.id}` === el.getAttribute("href")); el.classList.toggle("hidden", (!!q && !el.dataset.s.includes(q)) || (!!k && a.kind !== k)); });
    };
    main.querySelector("#q").oninput = filter; main.querySelector("#k").onchange = filter;
    const add = main.querySelector("#add"); if (add) add.onclick = () => assetSheet();
    if (window.SSHelp) window.SSHelp.mount(main.querySelector("#helpban"));
    main.querySelectorAll("[data-in]").forEach((b) => b.onclick = async () => checkInSheet(await api(`/assets/${b.dataset.in}`)));
  }

  /* ---------- asset page ---------- */
  // Tire pressure from Ford Pro, in psi, against the door-sticker pressure.
  function tireCard(list) {
    const at = list.map((t) => t.at).filter(Boolean).sort().pop();
    return `<div class="card" id="tires"><h3>Tire pressure${at ? ` <span class="act mini">${esc(fmtDT(at))}</span>` : ""}</h3>${list.map((t) => `<div class="rowi"><div class="sp"><b>${esc(t.wheel)}</b>${t.want ? `<div class="mini">Should be ${t.want} psi</div>` : ""}</div>
      <div class="acts"><b>${t.psi} psi</b>${t.status === "very low" ? `<span class="pill bad">Very low</span>` : t.status === "low" ? `<span class="pill warn">Low</span>` : t.status ? `<span class="pill ok">OK</span>` : ""}</div></div>`).join("")}</div>`;
  }
  // Everything Ford Pro Telematics reports for this truck (latest values).
  function fordData(f) {
    const line = (x) => `<span>${esc(x.label)}${x.at ? `<small class="mini" style="display:block">${esc(fmtDT(x.at))}</small>` : ""}</span><b style="overflow-wrap:anywhere">${esc(typeof x.value === "number" ? x.value.toLocaleString() : String(x.value))}${x.unit ? (x.unit === "%" ? "" : " ") + esc(x.unit) : ""}</b>`;
    const first = f.rows.slice(0, 12), more = f.rows.slice(12);
    return `<div class="card" id="forddata"><h3>From Ford Pro <span class="act mini">updated ${esc(fmtDT(f.updated_at))}</span></h3>
      ${f.rows.length ? `<div class="kv">${first.map(line).join("")}</div>` : `<p class="mini">Ford hasn't sent any readings for this truck yet.</p>`}
      ${more.length ? `<details style="margin-top:8px"><summary>${more.length} more reading${more.length === 1 ? "" : "s"}</summary><div class="kv" style="margin-top:8px">${more.map(line).join("")}</div></details>` : ""}
      ${f.about.length ? `<details style="margin-top:8px"><summary>Vehicle details from Ford</summary><div class="kv" style="margin-top:8px">${f.about.map(line).join("")}</div></details>` : ""}</div>`;
  }
  async function assetPage(id) {
    $app.innerHTML = shell("home", loading());
    let d;
    try { d = await api(`/assets/${id}`); } catch (e) { $app.querySelector("main").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const a = d.asset, me = S.me.user.id, mine = d.open && d.open.user_id === me;
    const outBy = d.open ? d.open.user_name : null;
    const photos = d.files.filter((f) => f.kind === "photo");
    const docs = d.files.filter((f) => f.kind === "doc");
    const filesFor = (kind, ref) => d.files.filter((f) => f.kind === kind && f.ref_id === ref);
    const gal = (list) => list.length ? `<div class="gal" style="margin-top:6px">${list.map((f) => /^image\//.test(f.mime || "") ? `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener" style="background-image:url(${fileUrl(f.id)})" title="${esc(f.name)}"></a>` : `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;font-size:.75rem;padding:6px;text-align:center;color:var(--forest)">${esc(f.name)}</a>`).join("")}</div>` : "";
    const openIssues = d.issues.filter((i) => i.status === "Open");
    const dueRows = [...d.schedules.filter((s) => s.status !== "ok"), ...d.dates_due];
    const schedLine = (s) => {
      const bits = [];
      if (s.every_meter) bits.push(`every ${Math.round(s.every_meter).toLocaleString()} ${unit(a.meter_type)}`);
      if (s.every_months) bits.push(`every ${s.every_months} mo`);
      const next = [];
      if (s.next_meter !== null && s.next_meter !== undefined) next.push(`${s.left_meter <= 0 ? `overdue by ${Math.round(-s.left_meter).toLocaleString()} ${unit(a.meter_type)}` : `${Math.round(s.left_meter).toLocaleString()} ${unit(a.meter_type)} to go`} (at ${Math.round(s.next_meter).toLocaleString()})`);
      if (s.next_date) next.push(s.left_days < 0 ? `${-s.left_days} days overdue` : `due ${fmtDate(s.next_date)}`);
      return `${bits.join(" or ")}${s.last_date || s.last_meter !== null ? ` · last done ${[s.last_date && fmtDate(s.last_date), s.last_meter !== null && s.last_meter !== undefined && meterTxt(s.last_meter, a.meter_type)].filter(Boolean).join(" at ")}` : ""}${next.length ? " · " + next.join(", ") : s.status === "unknown" ? " · set when it was last done" : ""}`;
    };
    const pill = (st) => st === "overdue" ? `<span class="pill bad">Overdue</span>` : st === "soon" ? `<span class="pill warn">Due soon</span>` : st === "unknown" ? `<span class="pill">Not set</span>` : `<span class="pill ok">OK</span>`;
    $app.querySelector("main").innerHTML = `
      <a class="back" href="#/">${I.left} Equipment</a>
      <div class="hero">${mg() ? `<button type="button" id="setphoto" title="${a.photo_id ? "Change the picture" : "Add a picture"}" style="border:0;padding:0;background:none;cursor:pointer;position:relative">${thumb({ ...a, kind: a.kind }, "ph")}<span class="pill" style="position:absolute;left:6px;bottom:6px;background:#fff">${I.cam.replace("<svg", '<svg width="14" height="14"')} ${a.photo_id ? "Change" : "Add picture"}</span></button>` : a.photo_id ? `<a href="${fileUrl(a.photo_id)}" target="_blank" rel="noopener">${thumb(a, "ph")}</a>` : thumb(a, "ph")}<div style="flex:1;min-width:220px">
        <h1>${esc(a.name)}${a.active ? "" : ` <span class="pill">Retired</span>`}</h1>
        <div class="mini">${esc([a.unit_no && "Unit #" + a.unit_no, a.kind, [a.year, a.make, a.model].filter(Boolean).join(" ")].filter(Boolean).join(" · "))}</div>
        <div class="mini">${esc([a.vin && "VIN " + a.vin, a.plate && "Plate " + a.plate, a.serial && "S/N " + a.serial, a.tag].filter(Boolean).join(" · "))}</div>
        <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">${d.open ? `<span class="pill info">Out with ${esc(outBy)} since ${esc(fmtDT(d.open.out_at))}</span>` : a.status === "Available" ? `<span class="pill ok">Available</span>` : `<span class="pill bad">${esc(a.status)}</span>`}
          ${a.meter_type !== "none" ? `<span class="meterbig">${esc(meterTxt(a.meter, a.meter_type))}</span><span class="mini">${a.meter_at ? "as of " + esc(fmtDT(a.meter_at)) : ""}</span>` : ""}</div>
        ${d.assigned ? `<div class="mini" style="margin-top:4px">Assigned to ${esc(d.assigned.name)}${d.assigned_missing.length && mg() ? ` <span class="pill warn">not signed off: ${esc(d.assigned_missing.join(", "))}</span>` : ""}</div>` : ""}${a.location ? `<div class="mini">Kept at ${esc(a.location)}</div>` : ""}
        ${d.required_training.length ? `<div class="mini" style="margin-top:4px">Training needed: ${esc(d.required_training.map((t) => t.name).join(", "))}${a.block_untrained ? " (required to check out)" : ""}</div>` : ""}
        ${d.gps && d.gps.last_at ? `<div class="mini" style="margin-top:4px">${I.pin.replace("<svg", '<svg width="13" height="13" style="vertical-align:-2px"')} GPS: last seen ${esc(fmtDT(d.gps.last_at))}${d.gps.last_speed > 3 ? ` · moving ${Math.round(d.gps.last_speed)} mph` : ""} · <a href="#/map?a=${a.id}">Show on map</a></div>` : ""}</div></div>
      ${d.my_missing.length && !d.open ? `<div class="${a.block_untrained ? "err" : "note-info"}" style="margin-bottom:10px">You're not signed off on: <b style="display:inline">${esc(d.my_missing.join(", "))}</b>. ${a.block_untrained ? "You can't check this out until the office signs off your training." : "If you check it out, the office will be told."}</div>` : ""}
      ${a.status !== "Available" && !d.open ? `<div class="err" style="margin-bottom:10px">Marked “${esc(a.status)}”. Don't use it until the office clears it.</div>` : ""}
      ${d.ford && d.ford.warnings.length ? `<div class="err" style="margin-bottom:10px"><b>Needs attention:</b> ${esc(d.ford.warnings.map((w) => `${w.what} ${w.detail}`).join(" · "))}</div>` : ""}
      <div class="actbar">
        ${d.open ? (mine || mg() ? `<button class="btn primary" id="cin">Check in${mine ? "" : ` for ${esc(outBy.split(" ")[0])}`}</button>` : `<button class="btn" disabled>Out with ${esc(outBy.split(" ")[0])}</button>`)
          : `<button class="btn primary" id="cout" ${a.status !== "Available" && !mg() ? "disabled" : ""}>Check out</button>`}
        ${a.meter_type !== "none" ? `<button class="btn ghost" id="mtr">Log ${a.meter_type === "hours" ? "hours" : "miles"}</button>` : ""}
        <button class="btn ghost" id="prob">Report a problem</button>
        <button class="btn" data-help data-asset="${a.id}" style="background:#C62828;color:#fff">Get help</button>
        ${mg() ? `<button class="btn dark" id="svc">Record service</button><button class="btn ghost" id="edit">Edit</button>` : ""}
      </div>
      <div class="two"><div>
        ${openIssues.length ? `<div class="card"><h3>Open problems <span class="count">${openIssues.length}</span></h3>${openIssues.map((i) => `<div class="rowi"><div class="sp"><b>${esc(i.text)}</b>
          <div class="mini">${esc(i.reported_by || "")} · ${esc(fmtDT(i.reported_at))}</div>${gal(filesFor("issue", i.id))}</div>
          <div class="acts">${i.severity === "Unsafe" ? `<span class="pill bad">Unsafe</span>` : ""}${mg() ? `<button class="btn ghost small" data-fix="${i.id}">Mark fixed</button>` : ""}</div></div>`).join("")}</div>` : ""}
        <div class="card"><h3>Maintenance ${mg() ? `<button class="act btn ghost small" id="addsch">${I.plus} Schedule</button>` : ""}</h3>
          ${d.schedules.length || d.dates_due.length ? `${d.schedules.map((s) => `<div class="rowi"><div class="sp"><b>${esc(s.name)}</b><div class="mini">${esc(schedLine(s))}</div></div><div class="acts">${pill(s.status)}${mg() ? `<button class="btn ghost small" data-sch="${s.id}">Edit</button>` : ""}</div></div>`).join("")}
            ${d.dates_due.map((x) => `<div class="rowi"><div class="sp"><b>${esc(x.name)}</b><div class="mini">${x.left_days < 0 ? "Expired " : "Expires "}${esc(fmtDate(x.next_date))}</div></div><div class="acts">${pill(x.status)}</div></div>`).join("")}`
            : `<p class="mini">No schedules yet.${mg() ? " Add one, like “Oil & filter every 5,000 miles or 6 months”." : ""}</p>`}
          ${dueRows.length ? "" : ""}</div>
        <div class="card"><h3>Service history ${mg() ? `<span class="act mini">${money(d.cost.year)} this year · ${money(d.cost.total)} total</span>` : ""}</h3>
          ${d.service.length ? d.service.map((s) => `<div class="rowi"><div class="sp"><b>${esc(s.title)}</b>
            <div class="mini">${esc([fmtDate(s.date), s.meter !== null && meterTxt(s.meter, a.meter_type), s.kind, s.vendor, s.done_by].filter(Boolean).join(" · "))}</div>
            ${s.details ? `<div class="mini pre">${esc(s.details)}</div>` : ""}${s.parts ? `<div class="mini pre"><b style="display:inline">Parts:</b> ${esc(s.parts)}</div>` : ""}${gal(filesFor("service", s.id))}</div>
            <div class="acts">${s.cost ? `<b>${money(s.cost)}</b>` : ""}${mg() ? `<button class="btn ghost small" data-svc="${s.id}">Edit</button>` : ""}</div></div>`).join("") : `<p class="mini">No service recorded yet.</p>`}</div>
      </div><div>
        ${d.ford ? fordData(d.ford) : ""}
        <div class="card"><h3>Who used it</h3>
          ${d.checkouts.length ? d.checkouts.slice(0, 15).map((c) => `<a class="rowi" href="#/co/${c.id}" style="text-decoration:none;color:inherit"><div class="sp"><b>${esc(c.user_name)}</b>
            <div class="mini">${esc(fmtDT(c.out_at))} → ${c.in_at ? esc(fmtDT(c.in_at)) : "<b style='display:inline'>still out</b>"}${c.job_no ? " · job #" + esc(c.job_no) : ""}</div>
            ${a.meter_type !== "none" && c.out_meter !== null ? `<div class="mini">${esc(meterTxt(c.out_meter, a.meter_type))}${c.in_meter !== null ? ` → ${esc(meterTxt(c.in_meter, a.meter_type))} (${Math.round(c.in_meter - c.out_meter).toLocaleString()} ${unit(a.meter_type)})` : ""}</div>` : ""}
            ${c.problem ? `<div class="mini" style="color:var(--red)">Problem: ${esc(c.problem)}</div>` : ""}</div><span class="mini">›</span></a>`).join("") : `<p class="mini">Nobody's checked it out yet.</p>`}</div>
        ${a.meter_type !== "none" ? `<div class="card"><h3>${a.meter_type === "hours" ? "Hour meter" : "Odometer"} readings</h3>${d.meter.length ? d.meter.slice(0, 10).map((r) => `<div class="rowi"><div class="sp"><b>${esc(meterTxt(r.value, a.meter_type))}</b><div class="mini">${esc(fmtDT(r.at))} · ${esc(r.user_name || "")} · ${esc(r.source || "")}</div></div></div>`).join("") : `<p class="mini">No readings yet.</p>`}</div>` : ""}
        ${d.ford && d.ford.tires.length ? tireCard(d.ford.tires) : ""}
        <div class="card"><h3>Photos & papers ${mg() ? `<button class="act btn ghost small" id="addf">${I.plus} Add</button>` : ""}</h3>
          ${photos.length || docs.length ? gal([...photos, ...docs]) : `<p class="mini">${mg() ? "Add a photo of it (it shows on the list), the registration, title, manuals or warranty." : "Nothing yet."}</p>`}</div>
        <div class="card"><h3>Details</h3><div class="kv">
          ${[["Registration / tag", a.reg_expires && fmtDate(a.reg_expires)], ["Insurance", a.insurance_expires && fmtDate(a.insurance_expires)], ["DOT / annual inspection", a.inspection_expires && fmtDate(a.inspection_expires)],
            ["Bought", [a.purchase_date && fmtDate(a.purchase_date), a.purchase_price && money(a.purchase_price)].filter(Boolean).join(" · ")], ["Photos to check out", a.needs_photos ? "Required" : "Optional"], ["Tag", a.tag]]
            .filter(([, v]) => v).map(([k, v]) => `<span>${esc(k)}</span><b>${esc(v)}</b>`).join("")}</div>
          ${a.notes ? `<div class="statement pre">${esc(a.notes)}</div>` : ""}
          ${mg() ? `<a class="btn ghost small" href="#/tags/${a.id}" style="margin-top:8px">Print its QR tag</a>` : ""}</div>
      </div></div>`;
    const $ = (s) => document.getElementById(s);
    if ($("cout")) $("cout").onclick = () => checkOutSheet(d);
    if ($("cin")) $("cin").onclick = () => checkInSheet(d);
    if ($("mtr")) $("mtr").onclick = () => meterSheet(d);
    $("prob").onclick = () => problemSheet(d);
    if ($("svc")) $("svc").onclick = () => serviceSheet(d);
    if ($("edit")) $("edit").onclick = () => assetSheet(a);
    if ($("addsch")) $("addsch").onclick = () => scheduleSheet(d);
    if ($("addf")) $("addf").onclick = () => filesSheet(a);
    if ($("setphoto")) $("setphoto").onclick = () => pictureSheet(a);
    document.querySelectorAll("[data-sch]").forEach((b) => b.onclick = () => scheduleSheet(d, d.schedules.find((s) => s.id === +b.dataset.sch)));
    document.querySelectorAll("[data-svc]").forEach((b) => b.onclick = () => editServiceSheet(d, d.service.find((s) => s.id === +b.dataset.svc)));
    document.querySelectorAll("[data-fix]").forEach((b) => b.onclick = () => fixSheet(+b.dataset.fix, a));
  }
  const reload = () => route();

  /* ---------- check out / in ---------- */
  const CHECKS = {
    vehicle: ["Tires & wheels", "Lights & signals", "Brakes", "Fluids / no leaks", "Mirrors & glass", "No new damage"],
    machine: ["Tracks / tires", "Fluids / no leaks", "Hydraulic hoses", "Bucket & pins greased", "Safety devices / alarm", "No new damage"],
    tool: ["Good condition", "Guards & safety parts", "Cords / hoses OK"],
  };
  const checksFor = (a) => (a.kind === "Heavy equipment" ? CHECKS.machine : /tool/i.test(a.kind) ? CHECKS.tool : CHECKS.vehicle);
  async function checkOutSheet(d) {
    const a = d.asset;
    const list = checksFor(a);
    const people = mg() ? (await api("/people").catch(() => ({ people: [] }))).people : [];
    sheet(`Check out ${a.name}`, `
      ${a.photo_id ? `<div style="display:flex;gap:10px;align-items:center;margin-bottom:6px"><div class="thumb" style="width:84px;height:64px;background-image:url(${fileUrl(a.photo_id)})"></div><div class="mini">Make sure this is the one you're taking.</div></div>` : ""}
      ${mg() ? field("Who's taking it", `<select class="i" name="for_user">${opts(people, S.me.user.id)}</select>`) + `<div class="mini" id="trw"></div>` : ""}
      ${!mg() && d.my_missing.length ? `<div class="note-info">You're not signed off on ${esc(d.my_missing.join(", "))}. The office will be told you took it.</div>` : ""}
      ${a.meter_type !== "none" ? field(`${a.meter_type === "hours" ? "Hour meter" : "Odometer"} now`, inp("meter", "", `inputmode="decimal" required placeholder="Last: ${esc(meterTxt(a.meter, a.meter_type))}"`)) : ""}
      ${photoField("photo", `Photos of it now${a.needs_photos ? " (at least one)" : ""}`, "Walk around it: each side, plus any damage already there.")}
      <label class="f">Quick check — untick anything that isn't right</label>
      <div class="checks">${list.map((c) => `<label class="check" style="margin:0"><input type="checkbox" data-chk="${esc(c)}" checked> ${esc(c)}</label>`).join("")}</div>
      ${field("Job # (optional)", inp("job_no", "", 'inputmode="numeric"'))}
      ${field("Note (optional)", ta("note", "", 'rows="2" placeholder="Anything the office should know"'))}
      ${mg() && (d.open || a.status !== "Available" || a.block_untrained) ? `<label class="check"><input type="checkbox" name="force" value="1"> Office override: ${[d.open && `check it in from ${esc(d.open.user_name)} first`, a.status !== "Available" && `use it even though it's “${esc(a.status)}”`, a.block_untrained && "allow without training sign-off"].filter(Boolean).join("; ")}</label>` : ""}`, {
      submitLabel: "Check out",
      onOpen: (form) => {
        wirePhotos(form);
        const sel = form.for_user, out = form.querySelector("#trw");
        if (sel && d.required_training.length) {
          const show = async () => {
            out.textContent = "";
            if (+sel.value === S.me.user.id) { if (d.my_missing.length) out.innerHTML = `<span style="color:var(--amber);font-weight:700">You're not signed off on ${esc(d.my_missing.join(", "))}.</span>`; return; }
            try { const r = await api(`/assets/${a.id}/training-check?user=${sel.value}`); if (r.missing.length) out.innerHTML = `<span style="color:var(--amber);font-weight:700">Not signed off on ${esc(r.missing.join(", "))}.${a.block_untrained ? " Tick the office override below to let them take it anyway." : " The office will get an email."}</span>`; } catch {}
          };
          sel.onchange = show; show();
        }
      },
      submit: async (f, form) => {
        if (a.needs_photos && !form._photos.photo.length) throw new Error("Take at least one photo of it before you head out.");
        const fd = new FormData();
        if (f.meter) fd.set("meter", f.meter);
        fd.set("job_no", f.job_no || ""); fd.set("note", f.note || ""); if (f.force) fd.set("force", "1"); if (f.for_user) fd.set("for_user", f.for_user);
        const checks = {}; form.querySelectorAll("[data-chk]").forEach((c) => (checks[c.dataset.chk] = c.checked)); fd.set("checks", JSON.stringify(checks));
        await addPhotos(fd, form, "photo");
        const r = await api(`/assets/${a.id}/checkout`, { method: "POST", raw: fd });
        const to = f.for_user && +f.for_user !== S.me.user.id ? people.find((p) => p.id === +f.for_user)?.name : null;
        beep(); toast(`${a.name} is checked out to ${to || "you"}${r.untrained && r.untrained.length ? " — the office was told about the missing training" : ""}`, 4000); reload();
      },
    });
  }
  function checkInSheet(d) {
    const a = d.asset, o = d.open;
    sheet(`Check in ${a.name}`, `
      ${a.meter_type !== "none" ? field(`${a.meter_type === "hours" ? "Hour meter" : "Odometer"} now`, inp("meter", "", `inputmode="decimal" required placeholder="Went out at ${esc(meterTxt(o && o.out_meter, a.meter_type))}"`)) + `<div class="mini" id="used"></div>` : ""}
      ${photoField("photo", "Photos of it now", "Recommended: any side that took a hit, and where you parked it.")}
      ${field("Any problems? (leave empty if none)", ta("problem", "", 'rows="2" placeholder="e.g. Check engine light came on, rear tire low"'))}
      <div id="pbox" class="hidden">${photoField("problem_photo", "Photo of the problem")}
        <label class="check"><input type="checkbox" name="down" value="1"> Unsafe — take it out of service until it's fixed</label></div>
      ${field("Note (optional)", ta("note", "", 'rows="2"'))}
      <label class="check hidden" id="bigbox"><input type="checkbox" name="confirm_big" value="1"> Yes, that's right</label>`, {
      submitLabel: "Check in",
      onOpen: (form) => {
        wirePhotos(form);
        form.problem.oninput = () => form.querySelector("#pbox").classList.toggle("hidden", !form.problem.value.trim());
        if (form.meter && o && o.out_meter !== null) form.meter.oninput = () => { const v = +form.meter.value; form.querySelector("#used").textContent = v >= o.out_meter ? `${Math.round(v - o.out_meter).toLocaleString()} ${unit(a.meter_type)} today` : ""; };
      },
      submit: async (f, form) => {
        const fd = new FormData();
        for (const k of ["meter", "problem", "note"]) if (f[k]) fd.set(k, f[k]);
        if (f.down) fd.set("down", "1"); if (f.confirm_big) fd.set("confirm_big", "1");
        await addPhotos(fd, form, "photo"); await addPhotos(fd, form, "problem_photo");
        try { await api(`/assets/${a.id}/checkin`, { method: "POST", raw: fd }); }
        catch (e) { if (e.status === 409) form.querySelector("#bigbox").classList.remove("hidden"); throw e; }
        beep(); toast(f.problem ? "Checked in — the office was told about the problem" : "Checked in. Thanks!");
        location.hash === "#/" ? reload() : (location.hash = "#/");
      },
    });
  }
  function meterSheet(d) {
    const a = d.asset;
    sheet(`Log ${a.meter_type === "hours" ? "hours" : "miles"}: ${a.name}`, `${field(`${a.meter_type === "hours" ? "Hour meter" : "Odometer"} reading`, inp("value", "", `inputmode="decimal" required placeholder="Last: ${esc(meterTxt(a.meter, a.meter_type))}"`))}
      ${mg() ? `<label class="check"><input type="checkbox" name="allow_lower" value="1"> It's lower on purpose (meter or engine replaced)</label>` : ""}`, {
      submit: async (f) => { await api(`/assets/${a.id}/meter`, { method: "POST", body: { value: f.value, allow_lower: !!f.allow_lower } }); toast("Saved"); reload(); },
    });
  }
  function problemSheet(d) {
    const a = d.asset;
    sheet(`Problem with ${a.name}`, `${field("What's wrong?", ta("text", "", 'rows="3" required'))}${photoField("photo", "Photos (optional)")}
      <label class="check"><input type="checkbox" name="down" value="1"> Unsafe — take it out of service until it's fixed</label>
      <p class="mini">The office gets an email right away.</p>`, {
      submitLabel: "Send to the office", onOpen: (form) => wirePhotos(form),
      submit: async (f, form) => { const fd = new FormData(); fd.set("text", f.text || ""); if (f.down) fd.set("down", "1"); await addPhotos(fd, form, "photo"); await api(`/assets/${a.id}/issues`, { method: "POST", raw: fd }); toast("Sent. Thanks for reporting it."); reload(); },
    });
  }

  /* ---------- office: equipment, service, schedules ---------- */
  async function assetSheet(a = null, pre = {}) {
    const x = { kind: "Truck", meter_type: "miles", needs_photos: 1, status: "Available", ...(a || {}), ...pre };
    const [people, items] = await Promise.all([api("/people").then((r) => r.people).catch(() => []), api("/training-items").then((r) => r.items).catch(() => [])]);
    let req = []; try { req = JSON.parse(x.required_training || "[]"); } catch {}
    sheet(a ? `Edit ${a.name}` : "Add equipment", `
      <div class="grid2">${field("VIN", `<div style="display:flex;gap:6px"><input class="i" name="vin" value="${esc(x.vin || "")}" autocapitalize="characters" maxlength="20" style="flex:1"><button type="button" class="btn ghost small" id="dec">Look up</button></div>`)}
        ${field("Type", `<select class="i" name="kind">${opts(S.me.kinds, x.kind)}</select>`)}</div>
      <div class="mini" id="vinmsg" style="margin-top:-4px"></div>
      <div class="grid2">${field("Name", inp("name", x.name, 'required placeholder="e.g. Pump truck 2, Kubota KX040"'))}${field("Unit #", inp("unit_no", x.unit_no))}</div>
      <div class="grid2">${field("Year", inp("year", x.year, 'inputmode="numeric"'))}${field("Make", inp("make", x.make))}</div>
      <div class="grid2">${field("Model", inp("model", x.model))}${field("Plate", inp("plate", x.plate, 'autocapitalize="characters"'))}</div>
      <div class="grid2">${field("Serial # (machines, tools)", inp("serial", x.serial))}${field("Tracks", `<select class="i" name="meter_type">${opts([{ value: "miles", label: "Miles (odometer)" }, { value: "hours", label: "Hours (hour meter)" }, { value: "none", label: "Nothing (trailer, tool)" }], x.meter_type)}</select>`)}</div>
      <div class="grid2">${field(a ? "Current reading" : "Reading now", inp("meter", a ? x.meter ?? "" : "", 'inputmode="decimal"'))}${field("Status", `<select class="i" name="status">${opts(S.me.statuses, x.status)}</select>`)}</div>
      <div class="grid2">${field("Usually driven by", `<select class="i" name="assigned_user_id">${opts(people, x.assigned_user_id, "— Anyone —")}</select>`)}${field("Kept at", inp("location", x.location, 'placeholder="Shop, yard…"'))}</div>
      <div class="grid2">${field("Registration / tag expires", inp("reg_expires", x.reg_expires, 'type="date"'))}${field("Insurance expires", inp("insurance_expires", x.insurance_expires, 'type="date"'))}</div>
      <div class="grid2">${field("DOT / annual inspection due", inp("inspection_expires", x.inspection_expires, 'type="date"'))}${field("Bought (date)", inp("purchase_date", x.purchase_date, 'type="date"'))}</div>
      <div class="grid2">${field("Price paid", inp("purchase_price", x.purchase_price, 'inputmode="decimal"'))}<div></div></div>
      ${field("Notes", ta("notes", x.notes, 'rows="2" placeholder="Tire size, oil type, filter part numbers…"'))}
      ${a ? "" : photoField("pic", "Picture of it (so it's easy to spot)", "One clear shot of the whole thing, with the unit # showing if it has one.")}
      ${items.length ? `<label class="f">Training needed to use it</label><div style="max-height:180px;overflow:auto;border:1px solid var(--line);border-radius:12px;padding:4px 12px">${items.map((t) => `<label class="check" style="margin:4px 0"><input type="checkbox" name="rt" value="${t.id}" ${req.includes(t.id) ? "checked" : ""}> ${esc(t.name)} <span class="mini" style="display:inline">${esc(t.category || "")}</span></label>`).join("")}</div>
        <label class="check"><input type="checkbox" name="block_untrained" value="1" ${x.block_untrained ? "checked" : ""}> Don't let anyone check it out until they're signed off (otherwise they can, and the office is emailed)</label>
        <p class="mini">Edit the list in Staff → Training list.</p>` : ""}
      <label class="check"><input type="checkbox" name="needs_photos" value="1" ${x.needs_photos ? "checked" : ""}> Require photos when it's checked out</label>
      ${a ? `<label class="check"><input type="checkbox" name="retire" value="1" ${a.active ? "" : "checked"}> Retired / sold (hide it)</label>` : `<label class="check"><input type="checkbox" name="starter" value="1" checked> Add common maintenance schedules (you can change them)</label>`}`, {
      submitLabel: a ? "Save" : "Add",
      onOpen: (form) => {
        wirePhotos(form);
        const as = form.assigned_user_id, warn = document.createElement("div");
        warn.className = "mini"; as.parentNode.appendChild(warn);
        as.onchange = async () => {
          warn.textContent = "";
          const ids = [...form.querySelectorAll("input[name=rt]:checked")].map((c) => +c.value);
          if (!as.value || !ids.length || !a) return;
          try { const r = await api(`/assets/${a.id}/training-check?user=${as.value}&items=${ids.join(",")}`); if (r.missing.length) warn.innerHTML = `<span style="color:var(--amber);font-weight:700">Not signed off on ${esc(r.missing.join(", "))}</span>`; } catch {}
        };
        const msg = form.querySelector("#vinmsg");
        const decode = async () => {
          const v = form.vin.value.trim().toUpperCase().replace(/^I(?=[A-HJ-NPR-Z0-9]{17}$)/, "");
          form.vin.value = v;
          if (v.length !== 17) { msg.textContent = "A VIN has 17 characters."; return; }
          msg.textContent = "Looking up…";
          try {
            const r = await api(`/vin/${v}`);
            if (r.year && !form.year.value) form.year.value = r.year;
            if (r.make && !form.make.value) form.make.value = r.make;
            if (r.model && !form.model.value) form.model.value = r.model;
            if (r.kind && !a) form.kind.value = r.kind;
            if (!form.name.value && (r.make || r.model)) form.name.value = [r.year, r.make, r.model].filter(Boolean).join(" ");
            msg.textContent = [r.year, r.make, r.model, r.trim, r.engine, r.gvwr].filter(Boolean).join(" · ") || r.error || "No details found for that VIN.";
          } catch (e) { msg.textContent = e.message; }
        };
        form.querySelector("#dec").onclick = decode;
        if (pre.vin && !a) decode();
        form.kind.onchange = () => { if (!a) form.meter_type.value = form.kind.value === "Heavy equipment" ? "hours" : /Trailer|tool/.test(form.kind.value) ? "none" : "miles"; };
      },
      submit: async (f, form) => {
        const body = { ...f, needs_photos: !!f.needs_photos, block_untrained: !!f.block_untrained, required_training: [...form.querySelectorAll("input[name=rt]:checked")].map((c) => +c.value) };
        delete body.rt;
        if (a) { body.active = !f.retire; delete body.retire; if (String(f.meter) === String(a.meter ?? "")) delete body.meter; await api(`/assets/${a.id}`, { method: "PATCH", body }); toast("Saved"); reload(); }
        else {
          body.starter_schedules = !!f.starter;
          const r = await api("/assets", { method: "POST", body });
          if (form._photos.pic.length) { const fd = new FormData(); fd.set("kind", "photo"); fd.set("main", "1"); await addPhotos(fd, form, "pic", "file"); await api(`/assets/${r.id}/files`, { method: "POST", raw: fd }).catch((e) => toast(e.message)); }
          toast("Added"); location.hash = `#/a/${r.id}`;
        }
      },
    });
  }
  function serviceSheet(d, pre = {}) {
    const a = d.asset;
    const open = d.issues.filter((i) => i.status === "Open");
    sheet(`Record service: ${a.name}`, `
      <div class="grid2">${field("Date", inp("date", today(), 'type="date" required'))}${a.meter_type !== "none" ? field(a.meter_type === "hours" ? "Hours at service" : "Miles at service", inp("meter", a.meter ?? "", 'inputmode="decimal"')) : "<div></div>"}</div>
      <div class="grid2">${field("What was done", inp("title", pre.title || "", 'required placeholder="e.g. Oil & filter change"'))}${field("Type", `<select class="i" name="kind">${opts(S.me.service_kinds, "Scheduled maintenance")}</select>`)}</div>
      ${d.schedules.length ? `<label class="f">This takes care of</label>${d.schedules.map((s) => `<label class="check" style="margin:2px 0"><input type="checkbox" name="sch" value="${s.id}" ${pre.schedule_id === s.id ? "checked" : ""}> ${esc(s.name)} ${s.status === "overdue" ? `<span class="pill bad">overdue</span>` : s.status === "soon" ? `<span class="pill warn">due soon</span>` : ""}</label>`).join("")}` : ""}
      ${open.length ? `<label class="f">Problems fixed</label>${open.map((i) => `<label class="check" style="margin:2px 0"><input type="checkbox" name="iss" value="${i.id}"> ${esc(i.text)}</label>`).join("")}` : ""}
      ${field("Details", ta("details", "", 'rows="2"'))}${field("Parts used", ta("parts", "", 'rows="2" placeholder="Part #s, oil type and quantity"'))}
      <div class="grid2">${field("Shop / vendor", inp("vendor", "", 'placeholder="In-house, or the shop name"'))}${field("Cost", inp("cost", "", 'inputmode="decimal"'))}</div>
      ${field("Done by", inp("done_by", S.me.user.name))}
      ${field("Receipts / photos", `<input class="i" type="file" name="file" multiple accept="image/*,application/pdf">`)}
      ${a.status !== "Available" ? `<label class="check"><input type="checkbox" name="available" value="1" checked> Back in service (mark Available)</label>` : ""}`, {
      submitLabel: "Save service",
      submit: async (f, form) => {
        const fd = new FormData();
        for (const k of ["date", "meter", "title", "kind", "details", "parts", "vendor", "cost", "done_by"]) if (f[k] !== undefined) fd.set(k, f[k]);
        fd.set("schedule_ids", [...form.querySelectorAll("input[name=sch]:checked")].map((x) => x.value).join(","));
        fd.set("issue_ids", [...form.querySelectorAll("input[name=iss]:checked")].map((x) => x.value).join(","));
        if (f.available) fd.set("available", "1");
        for (const file of form.file.files) fd.append("file", await shrink(file));
        await api(`/assets/${a.id}/service`, { method: "POST", raw: fd }); toast("Service saved"); reload();
      },
    });
  }
  function editServiceSheet(d, s) {
    const a = d.asset;
    sheet("Edit service", `<div class="grid2">${field("Date", inp("date", s.date, 'type="date"'))}${field("Reading", inp("meter", s.meter ?? "", 'inputmode="decimal"'))}</div>
      <div class="grid2">${field("What was done", inp("title", s.title, "required"))}${field("Type", `<select class="i" name="kind">${opts(S.me.service_kinds, s.kind)}</select>`)}</div>
      ${field("Details", ta("details", s.details, 'rows="2"'))}${field("Parts used", ta("parts", s.parts, 'rows="2"'))}
      <div class="grid2">${field("Shop / vendor", inp("vendor", s.vendor))}${field("Cost", inp("cost", s.cost ?? "", 'inputmode="decimal"'))}</div>${field("Done by", inp("done_by", s.done_by))}`, {
      foot: `<button type="button" class="btn danger" id="del" style="margin-right:auto">Delete</button><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save</button>`,
      onOpen: (form, close) => { form.querySelector("#del").onclick = async () => { if (!confirm("Delete this service record?")) return; await api(`/service/${s.id}`, { method: "DELETE" }); close(); reload(); }; },
      submit: async (f) => { await api(`/service/${s.id}`, { method: "PATCH", body: f }); reload(); },
    });
    void a;
  }
  function scheduleSheet(d, s = null) {
    const a = d.asset, u = a.meter_type === "hours" ? "hours" : "miles";
    sheet(s ? `Edit: ${s.name}` : "Maintenance schedule", `${field("What", inp("name", s && s.name, 'required placeholder="e.g. Oil & filter"'))}
      <div class="grid2">${a.meter_type !== "none" ? field(`Every how many ${u}`, inp("every_meter", s && s.every_meter, 'inputmode="decimal"')) : "<div></div>"}${field("…or every how many months", inp("every_months", s && s.every_months, 'inputmode="numeric"'))}</div>
      <p class="mini">Whichever comes first.</p>
      <div class="grid2">${field("Last done (date)", inp("last_date", s && s.last_date, 'type="date"'))}${a.meter_type !== "none" ? field(`Last done at (${u})`, inp("last_meter", s && s.last_meter, 'inputmode="decimal"')) : "<div></div>"}</div>
      ${field("Notes", inp("notes", s && s.notes, 'placeholder="Filter part #, oil type…"'))}`, {
      foot: `${s ? `<button type="button" class="btn danger" id="del" style="margin-right:auto">Remove</button>` : ""}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save</button>`,
      onOpen: (form, close) => { const del = form.querySelector("#del"); if (del) del.onclick = async () => { await api(`/schedules/${s.id}`, { method: "DELETE" }); close(); reload(); }; },
      submit: async (f) => { await api(s ? `/schedules/${s.id}` : `/assets/${a.id}/schedules`, { method: s ? "PATCH" : "POST", body: f }); reload(); },
    });
  }
  function pictureSheet(a) {
    sheet(a.photo_id ? "Change the picture" : "Add a picture", `${photoField("pic", "Picture of it", "One clear shot of the whole thing, with the unit # showing if it has one.")}`, {
      submitLabel: "Save picture", onOpen: (form) => { wirePhotos(form); form.querySelector("[data-pbtn]").click(); },
      submit: async (f, form) => {
        if (!form._photos.pic.length) throw new Error("Take or pick a photo first.");
        const fd = new FormData(); fd.set("kind", "photo"); fd.set("main", "1"); await addPhotos(fd, form, "pic", "file");
        await api(`/assets/${a.id}/files`, { method: "POST", raw: fd }); toast("Picture saved"); reload();
      },
    });
  }
  function filesSheet(a) {
    sheet(`Add to ${a.name}`, `${field("What is it", `<select class="i" name="kind"><option value="photo">Photo of the equipment</option><option value="doc">Paperwork (registration, title, manual…)</option></select>`)}
      ${field("Files", `<input class="i" type="file" name="file" multiple required accept="image/*,application/pdf">`)}
      <label class="check"><input type="checkbox" name="main" value="1" checked> Use the first photo as its picture</label>`, {
      submitLabel: "Upload",
      submit: async (f, form) => { const fd = new FormData(); fd.set("kind", f.kind); if (f.main) fd.set("main", "1"); for (const file of form.file.files) fd.append("file", await shrink(file)); await api(`/assets/${a.id}/files`, { method: "POST", raw: fd }); reload(); },
    });
  }
  function fixSheet(id, a) {
    sheet("Mark the problem fixed", `${field("What was done (optional)", ta("fix_note", "", 'rows="2"'))}
      ${a.status !== "Available" ? `<label class="check"><input type="checkbox" name="available" value="1" checked> Back in service (mark Available)</label>` : ""}
      <p class="mini">For a repair with parts or cost, use “Record service” instead and tick this problem there.</p>`, {
      submitLabel: "Mark fixed", submit: async (f) => { await api(`/issues/${id}`, { method: "PATCH", body: { status: "Fixed", fix_note: f.fix_note, available: !!f.available } }); reload(); },
    });
  }

  /* ---------- office pages ---------- */
  // Which one it is: two trucks can share a name, so add the unit # or the end of the VIN.
  const whichOne = (x) => (x.unit_no ? "#" + x.unit_no : x.vin ? "VIN …" + String(x.vin).slice(-5) : "");
  const todoHead = (x, name) => `<a href="#/a/${x.asset_id || x.id}" style="display:flex;gap:10px;align-items:center;text-decoration:none;color:inherit;margin-bottom:4px">${thumb(x)}<div class="sp"><b style="font-size:1.05rem">${esc(name)}</b><div class="mini">${esc(whichOne(x))}</div></div></a>`;
  const byAsset = (list) => { const m = new Map(); for (const x of list) { if (!m.has(x.asset_id)) m.set(x.asset_id, []); m.get(x.asset_id).push(x); } return [...m.values()]; };
  async function duePage() {
    $app.innerHTML = shell("due", loading());
    const { due } = await api("/due");
    const now = due.filter((x) => x.status === "overdue"), soon = due.filter((x) => x.status === "soon"), unk = due.filter((x) => x.status === "unknown");
    const why = (x) => [x.oil !== undefined && x.oil !== null ? `Oil life ${x.oil}%` : "",
      x.left_meter !== null && x.left_meter !== undefined ? (x.left_meter <= 0 ? `${Math.round(-x.left_meter).toLocaleString()} ${unit(x.meter_type)} overdue` : `${Math.round(x.left_meter).toLocaleString()} ${unit(x.meter_type)} to go`) : "",
      x.next_date ? (x.left_days < 0 ? `${-x.left_days} days overdue (${fmtDate(x.next_date)})` : `due ${fmtDate(x.next_date)}`) : ""].filter(Boolean).join(" · ");
    const row = (x) => `<div class="rowi"><div class="sp"><b>${esc(x.name)}</b>${why(x) ? `<div class="mini">${esc(why(x))}</div>` : ""}<div style="margin-top:3px">${esc(x.todo)}</div></div>
      <div class="acts">${x.paper ? `<a class="btn ghost small" href="#/a/${x.asset_id}">Open</a>` : `<button class="btn primary small" data-done="${due.indexOf(x)}">Record it done</button>`}</div></div>`;
    const cards = (list, cls, tag) => byAsset(list).map((g) => `<div class="card">${todoHead(g[0], g[0].asset)}<span class="pill ${cls}">${tag}</span>${g.map(row).join("")}</div>`).join("");
    const main = $app.querySelector("main");
    main.innerHTML = `<div class="pagehead"><h1>Service due</h1></div>
      <h2 style="font-size:1.1rem;margin:4px 0 8px">Do now <span class="count">${now.length}</span></h2>${cards(now, "bad", "Overdue") || `<div class="card"><p class="mini">Nothing overdue.</p></div>`}
      <h2 style="font-size:1.1rem;margin:16px 0 8px">Coming up <span class="count">${soon.length}</span></h2>${cards(soon, "warn", "Due soon") || `<div class="card"><p class="mini">Nothing coming up.</p></div>`}
      ${unk.length ? `<h2 style="font-size:1.1rem;margin:16px 0 8px">Missing info <span class="count">${unk.length}</span></h2><p class="mini" style="margin-top:0">The app can't tell if these are due until you fill these in.</p>
        ${byAsset(unk).map((g) => `<div class="card">${todoHead(g[0], g[0].asset)}${g.map((x) => `<div class="rowi"><div class="sp"><b>${esc(x.name)}</b><div class="mini">${esc([x.every_meter && `every ${Math.round(x.every_meter).toLocaleString()} ${unit(x.meter_type)}`, x.every_months && `every ${x.every_months} months`].filter(Boolean).join(" or "))}${x.needs_meter ? ` · last done ${esc([x.last_date && fmtDate(x.last_date), meterTxt(x.last_meter, x.meter_type)].filter(Boolean).join(" at "))}` : ""}</div></div>
          <div class="acts">${x.needs_meter ? `<button class="btn ghost small" data-miles="${x.asset_id}">Enter current ${x.meter_type === "hours" ? "hours" : "miles"}</button>` : `<button class="btn ghost small" data-when="${due.indexOf(x)}">Enter last done</button>`}</div></div>`).join("")}</div>`).join("")}` : ""}`;
    main.querySelectorAll("[data-done]").forEach((b) => b.onclick = async () => { const x = due[+b.dataset.done]; serviceSheet(await api(`/assets/${x.asset_id}`), { title: x.name, schedule_id: x.schedule_id }); });
    main.querySelectorAll("[data-miles]").forEach((b) => b.onclick = async () => meterSheet(await api(`/assets/${b.dataset.miles}`)));
    main.querySelectorAll("[data-when]").forEach((b) => b.onclick = () => { const x = due[+b.dataset.when]; scheduleSheet({ asset: { id: x.asset_id, meter_type: x.meter_type } }, { ...x, id: x.schedule_id }); });
  }
  async function problemsPage() {
    $app.innerHTML = shell("problems", loading());
    const { issues, tires, batteries, down } = await api("/issues");
    const main = $app.querySelector("main"), total = issues.length + tires.length + batteries.length;
    const downOnly = down.filter((a) => !issues.some((i) => i.asset_id === a.id));
    main.innerHTML = `<div class="pagehead"><h1>Problems</h1></div>
      ${tires.map((a) => `<div class="card">${todoHead(a, a.name)}<span class="pill ${a.very ? "bad" : "warn"}">${a.very ? "Very low tire" : "Low tires"}</span>
        ${a.tires.map((t) => `<div class="rowi"><div class="sp"><b>${esc(t.wheel)} tire</b><div class="mini">${t.psi} psi now, should be ${t.want}</div></div><div class="acts">${t.add ? `<b${t.status === "very low" ? ` style="color:var(--red)"` : ""}>Add ${t.add} psi</b>` : ""}</div></div>`).join("")}
        <p style="margin:8px 0 0"><b style="display:inline">What to do:</b> ${esc(a.todo)}</p>
        ${a.before ? `<div class="err" style="margin-top:8px">“${esc(a.before.text)}” was reported on this one ${esc(fmtDT(a.before.reported_at))} and marked fixed. Check that the repair held.</div>` : ""}
        <p class="mini" style="margin:8px 0 0">This clears by itself when the truck reports good pressure.</p></div>`).join("")}
      ${batteries.map((a) => `<div class="card">${todoHead(a, a.name)}<span class="pill ${a.very ? "bad" : "warn"}">${a.very ? "Very low battery" : "Low battery"}</span>
        <div class="rowi"><div class="sp"><b>Battery ${a.volts} volts</b><div class="mini">Should be 12.4 or more${a.at ? ` · read ${esc(fmtDT(a.at))}` : ""}</div></div></div>
        <p style="margin:8px 0 0"><b style="display:inline">What to do:</b> ${esc(a.todo)}</p>
        <p class="mini" style="margin:8px 0 0">This clears by itself when the truck reports good voltage.</p></div>`).join("")}
      ${byAsset(issues).map((g) => `<div class="card">${todoHead(g[0], g[0].name)}${g[0].asset_status !== "Available" ? `<span class="pill bad">${esc(g[0].asset_status)}</span>` : ""}
        ${g.map((i) => `<div class="rowi"><div class="sp"><b>${esc(i.text)}</b><div class="mini">Reported by ${esc(i.reported_by || "someone")} · ${esc(fmtDT(i.reported_at))}</div>${i.severity === "Unsafe" ? `<div style="margin-top:3px">Unsafe: don't use it until this is fixed.</div>` : ""}</div>
          <div class="acts">${i.severity === "Unsafe" ? `<span class="pill bad">Unsafe</span>` : ""}<button class="btn primary small" data-fixp="${i.id}">Mark fixed</button></div></div>`).join("")}</div>`).join("")}
      ${downOnly.map((a) => `<div class="card">${todoHead(a, a.name)}<span class="pill bad">${esc(a.status)}</span><p style="margin:8px 0 0"><b style="display:inline">What to do:</b> Finish the repair, then record the service and mark it back in service. If it's already good to go, change its status under Edit.</p></div>`).join("")}
      ${total + downOnly.length ? "" : `<div class="card"><p>No problems right now.</p></div>`}`;
    main.querySelectorAll("[data-fixp]").forEach((b) => b.onclick = () => { const i = issues.find((x) => x.id === +b.dataset.fixp); fixSheet(i.id, { id: i.asset_id, name: i.name, status: i.asset_status }); });
  }
  async function logPage() {
    $app.innerHTML = shell("log", loading());
    const from = sessionStorage.getItem("flFrom") || new Date(Date.now() - 13 * 864e5).toLocaleDateString("en-CA"), to = sessionStorage.getItem("flTo") || today();
    const who = sessionStorage.getItem("flWho") || "";
    const [{ checkouts }, people] = await Promise.all([api(`/checkouts?from=${from}&to=${to}${who ? "&user=" + who : ""}`), mg() ? api("/people").then((r) => r.people) : Promise.resolve([])]);
    const main = $app.querySelector("main");
    const open = checkouts.filter((c) => !c.in_at);
    main.innerHTML = `<div class="pagehead"><h1>${mg() ? "Who used what" : "My history"}</h1></div>
      <div class="filters"><input class="i" type="date" id="f1" value="${esc(from)}"><input class="i" type="date" id="f2" value="${esc(to)}">${mg() ? `<select class="i" id="fw">${opts(people, who, "Everyone")}</select>` : ""}</div>
      ${mg() && open.length ? `<div class="card"><h3>Out right now <span class="count">${open.length}</span></h3>${open.map(coRow).join("")}</div>` : ""}
      <div class="card"><h3>${esc(fmtDate(from))} – ${esc(fmtDate(to))} <span class="count">${checkouts.length}</span></h3>${checkouts.length ? checkouts.map(coRow).join("") : `<p class="mini">Nothing in these dates.</p>`}</div>`;
    const go = () => { sessionStorage.setItem("flFrom", main.querySelector("#f1").value); sessionStorage.setItem("flTo", main.querySelector("#f2").value); if (main.querySelector("#fw")) sessionStorage.setItem("flWho", main.querySelector("#fw").value); logPage(); };
    main.querySelectorAll("#f1,#f2,#fw").forEach((x) => (x.onchange = go));
  }
  const coRow = (c) => `<a class="rowi" href="#/co/${c.id}" style="text-decoration:none;color:inherit"><div class="sp"><b>${esc(c.name)} · ${esc(c.user_name)}</b>
    <div class="mini">${esc(fmtDT(c.out_at))} → ${c.in_at ? esc(fmtDT(c.in_at)) : "still out"}${c.meter_type !== "none" && c.in_meter !== null && c.out_meter !== null ? ` · ${Math.round(c.in_meter - c.out_meter).toLocaleString()} ${unit(c.meter_type)}` : ""}${c.job_no ? " · job #" + esc(c.job_no) : ""}${c.photos ? ` · ${c.photos} photo${c.photos > 1 ? "s" : ""}` : ""}</div>
    ${c.problem ? `<div class="mini" style="color:var(--red)">${esc(c.problem)}</div>` : ""}</div><div class="acts">${!c.in_at ? `<span class="pill info">Out</span>` : ""}</div></a>`;
  async function checkoutPage(id) {
    $app.innerHTML = shell("log", loading());
    const { checkout: c, files } = await api(`/checkouts/${id}`);
    const g = (k) => files.filter((f) => f.kind === k);
    const gal = (l) => l.length ? `<div class="gal">${l.map((f) => `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener" style="background-image:url(${fileUrl(f.id)})"></a>`).join("")}</div>` : `<p class="mini">No photos.</p>`;
    let checks = null; try { checks = JSON.parse(c.out_checks || "null"); } catch {}
    $app.querySelector("main").innerHTML = `<a class="back" href="#/a/${c.asset_id}">${I.left} ${esc(c.name)}</a><div class="pagehead"><h1>${esc(c.name)} · ${esc(c.user_name)}</h1></div>
      <div class="two"><div class="card"><h3>Checked out</h3><div class="kv"><span>When</span><b>${esc(fmtDT(c.out_at))}</b>${c.out_meter !== null ? `<span>Reading</span><b>${esc(meterTxt(c.out_meter, c.meter_type))}</b>` : ""}${c.job_no ? `<span>Job #</span><b>${esc(c.job_no)}</b>` : ""}</div>
        ${checks ? `<div class="mini">${Object.entries(checks).map(([k, v]) => `${v ? "✓" : "✗"} ${esc(k)}`).join(" · ")}</div>` : ""}${c.out_note ? `<div class="statement pre">${esc(c.out_note)}</div>` : ""}${gal(g("out"))}</div>
      <div class="card"><h3>Checked in</h3>${c.in_at ? `<div class="kv"><span>When</span><b>${esc(fmtDT(c.in_at))}</b>${c.in_meter !== null ? `<span>Reading</span><b>${esc(meterTxt(c.in_meter, c.meter_type))}</b><span>Used</span><b>${Math.round(c.in_meter - (c.out_meter || 0)).toLocaleString()} ${unit(c.meter_type)}</b>` : ""}${c.in_by && c.in_by !== c.user_name ? `<span>By</span><b>${esc(c.in_by)}</b>` : ""}</div>
        ${c.problem ? `<div class="err">Problem: ${esc(c.problem)}</div>` : ""}${c.in_note ? `<div class="statement pre">${esc(c.in_note)}</div>` : ""}${gal(g("in"))}` : `<p>Still out.</p>`}</div></div>`;
  }
  async function tagsPage(only) {
    $app.innerHTML = shell("tags", loading());
    const { assets } = await api("/assets");
    const pick = new Set(only ? [+only] : assets.map((a) => a.id));
    const main = $app.querySelector("main");
    const qr = (t) => { const q = window.qrcode(0, "M"); q.addData(t); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); };
    const draw = () => {
      main.querySelector("#labels").innerHTML = assets.filter((a) => pick.has(a.id)).map((a) => `<div class="label">${qr(`${location.origin}/fleet/#/a/${a.tag}`)}<div><b>${esc(a.name)}</b><small>${esc([a.unit_no && "Unit #" + a.unit_no, a.tag].filter(Boolean).join(" · "))}</small><small>Septic Specialists · scan to check out</small></div></div>`).join("");
    };
    main.innerHTML = `<div class="pagehead noprint"><h1>Print QR tags</h1><div class="grow"></div><button class="btn primary small" onclick="print()">Print</button></div>
      <p class="mini noprint" style="margin-top:-6px">Print on weatherproof label stock and stick one inside each cab or on each machine. Scanning it with the Fleet scanner — or just the phone's camera — opens that piece of equipment.</p>
      <div class="card noprint" style="margin-bottom:12px"><div class="checks">${assets.map((a) => `<label class="check" style="margin:0"><input type="checkbox" data-t="${a.id}" ${pick.has(a.id) ? "checked" : ""}> ${esc(a.name)}</label>`).join("")}</div></div>
      <div class="labels" id="labels"></div>`;
    main.querySelectorAll("[data-t]").forEach((c) => (c.onchange = () => { c.checked ? pick.add(+c.dataset.t) : pick.delete(+c.dataset.t); draw(); }));
    draw();
  }

  /* ---------- live map ---------- */
  let mapTimer = null;
  async function mapPage(focusId) {
    $app.innerHTML = shell("map", loading());
    const main = $app.querySelector("main");
    main.innerHTML = `<div class="pagehead"><h1>Map</h1><div class="grow"></div>${mg() ? `<a class="btn ghost small" href="#/gps">${I.pin} GPS trackers</a>` : ""}</div>
      <div id="alertbox"></div>
      <div class="two twomap"><div class="card" style="padding:0;overflow:hidden"><div id="lmap" style="height:min(70vh,640px)"></div></div>
      <div><div class="card"><h3>Vehicles <span class="count" id="vc"></span></h3><div id="vlist">${loading()}</div><p class="mini" id="upd" style="margin:8px 0 0"></p></div></div></div>`;
    let map, vLayer, aLayer, tLayer, first = true;
    try { await window.SSMap.load(); } catch (e) { main.querySelector("#lmap").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    map = window.SSMap.create(main.querySelector("#lmap"));
    vLayer = window.L.layerGroup().addTo(map); aLayer = window.L.layerGroup().addTo(map); tLayer = window.L.layerGroup().addTo(map);
    const showTrail = async (id) => {
      const a = (await api(`/assets/${id}/track`)).points;
      const b = window.SSMap.trail(tLayer, a);
      if (b) map.fitBounds(b, { padding: [40, 40] }); else toast("No trail for today yet.");
    };
    map.on("popupopen", (e) => { const t = e.popup.getElement().querySelector("[data-trail]"); if (t) t.onclick = () => showTrail(+t.dataset.trail); });
    const ack = (a) => sheet(`Reply to ${a.user_name}`, `${field("Message (texted to them if texting is set up)", inp("ack_note", "", 'placeholder="e.g. Heath is on the way, about 20 minutes"'))}`, {
      submitLabel: "Send", submit: async (f) => { await api(`/alerts/${a.id}`, { method: "PATCH", body: { status: "Acknowledged", ack_note: f.ack_note } }); toast("Sent"); tick(); } });
    const resolve = (a) => sheet("Mark resolved", `${field("What happened (optional)", inp("resolve_note", "", 'placeholder="Towed to the shop, tire changed…"'))}`, {
      submitLabel: "Resolved", submit: async (f) => { await api(`/alerts/${a.id}`, { method: "PATCH", body: { status: "Resolved", resolve_note: f.resolve_note } }); toast("Resolved"); tick(); } });
    const tick = async () => {
      if (!document.body.contains(main) || location.hash.indexOf("#/map") !== 0) { clearInterval(mapTimer); return; }
      let d; try { d = await api("/map"); } catch (e) { main.querySelector("#upd").textContent = e.message; return; }
      window.SSMap.vehicles(vLayer, d.vehicles);
      window.SSMap.alerts(aLayer, d.alerts, { onAck: ack, onResolve: resolve });
      main.querySelector("#alertbox").innerHTML = d.alerts.map((a) => `<div class="err" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        <div style="flex:1;min-width:200px"><b style="display:inline">${esc(a.user_name)} needs help — ${esc(a.kind)}</b>${a.asset_name ? " · " + esc(a.asset_name) : ""} · ${esc(fmtDT(a.at))}${a.note ? `<br>“${esc(a.note)}”` : ""}
          ${a.lat === null ? "<br>No location shared." : ""}${a.status === "Acknowledged" ? `<br>${esc(a.ack_by)}: ${esc(a.ack_note || "on it")}` : ""}</div>
        ${a.phone ? `<a class="btn small ghost" href="tel:${esc(a.phone)}">Call</a>` : ""}${a.lat !== null ? `<button class="btn small ghost" data-go="${a.id}">Show</button>` : ""}
        ${a.status === "Open" ? `<button class="btn small" style="background:#C62828;color:#fff" data-ak="${a.id}">On it</button>` : ""}<button class="btn small ghost" data-rs="${a.id}">Resolved</button></div>`).join("");
      main.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => { const a = d.alerts.find((x) => x.id === +b.dataset.go); map.setView([a.lat, a.lng], 15); });
      main.querySelectorAll("[data-ak]").forEach((b) => b.onclick = () => ack(d.alerts.find((x) => x.id === +b.dataset.ak)));
      main.querySelectorAll("[data-rs]").forEach((b) => b.onclick = () => resolve(d.alerts.find((x) => x.id === +b.dataset.rs)));
      main.querySelector("#vc").textContent = d.vehicles.length;
      main.querySelector("#vlist").innerHTML = d.vehicles.length ? d.vehicles.map((v) => `<div class="rowi" style="cursor:pointer" data-v="${v.id}"><i style="width:12px;height:12px;border-radius:50%;margin-top:5px;background:${window.SSMap.STATE[v.state][0]}"></i><div class="sp"><b>${esc(v.name)}</b>
        <div class="mini">${esc(window.SSMap.STATE[v.state][1])}${v.state === "moving" ? ` · ${Math.round(v.speed)} mph` : ""} · ${v.age_min < 1 ? "now" : v.age_min < 60 ? v.age_min + " min ago" : Math.round(v.age_min / 60) + " hr ago"}${v.driver ? " · " + esc(v.driver) : ""}</div></div></div>`).join("")
        : `<p class="mini">No trackers reporting yet.${mg() ? ` <a href="#/gps">Link your GPS devices</a>.` : ""}${d.unlinked ? ` ${d.unlinked} device${d.unlinked > 1 ? "s are" : " is"} waiting to be linked.` : ""}</p>`;
      main.querySelectorAll("[data-v]").forEach((r) => r.onclick = () => { const v = d.vehicles.find((x) => x.id === +r.dataset.v); map.setView([v.lat, v.lng], 15); });
      main.querySelector("#upd").textContent = `Updates every 15 seconds · last ${new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
      if (first) {
        first = false;
        const f = focusId && d.vehicles.find((v) => v.id === focusId);
        if (f) { map.setView([f.lat, f.lng], 15); showTrail(f.id); }
        else window.SSMap.fit(map, [...d.vehicles.map((v) => [v.lat, v.lng]), ...d.alerts.filter((a) => a.lat !== null).map((a) => [a.lat, a.lng])]);
      }
    };
    clearInterval(mapTimer); await tick(); mapTimer = setInterval(tick, 15000);
  }
  async function gpsPage() {
    $app.innerHTML = shell("map", loading());
    const [g, { assets }, fp] = await Promise.all([api("/gps/setup"), api("/assets"), api("/fordpro").catch(() => null)]);
    const main = $app.querySelector("main");
    const aopts = (sel) => opts(assets.map((a) => ({ value: a.id, label: a.name + (a.unit_no ? " #" + a.unit_no : "") })), sel, "— Not linked —");
    main.innerHTML = `<a class="back" href="#/map">${I.left} Map</a><div class="pagehead"><h1>GPS trackers</h1></div>
      <div class="two"><div>
        <div class="card"><h3>Devices <button class="act btn primary small" id="addd">${I.plus} Add a device</button></h3>
          ${g.devices.length ? g.devices.map((d) => `<div class="rowi"><div class="sp"><b>${esc(d.name || d.device_id)}</b><div class="mini">ID ${esc(d.device_id)} · ${d.last_at ? "last report " + esc(fmtDT(d.last_at)) : "no reports yet"}${d.active ? "" : " · paused"}</div></div>
            <div class="acts" style="min-width:220px"><select class="i" data-link="${d.id}" style="min-height:38px">${aopts(d.asset_id)}</select><button class="btn ghost small" data-del="${d.id}">Remove</button></div></div>`).join("")
            : `<p class="mini">No devices yet. Once a tracker reports to the address on the right it shows up here to link to a truck — or add it by its ID first.</p>`}
          ${g.devices.some((d) => !d.asset_id) ? `<div class="note-info">Pick a vehicle for each device so it shows on the map.</div>` : ""}</div>
        ${fp ? fordCard(fp, assets) : ""}
      </div><div>
        <div class="card"><h3>Connect a tracker</h3>
          <p class="mini" style="margin-top:0">Point any tracker that can send to a web address (the OsmAnd / Traccar protocol) here. Each device uses its own ID (usually its IMEI).</p>
          <label class="f">Server address</label><div style="display:flex;gap:6px"><input class="i" readonly value="${esc(g.url)}" id="gurl"><button class="btn ghost small" id="cp">Copy</button></div>
          <p class="mini"><b style="display:inline">Phone in the truck (free):</b> install <b style="display:inline">Traccar Client</b> (iPhone or Android), set its server URL to the address above, set the device identifier to something like <i>pumptruck2</i>, frequency 30 seconds, and turn on the service. Then link the ID here.</p>
          <p class="mini"><b style="display:inline">Plug-in / hard-wired trackers</b> (OBD or 12-volt units like Teltonika, Queclink, Concox): most speak their own protocol, so they go through a free Traccar server, which forwards positions to the address above. Already paying for Samsara, Bouncie, Motive or similar? Tell Claude which one — it can pull positions from their system instead.</p>
          <p class="mini">Keep this address private: anything sent to it shows on your map.${S.me.admin ? ` <button class="btn ghost small" id="rot">Make a new address</button>` : ""}</p></div>
      </div></div>`;
    if (fp) fordWire(main, fp);
    main.querySelector("#cp").onclick = () => { navigator.clipboard && navigator.clipboard.writeText(g.url); toast("Copied"); };
    main.querySelectorAll("[data-link]").forEach((s) => s.onchange = async () => { await api(`/gps/devices/${s.dataset.link}`, { method: "PATCH", body: { asset_id: s.value || null } }); toast("Linked"); });
    main.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { if (!confirm("Remove this device and its history?")) return; await api(`/gps/devices/${b.dataset.del}`, { method: "DELETE" }); gpsPage(); });
    const rot = main.querySelector("#rot");
    if (rot) rot.onclick = async () => { if (!confirm("Make a new address? Every tracker will have to be updated to the new one.")) return; await api("/gps/rotate", { method: "POST" }); gpsPage(); };
    main.querySelector("#addd").onclick = () => sheet("Add a GPS device", `${field("Device ID (IMEI, or the identifier in the tracker app)", inp("device_id", "", "required"))}${field("Name (optional)", inp("name", "", 'placeholder="e.g. Pump truck 2 tracker"'))}${field("Vehicle / equipment", `<select class="i" name="asset_id">${aopts("")}</select>`)}`, {
      submitLabel: "Add", submit: async (f) => { await api("/gps/devices", { method: "POST", body: f }); gpsPage(); } });
  }

  /* ---------- Ford Pro Telematics: Ford trucks on the map with no extra hardware ---------- */
  function fordCard(fp, assets) {
    const L = fp.last, ago = L && L.at ? fmtDT(L.at) : "";
    const noVin = assets.filter((a) => /ford/i.test(a.make || a.name || "") && !(a.vin && a.vin.trim().length === 17));
    const state = !fp.has_keys ? `<span class="pill" style="background:#FFF1D6;color:#8a5a00">Needs the Ford keys</span>`
      : !fp.on ? `<span class="pill">Paused</span>` : L && L.ok ? `<span class="pill" style="background:#E7F4D6;color:#2E5A12">Connected</span>` : L ? `<span class="pill" style="background:#FBE3E0;color:#B4382B">Not working</span>` : `<span class="pill">Not tried yet</span>`;
    return `<div class="card" id="fordcard"><h3>Ford Pro trucks ${state}</h3>
      <p class="mini" style="margin-top:0">Shows your Ford Pro Telematics trucks on this map and the CRM dispatch map, with no tracker to install. Each Ford is matched to its truck here by VIN.</p>
      ${L ? `<div class="${L.ok ? "note-info" : "err"}" style="margin:8px 0">${L.ok ? `Last pull ${esc(ago)}: ${L.located} of ${L.vehicles} Ford${L.vehicles === 1 ? "" : "s"} reported a location.${L.errors && L.errors.length ? ` ${L.errors.length} couldn't be read.` : ""}${L.unmatched && L.unmatched.length ? ` ${L.unmatched.length} VIN${L.unmatched.length > 1 ? "s aren't" : " isn't"} on a truck here yet: ${L.unmatched.map(esc).join(", ")}` : ""}` : `Last try ${esc(ago)}: ${esc(L.error)}`}</div>` : ""}
      ${fp.devices.length ? `<div class="mini" style="margin:6px 0">${fp.devices.map((d) => `<div>${d.asset_id ? "✓" : "•"} <b>${esc(d.asset_name || d.name || d.device_id)}</b> · VIN …${esc(d.device_id.slice(-6))}${d.last_at ? " · " + esc(fmtDT(d.last_at)) : ""}${d.asset_id ? "" : " · pick its truck in Devices"}</div>`).join("")}</div>` : ""}
      ${noVin.length ? `<p class="mini" style="color:#8a5a00">Add the 17-character VIN to ${noVin.slice(0, 6).map((a) => esc(a.name)).join(", ")}${noVin.length > 6 ? "…" : ""} so they match.</p>` : ""}
      ${S.me.admin ? `<details ${fp.has_keys ? "" : "open"} style="margin-top:8px"><summary style="cursor:pointer;font-weight:700">Setup</summary>
        <ol class="mini" style="padding-left:18px;margin:8px 0">
          <li>Signed in to <b>developerportal.ford.com</b> as a Ford Pro <b>admin</b>: <b>Credential Management</b> → <b>Create New Service Account</b>. Copy the Client ID and secret (the secret is only shown once).</li>
          <li>In Cloudflare (Workers → septic-specialists-site → Settings → Variables and secrets) add secrets <b>FORDPRO_CLIENT_ID</b> and <b>FORDPRO_CLIENT_SECRET</b>. ${fp.has_keys ? "<b>✓ Found.</b>" : "<b>Not found yet.</b>"}</li>
          <li>If you use <b>Groups</b> in Ford Fleet Marketplace, add the new API user (named after the service account) to the group your trucks are in. Each truck must be on a paid Telematics product.</li>
          <li>Press <b>Test</b>.</li></ol>
        <form id="fordf"><label class="check"><input type="checkbox" name="on" ${fp.on ? "checked" : ""}> Pull Ford Pro locations (every 5 minutes, every minute while a map is open)</label>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn primary small">Save</button><button type="button" class="btn ghost small" id="fordtest" ${fp.has_keys ? "" : "disabled"}>Test</button></div>
        </form><div id="fordout"></div></details>` : ""}</div>`;
  }
  function fordWire(main, fp) {
    const f = main.querySelector("#fordf"); if (!f) return;
    f.onsubmit = async (e) => {
      e.preventDefault();
      try { await api("/fordpro", { method: "PUT", body: { on: f.on.checked } }); toast("Saved"); gpsPage(); }
      catch (x) { toast(x.message, 6000); }
    };
    const t = main.querySelector("#fordtest");
    if (t) t.onclick = async () => {
      const out = main.querySelector("#fordout"); t.disabled = true; out.innerHTML = `<p class="mini">Asking Ford…</p>`;
      try {
        const r = await api("/fordpro/test", { method: "POST" });
        out.innerHTML = r.ok ? `<div class="note-info" style="margin-top:10px">Ford answered: ${r.vehicles} vehicle${r.vehicles === 1 ? "" : "s"}, ${r.located} with a location, ${r.saved} new position${r.saved === 1 ? "" : "s"} saved.</div>
            ${r.parsed && r.parsed.length ? `<table class="t" style="margin-top:6px"><tr><th>VIN</th><th>Name</th><th>Location</th><th>Time</th></tr>${r.parsed.map((v) => `<tr><td>…${esc(v.vin.slice(-6))}</td><td>${esc(v.name || "")}</td><td>${v.noLocation ? "none" : `${v.lat.toFixed(4)}, ${v.lng.toFixed(4)}`}</td><td class="mini">${esc(v.at || "")}</td></tr>`).join("")}</table>` : ""}
            ${r.note ? `<p class="mini" style="color:#8a5a00">${esc(r.note)}</p>` : ""}${r.errors && r.errors.length ? `<div class="err" style="margin-top:6px">${r.errors.map(esc).join("<br>")}</div>` : ""}`
          : `<div class="err" style="margin-top:10px">${esc(r.error || r.skipped || "Didn't work.")}</div>`;
      } catch (x) { out.innerHTML = `<div class="err">${esc(x.message)}</div>`; }
      t.disabled = false;
    };
  }

  /* ---------- scanner ---------- */
  let scanner = null, scanEl = null, paused = false;
  function scanFormats() { const F = window.Html5QrcodeSupportedFormats; return F ? [F.QR_CODE, F.CODE_39, F.CODE_128, F.DATA_MATRIX, F.PDF_417, F.CODE_93, F.ITF, F.UPC_A, F.EAN_13] : undefined; }
  async function openScanner() {
    if (scanEl) return;
    scanEl = document.createElement("div");
    scanEl.className = "scanner";
    scanEl.innerHTML = `<div class="sbar"><b>Scan a tag or VIN</b><button class="iconbtn" data-x aria-label="Close">${I.x}</button></div><div id="reader"></div>
      <div class="hint">Point at the QR tag, or the VIN barcode on the driver's door jamb. Hold steady about 6 inches away.</div>
      <form><input name="code" placeholder="Or type unit #, plate, or last 6 of the VIN" autocomplete="off" enterkeyhint="go"><button class="btn primary small">Go</button></form>`;
    document.body.appendChild(scanEl); document.body.style.overflow = "hidden";
    scanEl.querySelector("[data-x]").onclick = closeScanner;
    scanEl.querySelector("form").onsubmit = (e) => { e.preventDefault(); const v = e.target.code.value.trim(); if (v) handleCode(v); };
    const reader = scanEl.querySelector("#reader");
    for (let i = 0; i < 40 && !window.Html5Qrcode; i++) await new Promise((r) => setTimeout(r, 100));
    if (!window.Html5Qrcode) { reader.innerHTML = `<div class="camerr">The scanner didn't load. Type the code below.</div>`; return; }
    try {
      scanner = new window.Html5Qrcode("reader", { formatsToSupport: scanFormats(), verbose: false, experimentalFeatures: { useBarCodeDetectorIfSupported: true } });
      await scanner.start({ facingMode: "environment" }, { fps: 12, aspectRatio: window.innerHeight / window.innerWidth,
        qrbox: (w, h) => ({ width: Math.floor(Math.min(w * 0.9, 420)), height: Math.floor(Math.min(h * 0.35, 220)) }) }, onDecoded, () => {});
      paused = false;
    } catch (err) {
      const msg = String(err && (err.message || err));
      reader.innerHTML = `<div class="camerr">${/permission|NotAllowed/i.test(msg) ? "Camera access is blocked. Allow the camera for this site in your phone's settings (iPhone: Settings → Safari → Camera), then try again." : "Couldn't start the camera. " + esc(msg)}<br><br>You can still type a code below.</div>`;
      scanner = null;
    }
  }
  async function closeScanner() {
    const s = scanner; scanner = null;
    if (s) { try { await s.stop(); } catch {} try { s.clear(); } catch {} }
    if (scanEl) scanEl.remove(); scanEl = null;
    if (!document.querySelector(".scrim")) document.body.style.overflow = "";
  }
  function onDecoded(text) {
    const now = Date.now();
    if (paused || (text === S.lastScan.code && now - S.lastScan.t < 2500)) return;
    S.lastScan = { code: text, t: now };
    if (scanner) { try { scanner.pause(true); paused = true; } catch {} }
    handleCode(text);
  }
  async function handleCode(code) {
    try {
      const r = await api("/lookup?code=" + encodeURIComponent(code));
      if (r.id) { beep(); await closeScanner(); location.hash = `#/a/${r.id}`; return; }
      if (r.new_vin) {
        beep(); await closeScanner();
        if (mg()) { toast("New VIN — add it to the fleet"); assetSheet(null, { vin: r.new_vin }); }
        else toast(`VIN ${r.new_vin} isn't in the fleet yet. Ask the office to add it.`, 5000);
        return;
      }
      toast(`Nothing matches “${r.code}”. Try the unit # or the last 6 of the VIN.`, 4000);
    } catch (e) { toast(e.message); }
    if (scanner && paused) setTimeout(() => { try { scanner.resume(); paused = false; } catch {} }, 1200);
  }

  /* ---------- router ---------- */
  async function route() {
    if (!S.me) return boot();
    const p = location.hash.replace(/^#/, "") || "/";
    let m;
    try {
      if (p === "/") return await home();
      if ((m = p.match(/^\/a\/(\d+)$/))) return await assetPage(+m[1]);
      if ((m = p.match(/^\/a\/([\w-]+)$/))) { const r = await api("/lookup?code=" + encodeURIComponent(m[1])); if (r.id) { history.replaceState(null, "", `#/a/${r.id}`); return await assetPage(r.id); } toast("That tag isn't in the fleet."); location.hash = "#/"; return; }
      if ((m = p.match(/^\/co\/(\d+)$/))) return await checkoutPage(+m[1]);
      if (p === "/log") return await logPage();
      if ((m = p.match(/^\/map(?:\?a=(\d+))?$/)) && canMap()) return await mapPage(m[1] ? +m[1] : null);
      if (p === "/gps" && mg()) return await gpsPage();
      if (p === "/due" && mg()) return await duePage();
      if (p === "/problems" && mg()) return await problemsPage();
      if ((m = p.match(/^\/tags(?:\/(\d+))?$/)) && mg()) return await tagsPage(m[1]);
      location.hash = "#/";
    } catch (e) { const mn = $app.querySelector("main"); if (mn) mn.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  async function boot() {
    try {
      const st = await apiAuth("/status");
      if (!st.user) return login();
      S.me = await api("/me");
      route();
    } catch (e) {
      if (S.me === null && /log in/i.test(e.message)) return;
      $app.innerHTML = `<div class="auth"><div class="card"><h1>Fleet & equipment</h1><p class="c">${esc(e.message)}</p><p style="text-align:center"><a href="/portal/">Back to the team portal</a></p></div></div>`;
    }
  }
  window.addEventListener("hashchange", () => { closeScanner(); if (location.hash.indexOf("#/map") !== 0) clearInterval(mapTimer); route(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/fleet/sw.js").catch(() => {});
  boot();
})();
