/* Septic Specialists CRM – replaces ServiceM8.
   Single-page app. Talks to /api/crm/* (worker/crm.js) and uses the shared
   Permit Progress logins (/api/permits/auth/*). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, meta: null, jobsFilter: { q: "", status: "open", category: "", queue: "", badge: "" }, sched: { view: "day", day: null } };
  try { Object.assign(S.jobsFilter, JSON.parse(localStorage.getItem("crmJobsFilter") || "{}")); S.jobsFilter.q = ""; } catch {}
  try { S.sched.view = localStorage.getItem("crmSchedView") || "day"; } catch {}

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value ?? o.id : o; const l = typeof o === "object" ? o.label ?? o.name : o;
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  const isOffice = () => S.me && (S.me.role === "staff" || S.me.role === "admin");
  const isAdmin = () => S.me && S.me.role === "admin";
  const byId = (list, id) => (list || []).find((x) => x.id === Number(id));
  const staffName = (id) => (byId(S.meta.staff, id) || {}).name || "";
  const staffColor = (id) => (byId(S.meta.staff, id) || {}).color || "#5A6652";
  const catOf = (id) => byId(S.meta.categories, id);
  const queueOf = (id) => byId(S.meta.queues, id);
  const badgeOf = (id) => byId(S.meta.badges, id);
  const stClass = (s) => "st-" + String(s || "").toLowerCase().replace(/\s+/g, "-");
  const money = (v) => (v === null || v === undefined || v === "" ? "" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); };
  const today = () => (S.meta && S.meta.today) || ymd(new Date());
  const hm = (s) => { if (!s) return ""; const [h, m] = s.slice(11, 16).split(":").map(Number); return `${((h + 11) % 12) + 1}${m ? ":" + pad(m) : ""}${h < 12 ? "am" : "pm"}`; };
  const dayLabel = (s, opt = { weekday: "short", month: "short", day: "numeric" }) => parseDay(s.slice(0, 10)).toLocaleDateString("en-US", opt);
  function when(s) {
    if (!s) return "";
    const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + "Z");
    if (isNaN(d)) return s;
    return d.toLocaleString("en-US", { month: "short", day: "numeric", year: d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined, hour: "numeric", minute: "2-digit" });
  }
  // Times from ServiceM8 / the schedule are already Jacksonville local time, not UTC.
  const localWhen = (s) => s ? `${dayLabel(s)} ${hm(s)}` : "";
  const mapLink = (a) => a ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}` : "";
  const tel = (p) => p ? `<a href="tel:${esc(String(p).replace(/[^\d+]/g, ""))}">${esc(p)}</a>` : "";

  const I = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11 12 4l9 7v9h-6v-6H9v6H3z"/></svg>',
    jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
    board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6 6 0 0 1 3.5 5.5"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 5v14M5 12h14"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" width="22" height="22"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m15 5-7 7 7 7"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" width="18" height="18"><path d="m9 5 7 7-7 7"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
    cam: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  };

  async function api(path, { method = "GET", body, raw, auth } = {}) {
    const res = await fetch((auth ? "/api/permits" : "/api/crm") + path, {
      method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {},
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && !auth) { S.me = null; authScreen("login"); throw new Error(data.error || "Please log in."); }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    if (data.warnings && data.warnings.length) setTimeout(() => toast(data.warnings.join(" "), 6000), 300);
    return data;
  }
  function toast(msg, ms = 2600) {
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;

  function sheet(title, inner, { submit, submitLabel = "Save", danger, onOpen, wide, extraFoot = "" } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate ${wide ? 'style="width:min(760px,100%)"' : ""}><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${submit ? `<div class="foot">${extraFoot}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    const close = () => { scrim.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!submit) return;
      const btn = form.querySelector("button[type=submit]");
      const box = form.querySelector(".errbox");
      box.innerHTML = ""; btn.disabled = true;
      try { const r = await submit(Object.fromEntries(new FormData(form)), form); if (r !== false) close(); }
      catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
    document.body.appendChild(scrim);
    document.body.style.overflow = "hidden";
    onOpen && onOpen(form, close);
    const first = form.querySelector("input:not([type=hidden]):not([type=checkbox]),textarea,select");
    if (first && matchMedia("(min-width:761px)").matches) first.focus();
    return { form, close };
  }

  /* ---------- shell ---------- */
  function shell(active, inner, { wide } = {}) {
    const office = isOffice();
    const nav = office
      ? [["#/", "home", "Home", I.home], ["#/jobs", "jobs", "Jobs", I.jobs], ["#/pipeline", "pipeline", "Pipeline", I.board], ["#/schedule", "schedule", "Schedule", I.cal], ["#/customers", "customers", "Customers", I.people], ["#/more", "more", "More", I.more]]
      : [["#/", "home", "My jobs", I.jobs], ["#/more", "more", "More", I.more]];
    const tabs = office ? nav.filter((n) => n[1] !== "customers") : nav;
    return `<header class="top"><a href="/portal/" title="All apps" aria-label="All apps" style="display:flex"><img src="/logo-300.webp" alt=""></a><div class="brand">Septic Specialists<small>CRM</small></div>
      <nav>${nav.map(([h, k, l]) => `<a href="${h}" class="${active === k ? "on" : ""}">${l}</a>`).join("")}</nav>
      <div class="apps"><a href="/portal/">All apps</a><a href="/permits/">Permits</a><a href="/inventory/">Inventory</a></div>
      <div class="spacer"></div><div class="who">${esc(S.me.name)}</div></header>
      <main class="${wide ? "wide" : ""}">${inner}</main>
      <nav class="tabs">${tabs.map(([h, k, l, ic]) => `<a href="${h}" class="${active === k ? "on" : ""}">${ic}${l}</a>`).join("")}</nav>`;
  }

  /* ---------- auth ---------- */
  function authScreen(kind) {
    const forms = {
      login: `<h1>CRM</h1><p class="c">Log in with your Septic Specialists login</p>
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

  /* ---------- shared bits ---------- */
  function jobRow(j) {
    const cat = catOf(j.category_id), q = queueOf(j.queue_id);
    const badges = String(j.badge_ids || "").split(",").filter(Boolean).map((b) => badgeOf(b)).filter(Boolean);
    const over = j.queue_until && j.queue_until < today();
    return `<a class="jr" href="#/job/${j.id}"><div class="no">#${esc(j.job_no ?? "–")}</div>
      <div class="bd"><div class="nm">${esc(j.customer || j.site_address || "No customer")}</div>
        <div class="sub">${esc(j.site_address || "")}</div>
        <div class="sub">${cat ? `<i class="catdot" style="background:${esc(cat.color || "#8DC63F")}"></i>${esc(cat.name)} · ` : ""}${esc((j.description || "").slice(0, 110))}</div>
        ${badges.length ? `<div>${badges.map((b) => `<span class="bdg">${esc(b.name)}</span>`).join("")}</div>` : ""}</div>
      <div class="rt"><span class="pill ${stClass(j.status)}">${esc(j.status)}</span>
        ${q ? `<span class="${over ? "overdue" : ""}">${esc(q.name)}${j.queue_until ? ` · ${esc(dayLabel(j.queue_until, { month: "short", day: "numeric" }))}` : ""}</span>` : ""}
        ${j.next_visit ? `<span>📅 ${esc(localWhen(j.next_visit))}</span>` : ""}
        ${j.total ? `<span>${money(j.total)}</span>` : ""}</div></a>`;
  }

  /* ---------- home (office) ---------- */
  async function showHome() {
    if (!isOffice()) return showMy();
    $app.innerHTML = shell("home", loading());
    const d = await api("/home");
    const sc = d.status_counts || {};
    const qc = (d.queue_counts || []).map((r) => ({ ...r, q: queueOf(r.queue_id) })).filter((r) => r.q);
    const importNote = !S.meta.imported_at && isAdmin()
      ? `<div class="note-info" style="margin-bottom:14px"><b>Start here:</b> bring your ServiceM8 customers, jobs and schedule in. <a href="#/import">Import from ServiceM8 →</a></div>` : "";
    $app.innerHTML = shell("home", `${importNote}
      <div class="pagehead"><h1>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${esc(S.me.name.split(" ")[0])}</h1><div class="grow"></div>
        <button class="btn primary" data-new>${I.plus} New job</button></div>
      <div class="kpis">
        <a class="kpi" href="#/jobs?status=Quote"><b>${sc.Quote || 0}</b><span>Quotes</span></a>
        <a class="kpi" href="#/jobs?status=Work%20Order"><b>${sc["Work Order"] || 0}</b><span>Work orders</span></a>
        <a class="kpi ${d.unscheduled_work_orders ? "warn" : ""}" href="#/schedule"><b>${d.unscheduled_work_orders}</b><span>To schedule</span></a>
        <a class="kpi" href="#/schedule"><b>${d.today_visits.length}</b><span>Visits today</span></a>
      </div>
      <div class="cols"><div>
        <div class="card"><h3>Today's schedule <span class="count">${d.today_visits.length}</span><a class="btn small ghost act" href="#/schedule">Open schedule</a></h3>
          ${d.today_visits.length ? d.today_visits.slice(0, 12).map((v) => `<a class="visit" href="#/job/${v.job_id}" style="text-decoration:none;color:inherit">
            <i class="catdot" style="background:${esc(staffColor(v.staff_id))};width:12px;height:12px"></i>
            <div class="when">${hm(v.start_at)}–${hm(v.end_at)} · ${esc(staffName(v.staff_id))}<small>#${esc(v.job_no)} ${esc(v.customer || "")} · ${esc(v.site_address || "")}</small></div>
            ${v.checked_out_at ? `<span class="pill st-completed">Done</span>` : v.checked_in_at ? `<span class="pill st-work-order">On site</span>` : ""}</a>`).join("") + (d.today_visits.length > 12 ? `<a class="mini" href="#/schedule">+ ${d.today_visits.length - 12} more on the schedule →</a>` : "") : `<div class="none">Nothing booked today.</div>`}
        </div>
        <div class="card"><h3>Recently updated</h3><div class="jlist">${(d.recent || []).map(jobRow).join("") || `<div class="none">No jobs yet.</div>`}</div></div>
      </div><div>
        <div class="card"><h3>Pipeline<a class="btn small ghost act" href="#/pipeline">Open board</a></h3>
          ${qc.length ? `<table class="t"><tr><th>Queue</th><th>Jobs</th><th>Past due</th></tr>${qc.sort((a, b) => (a.q.sort - b.q.sort) || a.q.name.localeCompare(b.q.name)).map((r) =>
            `<tr><td><a href="#/jobs?queue=${r.queue_id}">${esc(r.q.name)}</a></td><td><b>${r.n}</b></td><td class="${r.overdue ? "overdue" : ""}">${r.overdue || ""}</td></tr>`).join("")}</table>` : `<div class="none">No jobs in queues.</div>`}
        </div>
        <div class="card"><h3>Also here</h3><div class="more">
          <a class="row" href="/permits/"><span>Permit Progress<br><small>Permits, inspections, PPI & finals</small></span>›</a>
          <a class="row" href="/inventory/"><span>Inventory<br><small>Materials, job lists, reorders</small></span>›</a>
          <a class="row" href="#/jobs?unpaid=1"><span>Completed, not paid<br><small>Payment follow-up</small></span>›</a>
          <a class="row" href="#/jobs?quote_sent=0"><span>Quotes not sent yet</span>›</a>
        </div></div>
      </div></div>
      <button class="btn primary fab" data-new>${I.plus} New job</button>`);
    $app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => newJob()));
  }

  /* ---------- my jobs (installers / techs) ---------- */
  async function showMy() {
    $app.innerHTML = shell("home", loading());
    const days = 7;
    const d = await api(`/my?day=${today()}&days=${days}`);
    if (!d.me) { $app.innerHTML = shell("home", `<div class="empty">${esc(d.note)}</div>`); return; }
    const byDay = {};
    for (const v of d.visits) (byDay[v.start_at.slice(0, 10)] ||= []).push(v);
    const daysHtml = Object.keys(byDay).sort().map((day) => `<h3 style="margin:16px 0 8px">${day === today() ? "Today" : esc(dayLabel(day, { weekday: "long", month: "short", day: "numeric" }))}</h3>
      ${byDay[day].map((v) => `<div class="visit"><div class="when">${hm(v.start_at)}–${hm(v.end_at)} · #${esc(v.job_no)} ${esc(v.customer || "")}
        <small>${esc(v.site_address || "")}</small><small>${esc((v.description || "").slice(0, 160))}</small></div>
        <div class="btns"><a class="btn small dark" href="#/job/${v.job_id}">Open job</a>
          ${v.site_address ? `<a class="btn small ghost" target="_blank" rel="noopener" href="${mapLink(v.site_address)}">${I.pin} Directions</a>` : ""}
          ${v.checked_out_at ? `<span class="pill st-completed">Done ${hm(v.checked_out_at)}</span>` : v.checked_in_at
            ? `<button class="btn small primary" data-out="${v.id}">Check out</button><span class="pill st-work-order">On site since ${hm(v.checked_in_at)}</span>`
            : `<button class="btn small primary" data-in="${v.id}">Check in</button>`}</div></div>`).join("")}`).join("");
    $app.innerHTML = shell("home", `<div class="pagehead"><h1>My jobs</h1></div><div class="my">${daysHtml || `<div class="empty">Nothing booked for you in the next ${days} days.</div>`}</div>`);
    $app.querySelectorAll("[data-in],[data-out]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api(`/visits/${b.dataset.in || b.dataset.out}/${b.dataset.in ? "checkin" : "checkout"}`, { method: "POST" }); toast(b.dataset.in ? "Checked in" : "Checked out"); showMy(); }
      catch (e) { toast(e.message); b.disabled = false; }
    }));
  }

  /* ---------- jobs list ---------- */
  async function showJobs(params) {
    const F = S.jobsFilter;
    for (const k of ["status", "queue", "category", "badge"]) if (params.get(k) !== null) F[k] = params.get(k);
    const extra = new URLSearchParams();
    if (params.get("unpaid")) extra.set("unpaid", "1");
    if (params.get("quote_sent")) extra.set("quote_sent", "0");
    if (params.get("customer")) extra.set("customer", params.get("customer"));
    try { localStorage.setItem("crmJobsFilter", JSON.stringify(F)); } catch {}
    const chips = [["open", "Open"], ["Quote", "Quotes"], ["Work Order", "Work orders"], ["Completed", "Completed"], ["Unsuccessful", "Unsuccessful"], ["", "All"]];
    $app.innerHTML = shell("jobs", `<div class="pagehead"><h1>Jobs</h1><div class="search"><span>${I.search}</span><input class="i" id="q" placeholder="Job #, name, address, phone, email" value="${esc(F.q)}"></div>
        <button class="btn primary" data-new>${I.plus} New job</button></div>
      ${extra.toString() ? `<div class="note-info">Showing: ${extra.get("unpaid") ? "completed, not paid" : extra.get("quote_sent") ? "quotes not sent yet" : "one customer's jobs"} · <a href="#/jobs">show all</a></div>` : ""}
      <div class="chips">${chips.map(([v, l]) => `<button class="chip ${F.status === v ? "on" : ""}" data-st="${esc(v)}">${l}</button>`).join("")}</div>
      <div class="filters"><select class="i" id="fcat">${opts(S.meta.categories.filter((c) => c.active), F.category, "All categories")}</select>
        <select class="i" id="fq">${opts([{ id: "none", name: "Not in a queue" }, ...S.meta.queues.filter((q) => q.active)], F.queue, "Any queue")}</select>
        <select class="i" id="fb">${opts(S.meta.badges.filter((b) => b.active), F.badge, "Any badge")}</select></div>
      <div id="list">${loading()}</div>
      <button class="btn primary fab" data-new>${I.plus} New job</button>`);
    const load = async () => {
      const p = new URLSearchParams(extra);
      if (F.q) p.set("q", F.q);
      for (const k of ["status", "queue", "category", "badge"]) if (F[k]) p.set(k, F[k]);
      const box = document.getElementById("list");
      try {
        const d = await api(`/jobs?${p}`);
        if (!document.body.contains(box)) return;
        box.innerHTML = d.jobs.length ? `<div class="jlist two">${d.jobs.map(jobRow).join("")}</div>${d.jobs.length >= 150 ? `<p class="mini" style="margin-top:10px">Showing the 150 most recent. Search to narrow it down.</p>` : ""}`
          : `<div class="empty">No jobs match.</div>`;
      } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    };
    let t;
    document.getElementById("q").addEventListener("input", (e) => { F.q = e.target.value; clearTimeout(t); t = setTimeout(load, 250); });
    $app.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => { F.status = b.dataset.st; $app.querySelectorAll("[data-st]").forEach((x) => x.classList.toggle("on", x === b)); load(); save(); }));
    const save = () => { try { localStorage.setItem("crmJobsFilter", JSON.stringify(F)); } catch {} };
    [["fcat", "category"], ["fq", "queue"], ["fb", "badge"]].forEach(([id, k]) => document.getElementById(id).addEventListener("change", (e) => { F[k] = e.target.value; save(); load(); }));
    $app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => newJob()));
    load();
  }

  /* ---------- new job ---------- */
  function customerPicker(prefix = "") {
    return `<label class="f">Customer</label>
      <div class="search"><span>${I.search}</span><input class="i" data-cust-q placeholder="Search existing customers" autocomplete="off"></div>
      <input type="hidden" name="customer_id"><div data-cust-res style="margin-top:6px"></div>
      <div data-newcust><div class="mini" style="margin-top:8px">…or a new customer:</div>
        <div class="grid2"><div><label class="f">Name</label><input class="i" name="nc_name"></div><div><label class="f">Mobile</label><input class="i" name="nc_mobile" type="tel"></div></div>
        <label class="f">Email</label><input class="i" name="nc_email" type="email"></div>`;
  }
  function wireCustomerPicker(form, onPick) {
    const q = form.querySelector("[data-cust-q]"), res = form.querySelector("[data-cust-res]"), hid = form.querySelector("[name=customer_id]"), nc = form.querySelector("[data-newcust]");
    let t;
    q.addEventListener("input", () => {
      clearTimeout(t);
      hid.value = ""; nc.classList.remove("hidden");
      if (q.value.trim().length < 2) { res.innerHTML = ""; return; }
      t = setTimeout(async () => {
        const d = await api(`/customers?q=${encodeURIComponent(q.value.trim())}`);
        res.innerHTML = d.customers.slice(0, 8).map((c) => `<button type="button" class="chip" data-c="${c.id}" style="margin:0 6px 6px 0">${esc(c.name)}${c.address ? ` · ${esc(c.address.slice(0, 40))}` : ""}</button>`).join("") || `<span class="mini">No match — fill in a new customer below.</span>`;
        res.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", () => {
          const c = d.customers.find((x) => x.id === +b.dataset.c);
          hid.value = c.id; q.value = c.name; res.innerHTML = `<span class="pill st-completed">✓ ${esc(c.name)}</span>`; nc.classList.add("hidden");
          onPick && onPick(c);
        }));
      }, 220);
    });
  }
  function newJob(preset = {}) {
    const tpls = S.meta.templates || [];
    sheet("New job", `${customerPicker()}
      <label class="f">Job address</label><input class="i" name="site_address" value="${esc(preset.site_address || "")}">
      <div class="grid2"><div><label class="f">Template</label><select class="i" name="template_id">${opts(tpls, "", "None")}</select></div>
        <div><label class="f">Category</label><select class="i" name="category_id">${opts(S.meta.categories.filter((c) => c.active), "", "Pick one")}</select></div></div>
      <div class="grid2"><div><label class="f">Status</label><select class="i" name="status">${opts(["Quote", "Work Order"], "Quote")}</select></div>
        <div><label class="f">Queue</label><select class="i" name="queue_id">${opts(S.meta.queues.filter((q) => q.active), "", "None")}</select></div></div>
      <label class="f">Job description</label><textarea class="i" name="description" placeholder="What needs doing"></textarea>
      ${S.meta.mode === "sync" && S.meta.sm8_connected ? `<p class="mini" style="margin-top:8px">It's also added to ServiceM8 with the same job number while you run both.</p>` : ""}`, {
      submitLabel: "Create job", wide: true,
      onOpen: (form) => {
        wireCustomerPicker(form, (c) => { const a = form.querySelector("[name=site_address]"); if (!a.value && c.address) a.value = c.address; });
        form.querySelector("[name=template_id]").addEventListener("change", (e) => {
          const t = tpls.find((x) => x.id === +e.target.value); if (!t) return;
          const d = form.querySelector("[name=description]"); if (!d.value) d.value = t.description || t.name;
          if (t.category_id) form.querySelector("[name=category_id]").value = t.category_id;
        });
      },
      submit: async (f) => {
        const body = { customer_id: f.customer_id || null, site_address: f.site_address, template_id: f.template_id || null, category_id: f.category_id || null,
          status: f.status, queue_id: f.queue_id || null, description: f.description };
        if (!f.customer_id && f.nc_name) body.new_customer = { name: f.nc_name, mobile: f.nc_mobile, email: f.nc_email, address: f.site_address };
        if (!body.customer_id && !body.new_customer && !body.site_address) throw new Error("Pick a customer or enter an address.");
        const r = await api("/jobs", { method: "POST", body });
        toast(`Job #${r.job_no} created`);
        location.hash = `#/job/${r.id}`;
      },
    });
  }

  /* ---------- job page ---------- */
  async function showJob(id) {
    $app.innerHTML = shell(isOffice() ? "jobs" : "home", loading());
    const d = await api(`/jobs/${id}`);
    const j = d.job, edit = d.can_edit;
    const cat = catOf(j.category_id), q = queueOf(j.queue_id);
    const active = new Set(d.badge_ids);
    const over = j.queue_until && j.queue_until < today();
    const contactHtml = d.contacts.length ? d.contacts.map((c) => `<div class="contact"><div class="bd"><div class="ty">${esc(c.type)}</div>
        <b>${esc([c.first, c.last].filter(Boolean).join(" ") || "—")}</b>
        <div class="mini">${[tel(c.mobile), tel(c.phone), c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""].filter(Boolean).join(" · ")}</div></div>
        ${edit ? `<button class="iconbtn" data-contact="${c.id}" aria-label="Edit">${I.edit}</button>` : ""}</div>`).join("") : `<div class="none">No contacts.</div>`;
    const permitCard = d.permit
      ? `<div class="card linkcard"><h3>Permit<a class="btn small ghost act" href="/permits/#/p/${d.permit.id}">Open in Permits</a></h3>
          <dl class="kv"><dt>Permit #</dt><dd>${esc(d.permit.permit_no || "—")}</dd><dt>Status</dt><dd>${esc(d.permit.status || "—")}</dd>
          <dt>Inspection</dt><dd>${esc(d.permit.inspection_stage || "—")}</dd><dt>System</dt><dd>${esc(d.permit.system_type || "—")}${d.permit.county ? ` · ${esc(d.permit.county)}` : ""}</dd></dl>
          ${(d.permit.inspections || []).length ? `<div class="mini" style="margin-top:8px">${d.permit.inspections.map((i) => `${esc(i.kind)}: <b>${esc(i.status)}</b>${i.scheduled_date ? " " + esc(i.scheduled_date) : ""}`).join(" · ")}</div>` : ""}</div>`
      : edit ? `<div class="card linkcard"><h3>Permit</h3><div class="none">No permit linked.</div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn small primary" data-permit-new>Start permit</button><button class="btn small ghost" data-permit-link>Link existing permit #</button></div></div>` : "";
    const mats = d.materials;
    const matCard = mats ? `<div class="card linkcard inv"><h3>Materials<a class="btn small ghost act" href="/inventory/#/lists">Open Inventory</a></h3>
        ${mats.lists.length ? mats.lists.map((l) => `<div class="mini">List: <b>${esc(l.title || "Material list")}</b> · ${esc(l.status)}</div>`).join("") : `<div class="none">No material list yet.</div>`}
        ${mats.pulls.length ? `<table class="t" style="margin-top:8px"><tr><th>Pulled</th><th>Qty</th><th>By</th></tr>${mats.pulls.slice(0, 12).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.qty)} ${esc(p.unit || "")}</td><td class="mini">${esc(p.user_name || "")}</td></tr>`).join("")}</table>` : ""}</div>` : "";
    const visitsHtml = d.visits.length ? d.visits.map((v) => `<div class="visit"><i class="catdot" style="background:${esc(staffColor(v.staff_id))};width:12px;height:12px"></i>
        <div class="when">${esc(localWhen(v.start_at))}–${hm(v.end_at)}<small>${esc(v.staff || "Unassigned")}${v.checked_in_at ? ` · in ${hm(v.checked_in_at)}` : ""}${v.checked_out_at ? ` · out ${hm(v.checked_out_at)}` : ""}${v.note ? ` · ${esc(v.note)}` : ""}</small></div>
        ${edit ? `<button class="iconbtn" data-visit="${v.id}" aria-label="Edit booking">${I.edit}</button>` : ""}
        ${!v.checked_out_at && (edit || v.staff_id === S.meta.my_staff_id) ? `<button class="btn small ${v.checked_in_at ? "primary" : "ghost"}" data-${v.checked_in_at ? "out" : "in"}="${v.id}">${v.checked_in_at ? "Check out" : "Check in"}</button>` : ""}</div>`).join("") : `<div class="none">Not scheduled.</div>`;
    const filesHtml = d.files.length ? d.files.map((f) => `<div class="doc"><div class="ic">${esc((f.name.split(".").pop() || "").slice(0, 4).toUpperCase())}</div>
        <a class="name" href="/api/crm/files/${f.id}" target="_blank" rel="noopener">${esc(f.name)}<small>${esc(f.uploaded_by || "")} · ${esc(when(f.created_at))}</small></a></div>`).join("") : `<div class="none">No files yet.</div>`;
    const notesHtml = d.notes.length ? `<ul class="tl">${d.notes.map((n) => `<li class="${n.kind === "system" ? "system" : ""}"><div class="by">${esc(n.author || "")} · ${esc(n.kind === "sm8" ? localWhen(n.created_at) : when(n.created_at))}</div><div class="body">${esc(n.body)}</div></li>`).join("")}</ul>` : `<div class="none">No notes yet.</div>`;

    $app.innerHTML = shell(isOffice() ? "jobs" : "home", `<a class="back" href="${isOffice() ? "#/jobs" : "#/"}">${I.left} ${isOffice() ? "Jobs" : "My jobs"}</a>
      <div class="jh"><h1>#${esc(j.job_no ?? "")} ${esc(j.customer || "No customer")}<small>${j.site_address ? `<a href="${mapLink(j.site_address)}" target="_blank" rel="noopener">${esc(j.site_address)}</a>` : "No address"}${cat ? ` · <i class="catdot" style="background:${esc(cat.color || "#8DC63F")}"></i>${esc(cat.name)}` : ""}</small></h1>
        ${edit ? `<button class="btn ghost" data-edit>${I.edit} Edit</button><button class="btn primary" data-book>${I.plus} Schedule</button>` : ""}</div>
      ${edit ? `<div class="stbar">${S.meta.statuses.map((s) => `<button data-status="${esc(s)}" class="${j.status === s ? "on" : ""}">${esc(s)}</button>`).join("")}</div>` : `<p style="margin-bottom:12px"><span class="pill ${stClass(j.status)}">${esc(j.status)}</span></p>`}
      <div class="cols"><div>
        <div class="card"><h3>Job</h3>
          <div class="body" style="white-space:pre-wrap">${esc(j.description || "No description.")}</div>
          ${j.work_done ? `<label class="f">Work done</label><div style="white-space:pre-wrap">${esc(j.work_done)}</div>` : ""}
          <dl class="kv" style="margin-top:12px">${j.po_number ? `<dt>PO #</dt><dd>${esc(j.po_number)}</dd>` : ""}${j.total ? `<dt>Total</dt><dd>${money(j.total)} ${j.paid ? `<span class="pill st-completed">Paid</span>` : j.invoice_sent ? `<span class="pill st-work-order">Invoiced</span>` : ""}</dd>` : ""}
            ${j.quote_date ? `<dt>Quoted</dt><dd>${esc(j.quote_date)}${j.quote_sent ? " · sent" : ""}</dd>` : ""}${j.work_order_date ? `<dt>Work order</dt><dd>${esc(j.work_order_date)}</dd>` : ""}${j.completion_date ? `<dt>Completed</dt><dd>${esc(j.completion_date)}</dd>` : ""}</dl>
        </div>
        <div class="card"><h3>Schedule<span class="count">${d.visits.length}</span>${edit ? `<button class="btn small ghost act" data-book>${I.plus} Book</button>` : ""}</h3>${visitsHtml}</div>
        <div class="card"><h3>Notes & diary</h3>
          <div class="addnote"><textarea class="i" id="note" placeholder="Add a note"></textarea><button class="btn dark" data-note>Add</button></div>${notesHtml}</div>
      </div><div>
        ${edit ? `<div class="card"><h3>Pipeline</h3>
          <label class="f" style="margin-top:0">Queue</label><select class="i" id="queue">${opts(S.meta.queues.filter((x) => x.active || x.id === j.queue_id), j.queue_id || "", "Not in a queue")}</select>
          <div class="grid2"><div><label class="f">Assigned to</label><select class="i" id="qstaff">${opts(S.meta.staff.filter((s) => s.active), j.queue_staff_id || "", "Nobody")}</select></div>
            <div><label class="f">Due back</label><input class="i ${over ? "overdue" : ""}" id="quntil" type="date" value="${esc(j.queue_until || "")}"></div></div>
          <label class="f">Badges</label><div>${S.meta.badges.filter((b) => b.active || active.has(b.id)).map((b) => `<button type="button" class="bdg toggle ${active.has(b.id) ? "on" : ""}" data-badge="${b.id}">${esc(b.name)}</button>`).join("")}</div>
        </div>` : q ? `<div class="card"><h3>Queue</h3><b>${esc(q.name)}</b></div>` : ""}
        <div class="card"><h3>Contacts${edit ? `<button class="btn small ghost act" data-contact-new>${I.plus} Add</button>` : ""}</h3>${contactHtml}</div>
        ${permitCard}${matCard}
        <div class="card"><h3>Files & photos<span class="count">${d.files.length}</span><label class="btn small ghost act">${I.cam} Add<input type="file" id="files" multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" hidden></label></h3>${filesHtml}</div>
        ${d.customer && edit ? `<div class="card"><h3>Customer<a class="btn small ghost act" href="#/customer/${d.customer.id}">Open</a></h3><b>${esc(d.customer.name)}</b>
          <div class="mini">${[tel(d.customer.mobile), tel(d.customer.phone), d.customer.email ? esc(d.customer.email) : ""].filter(Boolean).join(" · ")}</div></div>` : ""}
      </div></div>`);

    const reload = () => showJob(id);
    const patch = async (body, msg) => { try { await api(`/jobs/${id}`, { method: "PATCH", body }); if (msg) toast(msg); reload(); } catch (e) { toast(e.message); } };
    $app.querySelectorAll("[data-status]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.status !== j.status) patch({ status: b.dataset.status }, `Now ${b.dataset.status}`); }));
    const qs = document.getElementById("queue");
    if (qs) {
      qs.addEventListener("change", () => patch({ queue_id: qs.value || null }, qs.value ? "Moved to " + queueOf(qs.value).name : "Removed from queue"));
      document.getElementById("qstaff").addEventListener("change", (e) => patch({ queue_staff_id: e.target.value || null }));
      document.getElementById("quntil").addEventListener("change", (e) => patch({ queue_until: e.target.value || null }));
    }
    $app.querySelectorAll("[data-badge]").forEach((b) => b.addEventListener("click", () => {
      b.classList.toggle("on");
      const ids = [...$app.querySelectorAll("[data-badge].on")].map((x) => +x.dataset.badge);
      api(`/jobs/${id}`, { method: "PATCH", body: { badge_ids: ids } }).catch((e) => toast(e.message));
    }));
    $app.querySelector("[data-note]").addEventListener("click", async (e) => {
      const t = document.getElementById("note"); if (!t.value.trim()) return;
      e.target.disabled = true;
      try { await api(`/jobs/${id}/notes`, { method: "POST", body: { body: t.value } }); reload(); } catch (err) { toast(err.message); e.target.disabled = false; }
    });
    document.getElementById("files").addEventListener("change", async (e) => {
      const fd = new FormData(); [...e.target.files].forEach((f) => fd.append("file", f));
      if (!e.target.files.length) return;
      toast("Uploading…");
      try { await api(`/jobs/${id}/files`, { method: "POST", raw: fd }); toast("Uploaded"); reload(); } catch (err) { toast(err.message); }
    });
    $app.querySelectorAll("[data-book]").forEach((b) => b.addEventListener("click", () => bookSheet({ job: { id: j.id, job_no: j.job_no, customer: j.customer } }, reload)));
    $app.querySelectorAll("[data-visit]").forEach((b) => b.addEventListener("click", () => bookSheet({ visit: d.visits.find((v) => v.id === +b.dataset.visit), job: j }, reload)));
    $app.querySelectorAll("[data-in],[data-out]").forEach((b) => b.addEventListener("click", async () => {
      try { await api(`/visits/${b.dataset.in || b.dataset.out}/${b.dataset.in ? "checkin" : "checkout"}`, { method: "POST" }); reload(); } catch (e) { toast(e.message); }
    }));
    const ed = $app.querySelector("[data-edit]");
    if (ed) ed.addEventListener("click", () => editJob(j, reload));
    $app.querySelectorAll("[data-contact]").forEach((b) => b.addEventListener("click", () => contactSheet(id, d.contacts.find((c) => c.id === +b.dataset.contact), reload)));
    const cn = $app.querySelector("[data-contact-new]"); if (cn) cn.addEventListener("click", () => contactSheet(id, null, reload));
    const pn = $app.querySelector("[data-permit-new]");
    if (pn) pn.addEventListener("click", async () => { try { const r = await api(`/jobs/${id}/permit`, { method: "POST", body: { create: true } }); toast("Permit started"); location.href = `/permits/#/p/${r.permit_id}`; } catch (e) { toast(e.message); } });
    const pl = $app.querySelector("[data-permit-link]");
    if (pl) pl.addEventListener("click", () => sheet("Link a permit", `<label class="f">Permit Progress record number</label><input class="i" name="pid" inputmode="numeric" placeholder="The number in the permit's web address, e.g. 42">`, {
      submit: async (f) => { await api(`/jobs/${id}/permit`, { method: "POST", body: { permit_id: f.pid } }); reload(); } }));
  }

  function editJob(j, done) {
    sheet(`Edit job #${j.job_no}`, `
      <label class="f">Job address</label><input class="i" name="site_address" value="${esc(j.site_address || "")}">
      <label class="f">Billing address</label><input class="i" name="billing_address" value="${esc(j.billing_address || "")}">
      <div class="grid2"><div><label class="f">Category</label><select class="i" name="category_id">${opts(S.meta.categories.filter((c) => c.active || c.id === j.category_id), j.category_id || "", "None")}</select></div>
        <div><label class="f">PO #</label><input class="i" name="po_number" value="${esc(j.po_number || "")}"></div></div>
      <label class="f">Job description</label><textarea class="i" name="description" rows="5">${esc(j.description || "")}</textarea>
      <label class="f">Work done</label><textarea class="i" name="work_done" rows="4">${esc(j.work_done || "")}</textarea>
      <div class="grid2"><div><label class="f">Total</label><input class="i" name="total" inputmode="decimal" value="${esc(j.total ?? "")}"></div><div></div></div>
      <label class="check"><input type="checkbox" name="quote_sent" ${j.quote_sent ? "checked" : ""}> Quote sent</label>
      <label class="check"><input type="checkbox" name="invoice_sent" ${j.invoice_sent ? "checked" : ""}> Invoice sent</label>
      <label class="check"><input type="checkbox" name="paid" ${j.paid ? "checked" : ""}> Paid</label>`, {
      wide: true,
      submit: async (f) => {
        await api(`/jobs/${j.id}`, { method: "PATCH", body: { ...f, category_id: f.category_id || null, quote_sent: !!f.quote_sent, invoice_sent: !!f.invoice_sent, paid: !!f.paid } });
        toast("Saved"); done();
      },
    });
  }

  function contactSheet(jobId, c, done) {
    c = c || { type: "JOB" };
    sheet(c.id ? "Edit contact" : "Add contact", `
      <label class="f">Type</label><select class="i" name="type">${opts(["JOB", "BILLING", "PROPERTY MANAGER", "TENANT", "OWNER", "OTHER"], c.type)}</select>
      <div class="grid2"><div><label class="f">First name</label><input class="i" name="first" value="${esc(c.first || "")}"></div><div><label class="f">Last name</label><input class="i" name="last" value="${esc(c.last || "")}"></div></div>
      <div class="grid2"><div><label class="f">Mobile</label><input class="i" name="mobile" type="tel" value="${esc(c.mobile || "")}"></div><div><label class="f">Phone</label><input class="i" name="phone" type="tel" value="${esc(c.phone || "")}"></div></div>
      <label class="f">Email</label><input class="i" name="email" type="email" value="${esc(c.email || "")}">`, {
      submit: async (f) => {
        if (c.id) await api(`/contacts/${c.id}`, { method: "PATCH", body: f });
        else await api(`/jobs/${jobId}/contacts`, { method: "POST", body: f });
        done();
      },
    });
  }

  /* ---------- book / edit a visit ---------- */
  function bookSheet({ job, visit, staffId, start }, done) {
    const v = visit || {};
    const day = (v.start_at || start || "").slice(0, 10) || (S.sched.day || today());
    const st = (v.start_at || start || day + " 08:00").slice(11, 16) || "08:00";
    let en = (v.end_at || "").slice(11, 16);
    if (!en) { const [h, m] = st.split(":").map(Number); en = `${pad(Math.min(h + 2, 23))}:${pad(m)}`; }
    const staff = S.meta.staff.filter((s) => s.active && s.on_schedule);
    sheet(v.id ? "Change booking" : `Schedule${job && job.job_no ? " job #" + job.job_no : ""}`, `
      ${job ? `<p class="mini" style="margin-bottom:4px">${esc(job.customer || "")}</p>` : `<label class="f">Job number</label><input class="i" name="job_no" inputmode="numeric" placeholder="e.g. 1433" required>`}
      <label class="f">Who</label><select class="i" name="staff_id" required>${opts(staff, v.staff_id || staffId || "", "Pick someone")}</select>
      <label class="f">Day</label><input class="i" type="date" name="day" value="${esc(day)}" required>
      <div class="grid2"><div><label class="f">Start</label><input class="i" type="time" name="start" step="900" value="${esc(st)}" required></div>
        <div><label class="f">End</label><input class="i" type="time" name="end" step="900" value="${esc(en)}" required></div></div>
      <label class="f">Note for the crew</label><input class="i" name="note" value="${esc(v.note || "")}">`, {
      submitLabel: v.id ? "Save" : "Book it",
      extraFoot: v.id ? `<button type="button" class="btn danger" data-del>${I.trash}</button>` : "",
      onOpen: (form, close) => {
        const del = form.querySelector("[data-del]");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("Remove this booking?")) return;
          try { await api(`/visits/${v.id}`, { method: "DELETE" }); close(); toast("Booking removed"); done(); } catch (e) { toast(e.message); }
        });
      },
      submit: async (f) => {
        const body = { staff_id: f.staff_id, start_at: `${f.day} ${f.start}`, end_at: `${f.day} ${f.end}`, note: f.note };
        if (v.id) await api(`/visits/${v.id}`, { method: "PATCH", body });
        else {
          let jobId = job && job.id;
          if (!jobId) jobId = (await api(`/jobs/no/${encodeURIComponent(String(f.job_no || "").replace(/\D/g, ""))}`)).id;
          await api(`/jobs/${jobId}/visits`, { method: "POST", body });
        }
        toast("Booked"); done();
      },
    });
  }

  /* ---------- pipeline board ---------- */
  async function showPipeline(params) {
    $app.innerHTML = shell("pipeline", loading(), { wide: true });
    const cat = params.get("category") || "";
    const d = await api(`/pipeline${cat ? "?category=" + cat : ""}`);
    const queues = S.meta.queues.filter((q) => q.active);
    const cols = queues.map((q) => ({ q, jobs: d.jobs.filter((j) => j.queue_id === q.id) }));
    const card = (j) => {
      const over = j.queue_until && j.queue_until < today();
      const c = catOf(j.category_id);
      return `<a class="kc" draggable="true" data-job="${j.id}" href="#/job/${j.id}"><div class="t">#${esc(j.job_no)} ${esc(j.customer || "")}</div>
        <div class="s">${esc(j.site_address || "")}</div>
        <div class="f">${c ? `<i class="catdot" style="background:${esc(c.color || "#8DC63F")}"></i>${esc(c.name)}` : ""}
          ${j.queue_staff_id ? `· ${esc(staffName(j.queue_staff_id).split(" ")[0])}` : ""}
          <span class="due ${over ? "overdue" : ""}">${j.queue_until ? esc(dayLabel(j.queue_until, { month: "short", day: "numeric" })) : ""}</span></div></a>`;
    };
    $app.innerHTML = shell("pipeline", `<div class="pagehead"><h1>Pipeline</h1><div class="grow"></div>
        <select class="i" id="pcat" style="max-width:240px">${opts(S.meta.categories.filter((c) => c.active), cat, "All categories")}</select></div>
      <p class="mini" style="margin:-6px 0 10px">Drag a job to another column to move it${matchMedia("(pointer:coarse)").matches ? " (or open it and change the queue)" : ""}. Red dates are past due.</p>
      <div class="board">${cols.map(({ q, jobs }) => `<div class="col" data-q="${q.id}"><h4>${esc(q.name)}<span class="count">${jobs.length}</span></h4><div class="cards">${jobs.map(card).join("")}</div></div>`).join("")}
        <div class="col" data-q=""><h4>Take out of queue</h4><div class="cards"><div class="none" style="padding:6px">Drop here to remove a job from its queue.</div></div></div></div>`, { wide: true });
    document.getElementById("pcat").addEventListener("change", (e) => { location.hash = `#/pipeline${e.target.value ? "?category=" + e.target.value : ""}`; });
    let dragId = null;
    $app.querySelectorAll(".kc").forEach((k) => {
      k.addEventListener("dragstart", (e) => { dragId = k.dataset.job; k.classList.add("dragging"); e.dataTransfer.setData("text/plain", dragId); });
      k.addEventListener("dragend", () => k.classList.remove("dragging"));
    });
    $app.querySelectorAll(".col").forEach((c) => {
      c.addEventListener("dragover", (e) => { e.preventDefault(); c.classList.add("drop"); });
      c.addEventListener("dragleave", () => c.classList.remove("drop"));
      c.addEventListener("drop", async (e) => {
        e.preventDefault(); c.classList.remove("drop");
        const id = e.dataTransfer.getData("text/plain") || dragId; if (!id) return;
        const el = $app.querySelector(`.kc[data-job="${id}"]`);
        if (el && el.closest(".col") === c) return;
        try {
          await api(`/jobs/${id}`, { method: "PATCH", body: { queue_id: c.dataset.q || null } });
          toast(c.dataset.q ? `Moved to ${queueOf(c.dataset.q).name}` : "Removed from queue");
          showPipeline(params);
        } catch (err) { toast(err.message); }
      });
    });
  }

  /* ---------- schedule / dispatch ---------- */
  const DAY_START = 7, DAY_HOURS = 11; // 7am – 6pm
  const pct = (s) => { const h = +s.slice(11, 13) + +s.slice(14, 16) / 60; return Math.max(0, Math.min(100, ((h - DAY_START) / DAY_HOURS) * 100)); };
  async function showSchedule(params) {
    if (params.get("day")) S.sched.day = params.get("day");
    const day = S.sched.day || today();
    S.sched.day = day;
    const view = S.sched.view;
    const from = view === "week" ? addDays(day, -((parseDay(day).getDay() + 6) % 7)) : day;
    const to = view === "week" ? addDays(from, 6) : day;
    $app.innerHTML = shell("schedule", loading(), { wide: true });
    const [d, u] = await Promise.all([api(`/schedule?from=${from}&to=${to}`), api("/unscheduled")]);
    const staff = S.meta.staff.filter((s) => s.active && s.on_schedule);
    const title = view === "week" ? `${dayLabel(from, { month: "short", day: "numeric" })} – ${dayLabel(to, { month: "short", day: "numeric", year: "numeric" })}` : dayLabel(day, { weekday: "long", month: "long", day: "numeric" });
    // Overlapping bookings for one person go on separate lines inside their row.
    const stack = (list) => {
      const ends = [];
      return list.slice().sort((a, b) => a.start_at.localeCompare(b.start_at)).map((v) => {
        let r = ends.findIndex((e) => e <= v.start_at);
        if (r < 0) { r = ends.length; ends.push(""); }
        ends[r] = v.end_at;
        return { v, r };
      }).map((x, _, all) => ({ ...x, rows: Math.max(1, ...all.map((y) => y.r + 1)) }));
    };
    const lane = (list, attrs = "") => {
      const st = stack(list); const rows = st.length ? st[0].rows : 1;
      return `<div class="lane" ${attrs} style="height:${Math.max(58, rows * 50 + 8)}px">${st.map(({ v, r }) => blk(v, r)).join("")}</div>`;
    };
    const blk = (v, r = 0) => `<a class="blk ${v.checked_out_at ? "done" : v.checked_in_at ? "in" : ""}" data-v="${v.id}" style="top:${4 + r * 50}px;height:46px;bottom:auto;left:${pct(v.start_at)}%;width:${Math.max(3, pct(v.end_at) - pct(v.start_at))}%;background:${esc(staffColor(v.staff_id))}" title="#${esc(v.job_no)} ${esc(v.customer || "")} ${hm(v.start_at)}–${hm(v.end_at)}">
      <b>#${esc(v.job_no)} ${esc(v.customer || "")}</b><span>${hm(v.start_at)}–${hm(v.end_at)} · ${esc((v.site_address || "").split(",")[0])}</span></a>`;
    const dayGrid = `<div class="dgrid"><div class="hours"><div></div><div class="h">${Array.from({ length: DAY_HOURS }, (_, i) => `<span>${hm(`0000-00-00 ${pad(DAY_START + i)}:00`)}</span>`).join("")}</div></div>
      ${staff.map((s) => `<div class="drow"><div class="who"><i style="background:${esc(s.color || "#5A6652")}"></i>${esc(s.name)}</div>
        ${lane(d.visits.filter((v) => v.staff_id === s.id), `data-staff="${s.id}"`)}</div>`).join("")}
      ${d.visits.some((v) => !staff.find((s) => s.id === v.staff_id)) ? `<div class="drow"><div class="who">Other / unassigned</div>${lane(d.visits.filter((v) => !staff.find((s) => s.id === v.staff_id)))}</div>` : ""}</div>`;
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    const weekGrid = `<div class="week">${days.map((dd) => `<div class="day ${dd === today() ? "today" : ""}"><h5><a href="#/schedule?day=${dd}" data-dayview>${esc(dayLabel(dd))}</a></h5>
      ${d.visits.filter((v) => v.start_at.slice(0, 10) === dd).map((v) => `<a class="ev" data-v="${v.id}" style="border-color:${esc(staffColor(v.staff_id))}"><b>${hm(v.start_at)}</b> #${esc(v.job_no)} ${esc(v.customer || "")}<br><span class="mini">${esc(staffName(v.staff_id))}</span></a>`).join("")}</div>`).join("")}</div>`;
    $app.innerHTML = shell("schedule", `<div class="dhead"><h1>${esc(title)}</h1>
        <button class="iconbtn" data-nav="-1" aria-label="Previous">${I.left}</button><button class="btn small ghost" data-nav="0">Today</button><button class="iconbtn" data-nav="1" aria-label="Next">${I.right}</button>
        <input class="i" type="date" id="pick" value="${esc(day)}" style="max-width:170px;min-height:40px">
        <div class="seg"><button data-view="day" class="${view === "day" ? "on" : ""}">Day</button><button data-view="week" class="${view === "week" ? "on" : ""}">Week</button></div>
        <button class="btn primary small" data-book>${I.plus} Book</button></div>
      <div class="dispatch"><div>${view === "week" ? weekGrid : dayGrid}
        ${view === "day" ? `<p class="mini" style="margin-top:8px">Click an empty spot to book someone, or drag a job from the right onto a person's row.</p>` : ""}</div>
        <div class="card uns"><h3>To schedule<span class="count">${u.jobs.length}</span></h3><div class="cards" style="display:grid;gap:8px;max-height:70vh;overflow:auto">
          ${u.jobs.map((j) => `<div class="kc" draggable="true" data-job="${j.id}"><div class="t">#${esc(j.job_no)} ${esc(j.customer || "")}</div><div class="s">${esc(j.site_address || "")}</div>
            <div class="s">${esc((j.description || "").slice(0, 80))}</div></div>`).join("") || `<div class="none">Every work order is booked.</div>`}</div></div></div>`, { wide: true });

    const reload = () => showSchedule(new URLSearchParams());
    $app.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", () => {
      const n = +b.dataset.nav; S.sched.day = n === 0 ? today() : addDays(day, n * (view === "week" ? 7 : 1)); reload();
    }));
    document.getElementById("pick").addEventListener("change", (e) => { if (e.target.value) { S.sched.day = e.target.value; reload(); } });
    $app.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { S.sched.view = b.dataset.view; try { localStorage.setItem("crmSchedView", S.sched.view); } catch {} reload(); }));
    $app.querySelector("[data-book]").addEventListener("click", () => bookSheet({ start: day + " 08:00" }, reload));
    $app.querySelectorAll("[data-v]").forEach((el) => el.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      const v = d.visits.find((x) => x.id === +el.dataset.v);
      sheet(`#${v.job_no} ${v.customer || ""}`, `<p><b>${esc(localWhen(v.start_at))}–${hm(v.end_at)}</b> · ${esc(staffName(v.staff_id))}</p>
        <p class="mini">${esc(v.site_address || "")}</p><p style="margin-top:8px;white-space:pre-wrap">${esc((v.description || "").slice(0, 400))}</p>${v.note ? `<p class="note-info">${esc(v.note)}</p>` : ""}
        <div style="display:flex;gap:8px;margin-top:14px"><a class="btn dark" href="#/job/${v.job_id}" data-close>Open job</a><button type="button" class="btn ghost" data-change>Change booking</button></div>`, {
        onOpen: (form, close) => form.querySelector("[data-change]").addEventListener("click", () => { close(); bookSheet({ visit: v, job: { id: v.job_id, job_no: v.job_no, customer: v.customer } }, reload); }),
      });
    }));
    const slotTime = (lane, clientX) => {
      const r = lane.getBoundingClientRect();
      const h = DAY_START + Math.max(0, Math.min(DAY_HOURS - 0.5, ((clientX - r.left) / r.width) * DAY_HOURS));
      const q = Math.round(h * 2) / 2; // half hours
      return `${day} ${pad(Math.floor(q))}:${q % 1 ? "30" : "00"}`;
    };
    $app.querySelectorAll(".lane[data-staff]").forEach((lane) => {
      lane.addEventListener("click", (e) => { if (e.target !== lane) return; bookSheet({ staffId: +lane.dataset.staff, start: slotTime(lane, e.clientX) }, reload); });
      lane.addEventListener("dragover", (e) => { e.preventDefault(); lane.classList.add("drop"); });
      lane.addEventListener("dragleave", () => lane.classList.remove("drop"));
      lane.addEventListener("drop", (e) => {
        e.preventDefault(); lane.classList.remove("drop");
        const jid = +e.dataTransfer.getData("text/plain"); const j = u.jobs.find((x) => x.id === jid); if (!j) return;
        bookSheet({ job: { id: j.id, job_no: j.job_no, customer: j.customer }, staffId: +lane.dataset.staff, start: slotTime(lane, e.clientX) }, reload);
      });
    });
    $app.querySelectorAll(".uns .kc").forEach((k) => {
      k.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", k.dataset.job));
      k.addEventListener("click", () => { const j = u.jobs.find((x) => x.id === +k.dataset.job); bookSheet({ job: { id: j.id, job_no: j.job_no, customer: j.customer }, start: day + " 08:00" }, reload); });
    });
  }

  /* ---------- customers ---------- */
  async function showCustomers() {
    $app.innerHTML = shell("customers", `<div class="pagehead"><h1>Customers</h1><div class="search"><span>${I.search}</span><input class="i" id="q" placeholder="Name, phone, email, address"></div>
      <button class="btn primary" data-new>${I.plus} New customer</button></div><div id="list">${loading()}</div>`);
    const load = async (q = "") => {
      const d = await api(`/customers${q ? "?q=" + encodeURIComponent(q) : ""}`);
      document.getElementById("list").innerHTML = d.customers.length ? `<div class="jlist two">${d.customers.map((c) => `<a class="jr" href="#/customer/${c.id}"><div class="bd"><div class="nm">${esc(c.name)}</div>
        <div class="sub">${esc(c.address || "")}</div><div class="sub">${esc([c.mobile || c.phone, c.email].filter(Boolean).join(" · "))}</div></div>
        <div class="rt"><span>${c.jobs} job${c.jobs === 1 ? "" : "s"}</span></div></a>`).join("")}</div>` : `<div class="empty">No customers found.</div>`;
    };
    let t;
    document.getElementById("q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); });
    $app.querySelector("[data-new]").addEventListener("click", () => customerSheet(null, (id) => { location.hash = `#/customer/${id}`; }));
    load();
  }
  function customerSheet(c, done) {
    c = c || {};
    sheet(c.id ? "Edit customer" : "New customer", `
      <label class="f">Name</label><input class="i" name="name" value="${esc(c.name || "")}" required>
      <div class="grid2"><div><label class="f">Mobile</label><input class="i" name="mobile" type="tel" value="${esc(c.mobile || "")}"></div><div><label class="f">Phone</label><input class="i" name="phone" type="tel" value="${esc(c.phone || "")}"></div></div>
      <label class="f">Email</label><input class="i" name="email" type="email" value="${esc(c.email || "")}">
      <label class="f">Address</label><input class="i" name="address" value="${esc(c.address || "")}">
      <label class="f">Billing address</label><input class="i" name="billing_address" value="${esc(c.billing_address || "")}" placeholder="Same as address if blank">
      <label class="f">Notes</label><textarea class="i" name="notes">${esc(c.notes || "")}</textarea>`, {
      submit: async (f) => {
        const r = c.id ? await api(`/customers/${c.id}`, { method: "PATCH", body: f }) : await api("/customers", { method: "POST", body: f });
        done(r.id || c.id);
      },
    });
  }
  async function showCustomer(id) {
    $app.innerHTML = shell("customers", loading());
    const d = await api(`/customers/${id}`);
    const c = d.customer;
    $app.innerHTML = shell("customers", `<a class="back" href="#/customers">${I.left} Customers</a>
      <div class="jh"><h1>${esc(c.name)}<small>${c.address ? `<a href="${mapLink(c.address)}" target="_blank" rel="noopener">${esc(c.address)}</a>` : ""}</small></h1>
        <button class="btn ghost" data-edit>${I.edit} Edit</button><button class="btn primary" data-new>${I.plus} New job</button></div>
      <div class="cols"><div><div class="card"><h3>Jobs<span class="count">${d.jobs.length}</span></h3><div class="jlist">${d.jobs.map(jobRow).join("") || `<div class="none">No jobs.</div>`}</div></div></div>
      <div><div class="card"><h3>Details</h3><dl class="kv"><dt>Mobile</dt><dd>${tel(c.mobile) || "—"}</dd><dt>Phone</dt><dd>${tel(c.phone) || "—"}</dd>
        <dt>Email</dt><dd>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "—"}</dd><dt>Billing</dt><dd>${esc(c.billing_address || c.address || "—")}</dd></dl>
        ${c.notes ? `<p style="margin-top:10px;white-space:pre-wrap">${esc(c.notes)}</p>` : ""}</div>
        <div class="card"><h3>Contacts</h3>${d.contacts.map((x) => `<div class="contact"><div class="bd"><div class="ty">${esc(x.type || "")}${x.is_primary ? " · PRIMARY" : ""}</div><b>${esc([x.first, x.last].filter(Boolean).join(" "))}</b>
          <div class="mini">${[tel(x.mobile), tel(x.phone), esc(x.email || "")].filter(Boolean).join(" · ")}</div></div></div>`).join("") || `<div class="none">No contacts.</div>`}</div></div></div>`);
    $app.querySelector("[data-edit]").addEventListener("click", () => customerSheet(c, () => showCustomer(id)));
    $app.querySelector("[data-new]").addEventListener("click", () => {
      newJob({ site_address: c.address });
      setTimeout(() => { const f = document.querySelector(".scrim form"); if (!f) return; f.querySelector("[name=customer_id]").value = c.id; f.querySelector("[data-cust-q]").value = c.name; f.querySelector("[data-newcust]").classList.add("hidden"); }, 30);
    });
  }

  /* ---------- more ---------- */
  function showMore() {
    $app.innerHTML = shell("more", `<div class="pagehead"><h1>More</h1></div>
      <div class="card more">
        ${isOffice() ? `<a class="row" href="#/staff"><span>Staff & schedule colours<br><small>Who shows on the schedule, and which login is theirs</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="#/import"><span>ServiceM8<br><small>${S.meta.mode === "sync" ? "Running side by side" : "Switched over"}${S.meta.last_sync ? ` · last sync ${esc(S.meta.last_sync.slice(0, 16))}` : ""}</small></span>›</a>` : ""}
        <a class="row" href="/permits/"><span>Permit Progress<br><small>Permits, inspections and documents</small></span>›</a>
        <a class="row" href="/inventory/"><span>Inventory<br><small>Materials and job lists</small></span>›</a>
        <button class="row" data-logout><span>Log out<br><small>${esc(S.me.name)} · ${esc(S.me.email)}</small></span>›</button>
      </div>`);
    $app.querySelector("[data-logout]").addEventListener("click", async () => { await api("/auth/logout", { method: "POST", auth: true }).catch(() => {}); S.me = null; authScreen("login"); });
  }

  const PALETTE = ["#2E5A12", "#2F7FA8", "#A86A00", "#B4382B", "#6B4FA0", "#0E8A7A", "#C2551E", "#5A6652", "#8A6A3F", "#3D6FD1", "#9A3D7A", "#4D8B1F", "#1F6E5A", "#7A5C00", "#B0476A"];
  function showStaff() {
    const admin = isAdmin();
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Staff</h1><div class="grow"></div>${admin ? `<button class="btn primary" data-new>${I.plus} Add</button>` : ""}</div>
      <div class="card"><table class="t"><tr><th></th><th>Name</th><th>On schedule</th><th>Login</th><th></th></tr>
      ${S.meta.staff.map((s) => `<tr style="${s.active ? "" : "opacity:.5"}"><td><span class="swatch" style="display:inline-block;background:${esc(s.color || "#5A6652")}"></span></td>
        <td><b>${esc(s.name)}</b><div class="mini">${esc(s.job_title || "")}${s.email ? " · " + esc(s.email) : ""}</div></td>
        <td>${s.on_schedule ? "Yes" : "No"}</td><td class="mini">${esc((S.meta.logins.find((l) => l.id === s.user_id) || {}).name || "")}</td>
        <td>${admin ? `<button class="iconbtn" data-s="${s.id}">${I.edit}</button>` : ""}</td></tr>`).join("")}</table></div>
      <p class="mini" style="margin-top:10px">Installers and techs see their own jobs when their login is linked here (or their login email matches). Give them a login with the role <b>Installer / Tech</b> in Permit Progress → More → Logins.</p>`);
    const edit = (s) => {
      s = s || { color: PALETTE[S.meta.staff.length % PALETTE.length], on_schedule: 1, active: 1 };
      sheet(s.id ? `Edit ${s.name}` : "Add staff", `
        <label class="f">Name</label><input class="i" name="name" value="${esc(s.name || "")}" required>
        <div class="grid2"><div><label class="f">Job title</label><input class="i" name="job_title" value="${esc(s.job_title || "")}"></div><div><label class="f">Mobile</label><input class="i" name="mobile" value="${esc(s.mobile || "")}"></div></div>
        <label class="f">Email</label><input class="i" name="email" type="email" value="${esc(s.email || "")}">
        <label class="f">Their login</label><select class="i" name="user_id">${opts(S.meta.logins.map((l) => ({ id: l.id, name: `${l.name} (${l.email})` })), s.user_id || "", "Not linked")}</select>
        <label class="f">Schedule colour</label><input type="hidden" name="color" value="${esc(s.color || "")}"><div class="swatches">${PALETTE.map((c) => `<span class="swatch ${c === s.color ? "on" : ""}" data-c="${c}" style="background:${c}"></span>`).join("")}</div>
        <label class="check"><input type="checkbox" name="on_schedule" ${s.on_schedule ? "checked" : ""}> Show on the schedule</label>
        <label class="check"><input type="checkbox" name="active" ${s.active ? "checked" : ""}> Active</label>`, {
        onOpen: (form) => form.querySelectorAll("[data-c]").forEach((sw) => sw.addEventListener("click", () => {
          form.querySelectorAll("[data-c]").forEach((x) => x.classList.remove("on")); sw.classList.add("on"); form.querySelector("[name=color]").value = sw.dataset.c; })),
        submit: async (f) => {
          const body = { ...f, on_schedule: !!f.on_schedule, active: !!f.active, user_id: f.user_id || null };
          if (s.id) await api(`/staff/${s.id}`, { method: "PATCH", body }); else await api("/staff", { method: "POST", body });
          await loadMeta(); showStaff();
        },
      });
    };
    $app.querySelectorAll("[data-s]").forEach((b) => b.addEventListener("click", () => edit(S.meta.staff.find((s) => s.id === +b.dataset.s))));
    const nb = $app.querySelector("[data-new]"); if (nb) nb.addEventListener("click", () => edit(null));
  }

  /* ---------- ServiceM8 import & cutover ---------- */
  async function showImport() {
    $app.innerHTML = shell("more", loading());
    const st = await api("/import/status");
    const c = st.counts;
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>ServiceM8</h1></div>
      <div class="card"><h3>What's here now</h3>
        <dl class="kv"><dt>Customers</dt><dd>${c.customers}</dd><dt>Jobs</dt><dd>${c.jobs}</dd><dt>Bookings</dt><dd>${c.visits}</dd><dt>Notes</dt><dd>${c.notes}</dd><dt>Files</dt><dd>${c.files}</dd><dt>Staff</dt><dd>${c.staff}</dd></dl>
        <p class="mini" style="margin-top:8px">${st.imported_at ? `Imported ${esc(st.imported_at.slice(0, 16))}. ` : "Nothing imported yet. "}${st.last_sync ? `Last sync ${esc(st.last_sync.slice(0, 16))}.` : ""}</p></div>
      <div class="card"><h3>Import from ServiceM8</h3>
        ${st.sm8_connected ? `<p>Copies staff, categories, badges, queues, job templates, customers, contacts, every job, the schedule, notes and the list of job files. Running it again updates what's here instead of making duplicates. Files are copied the first time someone opens them.</p>
          <button class="btn primary" data-run style="margin-top:12px">${st.imported_at ? "Run full import again" : "Start import"}</button>
          ${st.imported_at ? `<button class="btn ghost" data-changes style="margin-top:12px">Pull recent changes now</button>` : ""}
          <div class="imp hidden" id="imp">${st.resources.map((r) => `<div class="r" data-r="${r.id}"><span>${esc(r.label)}</span><b>–</b></div>`).join("")}<div class="progress"><i id="bar"></i></div></div>`
          : `<div class="err">ServiceM8 isn't connected. Add the SERVICEM8_API_KEY secret in Cloudflare.</div>`}</div>
      <div class="card"><h3>Running side by side</h3>
        <p>${st.mode === "sync"
          ? "Right now changes made here (status, queue, badges, notes, contacts, new jobs and customers, bookings) are also sent to ServiceM8, and changes made in ServiceM8 come in every hour. Your crew can keep using the ServiceM8 app while you get used to this one."
          : "Switched over: this CRM no longer reads from or writes to ServiceM8."}</p>
        <div style="margin-top:12px">${st.mode === "sync"
          ? `<button class="btn danger" data-mode="standalone">Switch over: stop syncing with ServiceM8</button>`
          : `<button class="btn ghost" data-mode="sync">Turn ServiceM8 sync back on</button>`}</div></div>`);
    const run = $app.querySelector("[data-run]");
    if (run) run.addEventListener("click", async () => {
      if (!confirm("Start the import? It can take a few minutes for a big account. Keep this page open.")) return;
      run.disabled = true;
      const box = document.getElementById("imp"); box.classList.remove("hidden");
      const bar = document.getElementById("bar");
      try {
        for (let i = 0; i < st.resources.length; i++) {
          const r = st.resources[i]; const row = box.querySelector(`[data-r="${r.id}"]`); row.classList.add("on");
          let cursor = "-1", n = 0;
          do {
            const d = await api("/import/step", { method: "POST", body: { resource: r.id, cursor } });
            n += d.count; cursor = d.next_cursor; row.querySelector("b").textContent = n.toLocaleString();
          } while (cursor);
          row.classList.remove("on"); row.classList.add("done");
          bar.style.width = `${Math.round(((i + 1) / st.resources.length) * 100)}%`;
          if (["staff", "category", "badge", "queue", "jobtemplate"].includes(r.id)) await loadMeta();
        }
        await loadMeta();
        toast("Import finished");
        setTimeout(showImport, 1200);
      } catch (e) { toast(e.message, 6000); run.disabled = false; }
    });
    const ch = $app.querySelector("[data-changes]");
    if (ch) ch.addEventListener("click", async () => { ch.disabled = true; try { const r = await api("/import/changes", { method: "POST" }); toast(r.skipped ? "Nothing to do" : "Up to date"); await loadMeta(); showImport(); } catch (e) { toast(e.message); ch.disabled = false; } });
    const md = $app.querySelector("[data-mode]");
    if (md) md.addEventListener("click", async () => {
      const off = md.dataset.mode === "standalone";
      if (off && !confirm("Switch over? After this, nothing here is sent to ServiceM8 and nothing comes in from it. Do a last 'Pull recent changes now' first.")) return;
      await api("/settings", { method: "PATCH", body: { mode: md.dataset.mode } });
      await loadMeta(); showImport();
    });
  }

  /* ---------- router ---------- */
  async function loadMeta() { S.meta = await api("/meta"); }
  async function route() {
    if (!S.me) return;
    const h = location.hash.replace(/^#/, "") || "/";
    const [p, qs] = h.split("?");
    const params = new URLSearchParams(qs || "");
    let m;
    try {
      if (p === "/") return await showHome();
      if (p === "/more") return showMore();
      if ((m = p.match(/^\/job\/(\d+)$/))) return await showJob(+m[1]);
      if (!isOffice()) { location.hash = "#/"; return; }
      if (p === "/jobs") return await showJobs(params);
      if (p === "/pipeline") return await showPipeline(params);
      if (p === "/schedule") return await showSchedule(params);
      if (p === "/customers") return await showCustomers();
      if ((m = p.match(/^\/customer\/(\d+)$/))) return await showCustomer(+m[1]);
      if (p === "/staff") return showStaff();
      if (p === "/import" && isAdmin()) return await showImport();
      location.hash = "#/";
    } catch (e) {
      if (S.me) $app.innerHTML = shell("", `<div class="err">${esc(e.message)}</div><p style="margin-top:12px"><a href="#/">Back to home</a></p>`);
    }
  }
  async function boot() {
    try {
      const st = await api("/auth/status", { auth: true });
      if (!st.user) return authScreen("login");
      S.me = st.user;
      if (!["admin", "staff", "crew"].includes(S.me.role)) { $app.innerHTML = `<div class="auth"><div class="card"><h1>No CRM access</h1><p class="c">Your login is for Permit Progress only.</p><p style="text-align:center"><a href="/permits/">Open Permit Progress</a></p></div></div>`; return; }
      await loadMeta();
      route();
    } catch (e) { $app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  window.addEventListener("hashchange", route);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/crm/sw.js").catch(() => {});
  boot();
})();
