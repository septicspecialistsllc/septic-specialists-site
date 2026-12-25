/* Septic Specialists – Staff app.
   Each employee's dashboard (hours from uAttend, pay stubs, jobs, time off, training, records),
   and for the office: the team, time-off approvals, pay stub import and each login's app access.
   Talks to /api/staff/* (worker/staff.js) and uses the shared team logins (/api/permits/auth/*). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, opts: null, people: null };

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value ?? o.id : o; const l = typeof o === "object" ? o.label ?? o.name : o;
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const pad = (n) => String(n).padStart(2, "0");
  const addDays = (s, n) => { const d = new Date(s + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const fmtDay = (s, o = { weekday: "short", month: "short", day: "numeric" }) => (s ? new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { ...o, timeZone: "UTC" }) : "");
  const fmtDate = (s) => fmtDay(s, { month: "short", day: "numeric", year: "numeric" });
  const range = (a, b) => (!a ? "" : !b || a === b ? fmtDate(a) : `${fmtDay(a, { month: "short", day: "numeric" })} – ${fmtDate(b)}`);
  const fmtDT = (s) => { if (!s) return ""; const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z"); return isNaN(d) ? s : d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }); };
  const hm = (s) => { if (!s) return ""; const [h, m] = s.slice(11, 16).split(":").map(Number); return `${((h + 11) % 12) + 1}${m ? ":" + pad(m) : ""}${h < 12 ? "am" : "pm"}`; };
  const hrs = (n) => (n === null || n === undefined ? "–" : (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }));
  const money = (v) => (v === null || v === undefined || v === "" ? "" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const today = () => (S.me && S.me.today) || new Date().toISOString().slice(0, 10);
  const initials = (n) => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
  const roleLabel = (r) => ({ admin: "Admin", staff: "Office", crew: "Installer / Tech", driver: "Driver", inspector: "Inspector" }[r] || r);
  const mapLink = (a) => (a ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}` : "");
  const fileUrl = (id, dl) => `/api/staff/file/${id}${dl ? "?dl=1" : ""}`;
  const manage = () => S.me && S.me.manage;
  const admin = () => S.me && S.me.admin;

  const I = {
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m15 5-7 7 7 7"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m9 5 7 7-7 7"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11 12 4l9 7v9h-6v-6H9v6H3z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    money: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    cert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="9" r="5"/><path d="m9 13-2 8 5-3 5 3-2-8"/></svg>',
    people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6 6 0 0 1 3.5 5.5"/></svg>',
    me: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  };

  async function api(path, { method = "GET", body, raw, base = "/api/staff" } = {}) {
    const res = await fetch(base + path, {
      method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {},
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && base === "/api/staff") { S.me = null; login(); throw new Error(data.error || "Please log in."); }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  const apiAuth = (path, o = {}) => api(path, { ...o, base: "/api/permits/auth" });
  function toast(msg, ms = 2600) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), ms); }
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;
  const field = (label, html) => `<div><label class="f">${label}</label>${html}</div>`;
  const inp = (name, val = "", extra = "") => `<input class="i" name="${name}" value="${esc(val ?? "")}" ${extra}>`;
  const ta = (name, val = "", extra = "") => `<textarea class="i" name="${name}" ${extra}>${esc(val ?? "")}</textarea>`;

  function sheet(title, inner, { submit, submitLabel = "Save", danger, onOpen, wide, foot } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate ${wide ? 'style="width:min(760px,100%)"' : ""}><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${foot !== undefined ? `<div class="foot">${foot}</div>` : submit ? `<div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    const close = () => { scrim.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form");
    const err = (m) => { form.querySelector(".errbox").innerHTML = m ? `<div class="err">${esc(m)}</div>` : ""; };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!submit) return;
      const btn = e.submitter || form.querySelector("button[type=submit]");
      err(""); btn.disabled = true;
      try { const r = await submit(Object.fromEntries(new FormData(form)), form, btn); if (r !== false) close(); }
      catch (x) { err(x.message); }
      finally { btn.disabled = false; }
    });
    document.body.appendChild(scrim);
    document.body.style.overflow = "hidden";
    onOpen && onOpen(form, close, err);
    return { form, close, err };
  }

  /* ---------- shell ---------- */
  function shell(active, inner) {
    const mg = manage(), uid = S.me.user.id;
    const nav = mg
      ? [["#/team", "team", "Team", I.people], ["#/timeoff", "timeoff", "Time off", I.cal], ["#/hours", "hours", "Hours", I.clock], ["#/paystubs", "paystubs", "Pay stubs", I.money], ["#/catalog", "catalog", "Training list", I.cert], [`#/e/${uid}`, "me", "My dashboard", I.me]]
      : [["#/", "me", "My dashboard", I.home]];
    const tabs = mg
      ? nav.filter((n) => n[1] !== "catalog").map((n) => (n[1] === "me" ? [n[0], n[1], "Me", n[3]] : n))
      : [["#/", "overview", "Home", I.home], ["#/hours", "hours", "Hours", I.clock], ["#/pay", "pay", "Pay", I.money], ["#/timeoff", "timeoff", "Time off", I.cal], ["#/training", "training", "Training", I.cert]];
    return `<header class="top"><a href="/portal/" title="Portal" aria-label="Portal" style="display:flex"><img src="/logo-300.webp" alt=""></a><div class="brand">Septic Specialists<small>Staff</small></div>
      <nav>${nav.map(([h, k, l]) => `<a href="${h}" class="${active === k ? "on" : ""}">${l}${k === "timeoff" && S.pending ? ` <span class="nbadge">${S.pending}</span>` : ""}</a>`).join("")}</nav>
      <a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a>
      <div class="spacer"></div><div class="who">${esc(S.me.user.name)}</div></header>
      <main class="${mg ? "wide" : ""}">${inner}</main>
      <nav class="tabs">${tabs.map(([h, k, l, ic]) => `<a href="${h}" class="${active === k ? "on" : ""}">${ic}${l}</a>`).join("")}</nav>`;
  }

  /* ---------- auth ---------- */
  function login(kind = "login") {
    const forms = {
      login: `<h1>Staff</h1><p class="c">Log in with your Septic Specialists team login</p>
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
    form.addEventListener("click", (e) => { const g = e.target.closest("[data-go]"); if (g) login(g.dataset.go); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const box = form.querySelector(".errbox"), btn = form.querySelector("button.primary");
      box.innerHTML = ""; btn.disabled = true;
      const f = Object.fromEntries(new FormData(form));
      try {
        if (kind === "login") { await apiAuth("/login", { method: "POST", body: f }); await boot(); }
        else { await apiAuth("/forgot", { method: "POST", body: f }); box.innerHTML = `<div class="note-info">If that email has a login, a reset link is on its way.</div>`; }
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
  }
  function resetScreen(token) {
    $app.innerHTML = `<div class="auth"><form class="card" novalidate><img class="logo" src="/logo-300.webp" alt="Septic Specialists"><h1>Choose your password</h1>
      <p class="c">At least 8 characters. You'll use it to log in to the team apps.</p>
      <label class="f">New password</label><input class="i" name="password" type="password" autocomplete="new-password" minlength="8" required>
      <label class="f">Type it again</label><input class="i" name="password2" type="password" autocomplete="new-password" required>
      <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Save and log in</button></form></div>`;
    const form = $app.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form)), box = form.querySelector(".errbox");
      if (f.password !== f.password2) { box.innerHTML = `<div class="err">The two passwords don't match.</div>`; return; }
      try { await apiAuth("/reset", { method: "POST", body: { token, password: f.password } }); history.replaceState(null, "", "#/"); await boot(); }
      catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    });
  }

  /* ---------- employee page ---------- */
  const TABS = [["overview", "Overview"], ["hours", "Hours"], ["pay", "Pay stubs"], ["jobs", "Jobs"], ["timeoff", "Time off"], ["training", "Training"], ["records", "Records"], ["documents", "Documents"], ["profile", "Profile"], ["access", "Access"]];

  async function employeePage(uid, tab = "overview", extra = {}) {
    const self = uid === S.me.user.id;
    const activeNav = self ? (manage() ? "me" : tab) : "team";
    $app.innerHTML = shell(activeNav, loading());
    const d = await api(`/e/${uid}`);
    const unsignedTr = d.training.filter((t) => !t.emp_signed_at).length;
    const unackDisc = d.discipline.filter((x) => x.visible && !x.ack_at).length;
    const pendingTo = d.timeoff.filter((t) => t.status === "Pending").length;
    const badge = { training: unsignedTr, records: unackDisc, timeoff: manage() ? pendingTo : 0 };
    const tabs = TABS.filter(([k]) => k !== "access" || manage());
    const p = d.profile || {};
    const sub = [p.job_title, roleLabel(d.user.role), !d.user.active ? "Login turned off" : ""].filter(Boolean).join(" · ");
    $app.querySelector("main").innerHTML = `
      ${!self ? `<a class="back" href="#/team">${I.left} Team</a>` : ""}
      <div class="ehead"><div class="avatar">${esc(initials(d.user.name))}</div><div style="flex:1"><h1>${esc(self ? (manage() ? "My dashboard" : `Hi, ${d.user.name.split(" ")[0]}`) : d.user.name)}</h1><div class="sub">${esc(self && !manage() ? sub : sub)}</div></div>
        ${manage() && !self && !p.archived_at && d.user.role !== "inspector" ? `<button type="button" class="btn ghost small" id="archive" style="color:#B3261E;border-color:#E6C9C6">Archive</button>` : ""}</div>
      ${p.archived_at && manage() ? `<div class="note-info" style="margin-bottom:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;background:#FBEAE8;border-color:#E6C9C6"><div style="flex:1;min-width:220px"><b>Archived</b>${p.left_on ? `, last day ${esc(fmtDate(p.left_on))}` : ""}${p.left_reason ? ` · ${esc(p.left_reason)}` : ""}<div class="mini">${p.archived_by ? `By ${esc(p.archived_by)}. ` : ""}Login is off and they're off the schedule. Their pay stubs, training and records are kept.</div></div>
        <button type="button" class="btn ghost small" id="restore">Restore</button></div>` : ""}
      <div class="etabs">${tabs.map(([k, l]) => `<a href="#/e/${uid}/${k}" class="${tab === k ? "on" : ""}">${l}${badge[k] ? `<span class="n">${badge[k]}</span>` : ""}</a>`).join("")}</div>
      <div id="tab">${loading()}</div>`;
    const ab = document.getElementById("archive"); if (ab) ab.onclick = () => archiveSheet(d);
    const rb = document.getElementById("restore"); if (rb) rb.onclick = () => sheet(`Restore ${d.user.name}?`, `<p style="margin-top:0">Turns their login back on (same email and password) and puts them back on the CRM schedule.</p>
      ${p.crm_staff_id ? `<label class="check"><input type="checkbox" name="sm8" checked> Turn them back on in ServiceM8 too</label>` : ""}`, {
      submitLabel: "Restore", submit: async (f) => { const r = await api(`/e/${uid}/restore`, { method: "POST", body: { sm8: !!f.sm8 } }); toast(r.sm8 && r.sm8.warning ? r.sm8.warning : "Restored"); employeePage(uid, "access"); },
    });
    const el = document.getElementById("tab");
    const R = { overview, hours: hoursTab, pay: payTab, jobs: jobsTab, timeoff: timeoffTab, training: trainingTab, records: recordsTab, documents: docsTab, profile: profileTab, access: accessTab }[tab] || overview;
    try { await R(d, el, extra); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  const reload = () => route();

  /* overview */
  async function overview(d, el) {
    const uid = d.user.id, owner = d.owner;
    const stub = d.stubs[0];
    const toSign = [
      ...d.discipline.filter((x) => x.visible && !x.ack_at).map((x) => ({ href: `#/e/${uid}/records`, t: `Record: ${x.summary}`, s: fmtDate(x.incident_date) })),
      ...d.training.filter((t) => !t.emp_signed_at).map((t) => ({ href: `#/e/${uid}/training`, t: `Training: ${t.name}`, s: t.trained_on ? fmtDate(t.trained_on) : "" })),
    ];
    const upcomingOff = d.timeoff.filter((t) => t.status !== "Denied");
    el.innerHTML = `
      ${owner && window.SSHelp ? `<div id="helpban"></div><div style="margin-bottom:14px">${window.SSHelp.button()}</div>` : ""}
      <div class="kpis">
        <a class="kpi" href="#/e/${uid}/hours"><b id="kh">…</b><span>Hours this pay period</span><small id="khs"></small></a>
        <a class="kpi" href="#/e/${uid}/jobs"><b id="kj">…</b><span>Next job</span><small id="kjs"></small></a>
        <a class="kpi" href="#/e/${uid}/pay"><b>${stub ? esc(fmtDay(stub.pay_date, { month: "short", day: "numeric" })) : "–"}</b><span>Latest pay stub</span><small>${stub ? (stub.net_pay ? "Net " + money(stub.net_pay) : "Tap to open") : "None yet"}</small></a>
        <a class="kpi ${d.to_sign ? "warn" : ""}" href="#/e/${uid}/${d.discipline.some((x) => x.visible && !x.ack_at) ? "records" : "training"}"><b>${d.to_sign}</b><span>${owner ? "Waiting for your signature" : "Waiting for their signature"}</span></a>
      </div>
      <div class="two"><div>
        ${toSign.length ? `<div class="card"><h3>${owner ? "Needs your signature" : "Not signed yet"} <span class="count">${toSign.length}</span></h3>
          ${toSign.map((x) => `<a class="rowi" href="${x.href}" style="text-decoration:none;color:inherit"><div class="sp"><b>${esc(x.t)}</b><div class="mini">${esc(x.s)}</div></div><span class="pill warn">${owner ? "Sign" : "Waiting"}</span></a>`).join("")}</div>` : ""}
        <div class="card"><h3>Coming up on the schedule <a class="act btn ghost small" href="#/e/${uid}/jobs">All jobs</a></h3><div id="ojobs">${loading()}</div></div>
      </div><div>
        <div class="card"><h3>Time off <a class="act btn ${owner ? "primary" : "ghost"} small" href="#/e/${uid}/timeoff">${owner ? "Request time off" : "Open"}</a></h3>
          <div id="obal"></div>
          ${upcomingOff.length ? upcomingOff.slice(0, 5).map((t) => `<div class="rowi"><div class="sp"><b>${esc(range(t.start_date, t.end_date))}</b><div class="mini">${esc(t.kind)}${t.part_day && t.hours ? ` · ${hrs(t.hours)} hrs` : ""}</div></div>${statusPill(t.status)}</div>`).join("") : `<p class="mini">Nothing requested or coming up.</p>`}</div>
        <div class="card"><h3>Training <a class="act btn ghost small" href="#/e/${uid}/training">Open</a></h3>
          ${d.training.length ? d.training.slice(0, 8).map((t) => `<div class="rowi"><div class="sp"><b>${esc(t.name)}</b><div class="mini">${t.trained_on ? "Trained " + esc(fmtDate(t.trained_on)) : esc(t.status)}</div></div>${trainPill(t, d.today)}</div>`).join("") : `<p class="mini">No training on file yet.</p>`}</div>
      </div></div>`;
    if (owner && window.SSHelp) window.SSHelp.mount(document.getElementById("helpban"));
    api(`/e/${uid}/timecard`).then((t) => {
      const kh = document.getElementById("kh"), ks = document.getElementById("khs");
      if (!kh) return;
      if (!t.connected) { kh.textContent = "–"; ks.textContent = "uAttend not connected"; return; }
      if (!t.linked) { kh.textContent = "–"; ks.textContent = "Not linked to uAttend"; return; }
      kh.textContent = hrs(t.totals.total); ks.textContent = range(t.start, t.end);
      const bal = document.getElementById("obal");
      if (bal && t.accruals.length) bal.innerHTML = `<div class="kpis k3" style="margin-bottom:8px">${t.accruals.map((a) => `<div class="kpi"><b>${hrs(a.available)}</b><span>${esc(a.code)} hrs left</span></div>`).join("")}</div>`;
    }).catch((e) => { const k = document.getElementById("kh"); if (k) { k.textContent = "–"; document.getElementById("khs").textContent = e.message; } });
    api(`/e/${uid}/jobs`).then((j) => {
      const box = document.getElementById("ojobs"); if (!box) return;
      const now = new Date();
      const next = j.visits.filter((v) => !v.checked_out_at && v.end_at.slice(0, 10) >= j.today);
      const kj = document.getElementById("kj"), kjs = document.getElementById("kjs");
      if (!j.linked) { kj.textContent = "–"; kjs.textContent = "Not on the schedule"; box.innerHTML = `<p class="mini">${owner ? "Your login isn't linked to your name on the schedule yet. Ask the office." : "Link them to their schedule name under Profile."}</p>`; return; }
      if (next[0]) { kj.textContent = next[0].start_at.slice(0, 10) === j.today ? hm(next[0].start_at) : fmtDay(next[0].start_at, { weekday: "short" }); kjs.textContent = `#${next[0].job_no ?? ""} ${next[0].customer || ""}`; }
      else { kj.textContent = "–"; kjs.textContent = "Nothing booked"; }
      box.innerHTML = next.length ? next.slice(0, 6).map(visitRow).join("") : `<p class="mini">Nothing booked in the next 3 weeks.</p>`;
      void now;
    }).catch((e) => { const b = document.getElementById("ojobs"); if (b) b.innerHTML = `<p class="mini">${esc(e.message)}</p>`; });
  }
  const statusPill = (s) => `<span class="pill ${s === "Approved" ? "ok" : s === "Pending" ? "warn" : s === "Denied" ? "bad" : ""}">${esc(s)}</span>`;
  function trainPill(t, td) {
    if (t.expires_on && t.expires_on < td) return `<span class="pill bad">Expired</span>`;
    if (t.expires_on && t.expires_on <= addDays(td, 30)) return `<span class="pill warn">Renew by ${esc(fmtDay(t.expires_on, { month: "short", day: "numeric" }))}</span>`;
    if (t.status === "In training") return `<span class="pill info">In training</span>`;
    if (!t.emp_signed_at || !t.signed_off_at) return `<span class="pill warn">${!t.emp_signed_at ? "Needs signature" : "Needs sign-off"}</span>`;
    return `<span class="pill ok">Signed off</span>`;
  }
  const visitRow = (v) => `<div class="rowi"><div class="sp"><b>${esc(fmtDay(v.start_at))} · ${hm(v.start_at)}–${hm(v.end_at)}</b>
      <div class="mini">#${esc(v.job_no ?? "")} ${esc(v.customer || "")}${v.category ? " · " + esc(v.category) : ""}</div>
      ${v.site_address ? `<div class="mini"><a href="${mapLink(v.site_address)}" target="_blank" rel="noopener">${esc(v.site_address)}</a></div>` : ""}</div>
      <div class="acts">${v.checked_out_at ? `<span class="pill ok">Done</span>` : v.checked_in_at ? `<span class="pill info">On site</span>` : ""}<a class="btn ghost small" href="/crm/#/job/${v.job_id}">Job</a></div></div>`;

  /* hours (uAttend) */
  async function hoursTab(d, el, { date } = {}) {
    const uid = d.user.id;
    const t = await api(`/e/${uid}/timecard${date ? `?date=${date}` : ""}`);
    if (!t.connected) { el.innerHTML = `<div class="card"><h3>Hours</h3><p>${manage() ? "uAttend isn't connected yet. Ask uAttend support for an API key, then add it in Cloudflare as the secret <b>UATTEND_API_KEY</b>." : "Hours from the time clock will show here once the office connects uAttend."}</p></div>`; return; }
    if (!t.linked) {
      el.innerHTML = `<div class="card"><h3>Hours</h3>${manage() ? `<p>Pick ${esc(d.user.name)} in uAttend to show their timecards here.</p><div id="ualink">${loading()}</div>` : `<p>Your login isn't linked to your time clock yet. Ask the office.</p>`}</div>`;
      if (manage()) uattendPicker(document.getElementById("ualink"), d, reload);
      return;
    }
    const tot = t.totals, ot = tot.ot1 + tot.ot2, leave = tot.vacation + tot.sick + tot.holiday + tot.other;
    const isCurrent = !t.current_end || (t.end && t.end >= t.current_end);
    const go = (dt) => employeePage(uid, "hours", { date: dt });
    el.innerHTML = `
      <div class="pnav"><button class="btn ghost small" id="pv">${I.left} Earlier</button><b>${esc(range(t.start, t.end))}</b>
        ${!isCurrent ? `<button class="btn ghost small" id="nx">Later ${I.right}</button><button class="btn ghost small" id="cur">This pay period</button>` : `<span class="pill info">This pay period</span>`}
        ${t.locked ? `<span class="pill">Locked</span>` : ""}</div>
      <div class="kpis"><div class="kpi"><b>${hrs(tot.total)}</b><span>Total hours</span></div><div class="kpi"><b>${hrs(tot.regular)}</b><span>Regular</span></div>
        <div class="kpi ${ot ? "warn" : ""}"><b>${hrs(ot)}</b><span>Overtime</span></div><div class="kpi"><b>${hrs(leave)}</b><span>PTO / sick / holiday</span><small>${[tot.vacation && `Vacation ${hrs(tot.vacation)}`, tot.sick && `Sick ${hrs(tot.sick)}`, tot.holiday && `Holiday ${hrs(tot.holiday)}`, tot.other && `Other ${hrs(tot.other)}`].filter(Boolean).join(" · ")}</small></div></div>
      <div class="two"><div><div class="card"><h3>Punches</h3>
        ${t.days.length ? t.days.map((x) => {
          const missing = x.pairs.some((p) => (p.in && !p.out) || (!p.in && p.out));
          return `<div class="day"><div><div class="d">${esc(x.date ? fmtDay(x.date) : x.label)}</div></div>
            <div class="punch">${x.pairs.length ? x.pairs.map((p) => `<div>${esc(p.in || "?")} – ${p.out ? esc(p.out) : `<span class="miss">no punch out</span>`}${p.paycode ? ` <span class="mini">(${esc(p.paycode)})</span>` : ""}</div>`).join("") : `<span class="mini">–</span>`}
              ${missing ? `<div class="mini" style="color:var(--red)">Missing punch, tell the office</div>` : ""}</div><div class="h">${x.total ? hrs(x.total) : ""}</div></div>`;
        }).join("") : `<p class="mini">No punches in this pay period yet.</p>`}</div></div>
      <div>
        ${t.weeks.length > 1 ? `<div class="card"><h3>By week</h3>${t.weeks.map((w, i) => `<div class="rowi"><div class="sp"><b>Week ${i + 1}</b></div><b>${hrs(w)} hrs</b></div>`).join("")}</div>` : ""}
        ${t.accruals.length ? `<div class="card"><h3>Time-off balances</h3><table class="tbl"><tr><th>Type</th><th class="r">Earned</th><th class="r">Used</th><th class="r">Left</th></tr>
          ${t.accruals.map((a) => `<tr><td>${esc(a.code)}</td><td class="r">${hrs(a.accrued)}</td><td class="r">${hrs(a.used)}</td><td class="r"><b>${hrs(a.available)}</b></td></tr>`).join("")}</table></div>` : ""}
        ${t.gross !== null && t.gross !== undefined && t.gross > 0 ? `<div class="card"><h3>Estimated gross pay</h3><p style="font-family:Fraunces,Georgia,serif;font-size:1.6rem;color:var(--forest)">${money(t.gross)}</p><p class="mini">From the time clock, before taxes and deductions. Your pay stub has the final numbers.</p></div>` : ""}
        <div class="card"><p class="mini" style="margin:0">Hours come straight from uAttend. Something wrong? Tell the office so they can fix it in uAttend before payroll.</p>
        ${manage() ? `<button class="btn ghost small" id="relink" style="margin-top:10px">Change uAttend link</button>` : ""}</div>
      </div></div>`;
    document.getElementById("pv").onclick = () => go(addDays(t.start, -1));
    const nx = document.getElementById("nx"); if (nx) nx.onclick = () => go(addDays(t.end, 1));
    const cur = document.getElementById("cur"); if (cur) cur.onclick = () => go(null);
    const rl = document.getElementById("relink");
    if (rl) rl.onclick = () => { const s = sheet("Link to uAttend", `<div id="ualink">${loading()}</div>`); uattendPicker(s.form.querySelector("#ualink"), d, () => { s.close(); reload(); }); };
  }
  async function uattendPicker(box, d, done) {
    try {
      const { users } = await api("/uattend/users");
      const nm = d.user.name.toLowerCase(), em = (d.user.email || "").toLowerCase();
      const guess = users.find((u) => u.email && u.email.toLowerCase() === em) || users.find((u) => u.name.toLowerCase() === nm);
      box.innerHTML = `<select class="i" id="uasel">${opts(users.map((u) => ({ value: u.id, label: `${u.name}${u.payroll ? " · #" + u.payroll : ""}${u.active ? "" : " (inactive)"}` })), d.profile.uattend_user_id || (guess && guess.id), "— Not linked —")}</select>
        <button class="btn primary small" id="uasave" style="margin-top:10px">Save link</button>`;
      box.querySelector("#uasave").onclick = async () => { await api(`/e/${d.user.id}/profile`, { method: "PATCH", body: { uattend_user_id: box.querySelector("#uasel").value || null } }); toast("Linked"); done(); };
    } catch (e) { box.innerHTML = `<p class="mini">${esc(e.message)}</p>`; }
  }

  /* pay stubs */
  async function payTab(d, el) {
    const uid = d.user.id;
    const { files } = await api(`/e/${uid}/files?kind=paystub`);
    el.innerHTML = `<div class="card"><h3>Pay stubs ${manage() ? `<button class="act btn primary small" id="up">${I.plus} Add a pay stub</button>` : ""}</h3>
      ${files.length ? files.map((f) => `<div class="rowi"><div class="sp"><b>${esc(fmtDate(f.pay_date))}${d.owner && !f.viewed_at ? ` <span class="pill warn">New</span>` : ""}</b>
          <div class="mini">${esc([f.period_start ? "Pay period " + range(f.period_start, f.period_end) : "", f.net_pay ? "Net pay " + money(f.net_pay) : ""].filter(Boolean).join(" · "))}</div></div>
          <div class="acts"><a class="btn ghost small" href="${fileUrl(f.id)}" target="_blank" rel="noopener">Open</a><a class="btn ghost small" href="${fileUrl(f.id, 1)}">Download</a>
          ${manage() ? `<button class="btn danger small" data-del="${f.id}">Remove</button>` : ""}</div></div>`).join("")
        : `<p class="mini">${d.owner ? "No pay stubs here yet. The office adds them after each payroll." : "No pay stubs uploaded yet."}</p>`}
      <p class="mini" style="margin-top:12px">Pay stubs, W-2s and year-to-date totals are also in <a href="${esc(S.me.workforce_url)}" target="_blank" rel="noopener">QuickBooks Workforce</a>${d.owner ? " if the office sent you an invite" : ""}.</p></div>`;
    el.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { if (!confirm("Remove this pay stub?")) return; await api(`/file/${b.dataset.del}`, { method: "DELETE" }); reload(); });
    const up = document.getElementById("up");
    if (up) up.onclick = () => sheet(`Pay stub for ${d.user.name}`, `
      <label class="f">PDF from QuickBooks</label><input class="i" type="file" name="file" accept="application/pdf,image/*" required>
      <div class="grid2">${field("Pay date", inp("pay_date", "", 'type="date" required'))}${field("Net pay (optional)", inp("net_pay", "", 'inputmode="decimal"'))}</div>
      <div class="grid2">${field("Period start", inp("period_start", "", 'type="date"'))}${field("Period end", inp("period_end", "", 'type="date"'))}</div>
      <label class="check"><input type="checkbox" name="notify" value="1" checked> Email ${esc(d.user.name.split(" ")[0])} that it's ready</label>
      <p class="mini">Several employees at once? Use <a href="#/paystubs">Pay stubs → Import</a> with the PDF QuickBooks prints for the whole payroll.</p>`, {
      submitLabel: "Upload",
      submit: async (f, form) => {
        const fd = new FormData(form); fd.set("kind", "paystub"); if (!form.notify.checked) fd.delete("notify");
        await api(`/e/${uid}/files`, { method: "POST", raw: fd }); toast("Pay stub added"); reload();
      },
    });
  }

  /* jobs */
  async function jobsTab(d, el) {
    const j = await api(`/e/${d.user.id}/jobs`);
    if (!j.linked) { el.innerHTML = `<div class="card"><h3>Jobs</h3><p>${d.owner ? "Your login isn't linked to your name on the schedule yet. Ask the office." : `Link ${esc(d.user.name)} to their name on the schedule under <a href="#/e/${d.user.id}/profile">Profile</a>.`}</p></div>`; return; }
    const td = j.today;
    const todayV = j.visits.filter((v) => v.start_at.slice(0, 10) === td);
    const next = j.visits.filter((v) => v.start_at.slice(0, 10) > td);
    const past = j.visits.filter((v) => v.start_at.slice(0, 10) < td).reverse();
    el.innerHTML = `<div class="two"><div>
        <div class="card"><h3>Today <span class="count">${todayV.length}</span></h3>${todayV.length ? todayV.map(visitRow).join("") : `<p class="mini">Nothing booked today.</p>`}</div>
        <div class="card"><h3>Next 3 weeks <span class="count">${next.length}</span></h3>${next.length ? next.map(visitRow).join("") : `<p class="mini">Nothing booked yet.</p>`}</div>
      </div><div>
        ${j.queued.length ? `<div class="card"><h3>Assigned to ${d.owner ? "you" : "them"} (not booked yet) <span class="count">${j.queued.length}</span></h3>
          ${j.queued.map((q) => `<div class="rowi"><div class="sp"><b>#${esc(q.job_no ?? "")} ${esc(q.customer || "")}</b><div class="mini">${esc([q.queue, q.status, q.queue_until ? "due " + fmtDay(q.queue_until) : ""].filter(Boolean).join(" · "))}</div><div class="mini">${esc(q.site_address || "")}</div></div><a class="btn ghost small" href="/crm/#/job/${q.job_id}">Job</a></div>`).join("")}</div>` : ""}
        <div class="card"><h3>Last 7 days <span class="count">${past.length}</span></h3>${past.length ? past.map(visitRow).join("") : `<p class="mini">Nothing in the last week.</p>`}</div>
      </div></div>`;
  }

  /* time off */
  async function timeoffTab(d, el, { open } = {}) {
    const uid = d.user.id;
    const [{ timeoff }, tc] = await Promise.all([api(`/e/${uid}/timeoff`), api(`/e/${uid}/timecard`).catch(() => null)]);
    const bal = tc && tc.linked && tc.accruals && tc.accruals.length ? tc.accruals : null;
    el.innerHTML = `
      ${bal ? `<div class="kpis k3">${bal.map((a) => `<div class="kpi"><b>${hrs(a.available)}</b><span>${esc(a.code)} hours left</span><small>Used ${hrs(a.used)} of ${hrs(a.accrued)}</small></div>`).join("")}</div>` : ""}
      <div class="card"><h3>Time off <button class="act btn primary small" id="req">${I.plus} ${d.owner ? "Request time off" : "Add time off"}</button></h3>
      ${timeoff.length ? timeoff.map((t) => toRow(t, d)).join("") : `<p class="mini">No requests yet.</p>`}</div>`;
    el.querySelector("#req").onclick = () => timeoffSheet(d);
    wireTimeoff(el, d);
    if (open) { const t = timeoff.find((x) => x.id === +open); if (t && manage()) decideSheet(t.id); }
  }
  function toRow(t, d, showName) {
    const own = d && d.owner;
    const canCancel = (own && (t.status === "Pending" || (t.status === "Approved" && t.start_date > today()))) || (manage() && t.status !== "Cancelled");
    return `<div class="rowi"><div class="sp"><b>${showName ? esc(t.employee) + " · " : ""}${esc(range(t.start_date, t.end_date))}</b>
      <div class="mini">${esc(t.kind)}${t.part_day ? ` · part day${t.hours ? ` (${hrs(t.hours)} hrs)` : ""}` : ""}${t.files ? ` · ${t.files} file${t.files > 1 ? "s" : ""}` : ""}</div>
      ${t.note ? `<div class="mini pre">“${esc(t.note)}”</div>` : ""}
      ${t.decided_by && t.status !== "Pending" ? `<div class="mini">${esc(t.status)} by ${esc(t.decided_by)} ${esc(fmtDT(t.decided_at))}${t.decision_note ? ` — ${esc(t.decision_note)}` : ""}</div>` : ""}</div>
      <div class="acts">${statusPill(t.status)}
        ${manage() && t.status === "Pending" ? `<button class="btn primary small" data-decide="${t.id}">Review</button>` : manage() || t.files ? `<button class="btn ghost small" data-decide="${t.id}">Open</button>` : ""}
        ${own && t.status === "Pending" ? `<button class="btn ghost small" data-addfile="${t.id}">Add a note/file</button>` : ""}
        ${canCancel && t.status !== "Denied" ? `<button class="btn ghost small" data-cancel="${t.id}">Cancel</button>` : ""}</div></div>`;
  }
  function wireTimeoff(el, d) {
    el.querySelectorAll("[data-decide]").forEach((b) => b.onclick = () => decideSheet(+b.dataset.decide));
    el.querySelectorAll("[data-cancel]").forEach((b) => b.onclick = async () => {
      if (!confirm("Cancel this time off?")) return;
      try { await api(`/timeoff/${b.dataset.cancel}`, { method: "PATCH", body: { status: "Cancelled" } }); toast("Cancelled"); reload(); } catch (e) { toast(e.message); }
    });
    el.querySelectorAll("[data-addfile]").forEach((b) => b.onclick = () => fileSheet(d.user.id, "timeoff", +b.dataset.addfile, "Add a file to your request", "A doctor's note, a court notice, anything the office should see."));
  }
  function timeoffSheet(d, uids) {
    const self = d && d.owner;
    sheet(self ? "Request time off" : "Add time off", `
      ${uids ? field("Employee", `<select class="i" name="uid" required>${opts(uids, "", "Pick someone")}</select>`) : ""}
      ${field("Type", `<select class="i" name="kind">${opts(S.opts.timeoff_kinds, "Vacation / PTO")}</select>`)}
      <div class="grid2">${field("First day off", inp("start_date", "", 'type="date" required'))}${field("Last day off", inp("end_date", "", 'type="date"'))}</div>
      <label class="check"><input type="checkbox" name="part_day" value="1" id="pd"> Part of a day</label>
      <div id="hrsbox" class="hidden">${field("Hours off", inp("hours", "", 'inputmode="decimal" placeholder="e.g. 4"'))}</div>
      ${field("Note for the office (optional)", ta("note", "", 'rows="3" placeholder="Doctor\'s appointment, family trip…"'))}
      ${self ? field("Attach a file (optional)", `<input class="i" type="file" name="file" accept="application/pdf,image/*">`) : ""}
      ${manage() && !self ? `<label class="check"><input type="checkbox" name="approve" value="1" checked> Already approved</label>` : ""}`, {
      submitLabel: self ? "Send request" : "Save",
      onOpen: (form) => { form.querySelector("#pd").onchange = (e) => form.querySelector("#hrsbox").classList.toggle("hidden", !e.target.checked); },
      submit: async (f, form) => {
        const uid = uids ? +f.uid : d.user.id;
        if (!uid) throw new Error("Pick someone.");
        const r = await api(`/e/${uid}/timeoff`, { method: "POST", body: { kind: f.kind, start_date: f.start_date, end_date: f.end_date || f.start_date, part_day: !!f.part_day, hours: f.hours, note: f.note, approve: !!f.approve } });
        const file = form.file && form.file.files[0];
        if (file) { const fd = new FormData(); fd.set("kind", "timeoff"); fd.set("ref_id", r.id); fd.append("file", file); await api(`/e/${uid}/files`, { method: "POST", raw: fd }).catch((e) => toast(e.message)); }
        toast(self ? "Request sent to the office" : "Saved"); reload();
      },
    });
  }
  async function decideSheet(id) {
    const r = await api(`/timeoff/${id}`).catch((e) => { toast(e.message); return null; });
    if (!r) return;
    const t = r.timeoff;
    const body = `<div class="kv"><span>Employee</span><b>${esc(t.employee)}</b><span>Dates</span><b>${esc(range(t.start_date, t.end_date))}</b><span>Type</span><b>${esc(t.kind)}${t.part_day ? ` · part day${t.hours ? ` (${hrs(t.hours)} hrs)` : ""}` : ""}</b>
        <span>Status</span><b>${esc(t.status)}</b><span>Asked</span><b>${esc(fmtDT(t.created_at))}</b></div>
      ${t.note ? `<div class="statement pre">${esc(t.note)}</div>` : ""}
      ${r.files.length ? `<div class="fl">${r.files.map((f) => `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener">${I.file}${esc(f.name)}</a>`).join("")}</div>` : ""}
      ${manage() ? `<label class="f">Booked on the schedule during these days</label>${r.conflicts.length ? r.conflicts.map((v) => `<div class="mini">• ${esc(fmtDay(v.start_at))} ${hm(v.start_at)} — #${esc(v.job_no ?? "")} ${esc(v.customer || "")}, ${esc(v.site_address || "")}</div>`).join("") + `<div class="note-info">Approving doesn't move these jobs. Rebook them on the Dispatch board.</div>` : `<div class="mini">Nothing booked.</div>`}
        <label class="f">Also off or asking</label>${r.overlaps.length ? r.overlaps.map((o) => `<div class="mini">• ${esc(o.employee)}: ${esc(range(o.start_date, o.end_date))} (${esc(o.status)})</div>`).join("") : `<div class="mini">Nobody else.</div>`}
        ${field("Note to the employee (optional)", ta("decision_note", t.decision_note || "", 'rows="2"'))}` : ""}`;
    const pending = t.status === "Pending";
    sheet("Time-off request", body, {
      foot: manage() && pending ? `<button type="button" class="btn ghost" data-close>Close</button><button class="btn danger" type="submit" name="s" value="Denied">Deny</button><button class="btn primary" type="submit" name="s" value="Approved">Approve</button>`
        : manage() && t.status === "Approved" ? `<button type="button" class="btn ghost" data-close>Close</button><button class="btn danger" type="submit" name="s" value="Denied">Change to denied</button>`
        : manage() && t.status === "Denied" ? `<button type="button" class="btn ghost" data-close>Close</button><button class="btn primary" type="submit" name="s" value="Approved">Change to approved</button>`
        : `<button type="button" class="btn ghost" data-close>Close</button>`,
      submit: async (f, form, btn) => {
        await api(`/timeoff/${id}`, { method: "PATCH", body: { status: btn.value, decision_note: f.decision_note } });
        toast(btn.value === "Approved" ? "Approved — they'll get an email" : "Denied — they'll get an email"); reload();
      },
    });
  }

  /* training */
  async function trainingTab(d, el) {
    const uid = d.user.id;
    const { training, today: td } = await api(`/e/${uid}/training`);
    const files = training.some((t) => t.files) ? (await api(`/e/${uid}/files?kind=training`)).files : [];
    el.innerHTML = `<div class="card"><h3>Training & sign-offs ${manage() ? `<button class="act btn primary small" id="add">${I.plus} Add training</button>` : ""}</h3>
      ${training.length ? training.map((t) => `<div class="rowi"><div class="sp"><b>${esc(t.name)}</b>
          <div class="mini">${esc([t.category, t.status === "In training" ? "In training" : t.trained_on ? "Trained " + fmtDate(t.trained_on) : "", t.trainer ? "by " + t.trainer : "", t.expires_on ? (t.expires_on < td ? "Expired " : "Good until ") + fmtDate(t.expires_on) : ""].filter(Boolean).join(" · "))}</div>
          ${t.notes ? `<div class="mini pre">${esc(t.notes)}</div>` : ""}
          <div class="signed" style="margin-top:4px">${t.emp_signed_at ? `✓ ${esc(t.emp_sig_name)} signed ${esc(fmtDT(t.emp_signed_at))}` : `<span style="color:var(--amber)">Employee hasn't signed yet</span>`}</div>
          <div class="signed">${t.signed_off_at ? `✓ Signed off by ${esc(t.signed_off_by)} ${esc(fmtDT(t.signed_off_at))}` : `<span style="color:var(--amber)">Not signed off by the office yet</span>`}</div>
          <div class="fl">${files.filter((f) => f.ref_id === t.id).map((f) => `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener">${I.file}${esc(f.name)}</a>`).join("")}</div></div>
        <div class="acts">${trainPill(t, td)}
          ${d.owner && !t.emp_signed_at ? `<button class="btn primary small" data-sign="${t.id}">Sign</button>` : ""}
          ${manage() ? `${!t.signed_off_at ? `<button class="btn dark small" data-off="${t.id}">Sign off</button>` : ""}<button class="btn ghost small" data-edit="${t.id}">Edit</button><button class="btn ghost small" data-file="${t.id}">Attach</button>` : ""}</div></div>`).join("")
        : `<p class="mini">${d.owner ? "No training on file yet." : "No training on file yet. Add what they've been trained to do."}</p>`}</div>`;
    const byId = (id) => training.find((t) => t.id === +id);
    el.querySelectorAll("[data-sign]").forEach((b) => b.onclick = () => {
      const t = byId(b.dataset.sign);
      sheet("Sign for your training", `<p><b>${esc(t.name)}</b>${t.trained_on ? ` · ${esc(fmtDate(t.trained_on))}` : ""}${t.trainer ? ` · trainer ${esc(t.trainer)}` : ""}</p>
        <div class="statement">I confirm I received this training, I understand it, and I'll follow it on the job. If I'm ever unsure, I'll ask before doing the work.</div>
        ${field("Type your full name to sign", inp("sig_name", S.me.user.name, 'autocomplete="name" required'))}`, {
        submitLabel: "Sign", submit: async (f) => { await api(`/training/${t.id}`, { method: "PATCH", body: { employee_sign: true, sig_name: f.sig_name } }); toast("Signed"); reload(); },
      });
    });
    el.querySelectorAll("[data-off]").forEach((b) => b.onclick = async () => {
      if (!confirm(`Sign off that ${d.user.name} is trained on “${byId(b.dataset.off).name}”?`)) return;
      await api(`/training/${b.dataset.off}`, { method: "PATCH", body: { sign_off: true } }); toast("Signed off"); reload();
    });
    el.querySelectorAll("[data-file]").forEach((b) => b.onclick = () => fileSheet(uid, "training", +b.dataset.file, "Attach a certificate", "A certificate, card, test or sign-in sheet."));
    el.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => {
      const t = byId(b.dataset.edit);
      sheet(`Edit: ${t.name}`, `${field("Status", `<select class="i" name="status">${opts(["Trained", "In training"], t.status)}</select>`)}
        <div class="grid2">${field("Trained on", inp("trained_on", t.trained_on, 'type="date"'))}${field("Trainer", inp("trainer", t.trainer))}</div>
        ${field("Good until (leave blank if it doesn't expire)", inp("expires_on", t.expires_on, 'type="date"'))}${field("Notes", ta("notes", t.notes, 'rows="3"'))}
        ${t.signed_off_at ? `<label class="check"><input type="checkbox" name="undo" value="1"> Undo the office sign-off</label>` : ""}`, {
        foot: `<button type="button" class="btn danger" id="del" style="margin-right:auto">Delete</button><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save</button>`,
        onOpen: (form, close) => { form.querySelector("#del").onclick = async () => { if (!confirm("Delete this training record?")) return; await api(`/training/${t.id}`, { method: "DELETE" }); close(); reload(); }; },
        submit: async (f) => {
          await api(`/training/${t.id}`, { method: "PATCH", body: { status: f.status, trained_on: f.trained_on, trainer: f.trainer, expires_on: f.expires_on, notes: f.notes } });
          if (f.undo) await api(`/training/${t.id}`, { method: "PATCH", body: { sign_off: false } });
          reload();
        },
      });
    });
    const add = document.getElementById("add");
    if (add) add.onclick = async () => {
      const { items } = await api("/training-items");
      const have = new Set(training.map((t) => t.item_id));
      sheet(`Add training for ${d.user.name}`, `
        <label class="f">What they were trained on</label>
        <div style="max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:12px;padding:4px 12px">
          ${items.map((it) => `<label class="approw ${have.has(it.id) ? "dis" : ""}"><input type="checkbox" name="item" value="${it.id}" ${have.has(it.id) ? "disabled" : ""}><span><b>${esc(it.name)}</b><span class="mini"> ${esc([it.category, it.renew_months ? `renew every ${it.renew_months} mo` : ""].filter(Boolean).join(" · "))}${have.has(it.id) ? " · already on file" : ""}</span></span></label>`).join("")}</div>
        ${field("Something not on the list", inp("name", "", 'placeholder="e.g. New pump truck walk-through"'))}
        <div class="grid2">${field("Status", `<select class="i" name="status">${opts(["Trained", "In training"], "Trained")}</select>`)}${field("Trained on", inp("trained_on", today(), 'type="date"'))}</div>
        <div class="grid2">${field("Trainer", inp("trainer", S.me.user.name))}${field("Good until (optional)", inp("expires_on", "", 'type="date"'))}</div>
        ${field("Notes", ta("notes", "", 'rows="2"'))}
        <label class="check"><input type="checkbox" name="sign_off" value="1" checked> Sign off now as ${esc(S.me.user.name)}</label>
        <label class="check"><input type="checkbox" name="notify" value="1" checked> Email ${esc(d.user.name.split(" ")[0])} to sign for it</label>
        <p class="mini">Edit the list under <a href="#/catalog">Training list</a>.</p>`, {
        submitLabel: "Add",
        submit: async (f, form) => {
          const ids = [...form.querySelectorAll("input[name=item]:checked")].map((x) => +x.value);
          await api(`/e/${uid}/training`, { method: "POST", body: { item_ids: ids, name: f.name, status: f.status, trained_on: f.trained_on, trainer: f.trainer, expires_on: f.expires_on, notes: f.notes, sign_off: !!f.sign_off, notify: !!f.notify } });
          toast("Added"); reload();
        },
      });
    };
  }

  /* records (discipline) */
  async function recordsTab(d, el) {
    const uid = d.user.id;
    const { discipline } = await api(`/e/${uid}/discipline`);
    const files = discipline.some((x) => x.files) ? (await api(`/e/${uid}/files?kind=discipline`)).files : [];
    el.innerHTML = `<div class="card"><h3>Records ${manage() ? `<button class="act btn primary small" id="add">${I.plus} Add a record</button>` : ""}</h3>
      ${!manage() ? `<p class="mini" style="margin-top:0">Warnings, coaching and notes the office has shared with you. Please read each one and acknowledge it.</p>` : ""}
      ${discipline.length ? discipline.map((x) => `<div class="rowi"><div class="sp"><b>${esc(x.summary)}</b>
          <div class="mini">${esc([fmtDate(x.incident_date), x.kind, x.area].filter(Boolean).join(" · "))}${manage() ? ` · added by ${esc(x.created_by || "")}${x.updated_at ? ", edited " + esc(fmtDT(x.updated_at)) : ""}` : ""}</div>
          ${x.details ? `<div class="statement pre">${esc(x.details)}</div>` : ""}
          ${x.action_plan ? `<div class="mini pre"><b style="display:inline">What needs to happen next:</b> ${esc(x.action_plan)}</div>` : ""}
          <div class="fl">${files.filter((f) => f.ref_id === x.id).map((f) => `<a href="${fileUrl(f.id)}" target="_blank" rel="noopener">${I.file}${esc(f.name)}</a>`).join("")}</div>
          ${x.ack_at ? `<div class="signed" style="margin-top:6px">✓ Acknowledged by ${esc(x.ack_name)} ${esc(fmtDT(x.ack_at))}</div>${x.ack_comment ? `<div class="mini pre"><b style="display:inline">Employee's comment:</b> ${esc(x.ack_comment)}</div>` : ""}` : x.visible ? `<div class="mini" style="color:var(--amber);font-weight:700;margin-top:6px">Not acknowledged yet</div>` : ""}</div>
        <div class="acts"><span class="pill ${/Final|Suspension|Termination/.test(x.kind) ? "bad" : /Written/.test(x.kind) ? "warn" : ""}">${esc(x.kind)}</span>
          ${manage() && !x.visible ? `<span class="pill">Office only</span>` : ""}
          ${d.owner && x.visible && !x.ack_at ? `<button class="btn primary small" data-ack="${x.id}">Read & acknowledge</button>` : ""}
          ${manage() ? `<button class="btn ghost small" data-edit="${x.id}">Edit</button><button class="btn ghost small" data-file="${x.id}">Attach</button>` : ""}</div></div>`).join("")
        : `<p class="mini">${d.owner ? "Nothing on file." : "No records."}</p>`}</div>`;
    const byId = (id) => discipline.find((x) => x.id === +id);
    el.querySelectorAll("[data-ack]").forEach((b) => b.onclick = () => {
      const x = byId(b.dataset.ack);
      sheet("Acknowledge this record", `<p><b>${esc(x.summary)}</b> · ${esc(fmtDate(x.incident_date))}</p>
        <div class="statement">I've received and read this record. Signing means I've seen it — it doesn't mean I agree with it. I can add my side below.</div>
        ${field("Your side (optional)", ta("ack_comment", "", 'rows="3"'))}${field("Type your full name to sign", inp("ack_name", S.me.user.name, "required"))}`, {
        submitLabel: "Acknowledge", submit: async (f) => { await api(`/discipline/${x.id}`, { method: "PATCH", body: { acknowledge: true, ack_name: f.ack_name, ack_comment: f.ack_comment } }); toast("Thanks — acknowledged"); reload(); },
      });
    });
    el.querySelectorAll("[data-file]").forEach((b) => b.onclick = () => fileSheet(uid, "discipline", +b.dataset.file, "Attach to this record", "A signed write-up, photo, statement or report."));
    const form = (x = {}) => `<div class="grid2">${field("Date", inp("incident_date", x.incident_date || today(), 'type="date" required'))}${field("Type", `<select class="i" name="kind">${opts(S.opts.disc_kinds, x.kind || "Coaching / verbal warning")}</select>`)}</div>
      ${field("Area", `<select class="i" name="area">${opts(S.opts.disc_areas, x.area, "—")}</select>`)}
      ${field("Summary (one line)", inp("summary", x.summary, 'required maxlength="300" placeholder="e.g. Late to the shop 3 times this month"'))}
      ${field("What happened", ta("details", x.details, 'rows="4"'))}${field("What needs to happen next", ta("action_plan", x.action_plan, 'rows="2"'))}
      <label class="check"><input type="checkbox" name="visible" value="1" ${x.visible === 0 ? "" : "checked"}> ${esc(d.user.name.split(" ")[0])} can see this and acknowledge it</label>`;
    el.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => {
      const x = byId(b.dataset.edit);
      sheet("Edit record", form(x) + (x.ack_at ? `<div class="note-info">Already acknowledged. Edits show as “edited” on the record.</div>` : ""), {
        foot: `${admin() ? `<button type="button" class="btn danger" id="del" style="margin-right:auto">Delete</button>` : ""}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Save</button>`,
        onOpen: (f, close) => { const del = f.querySelector("#del"); if (del) del.onclick = async () => { if (!confirm("Delete this record and its files? This can't be undone.")) return; await api(`/discipline/${x.id}`, { method: "DELETE" }); close(); reload(); }; },
        submit: async (f) => { await api(`/discipline/${x.id}`, { method: "PATCH", body: { ...f, visible: !!f.visible } }); reload(); },
      });
    });
    const add = document.getElementById("add");
    if (add) add.onclick = () => sheet(`New record for ${d.user.name}`, form() + `<label class="check"><input type="checkbox" name="notify" value="1" checked> Email them to read and acknowledge it (the email doesn't include the details)</label>
      ${field("Attach files (optional)", `<input class="i" type="file" name="file" multiple accept="application/pdf,image/*">`)}`, {
      submitLabel: "Save record",
      submit: async (f, frm) => {
        const r = await api(`/e/${uid}/discipline`, { method: "POST", body: { ...f, visible: !!f.visible, notify: !!f.notify } });
        const fl = [...frm.file.files];
        if (fl.length) { const fd = new FormData(); fd.set("kind", "discipline"); fd.set("ref_id", r.id); fl.forEach((x) => fd.append("file", x)); await api(`/e/${uid}/files`, { method: "POST", raw: fd }).catch((e) => toast(e.message)); }
        toast("Saved"); reload();
      },
    });
  }

  /* documents */
  async function docsTab(d, el) {
    const uid = d.user.id;
    const { files } = await api(`/e/${uid}/files?kind=document`);
    el.innerHTML = `<div class="card"><h3>Documents <button class="act btn primary small" id="up">${I.plus} Upload</button></h3>
      <p class="mini" style="margin-top:0">Licenses, CDL / medical cards, certificates, signed handbooks and other paperwork.</p>
      ${files.length ? files.map((f) => `<div class="rowi"><div class="sp"><b>${esc(f.name)}</b><div class="mini">${esc(fmtDT(f.created_at))} · ${esc(f.uploaded_by || "")}${f.note ? " · " + esc(f.note) : ""}</div></div>
        <div class="acts">${f.private ? `<span class="pill">Office only</span>` : ""}<a class="btn ghost small" href="${fileUrl(f.id)}" target="_blank" rel="noopener">Open</a>${manage() ? `<button class="btn danger small" data-del="${f.id}">Remove</button>` : ""}</div></div>`).join("") : `<p class="mini">Nothing uploaded yet.</p>`}</div>`;
    el.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { if (!confirm("Remove this file?")) return; await api(`/file/${b.dataset.del}`, { method: "DELETE" }); reload(); });
    el.querySelector("#up").onclick = () => sheet("Upload a document", `${field("File", `<input class="i" type="file" name="file" multiple required accept="application/pdf,image/*,.doc,.docx">`)}
      ${field("Note (optional)", inp("note", "", 'placeholder="e.g. CDL medical card, expires 2027"'))}
      ${manage() && !d.owner ? `<label class="check"><input type="checkbox" name="private" value="1"> Office only (${esc(d.user.name.split(" ")[0])} can't see it)</label>` : ""}`, {
      submitLabel: "Upload", submit: async (f, form) => { const fd = new FormData(form); fd.set("kind", "document"); await api(`/e/${uid}/files`, { method: "POST", raw: fd }); toast("Uploaded"); reload(); },
    });
  }
  function fileSheet(uid, kind, ref, title, hint) {
    sheet(title, `<p class="mini">${esc(hint)}</p>${field("File", `<input class="i" type="file" name="file" multiple required accept="application/pdf,image/*">`)}`, {
      submitLabel: "Upload", submit: async (f, form) => { const fd = new FormData(form); fd.set("kind", kind); fd.set("ref_id", ref); await api(`/e/${uid}/files`, { method: "POST", raw: fd }); toast("Uploaded"); reload(); },
    });
  }

  /* profile */
  async function profileTab(d, el) {
    const p = d.profile, mg = manage();
    el.innerHTML = `<div class="two"><div><div class="card"><h3>${d.owner ? "Your details" : "Details"}</h3><form id="pf">
        ${mg ? field("Name", inp("name", d.user.name)) : ""}
        ${mg ? `<div class="grid2">${field("Job title", inp("job_title", p.job_title))}${field("Hire date", inp("hire_date", p.hire_date, 'type="date"'))}</div>` : `<div class="kv"><span>Job title</span><b>${esc(p.job_title || "–")}</b><span>Hire date</span><b>${esc(p.hire_date ? fmtDate(p.hire_date) : "–")}</b><span>Login email</span><b>${esc(d.user.email)}</b></div>`}
        ${field("Phone", inp("phone", p.phone, 'type="tel" inputmode="tel"'))}
        <div class="grid2">${field("Emergency contact", inp("emergency_name", p.emergency_name))}${field("Their phone", inp("emergency_phone", p.emergency_phone, 'type="tel" inputmode="tel"'))}</div>
        ${mg ? `<div class="grid2">${field("Name on the CRM schedule", `<select class="i" name="crm_staff_id" id="crms"><option value="">Loading…</option></select>`)}${field("Person in uAttend", `<select class="i" name="uattend_user_id" id="uas"><option value="${esc(p.uattend_user_id || "")}">${p.uattend_user_id ? "Linked (#" + esc(p.uattend_user_id) + ")" : "Loading…"}</option></select>`)}</div>
          ${d.crm_staff ? `<label class="f">Dispatch board</label><div class="grid2"><label class="check" style="margin:0"><input type="checkbox" name="on_schedule" value="1" ${d.crm_staff.on_schedule ? "checked" : ""}> Shows as a row on the board</label>
            <div style="display:flex;align-items:center;gap:8px"><input type="color" name="color" value="${esc(d.crm_staff.color || "#2E7D32")}" style="width:44px;height:38px;border:1px solid var(--line);border-radius:8px;padding:2px"><span class="mini">Schedule colour</span></div></div>` : ""}
          ${field("Office notes (only the office sees these)", ta("office_notes", p.office_notes, 'rows="3"'))}` : ""}
        <button class="btn primary" style="margin-top:12px">Save</button></form></div></div>
      <div>${d.owner ? `<div class="card"><h3>Password</h3><form id="pw">${field("Current password", '<input class="i" type="password" name="current" autocomplete="current-password" required>')}
          ${field("New password (8+ characters)", '<input class="i" type="password" name="password" autocomplete="new-password" required>')}<button class="btn ghost" style="margin-top:12px">Change password</button></form></div>` : ""}
        ${mg && d.crm_staff ? `<div class="card"><h3>On the schedule as</h3><p><b>${esc(d.crm_staff.name)}</b>${d.crm_staff.active ? "" : ` <span class="pill">Off the schedule</span>`}</p><p class="mini">Name, job title, phone, board row and colour saved here update the CRM too. Turning their login off (Access) takes them off the schedule.</p></div>` : ""}</div></div>`;
    if (mg) {
      api("/crm-staff").then(({ staff }) => { const s = document.getElementById("crms"); if (s) s.innerHTML = opts(staff.map((x) => ({ value: x.id, label: x.name + (x.active ? "" : " (inactive)") })), p.crm_staff_id || (d.crm_staff && d.crm_staff.id), "— Not linked —"); }).catch(() => {});
      api("/uattend/users").then(({ users }) => { const s = document.getElementById("uas"); if (s) s.innerHTML = opts(users.map((u) => ({ value: u.id, label: u.name + (u.payroll ? " · #" + u.payroll : "") })), p.uattend_user_id, "— Not linked —"); })
        .catch(() => { const s = document.getElementById("uas"); if (s && !p.uattend_user_id) s.innerHTML = `<option value="">uAttend not connected</option>`; });
    }
    document.getElementById("pf").onsubmit = async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      if (mg && d.crm_staff) body.on_schedule = !!body.on_schedule;
      try { await api(`/e/${d.user.id}/profile`, { method: "PATCH", body }); toast("Saved"); } catch (x) { toast(x.message); }
    };
    const pw = document.getElementById("pw");
    if (pw) pw.onsubmit = async (e) => { e.preventDefault(); try { await apiAuth("/password", { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); toast("Password changed"); e.target.reset(); } catch (x) { toast(x.message); } };
  }

  /* access */
  async function accessTab(d, el) {
    const a = await api(`/e/${d.user.id}/access`);
    if (d.user.role === "inspector") { el.innerHTML = `<div class="card"><p>Inspector logins are managed in Permits → More → Logins.</p></div>`; return; }
    const self = d.user.id === S.me.user.id, ed = admin() || (manage() && a.role !== "admin" && !self);
    const roleApps = S.opts.role_apps;
    const appRows = (role) => S.opts.apps.map(({ key, label }) => {
      const can = (roleApps[role] || []).includes(key);
      return `<label class="approw ${can ? "" : "dis"}"><input type="checkbox" name="app_${key}" ${can && a.apps[key] !== false ? "checked" : ""} ${!can || !ed || (self && key === "staff") ? "disabled" : ""}>
        <span><b>${esc(label)}</b><span class="mini"> ${can ? APP_NOTE[key](role) : "not part of this role"}</span></span></label>`;
    }).join("");
    el.innerHTML = `<div class="two"><div><div class="card"><h3>App access</h3><form id="af">
        ${field("Role (permission bundle)", `<select class="i" name="role" ${ed ? "" : "disabled"}>${opts(admin() ? S.opts.roles : S.opts.roles.filter((r) => r.value !== "admin"), a.role)}</select>`)}
        <p class="mini">The role is a bundle of permissions. Change single permissions below for just this person. Untick an app to keep them out of it completely.</p>
        <div id="apps">${appRows(a.role)}</div>
        <div id="mgbox" class="${a.role === "staff" ? "" : "hidden"}"><label class="check"><input type="checkbox" name="manage" ${a.manage ? "checked" : ""} ${ed ? "" : "disabled"}> Can manage staff: see everyone's hours, pay stubs, records and training, and approve time off</label></div>
        <div id="fmbox" class="${a.role === "crew" || a.role === "driver" ? "" : "hidden"}"><label class="check"><input type="checkbox" name="fleet_manage" ${a.fleet_manage ? "checked" : ""} ${ed ? "" : "disabled"}> Can record maintenance and edit equipment in Fleet (e.g. your mechanic)</label></div>
        ${a.role === "admin" ? `<p class="mini">Admins always manage staff and logins.</p>` : ""}
        <label class="check"><input type="checkbox" name="active" ${a.active ? "checked" : ""} ${ed && !self ? "" : "disabled"}> Login turned on</label>
        <div id="permbox"></div>
        ${ed ? `<button class="btn primary" style="margin-top:10px">Save access</button>` : `<p class="note-info">${a.role === "admin" ? "Only an admin can change an admin's access." : self ? "Ask an admin to change your own access." : "Only an admin or a staff manager can change access."}</p>`}</form></div></div>
      <div><div class="card"><h3>Login</h3><div class="kv"><span>Email</span><b>${esc(d.user.email)}</b><span>Created</span><b>${esc(fmtDT(d.user.created_at))}</b></div>
        ${manage() && (a.role !== "admin" || admin()) ? `<button class="btn ghost small" id="chgemail" style="margin-top:12px">Change email</button>` : ""}
        ${ed ? `<button class="btn ghost small" id="inv" style="margin-top:12px">Email a set-password link</button><p class="mini">Sends a link (good for 7 days) so they can choose a password. Use it for new people or if they're locked out.</p>` : ""}</div></div></div>`;
    const f = document.getElementById("af");
    // CRM permissions: checkboxes start from the role's bundle; ones changed for this person are marked.
    let perms = { ...a.perms };
    const drawPerms = () => {
      const role = f.role.value, base = a.bundles[role] || {};
      const box = document.getElementById("permbox");
      if (role === "admin") { box.innerHTML = `<h4 class="ph">CRM permissions</h4><p class="mini">Admins have every permission.</p>`; return; }
      const changed = a.perm_list.filter((p) => !!perms[p.key] !== !!base[p.key]).length;
      box.innerHTML = `<h4 class="ph">CRM permissions <span class="mini">${changed ? `${changed} changed from the ${esc((S.opts.roles.find((r) => r.value === role) || {}).label || role)} bundle` : "same as the role's bundle"}</span></h4>
        ${a.perm_list.map((p) => `<label class="approw perm ${!!perms[p.key] !== !!base[p.key] ? "chg" : ""}"><input type="checkbox" data-perm="${p.key}" ${perms[p.key] ? "checked" : ""} ${ed ? "" : "disabled"}>
          <span><b>${esc(p.label)}</b>${!!perms[p.key] !== !!base[p.key] ? ` <span class="chgtag">changed</span>` : ""}<span class="mini"> ${esc(p.note)}</span></span></label>`).join("")}
        ${ed && changed ? `<button type="button" class="btn ghost small" data-preset style="margin-top:6px">Reset to the bundle</button>` : ""}`;
      box.querySelectorAll("[data-perm]").forEach((c) => c.onchange = () => { perms[c.dataset.perm] = c.checked; drawPerms(); });
      const r = box.querySelector("[data-preset]"); if (r) r.onclick = () => { perms = { ...base }; drawPerms(); };
    };
    drawPerms();
    f.role.onchange = () => { perms = { ...(a.bundles[f.role.value] || {}) }; drawPerms(); document.getElementById("apps").innerHTML = appRows(f.role.value); document.getElementById("mgbox").classList.toggle("hidden", f.role.value !== "staff"); document.getElementById("fmbox").classList.toggle("hidden", !["crew", "driver"].includes(f.role.value)); };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const apps = {}; S.opts.apps.forEach(({ key }) => { const c = f["app_" + key]; if (c && !c.disabled) apps[key] = c.checked; });
      try { await api(`/e/${d.user.id}/access`, { method: "PATCH", body: { role: f.role.value, active: f.active.checked, manage: f.manage && f.manage.checked, fleet_manage: f.fleet_manage && f.fleet_manage.checked, apps, perms } }); toast("Access saved"); reload(); } catch (x) { toast(x.message); }
    };
    const ce = document.getElementById("chgemail");
    if (ce) ce.onclick = () => sheet(`Change ${d.user.name}'s email`, `${field("New email", inp("email", "", 'type="email" required autocomplete="off"'))}
      <p class="mini">They sign in with the new email from now on; their password doesn't change. Their CRM schedule entry gets the new email too, and both the old and new address get a notice.</p>`, {
      submitLabel: "Change email",
      submit: async (f) => { const r = await api(`/e/${d.user.id}/email`, { method: "PATCH", body: { email: f.email } }); toast("Email changed to " + r.email); reload(); },
    });
    const inv = document.getElementById("inv");
    if (inv) inv.onclick = async () => { try { await api(`/e/${d.user.id}/invite`, { method: "POST" }); toast("Link sent to " + d.user.email); } catch (x) { toast(x.message); } };
  }
  const APP_NOTE = {
    crm: (r) => (r === "crew" || r === "driver" ? "their own jobs, dashboard and activity (more with the permissions below)" : "jobs, dispatch, invoicing, customers (set below)"),
    permits: () => "permits, inspections and documents",
    inventory: (r) => (r === "crew" ? "pull materials for their jobs" : "stock, job lists and reorders"),
    driver: (r) => "the dump truck's pit runs and sand receipts" + (r === "crew" ? " (off for installers and techs: switch it on for whoever drives a dump truck)" : ""),
    fleet: () => "check equipment out and in, log miles and hours, report problems",
    helper: () => "photo, video and voice help with problems on site",
    paralegal: () => "notices, liens, demand letters and small claims (needs the Payments permission)",
pump: (r) => (r === "crew" ? "the pump truck's run, pick-ups and dumps (off for installers and techs unless switched on here)" : "the pump truck's run, gauge, pick-ups, dumps, tank records and scoreboard"),
    service: (r) => (r === "crew" ? "their service calls, ATU inspections and scoreboard (off for installers: switch it on for service techs)" : r === "driver" ? "service calls and ATU inspections (off for drivers unless switched on here)" : "service calls, ATU contracts and inspections, reminders, job profit, scoreboard"),
    marketing: () => "Google Ads, Business Profile, Facebook, reviews, posts and leads (owners only unless switched on here)",
    staff: () => "their own dashboard",
  };

  /* ---------- archive someone who left ---------- */
  function archiveSheet(d) {
    const p = d.profile || {}, first = d.user.name.split(" ")[0];
    sheet(`Archive ${d.user.name}?`, `
      <p style="margin-top:0">For someone you let go or who quit. Right away:</p>
      <ul style="margin:0 0 12px;padding-left:20px;line-height:1.6"><li>Their login is turned off and they're signed out on every phone and computer</li>
        <li>They come off the CRM schedule and dispatch${p.crm_staff_id ? "" : " (if they're on it)"}</li>
        <li>Everything is kept: pay stubs, hours, training, write-ups and documents</li></ul>
      ${field("Last day", inp("left_on", d.today || "", 'type="date" required'))}
      ${field("Why", `<select class="i" name="reason">${opts([{ value: "Let go", label: "Let go" }, { value: "Quit", label: "Quit" }, { value: "Seasonal / temporary job ended", label: "Seasonal / temporary job ended" }, { value: "Other", label: "Other" }], "Let go")}</select>`)}
      ${field("Notes for the office (optional, not shown to them)", `<textarea class="i" name="notes" rows="3" maxlength="1000" placeholder="e.g. company phone and fuel card returned"></textarea>`)}
      ${p.crm_staff_id ? `<label class="check" style="margin-top:12px"><input type="checkbox" name="sm8" checked> Turn ${esc(first)} off in ServiceM8 too</label>` : ""}
      <p class="mini" style="margin-bottom:0">You can restore them later from Team → Show archived.</p>`, {
      submitLabel: "Archive", danger: true,
      submit: async (f) => {
        const r = await api(`/e/${d.user.id}/archive`, { method: "POST", body: { left_on: f.left_on, reason: f.reason, notes: f.notes, sm8: !!f.sm8 } });
        if (r.sm8 && r.sm8.warning) toast(r.sm8.warning, 6000); else toast(`${first} archived`);
        if (r.upcoming && r.upcoming.length) {
          setTimeout(() => sheet(`${r.upcoming.length} job${r.upcoming.length === 1 ? " is" : "s are"} still booked to ${first}`, `<p style="margin-top:0">Give these to someone else in the CRM:</p>
            ${r.upcoming.map((v) => `<div class="rowi"><div class="sp"><b>#${esc(v.job_no)}</b> ${esc(v.customer || "")}<div class="mini">${esc(fmtDate(v.start_at.slice(0, 10)))} ${esc(v.start_at.slice(11, 16))}</div></div><div class="acts"><a class="btn ghost small" href="/crm/#/job/${v.job_id}" target="_blank" rel="noopener">Open</a></div></div>`).join("")}`, { foot: `<button type="button" class="btn primary" data-close>OK</button>` }), 300);
        }
        employeePage(d.user.id);
      },
    });
  }

  /* ---------- office: team ---------- */
  async function teamPage() {
    $app.innerHTML = shell("team", loading());
    const showAll = sessionStorage.getItem("staffAll") === "1";
    const { people, sync } = await api(`/people${showAll ? "?all=1" : ""}`);
    S.people = people;
    const fresh = people.filter((p) => p.active && p.never_logged_in);
    const main = $app.querySelector("main");
    main.innerHTML = `<div class="pagehead"><h1>Team</h1><div class="grow"></div>
        <a class="btn ghost small" href="#/paystubs">Import pay stubs</a>${admin() ? `<button class="btn primary small" id="add">${I.plus} Add employee</button>` : ""}</div>
      ${sync && (sync.created.length || sync.linked.length) ? `<div class="note-info" style="margin-bottom:12px">Brought in from the CRM: ${esc([...sync.created, ...sync.linked].join(", "))}. No emails were sent.</div>` : ""}
      ${sync && sync.skipped.length ? `<div class="card" style="margin-bottom:14px"><h3>On the CRM schedule, no login yet <span class="count">${sync.skipped.length}</span></h3>
        ${sync.skipped.map((x) => `<div class="rowi"><div class="sp"><b>${esc(x.name)}</b><div class="mini">${esc(x.why)}</div></div><div class="acts"><button class="btn ghost small" data-crm="${x.crm_id}" data-n="${esc(x.name)}">Add with an email</button></div></div>`).join("")}
        <p class="mini">Placeholders like “Holding temp” are left out on purpose. Turn them off in CRM → More → Staff if you don't need them.</p></div>` : ""}
      ${admin() && fresh.length ? `<div class="card" style="margin-bottom:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:220px"><b>${fresh.length} ${fresh.length === 1 ? "person hasn't" : "people haven't"} set a password yet.</b><div class="mini">They can't log in until they do. Send each a set-password link (good for 7 days), or one at a time from their Access tab.</div></div><button class="btn primary small" id="invall">Email set-password links</button></div>` : ""}
      <div class="filters"><input class="i" id="q" placeholder="Search name or job title" style="flex:2;min-height:40px"><label class="check" style="padding:0"><input type="checkbox" id="all" ${showAll ? "checked" : ""}> Show archived &amp; turned-off</label></div>
      <div class="card"><div class="scroll"><table class="tbl" id="tt"><tr><th>Name</th><th>Role</th><th class="r">Hours this period</th><th>Time off</th><th>Training</th><th>Records</th><th>Last pay stub</th></tr>
        ${people.map((p) => `<tr class="click" data-id="${p.id}" data-s="${esc((p.name + " " + (p.job_title || "")).toLowerCase())}">
          <td><b>${esc(p.name)}</b>${p.archived_at ? ` <span class="pill bad">Archived${p.left_on ? " " + esc(fmtDate(p.left_on)) : ""}</span>` : !p.active ? ` <span class="pill">Off</span>` : p.never_logged_in ? ` <span class="pill warn">No password yet</span>` : ""}<div class="mini">${esc(p.job_title || p.email)}</div></td>
          <td>${esc(roleLabel(p.role))}<div class="mini">${S.opts.apps.filter((x) => p.apps[x.key]).map((x) => x.label).join(", ")}</div></td>
          <td class="r" data-h="${p.id}">${p.uattend_user_id ? "…" : `<span class="mini">not linked</span>`}</td>
          <td>${p.off_today ? `<span class="pill info">Off today</span> ` : ""}${p.pending ? `<span class="pill warn">${p.pending} to review</span>` : ""}</td>
          <td>${p.training} on file${p.training_open ? ` <span class="pill warn">${p.training_open} open</span>` : ""}${p.expiring ? ` <span class="pill bad">${p.expiring} expiring</span>` : ""}</td>
          <td>${p.discipline || ""}${p.disc_unacked ? ` <span class="pill warn">${p.disc_unacked} unsigned</span>` : ""}</td>
          <td>${p.last_stub ? esc(fmtDate(p.last_stub)) : `<span class="mini">–</span>`}</td></tr>`).join("")}</table></div>
      ${people.length ? "" : `<p class="empty">No logins yet.</p>`}</div>
      <p class="mini" style="margin-top:10px">Inspector logins aren't listed here; they're in Permits → More → Logins.</p>`;
    main.querySelectorAll("tr[data-id]").forEach((tr) => tr.onclick = () => (location.hash = `#/e/${tr.dataset.id}`));
    main.querySelector("#q").oninput = (e) => { const q = e.target.value.trim().toLowerCase(); main.querySelectorAll("tr[data-s]").forEach((tr) => tr.classList.toggle("hidden", !!q && !tr.dataset.s.includes(q))); };
    main.querySelector("#all").onchange = (e) => { sessionStorage.setItem("staffAll", e.target.checked ? "1" : "0"); teamPage(); };
    const add = document.getElementById("add"); if (add) add.onclick = addEmployee;
    const ia = document.getElementById("invall");
    if (ia) ia.onclick = async () => {
      if (!confirm(`Email a set-password link to these ${fresh.length} people?\n\n${fresh.map((p) => `${p.name} <${p.email}>`).join("\n")}`)) return;
      ia.disabled = true;
      try { const r = await api("/people/invite-all", { method: "POST" }); toast(`Sent ${r.sent} of ${r.of}`); } catch (e) { toast(e.message); ia.disabled = false; }
    };
    main.querySelectorAll("[data-crm]").forEach((b) => b.onclick = () => sheet(`Add ${b.dataset.n}`, `${field("Their email (for their login)", inp("email", "", 'type="email" required'))}
      ${field("Role", `<select class="i" name="role">${opts(S.opts.roles, "crew")}</select>`)}`, {
      submitLabel: "Add", submit: async (f) => { const r = await api("/people/from-crm", { method: "POST", body: { crm_id: +b.dataset.crm, ...f } }); toast("Added"); location.hash = `#/e/${r.id}/access`; },
    }));
    if (people.some((p) => p.uattend_user_id)) api("/team-hours").then((h) => {
      for (const p of h.people || []) { const c = main.querySelector(`[data-h="${p.id}"]`); if (c) c.innerHTML = p.error ? `<span class="mini">${esc(p.error)}</span>` : `<b>${hrs(p.totals.total)}</b>${p.totals.ot1 + p.totals.ot2 ? ` <span class="pill warn">${hrs(p.totals.ot1 + p.totals.ot2)} OT</span>` : ""}${p.missing_punches ? ` <span class="pill bad">missing punch</span>` : ""}`; }
    }).catch((e) => main.querySelectorAll("[data-h]").forEach((c) => { if (c.textContent === "…") c.innerHTML = `<span class="mini">${esc(e.message)}</span>`; }));
  }
  async function addEmployee() {
    const [cs, ua] = await Promise.all([api("/crm-staff").catch(() => ({ staff: [] })), api("/uattend/users").catch(() => ({ users: [] }))]);
    sheet("Add an employee", `<div class="grid2">${field("Full name", inp("name", "", "required"))}${field("Email (their login)", inp("email", "", 'type="email" required'))}</div>
      <div class="grid2">${field("Role", `<select class="i" name="role">${opts(S.opts.roles, "crew")}</select>`)}${field("Job title", inp("job_title", "", 'placeholder="e.g. Installer"'))}</div>
      <div class="grid2">${field("Hire date", inp("hire_date", "", 'type="date"'))}${field("Phone", inp("phone", "", 'type="tel"'))}</div>
      <div class="grid2">${field("Name on the CRM schedule", `<select class="i" name="crm_staff_id">${opts(cs.staff.filter((x) => x.active && !x.user_id).map((x) => ({ value: x.id, label: x.name })), "", "— None / later —")}</select>`)}
        ${field("Person in uAttend", ua.users.length ? `<select class="i" name="uattend_user_id">${opts(ua.users.map((x) => ({ value: x.id, label: x.name })), "", "— None / later —")}</select>` : `<select class="i" disabled><option>uAttend not connected</option></select>`)}</div>
      <label class="check"><input type="checkbox" name="add_to_schedule" value="1" checked> Put them on the CRM dispatch board (if not picked above)</label>
      <label class="check"><input type="checkbox" name="invite" value="1" checked> Email them a link to choose their password</label>`, {
      submitLabel: "Add employee",
      onOpen: (form) => {
        const pickName = () => { const n = form.name.value.trim().toLowerCase(); if (!n) return;
          const c = cs.staff.find((x) => x.name.toLowerCase() === n); if (c && !form.crm_staff_id.value) form.crm_staff_id.value = c.id;
          const u = ua.users.find((x) => x.name.toLowerCase() === n); if (u && form.uattend_user_id && !form.uattend_user_id.value) form.uattend_user_id.value = u.id; };
        form.name.addEventListener("change", pickName);
      },
      submit: async (f) => { const r = await api("/people", { method: "POST", body: { ...f, invite: !!f.invite, add_to_schedule: !!f.add_to_schedule } }); toast(r.invited ? "Added — invite sent" : "Added"); location.hash = `#/e/${r.id}/access`; },
    });
  }

  /* ---------- office: time off ---------- */
  async function timeoffQueue(openId) {
    $app.innerHTML = shell("timeoff", loading());
    const [p, u, r] = await Promise.all([api("/timeoff?status=Pending"), api("/timeoff?status=upcoming"), api("/timeoff")]);
    S.pending = p.timeoff.length;
    const people = S.people || (await api("/people")).people;
    const main = $app.querySelector("main");
    const fake = { owner: false };
    const offToday = u.timeoff.filter((t) => t.start_date <= u.today && t.end_date >= u.today);
    main.innerHTML = `<div class="pagehead"><h1>Time off</h1><div class="grow"></div><button class="btn primary small" id="add">${I.plus} Add time off for someone</button></div>
      <div class="two"><div>
        <div class="card"><h3>Waiting for an answer <span class="count">${p.timeoff.length}</span></h3>${p.timeoff.length ? p.timeoff.map((t) => toRow(t, fake, true)).join("") : `<p class="mini">All caught up.</p>`}</div>
        <div class="card"><h3>Off today <span class="count">${offToday.length}</span></h3>${offToday.length ? offToday.map((t) => toRow(t, fake, true)).join("") : `<p class="mini">Everyone's in.</p>`}</div>
      </div><div>
        <div class="card"><h3>Approved, coming up <span class="count">${u.timeoff.length}</span></h3>${u.timeoff.length ? u.timeoff.map((t) => toRow(t, fake, true)).join("") : `<p class="mini">Nothing approved coming up.</p>`}</div>
        <div class="card"><h3>Last 90 days</h3>${r.timeoff.filter((t) => t.status === "Denied" || t.status === "Cancelled" || t.end_date < r.today).slice(-25).reverse().map((t) => toRow(t, fake, true)).join("") || `<p class="mini">Nothing yet.</p>`}</div>
      </div></div>`;
    wireTimeoff(main, fake);
    main.querySelector("#add").onclick = () => timeoffSheet(null, people.filter((x) => x.active).map((x) => ({ value: x.id, label: x.name })));
    if (openId) decideSheet(+openId);
  }

  /* ---------- office: team hours ---------- */
  async function teamHoursPage(date) {
    $app.innerHTML = shell("hours", loading());
    const h = await api(`/team-hours${date ? `?date=${date}` : ""}`);
    const main = $app.querySelector("main");
    if (!h.connected) { main.innerHTML = `<div class="pagehead"><h1>Hours</h1></div><div class="card"><p>uAttend isn't connected yet.</p><p class="mini">1. Ask uAttend support (from an admin account) for an API key — say it's for your own company app reading timecards.<br>2. Add it in Cloudflare → Workers → septic-specialists-site → Settings → Variables and Secrets as the secret <b>UATTEND_API_KEY</b>.<br>3. Link each person under their Profile.</p></div>`; return; }
    const T = h.people.filter((p) => !p.error).reduce((a, p) => ({ total: a.total + p.totals.total, ot: a.ot + p.totals.ot1 + p.totals.ot2 }), { total: 0, ot: 0 });
    main.innerHTML = `<div class="pagehead"><h1>Hours</h1></div>
      <div class="pnav"><button class="btn ghost small" id="pv">${I.left} Earlier</button><b>${esc(range(h.start, h.end))}</b>${date ? `<button class="btn ghost small" id="nx">Later ${I.right}</button><button class="btn ghost small" id="cur">This pay period</button>` : `<span class="pill info">This pay period</span>`}</div>
      <div class="kpis k3"><div class="kpi"><b>${hrs(T.total)}</b><span>Team hours</span></div><div class="kpi ${T.ot ? "warn" : ""}"><b>${hrs(T.ot)}</b><span>Overtime</span></div><div class="kpi ${h.people.some((p) => p.missing_punches) ? "warn" : ""}"><b>${h.people.filter((p) => p.missing_punches).length}</b><span>People with missing punches</span></div></div>
      <div class="card"><div class="scroll"><table class="tbl"><tr><th>Name</th><th class="r">Regular</th><th class="r">Overtime</th><th class="r">Vacation</th><th class="r">Sick</th><th class="r">Holiday</th><th class="r">Total</th><th></th></tr>
        ${h.people.map((p) => p.error ? `<tr><td><b>${esc(p.name)}</b></td><td colspan="7" class="mini">${esc(p.error)}</td></tr>` : `<tr class="click" data-id="${p.id}"><td><b>${esc(p.name)}</b></td><td class="r">${hrs(p.totals.regular)}</td><td class="r">${hrs(p.totals.ot1 + p.totals.ot2)}</td>
          <td class="r">${hrs(p.totals.vacation)}</td><td class="r">${hrs(p.totals.sick)}</td><td class="r">${hrs(p.totals.holiday)}</td><td class="r"><b>${hrs(p.totals.total)}</b></td>
          <td>${p.missing_punches ? `<span class="pill bad">missing punch</span>` : ""}${p.locked ? ` <span class="pill">locked</span>` : ""}</td></tr>`).join("")}</table></div>
        ${h.people.length ? "" : `<p class="mini">Nobody's linked to uAttend yet. Link people under Team → person → Profile.</p>`}</div>
      <p class="mini" style="margin-top:10px">Fix punches and approve timecards in uAttend; this page reads them.</p>`;
    const go = (dt) => { location.hash = dt ? `#/hours/${dt}` : "#/hours"; };
    main.querySelector("#pv").onclick = () => go(addDays(h.start, -1));
    const nx = main.querySelector("#nx"); if (nx) nx.onclick = () => { const n = addDays(h.end, 1); go(n > today() ? null : n); };
    const cur = main.querySelector("#cur"); if (cur) cur.onclick = () => go(null);
    main.querySelectorAll("tr[data-id]").forEach((tr) => tr.onclick = () => (location.hash = `#/e/${tr.dataset.id}/hours`));
  }

  /* ---------- office: training list ---------- */
  async function catalogPage() {
    $app.innerHTML = shell("catalog", loading());
    const { items } = await api("/training-items?all=1");
    const main = $app.querySelector("main");
    main.innerHTML = `<div class="pagehead"><h1>Training list</h1><div class="grow"></div><button class="btn primary small" id="add">${I.plus} Add</button></div>
      <p class="mini" style="margin:-6px 0 12px">The training you pick from when signing someone off. Set how often it has to be redone and it'll show as expiring.</p>
      <div class="card"><table class="tbl"><tr><th>Training</th><th>Category</th><th>Redo every</th><th class="r">People</th></tr>
        ${items.map((i) => `<tr class="click" data-id="${i.id}"><td><b>${esc(i.name)}</b>${i.active ? "" : ` <span class="pill">Hidden</span>`}${i.description ? `<div class="mini">${esc(i.description)}</div>` : ""}</td><td>${esc(i.category || "")}</td><td>${i.renew_months ? `${i.renew_months} months` : "–"}</td><td class="r">${i.people}</td></tr>`).join("")}</table></div>`;
    const edit = (it = {}) => sheet(it.id ? "Edit training" : "New training", `${field("Name", inp("name", it.name, "required"))}
      <div class="grid2">${field("Category", inp("category", it.category, 'placeholder="Safety, Equipment, Install…"'))}${field("Redo every (months, blank = never)", inp("renew_months", it.renew_months, 'inputmode="numeric"'))}</div>
      ${field("What it covers", ta("description", it.description, 'rows="3"'))}
      <label class="check"><input type="checkbox" name="active" value="1" ${it.active === 0 ? "" : "checked"}> Show in the list</label>`, {
      submit: async (f) => { await api(it.id ? `/training-items/${it.id}` : "/training-items", { method: it.id ? "PATCH" : "POST", body: { ...f, active: !!f.active } }); catalogPage(); },
    });
    main.querySelector("#add").onclick = () => edit();
    main.querySelectorAll("tr[data-id]").forEach((tr) => tr.onclick = () => edit(items.find((i) => i.id === +tr.dataset.id)));
  }

  /* ---------- office: pay stub import (split the QuickBooks PDF by employee) ---------- */
  function loadScript(src) {
    return new Promise((res, rej) => {
      const ex = document.querySelector(`script[src="${src}"]`);
      if (ex) { if (ex.dataset.ok) return res(); ex.addEventListener("load", res); ex.addEventListener("error", rej); return; }
      const s = document.createElement("script"); s.src = src; s.onload = () => { s.dataset.ok = "1"; res(); }; s.onerror = () => rej(new Error("Couldn't load " + src)); document.head.appendChild(s);
    });
  }
  async function pdfLibs() {
    await Promise.all([loadScript("/crm/vendor/pdf-lib.min.js"), loadScript("/crm/vendor/pdf.min.js")]);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/crm/vendor/pdf.worker.min.js";
    return { PDFLib: window.PDFLib, pdfjs: window.pdfjsLib };
  }
  const D = "(\\d{1,2}/\\d{1,2}/\\d{2,4})";
  const ymdOf = (s) => { if (!s) return ""; const [m, d, y] = s.split("/").map(Number); const yy = y < 100 ? 2000 + y : y; return `${yy}-${pad(m)}-${pad(d)}`; };
  function readStub(text) {
    const t = text.replace(/\s+/g, " ");
    const pay = t.match(new RegExp(`(?:pay|check)\\s*date\\s*:?\\s*${D}`, "i"));
    let per = t.match(new RegExp(`pay\\s*period\\s*:?\\s*${D}\\s*(?:-|–|to|through|thru)\\s*${D}`, "i"))
      || t.match(new RegExp(`period\\s*(?:begin\\w*|start\\w*)\\s*:?\\s*${D}.{0,60}?(?:period\\s*)?end\\w*\\s*:?\\s*${D}`, "i"));
    const net = t.match(/net\s*pay\s*:?\s*\$?\s*([\d,]+\.\d{2})/i);
    return { pay_date: pay ? ymdOf(pay[1]) : "", period_start: per ? ymdOf(per[1]) : "", period_end: per ? ymdOf(per[2]) : "", net_pay: net ? net[1].replace(/,/g, "") : "" };
  }
  function whoIs(text, people) {
    const t = " " + text.toLowerCase().replace(/[^a-z0-9,'\- ]+/g, " ").replace(/\s+/g, " ") + " ";
    let best = null;
    for (const p of people) {
      const parts = p.name.toLowerCase().replace(/[^a-z0-9'\- ]+/g, " ").trim().split(/\s+/);
      if (parts.length < 2) continue;
      const first = parts[0], last = parts[parts.length - 1];
      const e = (s) => s.replace(/[-']/g, "\\$&");
      const re = new RegExp(`(?:\\b${e(first)}\\s+(?:[a-z]\\.?\\s+|[a-z]+\\s+)?${e(last)}\\b|\\b${e(last)}\\s*,\\s*${e(first)}\\b)`, "g");
      const hits = t.match(re);
      if (hits) { const idx = t.search(re); if (!best || hits.length > best.n || (hits.length === best.n && idx < best.idx)) best = { p, n: hits.length, idx }; }
    }
    return best ? best.p : null;
  }
  async function paystubImport() {
    $app.innerHTML = shell("paystubs", loading());
    const people = (S.people && S.people.length ? S.people : (await api("/people")).people).filter((p) => p.active);
    const main = $app.querySelector("main");
    main.innerHTML = `<div class="pagehead"><h1>Pay stubs</h1></div>
      <div class="card" style="max-width:900px"><h3>Import from QuickBooks</h3>
        <p class="mini" style="margin-top:0">In QuickBooks Online: <b>Payroll → Employees → Paycheck list</b>, tick the paychecks, then <b>Print pay stubs</b> and save the PDF. Drop it here. Each page is matched to the right person by name and the pay date is read off the stub. Check the list, then upload — each person only sees their own.</p>
        <label class="dropz" id="dz"><input type="file" id="pf" accept="application/pdf" multiple hidden><b>Choose the pay stub PDF</b><div class="mini">or drop it here · one file for the whole payroll, or one per person</div></label>
        <div id="out"></div></div>
      <p class="mini" style="margin-top:10px">To add one stub to one person, open them under Team → Pay stubs → Add a pay stub.</p>`;
    const dz = main.querySelector("#dz"), pf = main.querySelector("#pf"), out = main.querySelector("#out");
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); handle([...e.dataTransfer.files]); });
    pf.onchange = () => handle([...pf.files]);
    async function handle(files) {
      files = files.filter((f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
      if (!files.length) return;
      out.innerHTML = `<p class="mini" style="margin-top:12px">Reading ${files.length} file${files.length > 1 ? "s" : ""}…</p>`;
      try {
        const { PDFLib, pdfjs } = await pdfLibs();
        const groups = [];
        for (const f of files) {
          const bytes = new Uint8Array(await f.arrayBuffer());
          const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
          let cur = null;
          for (let i = 1; i <= doc.numPages; i++) {
            const tc = await (await doc.getPage(i)).getTextContent();
            const text = tc.items.map((x) => x.str).join(" ");
            const who = whoIs(text, people), info = readStub(text);
            if (cur && ((who && cur.who && who.id === cur.who.id && (!info.pay_date || info.pay_date === cur.info.pay_date)) || (!who && !info.pay_date))) { cur.pages.push(i - 1); continue; }
            cur = { file: f.name, bytes, pages: [i - 1], who, info, text: text.slice(0, 160) };
            groups.push(cur);
          }
        }
        const opt = (sel) => opts(people.map((p) => ({ value: p.id, label: p.name })), sel, "— Skip this one —");
        out.innerHTML = `<div class="scroll" style="margin-top:14px"><table class="tbl"><tr><th>Page</th><th>Employee</th><th>Pay date</th><th>Period</th><th>Net pay</th></tr>
          ${groups.map((g, k) => `<tr data-k="${k}"><td class="mini">${esc(g.file)}<br>p. ${g.pages.map((x) => x + 1).join(", ")}</td>
            <td><select class="i" data-f="uid" style="min-width:170px">${opt(g.who && g.who.id)}</select>${g.who ? "" : `<div class="mini" style="color:var(--amber)">No name match — pick someone or skip</div>`}</td>
            <td><input class="i" type="date" data-f="pay_date" value="${esc(g.info.pay_date)}" style="min-width:140px"></td>
            <td><input class="i" type="date" data-f="period_start" value="${esc(g.info.period_start)}" style="min-width:140px"><input class="i" type="date" data-f="period_end" value="${esc(g.info.period_end)}" style="min-width:140px;margin-top:4px"></td>
            <td><input class="i" data-f="net_pay" value="${esc(g.info.net_pay)}" inputmode="decimal" style="width:110px"></td></tr>`).join("")}</table></div>
          <label class="check"><input type="checkbox" id="nt" checked> Email each person that their pay stub is ready</label>
          <button class="btn primary" id="go">Upload pay stubs</button><div class="prog hidden" id="pg"><i></i></div><div id="res" class="mini" style="margin-top:8px"></div>`;
        out.querySelector("#go").onclick = async () => {
          const rows = [...out.querySelectorAll("tr[data-k]")].map((tr) => { const g = groups[+tr.dataset.k]; const v = {}; tr.querySelectorAll("[data-f]").forEach((x) => (v[x.dataset.f] = x.value)); return { g, v }; }).filter((r) => r.v.uid);
          if (!rows.length) { toast("Pick at least one person."); return; }
          if (rows.some((r) => !r.v.pay_date)) { toast("Every pay stub needs a pay date."); return; }
          const btn = out.querySelector("#go"), pg = out.querySelector("#pg"), res = out.querySelector("#res");
          btn.disabled = true; pg.classList.remove("hidden");
          const srcCache = new Map(); let ok = 0; const errs = [];
          for (let n = 0; n < rows.length; n++) {
            const { g, v } = rows[n];
            try {
              let src = srcCache.get(g.bytes); if (!src) { src = await PDFLib.PDFDocument.load(g.bytes, { ignoreEncryption: true }); srcCache.set(g.bytes, src); }
              const outDoc = await PDFLib.PDFDocument.create();
              (await outDoc.copyPages(src, g.pages)).forEach((pg2) => outDoc.addPage(pg2));
              const blob = new Blob([await outDoc.save()], { type: "application/pdf" });
              const fd = new FormData();
              fd.set("kind", "paystub"); fd.set("pay_date", v.pay_date); fd.set("period_start", v.period_start); fd.set("period_end", v.period_end); fd.set("net_pay", v.net_pay);
              fd.set("name", `Pay stub ${v.pay_date}.pdf`); if (out.querySelector("#nt").checked) fd.set("notify", "1");
              fd.append("file", blob, `Pay stub ${v.pay_date}.pdf`);
              await api(`/e/${v.uid}/files`, { method: "POST", raw: fd }); ok++;
            } catch (e) { errs.push(`${people.find((p) => p.id === +v.uid)?.name || "?"}: ${e.message}`); }
            pg.firstElementChild.style.width = `${Math.round(((n + 1) / rows.length) * 100)}%`;
          }
          res.innerHTML = `<b style="color:var(--forest-2)">${ok} pay stub${ok === 1 ? "" : "s"} uploaded.</b>${errs.length ? `<div style="color:var(--red)">${errs.map(esc).join("<br>")}</div>` : ""}`;
          btn.disabled = false;
        };
      } catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    }
  }

  /* ---------- router ---------- */
  async function route() {
    const p = location.hash.replace(/^#/, "") || "/";
    let m;
    if ((m = p.match(/^\/reset\/([0-9a-f]{64})$/))) return resetScreen(m[1]);
    if (!S.me) return boot();
    const me = S.me.user.id, mg = manage();
    try {
      if (p === "/" ) return mg ? await teamPage() : await employeePage(me, "overview");
      if (p === "/help") { await employeePage(me, "overview"); if (window.SSHelp) window.SSHelp.open(); return; }
      if (p === "/team" && mg) return await teamPage();
      if ((m = p.match(/^\/timeoff(?:\/(\d+))?$/))) return mg ? await timeoffQueue(m[1]) : await employeePage(me, "timeoff", { open: m[1] });
      if ((m = p.match(/^\/hours(?:\/(\d{4}-\d{2}-\d{2}))?$/))) return mg ? await teamHoursPage(m[1]) : await employeePage(me, "hours", { date: m[1] });
      if (p === "/paystubs") return mg ? await paystubImport() : await employeePage(me, "pay");
      if (p === "/catalog" && mg) return await catalogPage();
      const short = { "/pay": "pay", "/jobs": "jobs", "/training": "training", "/discipline": "records", "/records": "records", "/documents": "documents", "/profile": "profile" };
      if (short[p]) return await employeePage(me, short[p]);
      if ((m = p.match(/^\/e\/(\d+)(?:\/(\w+))?$/))) return await employeePage(+m[1], m[2] || "overview");
      location.hash = "#/";
    } catch (e) { $app.querySelector("main") ? ($app.querySelector("main").innerHTML = `<div class="empty">${esc(e.message)}</div>`) : ($app.innerHTML = `<div class="empty">${esc(e.message)}</div>`); }
  }
  async function boot() {
    const hash = location.hash;
    if (/^#\/reset\//.test(hash)) return route();
    try {
      const st = await apiAuth("/status");
      if (!st.user) return login();
      [S.me, S.opts] = await Promise.all([api("/me"), api("/options")]);
      if (S.me.manage) api("/timeoff?status=Pending").then((r) => { S.pending = r.timeoff.length; const a = document.querySelector('.top nav a[href="#/timeoff"]'); if (a && S.pending && !a.querySelector(".nbadge")) a.insertAdjacentHTML("beforeend", ` <span class="nbadge">${S.pending}</span>`); }).catch(() => {});
      route();
    } catch (e) {
      $app.innerHTML = `<div class="auth"><div class="card"><h1>Staff</h1><p class="c">${esc(e.message)}</p><p style="text-align:center"><a href="/portal/">Back to the team portal</a></p></div></div>`;
    }
  }
  window.addEventListener("hashchange", route);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/staff/sw.js").catch(() => {});
  boot();
})();
