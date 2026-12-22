/* Permit Progress – Septic Specialists LLC
   Single-page app. Talks to /api/permits/* (worker/permits.js). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, meta: null, permits: null, filter: { q: "", status: "Open", county: "", system: "", sort: "updated" } };
  try { Object.assign(S.filter, JSON.parse(localStorage.getItem("permitFilter") || "{}")); } catch {}

  /* ---------- tiny helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const pill = (s) => s ? `<span class="pill s-${slug(s)}">${esc(s)}</span>` : "";
  const isStaff = () => S.me && (S.me.role === "staff" || S.me.role === "admin");
  const isAdmin = () => S.me && S.me.role === "admin";
  const catLabel = (id) => (S.meta?.options.docCategories.find((c) => c.id === id) || {}).label || id;
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value : o; const l = typeof o === "object" ? o.label : o;
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const withCurrent = (list, cur) => (cur && !list.includes(cur) ? [...list, cur] : list);
  function when(s) {
    if (!s) return "";
    const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + "Z");
    if (isNaN(d)) return s;
    return d.toLocaleString("en-US", { month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined, hour: "numeric", minute: "2-digit" });
  }
  function day(s) {
    if (!s) return "";
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    if (!m) return s;
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  }
  const size = (n) => !n ? "" : n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  const I = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="18" r="1.2"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4M16 2v4M4 10h16M9 15l2 2 4-4"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 11.5 12.4 19a5 5 0 0 1-7.1-7.1l8-8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-2.8-2.8L15 6.6"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg>',
    note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    insp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16v12H5.5L4 18z"/><path d="m9 10 2 2 4-4"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m15 5-7 7 7 7"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  };

  async function api(path, { method = "GET", body, raw } = {}) {
    const res = await fetch("/api/permits" + path, {
      method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {},
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && !path.startsWith("/auth/")) { S.me = null; route(); throw new Error(data.error || "Please log in."); }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  function toast(msg, ms = 2600) {
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }

  /* ---------- sheets (modals) ---------- */
  function sheet(title, inner, { submit, submitLabel = "Save", danger } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${submit ? `<div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    const close = () => { scrim.remove(); document.body.style.overflow = ""; };
    // Close only when the press starts and ends on the dark background, so selecting text
    // with the mouse and letting go outside the box doesn't close it.
    let downOnScrim = false;
    scrim.addEventListener("pointerdown", (e) => { downOnScrim = e.target === scrim; });
    scrim.addEventListener("click", (e) => {
      if (e.target.closest("[data-close]")) return close();
      if (e.target === scrim && downOnScrim && !String(window.getSelection() || "")) close();
      downOnScrim = false;
    });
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
    const first = form.querySelector("input:not([type=hidden]):not([type=checkbox]),select,textarea");
    if (first && matchMedia("(min-width:761px)").matches) first.focus();
    return { el: form, close };
  }
  const val = (form, name) => { const el = form.elements[name]; return el ? (el.type === "checkbox" ? el.checked : el.value.trim()) : undefined; };

  /* ---------- shell ---------- */
  function shell(active, content, mainClass = "") {
    const tab = (href, key, icon, label) => `<a href="${href}" class="${active === key ? "on" : ""}">${icon}${label}</a>`;
    return `<header class="top"><a href="/portal/" title="Portal" aria-label="Portal" style="display:flex"><img src="/permits/icon-192.png" alt=""></a><div class="brand">Permit Progress<small>Septic Specialists</small></div>${S.me.role === "inspector" ? "" : `<a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a>`}<div class="spacer"></div>
      <nav><a href="#/" class="${active === "list" ? "on" : ""}">Permits</a><a href="#/inspections" class="${active === "insp" ? "on" : ""}">Inspections</a><a href="#/more" class="${active === "more" ? "on" : ""}">More</a></nav>
      <span class="who">${esc(S.me.name)}</span></header>
      <main class="${mainClass}">${content}${S.me.role === "inspector" && (active === "list" || active === "insp") && content !== loading() && window.Suggest ? window.Suggest.card("#/suggestions") : ""}</main>
      <nav class="tabs">${tab("#/", "list", I.list, "Permits")}${tab("#/inspections", "insp", I.check, "Inspections")}${tab("#/more", "more", I.more, "More")}</nav>`;
  }
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;

  /* ---------- auth screens ---------- */
  function authScreen(kind, extra = {}) {
    const forms = {
      login: `<h1>Permit Progress</h1><p class="c">Log in to manage permits</p>
        <label class="f">Email</label><input class="i" name="email" type="email" autocomplete="username" required>
        <label class="f">Password</label><input class="i" name="password" type="password" autocomplete="current-password" required>
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Log in</button>
        <div style="text-align:center"><button type="button" class="linkbtn" data-go="forgot">Forgot password?</button></div>`,
      forgot: `<h1>Reset password</h1><p class="c">We'll email you a reset link.</p>
        <label class="f">Email</label><input class="i" name="email" type="email" required>
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Email me a link</button>
        <div style="text-align:center"><button type="button" class="linkbtn" data-go="login">Back to log in</button></div>`,
      reset: `<h1>New password</h1><p class="c">Choose a new password (8+ characters).</p>
        <label class="f">New password</label><input class="i" name="password" type="password" autocomplete="new-password" required minlength="8">
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Save password</button>`,
      setup: `<h1>Set up Permit Progress</h1><p class="c">Create the first admin login.</p>
        <label class="f">Setup code</label><input class="i" name="code" required autocomplete="off">
        <label class="f">Your name</label><input class="i" name="name" required autocomplete="name">
        <label class="f">Email</label><input class="i" name="email" type="email" required autocomplete="username">
        <label class="f">Password</label><input class="i" name="password" type="password" required minlength="8" autocomplete="new-password">
        <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Create admin login</button>`,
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
        if (kind === "login") { await api("/auth/login", { method: "POST", body: f }); await boot(); }
        if (kind === "setup") { await api("/auth/setup", { method: "POST", body: f }); await boot(); }
        if (kind === "forgot") { await api("/auth/forgot", { method: "POST", body: f }); box.innerHTML = `<div class="note-info">If that email has a login, a reset link is on its way. Check your inbox.</div>`; }
        if (kind === "reset") { await api("/auth/reset", { method: "POST", body: { ...f, token: extra.token } }); location.hash = "#/"; await boot(); }
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
  }

  /* ---------- permit list ---------- */
  const OPEN_EXCLUDE = ["Finalized", "Cancelled"];
  function filtered() {
    const f = S.filter;
    const q = f.q.toLowerCase();
    let list = S.permits.filter((p) => {
      if (f.status === "Archived") { if (!p.archived) return false; }
      else if (p.archived) return false;
      if (f.status === "Open" && OPEN_EXCLUDE.includes(p.status)) return false;
      if (f.status === "Inspections" && !p.open_inspections) return false;
      if (f.status === "No status" && p.status) return false;
      if (!["All", "Open", "Inspections", "No status", "Archived"].includes(f.status) && p.status !== f.status) return false;
      if (f.county && p.county !== f.county) return false;
      if (f.system && p.system_type !== f.system) return false;
      if (q) {
        const hay = [p.address, p.permit_no, p.job_no, p.county, p.customer_name, p.last_note, p.system_type].join(" ").toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    const by = { address: (a, b) => (a.address || "").localeCompare(b.address || "", undefined, { numeric: true }),
      permit: (a, b) => (a.permit_no || "~").localeCompare(b.permit_no || "~"), updated: () => 0 };
    if (f.sort !== "updated") list = [...list].sort(by[f.sort]);
    return list;
  }
  function permitCard(p) {
    const cats = (p.doc_cats || "").split(",");
    const d = (id, l) => `<span class="dot ${cats.includes(id) ? "yes" : ""}">${l}</span>`;
    const sub = [p.permit_no || "No permit #", p.county, p.system_type, p.job_no ? "Job " + p.job_no : ""].filter(Boolean).join(" · ");
    return `<a class="pc" href="#/p/${p.id}"><div class="row1"><div class="addr">${esc(p.address || "(no address)")}</div>${pill(p.status || "No status")}</div>
      <div class="sub">${esc(sub)}</div>
      <div class="docs">${d("permit", "Permit")}${d("soils", "Soils")}${d("inspection", "Insp")}${d("ppi", "PPI")}${d("operating_agreement", "OA")}${d("final", "Final")}
        ${p.inspection_stage ? `<span class="dot yes" style="background:#F2F7EA">${esc(p.inspection_stage)}</span>` : ""}
        ${p.open_inspections ? `<span class="pill s-requested">${p.open_inspections} open inspection${p.open_inspections > 1 ? "s" : ""}</span>` : ""}</div>
      ${p.last_note ? `<div class="last">${esc(p.last_note)}</div>` : ""}</a>`;
  }
  function renderList() {
    const f = S.filter;
    const all = S.permits.filter((p) => !p.archived);
    const archivedCount = S.permits.length - all.length;
    const count = (fn) => all.filter(fn).length;
    const chips = [
      ["Open", count((p) => !OPEN_EXCLUDE.includes(p.status))],
      ["Inspections", count((p) => p.open_inspections)],
      ...S.meta.options.statuses.map((s) => [s, count((p) => p.status === s)]).filter(([s, n]) => n || s === f.status),
      ["No status", count((p) => !p.status)],
      ["All", all.length],
      ["Archived", archivedCount],
    ].filter(([s, n]) => n || s === f.status || s === "All" || s === "Open");
    const finalizedActive = count((p) => p.status === "Finalized");
    const list = filtered();
    const counties = [...new Set(all.map((p) => p.county).filter(Boolean))].sort();
    const systems = [...new Set(all.map((p) => p.system_type).filter(Boolean))].sort();
    $app.innerHTML = shell("list", `
      <div class="pagehead"><h1>${isStaff() ? "Permits" : "My permits"}</h1><div class="search"><span>${I.search}</span><input class="i" id="q" type="search" placeholder="Search address, permit #, notes…" value="${esc(f.q)}"></div></div>
      <div class="chips" id="chips">${chips.map(([s, n]) => `<button class="chip ${f.status === s ? "on" : ""}" data-status="${esc(s)}">${esc(s === "Inspections" ? "Open inspections" : s)}<b>${n}</b></button>`).join("")}</div>
      <div class="filters">
        <select class="i" id="fCounty">${opts(counties, f.county, "All counties")}</select>
        <select class="i" id="fSystem">${opts(systems, f.system, "All systems")}</select>
        <select class="i" id="fSort">${opts([{ value: "updated", label: "Recently updated" }, { value: "address", label: "Address A–Z" }, { value: "permit", label: "Permit #" }], f.sort)}</select>
      </div>
      ${isStaff() && f.status === "Finalized" && finalizedActive ? `<div class="note-info" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span style="flex:1">Finalized permits can be archived to clear them off the list. They stay searchable under Archived.</span><button class="btn small dark" id="archiveAll">Archive all ${finalizedActive}</button></div>` : ""}
      ${f.status === "Archived" ? `<p style="color:var(--muted);margin:0 0 10px;font-size:.92rem">Archived permits. Open one and tap “Move back to active” to restore it.</p>` : ""}
      <div class="list" id="list">${list.length ? list.map(permitCard).join("") : `<div class="empty">No permits match.</div>`}</div>
      ${isStaff() ? `<button class="btn primary fab" id="newPermit">${I.plus} New permit</button>` : ""}`);
    const save = () => { try { localStorage.setItem("permitFilter", JSON.stringify(S.filter)); } catch {} };
    const relist = () => { save(); const l = filtered(); $app.querySelector("#list").innerHTML = l.length ? l.map(permitCard).join("") : `<div class="empty">No permits match.</div>`; };
    $app.querySelector("#q").addEventListener("input", (e) => { f.q = e.target.value; relist(); });
    $app.querySelector("#chips").addEventListener("click", (e) => { const c = e.target.closest("[data-status]"); if (c) { f.status = c.dataset.status; save(); renderList(); } });
    $app.querySelector("#fCounty").addEventListener("change", (e) => { f.county = e.target.value; relist(); });
    $app.querySelector("#fSystem").addEventListener("change", (e) => { f.system = e.target.value; relist(); });
    $app.querySelector("#fSort").addEventListener("change", (e) => { f.sort = e.target.value; relist(); });
    const np = $app.querySelector("#newPermit"); if (np) np.addEventListener("click", () => newPermitSheet());
    const aa = $app.querySelector("#archiveAll");
    if (aa) aa.addEventListener("click", () => sheet(`Archive ${finalizedActive} finalized permits?`, `<p>They'll move off the main list into <b>Archived</b>. Nothing is deleted, and you can move any of them back.</p>`, {
      submitLabel: "Archive them",
      submit: async () => { const r = await api("/archive-finalized", { method: "POST" }); toast(`${r.count} permits archived`); S.permits = null; showList(); },
    }));
  }
  async function showList() {
    if (!S.permits) $app.innerHTML = shell("list", loading());
    else renderList();
    const { permits } = await api("/list");
    S.permits = permits;
    if (currentRoute() === "list") renderList();
  }

  /* ---------- permit form ---------- */
  function permitFields(p = {}) {
    const o = S.meta.options;
    const ins = S.meta.inspectors.filter((i) => i.active || i.id === p.inspector_id).map((i) => ({ value: i.id, label: `${i.name}${i.kind === "DOH" ? "" : ""}` }));
    return `<div class="grid2">
      <div><label class="f">Job address</label><input class="i" name="address" value="${esc(p.address)}" autocomplete="off"></div>
      <div><label class="f">Permit #</label><input class="i" name="permit_no" value="${esc(p.permit_no)}" placeholder="AP…" autocapitalize="characters"></div>
      <div><label class="f">Status</label><select class="i" name="status">${opts(withCurrent(o.statuses, p.status), p.status || "Not Started")}</select></div>
      <div><label class="f">Inspection stage</label><select class="i" name="inspection_stage">${opts(withCurrent(o.stages, p.inspection_stage).map((s) => ({ value: s, label: s || "—" })), p.inspection_stage || "")}</select></div>
      <div><label class="f">County</label><select class="i" name="county">${opts(withCurrent(o.counties, p.county), p.county, "—")}</select></div>
      <div><label class="f">Type of system</label><select class="i" name="system_type">${opts(withCurrent(o.systems, p.system_type), p.system_type, "—")}</select></div>
      <div><label class="f">Inspector type</label><select class="i" name="inspector_type">${opts(withCurrent(o.inspectorTypes, p.inspector_type), p.inspector_type, "—")}</select></div>
      <div><label class="f">Assigned inspector</label><select class="i" name="inspector_id">${opts(ins, p.inspector_id, "—")}</select></div>
      <div><label class="f">Job #</label><input class="i" name="job_no" value="${esc(p.job_no)}" inputmode="numeric"></div>
      <div><label class="f">Permit date</label><input class="i" name="permit_date" type="date" value="${esc(p.permit_date)}"></div>
      <div><label class="f">Customer name</label><input class="i" name="customer_name" value="${esc(p.customer_name)}"></div>
      <div><label class="f">Customer phone</label><input class="i" name="customer_phone" type="tel" value="${esc(p.customer_phone)}"></div>
    </div>
    <label class="f">Customer email</label><input class="i" name="customer_email" type="email" value="${esc(p.customer_email)}">`;
  }
  const FIELDS = ["address", "permit_no", "status", "inspection_stage", "county", "system_type", "inspector_type", "inspector_id", "job_no", "permit_date", "customer_name", "customer_phone", "customer_email"];
  function permitForm(p) {
    sheet("Edit permit", permitFields(p) + `<p style="font-size:.85rem;color:var(--muted);margin-top:10px">The assigned inspector sees this permit in their portal (if they have a login) and is picked by default when you request an inspection.</p>`, {
      submitLabel: "Save",
      submit: async (form) => {
        const body = Object.fromEntries(FIELDS.map((k) => [k, val(form, k)]));
        await api(`/p/${p.id}`, { method: "PATCH", body }); toast("Saved"); S.permits = null;
        await showPermit(p.id);
        if (body.status === "Finalized" && p.status !== "Finalized" && !p.archived) askArchive(p);
      },
    });
  }

  function askArchive(p) {
    sheet("Archive this permit?", `<p>It's finalized. Archive it to clear it off the main list? You can find it under <b>Archived</b> and move it back any time.</p>`, {
      submitLabel: "Archive",
      submit: async () => { await api(`/p/${p.id}/archive`, { method: "POST", body: { archived: true } }); toast("Archived"); S.permits = null; showPermit(p.id); },
    });
  }

  /* ---------- upload helper ---------- */
  function sendFiles(permitId, files, category, inspectionId, bar) {
    const fd = new FormData();
    fd.append("category", category);
    if (inspectionId) fd.append("inspection_id", inspectionId);
    for (const f of files) fd.append("file", f, f.name);
    if (bar) bar.classList.remove("hidden");
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `/api/permits/p/${permitId}/docs`);
      x.upload.onprogress = (ev) => { if (bar && ev.lengthComputable) bar.firstChild.style.width = (ev.loaded / ev.total * 100) + "%"; };
      x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(d) : reject(new Error(d.error || "Upload failed.")); };
      x.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
      x.send(fd);
    });
  }
  const readable = (f) => /^(application\/pdf|image\/(jpeg|png|gif|webp))$/i.test(f.type || "") || /\.(pdf|jpe?g|png)$/i.test(f.name || "");

  /* ---------- read a permit and review what was found ---------- */
  const READ_FIELDS = [["permit_no", "Permit #"], ["address", "Job address"], ["county", "County"], ["system_type", "Type of system"], ["permit_date", "Permit date"], ["customer_name", "Owner / customer"]];
  async function readAndReview(permitId, docId) {
    if (!S.meta.reader) return;
    const wait = sheet("Reading the permit…", `<div class="loading" style="padding:30px"><div class="spin"></div></div><p style="text-align:center;color:var(--muted)">Pulling the address, AP number, system type and date from the file. This takes a few seconds.</p>`);
    let r;
    try { r = await api(`/p/${permitId}/read-permit`, { method: "POST", body: docId ? { doc_id: docId } : {} }); }
    catch (e) { wait.close(); toast(e.message, 5000); return; }
    wait.close();
    const { data } = { data: await api(`/p/${permitId}`) };
    const cur = data.permit;
    const rows = READ_FIELDS.filter(([k]) => r.found[k]);
    if (!rows.length) { toast("Couldn't find permit details in that file.", 4000); return; }
    sheet("Found on the permit", `<p style="color:var(--muted);font-size:.9rem">From <b>${esc(r.doc.name)}</b>. Check each value, then tap Apply. Ticked boxes will be saved.</p>
      ${rows.map(([k, label]) => {
        const now = cur[k] || "";
        const same = now.toLowerCase() === r.found[k].toLowerCase();
        return `<label class="f">${label}</label>
          <div style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="use_${k}" ${!now ? "checked" : ""} ${same ? "disabled" : ""} style="width:22px;height:22px;accent-color:var(--forest-2)">
          <input class="i" name="${k}" value="${esc(r.found[k])}" ${k === "permit_date" ? 'type="date"' : ""}></div>
          ${now ? `<div style="font-size:.8rem;color:var(--muted);margin:4px 0 0 32px">${same ? "Already matches" : "Now: " + esc(now)}</div>` : ""}`;
      }).join("")}`, {
      submitLabel: "Apply",
      submit: async (form) => {
        const body = {};
        for (const [k] of rows) if (form.elements["use_" + k].checked) body[k] = val(form, k);
        if (Object.keys(body).length) { await api(`/p/${permitId}`, { method: "PATCH", body }); toast("Permit details updated"); }
        S.permits = null; showPermit(permitId);
      },
    });
  }

  /* ---------- ServiceM8 lookup ---------- */
  const SM8_FIELDS = [["address", "Job address"], ["job_no", "Job #"], ["customer_name", "Customer"], ["customer_phone", "Phone"], ["customer_email", "Email"]];
  function sm8Block(prefill = "") {
    return S.meta.servicem8 ? `<div style="background:var(--lime-soft);border-radius:12px;padding:12px;margin-top:6px">
      <label class="f" style="margin-top:0">ServiceM8 job #</label>
      <div style="display:flex;gap:8px"><input class="i" name="sm8no" inputmode="numeric" placeholder="e.g. 1433" value="${esc(prefill)}"><button type="button" class="btn dark" data-sm8>Look up</button></div>
      <div id="sm8res" style="font-size:.9rem"></div></div>` : "";
  }
  function attachRows(atts) {
    const cats = S.meta.options.docCategories;
    return atts.length ? `<div style="margin-top:10px;font-weight:700">Files on the job card</div>${atts.map((a, i) => `
      <div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line)">
        <input type="checkbox" name="att_${i}" ${a.suggest !== "other" ? "checked" : ""} style="width:22px;height:22px;flex:none;accent-color:var(--forest-2)">
        <span style="flex:1;word-break:break-word">${esc(a.name)}</span>
        <select class="i" name="attcat_${i}" style="width:auto;min-height:36px;padding:5px 8px;font-size:.85rem">${opts(cats.map((c) => ({ value: c.id, label: c.label })), a.suggest)}</select></div>`).join("")}`
      : `<div style="margin-top:8px;color:var(--muted)">No files on that job card.</div>`;
  }
  async function sm8Fetch(form, onFound) {
    const no = val(form, "sm8no");
    const box = form.querySelector("#sm8res");
    box.innerHTML = `<div style="padding:8px 0;color:var(--muted)">Looking up job #${esc(no)}…</div>`;
    try {
      const r = await api(`/sm8/job?no=${encodeURIComponent(no)}`);
      form._sm8 = r;
      box.innerHTML = `<div style="margin-top:10px"><b>#${esc(r.job.job_no)}</b> · ${esc(r.job.customer_name || "")}${r.job.status ? " · " + esc(r.job.status) : ""}<br><span style="color:var(--muted)">${esc(r.job.address)}</span></div>${attachRows(r.attachments)}`;
      onFound(r);
    } catch (e) { form._sm8 = null; box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }
  function chosenAttachments(form) {
    const r = form._sm8; if (!r) return [];
    return r.attachments.map((a, i) => ({ uuid: a.uuid, name: a.name, category: form.elements["attcat_" + i]?.value, on: form.elements["att_" + i]?.checked }))
      .filter((a) => a.on);
  }

  function newPermitSheet() {
    const s = sheet("New permit", `
      ${sm8Block()}
      ${S.meta.storage ? `<label class="f">Permit file</label><input class="i" name="permitfile" type="file" accept="application/pdf,image/*">
      <p style="font-size:.85rem;color:var(--muted);margin-top:6px">${S.meta.reader ? "The address, AP number, system type and permit date are read from the permit for you." : "Saved to the Permit folder."} Or tick the permit in the job card files above.</p>` : ""}
      ${permitFields({})}
      <label class="f">First note (optional)</label><textarea class="i" name="note"></textarea>
      <div class="progress hidden"><i></i></div>`, {
      submitLabel: "Add permit",
      submit: async (form) => {
        const body = Object.fromEntries(FIELDS.map((k) => [k, val(form, k)]));
        body.note = val(form, "note");
        const file = form.elements.permitfile?.files[0];
        const atts = chosenAttachments(form);
        if (!body.address && !body.permit_no && !file && !atts.some((a) => a.category === "permit"))
          throw new Error("Look up a ServiceM8 job, add the permit file, or type the address or permit #.");
        if (!body.address && !body.permit_no) body.pending = true;
        if (form._sm8) body.sm8_job_uuid = form._sm8.job.uuid;
        const btn = form.querySelector("button[type=submit]");
        btn.textContent = "Saving…";
        const r = await api("/list", { method: "POST", body });
        let readDoc = null;
        if (atts.length) {
          btn.textContent = "Getting files from ServiceM8…";
          const imp = await api(`/p/${r.id}/sm8-import`, { method: "POST", body: { job_uuid: form._sm8.job.uuid, items: atts } });
          const pd = imp.saved.find((x) => x.category === "permit" && /\.(pdf|jpe?g|png)$/i.test(x.name));
          if (pd) readDoc = pd.id;
        }
        if (file) {
          btn.textContent = "Uploading permit…";
          const up = await sendFiles(r.id, [file], "permit", null, form.querySelector(".progress"));
          if (readable(file)) readDoc = up.saved[0].id;
        }
        S.permits = null;
        location.hash = `#/p/${r.id}`;
        if (readDoc && S.meta.reader) setTimeout(() => readAndReview(r.id, readDoc), 400);
      },
    });
    const form = s.el;
    form.addEventListener("click", (e) => {
      if (!e.target.closest("[data-sm8]")) return;
      sm8Fetch(form, (r) => {
        for (const [k] of SM8_FIELDS) if (r.job[k] && form.elements[k] && !form.elements[k].value) form.elements[k].value = r.job[k];
      });
    });
    form.addEventListener("keydown", (e) => { if (e.target.name === "sm8no" && e.key === "Enter") { e.preventDefault(); form.querySelector("[data-sm8]").click(); } });
  }

  function sm8Sheet(p) {
    const s = sheet("Pull from ServiceM8", `${sm8Block(p.job_no && /^\d{1,6}$/.test(p.job_no) ? p.job_no : "")}<div id="sm8fields"></div><div class="progress hidden"><i></i></div>`, {
      submitLabel: "Apply",
      submit: async (form) => {
        const r = form._sm8;
        if (!r) throw new Error("Look up a job first.");
        const body = {};
        for (const [k] of SM8_FIELDS) if (form.elements["use_" + k]?.checked) body[k] = r.job[k];
        if (Object.keys(body).length) await api(`/p/${p.id}`, { method: "PATCH", body });
        const atts = chosenAttachments(form);
        let readDoc = null;
        if (atts.length || r.job.uuid) {
          form.querySelector("button[type=submit]").textContent = atts.length ? "Getting files…" : "Saving…";
          const imp = await api(`/p/${p.id}/sm8-import`, { method: "POST", body: { job_uuid: r.job.uuid, items: atts } });
          const pd = imp.saved.find((x) => x.category === "permit" && /\.(pdf|jpe?g|png)$/i.test(x.name));
          if (pd) readDoc = pd.id;
        }
        toast("Updated from ServiceM8"); S.permits = null;
        await showPermit(p.id);
        if (readDoc && S.meta.reader) readAndReview(p.id, readDoc);
      },
    });
    const form = s.el;
    const go = () => sm8Fetch(form, (r) => {
      form.querySelector("#sm8fields").innerHTML = `<div style="margin-top:12px;font-weight:700">Customer info</div>` + SM8_FIELDS.filter(([k]) => r.job[k]).map(([k, label]) => {
        const now = p[k] || ""; const same = now.toLowerCase() === String(r.job[k]).toLowerCase();
        return `<label class="check"><input type="checkbox" name="use_${k}" ${!now ? "checked" : ""} ${same ? "disabled" : ""}> <span><b>${label}:</b> ${esc(r.job[k])}${now && !same ? `<br><small style="color:var(--muted)">Now: ${esc(now)}</small>` : ""}</span></label>`;
      }).join("");
    });
    form.addEventListener("click", (e) => { if (e.target.closest("[data-sm8]")) go(); });
    form.addEventListener("keydown", (e) => { if (e.target.name === "sm8no" && e.key === "Enter") { e.preventDefault(); go(); } });
    if (form.elements.sm8no?.value) go();
  }

  /* ---------- permit detail ---------- */
  async function showPermit(id) {
    if (!$app.querySelector("main.detail")) $app.innerHTML = shell("list", loading(), "detail");
    let data;
    try { data = await api(`/p/${id}`); }
    catch (e) { $app.innerHTML = shell("list", `<div class="empty">${esc(e.message)}<br><br><a href="#/">Back to permits</a></div>`); return; }
    S.current = data;
    renderPermit();
  }
  function docRow(d) {
    const ext = (d.name.split(".").pop() || "").slice(0, 4).toUpperCase();
    const isDrive = !d.stored && d.external_url;
    const imported = /^Imported/.test(d.uploaded_by || "");
    const by = [isDrive ? "Google Drive" : size(d.size), imported ? "from the sheet" : d.uploaded_by, imported ? "" : when(d.created_at)].filter(Boolean).join(" · ");
    const canDel = isStaff() || d.uploaded_by === S.me.name;
    return `<div class="doc"><div class="ic ${isDrive ? "drive" : ""}">${isDrive ? "LINK" : esc(ext.length <= 4 ? ext : "FILE")}</div>
      <a class="name" href="/api/permits/doc/${d.id}" target="_blank" rel="noopener">${esc(d.name)}<small>${esc(by)}</small></a>
      ${isStaff() && S.meta.reader && d.stored && d.category === "permit" && /\.(pdf|jpe?g|png)$/i.test(d.name) ? `<button class="btn small ghost" data-act="readpermit" data-id="${d.id}" title="Read the details from this permit">Read</button>` : ""}
      ${canDel ? `<button class="iconbtn" data-act="deldoc" data-id="${d.id}" aria-label="Remove">${I.trash}</button>` : ""}</div>`;
  }
  function inspCard(i) {
    const lines = [
      i.inspector_name ? `Inspector: ${i.inspector_name}` : "No inspector picked",
      i.preferred_date ? `Preferred: ${day(i.preferred_date)}` : "",
      i.scheduled_date ? `Scheduled: ${day(i.scheduled_date)}` : "",
      i.result_date ? `Result: ${day(i.result_date)}` : "",
    ].filter(Boolean).join(" · ");
    const email = i.email_status ? (i.email_status.startsWith("Sent") ? `Emailed to ${i.email_to} ${when(i.email_status.slice(5))}` : `Email not sent: ${i.email_status.replace(/^Failed: /, "")}`) : "";
    const canEdit = isStaff() || (S.me.role === "inspector" && S.me.inspector_id === i.inspector_id);
    const chatBtn = canEdit ? `<button class="btn small ${i.msg_unread ? "primary" : "ghost"}" data-act="chat" data-id="${i.id}">${I.chat} Messages${i.msg_count ? ` (${i.msg_count})` : ""}${i.msg_unread ? ` <span class="nb">${i.msg_unread} new</span>` : ""}</button>` : "";
    return `<div class="insp"><div class="t">${esc(i.kind)}${pill(i.status)}</div>
      <div class="d">${esc(lines)}</div>
      ${i.request_notes ? `<div class="d">Request: ${esc(i.request_notes)}</div>` : ""}
      ${i.result_notes ? `<div class="d"><b>Result notes:</b> ${esc(i.result_notes)}</div>` : ""}
      ${email ? `<div class="d" style="font-size:.8rem">${esc(email)}</div>` : ""}
      ${canEdit ? `<div class="btns">${chatBtn}<button class="btn small ghost" data-act="updinsp" data-id="${i.id}">Update status</button>
        <button class="btn small ghost" data-act="upinsp" data-id="${i.id}">${I.up} Upload report</button>
        ${isStaff() && i.inspector_id ? `<button class="btn small ghost" data-act="resend" data-id="${i.id}">Email again</button>` : ""}</div>` : ""}</div>`;
  }
  function renderPermit() {
    const { permit: p, notes, docs, inspections } = S.current;
    const o = S.meta.options;
    const inspector = S.meta.inspectors.find((i) => i.id === p.inspector_id);
    const kv = [["Permit #", p.permit_no], ["Status", p.status], ["Inspections", p.inspection_stage], ["County", p.county], ["System", p.system_type],
      ["Inspector type", p.inspector_type], ["Assigned inspector", inspector?.name], ["Job #", p.job_no], ["Permit date", p.permit_date ? day(p.permit_date) : ""],
      ["Customer", p.customer_name], ["Phone", p.customer_phone ? `<a href="tel:${esc(p.customer_phone)}">${esc(p.customer_phone)}</a>` : "", true],
      ["Email", p.customer_email ? `<a href="mailto:${esc(p.customer_email)}">${esc(p.customer_email)}</a>` : "", true]]
      .filter(([, v]) => v).map(([k, v, html]) => `<dt>${k}</dt><dd>${html ? v : esc(v)}</dd>`).join("");
    const cats = isStaff() ? o.docCategories : o.docCategories.filter((c) => c.id === "inspection" || c.id === "permit" || docs.some((d) => d.category === c.id));
    const canUpload = (cid) => isStaff() || cid === "inspection" || cid === "other";
    const docsHtml = cats.map((c) => {
      const list = docs.filter((d) => d.category === c.id);
      return `<div class="cat"><div class="ch">${esc(c.label)} <span class="n">${list.length || ""}</span>
        ${canUpload(c.id) ? `<button class="btn small ghost" data-act="upload" data-cat="${c.id}">${I.up} Add</button>` : ""}</div>
        ${list.length ? list.map(docRow).join("") : `<div class="none">None yet</div>`}</div>`;
    }).join("");
    $app.innerHTML = shell("list", `
      <a class="back" href="#/">${I.left} ${isStaff() ? "All permits" : "My permits"}</a>
      ${p.archived ? `<div class="note-info" style="display:flex;align-items:center;gap:10px"><span style="flex:1"><b>Archived.</b> ${isStaff() ? "This permit is off the main list." : p.office_archived ? "The office has archived this permit. You can still open it and its documents." : "It's off your list. Find it any time under Archived."}</span>${isStaff() || !p.office_archived ? `<button class="btn small dark" data-act="unarchive">${isStaff() ? "Move back to active" : "Move back"}</button>` : ""}</div>` : ""}
      <div class="ph"><h1>${esc(p.address || "(no address)")}</h1><div class="meta">${pill(p.status || "No status")}<span>${esc([p.permit_no, p.county, p.system_type].filter(Boolean).join(" · "))}</span></div></div>
      <div class="actions">
        ${isStaff() ? `<button class="btn primary" data-act="reqinsp">${I.insp} Request inspection</button>` : ""}
        <button class="btn ${isStaff() ? "ghost" : "primary"}" data-act="upload" data-cat="${isStaff() ? "" : "inspection"}">${I.up} Upload</button>
        <button class="btn ghost" data-act="focusnote">${I.note} Note</button>
      </div>
      <div class="cols"><div>
        <div class="card"><h3>Details ${isStaff() ? `<span class="act" style="display:flex;gap:6px">${S.meta.servicem8 ? `<button class="btn small ghost" data-act="sm8">ServiceM8</button>` : ""}<button class="btn small ghost" data-act="edit">${I.edit} Edit</button></span>` : ""}</h3><dl class="kv">${kv || "<dd>No details yet</dd>"}</dl></div>
        ${isStaff() ? `<div class="card"><h3>As-built site plan</h3>${S.current.crm_job ? `<p class="mini" style="margin:0 0 10px">${S.current.crm_job.asbuilt_at ? `Last saved ${esc(when(S.current.crm_job.asbuilt_at))}${S.current.crm_job.asbuilt_by ? " by " + esc(S.current.crm_job.asbuilt_by) : ""}. ` : ""}Redraw the permit site plan as it was installed. The PDF is saved here under As-Built Site Plan and on job #${esc(S.current.crm_job.job_no)}.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn small primary" href="/crm/#/job/${S.current.crm_job.id}?asbuilt=1">${S.current.crm_job.asbuilt_at ? "Edit the as-built" : "Do the as-built"}</a><a class="btn small ghost" href="/crm/#/job/${S.current.crm_job.id}">Open job #${esc(S.current.crm_job.job_no)}</a></div>`
          : `<p class="mini" style="margin:0">This permit isn't linked to a job in the CRM yet. Open the job in the CRM and use Permit → Find it and link it; then the as-built can be done from here or the job.</p>`}</div>` : ""}
        <div class="card"><h3>Documents <span class="count">${docs.length}</span></h3>${!S.meta.storage ? `<div class="note-info">File uploads turn on once R2 storage is enabled in Cloudflare. Existing Google Drive links still open.</div>` : ""}${docsHtml}</div>
      </div><div>
        <div class="card"><h3>Inspections <span class="count">${inspections.length}</span>${isStaff() ? `<button class="btn small ghost act" data-act="reqinsp">${I.plus} Request</button>` : ""}</h3>
          ${inspections.length ? inspections.map(inspCard).join("") : `<div class="none">No inspections requested yet.</div>`}</div>
        <div class="card"><h3>Notes &amp; activity</h3>
          <form class="addnote" id="noteForm"><textarea class="i" name="body" placeholder="Add a note…" rows="1"></textarea><button class="btn dark">Add</button></form>
          <ul class="tl">${notes.map((n) => `<li class="${n.kind}"><div class="by">${esc(n.author || "")} · ${n.kind === "legacy" ? "from the sheet" : esc(when(n.created_at))}</div><div class="body ${n.kind === "legacy" ? "legacy" : ""}">${esc(n.body)}</div></li>`).join("")}</ul>
        </div>
        ${!p.archived ? `<div style="text-align:center;margin-top:6px"><button class="linkbtn" data-act="archive">Archive this permit</button></div>` : ""}
      </div></div>`, "detail");

    const nf = $app.querySelector("#noteForm");
    const ta = nf.querySelector("textarea");
    ta.addEventListener("input", () => { ta.style.height = "46px"; ta.style.height = Math.min(220, ta.scrollHeight + 2) + "px"; });
    nf.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = ta.value.trim(); if (!body) return;
      nf.querySelector("button").disabled = true;
      try { await api(`/p/${p.id}/notes`, { method: "POST", body: { body } }); S.permits = null; showPermit(p.id); }
      catch (err) { toast(err.message); nf.querySelector("button").disabled = false; }
    });
    $app.querySelector("main").addEventListener("click", onPermitAction);
  }
  async function onPermitAction(e) {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const { permit: p, docs, inspections } = S.current;
    const act = b.dataset.act;
    if (act === "edit") permitForm(p);
    if (act === "focusnote") { const t = $app.querySelector("#noteForm textarea"); t.scrollIntoView({ behavior: "smooth", block: "center" }); setTimeout(() => t.focus(), 300); }
    if (act === "upload") uploadSheet(p, b.dataset.cat);
    if (act === "upinsp") uploadSheet(p, "inspection", +b.dataset.id);
    if (act === "reqinsp") requestSheet(p, docs);
    if (act === "updinsp") updateInspSheet(inspections.find((i) => i.id === +b.dataset.id));
    if (act === "chat") chatSheet(+b.dataset.id);
    if (act === "resend") {
      b.disabled = true;
      try { await api(`/inspection/${b.dataset.id}/resend`, { method: "POST" }); toast("Emailed again"); showPermit(p.id); }
      catch (err) { toast(err.message, 4000); b.disabled = false; }
    }
    if (act === "deldoc") {
      const d = docs.find((x) => x.id === +b.dataset.id);
      sheet("Remove document?", `<p>${esc(d.name)} will be removed from this permit${d.stored ? " and deleted from storage" : ""}.</p>`, {
        submitLabel: "Remove", danger: true,
        submit: async () => { await api(`/doc/${d.id}`, { method: "DELETE" }); S.permits = null; showPermit(p.id); },
      });
    }
    if (act === "archive") {
      sheet("Archive this permit?", isStaff()
        ? `<p>${esc(p.address || p.permit_no)} moves off the main list into <b>Archived</b>. Documents, inspections and notes are kept, and you can move it back any time.</p>`
        : `<p>${esc(p.address || p.permit_no)} moves off your inspections list into <b>Archived</b>, where you can still open it and its documents. This only changes your view.</p>`, {
        submitLabel: "Archive",
        submit: async () => { await api(`/p/${p.id}/archive`, { method: "POST", body: { archived: true } }); toast("Archived"); S.permits = null; location.hash = isStaff() ? "#/" : "#/inspections"; },
      });
    }
    if (act === "unarchive") {
      await api(`/p/${p.id}/archive`, { method: "POST", body: { archived: false } }); toast("Moved back to active"); S.permits = null; showPermit(p.id);
    }
    if (act === "sm8") sm8Sheet(p);
    if (act === "readpermit") readAndReview(p.id, +b.dataset.id);
  }

  /* ---------- uploads ---------- */
  function uploadSheet(p, cat, inspectionId) {
    if (!S.meta.storage) { toast("File storage isn't turned on yet (Cloudflare R2).", 4000); if (!isStaff()) return; }
    const cats = S.meta.options.docCategories.filter((c) => isStaff() || c.id === "inspection" || c.id === "other");
    const s = sheet("Upload documents", `
      <label class="f">Folder</label><select class="i" name="category">${opts(cats.map((c) => ({ value: c.id, label: c.label })), cat || "permit")}</select>
      <label class="f">Files or photos</label><input class="i" name="file" type="file" multiple accept="application/pdf,image/*,.doc,.docx,.xls,.xlsx,.heic">
      <p style="font-size:.85rem;color:var(--muted);margin-top:6px">On a phone you can take a photo or pick from Files. Up to 50 MB each.</p>
      ${isStaff() ? `<details style="margin-top:14px"><summary style="font-weight:700;color:var(--forest-2);cursor:pointer">Or add a link (Google Drive, etc.)</summary>
        <label class="f">Link</label><input class="i" name="url" type="url" placeholder="https://drive.google.com/…">
        <label class="f">Name</label><input class="i" name="linkname" placeholder="e.g. Final permit"></details>` : ""}
      <div class="progress hidden"><i></i></div>`, {
      submitLabel: "Upload",
      submit: async (form) => {
        const category = val(form, "category");
        const files = form.elements.file.files;
        const url = isStaff() ? val(form, "url") : "";
        if (!files.length && !url) throw new Error("Choose a file, take a photo, or paste a link.");
        if (url) await api(`/p/${p.id}/links`, { method: "POST", body: { url, name: val(form, "linkname"), category } });
        let readDoc = null;
        if (files.length) {
          const up = await sendFiles(p.id, files, category, inspectionId, form.querySelector(".progress"));
          const i = [...files].findIndex(readable);
          if (category === "permit" && isStaff() && i >= 0) readDoc = up.saved[i].id;
        }
        toast(files.length > 1 ? `${files.length} files uploaded` : "Uploaded");
        S.permits = null; await showPermit(p.id);
        if (readDoc && S.meta.reader) readAndReview(p.id, readDoc);
      },
    });
    return s;
  }

  /* ---------- inspections ---------- */
  function requestSheet(p, docs) {
    const o = S.meta.options;
    const ins = S.meta.inspectors.filter((i) => i.active);
    const guess = p.inspector_id || (ins.find((i) => i.kind === (p.inspector_type || "Private")) || {}).id;
    const st = p.inspection_stage || "";
    const nextKind = /Final Passed/.test(st) ? "Other" : /2nd/.test(st) ? "Final" : /Passed 1st/.test(st) ? "2nd / Cover-up" : "1st Inspection";
    const attachable = docs.filter((d) => ["permit", "soils", "ppi", "operating_agreement", "maintenance_agreement", "deed_restrictions", "abandonment_letter", "inspection"].includes(d.category));
    const REQ = { "1st Inspection": ["permit", "The permit must be uploaded before a 1st inspection can be requested.", "Upload permit"],
      Final: ["ppi", "A PPI is required before a final inspection can be requested.", "Upload PPI"] };
    const missingFor = (kind) => { const r = REQ[kind]; return r && !docs.some((d) => d.category === r[0]) ? r : null; };
    const s = sheet("Request inspection", `
      <div class="grid2">
        <div><label class="f">Inspection</label><select class="i" name="kind">${opts(o.inspectionKinds, nextKind)}</select></div>
        <div><label class="f">Preferred date</label><input class="i" name="preferred_date" type="date"></div>
      </div>
      <label class="f">Inspector</label><select class="i" name="inspector_id">${opts(ins.map((i) => ({ value: i.id, label: `${i.name}${i.email ? " – " + i.email : " (no email saved)"}` })), guess, "— Pick an inspector —")}</select>
      <div id="noemail"></div><div id="ppiwarn"></div>
      <label class="f">Notes for the inspector</label><textarea class="i" name="notes" placeholder="Gate code, what's ready, best time to call…"></textarea>
      ${attachable.length ? `<label class="f">Send these documents</label>${attachable.map((d) => `<label class="check"><input type="checkbox" name="doc" value="${d.id}" data-cat="${d.category}" ${["permit", "soils"].includes(d.category) ? "checked" : ""}> ${esc(catLabel(d.category))}: ${esc(d.name)}${!d.stored ? " (link)" : ""}</label>`).join("")}` : ""}
      <label class="f">Add photos or documents</label>
      <div class="drop" data-drop tabindex="0">${I.up} Tap to add photos or documents<small>Sent with the request and kept with this inspection · drag files here too</small></div>
      <input type="file" multiple hidden data-files accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.heic">
      <div class="thumbs" data-thumbs></div>
      <label class="check" style="margin-top:8px"><input type="checkbox" name="send_email" checked> Email the request to the inspector now</label>`, {
      submitLabel: "Request inspection",
      submit: async (form) => {
        const miss = missingFor(val(form, "kind"));
        if (miss) throw new Error(miss[1]);
        const body = {
          kind: val(form, "kind"), preferred_date: val(form, "preferred_date"), inspector_id: val(form, "inspector_id") || null,
          notes: val(form, "notes"), send_email: val(form, "send_email"),
          doc_ids: [...form.querySelectorAll("input[name=doc]:checked")].map((c) => +c.value),
        };
        if (picked.length) {
          const btn = form.querySelector("button[type=submit]"); btn.textContent = "Uploading…";
          const fd = new FormData(); fd.append("category", "inspection"); picked.forEach((f) => fd.append("file", f, f.name));
          const up = await api(`/p/${p.id}/docs`, { method: "POST", raw: fd });
          body.attach_ids = (up.saved || []).map((x) => x.id);
        }
        const r = await api(`/p/${p.id}/inspections`, { method: "POST", body });
        if (body.send_email && !r.emailed && body.inspector_id) toast("Saved, but the email didn't send: " + (r.emailError || ""), 5000);
        else toast(r.emailed ? "Inspection requested and emailed" : "Inspection request saved");
        S.permits = null; showPermit(p.id);
      },
    });
    const picked = filePicker(s.el, s.el.querySelector("[data-drop]"), s.el.querySelector("[data-files]"), s.el.querySelector("[data-thumbs]"));
    const sel = s.el.elements.inspector_id;
    const warn = () => {
      const i = ins.find((x) => x.id === +sel.value);
      s.el.querySelector("#noemail").innerHTML = i && !i.email ? `<div class="note-info">${esc(i.name)} has no email saved, so the request will only be logged. Add an email under More → Inspectors.</div>` : "";
    };
    sel.addEventListener("change", warn); warn();
    const kindSel = s.el.elements.kind;
    const reqCheck = () => {
      const miss = missingFor(kindSel.value);
      s.el.querySelector("#ppiwarn").innerHTML = miss
        ? `<div class="err" style="margin-top:12px">${miss[1]} <button type="button" class="btn small ghost" data-need="${miss[0]}" style="margin-top:8px">${miss[2]}</button></div>` : "";
      if (kindSel.value === "Final") s.el.querySelectorAll("input[data-cat=ppi]").forEach((c) => { c.checked = true; });
      s.el.querySelector("button[type=submit]").disabled = !!miss;
    };
    kindSel.addEventListener("change", reqCheck); reqCheck();
    s.el.addEventListener("click", (e) => { const n = e.target.closest("[data-need]"); if (n) { s.close(); uploadSheet(p, n.dataset.need); } });
  }
  // Pick photos/documents: tap, drag-and-drop or paste; shows thumbnails; returns the live array of files.
  function filePicker(root, drop, input, thumbs, max = 10) {
    const files = [];
    const draw = () => {
      thumbs.innerHTML = files.map((f, i) => `<div class="t">${/^image\//.test(f.type) ? `<img src="${URL.createObjectURL(f)}" alt="">` : `<span>${esc(f.name)}</span>`}<button type="button" data-rm="${i}" aria-label="Remove">×</button></div>`).join("");
    };
    const add = (list) => {
      for (const f of list) {
        if (files.length >= max) { toast(`Up to ${max} files at a time.`); break; }
        if (f.size > 50 * 1024 * 1024) { toast(`${f.name} is over 50 MB.`, 4000); continue; }
        files.push(f);
      }
      draw();
    };
    drop.addEventListener("click", () => input.click());
    drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
    input.addEventListener("change", () => { add([...input.files]); input.value = ""; });
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => add([...e.dataTransfer.files]));
    root.addEventListener("paste", (e) => { const fs = [...((e.clipboardData && e.clipboardData.files) || [])]; if (fs.length) { e.preventDefault(); add(fs); } });
    thumbs.addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { files.splice(+b.dataset.rm, 1); draw(); } });
    files.clear = () => { files.length = 0; draw(); };
    return files;
  }

  // Two-way conversation on one inspection request (office <-> inspector), with photos and documents.
  async function chatSheet(inspId) {
    let d;
    try { d = await api(`/inspection/${inspId}/messages`); } catch (e) { toast(e.message, 4000); return; }
    const ins = d.inspection;
    const s = sheet(`${ins.kind} · messages`, `
      <div class="chathead">${esc([ins.address, ins.permit_no, ins.inspector_name ? "Inspector: " + ins.inspector_name : ""].filter(Boolean).join(" · "))} ${pill(ins.status)}</div>
      <div class="chat" data-thread></div>
      <div class="composer">
        <div class="thumbs" data-thumbs></div>
        <div class="crow"><button type="button" class="iconbtn attach" data-drop title="Add photos or documents" aria-label="Add photos or documents">${I.clip}</button>
          <input type="file" multiple hidden data-files accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.heic">
          <textarea class="i" rows="1" data-msg placeholder="${isStaff() ? "Message the inspector…" : "Message Septic Specialists…"}"></textarea>
          <button type="button" class="btn primary" data-send>Send</button></div>
        <div class="mini">${isStaff() ? (ins.inspector_name ? `${esc(ins.inspector_name)} gets an email for each message.` : "No inspector picked yet.") : "The office gets an email for each message."}</div></div>`);
    s.el.classList.add("chatsheet");
    const thread = s.el.querySelector("[data-thread]"), ta = s.el.querySelector("[data-msg]"), send = s.el.querySelector("[data-send]");
    const files = filePicker(s.el, s.el.querySelector("[data-drop]"), s.el.querySelector("[data-files]"), s.el.querySelector("[data-thumbs]"));
    const fileHtml = (f) => /^image\//.test(f.mime || "")
      ? `<a class="ph" href="/api/permits/doc/${f.id}" target="_blank" rel="noopener"><img src="/api/permits/doc/${f.id}" alt="${esc(f.name)}" loading="lazy"></a>`
      : `<a class="fl" href="/api/permits/doc/${f.id}" target="_blank" rel="noopener">${I.doc} ${esc(f.name)}</a>`;
    const draw = (data) => {
      const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
      const i = data.inspection;
      const req = `<div class="msg sys"><div class="bub"><b>${esc(i.kind)} requested</b>${i.requested_by ? ` by ${esc(i.requested_by)}` : ""} · ${when(i.created_at)}
        ${i.preferred_date ? `<br>Preferred date: ${day(i.preferred_date)}` : ""}${i.scheduled_date ? `<br>Scheduled: ${day(i.scheduled_date)}` : ""}
        ${i.request_notes ? `<div class="txt">${esc(i.request_notes)}</div>` : ""}
        ${data.request_files.length ? `<div class="files">${data.request_files.map(fileHtml).join("")}</div>` : ""}</div></div>`;
      thread.innerHTML = req + (data.messages.length ? data.messages.map((m) => `<div class="msg ${m.mine ? "me" : "them"}">
          <div class="mwho">${m.mine ? "You" : esc(m.user_name || "")}${!m.mine && m.role === "inspector" ? " · inspector" : !m.mine && m.role !== "inspector" ? " · Septic Specialists" : ""} · ${when(m.created_at)}</div>
          <div class="bub">${m.body ? `<div class="txt">${esc(m.body)}</div>` : ""}${m.files.length ? `<div class="files">${m.files.map(fileHtml).join("")}</div>` : ""}</div></div>`).join("")
        : `<div class="empty" style="padding:18px 6px">No messages yet. Ask a question or send a photo; it all stays with this inspection.</div>`);
      if (atBottom || !draw.done) thread.scrollTop = thread.scrollHeight;
      draw.done = true;
    };
    draw(d);
    const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 160) + "px"; };
    ta.addEventListener("input", grow);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer:fine)").matches) { e.preventDefault(); send.click(); } });
    send.addEventListener("click", async () => {
      const body = ta.value.trim();
      if (!body && !files.length) { ta.focus(); return; }
      send.disabled = true; send.textContent = files.length ? "Uploading…" : "Sending…";
      const fd = new FormData(); fd.append("body", body); files.forEach((f) => fd.append("file", f, f.name));
      try {
        await api(`/inspection/${inspId}/messages`, { method: "POST", raw: fd });
        ta.value = ""; grow(); files.clear();
        draw(await api(`/inspection/${inspId}/messages`)); thread.scrollTop = thread.scrollHeight;
      } catch (e) { toast(e.message, 4000); }
      finally { send.disabled = false; send.textContent = "Send"; }
    });
    // Check for replies while the conversation is open.
    const timer = setInterval(async () => {
      if (!document.body.contains(s.el)) { clearInterval(timer); refreshAfterChat(); return; }
      try { draw(await api(`/inspection/${inspId}/messages`)); } catch {}
    }, 15000);
    const watch = new MutationObserver(() => { if (!document.body.contains(s.el)) { watch.disconnect(); clearInterval(timer); refreshAfterChat(); } });
    watch.observe(document.body, { childList: true });
    if (location.hash.includes("chat=")) history.replaceState(null, "", location.hash.replace(/[?&]chat=\d+/, ""));
    function refreshAfterChat() {
      if (refreshAfterChat.done) return; refreshAfterChat.done = true;
      if (currentRoute() === "insp") showInspections(); else if (S.current && S.current.permit) showPermit(S.current.permit.id);
    }
  }
  function updateInspSheet(i) {
    const o = S.meta.options;
    sheet(`${i.kind}`, `
      <label class="f">Status</label><select class="i" name="status">${opts(o.inspectionStatuses, i.status)}</select>
      <div class="grid2">
        <div><label class="f">Scheduled for</label><input class="i" name="scheduled_date" type="date" value="${esc(i.scheduled_date)}"></div>
        <div><label class="f">Result date</label><input class="i" name="result_date" type="date" value="${esc(i.result_date)}"></div>
      </div>
      ${isStaff() ? `<label class="f">Inspector</label><select class="i" name="inspector_id">${opts(S.meta.inspectors.map((x) => ({ value: x.id, label: x.name })), i.inspector_id, "—")}</select>` : ""}
      <label class="f">Result notes</label><textarea class="i" name="result_notes" placeholder="Corrections needed, OK to cover, etc.">${esc(i.result_notes)}</textarea>
      <p style="font-size:.85rem;color:var(--muted);margin-top:8px">Marking a 1st, 2nd or Final inspection Passed/Failed also updates the permit's inspection stage.</p>`, {
      submit: async (form) => {
        const body = { status: val(form, "status"), scheduled_date: val(form, "scheduled_date"), result_date: val(form, "result_date"), result_notes: val(form, "result_notes") };
        if (isStaff()) body.inspector_id = val(form, "inspector_id") || null;
        await api(`/inspection/${i.id}`, { method: "PATCH", body });
        toast("Inspection updated"); S.permits = null;
        if (currentRoute() === "insp") showInspections(); else showPermit(i.permit_id);
      },
    });
  }
  S.insp = { q: "", view: "Open" };
  async function showInspections() {
    $app.innerHTML = shell("insp", loading());
    const { inspections } = await api("/inspections");
    S.inspections = inspections;
    renderInspections();
  }
  function renderInspections() {
    const all = S.inspections;
    const isOpen = (i) => ["Requested", "Scheduled"].includes(i.status);
    const views = {
      Open: (i) => !i.archived && isOpen(i),
      Results: (i) => !i.archived && !isOpen(i),
      All: (i) => !i.archived,
      Archived: (i) => !!i.archived,
    };
    const f = S.insp;
    const matches = (i) => {
      if (!views[f.view](i)) return false;
      const q = f.q.trim().toLowerCase();
      if (!q) return true;
      const hay = [i.address, i.permit_no, i.county, i.kind, i.status, i.inspector_name, i.request_notes, i.result_notes, i.system_type].join(" ").toLowerCase();
      return q.split(/\s+/).every((w) => hay.includes(w));
    };
    const row = (i) => `<a class="pc" href="#/p/${i.permit_id}${i.msg_unread ? "?chat=" + i.id : ""}"><div class="row1"><div class="addr">${esc(i.address || i.permit_no || "Permit")}</div>${pill(i.status)}</div>
      <div class="sub">${esc([i.kind, i.permit_no, i.county, i.inspector_name].filter(Boolean).join(" · "))}</div>
      <div class="sub">${esc([i.scheduled_date ? "Scheduled " + day(i.scheduled_date) : "", i.preferred_date && !i.scheduled_date ? "Preferred " + day(i.preferred_date) : "", i.result_date ? "Result " + day(i.result_date) : "", "Requested " + when(i.created_at)].filter(Boolean).join(" · "))}</div>
      ${i.request_notes ? `<div class="last">${esc(i.request_notes)}</div>` : ""}
      ${i.msg_count ? `<div class="sub"><span class="msgchip ${i.msg_unread ? "new" : ""}">${I.chat} ${i.msg_unread ? `${i.msg_unread} new message${i.msg_unread > 1 ? "s" : ""}` : `${i.msg_count} message${i.msg_count > 1 ? "s" : ""}`}</span></div>` : ""}</a>`;
    const listHtml = () => { const l = all.filter(matches); return l.length ? l.map(row).join("") : `<div class="empty">${f.q ? "Nothing matches your search." : f.view === "Archived" ? "Nothing archived." : "No inspections here."}</div>`; };
    $app.innerHTML = shell("insp", `
      <div class="pagehead"><h1>Inspections</h1><div class="search"><span>${I.search}</span><input class="i" id="iq" type="search" placeholder="Search address, permit #, county…" value="${esc(f.q)}"></div></div>
      ${!isStaff() ? `<p style="color:var(--muted);margin:-6px 0 12px">Inspections Septic Specialists has requested from you. Open one to schedule it, record the result or upload your report.</p>` : ""}
      <div class="chips" id="ichips">${Object.keys(views).map((v) => `<button class="chip ${f.view === v ? "on" : ""}" data-view="${v}">${v === "Results" ? "Done" : v}<b>${all.filter(views[v]).length}</b></button>`).join("")}</div>
      ${f.view === "Archived" ? `<p style="color:var(--muted);margin:0 0 10px;font-size:.92rem">${isStaff() ? "Inspections on archived permits." : "Permits you've archived. They're still here whenever you need them; open one and tap “Move back” to restore it."}</p>` : ""}
      <div class="list" id="ilist">${listHtml()}</div>`);
    $app.querySelector("#iq").addEventListener("input", (e) => { f.q = e.target.value; $app.querySelector("#ilist").innerHTML = listHtml(); });
    $app.querySelector("#ichips").addEventListener("click", (e) => { const c = e.target.closest("[data-view]"); if (c) { f.view = c.dataset.view; renderInspections(); } });
  }

  /* ---------- more / admin ---------- */
  function showMore() {
    const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
    $app.innerHTML = shell("more", `
      <div class="pagehead"><h1>More</h1></div>
      <div class="card more">
        <div style="padding-bottom:10px"><b>${esc(S.me.name)}</b><br><small style="color:var(--muted)">${esc(S.me.email)} · ${esc(S.me.role)}</small></div>
        ${isStaff() ? `<a class="row" href="#/inspectors"><span>Inspectors<br><small>Names and emails for inspection requests</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="#/users"><span>Logins<br><small>Office staff, crew and inspector accounts</small></span>›</a>` : ""}
        ${isStaff() ? `<a class="row" href="/api/permits/export.csv"><span>Export to spreadsheet<br><small>Download all permits as a CSV file</small></span>↓</a>` : ""}
        ${window.Suggest ? `<button class="row" data-suggest><span>Make a suggestion<br><small>Ideas to make Permit Progress better · add a photo or document</small></span>›</button>
        <a class="row" href="#/suggestions"><span>${isAdmin() ? "All suggestions" : "My suggestions"}<br><small>${isAdmin() ? "What the team has sent, with status and replies" : "What you've sent and the office's reply"}</small></span>›</a>` : ""}
        <button class="row" data-act="pw"><span>Change password</span>›</button>
        ${!standalone ? `<button class="row" data-act="install"><span>Add to home screen<br><small>Use Permit Progress like an app on your phone</small></span>›</button>` : ""}
        <button class="row" data-act="logout" style="color:var(--red)"><span>Log out</span></button>
      </div>`);
    $app.querySelector("main").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "logout") { await api("/auth/logout", { method: "POST" }); S.me = null; S.permits = null; authScreen("login"); }
      if (b.dataset.act === "pw") sheet("Change password", `<label class="f">Current password</label><input class="i" type="password" name="current" autocomplete="current-password">
          <label class="f">New password</label><input class="i" type="password" name="password" autocomplete="new-password" minlength="8">`, {
        submit: async (f) => { await api("/auth/password", { method: "POST", body: { current: val(f, "current"), password: val(f, "password") } }); toast("Password changed"); } });
      if (b.dataset.act === "install") {
        if (S.installPrompt) { S.installPrompt.prompt(); S.installPrompt = null; return; }
        sheet("Add to home screen", `<p><b>iPhone / iPad (Safari):</b> tap the Share button <span style="font-size:1.2em">⬆︎</span>, then <b>Add to Home Screen</b>.</p>
          <p style="margin-top:12px"><b>Android (Chrome):</b> tap the ⋮ menu, then <b>Add to Home screen</b> or <b>Install app</b>.</p>
          <p style="margin-top:12px;color:var(--muted)">It opens full-screen like an app and stays logged in.</p>`);
      }
    });
  }
  async function showInspectors() {
    $app.innerHTML = shell("more", loading());
    const { inspectors } = await api("/inspectors");
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a>
      <div class="pagehead"><h1 class="grow">Inspectors</h1><button class="btn primary" data-act="add">${I.plus} Add</button></div>
      <div class="search" style="margin-bottom:12px"><span>${I.search}</span><input class="i" id="insq" type="search" placeholder="Search name, email, county…"></div>
      <div class="list" id="inslist">${inspectors.map((i) => `<button class="pc" style="text-align:left;cursor:pointer;font:inherit" data-act="edit" data-id="${i.id}" data-hay="${esc([i.name, i.email, i.phone, i.county, i.kind].join(" ").toLowerCase())}">
        <div class="row1"><div class="addr">${esc(i.name)}</div><span class="pill ${i.active ? "s-finalized" : ""}">${esc(i.kind)}${i.active ? "" : " · inactive"}</span></div>
        <div class="sub">${esc([i.email || "No email – requests will only be logged", i.phone, i.county].filter(Boolean).join(" · "))}</div></button>`).join("")}</div>`);
    const form = (i = { active: 1, kind: "Private" }) => sheet(i.id ? "Edit inspector" : "Add inspector", `
      <label class="f">Name</label><input class="i" name="name" value="${esc(i.name)}" placeholder="e.g. Anna Hall – private inspector">
      <div class="grid2"><div><label class="f">Type</label><select class="i" name="kind">${opts(["Private", "DOH"], i.kind)}</select></div>
      <div><label class="f">County (DOH)</label><input class="i" name="county" value="${esc(i.county)}"></div></div>
      <label class="f">Email for inspection requests</label><input class="i" name="email" type="email" value="${esc(i.email)}">
      <label class="f">Phone</label><input class="i" name="phone" type="tel" value="${esc(i.phone)}">
      <label class="check"><input type="checkbox" name="active" ${i.active ? "checked" : ""}> Active</label>`, {
      submit: async (f) => {
        const body = { name: val(f, "name"), kind: val(f, "kind"), county: val(f, "county"), email: val(f, "email"), phone: val(f, "phone"), active: val(f, "active") };
        await api(i.id ? `/inspectors/${i.id}` : "/inspectors", { method: i.id ? "PATCH" : "POST", body });
        S.meta = await api("/meta"); showInspectors();
      } });
    $app.querySelector("#insq").addEventListener("input", (e) => {
      const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
      $app.querySelectorAll("#inslist [data-hay]").forEach((el) => { el.style.display = words.every((w) => el.dataset.hay.includes(w)) ? "" : "none"; });
    });
    $app.querySelector("main").addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "add") form();
      if (b.dataset.act === "edit") form(inspectors.find((i) => i.id === +b.dataset.id));
    });
  }
  async function showUsers() {
    $app.innerHTML = shell("more", loading());
    const { users } = await api("/users");
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a>
      <div class="pagehead"><h1 class="grow">Logins</h1><button class="btn primary" data-act="add">${I.plus} Add</button></div>
      <div class="list">${users.map((u) => `<button class="pc" style="text-align:left;cursor:pointer;font:inherit" data-act="edit" data-id="${u.id}">
        <div class="row1"><div class="addr">${esc(u.name)}</div><span class="pill ${u.active ? "s-finalized" : ""}">${esc(u.role)}${u.active ? "" : " · off"}</span></div>
        <div class="sub">${esc(u.email)}${u.inspector_name ? " · " + esc(u.inspector_name) : ""}</div></button>`).join("")}</div>
      <p style="color:var(--muted);font-size:.9rem;margin-top:16px"><b>Admin</b>: everything, including logins. <b>Staff</b>: all permits, uploads and inspection requests. <b>Inspector</b>: only sees permits with inspections requested from them, and can schedule, record results and upload reports.</p>`);
    const form = (u = { role: "staff", active: 1 }) => {
      const s = sheet(u.id ? "Edit login" : "Add login", `
        <label class="f">Name</label><input class="i" name="name" value="${esc(u.name)}">
        <label class="f">Email</label><input class="i" name="email" type="email" value="${esc(u.email)}" ${u.id ? "disabled" : ""}>
        <label class="f">Role</label><select class="i" name="role">${opts([{ value: "staff", label: "Office staff" }, { value: "admin", label: "Admin" }, { value: "inspector", label: "Inspector" }, { value: "crew", label: "Installer / Tech (inventory only)" }, { value: "driver", label: "Truck driver (receipts only)" }], u.role)}</select>
        <div id="insWrap"><label class="f">Which inspector</label><select class="i" name="inspector_id">${opts(S.meta.inspectors.map((i) => ({ value: i.id, label: i.name })), u.inspector_id, "—")}</select></div>
        <label class="f">${u.id ? "New password (leave blank to keep)" : "Starting password"}</label><input class="i" name="password" type="text" autocomplete="off" placeholder="8+ characters">
        ${u.id ? `<label class="check"><input type="checkbox" name="active" ${u.active ? "checked" : ""}> Can log in</label>` : ""}
        <p style="font-size:.85rem;color:var(--muted);margin-top:8px">Share the password with them directly. They can change it under More → Change password, or use "Forgot password" on the login screen.</p>`, {
        submit: async (f) => {
          const body = { name: val(f, "name"), email: val(f, "email"), role: val(f, "role"), inspector_id: val(f, "inspector_id"), password: val(f, "password"), active: u.id ? val(f, "active") : true };
          await api(u.id ? `/users/${u.id}` : "/users", { method: u.id ? "PATCH" : "POST", body });
          showUsers();
        } });
      const role = s.el.elements.role, w = s.el.querySelector("#insWrap");
      const sync = () => w.classList.toggle("hidden", role.value !== "inspector");
      role.addEventListener("change", sync); sync();
    };
    $app.querySelector("main").addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "add") form();
      if (b.dataset.act === "edit") form(users.find((u) => u.id === +b.dataset.id));
    });
  }

  /* ---------- router ---------- */
  function currentRoute() {
    const h = location.hash.replace(/^#/, "") || "/";
    if (h.startsWith("/p/")) return "permit";
    if (h.startsWith("/inspections")) return "insp";
    if (h.startsWith("/more")) return "more";
    if (h.startsWith("/inspectors")) return "inspectors";
    if (h.startsWith("/users")) return "users";
    if (h.startsWith("/suggestions")) return "suggestions";
    return "list";
  }
  async function route() {
    const h = location.hash.replace(/^#/, "") || "/";
    const reset = h.match(/^\/reset\/([0-9a-f]{64})$/);
    if (reset) return authScreen("reset", { token: reset[1] });
    if (!S.me) return boot();
    window.scrollTo(0, 0);
    try {
      const r = currentRoute();
      if (r === "permit") {
        const pid = parseInt(h.split("/")[2], 10), chat = (h.match(/[?&]chat=(\d+)/) || [])[1];
        await showPermit(pid);
        if (chat && S.current && S.current.permit && S.current.permit.id === pid) chatSheet(+chat);
        return;
      }
      if (r === "insp") return await showInspections();
      if (r === "more") return showMore();
      if (r === "inspectors") return await showInspectors();
      if (r === "users") return await showUsers();
      if (r === "suggestions") { $app.innerHTML = shell("more", `<div id="sgl"></div>`); return window.Suggest.list(document.getElementById("sgl")); }
      return await showList();
    } catch (e) { if (S.me) toast(e.message, 4000); }
  }
  async function boot() {
    const h = location.hash.replace(/^#/, "");
    if (/^\/reset\//.test(h)) return route();
    let st;
    try { st = await api("/auth/status"); }
    catch (e) { $app.innerHTML = `<div class="auth"><div class="card"><h1>Can't connect</h1><p class="c" style="margin-top:8px">${esc(e.message)}</p><button class="btn primary block" onclick="location.reload()">Try again</button></div></div>`; return; }
    if (st.needsSetup) return authScreen("setup");
    if (!st.user) return authScreen("login");
    S.me = st.user;
    if (S.me.role === "crew") { location.replace("/inventory/"); return; }
    if (S.me.role === "driver") { location.replace("/driver/"); return; }
    S.meta = await api("/meta");
    route();
  }
  window.addEventListener("hashchange", route);
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installPrompt = e; });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/permits/sw.js", { scope: "/permits/" }).catch(() => {});
  boot();
})();
