/* Septic Specialists CRM – replaces ServiceM8.
   Single-page app. Talks to /api/crm/* (worker/crm.js) and uses the shared
   Permit Progress logins (/api/permits/auth/*). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const S = { me: null, meta: null, jobsFilter: { q: "", status: "open", category: "", queue: "", badge: "" }, sched: { view: "day", day: null } };
  try { Object.assign(S.jobsFilter, JSON.parse(localStorage.getItem("crmJobsFilter") || "{}")); S.jobsFilter.q = ""; } catch {}
  // Phones and small tablets: lighter defaults (agenda dispatch, fewer suggestions) and a "is-mobile" class for the CSS.
  const isMobile = () => matchMedia("(max-width: 820px)").matches || (matchMedia("(pointer: coarse)").matches && innerWidth < 1024);
  const markMobile = () => document.documentElement.classList.toggle("is-mobile", isMobile());
  markMobile(); addEventListener("resize", markMobile);
  try { S.sched.view = localStorage.getItem("crmSchedView") || (isMobile() ? "agenda" : "day"); } catch {}
  // Long lists: draw 30 rows, then more as you scroll (keeps phones fast).
  function chunked(box, rows, { wrap = "jlist two", first = 30, step = 40 } = {}) {
    let n = 0;
    box.innerHTML = `<div class="${wrap}"></div>`;
    const list = box.firstElementChild;
    const more = () => {
      list.insertAdjacentHTML("beforeend", rows.slice(n, n + (n ? step : first)).join(""));
      n = Math.min(rows.length, n + (n ? step : first));
      if (n < rows.length && !box.querySelector("[data-more]")) box.insertAdjacentHTML("beforeend", `<button type="button" class="btn ghost block" data-more style="margin-top:10px">Show more (${rows.length - n} left)</button>`);
      const b = box.querySelector("[data-more]"); if (b) { if (n >= rows.length) b.remove(); else b.textContent = `Show more (${rows.length - n} left)`; }
    };
    more();
    box.addEventListener("click", (e) => { if (e.target.closest("[data-more]")) more(); });
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { more(); if (n >= rows.length) io.disconnect(); } }, { rootMargin: "600px" });
      const watch = () => { const b = box.querySelector("[data-more]"); if (b) io.observe(b); };
      watch(); new MutationObserver(watch).observe(box, { childList: true });
    }
  }

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // "Quote" is stored as-is (and in ServiceM8) but shown as "Estimate".
  const stl = (s) => (s === "Quote" ? "Estimate" : s);
  const opts = (list, sel, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
    list.map((o) => { const v = typeof o === "object" ? o.value ?? o.id : o; const l = typeof o === "object" ? o.label ?? o.name : stl(o);
      return `<option value="${esc(v)}"${String(v) === String(sel ?? "") ? " selected" : ""}>${esc(l)}</option>`; }).join("");
  // Permissions come with /meta: the role's bundle plus anything changed for this person.
  const can = (k) => !!(S.meta && S.meta.perms ? S.meta.perms[k] : S.me && (S.me.role === "staff" || S.me.role === "admin"));
  const isOffice = () => can("jobs_all");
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
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="m8 12.5 3 3 5-6"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11 12 4l9 7v9h-6v-6H9v6H3z"/></svg>',
    jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
    board: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
    sms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    money: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/><path d="M10 9h2"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6 6 0 0 1 3.5 5.5"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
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

  async function api(path, { method = "GET", body, raw, auth, base } = {}) {
    const res = await fetch((base || (auth ? "/api/permits" : "/api/crm")) + path, {
      method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {},
      body: raw || (body ? JSON.stringify(body) : undefined),
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && !auth && !base) { S.me = null; authScreen("login"); throw new Error(data.error || "Please log in."); }
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    if (data.warnings && data.warnings.length) setTimeout(() => toast(data.warnings.join(" "), 6000), 300);
    if (method === "POST" && (/^\/visits\/\d+\/checkin$/.test(path) || /^\/jobs\/\d+\/checkin-now$/.test(path))) window.dispatchEvent(new CustomEvent("crm:checkin", { detail: data }));
    return data;
  }
  function toast(msg, ms = 2600) {
    const t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  const apiP = (path, o = {}) => api(path, { ...o, base: "/api/permits" });   // Permit Progress
  const apiI = (path, o = {}) => api(path, { ...o, base: "/api/inventory" }); // Inventory
  const loading = () => `<div class="loading"><div class="spin"></div></div>`;

  function sheet(title, inner, { submit, submitLabel = "Save", danger, onOpen, wide, extraFoot = "" } = {}) {
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate ${wide ? 'style="width:min(760px,100%)"' : ""}><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${I.x}</button></div>
      <div class="body">${inner}</div><div class="errbox"></div>
      ${submit ? `<div class="foot">${extraFoot}<button type="button" class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" type="submit">${esc(submitLabel)}</button></div>` : ""}</form>`;
    const close = () => { if (scrim.contains(document.activeElement)) document.activeElement.blur(); scrim.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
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
    const nav = (office
      ? [["#/", "home", "Home", I.home], ["#/jobs", "jobs", "Jobs", I.jobs], ["#/dispatch", "dispatch", "Dispatch board", I.cal, "schedule"], ["#/invoicing", "invoicing", "Invoicing", I.money, "billing"], ["#/texts", "texts", "Texts", I.sms, "texts"], ["#/customers", "customers", "Customers", I.people], ["#/tasks", "tasks", "Tasks", I.check], ["#/more", "more", "More", I.more]]
      : [["#/", "home", "My day", I.home], ["#/dispatch", "dispatch", "Dispatch", I.cal, "schedule"], ["#/invoicing", "invoicing", "Invoicing", I.money, "billing"], ["#/tasks", "tasks", "Tasks", I.check], ["#/progress", "progress", "My progress", I.chart], ["#/more", "more", "More", I.more]]).filter((n) => !n[4] || can(n[4]));
    const tabs = office ? nav.filter((n) => n[1] !== "texts" && n[1] !== "tasks").map((n) => (n[1] === "dispatch" ? [n[0], n[1], "Dispatch", n[3]] : n)) : nav;
    return `<header class="top"><a href="/portal/" title="Portal" aria-label="Portal" style="display:flex"><img src="/logo-300.webp" alt=""></a><div class="brand">Septic Specialists<small>CRM</small></div>
      <nav>${nav.map(([h, k, l]) => `<a href="${h}" class="${active === k ? "on" : ""}">${l}${k === "texts" && S.meta && S.meta.unread_texts ? ` <span class="nbadge">${S.meta.unread_texts}</span>` : ""}</a>`).join("")}</nav>
      <a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a>
      <div class="spacer"></div>${office ? `<div class="bellwrap"><button type="button" class="bell" data-bell aria-label="Notifications" aria-expanded="false">${I.bell}<span class="bcount" ${S.notif && S.notif.count ? "" : "hidden"}>${S.notif && S.notif.count > 99 ? "99+" : (S.notif && S.notif.count) || ""}</span></button><div class="notifp" hidden></div></div>` : ""}<div class="who">${esc(S.me.name)}</div></header>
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
      <div class="rt"><span class="pill ${stClass(j.status)}">${esc(stl(j.status))}</span>
        ${q ? `<span class="${over ? "overdue" : ""}">${esc(q.name)}${j.queue_until ? ` · ${esc(dayLabel(j.queue_until, { month: "short", day: "numeric" }))}` : ""}</span>` : ""}
        ${j.next_visit ? `<span>📅 ${esc(localWhen(j.next_visit))}</span>` : ""}
        ${j.total ? `<span>${money(j.total)}</span>` : ""}</div></a>`;
  }

  /* ---------- home (office) ---------- */
  async function showHome() {
    if (!isOffice()) return showMy();
    $app.innerHTML = shell("home", loading());
    const d = await api("/home");
    const inv = d.invoicing || { ready: 0, unpaid: 0, owed: 0, quotes_to_send: 0 };
        const importNote = !S.meta.imported_at && isAdmin()
      ? `<div class="note-info" style="margin-bottom:14px"><b>Start here:</b> bring your ServiceM8 customers, jobs and schedule in. <a href="#/import">Import from ServiceM8 →</a></div>` : "";
    $app.innerHTML = shell("home", `${importNote}
      <div class="pagehead"><h1>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${esc(S.me.name.split(" ")[0])}</h1><div class="grow"></div>
        ${permitBtn()}<button class="btn primary" data-new>${I.plus} New job</button></div>
      <div class="kpis">
        <a class="kpi ${d.unscheduled_work_orders ? "warn" : ""}" href="#/dispatch"><b>${d.unscheduled_work_orders}</b><span>To schedule</span></a>
        <a class="kpi" href="#/dispatch"><b>${d.today_visits.length}</b><span>Visits today</span></a>
        <a class="kpi ${inv.ready ? "warn" : ""}" href="#/invoicing?view=ready"><b>${inv.ready}</b><span>Ready to invoice</span></a>
        <a class="kpi" href="#/invoicing?view=unpaid"><b>${money(inv.owed).replace(/\.00$/, "")}</b><span>Owed (${inv.unpaid} unpaid)</span></a>
      </div>
      <div data-woready></div>
      <div id="agentstrip"></div>
      <div id="assistant"></div>
      <div class="cols"><div>
        <div class="card"><h3>Today's schedule <span class="count">${d.today_visits.length}</span><a class="btn small ghost act" href="#/dispatch">Dispatch board</a></h3>
          ${d.today_visits.length ? d.today_visits.slice(0, 12).map((v) => `<a class="visit" href="#/job/${v.job_id}" style="text-decoration:none;color:inherit">
            <i class="catdot" style="background:${esc(staffColor(v.staff_id))};width:12px;height:12px"></i>
            <div class="when">${hm(v.start_at)}–${hm(v.end_at)} · ${esc(staffName(v.staff_id))}<small>#${esc(v.job_no)} ${esc(v.customer || "")} · ${esc(v.site_address || "")}</small></div>
            ${v.checked_out_at ? `<span class="pill st-completed">Done</span>` : v.checked_in_at ? `<span class="pill st-work-order">On site</span>` : ""}</a>`).join("") + (d.today_visits.length > 12 ? `<a class="mini" href="#/dispatch">+ ${d.today_visits.length - 12} more on the dispatch board →</a>` : "") : `<div class="none">Nothing booked today.</div>`}
        </div>
        <div class="card"><h3>Recently updated</h3><div class="jlist">${(d.recent || []).map(jobRow).join("") || `<div class="none">No jobs yet.</div>`}</div></div>
      </div><div>
        ${(d.texts || []).length ? `<div class="card newtexts"><h3>New texts<span class="count">${d.texts.length}</span><a class="btn small ghost act" href="#/texts">Open</a></h3>
          ${d.texts.map((t) => `<a class="trow" href="${t.job_id ? `#/job/${t.job_id}` : "#/texts?view=unmatched"}"><b>${esc(t.customer || t.from_addr)}</b>${t.job_no ? ` · #${esc(t.job_no)}` : " · not on a job"}<span class="mini">${esc(when(t.sent_at))}</span><div>${esc((t.body || "📷 photo").slice(0, 120))}</div></a>`).join("")}</div>` : ""}
        <div class="card"><h3>Invoicing<a class="btn small ghost act" href="#/invoicing">Open</a></h3><div class="more">
          <a class="row" href="#/invoicing?view=ready"><span>Ready to invoice<br><small>Completed jobs not invoiced yet</small></span><b>${inv.ready}</b></a>
          <a class="row" href="#/invoicing?view=unpaid"><span>Sent, not paid<br><small>${money(inv.owed)} owed</small></span><b>${inv.unpaid}</b></a>
          <a class="row" href="#/invoicing?view=quotes"><span>Estimates to send</span><b>${inv.quotes_to_send}</b></a>
        </div></div>
        <div class="card"><h3>Also here</h3><div class="more">
          <a class="row" href="/permits/"><span>Permit Progress<br><small>Permits, inspections, PPI & finals</small></span>›</a>
          <a class="row" href="/inventory/"><span>Inventory<br><small>Materials, job lists, reorders</small></span>›</a>
        </div></div>
      </div></div>
      <button class="btn primary fab" data-new>${I.plus} New job</button>`);
    $app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => newJob()));
    { const wr = $app.querySelector("[data-woready]"); if (wr && window.WorkOrders && can("jobs_edit")) window.WorkOrders.api("/ready").then(({ jobs }) => { if (!jobs.length || !wr.isConnected) return; wr.innerHTML = `<div class="note-info" style="margin-bottom:14px"><b>${jobs.length} job${jobs.length === 1 ? " has" : "s have"} every work order closed</b> but the job is still open. <button type="button" class="linkbtn">See them</button></div>`; wr.querySelector("button").addEventListener("click", () => window.WorkOrders.readySheet({ sheet }).catch((e) => toast(e.message))); }).catch(() => {}); }
    $app.querySelectorAll("[data-permitup]").forEach((b) => b.addEventListener("click", () => permitScan()));
    if (window.Assistant) Assistant.mount(document.getElementById("assistant"), { api });
    if (window.Agents && can("assistant")) Agents.homeCard(document.getElementById("agentstrip"), api);
  }

  /* ---------- my jobs (installers / techs) ---------- */
  async function showMy() {
    $app.innerHTML = shell("home", loading());
    const d = await api("/my/dash");
    if (!d.me) { $app.innerHTML = shell("home", `<div class="pagehead"><h1>My day</h1></div><div class="empty">${esc(d.note)}</div>`); return; }
    const sm = d.summary, w = d.week || {}, hr = new Date().getHours();
    const kindTag = (v) => (v.kind && v.kind !== "job" ? `<span class="vkind ${esc(v.kind)}">${esc(vkLabel(v.kind))}</span> ` : "");
    const btns = (v) => `<div class="btns"><a class="btn small dark" href="#/job/${v.job_id}">Open job</a>
        ${v.site_address ? `<button type="button" class="btn small ghost" data-vnavto="${v.id}">${I.pin} Navigate</button>` : ""}
        ${v.checked_out_at ? `<span class="pill st-completed">Done ${hm(v.checked_out_at)}</span>` : v.checked_in_at
          ? `<button class="btn small primary" data-out="${v.id}">Check out</button><span class="pill st-work-order">On site since ${hm(v.checked_in_at)}</span>`
          : `<button class="btn small primary" data-in="${v.id}">Check in</button>`}</div>`;
    const focus = sm.on_site || sm.next;
    const focusHtml = focus ? `<div class="card mfocus tapv ${sm.on_site ? "onsite" : ""}" data-vtap="${focus.id}"><div class="lbl">${sm.on_site ? "On site now" : focus.start_at.slice(0, 10) === d.today ? "Next job" : "Next job · " + esc(dayLabel(focus.start_at.slice(0, 10), { weekday: "long", month: "short", day: "numeric" }))}</div>
        <div class="t">${hm(focus.start_at)}–${hm(focus.end_at)} · ${kindTag(focus)}#${esc(focus.job_no)} ${esc(focus.customer || "")}</div>
        <div class="a">${focus.site_address ? `<a href="#" class="navaddr" data-vnavto="${focus.id}" title="Navigate here">${I.pin}${esc(focus.site_address)}</a>` : ""}</div>${focus.description ? `<div class="mini">${esc(focus.description.slice(0, 220))}</div>` : ""}${focus.note ? `<div class="mini"><b>Note:</b> ${esc(focus.note)}</div>` : ""}
        ${btns(focus)}</div>` : `<div class="card mfocus"><div class="lbl">Next job</div><div class="t">Nothing else booked for you this week.</div></div>`;
    const tile = (n, l, href) => `<${href ? `a href="${href}"` : "div"} class="mtile"><b>${n ?? 0}</b><span>${l}</span></${href ? "a" : "div"}>`;
    const tiles = `<div class="mtiles">${tile(`${sm.done_today}/${sm.today}`, "Done today")}${tile(sm.week_ahead, "Booked next 7 days")}
      ${tile(w.jobs, "Jobs this week", "#/progress")}${w.pumpouts ? tile(w.pumpouts, "Pump-outs", "#/progress") : ""}${w.installs ? tile(w.installs, "Installs", "#/progress") : ""}${w.service ? tile(w.service, "Service calls", "#/progress") : ""}${w.loads ? tile(w.loads, "Loads hauled", "#/progress") : ""}${w.hours ? tile(Math.round(w.hours * 10) / 10, "Hours on site", "#/progress") : ""}</div>`;
    const byDay = {};
    for (const v of d.upcoming) (byDay[v.start_at.slice(0, 10)] ||= []).push(v);
    const daysHtml = Object.keys(byDay).sort().map((day) => `<h3 class="mday">${day === d.today ? "Today" : esc(dayLabel(day, { weekday: "long", month: "short", day: "numeric" }))}<span class="count">${byDay[day].length}</span></h3>
      ${byDay[day].map((v) => `<div class="visit tapv" data-vtap="${v.id}"><div class="when">${hm(v.start_at)}–${hm(v.end_at)} · ${kindTag(v)}#${esc(v.job_no)} ${esc(v.customer || "")}
        <small>${v.site_address ? `<a href="#" class="navaddr" data-vnavto="${v.id}" title="Navigate here">${I.pin}${esc(v.site_address)}</a>` : ""}</small><small>${esc((v.description || "").slice(0, 160))}</small></div>${btns(v)}</div>`).join("")}`).join("");
    const AIC = { done: "check", in: "pin", note: "edit", photo: "cam", file: "file", receipt: "money" };
    const actHtml = d.activity.length ? d.activity.map((a) => `<${a.job_id ? `a href="#/job/${a.job_id}"` : "div"} class="mact"><span class="ic">${I[AIC[a.type]] || ""}</span>
        <span class="bd"><span>${esc(a.text)}</span><small>${esc(dayLabel(a.at.slice(0, 10), { weekday: "short", month: "short", day: "numeric" }))} ${hm(a.at)}${a.job_no ? ` · job #${esc(a.job_no)}` : ""}</small></span></${a.job_id ? "a" : "div"}>`).join("")
      : `<div class="none">Nothing in the last two weeks yet.</div>`;
    $app.innerHTML = shell("home", `<div class="pagehead"><h1>Good ${hr < 12 ? "morning" : hr < 17 ? "afternoon" : "evening"}, ${esc(String(d.me.name).split(" ")[0])}<small class="mini" style="display:block;font-weight:400">${esc(dayLabel(d.today, { weekday: "long", month: "long", day: "numeric" }))}${d.me.job_title ? " · " + esc(d.me.job_title) : ""}</small></h1></div>
      <div class="mydash">${focusHtml}${tiles}
        <div class="cols"><div><div class="card"><h3>My schedule<span class="count">${d.upcoming.length}</span></h3><div class="my">${daysHtml || `<div class="none">Nothing booked for you in the next 7 days.</div>`}</div></div></div>
        <div><div class="card"><h3>My activity<span class="mini" style="font-weight:400;margin-left:6px">last 2 weeks</span></h3><div class="macts">${actHtml}</div>
          <a class="btn small ghost" href="#/progress" style="margin-top:10px">${I.chart} My progress</a></div></div></div></div>`);
    const allV = [...d.upcoming, ...(focus ? [focus] : [])], vById = (id) => allV.find((x) => String(x.id) === String(id));
    $app.querySelectorAll("[data-vtap]").forEach((el) => el.addEventListener("click", (e) => {
      if (e.target.closest("a,button")) return; const v = vById(el.dataset.vtap); if (v) visitChoice(v);
    }));
    $app.querySelectorAll("[data-vnavto]").forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); const v = vById(b.dataset.vnavto); if (v) navigateTo(v); }));
    setTimeout(arrivalCheck, 1200);
    $app.querySelectorAll("[data-in],[data-out]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api(`/visits/${b.dataset.in || b.dataset.out}/${b.dataset.in ? "checkin" : "checkout"}`, { method: "POST" }); { const n = navGet(); if (n && b.dataset.in && String(n.visit_id) === String(b.dataset.in)) navSet(null); } toast(b.dataset.in ? "Checked in" : "Checked out"); showMy(); }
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
    const chips = [["open", "Open jobs (estimate + work order)"], ["Quote", "Estimate"], ["Work Order", "Work Order"], ["Completed", "Completed"], ["Unsuccessful", "Unsuccessful"], ["", "All statuses"]];
    $app.innerHTML = shell("jobs", `<div class="pagehead"><h1>Jobs</h1><div class="search"><span>${I.search}</span><input class="i" id="q" placeholder="Job #, name, address, phone, email" value="${esc(F.q)}"></div>
        ${permitBtn()}<button class="btn primary" data-new>${I.plus} New job</button></div>
      ${extra.toString() ? `<div class="note-info">Showing: ${extra.get("unpaid") ? "completed, not paid" : extra.get("quote_sent") ? "quotes not sent yet" : "one customer's jobs"} · <a href="#/jobs">show all</a></div>` : ""}
      <div class="filters"><select class="i" id="fst">${opts(chips.map(([v, l]) => ({ value: v, label: l })), F.status)}</select><select class="i" id="fcat">${opts(S.meta.categories.filter((c) => c.active), F.category, "All categories")}</select>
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
        if (!d.jobs.length) box.innerHTML = `<div class="empty">No jobs match.</div>`;
        else { chunked(box, d.jobs.map(jobRow)); if (d.jobs.length >= 150) box.insertAdjacentHTML("beforeend", `<p class="mini" style="margin-top:10px">Showing the 150 most recent. Search to narrow it down.</p>`); }
      } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    };
    let t;
    document.getElementById("q").addEventListener("input", (e) => { F.q = e.target.value; clearTimeout(t); t = setTimeout(load, 250); });
    const save = () => { try { localStorage.setItem("crmJobsFilter", JSON.stringify(F)); } catch {} };
    [["fst", "status"], ["fcat", "category"], ["fq", "queue"], ["fb", "badge"]].forEach(([id, k]) => document.getElementById(id).addEventListener("change", (e) => { F[k] = e.target.value; save(); load(); }));
    $app.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => newJob()));
    { const wr = $app.querySelector("[data-woready]"); if (wr && window.WorkOrders && can("jobs_edit")) window.WorkOrders.api("/ready").then(({ jobs }) => { if (!jobs.length || !wr.isConnected) return; wr.innerHTML = `<div class="note-info" style="margin-bottom:14px"><b>${jobs.length} job${jobs.length === 1 ? " has" : "s have"} every work order closed</b> but the job is still open. <button type="button" class="linkbtn">See them</button></div>`; wr.querySelector("button").addEventListener("click", () => window.WorkOrders.readySheet({ sheet }).catch((e) => toast(e.message))); }).catch(() => {}); }
    $app.querySelectorAll("[data-permitup]").forEach((b) => b.addEventListener("click", () => permitScan()));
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
  /* ---------- upload a permit: new job card + estimate (crm/permitscan.js) ---------- */
  const permitBtn = () => (can("jobs_edit") ? `<button class="btn ghost" data-permitup>${I.file} Upload permit</button>` : "");
  function permitScan(preset) {
    window.PermitScan.open(scanCtx(), preset);
  }
  function scanCtx() {
    return { sheet, esc, I, money, api, apiP, S, opts, toast, can, today, pdfLibs, customerPicker, wireCustomerPicker, PR: window.CrmPricing,
      goJob: (id) => { if (location.hash === `#/job/${id}`) route(); else location.hash = `#/job/${id}`; } };
  }
  function newJob(preset = {}) {
    const tpls = S.meta.templates || [];
    sheet("New job", `${customerPicker()}
      <label class="f">Job address</label><input class="i" name="site_address" value="${esc(preset.site_address || "")}">
      <div class="grid2"><div><label class="f">Template</label><select class="i" name="template_id">${opts(tpls, "", "None")}</select></div>
        <div><label class="f">Category</label><select class="i" name="category_id">${opts(S.meta.categories.filter((c) => c.active), "", "Pick one")}</select></div></div>
      <div class="grid2"><div><label class="f">Status</label><select class="i" name="status">${opts(["Quote", "Work Order"], "Quote")}</select></div>
        <div><label class="f">Queue</label><select class="i" name="queue_id">${opts(S.meta.queues.filter((q) => q.active), "", "None")}</select></div></div>
      <label class="f">Job description</label><textarea class="i" name="description" rows="4" placeholder="What needs doing. A few words is fine."></textarea>${descTools()}
      ${S.meta.mode === "sync" && S.meta.sm8_connected ? `<p class="mini" style="margin-top:8px">It's also added to ServiceM8 with the same job number while you run both.</p>` : ""}`, {
      submitLabel: "Create job", wide: true,
      onOpen: (form) => {
        wireCustomerPicker(form, (c) => { const a = form.querySelector("[name=site_address]"); if (!a.value && c.address) a.value = c.address; });
        wireDescTools(form, { category: () => catName(form) });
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
    const j = d.job, edit = d.can_edit, J = d.can || { edit, schedule: edit, billing: edit, payments: edit, texts: true, all: edit }, sched = J.schedule;
    S.jobCan = J;
    const cat = catOf(j.category_id), q = queueOf(j.queue_id);
    const active = new Set(d.badge_ids);
    const over = j.queue_until && j.queue_until < today();
    const contactHtml = d.contacts.length ? d.contacts.map((c) => `<div class="contact"><div class="bd"><div class="ty">${esc(c.type)}</div>
        <b>${esc([c.first, c.last].filter(Boolean).join(" ") || "—")}</b>
        <div class="mini">${[tel(c.mobile), tel(c.phone), c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""].filter(Boolean).join(" · ")}</div></div>
        ${edit ? `<button class="iconbtn" data-contact="${c.id}" aria-label="Edit">${I.edit}</button>` : ""}</div>`).join("") : `<div class="none">No contacts.</div>`;
    const ab = d.asbuilt, abLine = `<div class="abrow"><button type="button" class="btn small ${ab ? "ghost" : "primary"}" data-asbuilt>${ab ? `${I.edit} As-built site plan` : `${I.plus} As-built site plan`}</button>
      <span class="mini">${ab ? `Saved ${esc(when(ab.at))}${ab.by ? " by " + esc(ab.by) : ""}` : "Draw what was really installed (after the install)."}</span></div>`;
    const permitCard = d.permit && !d.permit.crew
      ? `<div class="card linkcard${edit ? " click" : ""}" ${edit ? "data-permit-open" : ""}><h3>Permit<span class="act" style="display:flex;gap:6px"><button class="btn small ghost" data-asbuilt>As-built</button>${edit ? `<button class="btn small ghost" data-permit-open>${I.edit} Open</button>` : ""}</span></h3>
          <dl class="kv"><dt>Permit #</dt><dd>${esc(d.permit.permit_no || "—")}</dd><dt>Status</dt><dd>${esc(d.permit.status || "—")}</dd>
          <dt>Inspection</dt><dd>${esc(d.permit.inspection_stage || "—")}</dd><dt>System</dt><dd>${esc(d.permit.system_type || "—")}${d.permit.county ? ` · ${esc(d.permit.county)}` : ""}</dd></dl>
          ${(d.permit.inspections || []).length ? `<div class="mini" style="margin-top:8px">${d.permit.inspections.map((i) => `${esc(i.kind)}: <b>${esc(i.status)}</b>${i.scheduled_date ? " " + esc(i.scheduled_date) : ""}`).join(" · ")}</div>` : ""}${edit && !(d.permit.top_docs || []).some((x) => x.category === "permit") ? `<div class="abrow"><button type="button" class="btn small ghost" data-permitjob>${I.file} Upload permit</button><span class="mini">Reads it and fills in the job.</span></div>` : ""}${abLine}</div>`
      : edit ? `<div class="card linkcard"><h3>Permit</h3><div class="none">No permit on this job yet. Start one from this job: it looks the property up in the county records and draws the site plan.</div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn small primary" data-permit-open>${I.plus} Start permit</button><button class="btn small ghost" data-permitjob>${I.file} Upload permit</button></div>${abLine}</div>`
      : `<div class="card linkcard"><h3>Site plan<button class="btn small ghost act" data-asbuilt>As-built</button></h3>${abLine}</div>`;
    const mats = d.materials || (edit ? { lists: [], pulls: [] } : null);
    const matCard = mats ? `<div class="card linkcard inv"><h3>Materials${edit ? `<button class="btn small ${mats.lists.length ? "ghost" : "primary"} act" data-mat-open>${mats.lists.length ? `${I.edit} Edit list` : `${I.plus} Add materials`}</button>` : ""}</h3>
        ${mats.lists.length ? mats.lists.map((l) => `<div class="mini">List: <b>${esc(l.title || "Material list")}</b> · ${esc(l.status)}</div>`).join("") : `<div class="none">No material list yet.${!j.sm8_uuid ? " (Needs the job to be in ServiceM8.)" : ""}</div>`}
        ${mats.pulls.length ? `<table class="t" style="margin-top:8px"><tr><th>Pulled</th><th>Qty</th><th>By</th></tr>${mats.pulls.slice(0, 12).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.qty)} ${esc(p.unit || "")}</td><td class="mini">${esc(p.user_name || "")}</td></tr>`).join("")}</table>` : ""}</div>` : "";
    const sd = d.sand;
    const sandBox = sd && (sd.needed > 0 || sd.delivered > 0 || sd.manual !== null) ? `<div class="sandbox"><div><b>Sand / fill: ${esc(sd.delivered)} of ${esc(sd.needed)} load${sd.needed == 1 ? "" : "s"} delivered</b>
        <small>${sd.manual !== null ? `Loads needed set by hand (estimate has ${esc(sd.quoted)})` : `From the estimate${sd.material ? ": " + esc(sd.material) : ""}`}${sd.remaining > 0 ? ` · ${esc(sd.remaining)} to go` : sd.needed ? " · all delivered" : ""}</small>
        ${sd.remaining > 0 && !d.visits.some((v) => String(v.start_at || "").slice(0, 10) >= new Date().toLocaleDateString("en-CA")) ? `<small class="warnline">Not on the dump truck board until a visit is booked.</small>` : ""}</div>
        ${d.can_edit ? `<button class="btn small ghost" data-sandset>Loads needed</button>` : ""}</div>`
      : d.can_edit ? `<div class="sandbox"><div><small>No sand or fill on the estimate.</small></div><button class="btn small ghost" data-sandset>Loads needed</button></div>` : "";
    const rcptCard = !(S.meta.apps && S.meta.apps.driver) ? "" : `<div class="card linkcard"><h3>Truck receipts<button class="btn small primary act" data-rcpt>${I.plus} New receipt</button></h3>${sandBox}<div data-rcptlist><div class="mini">Loading…</div></div></div>`;
    const nowS = new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
    const vSorted = [...d.visits.filter((v) => v.end_at >= nowS).sort((a, b) => a.start_at.localeCompare(b.start_at)), ...d.visits.filter((v) => v.end_at < nowS).sort((a, b) => b.start_at.localeCompare(a.start_at))];
    const visitsHtml = d.visits.length ? vSorted.map((v) => `<div class="visit"><i class="catdot" style="background:${esc(staffColor(v.staff_id))};width:12px;height:12px"></i>
        <div class="when">${v.kind && v.kind !== "job" ? `<span class="vkind ${esc(v.kind)}">${esc(vkLabel(v.kind))}</span> ` : ""}${esc(localWhen(v.start_at))}–${hm(v.end_at)}<small>${esc(v.staff || "Unassigned")}${v.checked_in_at ? ` · in ${hm(v.checked_in_at)}` : ""}${v.checked_out_at ? ` · out ${hm(v.checked_out_at)}` : ""}${v.note ? ` · ${esc(v.note)}` : ""}</small></div>
        ${sched ? `<button class="iconbtn" data-visit="${v.id}" aria-label="Edit booking">${I.edit}</button>` : ""}
        ${!v.checked_out_at && (sched || v.staff_id === S.meta.my_staff_id) ? `<button class="btn small ${v.checked_in_at ? "primary" : "ghost"}" data-${v.checked_in_at ? "out" : "in"}="${v.id}">${v.checked_in_at ? "Check out" : "Check in"}</button>` : ""}</div>`).join("") : `<div class="none">Not scheduled.</div>`;

    $app.innerHTML = shell(isOffice() ? "jobs" : "home", `<a class="back" href="${isOffice() ? "#/jobs" : "#/"}">${I.left} ${isOffice() ? "Jobs" : "My day"}</a>
      <div class="jh"><h1>#${esc(j.job_no ?? "")} ${esc(j.customer || "No customer")}<small>${j.site_address ? `<a href="${mapLink(j.site_address)}" target="_blank" rel="noopener" class="navaddr" data-navaddr title="Navigate here">${I.pin}${esc(j.site_address)}</a>` : "No address"}${cat ? ` · <i class="catdot" style="background:${esc(cat.color || "#8DC63F")}"></i>${esc(cat.name)}` : ""}</small></h1>
        ${edit ? `<button class="btn ghost" data-edit>${I.edit} Edit</button>` : ""}${sched ? `<button class="btn primary" data-book>${I.plus} Schedule</button>` : ""}</div>
      ${d.permit ? `<div class="ptop">${(() => {
          const docs = d.permit.top_docs || [], url = (x) => (x.url ? esc(x.url) : x.external_url ? esc(x.external_url) : `/api/permits/doc/${x.id}`);
          const lab = { permit: `Permit${d.permit.permit_no ? " #" + esc(d.permit.permit_no) : ""}`, application: "Site plan", asbuilt: "As-built" };
          const pd = docs.find((x) => x.category === "permit");
          if (d.permit.crew) return docs.map((x) => `<a class="pchip ${x.category === "permit" ? "main" : ""}" href="${url(x)}" target="_blank" rel="noopener" title="${esc(x.name)}">${x.category === "permit" ? "📄" : x.category === "asbuilt" ? "📐" : "🗺️"} ${lab[x.category]}</a>`).join("");
          return (pd ? "" : `<button type="button" class="pchip none" data-permit-open>📄 Permit${d.permit.permit_no ? " #" + esc(d.permit.permit_no) : ""} · no document yet</button>`)
            + docs.map((x) => `<a class="pchip ${x.category === "permit" ? "main" : ""}" href="${url(x)}" target="_blank" rel="noopener" title="${esc(x.name)}">${x.category === "permit" ? "📄" : x.category === "asbuilt" ? "📐" : "🗺️"} ${lab[x.category]}</a>`).join("")
            + `<a class="pchip ghost" href="/permits/#/p/${d.permit.id}" target="_blank" rel="noopener">All permit files ›</a>`;
        })()}</div>` : ""}
      ${edit ? `<div class="stsel"><label class="f" for="status">Status</label><select class="i ${stClass(j.status)}" id="status">${opts(S.meta.statuses, j.status)}</select></div>` : `<p style="margin-bottom:12px"><span class="pill ${stClass(j.status)}">${esc(stl(j.status))}</span></p>`}
      ${window.TakePay ? window.TakePay.strip(d.pay_due) : ""}
      <div class="cols"><div>
        <div class="card"><h3>Job${edit && can("jobs_edit") ? `<button type="button" class="btn small ghost act" data-desc>✨ ${j.description ? "Edit or rewrite" : "Write description"}</button>` : ""}</h3>
          <div class="body" style="white-space:pre-wrap">${esc(j.description || "No description.")}</div>
          <dl class="kv" style="margin-top:12px">${j.po_number ? `<dt>PO #</dt><dd>${esc(j.po_number)}</dd>` : ""}
            ${j.quote_date ? `<dt>Quoted</dt><dd>${esc(j.quote_date)}${j.quote_sent ? " · sent" : ""}</dd>` : ""}${j.work_order_date ? `<dt>Work order</dt><dd>${esc(j.work_order_date)}</dd>` : ""}${j.completion_date ? `<dt>Completed</dt><dd>${esc(j.completion_date)}</dd>` : ""}</dl>
        </div>
        ${d.work_items ? `<div class="card"><h3>The work${d.work_items.length ? `<span class="count">${d.work_items.length}</span>` : ""}</h3>${d.work_items.length
          ? `<ul class="worklist">${d.work_items.map((it) => `<li><span>${esc(it.name)}</span>${it.qty !== 1 ? `<b>× ${esc(String(+it.qty.toFixed(2)))}</b>` : ""}</li>`).join("")}</ul>`
          : `<div class="none">No items listed yet; see the job description above.</div>`}</div>` : ""}
        <div class="card wdcard" data-wdcard><h3>Completed work<span class="mini" style="margin-left:8px;font-weight:400">goes on the invoice</span></h3>
          <div data-wdbox>${wdView(j)}</div></div>
        ${d.billing ? fold("invoice", invoiceCard(j, d.billing)) : ""}
        <div class="card" data-workorders><h3>Work orders</h3><div class="mini">Loading…</div></div>
        <div class="card fold peek" data-fold="schedule" data-fold-default="open"><h3>Schedule<span class="count">${d.visits.length}</span>${sched ? `<button class="btn small ghost act" data-book>${I.plus} Book</button>` : ""}</h3><div class="visits">${visitsHtml}</div>
          ${d.visits.length > 4 ? `<div class="mini peekmore">+ ${d.visits.length - 4} more · open to see all</div>` : ""}
          ${edit ? `<div class="repline">${j.repeat ? `↻ Repeats ${esc(repText(typeof j.repeat === "string" ? JSON.parse(j.repeat) : j.repeat))} · next ${esc(j.repeat_next ? dayLabel(j.repeat_next, { month: "short", day: "numeric", year: "numeric" }) : "—")}${(() => { const c = typeof j.repeat === "string" ? JSON.parse(j.repeat) : j.repeat; return (c.times ? ` · ${c.times} more` : "") + (c.confirm_days !== null && c.confirm_days !== undefined ? ` · confirms ${c.confirm_days} day${c.confirm_days == 1 ? "" : "s"} before` : ""); })()}` : "Doesn't repeat"} <button type="button" class="linkbtn" data-repeat>${j.repeat ? "Change" : "Repeat this job"}</button></div>` : j.repeat_parent ? "" : ""}
          ${sched ? `<div class="kbtns"><button class="btn small ghost" data-kbook="pump">${I.plus} Pump-out</button><button class="btn small ghost" data-kbook="dump">${I.plus} Dump truck</button></div>` : ""}</div>
        <div class="card fold" data-clist data-fold="checklist" data-fold-default="open"><h3>${J.all ? "Crew checklist" : "Checklist"}<span class="count" data-ccount></span></h3>
          ${J.all ? `<p class="mini" style="margin:-4px 0 8px">What the installers / techs on this job see and tick off. Not your office tasks.</p>` : ""}
          <div data-citems><div class="mini">Loading…</div></div>
          ${edit ? `<form class="cadd" data-cadd><input class="i" data-ctitle placeholder="Add a step for the crew, e.g. Install 2 risers" maxlength="200"><button class="btn small dark">${I.plus} Add</button></form>` : ""}</div>
        ${J.all ? `<div class="card fold" data-jtasks data-fold="tasks" data-fold-default="open"><h3>Office tasks<span class="count" data-tcount></span>${edit ? `<button class="btn small ghost act" data-tadd>${I.plus} Task</button>` : ""}</h3><div data-tlist><div class="mini">Loading…</div></div></div>` : ""}
        ${J.texts ? "" : "<!--"}<div class="card chat fold" data-chat data-fold="chat" data-fold-default="open"><h3>Texts with the customer<span class="count" data-chatn></span></h3><div class="chatlog" data-chatlog aria-live="polite"><div class="mini">Loading…</div></div>
          <form class="chatin" data-chatform><div class="chatto"><label class="mini" for="chatto">To</label><select class="i" id="chatto" data-chatto></select><input class="i hidden" data-chatother type="tel" placeholder="(904) 555-1234"></div>
            <div class="chatrow"><textarea class="i" data-chatmsg rows="1" maxlength="1600" placeholder="Type a text…" aria-label="Text message"></textarea><button class="btn primary" type="submit">Send</button></div>
            <div class="mini" data-chatnote></div></form></div>${J.texts ? "" : "-->"}
        <div class="card diary fold" data-fold="diary"><h3>Diary<span class="count">${d.diary.length}</span></h3>
          <div class="composer">
            <div class="ctabs"><button class="on" data-ct="note">${I.edit} Note</button><label>${I.cam} Photo / file<input type="file" id="files" multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" hidden></label>
              ${edit && J.texts ? `<button data-ct="email">${I.mail} Email</button>` : ""}${J.texts ? `<button data-ct="sms">${I.sms} Text</button>` : ""}<button data-ct="form">${I.file} Form</button></div>
            <div class="addnote"><textarea class="i" id="note" placeholder="Add a note to the diary"></textarea><button class="btn dark" data-note>Add</button></div>
          </div>
          <div class="dfilter">${[["all", "All"], ["msg", "Texts & emails"], ["file", "Photos & files"], ["note", "Notes"]].map(([k, l]) => `<button class="chip ${k === "all" ? "on" : ""}" data-df="${k}">${l}</button>`).join("")}</div>
          <div data-diary>${diaryHtml(d.diary)}</div></div>
      </div><div>
        ${d.customer && edit ? `<div class="card"><h3>Customer<a class="btn small ghost act" href="#/customer/${d.customer.id}">Open</a></h3><b>${esc(d.customer.name)}</b>
          <div class="mini">${[tel(d.customer.mobile), tel(d.customer.phone), d.customer.email ? esc(d.customer.email) : ""].filter(Boolean).join(" · ")}</div></div>` : ""}
        <div class="card"><h3>Contacts${edit ? `<button class="btn small ghost act" data-contact-new>${I.plus} Add</button>` : ""}</h3>${contactHtml}</div>
        ${edit ? `<div class="card fold" data-fold="queue"><h3>Queue & badges</h3>
          <label class="f" style="margin-top:0">Queue</label><select class="i" id="queue">${opts(S.meta.queues.filter((x) => x.active || x.id === j.queue_id), j.queue_id || "", "Not in a queue")}</select>
          <div class="grid2"><div><label class="f">Assigned to</label><select class="i" id="qstaff">${opts(S.meta.staff.filter((s) => s.active), j.queue_staff_id || "", "Nobody")}</select></div>
            <div><label class="f">Due back</label><input class="i ${over ? "overdue" : ""}" id="quntil" type="date" value="${esc(j.queue_until || "")}"></div></div>
          <label class="f">Badges</label><div>${S.meta.badges.filter((b) => b.active || active.has(b.id)).map((b) => `<button type="button" class="bdg toggle ${active.has(b.id) ? "on" : ""}" data-badge="${b.id}">${esc(b.name)}</button>`).join("")}</div>
        </div>` : q ? `<div class="card"><h3>Queue</h3><b>${esc(q.name)}</b></div>` : ""}
        ${fold("permit", permitCard)}${fold("materials", matCard)}${fold("receipts", rcptCard)}
      </div></div>`);

    setupFolds($app);
    const reload = () => showJob(id);
    { const tp = $app.querySelector("[data-takepay]"); if (tp) tp.addEventListener("click", () => window.TakePay.open(j, { api, sheet, toast, reload })); }
    setupChat(j, d);
    loadJobTasks(j); loadChecklist(j);
    { const ta = $app.querySelector("[data-tadd]"); if (ta) ta.addEventListener("click", () => taskSheet(null, { jobId: j.id, jobNo: j.job_no }, () => loadJobTasks(j))); }
    { const rb = $app.querySelector("[data-repeat]"); if (rb) rb.addEventListener("click", () => repeatSheet(j, d, reload)); }
    const patch = async (body, msg) => { try { await api(`/jobs/${id}`, { method: "PATCH", body }); if (msg) toast(msg); reload(); } catch (e) { toast(e.message); } };
    const stSel = document.getElementById("status");
    const setStatus = (v) => patch({ status: v }, `Now ${stl(v)}`), woEl = $app.querySelector("[data-workorders]");
    if (stSel) stSel.addEventListener("change", () => { if (stSel.value === j.status) return; const left = (woEl && woEl.dataset.open ? woEl.dataset.open.split("|") : []), v = stSel.value;
      if (v !== "Completed" || !left.length) return setStatus(v); stSel.value = j.status;
      sheet(`Complete the whole job?`, `<p style="margin-top:0">${left.length === 1 ? "This work order is" : "These work orders are"} still open:</p><p><b>${left.map((x) => "#" + esc(x)).join("<br>")}</b></p><p class="mini">Completing the job closes ${left.length === 1 ? "it" : "all of them"}. If only one part is done, go back and press Close on that work order.</p>`, { submitLabel: "Complete the whole job", submit: async () => { await setStatus(v); } }); });
    if (woEl && window.WorkOrders) window.WorkOrders.card(woEl, j.id, { sheet, toast, reload, complete: () => setStatus("Completed"), book: (kind) => bookSheet({ job: { id: j.id, job_no: j.job_no, customer: j.customer, sand: d.sand, kind } }, reload) });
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
    $app.querySelectorAll("[data-ct=email]").forEach((b) => b.addEventListener("click", () => emailSheet(j, d, reload)));
    $app.querySelectorAll("[data-ct=sms]").forEach((b) => b.addEventListener("click", () => smsSheet(j, d, reload)));
    $app.querySelectorAll("[data-ct=form]").forEach((b) => b.addEventListener("click", () => pickForm(j, d, reload)));
    wireDiary(d.diary);
    $app.querySelectorAll("[data-ct=note]").forEach((b) => b.addEventListener("click", () => document.getElementById("note").focus()));
    const bj = { id: j.id, job_no: j.job_no, customer: j.customer, sand: d.sand, kind: cat && /pump/i.test(cat.name || "") ? "pump" : cat && /atu|aerobic/i.test(cat.name || "") ? "atu" : "job" };
    $app.querySelectorAll("[data-book]").forEach((b) => b.addEventListener("click", () => bookSheet({ job: bj }, reload)));
    $app.querySelectorAll("[data-kbook]").forEach((b) => b.addEventListener("click", () => bookSheet({ job: { ...bj, kind: b.dataset.kbook } }, reload)));
    $app.querySelectorAll("[data-visit]").forEach((b) => b.addEventListener("click", () => { const vv = d.visits.find((v) => v.id === +b.dataset.visit); bookSheet({ visit: vv, job: bj, members: groupOf(vv, d.visits) }, reload); }));
    $app.querySelectorAll("[data-in],[data-out]").forEach((b) => b.addEventListener("click", async () => {
      try { await api(`/visits/${b.dataset.in || b.dataset.out}/${b.dataset.in ? "checkin" : "checkout"}`, { method: "POST" }); if (b.dataset.in) { const n = navGet(); if (n && String(n.visit_id) === String(b.dataset.in)) navSet(null); } reload(); } catch (e) { toast(e.message); }
    }));
    if (d.billing) wireInvoice(j, d, reload);
    const ed = $app.querySelector("[data-edit]");
    if (ed) ed.addEventListener("click", () => editJob(j, reload));
    $app.querySelectorAll("[data-contact]").forEach((b) => b.addEventListener("click", () => contactSheet(id, d.contacts.find((c) => c.id === +b.dataset.contact), reload)));
    const cn = $app.querySelector("[data-contact-new]"); if (cn) cn.addEventListener("click", () => contactSheet(id, null, reload));
    $app.querySelectorAll("[data-permit-open]").forEach((el) => el.addEventListener("click", (e) => { e.stopPropagation(); if (edit) permitPopup(j, d, reload); }));
    $app.querySelectorAll("[data-permitjob]").forEach((el) => el.addEventListener("click", (e) => { e.stopPropagation(); permitScan({ job: { id: j.id, job_no: j.job_no, customer: j.customer, lines: d.billing ? d.billing.items.length : 0 }, files: d.files }); }));
    $app.querySelectorAll("[data-asbuilt]").forEach((el) => el.addEventListener("click", (e) => { e.stopPropagation(); asBuiltPopup(j, reload).catch((x) => toast(x.message)); }));
    setTimeout(() => { try { jobActionBar(j, d, reload, { edit, J }); } catch (e) { console.log("job bar", e); } }, 0);
    wireWorkDone(j, reload);
    { const ds = $app.querySelector("[data-desc]"); if (ds) ds.addEventListener("click", () => descSheet(j, d, reload)); }
    const na = $app.querySelector("[data-navaddr]");
    if (na) na.addEventListener("click", (e) => {
      e.preventDefault();
      // their own visit on this job: today's first, else the next one; checked-in visits just navigate
      const mine = (Array.isArray(d.visits) ? d.visits : []).filter((v) => v && v.id && !v.checked_out_at && (!S.meta.my_staff_id || String(v.staff_id) === String(S.meta.my_staff_id)))
        .sort((a, b) => String(a.start_at || "").localeCompare(String(b.start_at || "")));
      const today = S.meta.today || "", v = mine.find((x) => String(x.start_at || "").slice(0, 10) === today) || mine.find((x) => String(x.start_at || "").slice(0, 10) > today) || null;
      const base = { job_id: j.id, job_no: j.job_no, customer: j.customer, site_address: j.site_address, lat: j.lat, lng: j.lng };
      navigateTo(v ? { ...v, ...base } : base);
    });
    $app.querySelectorAll("[data-fdel]").forEach((b) => b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      const fid = b.dataset.fdel, img = b.dataset.fimg;
      sheet(img ? "Delete this photo?" : "Delete this file?", `${img ? `<img src="/api/crm/files/${fid}" alt="" style="width:100%;max-height:260px;object-fit:contain;border-radius:12px;background:#f3f3f3">` : ""}
        <p style="margin-bottom:0">${esc(b.dataset.fname)} comes off the job and its diary${d.job && d.job.sm8_uuid ? " (and ServiceM8)" : ""}.</p>`, {
        submitLabel: img ? "Delete photo" : "Delete file", danger: true,
        submit: async () => { const r = await api(`/files/${fid}`, { method: "DELETE" }); toast(r.warnings && r.warnings.length ? r.warnings[0] : "Deleted"); reload(); },
      });
    }));
    const mo = $app.querySelector("[data-mat-open]"); if (mo) mo.addEventListener("click", () => materialsPopup(j, d, reload));
    if (window.Receipts && $app.querySelector("[data-rcptlist]")) {
      const rl = $app.querySelector("[data-rcptlist]");
      const ss = $app.querySelector("[data-sandset]");
      if (ss) ss.addEventListener("click", () => sheet("Loads of sand / fill needed", `
          <p class="mini" style="margin-top:0">Used to schedule the dump truck. ${d.sand && d.sand.quoted ? `The estimate has <b>${esc(d.sand.quoted)}</b> load${d.sand.quoted == 1 ? "" : "s"}.` : "There's no sand or fill on the quote."} Leave blank to go by the quote.</p>
          <label class="f">Loads needed</label><input class="i" name="needed" type="number" min="0" step="0.5" inputmode="decimal" value="${esc(d.sand && d.sand.manual !== null ? d.sand.manual : "")}" placeholder="${esc(d.sand ? d.sand.quoted : "")}">
          <p class="mini">If the driver brings more loads than are on the invoice, the extra loads are added to the invoice as a new line.</p>`, {
        submitLabel: "Save",
        submit: async (f) => { await api(`/jobs/${j.id}/sand`, { method: "PUT", body: { needed: f.needed } }); toast("Saved"); reload(); },
      }));
      window.Receipts.recent(rl, { jobId: j.id });
      $app.querySelector("[data-rcpt]").addEventListener("click", () => window.Receipts.choose({ job: { id: j.id, job_no: j.job_no, customer: j.customer || (d.customer && d.customer.name) || "", site_address: j.site_address }, onDone: () => reload() }));
    }
  }

  /* ---------- job description: AI writes or cleans it up ---------- */
  const catName = (form) => { const s = form.querySelector("[name=category_id]"); return s && s.value ? s.options[s.selectedIndex].text : ""; };
  const descTools = (permit) => `<div class="wdbtns" data-dt><button type="button" class="btn small primary" data-dai>✨ Help me write</button><button type="button" class="btn small ghost hidden" data-dundo>Undo</button></div>
    ${permit ? `<label class="check"><input type="checkbox" data-dpermit> Use the permit on this job</label>` : ""}`;
  function wireDescTools(form, { category, permit } = {}) {
    const ta = form.querySelector("[name=description]"), go = form.querySelector("[data-dai]"), undo = form.querySelector("[data-dundo]"), pb = form.querySelector("[data-dpermit]");
    let old = "";
    go.addEventListener("click", async () => {
      const usePermit = !!(permit && pb && pb.checked);
      if (ta.value.trim().length < 3 && !usePermit) { ta.focus(); return toast("Type a few words about the job first, then tap Help me write."); }
      const was = go.textContent; go.disabled = true;
      try {
        let ptext = "";
        if (usePermit) { go.textContent = "✨ Reading the permit…"; ptext = (await window.PermitScan.read(scanCtx(), permit)).summary; }
        go.textContent = "✨ Writing…";
        const before = ta.value, r = await api("/describe", { method: "POST", body: { current: before.trim(), permit: ptext, category: category ? category() : "" } });
        old = before; ta.value = r.draft; ta.rows = Math.max(ta.rows, 9); undo.classList.remove("hidden"); toast("Check it over and change anything, then save.", 3500);
      } catch (e) { toast(e.message, 5000); }
      go.disabled = false; go.textContent = was;
    });
    undo.addEventListener("click", () => { ta.value = old; undo.classList.add("hidden"); });
  }
  // The permit PDF or photo already on this job, newest first.
  function permitOn(d) {
    const f = (d.files || []).find((x) => /permit|4016/i.test(x.name) && (/\.pdf$/i.test(x.name) || /^(application\/pdf|image\/(jpeg|png|webp))$/i.test(x.mime || "")));
    if (f) return { url: `/api/crm/files/${f.id}`, name: f.name, mime: f.mime };
    const p = ((d.permit && d.permit.top_docs) || []).find((x) => x.category === "permit" && !x.external_url);
    return p ? { url: p.url || `/api/permits/doc/${p.id}`, name: p.name } : null;
  }
  function descSheet(j, d, done) {
    const permit = can("jobs_edit") ? permitOn(d) : null;
    sheet("Job description", `<p class="mini" style="margin-top:0">Type it in your own words, then tap Help me write to have it cleaned up. This prints on the estimate.</p>
      <textarea class="i" name="description" rows="8" placeholder="e.g. replace tank, 3 bed house, gate code 1234">${esc(j.description || "")}</textarea>${descTools(permit)}`, {
      wide: true, submitLabel: "Save description",
      onOpen: (form) => wireDescTools(form, { permit, category: () => (catOf(j.category_id) || {}).name || "" }),
      submit: async (f) => { await api(`/jobs/${j.id}`, { method: "PATCH", body: { description: f.description } }); toast("Saved"); done(); },
    });
  }

  /* ---------- auto quote: estimate lines from the permit and / or the description ---------- */
  function autoQuoteSheet(j, d, reload) {
    const b = d.billing, permit = can("jobs_edit") ? permitOn(d) : null, desc = (j.description || "").trim(), n = b.items.length;
    let alive = true;
    const s = sheet("Auto quote", `<p class="mini" style="margin-top:0">Builds the estimate from your price list and how you quoted similar jobs. You check every line before it's added.</p>
      ${n ? `<div class="note-info">This estimate already has ${n} line${n === 1 ? "" : "s"}. New ones are added to them.</div>` : ""}
      ${permit ? `<label class="check"><input type="checkbox" name="permit" checked> <span><b>Use the permit</b><small class="mini" style="display:block">${esc(permit.name)}</small></span></label>` : `<div class="mini">No permit file on this job.${can("jobs_edit") ? ` <button type="button" class="linkbtn" data-aqup>Upload permit</button>` : ""}</div>`}
      <label class="check"><input type="checkbox" name="desc" ${desc ? "checked" : "disabled"}> <span><b>Use the job description</b><small class="mini" style="display:block">${desc ? esc(desc.length > 160 ? desc.slice(0, 160) + "…" : desc) : "Nothing written yet"}</small></span></label>
      <label class="f" for="aqx">Anything else to include?</label><textarea class="i" id="aqx" name="extra" rows="3" placeholder="e.g. 1060 tank, 375 sq ft of chambers, 4 loads of sand, 2 days"></textarea>`, {
      submitLabel: "Build estimate",
      onOpen: (form) => { const u = form.querySelector("[data-aqup]"); if (u) u.addEventListener("click", () => { form.querySelector("[data-close]").click(); permitScan({ job: { id: j.id, job_no: j.job_no, customer: j.customer, lines: n }, files: d.files }); }); },
      submit: async (f, form) => {
        const btn = form.querySelector("button[type=submit]");
        if (!f.permit && !f.desc && f.extra.trim().length < 4) throw new Error("Tick the permit or description, or type what the job is.");
        try {
          let p = null;
          if (f.permit) { btn.textContent = "Reading the permit…"; p = await window.PermitScan.read(scanCtx(), permit); }
          btn.textContent = "Working out lines…";
          const r = await api(`/jobs/${j.id}/auto-quote`, { method: "POST", body: { permit: p ? p.summary : "", system: p ? p.system : "", use_description: !!f.desc, extra: f.extra } });
          if (!document.body.contains(form)) return; // closed while it was working
          if (!r.lines.length) throw new Error(r.questions && r.questions.length ? `It needs to know more. ${r.questions.join(" ")} Answer in the box above and try again.` : "No lines came back. Say more about the job in the box above and try again.");
          templateSheet(j, b, reload, { name: "Auto quote", lines: r.lines, questions: r.questions || [], checks: p ? (p.checks || []).filter((c) => c.level === "warn").map((c) => c.text) : [] });
        } finally { btn.textContent = "Build estimate"; }
      },
    });
    return s;
  }

  function editJob(j, done) {
    sheet(`Edit job #${j.job_no}`, `
      <label class="f">Job address</label><input class="i" name="site_address" value="${esc(j.site_address || "")}">
      <label class="f">Billing address</label><input class="i" name="billing_address" value="${esc(j.billing_address || "")}">
      <div class="grid2"><div><label class="f">Category</label><select class="i" name="category_id">${opts(S.meta.categories.filter((c) => c.active || c.id === j.category_id), j.category_id || "", "None")}</select></div>
        <div><label class="f">PO #</label><input class="i" name="po_number" value="${esc(j.po_number || "")}"></div></div>
      <label class="f">Job description</label><textarea class="i" name="description" rows="5">${esc(j.description || "")}</textarea>${descTools()}
      <label class="f">Work done</label><textarea class="i" name="work_done" rows="4">${esc(j.work_done || "")}</textarea>
      <label class="check"><input type="checkbox" name="quote_sent" ${j.quote_sent ? "checked" : ""}> Quote sent</label>
      <label class="check"><input type="checkbox" name="invoice_sent" ${j.invoice_sent ? "checked" : ""}> Invoice sent</label>`, {
      wide: true, onOpen: (form) => wireDescTools(form, { category: () => catName(form) }),
      submit: async (f) => {
        await api(`/jobs/${j.id}`, { method: "PATCH", body: { ...f, category_id: f.category_id || null, quote_sent: !!f.quote_sent, invoice_sent: !!f.invoice_sent } });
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

  /* ---------- diary (ServiceM8-style job history) ---------- */
  const DICON = { note: "edit", system: "board", file: "file", booking: "cal", email: "mail", sms: "sms" };
  function diaryGroup(it) { return it.type === "email" || it.type === "sms" ? "msg" : it.type === "file" ? "file" : it.type === "note" ? "note" : "other"; }
  function diaryItem(it, i) {
    const t = when(it.at);
    let title = "", body = "", cls = it.type;
    if (it.type === "note") { title = it.sm8 ? "Note (ServiceM8)" : "Note"; body = `<div class="body">${esc(it.body)}</div>`; }
    else if (it.type === "system") {
      const approved = /(quote|estimate) approved/i.test(it.body);
      title = approved ? "Estimate approved" : /^Status/.test(it.body) ? "Status changed" : /^(Scheduled|Rescheduled|Removed booking)/.test(it.body) ? "Booking"
        : /emailed/.test(it.body) ? "Sent" : /^Payment/.test(it.body) ? "Payment" : /^Checked (in|out)/.test(it.body) ? "On site" : "Update";
      if (approved) cls += " approved";
      body = `<div class="body">${esc(it.body)}</div>`;
    } else if (it.type === "file") {
      title = it.image ? "Photo" : / - job \d+ - \d{4}-\d{2}-\d{2}\.pdf$/.test(it.name) ? "Form" : /^Scan /.test(it.name) ? "Scan" : "File";
      const canDel = isOffice() || can("jobs_edit") || (S.me && it.by && it.by === S.me.name);

      body = it.image && !it.heic ? `<a href="/api/crm/files/${it.file_id}" target="_blank" rel="noopener" class="ph"><img loading="lazy" src="/api/crm/files/${it.file_id}" alt="${esc(it.name)}"></a>${it.tag ? `<span class="phtag">${esc(it.tag)}</span> ` : ""}<div class="mini">${esc(it.name)}</div>`
        : `<a class="doc" href="/api/crm/files/${it.file_id}" target="_blank" rel="noopener"><div class="ic">${esc((it.name.split(".").pop() || "").slice(0, 4).toUpperCase())}</div><span class="name">${esc(it.name)}</span></a>`;
      if (canDel) body += `<button type="button" class="fdel" data-fdel="${it.file_id}" data-fname="${esc(it.name)}" data-fimg="${it.image && !it.heic ? 1 : ""}">${I.trash} Delete</button>`;
    } else if (it.type === "booking") {
      title = "Booking";
      body = `<div class="body">${esc(it.staff || "Unassigned")} · ${esc(localWhen(it.start_at))}–${hm(it.end_at)}${it.done ? " · done" : ""}</div>`;
    } else if (it.type === "email" || it.type === "sms") {
      const inbound = it.direction === "in";
      const what = it.type === "sms" ? "Text" : "Email";
      title = inbound ? `${what} reply from customer` : `${what} sent${it.via === "phone" ? " from phone" : ""}`;
      if (it.type === "sms" && !inbound && it.via === "twilio" && it.status) title += ` · ${({ queued: "sending", accepted: "sending", sending: "sending", sent: "sent", delivered: "delivered", undelivered: "not delivered", failed: "failed" })[it.status] || it.status}`;
      if (it.type === "sms" && !inbound && /failed|undelivered/.test(it.status || "")) cls += " failed";
      if (inbound) cls += " inbound";
      const meta = inbound ? `From ${esc(it.from || "customer")}` : `To ${esc(it.to || "")}`;
      const long = (it.body || "").length > 420;
      body = `<div class="mini">${meta}${it.type === "email" && !inbound ? (it.bounced ? ' · <b class="overdue">bounced</b>' : it.opened_at ? ` · opened ${esc(when(it.opened_at))}` : "") : ""}</div>
        ${it.subject ? `<div class="subj">${esc(it.subject)}</div>` : ""}
        <div class="body msg ${long ? "clip" : ""}" data-msg="${i}">${esc(it.body || "")}</div>${long ? `<button class="linkbtn" data-more="${i}">Show all</button>` : ""}
        ${it.attachments && it.attachments.length ? `<div class="mini">📎 ${it.attachments.map(esc).join(", ")}</div>` : ""}`;
    }
    return `<li class="di ${cls}" data-g="${diaryGroup(it)}"><div class="dic">${I[DICON[it.type]] || I.edit}</div><div class="dbd"><div class="by"><b>${esc(title)}</b> · ${esc(it.by || "")} · ${esc(t)}</div>${body}</div></li>`;
  }
  const diaryHtml = (items) => items.length ? `<ul class="dl">${items.map(diaryItem).join("")}</ul>` : `<div class="none">Nothing in the diary yet.</div>`;
  function wireDiary() {
    $app.querySelectorAll("[data-df]").forEach((b) => b.addEventListener("click", () => {
      $app.querySelectorAll("[data-df]").forEach((x) => x.classList.toggle("on", x === b));
      $app.querySelectorAll(".dl > li").forEach((li) => li.classList.toggle("hidden", b.dataset.df !== "all" && li.dataset.g !== b.dataset.df));
    }));
    $app.querySelectorAll("[data-more]").forEach((b) => b.addEventListener("click", () => { $app.querySelector(`[data-msg="${b.dataset.more}"]`).classList.remove("clip"); b.remove(); }));
  }
  const e164 = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length === 10 ? "+1" + d : d.length === 11 && d[0] === "1" ? "+" + d : d ? "+" + d : ""; };
  function emailSheet(j, d, done) {
    const people = d.contacts.filter((c) => c.email).map((c) => ({ value: c.email, label: `${[c.first, c.last].filter(Boolean).join(" ") || c.email} · ${c.email} (${c.type.toLowerCase()})` }));
    if (d.customer && d.customer.email && !people.some((p) => p.value === d.customer.email)) people.push({ value: d.customer.email, label: `${d.customer.name} · ${d.customer.email}` });
    const files = d.files;
    sheet(`Email · job #${j.job_no}`, `
      <label class="f" style="margin-top:0">To</label>${people.length ? `<select class="i" data-pick>${opts(people, people[0].value)}<option value="">Someone else…</option></select>` : ""}
      <input class="i ${people.length ? "hidden" : ""}" name="to" type="email" value="${esc(people.length ? people[0].value : "")}" placeholder="name@example.com" style="margin-top:6px">
      <label class="f">Subject</label><input class="i" name="subject" value="${esc(`Job #${j.job_no}${j.site_address ? " · " + j.site_address.split(",")[0] : ""}`)}">
      <label class="f">Message</label><textarea class="i" name="body" rows="7" placeholder="Hi ${esc((d.contacts[0] && d.contacts[0].first) || "")},"></textarea>
      ${files.length ? `<label class="f">Attach from this job</label><div class="attpick">${files.map((f) => `<label class="check"><input type="checkbox" name="f_${f.id}"> ${esc(f.name)}</label>`).join("")}</div>` : ""}
      <label class="check"><input type="checkbox" name="copy_me" checked> Send me a copy</label>
      <p class="mini">Sent from info@septicspecialistsllc.com with your name at the bottom. Replies go to the info@ inbox.</p>`, {
      wide: true, submitLabel: "Send email",
      onOpen: (form) => { const pk = form.querySelector("[data-pick]"); if (pk) pk.addEventListener("change", () => { const to = form.querySelector("[name=to]"); to.value = pk.value; to.classList.toggle("hidden", !!pk.value); if (!pk.value) to.focus(); }); },
      submit: async (f) => {
        const file_ids = Object.keys(f).filter((k) => k.startsWith("f_")).map((k) => +k.slice(2));
        await api(`/jobs/${j.id}/email`, { method: "POST", body: { to: f.to, subject: f.subject, body: f.body, file_ids, copy_me: !!f.copy_me } });
        toast("Email sent"); done();
      },
    });
  }
  const VKINDS = [["job", "Job visit"], ["pump", "Pump-out"], ["service", "Service call"], ["atu", "ATU maintenance"], ["install", "Install"], ["dump", "Dump truck"]];
  const vkLabel = (k) => (VKINDS.find((x) => x[0] === k) || [k, "Job visit"])[1];
  /* ---------- tasks & reminders ---------- */
  const REP_UNITS = [["day", "days"], ["week", "weeks"], ["month", "months"], ["year", "years"]];
  const repText = (r) => (r ? `every ${r.every === 1 ? "" : r.every + " "}${r.every === 1 ? r.unit : r.unit + "s"}` : "");
  const repeatFields = (r, label = "Repeats") => `<label class="f">${label}</label><div class="reprow"><select class="i" name="rep_on"><option value="">Doesn't repeat</option><option value="1" ${r ? "selected" : ""}>Every…</option></select>
      <span data-repwhat ${r ? "" : "hidden"}><input class="i" name="rep_every" type="number" min="1" max="120" value="${r ? r.every : 1}" style="width:80px"> <select class="i" name="rep_unit" style="width:auto">${REP_UNITS.map(([u, l]) => `<option value="${u}" ${r && r.unit === u ? "selected" : ""}>${l}</option>`).join("")}</select></span></div>`;
  const wireRepeat = (form) => { const on = form.querySelector("[name=rep_on]"); if (on) on.addEventListener("change", () => (form.querySelector("[data-repwhat]").hidden = !on.value)); };
  const readRepeat = (f) => (f.rep_on ? { every: +f.rep_every || 1, unit: f.rep_unit } : null);
  const dueLabel = (t) => { if (!t.due_at) return "No due date"; const [d, tm] = t.due_at.split(" "); return dayLabel(d, { weekday: "short", month: "short", day: "numeric" }) + (tm ? " " + hm("0000-00-00 " + tm) : ""); };

  function taskSheet(t, { jobNo, jobId } = {}, done) {
    t = t || {};
    const staff = S.meta.staff.filter((s) => s.active);
    const [d0, t0] = (t.due_at || "").split(" ");
    sheet(t.id ? (t.kind === "reminder" ? "Edit reminder" : "Edit task") : "New task or reminder", `
      <div class="kindpick">${[["task", "Task"], ["reminder", "Reminder"]].map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${(t.kind || "task") === k ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <label class="f">What</label><input class="i" name="title" value="${esc(t.title || "")}" maxlength="200" required placeholder="e.g. Call to schedule the 2nd inspection">
      <label class="f">Notes</label><textarea class="i" name="notes" rows="2">${esc(t.notes || "")}</textarea>
      <div class="grid2"><div><label class="f">Due</label><input class="i" type="date" name="due_d" value="${esc(d0 || "")}"></div><div><label class="f">Time</label><input class="i" type="time" name="due_t" step="900" value="${esc(t0 || "")}"></div></div>
      <label class="f">For</label><select class="i" name="staff_id">${opts(staff, t.staff_id || S.meta.my_staff_id || "", "Me (whoever made it)")}</select>
      ${jobId ? "" : `<label class="f">Job number (optional)</label><input class="i" name="job_no" inputmode="numeric" value="${esc(t.job_no || jobNo || "")}" placeholder="e.g. 1433">`}
      ${repeatFields(t.repeat)}
      <p class="mini" style="margin-top:8px">When it's due they get it in the bell, by text and by email. A repeating task moves to its next date when it's ticked off; a repeating reminder moves on as soon as it goes off.</p>`, {
      submitLabel: t.id ? "Save" : "Add",
      extraFoot: t.id ? `<button type="button" class="btn danger" data-del>${I.trash}</button>` : "",
      onOpen: (form, close) => {
        wireRepeat(form);
        const del = form.querySelector("[data-del]");
        if (del) del.addEventListener("click", async () => { if (!confirm("Delete this?")) return; try { await api(`/tasks/${t.id}`, { method: "DELETE" }); close(); done(); } catch (e) { toast(e.message); } });
      },
      submit: async (f) => {
        const body = { kind: f.kind || "task", title: f.title, notes: f.notes, due_at: f.due_d ? (f.due_t ? `${f.due_d} ${f.due_t}` : f.due_d) : "", staff_id: f.staff_id || null, repeat: readRepeat(f) };
        if (jobId) body.job_id = jobId; else body.job_no = f.job_no || "";
        await api(t.id ? `/tasks/${t.id}` : "/tasks", { method: t.id ? "PATCH" : "POST", body });
        toast(t.id ? "Saved" : body.kind === "reminder" ? "Reminder set" : "Task added"); done();
      },
    });
  }
  const taskRow = (t, { showJob = true } = {}) => `<div class="trow2 ${t.overdue ? "over" : ""} ${t.done_at ? "done" : ""}">
      <label class="tick"><input type="checkbox" data-tdone="${t.id}" ${t.done_at ? "checked" : ""} aria-label="Done"></label>
      <button type="button" class="tbody" data-tedit="${t.id}"><b>${t.kind === "reminder" ? "⏰ " : t.kind === "confirm" ? "📞 " : ""}${esc(t.title)}</b>
        <small>${esc(dueLabel(t))}${t.overdue ? " · <span class='late'>overdue</span>" : ""}${t.repeat ? " · ↻ " + esc(repText(t.repeat)) : ""}${t.staff ? " · " + esc(t.staff) : ""}${showJob && t.job_no ? ` · #${esc(t.job_no)} ${esc(t.customer || "")}` : ""}</small></button>
      ${showJob && t.job_id ? `<a class="btn small ghost" href="#/job/${t.job_id}">Job</a>` : ""}</div>`;
  function wireTaskRows(root, list, reload, ctx) {
    root.querySelectorAll("[data-tdone]").forEach((c) => c.addEventListener("change", async () => {
      try { const r = await api(`/tasks/${c.dataset.tdone}`, { method: "PATCH", body: { done: c.checked } }); if (r.next) toast(`Done. Next one due ${r.next}`); reload(); } catch (e) { toast(e.message); c.checked = !c.checked; }
    }));
    root.querySelectorAll("[data-tedit]").forEach((b) => b.addEventListener("click", () => { if (!isOffice()) return; taskSheet(list.find((x) => x.id === +b.dataset.tedit), ctx || {}, reload); }));
  }
  async function showTasks(params) {
    const scope = params.get("scope") || "mine", done = params.get("done") === "1";
    $app.innerHTML = shell("tasks", loading());
    const r = await api(`/tasks?scope=${scope}${done ? "&done=1" : ""}`);
    const reload = () => showTasks(params);
    const tabs = [["mine", "Mine"], ...(isOffice() ? [["all", "Everyone's"]] : [])];
    $app.innerHTML = shell("tasks", `<div class="pagehead"><h1>Tasks & reminders</h1><div class="grow"></div>${isOffice() ? `<button class="btn primary" data-tnew>${I.plus} New</button>` : ""}</div>
      <div class="chips" style="margin-bottom:12px">${tabs.map(([k, l]) => `<a class="chip ${scope === k && !done ? "on" : ""}" href="#/tasks?scope=${k}">${l}</a>`).join("")}<a class="chip ${done ? "on" : ""}" href="#/tasks?scope=${scope}&done=1">Done</a></div>
      <div class="card">${r.tasks.length ? r.tasks.map((t) => taskRow(t)).join("") : `<div class="none">${done ? "Nothing ticked off yet." : "Nothing to do. 🎉"}</div>`}</div>`);
    wireTaskRows($app, r.tasks, reload);
    const nb = $app.querySelector("[data-tnew]"); if (nb) nb.addEventListener("click", () => taskSheet(null, {}, reload));
  }
  // The crew checklist: steps for the installers / techs on this job. They tick them off; the office adds and removes them.
  async function loadChecklist(j) {
    const box = $app.querySelector("[data-clist]"); if (!box) return;
    const list = box.querySelector("[data-citems]"), office = isOffice();
    try {
      const [open, done] = await Promise.all([api(`/tasks?job_id=${j.id}&audience=field`), api(`/tasks?job_id=${j.id}&audience=field&done=1`)]);
      const all = [...open.tasks, ...done.tasks];
      box.querySelector("[data-ccount]").textContent = all.length ? `${done.tasks.length}/${all.length}` : "";
      list.innerHTML = all.length ? all.map((t) => `<label class="citem ${t.done_at ? "done" : ""}"><input type="checkbox" data-ct="${t.id}" ${t.done_at ? "checked" : ""}>
          <span><span class="ct">${esc(t.title)}</span>${t.done_at ? `<small>Done${t.done_by ? " by " + esc(t.done_by) : ""} · ${esc(when(t.done_at))}</small>` : t.notes ? `<small>${esc(t.notes)}</small>` : ""}</span>
          ${office ? `<button type="button" class="iconbtn" data-cdel="${t.id}" aria-label="Remove">${I.x}</button>` : ""}</label>`).join("")
        : `<div class="none">${office ? "Nothing for the crew yet. Add the steps below." : "No checklist on this job."}</div>`;
      list.querySelectorAll("[data-ct]").forEach((c) => c.addEventListener("change", async () => {
        c.disabled = true;
        try { await api(`/tasks/${c.dataset.ct}`, { method: "PATCH", body: { done: c.checked } }); loadChecklist(j); }
        catch (e) { toast(e.message); c.checked = !c.checked; c.disabled = false; }
      }));
      list.querySelectorAll("[data-cdel]").forEach((b) => b.addEventListener("click", async (e) => {
        e.preventDefault(); try { await api(`/tasks/${b.dataset.cdel}`, { method: "DELETE" }); loadChecklist(j); } catch (x) { toast(x.message); }
      }));
    } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    const form = box.querySelector("[data-cadd]");
    if (form && !form.dataset.wired) {
      form.dataset.wired = "1";
      form.addEventListener("submit", async (e) => {
        e.preventDefault(); const inp = form.querySelector("[data-ctitle]"), title = inp.value.trim(); if (!title) return;
        try { await api("/tasks", { method: "POST", body: { title, job_id: j.id, audience: "field" } }); inp.value = ""; loadChecklist(j); } catch (x) { toast(x.message); }
      });
    }
  }

  async function loadJobTasks(j) {
    const box = $app.querySelector("[data-jtasks]"); if (!box) return;
    try {
      const r = await api(`/tasks?job_id=${j.id}&audience=office`);
      box.querySelector("[data-tcount]").textContent = r.tasks.length || "";
      box.querySelector("[data-tlist]").innerHTML = r.tasks.length ? r.tasks.map((t) => taskRow(t, { showJob: false })).join("") : `<div class="none">No open tasks on this job.</div>`;
      wireTaskRows(box, r.tasks, () => loadJobTasks(j), { jobId: j.id, jobNo: j.job_no });
    } catch (e) { box.querySelector("[data-tlist]").innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }

  /* ---------- repeating jobs ---------- */
  function repeatSheet(j, d, done) {
    const cur = j.repeat ? (typeof j.repeat === "string" ? JSON.parse(j.repeat) : j.repeat) : null;
    const lastV = [...d.visits].sort((a, b) => b.start_at.localeCompare(a.start_at))[0];
    const ids = new Set((cur && cur.staff_ids && cur.staff_ids.length ? cur.staff_ids : lastV ? (lastV.grp ? d.visits.filter((x) => x.grp === lastV.grp).map((x) => x.staff_id) : [lastV.staff_id]) : []).map(Number));
    const st = (cur && cur.start) || (lastV ? lastV.start_at.slice(11, 16) : "08:00"), en = (cur && cur.end) || (lastV ? lastV.end_at.slice(11, 16) : "10:00");
    const staff = S.meta.staff.filter((s) => s.active && s.on_schedule);
    const kind0 = (cur && cur.kind) || (lastV && lastV.kind) || "job";
    sheet(`Repeat job #${j.job_no}`, `
      <label class="f" style="margin-top:0">Repeat every</label><div class="reprow"><input class="i" name="every" type="number" min="1" max="120" value="${cur ? cur.every : 1}" style="width:80px"> <select class="i" name="unit" style="width:auto">${REP_UNITS.map(([u, l]) => `<option value="${u}" ${(cur ? cur.unit : "year") === u ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <label class="f">Next one on</label><input class="i" type="date" name="next" value="${esc(j.repeat_next || "")}" required>
      <label class="f">How many times</label><div class="reprow"><input class="i" type="number" name="times" min="1" max="200" value="${cur && cur.times ? cur.times : ""}" placeholder="Keep going" style="width:130px"><span class="mini">${cur && cur.times ? `${cur.times} more to go` : "Leave blank to keep repeating"}</span></div>
      <label class="f">Make the job this many days ahead</label><input class="i" type="number" name="lead_days" min="0" max="365" value="${cur ? cur.lead_days : 14}">
      <label class="check" style="margin-top:12px"><input type="checkbox" name="confirm_on" ${!cur || cur.confirm_days !== null && cur.confirm_days !== undefined ? "checked" : ""}> Confirm the time before each visit</label>
      <div data-confirm class="grid2" ${!cur || cur.confirm_days !== null && cur.confirm_days !== undefined ? "" : "hidden"}><div><label class="f">Days before the visit</label><input class="i" type="number" name="confirm_days" min="0" max="60" value="${cur && cur.confirm_days !== null && cur.confirm_days !== undefined ? cur.confirm_days : 2}"></div>
        <div><label class="f">Office follow-up by</label><select class="i" name="confirm_staff">${opts(S.meta.staff.filter((s) => s.active), (cur && cur.confirm_staff_id) || S.meta.my_staff_id || "", "Me")}</select></div>
        <p class="mini" style="grid-column:1/-1;margin:0">That morning the customer gets a text with the date and time asking them to reply YES or call to change it, and the office gets a task to make sure it's confirmed.</p></div>
      <label class="f">Book it for <span class="mini" style="text-transform:none;letter-spacing:0">(same people and time each time)</span></label>
      <div class="whopick">${staff.map((s) => `<label><input type="checkbox" name="rwho" value="${s.id}" ${ids.has(s.id) ? "checked" : ""}><span><i style="background:${esc(s.color || "#5A6652")}"></i>${esc(s.name)}</span></label>`).join("")}</div>
      <div class="grid2"><div><label class="f">Start</label><input class="i" type="time" name="start" step="900" value="${esc(st)}"></div><div><label class="f">End</label><input class="i" type="time" name="end" step="900" value="${esc(en)}"></div></div>
      <label class="f">What for</label><div class="kindpick">${VKINDS.map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${k === kind0 ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <p class="mini" style="margin-top:8px">Each time, a new work order is made with this job's customer, address, description and line items, and booked on the next date with the people ticked above.</p>`, {
      submitLabel: "Save",
      extraFoot: cur ? `<button type="button" class="btn ghost" data-stop>Stop repeating</button>` : "",
      onOpen: (form, close) => { const co = form.querySelector("[name=confirm_on]"); co.addEventListener("change", () => (form.querySelector("[data-confirm]").hidden = !co.checked)); const s2 = form.querySelector("[data-stop]"); if (s2) s2.addEventListener("click", async () => { try { await api(`/jobs/${j.id}/repeat`, { method: "PUT", body: { off: true } }); close(); toast("Stopped repeating"); done(); } catch (e) { toast(e.message); } }); },
      submit: async (f) => {
        const staff_ids = [...document.querySelectorAll(".scrim [name=rwho]:checked")].map((x) => +x.value);
        await api(`/jobs/${j.id}/repeat`, { method: "PUT", body: { every: +f.every, unit: f.unit, next: f.next, lead_days: +f.lead_days, staff_ids, start: f.start, end: f.end, kind: f.kind || "job",
          times: f.times ? +f.times : null, confirm_days: f.confirm_on ? +f.confirm_days : null, confirm_staff_id: f.confirm_staff || null } });
        toast("Repeat saved"); done();
      },
    });
  }

  /* ---------- text the estimate / invoice ---------- */
  function textDocSheet(j, d, type, done) {
    const word = type === "quote" ? "estimate" : "invoice";
    const people = d.contacts.filter((c) => c.mobile || c.phone).map((c) => ({ value: e164(c.mobile || c.phone), label: `${[c.first, c.last].filter(Boolean).join(" ") || "Contact"} · ${c.mobile || c.phone}` }));
    if (d.customer && (d.customer.mobile || d.customer.phone) && !people.some((p) => p.value === e164(d.customer.mobile || d.customer.phone))) people.push({ value: e164(d.customer.mobile || d.customer.phone), label: `${d.customer.name} · ${d.customer.mobile || d.customer.phone}` });
    sheet(`Text ${word} #${j.job_no}`, `
      <label class="f" style="margin-top:0">To</label>${people.length ? `<select class="i" data-pick>${opts(people, people[0].value)}<option value="">Another number…</option></select>` : ""}
      <input class="i ${people.length ? "hidden" : ""}" name="to" type="tel" value="${esc(people.length ? people[0].value : "")}" placeholder="(904) 555-1234" style="margin-top:6px">
      <div class="msghead"><label class="f">Message</label><button type="button" class="btn small ghost" data-ai>✨ Write it for me</button></div>
      <textarea class="i" name="message" rows="4" maxlength="1200" placeholder="Leave blank for a standard message"></textarea>
      <p class="mini">The link to the ${word} is added at the end${type === "quote" ? ". They can review it and approve it with their signature on their phone" : S.meta.stripe_enabled ? ". They can view it and pay online" : ""}.
        ${S.meta.sms_enabled ? `Sent from the company number ${esc(S.meta.sms_from || "")}.` : "Texting isn't connected, so this opens your phone's Messages app."}</p>`, {
      submitLabel: "Send text",
      onOpen: (form) => {
        const pk = form.querySelector("[data-pick]"); if (pk) pk.addEventListener("change", () => { const to = form.querySelector("[name=to]"); to.value = pk.value; to.classList.toggle("hidden", !!pk.value); if (!pk.value) to.focus(); });
        const ai = form.querySelector("[data-ai]"), ta = form.querySelector("[name=message]");
        ai.addEventListener("click", async () => { ai.disabled = true; ai.textContent = "Writing…"; try { ta.value = (await api(`/jobs/${j.id}/send/draft`, { method: "POST", body: { type, channel: "sms" } })).message || ""; ai.textContent = "✨ Rewrite"; } catch (e) { toast(e.message, 6000); ai.textContent = "✨ Write it for me"; } ai.disabled = false; });
      },
      submit: async (f) => {
        const r = await api(`/jobs/${j.id}/send-text`, { method: "POST", body: { type, to: f.to, message: f.message, via_phone: !S.meta.sms_enabled } });
        if (r.via === "phone") location.href = `sms:${e164(f.to)}${/iPhone|iPad|Mac/.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(r.body)}`;
        toast(`${type === "quote" ? "Estimate" : "Invoice"} texted`); done();
      },
    });
  }

  /* ---------- two-way text chat on the job card ---------- */
  let chatTimer = null;
  function setupChat(j, d) {
    const box = $app.querySelector("[data-chat]"); if (!box) return;
    const log = box.querySelector("[data-chatlog]"), form = box.querySelector("[data-chatform]"), sel = box.querySelector("[data-chatto]"), other = box.querySelector("[data-chatother]"), ta = box.querySelector("[data-chatmsg]"), note = box.querySelector("[data-chatnote]");
    const people = d.contacts.filter((c) => c.mobile || c.phone).map((c) => ({ value: e164(c.mobile || c.phone), label: `${[c.first, c.last].filter(Boolean).join(" ") || "Contact"} · ${c.mobile || c.phone}` }));
    if (d.customer && (d.customer.mobile || d.customer.phone) && !people.some((p) => p.value === e164(d.customer.mobile || d.customer.phone))) people.push({ value: e164(d.customer.mobile || d.customer.phone), label: `${d.customer.name} · ${d.customer.mobile || d.customer.phone}` });
    sel.innerHTML = opts(people, people[0] ? people[0].value : "") + `<option value="">Another number…</option>`;
    other.classList.toggle("hidden", !!people.length);
    sel.addEventListener("change", () => { other.classList.toggle("hidden", !!sel.value); if (!sel.value) other.focus(); });
    let last = "";
    const when = (t) => new Date(String(t).replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const draw = (r) => {
      const key = r.messages.map((m) => m.id + (m.status || "")).join(",");
      if (key === last) return; last = key;
      box.querySelector("[data-chatn]").textContent = r.messages.length || "";
      // Reply to whoever texted last.
      const lastIn = [...r.messages].reverse().find((m) => m.direction === "in");
      if (lastIn && !ta.value && [...sel.options].some((o) => o.value === e164(lastIn.from_addr))) sel.value = e164(lastIn.from_addr);
      log.innerHTML = r.messages.length ? r.messages.map((m) => `<div class="cm ${m.direction === "in" ? "in" : "out"}"><div class="cb">${esc(m.body || "")}${m.attachments && m.attachments.length ? `<div class="mini">📷 ${m.attachments.length} photo${m.attachments.length > 1 ? "s" : ""} (in the diary)</div>` : ""}</div>
          <small>${m.direction === "in" ? esc(m.from_addr || "Customer") : esc(m.sent_by || "Office") + (m.via === "phone" ? " (from phone)" : "")} · ${esc(when(m.sent_at))}${m.direction !== "in" && m.status && m.status !== "sent" ? " · " + esc(m.status) : ""}</small></div>`).join("")
        : `<div class="mini">No texts on this job yet. Send one below; replies show up here.</div>`;
      log.scrollTop = log.scrollHeight;
      note.textContent = r.twilio ? `Sent from the company number ${S.meta.sms_from || ""}. Replies come back here.` : "Texting isn't connected, so this opens your phone's Messages app and saves a copy here. Replies go to your phone.";
    };
    const load = async () => { try { draw(await api(`/jobs/${j.id}/texts`)); } catch (e) {} };
    clearInterval(chatTimer);
    chatTimer = setInterval(() => { if (!document.body.contains(box)) return clearInterval(chatTimer); if (!document.hidden) load(); }, 15000);
    ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 140) + "px"; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const to = e164(sel.value || other.value), body = ta.value.trim();
      if (!to || to.length < 11) return toast("Pick who to text or type a number.");
      if (!body) return;
      const btn = form.querySelector("button"); btn.disabled = true;
      try {
        if (S.meta.sms_enabled) await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body } });
        else { location.href = `sms:${to}${/iPhone|iPad|Mac/.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(body)}`; await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body, via_phone: true } }); }
        ta.value = ""; ta.style.height = ""; await load();
      } catch (err) { toast(err.message, 6000); }
      btn.disabled = false; ta.focus();
    });
    load();
  }

  function smsSheet(j, d, done) {
    const people = d.contacts.filter((c) => c.mobile || c.phone).map((c) => ({ value: e164(c.mobile || c.phone), label: `${[c.first, c.last].filter(Boolean).join(" ") || "Contact"} · ${c.mobile || c.phone} (${c.type.toLowerCase()})` }));
    const phone = matchMedia("(pointer:coarse)").matches;
    const twilio = S.meta.sms_enabled;
    let viaPhone = false;
    sheet(`Text · job #${j.job_no}`, `
      <label class="f" style="margin-top:0">To</label>${people.length ? `<select class="i" data-pick>${opts(people, people[0].value)}<option value="">Another number…</option></select>` : ""}
      <input class="i ${people.length ? "hidden" : ""}" name="to" type="tel" value="${esc(people.length ? people[0].value : "")}" placeholder="(904) 555-1234" style="margin-top:6px">
      <label class="f">Message</label><textarea class="i" name="body" rows="5" maxlength="1600" placeholder="Hi, this is Septic Specialists…"></textarea><div class="mini" data-count>0 / 160</div>
      ${twilio ? `<p class="mini">Sent from the company number ${esc(S.meta.sms_from || "")}. Replies come back to this job's diary.
          <button type="button" class="linkbtn" data-viaphone>Send from my phone instead</button></p>`
        : `<p class="mini">${phone ? "Opens your phone's Messages app with this filled in. Tap send there." : "Opens your computer's messaging app (on a Mac: Messages; on Windows: Phone Link). If nothing opens, send it from your phone."}
        It's saved in the diary. Replies come to your phone, not the CRM.</p>`}`, {
      submitLabel: twilio ? "Send text" : "Open Messages & save",
      onOpen: (form) => {
        const pk = form.querySelector("[data-pick]"); if (pk) pk.addEventListener("change", () => { const to = form.querySelector("[name=to]"); to.value = pk.value; to.classList.toggle("hidden", !!pk.value); if (!pk.value) to.focus(); });
        const vp = form.querySelector("[data-viaphone]");
        if (vp) vp.addEventListener("click", () => { viaPhone = true; form.requestSubmit(); });
        const ta = form.querySelector("[name=body]"), c = form.querySelector("[data-count]");
        ta.addEventListener("input", () => { const n = ta.value.length; c.textContent = `${n} / ${n > 160 ? Math.ceil(n / 153) * 153 + " (" + Math.ceil(n / 153) + " texts)" : 160}`; });
      },
      submit: async (f) => {
        const to = e164(f.to);
        if (!to || to.length < 11) throw new Error("Enter a phone number.");
        if (!f.body.trim()) throw new Error("Write a message.");
        if (twilio && !viaPhone) {
          await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body: f.body } });
          toast("Text sent"); done(); return;
        }
        location.href = `sms:${to}${/iPhone|iPad|Mac/.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(f.body)}`;
        await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body: f.body, via_phone: true } });
        done();
      },
    });
  }

  /* ---------- permit pop-up (Permit Progress, tied to this job) ---------- */
  let permitMeta = null;
  async function permitPopup(j, d, done) {
    if (!permitMeta) permitMeta = await apiP("/meta");
    const O = permitMeta.options, inspectors = permitMeta.inspectors.filter((x) => x.active);
    let detail = d.permit ? await apiP(`/p/${d.permit.id}`) : null;
    let p = detail ? detail.permit : null;
    const contact = d.contacts.find((c) => c.type === "JOB") || d.contacts[0] || {};
    const v = p || { address: j.site_address || "", job_no: String(j.job_no || ""), status: "Not Started", customer_name: j.customer || [contact.first, contact.last].filter(Boolean).join(" "),
      customer_phone: contact.mobile || contact.phone || "", customer_email: contact.email || "" };
    const field = (name, label, html) => `<div><label class="f">${label}</label>${html}</div>`;
    const sel = (name, list, val, blank) => `<select class="i" name="${name}">${opts(list, val ?? "", blank)}</select>`;
    const inp = (name, val, attrs = "") => `<input class="i" name="${name}" value="${esc(val ?? "")}" ${attrs}>`;
    const docsHtml = () => {
      const docs = detail ? detail.docs : [];
      return O.docCategories.map((c) => { const list = docs.filter((x) => x.category === c.id); return list.length ? `<div class="mini" style="margin-top:6px"><b>${esc(c.label)}:</b> ${list.map((x) =>
        `<a href="${x.external_url ? esc(x.external_url) : `/api/permits/doc/${x.id}`}" target="_blank" rel="noopener">${esc(x.name)}</a>`).join(", ")}</div>` : ""; }).join("") || `<div class="none">No documents yet.</div>`;
    };
    const inspHtml = () => {
      const list = detail ? detail.inspections : [];
      return list.length ? list.map((x) => `<div class="mini" style="margin-top:4px">${esc(x.kind)} · <b>${esc(x.status)}</b>${x.scheduled_date ? " · " + esc(x.scheduled_date) : ""}${x.inspector_name ? " · " + esc(x.inspector_name) : ""}</div>`).join("") : `<div class="none">No inspections yet.</div>`;
    };
    const pending = []; // files picked before the permit exists
    let sm8 = null;      // ServiceM8 job card + its files
    let parcel = d.parcel || null, plan = (parcel && parcel.plan) || null, lookedUp = false;
    const propHtml = `<div class="propbox${p && !parcel ? " closed" : ""}">
      <div class="prophead"><b>Property from county records</b><span style="display:flex;gap:6px;flex-wrap:wrap">${p && !parcel ? `<button type="button" class="btn small ghost" data-popen>Look up property & site plan</button>` : ""}<button type="button" class="btn small ghost" data-pasbuilt title="Redraw the site plan as it was installed">${d.asbuilt ? "Edit as-built" : "As-built site plan"}</button></span></div>
      <div class="propin">
        <div class="lookrow"><input class="i" data-paddr value="${esc((parcel && parcel.address) || v.address || j.site_address || "")}" placeholder="Property address, e.g. 1234 Main St, Jacksonville FL 32207">
          <button type="button" class="btn small dark" data-plook>${I.search} Look up</button></div>
        <div data-pinfo></div><div data-app></div><div data-plan></div></div></div>`;
    sheet(p ? `Permit${p.permit_no ? " " + p.permit_no : ""} · job #${j.job_no}` : `Start a new permit · job #${j.job_no}`, `
      ${p ? `<div class="chg"><span>Wrong permit on this job?</span><button type="button" class="btn small ghost" data-find>Change permit</button></div>`
          : `<div class="note-info" style="margin-top:0">Already have this permit in Permit Progress? <button type="button" class="linkbtn" data-find>Find it and link it</button></div>`}
      <div data-findbox class="hidden findbox"><div class="search"><span>${I.search}</span><input class="i" data-pq placeholder="Search permits: permit #, address, customer or job #"></div><div data-pres style="margin-top:6px"></div>
        ${p ? `<div class="chgbtns"><button type="button" class="btn small ghost" data-newinstead>${I.plus} Start a new permit instead</button><button type="button" class="btn small danger" data-nopermit>Remove permit from this job</button></div>` : ""}</div>
      ${propHtml}
      <div class="grid2">${field("permit_no", "Permit #", inp("permit_no", v.permit_no, 'placeholder="e.g. AP1234567"'))}${field("status", "Status", sel("status", O.statuses, v.status))}</div>
      ${field("address", "Address", inp("address", v.address))}
      <div class="grid2">${field("system_type", "System", sel("system_type", O.systems, v.system_type, "—"))}${field("county", "County", sel("county", O.counties, v.county, "—"))}</div>
      <div class="grid2">${field("inspection_stage", "Inspections", sel("inspection_stage", O.stages.filter(Boolean), v.inspection_stage, "—"))}${field("permit_date", "Permit date", inp("permit_date", v.permit_date, 'type="date"'))}</div>
      <div class="grid2">${field("inspector_type", "Inspector type", sel("inspector_type", O.inspectorTypes, v.inspector_type, "—"))}${field("inspector_id", "Inspector", sel("inspector_id", inspectors, v.inspector_id, "—"))}</div>
      <label class="f">Documents</label><div data-docs>${docsHtml()}</div>
      <div class="upl"><select class="i" data-cat>${opts(O.docCategories.map((c) => ({ id: c.id, name: c.label })), "permit")}</select>
        <label class="btn small ghost">${I.cam} Add files<input type="file" data-files multiple accept="image/*,application/pdf,.doc,.docx" hidden></label></div>
      <div class="mini" data-pend></div>
      ${permitMeta.servicem8 ? `<label class="f" data-sm8label>Files on ServiceM8 job #${esc(j.job_no || "")}</label>
        <div class="sm8find"><input class="i" data-sm8q placeholder="Another ServiceM8 job #, address or customer"><button type="button" class="btn small ghost" data-sm8go>${I.search} Search ServiceM8</button></div>
        <div data-sm8pick></div>
        <div data-sm8 class="sm8box"><div class="mini">${j.job_no ? "Looking up the job in ServiceM8…" : "Search for a ServiceM8 job to bring in its files."}</div></div>` : ""}
      ${p ? `<label class="f">Inspections</label><div data-insp>${inspHtml()}</div>
        <button type="button" class="btn small ghost" data-req style="margin-top:8px">${I.plus} Request inspection</button>
        <div data-reqbox class="hidden reqbox"><div class="grid2">${field("r_kind", "Inspection", `<select class="i" data-rk>${opts(O.inspectionKinds, "1st Inspection")}</select>`)}
          ${field("r_insp", "Inspector", `<select class="i" data-ri>${opts(inspectors, v.inspector_id || "", "Pick one")}</select>`)}</div>
          <div class="grid2">${field("r_date", "Preferred date", '<input class="i" type="date" data-rd>')}<div></div></div>
          ${field("r_notes", "Notes for the inspector", '<input class="i" data-rn>')}
          <button type="button" class="btn small dark" data-rsend style="margin-top:8px">Send request</button></div>` : ""}
      <label class="f">Add a note</label><textarea class="i" name="note" placeholder="Optional"></textarea>
      <p class="mini" style="margin-top:8px">${p ? `Saved straight to Permit Progress. <a href="/permits/#/p/${p.id}" target="_blank" rel="noopener">Open the full permit</a>` : "This creates the permit in Permit Progress and ties it to this job."}</p>`, {
      wide: true, submitLabel: "Save & back to job",
      onOpen: (form, close) => {
        const pend = form.querySelector("[data-pend]");
        form.querySelector("[data-pasbuilt]").addEventListener("click", () => { close(); setTimeout(() => asBuiltPopup(j, done).catch((x) => toast(x.message)), 300); });
        propertyUi(form, {
          get: () => ({ parcel, plan }),
          set: (np, nplan, fresh) => { parcel = np; plan = nplan; if (fresh) lookedUp = true; },
          date: () => mdY(p && p.created_at ? p.created_at : today()),
          onParcel: (pc) => {
            const cs = form.querySelector('select[name="county"]'), norm = (x) => String(x).toLowerCase().replace(/[^a-z]/g, "");
            const hit = O.counties.find((c) => norm(c) === norm(pc.county));
            if (hit && !cs.value) cs.value = hit;
            const ad = form.querySelector('input[name="address"]');
            if (!ad.value.trim() && pc.site_address) ad.value = pc.site_address;
          },
          auto: !p && !parcel, isNew: !p,
        });
        const sbox = form.querySelector("[data-sm8]");
        // Files on a ServiceM8 job: this job's by default, or any other job found with the search box (until ServiceM8 is retired).
        const loadSm8 = (no) => {
          sbox.innerHTML = `<div class="mini">Looking up ServiceM8 job #${esc(no)}…</div>`;
          return apiP(`/sm8/job?no=${encodeURIComponent(no)}`).then((r) => {
          const lab = form.querySelector("[data-sm8label]");
          if (lab) lab.innerHTML = `Files on ServiceM8 job #${esc(r.job.job_no)}${String(r.job.job_no) !== String(j.job_no) ? ` <span class="pillx">other job · ${esc([r.job.address, r.job.customer_name].filter(Boolean).join(" · "))}</span>` : ""}`;

          sm8 = r;
          const have = new Set((detail ? detail.docs : []).map((x) => x.name));
          const atts = r.attachments.filter((a) => !have.has(a.name));
          // Scanner files ("20261215160526.pdf", "Scan_0012.pdf") don't say "permit" in the name. If nothing on the
          // job looks like a permit and this permit has no permit file yet, treat the newest scan as the permit.
          const hasPermitFile = (detail ? detail.docs : []).some((x) => x.category === "permit");
          if (!hasPermitFile && !atts.some((a) => a.suggest === "permit")) {
            const scan = atts.find((a) => /^(pdf|jpe?g|png)$/.test(a.ext || "") && /^(\d[\d _-]{5,}|scan|img|image|doc|document|file|cam)/i.test(a.name));
            if (scan) { scan.suggest = "permit"; scan.guess = true; }
          }
          sbox.innerHTML = atts.length ? `<div class="mini" style="margin-bottom:6px">Tick the files to copy into this permit. Permit-looking files are ticked for you.</div>` + atts.map((a) => `
            <div class="sm8row"><label class="check"><input type="checkbox" data-att="${esc(a.uuid)}" ${a.suggest !== "other" ? "checked" : ""}><span>${esc(a.name)}<small class="mini"> ${esc(String(a.date || "").slice(0, 10))}${a.guess ? " · looks like a scanned permit" : ""}</small></span></label>
              <select class="i" data-attcat="${esc(a.uuid)}">${opts(O.docCategories.map((c) => ({ id: c.id, name: c.label })), a.suggest)}</select></div>`).join("")
            : `<div class="none">${r.attachments.length ? "Every file on the ServiceM8 job is already in this permit." : "No files on the ServiceM8 job."}</div>`;
                  }).catch((e) => { sm8 = null; sbox.innerHTML = `<div class="none">${esc(e.message)}</div>`; });
        };
        if (sbox && j.job_no) loadSm8(j.job_no);
        const sq = form.querySelector("[data-sm8q]"), spick = form.querySelector("[data-sm8pick]");
        const sm8Search = async () => {
          const q = sq.value.trim().replace(/^#/, ""); spick.innerHTML = "";
          if (!q) { sq.focus(); return; }
          if (/^\d+$/.test(q)) return loadSm8(q);
          spick.innerHTML = `<div class="mini">Searching…</div>`;
          try {
            const r = await api(`/jobs?q=${encodeURIComponent(q)}&limit=8`);
            const js = (r.jobs || []).slice(0, 8);
            spick.innerHTML = js.length ? js.map((x) => `<button type="button" class="pick" data-sm8no="${x.job_no}"><b>#${esc(x.job_no)}</b> · ${esc(x.site_address || "")}<small>${esc([x.customer, x.status].filter(Boolean).join(" · "))}</small></button>`).join("")
              : `<span class="mini">No jobs match. Try the ServiceM8 job number.</span>`;
            spick.querySelectorAll("[data-sm8no]").forEach((b) => b.addEventListener("click", () => { spick.innerHTML = ""; sq.value = b.dataset.sm8no; loadSm8(b.dataset.sm8no); }));
          } catch (err) { spick.innerHTML = `<span class="mini">${esc(err.message)}</span>`; }
        };
        if (sq) {
          form.querySelector("[data-sm8go]").addEventListener("click", sm8Search);
          sq.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sm8Search(); } });
        }
        form.querySelector("[data-files]").addEventListener("change", async (e) => {
          const files = [...e.target.files]; e.target.value = "";
          if (!files.length) return;
          const cat = form.querySelector("[data-cat]").value;
          if (!p) { files.forEach((f) => pending.push({ f, cat })); pend.textContent = `Will upload when you save: ${pending.map((x) => x.f.name).join(", ")}`; return; }
          const fd = new FormData(); fd.append("category", cat); files.forEach((f) => fd.append("file", f));
          pend.textContent = "Uploading…";
          try { await apiP(`/p/${p.id}/docs`, { method: "POST", raw: fd }); detail = await apiP(`/p/${p.id}`); form.querySelector("[data-docs]").innerHTML = docsHtml(); pend.textContent = "Uploaded."; }
          catch (err) { pend.textContent = err.message; }
        });
        const find = form.querySelector("[data-find]");
        if (find) {
          let all = null;
          find.addEventListener("click", async () => { form.querySelector("[data-findbox]").classList.toggle("hidden"); all = all || (await apiP("/list")).permits; form.querySelector("[data-pq]").focus(); });
          const nw = form.querySelector("[data-newinstead]");
          if (nw) nw.addEventListener("click", async () => {
            if (!confirm(`Unlink ${p.permit_no || "this permit"} from job #${j.job_no} and start a new permit?`)) return;
            try { await api(`/jobs/${j.id}/permit`, { method: "POST", body: { none: true, old_permit_id: p.id } }); close(); done(); setTimeout(() => permitPopup({ ...j, permit_id: 0 }, { ...d, permit: null }, done), 350); }
            catch (err) { toast(err.message); }
          });
          const np = form.querySelector("[data-nopermit]");
          if (np) np.addEventListener("click", async () => {
            if (!confirm(`Remove ${p.permit_no || "this permit"} from job #${j.job_no}? The permit stays in Permit Progress.`)) return;
            try { await api(`/jobs/${j.id}/permit`, { method: "POST", body: { none: true, old_permit_id: p.id } }); close(); toast("Permit removed from this job"); done(); } catch (err) { toast(err.message); }
          });
          form.querySelector("[data-pq]").addEventListener("input", (e) => {
            const q = e.target.value.trim().toLowerCase(); const res = form.querySelector("[data-pres]");
            if (q.length < 2 || !all) { res.innerHTML = ""; return; }
            const hits = all.filter((x) => (!p || x.id !== p.id) && [x.permit_no, x.address, x.customer_name, x.job_no].some((t) => String(t || "").toLowerCase().includes(q))).slice(0, 8);
            res.innerHTML = hits.map((x) => `<button type="button" class="pick" data-pid="${x.id}"><b>${esc(x.permit_no || "No permit #")}</b> · ${esc(x.address || "")}
              <small>${esc([x.customer_name, x.job_no ? "job #" + x.job_no : "", x.status, x.archived ? "archived" : ""].filter(Boolean).join(" · "))}</small></button>`).join("") || `<span class="mini">No permit in Permit Progress matches.</span>${permitMeta.servicem8 ? ` <button type="button" class="linkbtn" data-tosm8>Search ServiceM8 for “${esc(e.target.value.trim())}” instead</button>` : ""}`;
            const tos = res.querySelector("[data-tosm8]");
            if (tos) tos.addEventListener("click", () => { const box = form.querySelector("[data-sm8q]"); box.value = e.target.value.trim(); box.scrollIntoView({ behavior: "smooth", block: "center" }); sm8Search(); });
            res.querySelectorAll("[data-pid]").forEach((b) => b.addEventListener("click", async () => {
              const x = all.find((y) => y.id === +b.dataset.pid);
              if (p && !confirm(`Change this job's permit from ${p.permit_no || "the current one"} to ${x.permit_no || x.address || "the one you picked"}?`)) return;
              try { await api(`/jobs/${j.id}/permit`, { method: "POST", body: { permit_id: x.id, old_permit_id: p ? p.id : null } }); close(); toast(p ? "Permit changed" : "Permit linked to this job"); done(); } catch (err) { toast(err.message); }
            }));
          });
        }
        const req = form.querySelector("[data-req]");
        if (req) {
          req.addEventListener("click", () => form.querySelector("[data-reqbox]").classList.toggle("hidden"));
          form.querySelector("[data-rsend]").addEventListener("click", async (e) => {
            const btn = e.target; btn.disabled = true;
            try {
              const r = await apiP(`/p/${p.id}/inspections`, { method: "POST", body: { kind: form.querySelector("[data-rk]").value, inspector_id: form.querySelector("[data-ri]").value || null,
                preferred_date: form.querySelector("[data-rd]").value, notes: form.querySelector("[data-rn]").value } });
              const who = form.querySelector("[data-ri]").value;
              toast(r.emailed ? "Inspection requested and emailed to the inspector" : !who ? "Inspection logged (no inspector picked, so nothing was emailed)" : `Inspection logged, but the email didn't go out: ${r.emailError}`, 5000);
              detail = await apiP(`/p/${p.id}`); form.querySelector("[data-insp]").innerHTML = inspHtml(); form.querySelector("[data-reqbox]").classList.add("hidden");
            } catch (err) { toast(err.message, 5000); }
            btn.disabled = false;
          });
        }
      },
      submit: async (f) => {
        const body = {};
        for (const k of ["permit_no", "status", "address", "system_type", "county", "inspection_stage", "permit_date", "inspector_type", "inspector_id"]) body[k] = f[k] ?? "";
        let id = p && p.id;
        if (id) await apiP(`/p/${id}`, { method: "PATCH", body });
        else {
          Object.assign(body, { job_no: v.job_no, customer_name: v.customer_name, customer_phone: v.customer_phone, customer_email: v.customer_email, sm8_job_uuid: j.sm8_uuid || undefined, pending: true });
          id = (await apiP("/list", { method: "POST", body })).id;
          await api(`/jobs/${j.id}/permit`, { method: "POST", body: { permit_id: id } });
          const byCat = {};
          pending.forEach((x) => (byCat[x.cat] ||= []).push(x.f));
          for (const [cat, files] of Object.entries(byCat)) { const fd = new FormData(); fd.append("category", cat); files.forEach((x) => fd.append("file", x)); await apiP(`/p/${id}/docs`, { method: "POST", raw: fd }); }
        }
        if (f.note && f.note.trim()) await apiP(`/p/${id}/notes`, { method: "POST", body: { body: f.note } });
        const form = document.querySelector(".scrim form");
        const wantPlan = form && form.querySelector("[data-psave]") && form.querySelector("[data-psave]").checked;
        let planMsg = "";
        if (parcel && (lookedUp || wantPlan)) {
          try {
            await api(`/jobs/${j.id}/parcel`, { method: "PUT", body: { ...parcel, plan } });
            if (wantPlan) {
              const created = p && p.created_at ? p.created_at.slice(0, 10) : today();
              const kind = plan && plan.app ? plan.app.kind : "";
              if (kind && plan.app.water === "Public" && !plan.app.gpd) throw new Error("pick ≤ 2000 gpd or > 2000 gpd for the public water supply");
              const bytes = kind ? await applicationPdf(parcel, plan, mdY(created)) : await sitePlanPdf(parcel, plan, mdY(created));
              const where = (parcel.parcel.site_street || parcel.address || "property").replace(/[\\/:*?"<>|]+/g, "-");
              const name = kind ? `DEP 4015 application - ${kind} - ${where} - ${created}.pdf` : `Site plan - ${where} - ${created}.pdf`;
              const fd = new FormData(); fd.append("category", "application"); fd.append("file", new Blob([bytes], { type: "application/pdf" }), name);
              await apiP(`/p/${id}/docs`, { method: "POST", raw: fd });
              const fj = new FormData(); fj.append("file", new Blob([bytes], { type: "application/pdf" }), name); fj.append("form_name", kind ? `DEP 4015 application (${kind})` : "Site plan");
              await api(`/jobs/${j.id}/files`, { method: "POST", raw: fj });
              planMsg = kind ? ` · ${kind} application packet saved to the permit and the job` : " · site plan saved to the permit and the job";
              if (kind) await apiP(`/p/${id}/notes`, { method: "POST", body: { body: `Application for: ${kind}` } }).catch(() => {});
            }
          } catch (e) { planMsg = ` · the site plan didn't save (${e.message})`; }
        }
        const items = form ? [...form.querySelectorAll("[data-att]:checked")].map((c) => ({ uuid: c.dataset.att, category: form.querySelector(`[data-attcat="${c.dataset.att}"]`).value })) : [];
        let msg = p ? "Permit saved" : "Permit added to this job";
        if (items.length && sm8) {
          try {
            const imp = await apiP(`/p/${id}/sm8-import`, { method: "POST", body: { job_uuid: sm8.job.uuid, items } });
            msg += ` · ${imp.saved.length} file${imp.saved.length === 1 ? "" : "s"} copied from ServiceM8`;
          } catch (e) { msg += ` · the ServiceM8 files didn't copy (${e.message}) — open the permit and try again`; }
        }
        // A permit file is in and details are still blank: read it and fill the blanks.
        const hasPermitFile = items.some((x) => x.category === "permit") || pending.some((x) => x.cat === "permit");
        const blanks = ["permit_no", "county", "system_type", "permit_date"].filter((k) => !body[k]);
        if (hasPermitFile && blanks.length && permitMeta.reader) {
          try {
            const rd = await apiP(`/p/${id}/read-permit`, { method: "POST", body: {} });
            const fill = {};
            for (const k of ["permit_no", "county", "system_type", "permit_date", "address"]) {
              let val = rd.found[k];
              if (!val || (body[k] && k !== "address") || (k === "address" && body.address)) continue;
              if (k === "county") val = O.counties.find((c) => c.toLowerCase() === val.toLowerCase()) || "";
              if (k === "system_type") val = O.systems.find((c) => val.toLowerCase().includes(c.toLowerCase()) || c.toLowerCase().includes(val.toLowerCase())) || "";
              if (val) fill[k] = val;
            }
            if (Object.keys(fill).length) { await apiP(`/p/${id}`, { method: "PATCH", body: fill }); msg += ` · read the permit: ${Object.keys(fill).map((k) => ({ permit_no: "permit #", county: "county", system_type: "system", permit_date: "date", address: "address" })[k]).join(", ")} filled in`; }
          } catch (e) { msg += ` · couldn't read the permit (${e.message})`; }
        }
        toast(msg + planMsg, 6000);
        done();
      },
    });
  }

  /* ---------- property lookup & site plan (used by the permit pop-up) ---------- */
  const defaultPlan = (pc) => ({ show_existing: true, proposed: { on: !(pc.buildings || []).length, width: 40, depth: 50, setback: 25, offset: 0 }, app: defaultApp(pc) });
  // Lot / block / subdivision out of a county legal description ("13-10 25-2S-26E SAN JOSE ESTATES LOT 12 BLK 4 ...").
  function parseLegal(legal) {
    const L = String(legal || "").toUpperCase().replace(/\s+/g, " ").trim();
    const lot = (L.match(/\bLOTS?\s+([0-9A-Z]+(?:\s*(?:,|&|AND|TO|THRU)\s*[0-9A-Z]+)*)/) || [])[1] || "";
    const block = (L.match(/\b(?:BLK|BLOCK|BL)\s+([0-9A-Z]+)\b/) || [])[1] || "";
    let sub = L.replace(/^(?:[\d\-\/]+\s+)+/, "").replace(/\b\d{1,2}-\d{1,2}[NS]-\d{1,2}[EW]\b/g, " ").replace(/^(?:[\d\-\/]+\s+)+/, "").trim();
    sub = sub.split(/\b(?:LOTS?|BLK|BLOCK|PT|PART|PARCEL|TRACT|OR\s*\d|O\/R|RECD|BEING|IN\s+(?:SEC|SECTION))\b/)[0].replace(/[\s,;-]+$/, "").trim();
    if (/^(SEC|SECTION|BEG|COM|N|S|E|W)\b/.test(sub) || sub.length < 3) sub = "";
    return { lot, block, subdivision: sub };
  }
  // Occupants for the application: 2 per bedroom (change it on the form if needed).
  const OCC_PER_BEDROOM = 2;
  function defaultApp(pc) {
    const a = (pc && pc.parcel) || {}, lg = parseLegal(a.legal);
    const uc = String(a.use_code ?? "").padStart(3, "0");
    const residential = !a.use_code || /^00\d$/.test(uc);
    const beds = a.bedrooms ? String(a.bedrooms) : "";
    return { kind: "New System", lot: a.lot || lg.lot, block: a.block || lg.block, subdivision: a.subdivision || lg.subdivision, recorded: a.year_built ? String(a.year_built) : "",
      use: residential ? "Residential" : "Commercial", establishment: residential ? "Single Family Residence" : "",
      bedrooms: beds, occupants: beds ? String(+beds * OCC_PER_BEDROOM) : "", occ_auto: true, sqft: a.heated_sqft ? String(a.heated_sqft) : a.living_sqft ? String(a.living_sqft) : "",
      sewer: "No", directions: "", subtype: "", subtype_other: "", nitrogen: "", water: "", gpd: "" };
  }
  const SUBTYPES = [["", "None"], ["Aerobic Treatment Unit", "Aerobic treatment unit (ATU)"], ["Holding Tank", "Holding tank"], ["Noninnovative Performancebased treatment system PBTS", "Non-innovative PBTS"],
    ["Innovative PBTS", "Innovative PBTS"], ["Innovative Non PBTS", "Innovative, non-PBTS"], ["Other describe", "Other"]];
  const NITROGEN = [["", "No"], ["Enhanced NutrientReducing OSTDS", "Enhanced nutrient-reducing OSTDS"], ["Inground Nitrogen Reducing Biofilter", "In-ground nitrogen-reducing biofilter"]];
  const APP_KINDS = ["New System", "Repair", "Abandonment", "Existing System"];
  const needsPage7 = (k) => k === "Repair" || k === "Existing System";
  const agentInfo = () => S.meta.agent || { name: "Aqua Breeze Plumbing and AC", phone: "904-999-0087", email: "info@septicspecialistsllc.com", submitted_by: "Aqua Breeze Plumbing and AC", title: "Contractor", address: "2615 Dawin Rd N, Jacksonville, FL 32207" };
  // Fill one page of the state's DEP 4015 form, flatten it, and copy it into `out`.
  async function fillDep(PDFLib, out, url, set, stamp) {
    const res = await fetch(url); if (!res.ok) throw new Error("Couldn't load the DEP 4015 form.");
    const pdf = await PDFLib.PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
    const f = pdf.getForm(), font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
    const T = (name, v) => { if (v === undefined || v === null || v === "") return; try { const fl = f.getTextField(name); let t = toPdfText(v); const m = fl.getMaxLength(); if (m && t.length > m) t = t.slice(0, m); fl.setText(t); } catch (e) { console.warn(name, e); } };
    const C = (name) => { try { f.getCheckBox(name).check(); } catch (e) { console.warn(name, e); } };
    const R = (name, opt) => { try { f.getRadioGroup(name).select(opt); } catch (e) { try { const fl = f.getField(name); fl.acroField.setValue(PDFLib.PDFName.of(opt)); } catch (e2) { console.warn(name, e2); } } };
    // Long text in a one-line box (directions): wrap onto two lines and shrink the type until it fits.
    const TFit = (name, v) => {
      if (!v) return; try {
        const fl = f.getTextField(name), t = toPdfText(v), w = fl.acroField.getWidgets()[0].getRectangle();
        let size = 8; const fits = (sz) => { const per = (w.width - 4) / (sz * 0.5); return Math.ceil(t.length / per) * sz * 1.15 <= w.height + 1; };
        while (size > 4.5 && !fits(size)) size -= 0.5;
        fl.enableMultiline();
        try { fl.setFontSize(size); } catch { fl.acroField.setDefaultAppearance(`/Helv ${size} Tf 0 g`); }
        fl.setText(t);
      } catch (e) { console.warn(name, e); }
    };
    set(T, C, R, TFit);
    if (stamp) await stamp(pdf);
    try { f.updateFieldAppearances(font); f.flatten(); } catch (e) { console.warn("flatten", e); }
    for (const pg of pdf.getPages()) {
      const annots = pg.node.lookup(PDFLib.PDFName.of("Annots"));
      if (!(annots instanceof PDFLib.PDFArray)) continue;
      for (let i = annots.size() - 1; i >= 0; i--) { const r = annots.get(i); if (r instanceof PDFLib.PDFRef && !pdf.context.lookup(r)) annots.remove(i); }
      if (annots.size() === 0) pg.node.delete(PDFLib.PDFName.of("Annots"));
    }
    (await out.copyPages(pdf, pdf.getPageIndices())).forEach((pg) => out.addPage(pg));
  }
  // Application packet: DEP 4015 page 1 (+ page 7 for repairs and existing systems) + the site plan.
  async function applicationPdf(pc, plan, date) {
    const { PDFLib } = await pdfLibs();
    const out = await PDFLib.PDFDocument.create();
    const a = pc.parcel, ap = plan.app, ag = agentInfo();
    const acres = a.lot_sqft ? (a.lot_sqft / 43560).toFixed(2) : "";
    const sig = await api("/signature").then((r) => r.signature).catch(() => null);
    await fillDep(PDFLib, out, "/crm/forms/dep-4015-page1.pdf", (T, C, R, TFit) => {
      C(ap.kind);
      T("Applicant", a.owner); T("Email", ag.email); T("Agent", ag.name); T("Telephone", ag.phone); T("Mailing Address 1", ag.address || "2615 Dawin Rd N, Jacksonville, FL 32207");
      T("Lot", ap.lot); T("Block", ap.block); T("Subdivision", ap.subdivision); T("Property Id", a.parcel_id); T("Property Size", acres);
      R("Is Sewer Available As Per 3810065 FS", ap.sewer === "Yes" ? "Yes_2" : "No_2");
      T("Property Address", a.site_address);
      const longDir = ap.directions && ap.directions.length > 260;
      TFit("Directions To Property", longDir ? ap.directions.slice(0, 230).replace(/\s+\S*$/, "") + "… (full directions on the site plan)" : ap.directions);
      if (ap.subtype) C(ap.subtype);
      if (ap.subtype === "Other describe") T("Other subtype", ap.subtype_other);
      if (ap.nitrogen) C(ap.nitrogen);
      if (ap.water === "Private") C("Public Not Limited Use"); // the box beside "Private" carries this name in the state's form
      if (ap.water === "Public" && ap.gpd) C(ap.gpd === "gt" ? "2000gpd_2" : "2000gpd");
      T("Date Lot Recorded", ap.recorded);
      C(ap.use === "Commercial" ? "Commercial" : "Residential");
      T("Type of Establishment1", ap.establishment); T("No of Occupants1", ap.occupants); T("No of Bedrooms1", ap.bedrooms); T("Building Area Sqft1", ap.sqft);
      T("DATE", date);
    }, sig ? async (pdf) => {
      // The signature goes on the SIGNATURE line (x 101–428, y 71–87 on the state's page 1).
      const png = await pdf.embedPng(sig), pg = pdf.getPages()[0];
      const h = 24, w = Math.min(300, (png.width / png.height) * h);
      pg.drawImage(png, { x: 106, y: 70, width: w, height: h });
    } : null);
    if (needsPage7(ap.kind)) await fillDep(PDFLib, out, "/crm/forms/dep-4015-page7.pdf", (T) => {
      T("Applicant_5", a.owner); T("Contractor  Agent", ag.name); T("Lot_2", ap.lot); T("Block_3", ap.block); T("Subdivision_3", ap.subdivision); T("ID", a.parcel_id);
      T("Submitted By", ag.submitted_by); T("TitleLicense", ag.title); T("Date_3", date);
    });
    await window.SitePlan.toPdf(PDFLib, out, window.SitePlan.layout(pc, plan, ag, date));
    return out.save();
  }
  async function sitePlanPdf(pc, plan, date) {
    const { PDFLib } = await pdfLibs();
    const doc = await PDFLib.PDFDocument.create();
    await window.SitePlan.toPdf(PDFLib, doc, window.SitePlan.layout(pc, plan, agentInfo(), date));
    return doc.save();
  }
  function propertyUi(form, ctl) {
    const box = form.querySelector(".propbox"), info = form.querySelector("[data-pinfo]"), planBox = form.querySelector("[data-plan]");
    const openBtn = form.querySelector("[data-popen]");
    if (openBtn) openBtn.addEventListener("click", () => { box.classList.remove("closed"); openBtn.remove(); if (!ctl.get().parcel) look(); });
    const kv = (k, v2) => v2 ? `<dt>${k}</dt><dd>${esc(v2)}</dd>` : "";
    function showInfo() {
      const { parcel: pc } = ctl.get(); if (!pc) { info.innerHTML = ""; planBox.innerHTML = ""; return; }
      const a = pc.parcel, ag = agentInfo();
      if (ctl.asbuilt) { // as-built: the property is only shown; the drawing is the work
        info.innerHTML = `<dl class="kv prop">${kv("Property", a.site_address)}${kv("Owner", a.owner)}${kv("County", a.county)}${kv("Parcel ID", a.parcel_id)}
          ${kv("Lot size", a.lot_sqft ? `${Number(a.lot_sqft).toLocaleString()} sq ft · ${(a.lot_sqft / 43560).toFixed(2)} acres` : "")}</dl>`;
        drawPlan(); return;
      }
      info.innerHTML = `<div class="grid2 ownerrow"><div><label class="f">Applicant (owner of record)</label><input class="i" data-own="owner" value="${esc(a.owner || "")}"></div>
          <div><label class="f">Owner mailing address</label><input class="i" data-own="owner_address" value="${esc(a.owner_address || "")}"></div></div>
        <div class="mini">${a.owner_source ? `Owner from the ${esc(a.owner_source)}${a.owner_roll && a.owner_roll !== a.owner ? ` · the ${a.tax_year || ""} state roll still shows ${esc(a.owner_roll)}` : ""}.` : `Owner from the ${a.tax_year || "yearly"} state tax roll; if the lot sold since, type the new owner here.`} Changes here go on the application and site plan.</div>
        <dl class="kv prop">${kv("Property", a.site_address)}
        ${kv("County", a.county)}${kv("Parcel ID", a.parcel_id)}${kv("Legal description", a.legal)}${kv("Sec / Twp / Rng", [a.section, a.township, a.range].filter(Boolean).join(" / "))}
        ${kv("Lot size", a.lot_sqft ? `${Number(a.lot_sqft).toLocaleString()} sq ft · ${(a.lot_sqft / 43560).toFixed(2)} acres` : "")}${kv("Year built", a.year_built ? String(a.year_built) : "")}
        ${kv("Agent", `${ag.name} · ${ag.phone} · ${ag.email}`)}${kv("Submitted by", `${ag.submitted_by}, ${ag.title} · ${ctl.date()}`)}</dl>
        <div class="mini" style="margin-bottom:4px">${esc(a.source)}${a.tax_year ? ` · ${a.tax_year} tax roll` : ""}${pc.others ? ` · ${pc.others} other parcel${pc.others > 1 ? "s" : ""} matched; this is the closest` : ""}</div>`;
      info.querySelectorAll("[data-own]").forEach((x) => x.addEventListener("input", () => {
        const k = x.dataset.own; a[k] = x.value; a.owner_edited = true;
        if (k === "owner_address") { a.owner_street = x.value; a.owner_city = a.owner_state = a.owner_zip = ""; }
      }));
      info.querySelectorAll("[data-own]").forEach((x) => x.addEventListener("change", () => drawPlan()));
      drawApp(); drawPlan();
    }
    let prt; const planRefresh = () => { clearTimeout(prt); prt = setTimeout(() => { if (ctl.get().parcel) drawPlan(); }, 500); };
    function drawApp() {
      const cur = ctl.get(); if (!cur.plan) ctl.set(cur.parcel, defaultPlan(cur.parcel));
      const pl = ctl.get().plan; if (!pl.app) pl.app = defaultApp(cur.parcel);
      const ap = pl.app, box = form.querySelector("[data-app]"), a0 = cur.parcel.parcel || {};
      for (const [k, v] of Object.entries({ subtype: "", subtype_other: "", nitrogen: "", water: "", gpd: "", recorded: "" })) if (ap[k] === undefined) ap[k] = v;
      const fi = (k, l, attrs = "") => `<div><label class="f">${l}</label><input class="i" data-ak="${k}" value="${esc(ap[k] ?? "")}" ${attrs}></div>`;
      box.innerHTML = `<label class="f">Application for (DEP 4015)</label>
        <div class="kinds">${APP_KINDS.map((k) => `<label class="kind ${ap.kind === k ? "on" : ""}"><input type="radio" name="_appkind" value="${k}" ${ap.kind === k ? "checked" : ""}> ${k}</label>`).join("")}</div>
        <div class="mini" data-apages></div>
        <label class="f">Subtype</label>
        <div class="kinds sm">${SUBTYPES.map(([v, l]) => `<label class="kind ${ap.subtype === v ? "on" : ""}"><input type="radio" name="_sub" value="${esc(v)}" ${ap.subtype === v ? "checked" : ""}> ${l}</label>`).join("")}</div>
        <div class="${ap.subtype === "Other describe" ? "" : "hidden"}" data-subo>${fi("subtype_other", "Other subtype (describe)")}</div>
        <label class="f">Does the system include nitrogen treatment?</label>
        <div class="kinds sm">${NITROGEN.map(([v, l]) => `<label class="kind ${ap.nitrogen === v ? "on" : ""}"><input type="radio" name="_nit" value="${esc(v)}" ${ap.nitrogen === v ? "checked" : ""}> ${l}</label>`).join("")}</div>
        <label class="f">Water supply</label>
        <div class="kinds sm">${[["Private", "Private"], ["Public", "Public not limited use"]].map(([v, l]) => `<label class="kind ${ap.water === v ? "on" : ""}"><input type="radio" name="_wat" value="${v}" ${ap.water === v ? "checked" : ""}> ${l}</label>`).join("")}
          <span class="${ap.water === "Public" ? "" : "hidden"}" data-gpd>${[["le", "≤ 2000 gpd"], ["gt", "> 2000 gpd"]].map(([v, l]) => `<label class="kind ${ap.gpd === v ? "on" : ""}"><input type="radio" name="_gpd" value="${v}" ${ap.gpd === v ? "checked" : ""}> ${l}</label>`).join("")}</span></div>
        <div class="err ${ap.water === "Public" && !ap.gpd ? "" : "hidden"}" data-gpdwarn style="margin-top:6px">Public not limited use: pick ≤ 2000 gpd or > 2000 gpd.</div>
        <div class="grid3">${fi("lot", "Lot")}${fi("block", "Block")}${fi("subdivision", "Subdivision")}</div>
        <div class="grid2"><div><label class="f">Date lot recorded (year)</label><input class="i" data-ak="recorded" value="${esc(ap.recorded || "")}" placeholder="YYYY" inputmode="numeric" maxlength="4"></div>
          <div class="mini" style="align-self:end;padding-bottom:10px">${a0.year_built ? `Year built on the property record: ${esc(a0.year_built)}.` : "No year built on the property record."}${a0.plat_book ? ` Plat Book ${esc(a0.plat_book)}, Page ${esc(a0.plat_page)}.` : ""}${a0.card_url ? ` <a href="${esc(a0.card_url)}" target="_blank" rel="noopener">Property card ↗</a>` : ""}</div></div>
        <div class="grid4">
          <div><label class="f">Building</label><select class="i" data-ak="use">${opts(["Residential", "Commercial"], ap.use)}</select></div>
          ${fi("bedrooms", "Bedrooms", 'inputmode="numeric"')}${fi("sqft", "Building sq ft", 'inputmode="numeric"')}
          <div><label class="f">Sewer available?</label><select class="i" data-ak="sewer">${opts(["No", "Yes"], ap.sewer)}</select></div></div>
        <div class="grid2">${fi("establishment", "Type of establishment")}${fi("occupants", "Occupants", 'inputmode="numeric"')}</div>
        <label class="f">Directions to the property</label>
        <div class="lookrow"><textarea class="i" data-ak="directions" rows="3" placeholder="From the nearest major intersection…">${esc(ap.directions || "")}</textarea>
          <button type="button" class="btn small ghost" data-getdir>${I.search} ${ap.directions ? "Redo" : "Get directions"}</button></div>
        <div class="mini" data-dirmsg></div>`;
      const pages = () => { box.querySelector("[data-apages]").textContent = `Packet: application page 1${needsPage7(ap.kind) ? " + page 7 (existing system / repair evaluation)" : ""} + site plan.`; };
      pages();
      box.querySelectorAll("[name=_appkind]").forEach((r) => r.addEventListener("change", () => {
        ap.kind = r.value; box.querySelectorAll(".kind").forEach((l) => l.classList.toggle("on", l.querySelector("input").checked)); pages();
      }));
      box.querySelectorAll("[data-ak]").forEach((x) => x.addEventListener("input", () => {
        ap[x.dataset.ak] = x.value;
        if (x.dataset.ak === "occupants") ap.occ_auto = false;
        if (x.dataset.ak === "bedrooms" && ap.occ_auto !== false) { const n = parseFloat(x.value); ap.occupants = n ? String(n * OCC_PER_BEDROOM) : ""; box.querySelector('[data-ak="occupants"]').value = ap.occupants; }
        if (x.dataset.ak === "directions") planRefresh();
      }));
      const pick = (name, key, after) => box.querySelectorAll(`[name=${name}]`).forEach((r) => r.addEventListener("change", () => {
        ap[key] = r.value; box.querySelectorAll(`[name=${name}]`).forEach((o) => o.closest(".kind").classList.toggle("on", o.checked)); after && after();
      }));
      const gpdWarn = () => box.querySelector("[data-gpdwarn]").classList.toggle("hidden", !(ap.water === "Public" && !ap.gpd));
      pick("_sub", "subtype", () => box.querySelector("[data-subo]").classList.toggle("hidden", ap.subtype !== "Other describe"));
      pick("_nit", "nitrogen");
      pick("_wat", "water", () => { box.querySelector("[data-gpd]").classList.toggle("hidden", ap.water !== "Public"); if (ap.water !== "Public") { ap.gpd = ""; box.querySelectorAll("[name=_gpd]").forEach((o) => { o.checked = false; o.closest(".kind").classList.remove("on"); }); } gpdWarn(); });
      pick("_gpd", "gpd", gpdWarn);
      // Directions from the nearest major intersection (OpenStreetMap).
      const getDir = async () => {
        const msg = box.querySelector("[data-dirmsg]"), pt = cur.parcel.point;
        if (!pt) { msg.textContent = "No map point for this address; type the directions."; return; }
        msg.textContent = "Working out directions from the nearest major intersection…";
        try {
          const r = await api(`/property/directions?lat=${pt[1]}&lng=${pt[0]}&label=${encodeURIComponent(a0.site_street || "The property")}&street=${encodeURIComponent(cur.parcel.street || "")}`);
          ap.directions = r.directions; box.querySelector('[data-ak="directions"]').value = r.directions; msg.textContent = r.rough ? `Rough directions only (the route service didn't answer): ${r.miles} mi from ${r.from.join(" & ")}. Edit as needed or tap Redo.` : `${r.miles} mi from ${r.from.join(" & ")}. Check it and edit if needed.`; planRefresh();
        } catch (e) { msg.textContent = e.message; }
      };
      box.querySelector("[data-getdir]").addEventListener("click", getDir);
      if (!ap.directions && !ap.dir_tried) { ap.dir_tried = true; getDir(); }
      box.querySelectorAll("select[data-ak]").forEach((x) => x.addEventListener("change", () => (ap[x.dataset.ak] = x.value)));
    }
    // Boxes to type the real measured distances (left blank, the plan shows the distance it measured).
    const OV_KEYS = { well: ["lot", "septic"], meter: ["lot", "septic"], shed: ["lot"], tank: ["lot", "house"], dosing: ["lot", "house"], drainfield: ["lot", "house"], nwell: ["lot", "septic"], pond: ["septic"], ditch: ["septic"], standing: ["septic"] };
    const OV_LABEL = { lot: "to lot line", house: "to house", septic: "to septic" };
    // (Older plans may hold typed labels; distances now always match the drawing.)
    const ovInputs = (f, k, i) => `<span class="dov ${f ? "" : "hidden"}" data-fovk="${k}"${i !== null ? ` data-fovi="${i}"` : ""}>${(OV_KEYS[k] || []).map((key) =>
      `<label><input class="i" data-ov="${key}" value="" inputmode="decimal" placeholder="—" title="Type the distance to move it there"> ft ${OV_LABEL[key]}</label>`).join("")}</span>`;
    function drawPlan() {
      const { parcel: pc, plan } = ctl.get(); const pl = plan || defaultPlan(pc); const pr = pl.proposed || {};
      const nb = (pc.buildings || []).length;
      planBox.innerHTML = `<label class="f">Site plan</label>
        <div class="planctl">
          ${nb ? `<label class="check"><input type="checkbox" data-pe ${pl.show_existing !== false ? "checked" : ""}> Show the ${nb} existing building${nb > 1 ? "s" : ""}</label>` : pc.buildings_failed ? `<span class="mini">Building outlines didn't load (FEMA's map was slow). Tap Look up again to retry, or place the house yourself.</span>` : `<span class="mini">No buildings on record for this lot.</span>`}
          <label class="check"><input type="checkbox" data-pp ${pr.on ? "checked" : ""}> ${ctl.asbuilt ? "Draw the house (new, or missing from the county map)" : "Place a proposed house"}</label>
          <button type="button" class="btn small ghost" data-pturn title="Use when the road is on a different side">Street is on another side</button></div>
        <div class="grid4 ${pr.on ? "" : "hidden"}" data-pdims>
          <div><label class="f">Width (ft)</label><input class="i" type="number" min="5" step="1" data-pw value="${pr.width || 40}"></div>
          <div><label class="f">Depth (ft)</label><input class="i" type="number" min="5" step="1" data-pd value="${pr.depth || 50}"></div>
          <div><label class="f">From front line (ft)</label><input class="i" type="number" min="0" step="1" data-ps value="${pr.setback ?? 25}"></div>
          <div><label class="f">Left / right shift (ft)</label><input class="i" type="number" step="1" data-po value="${pr.offset || 0}"></div>
          <div style="grid-column:1/-1"><label class="f">Wording on the plan</label><input class="i" data-plabel maxlength="40" value="${esc(pl.label || "HOUSE")}" placeholder="HOUSE"></div></div>
        <label class="f">Add to the site plan</label>
        <div class="featctl">${Object.entries(window.SitePlan.FEATURES).filter(([, d]) => !d.many).map(([k, d]) => { const f = (pl.features || []).find((x) => x.type === k);
          return `<div class="featrow"><label class="check"><input type="checkbox" data-feat="${k}" ${f ? "checked" : ""}> ${k === "well" ? "Well" : k === "meter" ? "Water meter" : k === "tank" ? "Septic tank" : k === "dosing" ? "Dosing tank" : k === "drainfield" ? "Drain field" : k === "shed" ? "Shed" : k === "pond" ? "Pond" : k === "ditch" ? "Ditch" : "Standing water"}</label>
            ${!d.round && k !== "meter" ? `<span class="fsize ${f ? "" : "hidden"}"><input class="i" type="number" min="1" data-fw="${k}" value="${f ? f.w || d.w : d.w}" aria-label="Width (ft)"> × <input class="i" type="number" min="1" data-fh="${k}" value="${f ? f.h || d.h : d.h}" aria-label="Length (ft)"> ft
              ${d.shape ? "" : `<button type="button" class="iconbtn" data-frot="${k}" title="Turn 90°" aria-label="Turn 90 degrees">⟳</button>`}</span>` : ""}
            ${d.shape ? `<span class="fshape ${f ? "" : "hidden"}"><input class="i" data-flabel="${k}" maxlength="30" value="${esc((f && f.label) || d.label)}" aria-label="Wording on the plan" placeholder="${esc(d.label)}">
              <button type="button" class="btn small ghost" data-fshape="${k}">Edit shape</button></span>` : ""}
            <span class="fdist mini" data-fdist="${k}"></span>${ovInputs(f, k, null)}</div>`; }).join("")}</div>
        <label class="f">Neighboring lots</label>
        <div class="nlist">${(pl.features || []).map((f, i) => f.type === "nwell" ? `<div class="nrow" data-ni="${i}">
            <b>Neighbor well</b><input class="i" data-nlabel placeholder="NEIGHBOR WELL" value="${esc(f.label || "")}" aria-label="Wording">
            <label class="check"><input type="checkbox" data-noff ${f.off ? "checked" : ""}> Off the page</label>
            <span class="${f.off ? "" : "hidden"}" data-ndistwrap><input class="i" type="number" min="0" step="1" data-ndist value="${esc(f.dist ?? "")}" placeholder="ft" aria-label="Distance in feet"> ft to the septic</span>
            <button type="button" class="iconbtn" data-nrm title="Remove" aria-label="Remove">✕</button><span class="fdist mini" data-fdisti="${i}"></span>${f.off ? "" : ovInputs(f, "nwell", i)}</div>`
          : f.type === "nowell" ? `<div class="nrow" data-ni="${i}"><b>Note</b><input class="i" data-nlabel value="${esc(f.label || "VACANT LOT - NO WELL")}" aria-label="Note text">
            <button type="button" class="iconbtn" data-nrm title="Remove" aria-label="Remove">✕</button></div>` : "").join("")}</div>
        <div class="nadd"><button type="button" class="btn small ghost" data-nadd="nwell">${I.plus} Neighbor well</button><button type="button" class="btn small ghost" data-nadd="nowell">${I.plus} Vacant lot – no well</button></div>
        <label class="check" style="margin-top:4px"><input type="checkbox" data-pdist ${pl.show_dists !== false ? "checked" : ""}> Show distances to the lot line and the house on the plan</label>
        <div class="mini" data-dragtip style="margin-top:4px">${(pl.features || []).length || (pl.proposed && pl.proposed.on) ? "Drag the house and items on the drawing to move them." : ""}</div>
        <div data-pfit></div>
        <div class="zbar" role="toolbar" aria-label="Zoom the site plan"><button type="button" class="iconbtn" data-zout aria-label="Zoom out">−</button><span data-zlvl>100%</span><button type="button" class="iconbtn" data-zin aria-label="Zoom in">+</button>
          <button type="button" class="btn small ghost" data-zdraw>Fit drawing</button><button type="button" class="btn small ghost" data-zfit>Whole page</button><button type="button" class="btn small ghost" data-pprint>${I.file} Print site plan</button>
          <span class="mini">Pinch or Ctrl + scroll to zoom. Drag an empty spot to move around.</span></div>
        <div class="planprev"></div>
        <label class="check ${ctl.asbuilt ? "hidden" : ""}" style="margin-top:8px"><input type="checkbox" data-psave ${form.dataset.psave === "0" ? "" : "checked"}> Save the application packet (filled DEP 4015 + site plan) to the permit and the job when I save</label>`;
      const q = (sel) => planBox.querySelector(sel);
      let sides = 4, frame = null, area = null, view = null, shapeEdit = null, lastL = null;
      const PW = 612, PH = 792;
      const clampView = (v) => {
        const w = Math.min(PW, Math.max(PW / 10, v.w)), h = (w * PH) / PW;
        if (w >= PW - 0.5) return null;
        return { w, h, x: Math.min(Math.max(v.x, 0), PW - w), y: Math.min(Math.max(v.y, 0), PH - h) };
      };
      // Shape editing: a handle on every corner point (drag to move, double-tap to remove) and a + between points to add one.
      const drawHandles = () => {
        const svg = q(".planprev svg"); if (!svg || !shapeEdit || !lastL) return;
        const ft2 = (lastL.feats || []).find((x) => x.type === shapeEdit); if (!ft2 || !ft2.ctrl) return;
        const r = 4.5 * ((view ? view.w : PW) / PW), P = ft2.ctrl;
        let h = `<g class="vhs">`;
        P.forEach((p, j) => { const n = P[(j + 1) % P.length]; h += `<circle class="vm" data-vm="${j}" cx="${((p[0] + n[0]) / 2).toFixed(1)}" cy="${((p[1] + n[1]) / 2).toFixed(1)}" r="${(r * 0.7).toFixed(2)}"/>`; });
        P.forEach((p, j) => { h += `<circle class="vh" data-vh="${j}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${r.toFixed(2)}"/>`; });
        svg.insertAdjacentHTML("beforeend", h + "</g>");
      };
      // Change a shape's corner points (page coords) and refit its size/centre.
      const setShape = (k, pagePts) => {
        const { cur, np } = feats(), f = np.features.find((x) => x.type === k); if (!f || !frame) return;
        const ftP = pagePts.map(([x, y]) => [(x - frame.ox) / frame.k, (PH - y - frame.oy) / frame.k]);
        const xs = ftP.map((p) => p[0]), ys = ftP.map((p) => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
        f.x = Math.round(((x0 + x1) / 2) * 10) / 10; f.y = Math.round(((y0 + y1) / 2) * 10) / 10; f.w = Math.round(w * 10) / 10; f.h = Math.round(h * 10) / 10;
        f.pts = ftP.map(([x, y]) => [Math.round(((x - f.x) / w) * 1000) / 1000, Math.round(((y - f.y) / h) * 1000) / 1000]);
        const fw = planBox.querySelector(`[data-fw="${k}"]`), fh = planBox.querySelector(`[data-fh="${k}"]`); if (fw) fw.value = Math.round(f.w); if (fh) fh.value = Math.round(f.h);
        ctl.set(cur.parcel, np); preview();
      };
      const applyView = () => {
        const svg = q(".planprev svg"); if (!svg) return;
        const v = view || { x: 0, y: 0, w: PW, h: PH };
        svg.setAttribute("viewBox", `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`);
        const z = q("[data-zlvl]"); if (z) z.textContent = Math.round((PW / v.w) * 100) + "%";
        q(".planprev").classList.toggle("zoomed", !!view);
        const hr = 4.5 * (v.w / PW); svg.querySelectorAll(".vh").forEach((c) => c.setAttribute("r", hr.toFixed(2))); svg.querySelectorAll(".vm").forEach((c) => c.setAttribute("r", (hr * 0.7).toFixed(2)));
      };
      const zoomBy = (f, cx, cy) => {
        const v = view || { x: 0, y: 0, w: PW, h: PH };
        if (cx === undefined) { cx = v.x + v.w / 2; cy = v.y + v.h / 2; }
        view = clampView({ w: v.w / f, x: cx - (cx - v.x) / f, y: cy - (cy - v.y) / f });
        applyView();
      };
      const ftx = (v) => (Math.round(v * 10) / 10).toString() + "'";
      const preview = () => {
        const cur = ctl.get(); const p2 = cur.plan || defaultPlan(cur.parcel);
        let L; try { L = window.SitePlan.layout(cur.parcel, p2, agentInfo(), ctl.date()); } catch (e) { q(".planprev").innerHTML = `<div class="none">Couldn't draw the site plan: ${esc(e.message)}</div>`; return; }
        sides = L.sides;
        q(".planprev").innerHTML = window.SitePlan.toSvg(L);
        frame = L.frame; area = L.area; lastL = L; drawHandles(); applyView();
        planBox.querySelectorAll("[data-fdisti]").forEach((el) => {
          const f = (L.feats || []).find((x) => x.i === +el.dataset.fdisti);
          el.textContent = !f ? "" : f.off ? (f.to_septic !== null ? `${ftx(f.to_septic)} to ${f.septic_name} (typed in)` : "Place a septic tank or drain field to show the distance") : [f.to_lot !== null ? `${ftx(f.to_lot)} to lot line` : "", f.to_septic !== null && f.to_septic !== undefined ? `${ftx(f.to_septic)} to ${f.septic_name}` : ""].filter(Boolean).join(" · ");
        });
        planBox.querySelectorAll(".dov").forEach((box) => {
          const f = box.dataset.fovi !== undefined ? (L.feats || []).find((x) => x.i === +box.dataset.fovi) : (L.feats || []).find((x) => x.type === box.dataset.fovk);
          // Boxes always show the real distance as drawn (dragging updates them); the one being typed in is left alone.
          box.querySelectorAll("[data-ov]").forEach((inp) => { if (document.activeElement === inp) return; const v = f ? f["to_" + inp.dataset.ov] : null; inp.value = v !== null && v !== undefined ? String(v) : ""; inp.disabled = !(f && f.vec && f.vec[inp.dataset.ov]); });
        });
        planBox.querySelectorAll("[data-fdist]").forEach((el) => {
          const f = (L.feats || []).find((x) => x.type === el.dataset.fdist);
          el.textContent = !f ? "" : [f.to_lot !== null ? `${f.in_lot || f.outside_ok ? "" : "outside the lot · "}${ftx(f.to_lot)} to lot line` : "", f.to_house !== null ? `${ftx(f.to_house)} to ${f.house_kind === "proposed" ? "house" : "existing building"}` : "", f.to_septic !== null && f.to_septic !== undefined ? `${ftx(f.to_septic)} to ${f.septic_name}` : ""].filter(Boolean).join(" · ");
        });
        q("[data-dragtip]").textContent = (p2.features || []).length || (p2.proposed && p2.proposed.on) ? "Drag the house and items on the drawing to move them." : "";
        q("[data-pfit]").innerHTML = p2.proposed && p2.proposed.on && L.fits === false ? `<div class="err" style="margin-top:8px">The house doesn't fit on the lot at that size and spot. Change the size or move it.</div>`
          : L.overlaps ? `<div class="note-info" style="margin-top:8px">The proposed house overlaps an existing building. If it's replacing it, untick "Show the existing building".</div>` : "";
      };
      const upd = () => {
        const cur = ctl.get(); const np = cur.plan || defaultPlan(cur.parcel);
        if (q("[data-pe]")) np.show_existing = q("[data-pe]").checked;
        np.proposed = { on: q("[data-pp]").checked, width: +q("[data-pw]").value || 40, depth: +q("[data-pd]").value || 50, setback: q("[data-ps]").value === "" ? 25 : +q("[data-ps]").value || 0, offset: +q("[data-po]").value || 0 };
        np.label = (q("[data-plabel]").value || "").trim();
        q("[data-pdims]").classList.toggle("hidden", !np.proposed.on);
        ctl.set(cur.parcel, np); preview();
      };
      planBox.querySelectorAll("[data-pe],[data-pp]").forEach((x) => x.addEventListener("change", upd));
      planBox.querySelectorAll("[data-pw],[data-pd],[data-ps],[data-po],[data-plabel]").forEach((x) => x.addEventListener("input", upd));
      q("[data-psave]").addEventListener("change", (e) => (form.dataset.psave = e.target.checked ? "1" : "0"));
      // Well / meter / tanks / drain field / shed: tick to add, size, turn, and drag on the drawing.
      const feats = () => { const cur = ctl.get(); const np = cur.plan || defaultPlan(cur.parcel); np.features = np.features || []; return { cur, np }; };
      // Neighbor wells and "vacant lot – no well" notes: add as many as needed.
      planBox.querySelectorAll("[data-nadd]").forEach((b) => b.addEventListener("click", () => {
        const { cur, np } = feats(); np.features.push(b.dataset.nadd === "nwell" ? { type: "nwell", w: 4, h: 4 } : { type: "nowell", label: "VACANT LOT - NO WELL" });
        ctl.set(cur.parcel, np); drawPlan();
      }));
      planBox.querySelectorAll(".nrow").forEach((row) => {
        const i = +row.dataset.ni, get = () => feats().np.features[i];
        row.querySelector("[data-nrm]").addEventListener("click", () => { const { cur, np } = feats(); np.features.splice(i, 1); ctl.set(cur.parcel, np); drawPlan(); });
        row.querySelector("[data-nlabel]").addEventListener("input", (e) => { get().label = e.target.value.trim(); preview(); });
        const off = row.querySelector("[data-noff]");
        if (off) off.addEventListener("change", () => { get().off = off.checked; row.querySelector("[data-ndistwrap]").classList.toggle("hidden", !off.checked); preview(); });
        const dist = row.querySelector("[data-ndist]");
        if (dist) dist.addEventListener("input", () => { get().dist = dist.value === "" ? null : +dist.value; preview(); });
      });
      // Typing a distance moves the item so it really is that far (along the measuring line).
      const moveTo = (box, key, want) => {
        const { cur, np } = feats();
        const idx = box.dataset.fovi !== undefined ? +box.dataset.fovi : np.features.findIndex((x) => x.type === box.dataset.fovk);
        const f = np.features[idx]; if (!f || !isFinite(want) || want < 0) return;
        delete f.ov;
        for (let k = 0; k < 12; k++) {
          const L = window.SitePlan.layout(cur.parcel, np, agentInfo(), ctl.date()), m = (L.feats || []).find((x) => x.i === idx);
          const have = m && m["to_" + key], v = m && m.vec && m.vec[key];
          if (have === null || have === undefined || !v || Math.abs(have - want) < 0.05) break;
          f.x = Math.round((f.x + v[0] * (want - have)) * 100) / 100; f.y = Math.round((f.y + v[1] * (want - have)) * 100) / 100;
        }
        ctl.set(cur.parcel, np); preview();
      };
      planBox.querySelectorAll(".dov").forEach((box) => box.querySelectorAll("[data-ov]").forEach((inp) => {
        inp.addEventListener("change", () => { const v = parseFloat(inp.value); if (isFinite(v)) { inp.blur(); moveTo(box, inp.dataset.ov, v); } });
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); inp.dispatchEvent(new Event("change")); } });
      }));
      q("[data-pdist]").addEventListener("change", (e) => { const { cur, np } = feats(); np.show_dists = e.target.checked; ctl.set(cur.parcel, np); preview(); });
      planBox.querySelectorAll("input[data-feat]").forEach((cb) => cb.addEventListener("change", () => {
        const { cur, np } = feats(), k = cb.dataset.feat, d = window.SitePlan.FEATURES[k];
        np.features = np.features.filter((x) => x.type !== k);
        if (cb.checked) np.features.push({ type: k, w: d.w, h: d.h });
        const sz = cb.closest(".featrow").querySelector(".fsize"); if (sz) sz.classList.toggle("hidden", !cb.checked);
        const fsh = cb.closest(".featrow").querySelector(".fshape"); if (fsh) fsh.classList.toggle("hidden", !cb.checked);
        if (!cb.checked && shapeEdit === k) shapeEdit = null;
        const fo = cb.closest(".featrow").querySelector(".dov"); if (fo) { fo.classList.toggle("hidden", !cb.checked); fo.querySelectorAll("input").forEach((x) => (x.value = "")); }
        ctl.set(cur.parcel, np); preview();
      }));
      planBox.querySelectorAll("[data-fw],[data-fh]").forEach((inp) => inp.addEventListener("input", () => {
        const { cur, np } = feats(), k = inp.dataset.fw || inp.dataset.fh, f = np.features.find((x) => x.type === k); if (!f) return;
        if (inp.dataset.fw) f.w = Math.max(1, +inp.value || 1); else f.h = Math.max(1, +inp.value || 1);
        ctl.set(cur.parcel, np); preview();
      }));
      planBox.querySelectorAll("[data-frot]").forEach((b) => b.addEventListener("click", () => {
        const { cur, np } = feats(), f = np.features.find((x) => x.type === b.dataset.frot); if (!f) return;
        f.rot = !f.rot; ctl.set(cur.parcel, np); preview();
      }));
      planBox.querySelectorAll("[data-flabel]").forEach((inp) => inp.addEventListener("input", () => {
        const { cur, np } = feats(), f = np.features.find((x) => x.type === inp.dataset.flabel); if (!f) return;
        f.label = inp.value.trim().toUpperCase() || undefined; ctl.set(cur.parcel, np); preview();
      }));
      planBox.querySelectorAll("[data-fshape]").forEach((b) => b.addEventListener("click", () => {
        shapeEdit = shapeEdit === b.dataset.fshape ? null : b.dataset.fshape;
        planBox.querySelectorAll("[data-fshape]").forEach((x) => { const on = x.dataset.fshape === shapeEdit; x.textContent = on ? "Done" : "Edit shape"; x.classList.toggle("primary", on); x.classList.toggle("ghost", !on); });
        preview();
      }));
      const box = q(".planprev");
      let drag = null, pan = null, lastTap = null;
      const touches = new Map();
      q("[data-zin]").addEventListener("click", () => zoomBy(1.5));
      // Print: a one-page PDF of just the site plan, so it prints true to scale.
      q("[data-pprint]").addEventListener("click", async () => {
        const btn = q("[data-pprint]"), w = window.open("", "_blank");
        if (w) w.document.write("<p style='font:16px system-ui;padding:24px'>Making the site plan PDF…</p>");
        btn.disabled = true;
        try {
          const cur = ctl.get(), p2 = cur.plan || defaultPlan(cur.parcel);
          const L = window.SitePlan.layout(cur.parcel, p2, agentInfo(), ctl.date());
          const { PDFLib } = await pdfLibs();
          const doc = await PDFLib.PDFDocument.create(); doc.setTitle((ctl.asbuilt ? "As-built site plan " : "Site plan ") + ((cur.parcel.parcel && cur.parcel.parcel.site_address) || ""));
          await window.SitePlan.toPdf(PDFLib, doc, L);
          const url = URL.createObjectURL(new Blob([await doc.save()], { type: "application/pdf" }));
          if (w) w.location.href = url;
          else { const a = document.createElement("a"); a.href = url; a.download = "site-plan.pdf"; document.body.appendChild(a); a.click(); a.remove(); }
          toast("Print it at Actual size (100%), not Fit to page, so the scale is right.", 6000);
          setTimeout(() => URL.revokeObjectURL(url), 120000);
        } catch (e) { if (w) w.close(); toast("Couldn't make the PDF: " + e.message, 6000); }
        btn.disabled = false;
      });
      q("[data-zout]").addEventListener("click", () => zoomBy(1 / 1.5));
      q("[data-zfit]").addEventListener("click", () => { view = null; applyView(); });
      q("[data-zdraw]").addEventListener("click", () => {
        if (!area) return;
        const x0 = area.x0 - 4, x1 = area.x1 + 4, top = PH - (area.y1 + 20), bot = PH - (area.y0 - 4);
        const w = Math.max(x1 - x0, ((bot - top) * PW) / PH);
        view = clampView({ w, x: (x0 + x1) / 2 - w / 2, y: (top + bot) / 2 - (w * PH) / PW / 2 }); applyView();
      });
      box.addEventListener("wheel", (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault(); const p = svgPt(e); zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, p.x, p.y);
      }, { passive: false });
      const svgPt = (e) => { const svg = box.querySelector("svg"); const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; return pt.matrixTransform(svg.getScreenCTM().inverse()); };
      box.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "touch") touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) { // two fingers: pinch to zoom (cancel any drag)
          if (drag) { drag.g.removeAttribute("transform"); drag.g.classList.remove("dragging"); drag = null; }
          const [a, b] = [...touches.values()]; pan = { pinch: Math.hypot(a.x - b.x, a.y - b.y) }; return;
        }
        const vh = e.target.closest("[data-vh],[data-vm]");
        if (vh && lastL) {
          e.preventDefault(); e.stopPropagation();
          const P = (lastL.feats || []).find((x) => x.type === shapeEdit).ctrl.map((p) => [...p]);
          let j;
          if (vh.dataset.vm !== undefined) { // add a point between two, then drag it
            const a = +vh.dataset.vm, b = (a + 1) % P.length; j = a + 1; P.splice(j, 0, [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2]);
          } else j = +vh.dataset.vh;
          drag = { vertex: true, P, j, p0: svgPt(e), el: vh, dx: 0, dy: 0 };
          box.setPointerCapture(e.pointerId); return;
        }
        const g = e.target.closest("[data-feat]");
        if (!g && view) { e.preventDefault(); pan = { cx: e.clientX, cy: e.clientY, v0: { ...view } }; box.setPointerCapture(e.pointerId); box.classList.add("panning"); return; }
        if (!g || !frame) return;
        e.preventDefault(); const p0 = svgPt(e); drag = { g, i: g.dataset.feat === "house" ? "house" : +g.dataset.feat, p0, dx: 0, dy: 0 };
        g.classList.add("dragging"); box.setPointerCapture(e.pointerId);
      });
      box.addEventListener("pointermove", (e) => {
        if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pan && pan.pinch && touches.size === 2) {
          const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d > 0 && pan.pinch > 0) { const mid = svgPt({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 }); zoomBy(d / pan.pinch, mid.x, mid.y); pan.pinch = d; }
          return;
        }
        if (pan && pan.v0) {
          const sc = pan.v0.w / box.clientWidth;
          view = clampView({ w: pan.v0.w, x: pan.v0.x - (e.clientX - pan.cx) * sc, y: pan.v0.y - (e.clientY - pan.cy) * sc }); applyView(); return;
        }
        if (!drag) return; const p = svgPt(e); drag.dx = p.x - drag.p0.x; drag.dy = p.y - drag.p0.y;
        if (drag.vertex) { drag.el.setAttribute("cx", (drag.P[drag.j][0] + drag.dx).toFixed(1)); drag.el.setAttribute("cy", (drag.P[drag.j][1] + drag.dy).toFixed(1)); return; }
        drag.g.setAttribute("transform", `translate(${drag.dx.toFixed(1)} ${drag.dy.toFixed(1)})`);
      });
      const drop = (e) => {
        if (e && touches.has(e.pointerId)) touches.delete(e.pointerId);
        if (pan) { if (!pan.pinch || touches.size < 2) { pan = null; box.classList.remove("panning"); } return; }
        if (!drag) return; const d = drag; drag = null;
        if (d.vertex) {
          const now = Date.now(), tap = Math.abs(d.dx) < 2 && Math.abs(d.dy) < 2;
          if (tap && d.el.dataset.vh !== undefined && lastTap && lastTap.j === d.j && now - lastTap.t < 400 && d.P.length > 3) { d.P.splice(d.j, 1); lastTap = null; setShape(shapeEdit, d.P); return; }
          lastTap = tap ? { j: d.j, t: now } : null;
          if (!tap || d.el.dataset.vm !== undefined) { d.P[d.j] = [d.P[d.j][0] + d.dx, d.P[d.j][1] + d.dy]; setShape(shapeEdit, d.P); }
          return;
        }
        if (d.i === "house") { // move the proposed house: right/left changes the shift, up/down the distance from the front line
          const cur = ctl.get(), np = cur.plan || defaultPlan(cur.parcel), pr = np.proposed || {};
          if (pr.on && (Math.abs(d.dx) > 0.5 || Math.abs(d.dy) > 0.5)) {
            pr.offset = Math.round(((+pr.offset || 0) + d.dx / frame.k) * 2) / 2;
            pr.setback = Math.max(0, Math.round(((pr.setback ?? 25) - d.dy / frame.k) * 2) / 2);
            np.proposed = pr; ctl.set(cur.parcel, np);
            q("[data-ps]").value = pr.setback; q("[data-po]").value = pr.offset;
          }
          preview(); return;
        }
        const { cur, np } = feats(), f = np.features[d.i];
        if (f && (Math.abs(d.dx) > 0.5 || Math.abs(d.dy) > 0.5)) { f.x = Math.round((f.x + d.dx / frame.k) * 2) / 2; f.y = Math.round((f.y - d.dy / frame.k) * 2) / 2; ctl.set(cur.parcel, np); }
        preview();
      };
      box.addEventListener("pointerup", drop); box.addEventListener("pointercancel", drop);
      q("[data-pturn]").addEventListener("click", () => {
        const cur = ctl.get(); const np = cur.plan || defaultPlan(cur.parcel);
        np.front_side = (Number.isInteger(np.front_side) ? np.front_side : -1) + 1; if (np.front_side >= sides) np.front_side = 0;
        ctl.set(cur.parcel, np); preview();
      });
      preview();
    }
    async function look() {
      const addr = form.querySelector("[data-paddr]").value.trim();
      if (!addr) { info.innerHTML = `<div class="none">Type the property address, then Look up.</div>`; return; }
      info.innerHTML = `<div class="mini">Looking up ${esc(addr)} in the county parcel records…</div>`; planBox.innerHTML = "";
      try {
        if (ctl.lookup) { const pc = await ctl.lookup(addr); ctl.set(pc, ctl.startPlan(pc), true); showInfo(); return; }
        const r = await api(`/property?address=${encodeURIComponent(addr)}`);
        const pc = { address: addr, parcel: r.parcel, ring: r.ring, buildings: r.buildings, buildings_failed: !!r.buildings_failed, point: r.point, street: r.street, matched: r.matched, others: r.others };
        const prevKind = ctl.get().plan && ctl.get().plan.app && ctl.get().plan.app.kind;
        const np = defaultPlan(pc); if (prevKind) np.app.kind = prevKind;
        form.dataset.psave = "1"; ctl.set(pc, np, true); ctl.onParcel(r.parcel); showInfo();
      } catch (e) { info.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    }
    form.querySelector("[data-plook]").addEventListener("click", look);
    form.querySelector("[data-paddr]").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); look(); } });
    if (ctl.get().parcel) { form.dataset.psave = ctl.isNew ? "1" : "0"; showInfo(); }
    else if (ctl.auto) look();
  }

  /* ---------- job action bar: 4 quick buttons (each person picks theirs) + ⋯ for every job action ---------- */
  // Office: Note, Camera, Email, Text. Field crew: Check in/out first, then Camera, Note, Completed work.
  const barDefault = () => (isOffice() ? ["note", "camera", "email", "sms"] : ["checkin", "camera", "note", "workdone"]);
  const barKey = () => "crmJobBar:" + ((S.me && S.me.id) || "me");
  function barPicks() {
    try {
      const v = JSON.parse(localStorage.getItem(barKey()) || "null");
      if (Array.isArray(v) && v.length) {
        // field crew who customized before: put Check in/out on their bar once
        if (!isOffice() && !v.includes("checkin") && !localStorage.getItem(barKey() + ":ci")) { v.unshift("checkin"); localStorage.setItem(barKey() + ":ci", "1"); barSave(v); }
        return v.slice(0, 4);
      }
    } catch {}
    return barDefault();
  }
  function barSave(v) { try { localStorage.setItem(barKey(), JSON.stringify(v.slice(0, 4))); } catch {} }

  function jobActions(j, d, reload, { edit, J }) {
    const upload = (accept, capture, label) => () => {
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = accept; inp.multiple = true; if (capture) inp.setAttribute("capture", "environment");
      inp.style.display = "none"; document.body.appendChild(inp);
      inp.addEventListener("change", async () => {
        inp.remove(); if (!inp.files.length) return; const fd = new FormData(); [...inp.files].forEach((f) => fd.append("file", f));
        toast("Uploading…"); try { await api(`/jobs/${j.id}/files`, { method: "POST", raw: fd }); toast(label + " added"); reload(); } catch (e) { toast(e.message); }
      });
      inp.click();
    };
    const card = (sel, then) => () => {
      const el = $app.querySelector(sel); if (!el) return toast("That isn't on this job.");
      const f = el.closest(".fold"); if (f && f.classList.contains("shut")) { const h = f.querySelector("h3"); if (h) h.click(); }
      el.scrollIntoView({ behavior: "smooth", block: "center" }); if (then) setTimeout(() => then(el), 350);
    };
    const nextVisit = () => {
      const open = (Array.isArray(d.visits) ? d.visits : []).filter((v) => v && v.id && !v.checked_out_at).sort((a, b) => String(a.start_at || "").localeCompare(String(b.start_at || "")));
      const me = S.meta.my_staff_id, mineOnly = me ? open.filter((v) => String(v.staff_id) === String(me)) : open;
      const list = mineOnly.length || !isOffice() ? mineOnly : open, today = S.meta.today || "";
      return list.find((v) => v.checked_in_at) || list.find((v) => String(v.start_at || "").slice(0, 10) === today) || list.find((v) => String(v.start_at || "").slice(0, 10) > today) || list[0] || null;
    };
    const nv = nextVisit(), addr = j.site_address;
    const ci = nv && (nv.checked_in_at || String(nv.start_at || "").slice(0, 10) === (S.meta.today || "")) ? nv : null; // check-in is for today's booking only
    const phone = (Array.isArray(d.contacts) ? d.contacts : []).map((c) => c && (c.mobile || c.phone)).find(Boolean) || (d.customer && (d.customer.mobile || d.customer.phone)) || j.contact_mobile || j.contact_phone;
    const list = [
      { k: "note", label: "Note", icon: "📝", run: () => noteSheet(j, reload) },
      { k: "camera", label: "Camera", icon: "📷", run: () => jobCamera(j, reload) },
      { k: "email", label: "Send email", icon: "✉️", ok: J.texts, run: () => emailSheet(j, d, reload) },
      { k: "sms", label: "Send text message", icon: "💬", ok: J.texts, run: () => smsSheet(j, d, reload) },
      { k: "signoff", label: "Client sign-off", icon: "✍️", run: () => signoffSheet(j, reload) },
      { k: "checklist", label: "Checklist", icon: "☑️", run: card("[data-clist]") },
      { k: "workdone", label: "Completed work", icon: "✅", run: () => wireWorkDone(j, reload, true) },
      { k: "pay", label: "Take payment", short: "Pay", icon: "💳", ok: !!(window.TakePay && d.pay_due && d.pay_due.due >= 0.5), run: () => window.TakePay.open(j, { api, sheet, toast, reload }) },
      { k: "form", label: "Form", icon: "📋", run: () => pickForm(j, d, reload) },
      { k: "scan", label: "Document scanner", icon: "📄", run: () => scanToJob(j, reload) },
      { k: "file", label: "Photo or file from phone", icon: "📁", run: upload("image/*,application/pdf,.doc,.docx,.xls,.xlsx", false, "File") },
      { k: "checkin", label: ci && ci.checked_in_at ? "Check out" : "Check in", short: ci && ci.checked_in_at ? "Check out" : "Check in", state: ci && ci.checked_in_at ? "out" : "in", icon: ci && ci.checked_in_at ? "🏁" : "📍", ok: !!ci || !isOffice() || !!S.meta.my_staff_id, run: async () => {
        if (!ci) {
          return sheet("Check in to this job?", `<p style="margin-top:0">You're not booked on job #${esc(j.job_no)} right now${(d.visits || []).some((v) => String(v.staff_id) === String(S.meta.my_staff_id)) ? " (your earlier visit is already checked out)" : ""}.</p>
            <p class="mini" style="margin-bottom:0">This adds you to the schedule for the next 2 hours and checks you in, so the office knows you're back on site.</p>`, {
            submitLabel: "Check in", submit: async () => { await api(`/jobs/${j.id}/checkin-now`, { method: "POST" }); toast("Checked in"); reload(); },
          });
        }
        const out = !!ci.checked_in_at;
        try {
          await api(`/visits/${ci.id}/${out ? "checkout" : "checkin"}`, { method: "POST" });
          if (!out) { const n = navGet(); if (n && String(n.visit_id) === String(ci.id)) navSet(null); }
          toast(out ? "Checked out" : "Checked in"); reload();
          if (out && !j.work_done) setTimeout(() => { toast("Write what you did for the invoice before you go", 4000); try { wireWorkDone(j, reload, true); } catch {} }, 1200);
        } catch (e) { toast(e.message); }
      } },
      { k: "atu", label: "ATU inspection", short: "ATU", icon: "💧", ok: !!addr, run: () => { location.href = "/service/#/inspect/job/" + j.id; } },
      { k: "tank", label: "Tank record", short: "Tank", icon: "🛢️", ok: !!addr, run: () => { location.href = "/service/#/job/" + j.id; } },
      { k: "helper", label: "Field Helper", short: "Helper", icon: "🔧", run: () => { location.href = "/helper/?job=" + j.id; } },
      { k: "directions", label: "Navigate", icon: "🧭", ok: !!addr, run: () => navigateTo(nv ? { ...nv, job_id: j.id, job_no: j.job_no, customer: j.customer, site_address: addr, lat: j.lat, lng: j.lng } : { job_id: j.id, job_no: j.job_no, customer: j.customer, site_address: addr, lat: j.lat, lng: j.lng }) },
      { k: "call", label: "Call customer", icon: "📞", ok: !!phone, run: () => { location.href = "tel:" + String(phone).replace(/[^\d+]/g, ""); } },
      { k: "asbuilt", label: "As-built site plan", icon: "🗺️", run: () => asBuiltPopup(j, reload).catch((x) => toast(x.message)) },
      { k: "receipt", label: "Truck receipt", icon: "🧾", ok: !!$app.querySelector("[data-rcpt]"), run: () => { const b = $app.querySelector("[data-rcpt]"); if (b) b.click(); } },
      { k: "materials", label: "Materials", icon: "🧰", ok: !!$app.querySelector("[data-mat-open]"), run: () => { const b = $app.querySelector("[data-mat-open]"); if (b) b.click(); } },
      { k: "book", label: "Book a visit", icon: "🗓️", ok: !!J.schedule, run: () => { const b = $app.querySelector("[data-book]"); if (b) b.click(); } },
      { k: "queue", label: "Send job to queue", icon: "📂", ok: !!edit, run: card('[data-fold="queue"]') },
      { k: "diary", label: "Diary", icon: "📒", run: card('[data-fold="diary"]') },
    ];
    return list.filter((a) => a.ok === undefined || a.ok);
  }

  function jobActionBar(j, d, reload, ctx) {
    const old = document.querySelector(".jobbar"); if (old) old.remove();
    const acts = jobActions(j, d, reload, ctx), byK = Object.fromEntries(acts.map((a) => [a.k, a]));
    const picks = barPicks().filter((k) => byK[k]);
    const bar = document.createElement("nav"); bar.className = "jobbar"; bar.setAttribute("aria-label", "Job actions");
    bar.innerHTML = picks.map((k) => `<button type="button" data-ja="${k}" title="${esc(byK[k].label)}" aria-label="${esc(byK[k].label)}" class="${byK[k].state ? "ci ci-" + byK[k].state : ""}"><span>${byK[k].icon}</span>${byK[k].short ? `<small>${esc(byK[k].short)}</small>` : ""}</button>`).join("")
      + `<button type="button" data-jamore title="More job actions" aria-label="More job actions"><span class="dots">•••</span></button>`;
    document.body.appendChild(bar); const mn = $app.querySelector("main"); if (mn) mn.classList.add("hasbar");
    const jobHash = location.hash;
    const gone = () => { if (location.hash !== jobHash) { bar.remove(); window.removeEventListener("hashchange", gone); } };
    window.addEventListener("hashchange", gone);
    bar.querySelectorAll("[data-ja]").forEach((b) => b.addEventListener("click", () => byK[b.dataset.ja].run()));
    bar.querySelector("[data-jamore]").addEventListener("click", () => jobActionsSheet(j, d, reload, ctx, acts));
  }

  // Hide the job bar while the phone keyboard is up (typing a note), so it doesn't ride up the screen.
  const typing = (el) => el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|file|range|color)$/i.test(el.type)) || el.isContentEditable);
  document.addEventListener("focusin", (e) => { if (typing(e.target)) document.body.classList.add("kbd"); });
  document.addEventListener("focusout", () => setTimeout(() => { if (!typing(document.activeElement)) document.body.classList.remove("kbd"); }, 50));

  function jobActionsSheet(j, d, reload, ctx, acts) {
    let picks = barPicks().filter((k) => acts.some((a) => a.k === k)), editing = false;
    const draw = (box) => {
      box.innerHTML = `<p class="mini" style="margin-top:0">${editing ? "Tap up to 4 actions for the buttons at the bottom of every job, in the order you want them." : "Tap an action. <b>Customize</b> picks which ones sit on the bar at the bottom."}</p>
        <div class="jagrid">${acts.map((a) => { const n = picks.indexOf(a.k) + 1; return `<button type="button" class="jaitem ${editing && n ? "on" : ""}" data-jk="${a.k}"><span class="ic">${a.icon}</span><span>${esc(a.label)}</span>${editing ? `<b class="pin">${n || ""}</b>` : n ? `<small class="mini">on bar</small>` : ""}</button>`; }).join("")}</div>
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">${editing ? `<button type="button" class="btn primary" data-jsave>Save buttons</button><button type="button" class="btn ghost" data-jreset>Back to the standard buttons</button>` : `<button type="button" class="btn ghost" data-jcust>Customize the bar</button>`}</div>`;
      box.querySelectorAll("[data-jk]").forEach((b) => b.addEventListener("click", () => {
        const k = b.dataset.jk;
        if (!editing) { closeAll(); setTimeout(() => acts.find((a) => a.k === k).run(), 200); return; }
        if (picks.includes(k)) picks = picks.filter((x) => x !== k); else if (picks.length < 4) picks.push(k); else toast("The bar holds 4: tap one to take it off first");
        draw(box);
      }));
      const c = box.querySelector("[data-jcust]"); if (c) c.addEventListener("click", () => { editing = true; draw(box); });
      const sv = box.querySelector("[data-jsave]"); if (sv) sv.addEventListener("click", () => { barSave(picks.length ? picks : barDefault()); closeAll(); toast("Buttons saved"); jobActionBar(j, d, reload, ctx); });
      const rs = box.querySelector("[data-jreset]"); if (rs) rs.addEventListener("click", () => { picks = barDefault().filter((k) => acts.some((a) => a.k === k)); draw(box); });
    };
    let closeAll = () => {};
    sheet(`Job actions · #${j.job_no}`, `<div data-jabox></div>`, { noSubmit: true, onOpen: (form, close) => { closeAll = close; draw(form.querySelector("[data-jabox]")); } });
  }

  /* ---------- job camera (ServiceM8-style): take several photos, tag them, then Save puts them all on the job ---------- */
  const CAM_TAGS = ["Person", "Septic tank", "Dosing tank", "Pump tank", "Drain field", "Distribution box", "Lid / riser", "Baffle", "Effluent filter", "Pump", "Control panel / alarm", "Well", "Grease trap", "Lift station", "Pipe / line", "Before", "After", "Damage", "Site / property", "Inspection", "Truck / equipment"];
  const camCustomKey = "crmCamTags";
  function camTags() { let extra = []; try { extra = JSON.parse(localStorage.getItem(camCustomKey) || "[]"); } catch {} return [...CAM_TAGS, ...extra.filter((t) => !CAM_TAGS.includes(t))]; }
  function camAddTag(t) { try { const v = JSON.parse(localStorage.getItem(camCustomKey) || "[]"); if (!v.includes(t)) { v.push(t); localStorage.setItem(camCustomKey, JSON.stringify(v.slice(-30))); } } catch {} }

  async function jobCamera(j, reload) {
    const shots = []; // { blob, url, tag }
    let tag = null, stream = null, facing = "environment", saving = false;
    const ov = document.createElement("div"); ov.className = "cam";
    ov.innerHTML = `<div class="ctop"><button type="button" data-cx aria-label="Close camera">${I.x}</button><button type="button" data-ctag aria-label="Tag the next photos">🏷️</button><button type="button" data-cflip aria-label="Switch camera">🔄</button></div>
      <div class="cview"><video playsinline autoplay muted></video><div class="cnone" hidden>Camera isn't available here. <button type="button" class="btn primary" data-cpick>Take or pick photos</button></div><span class="ctagchip" hidden></span><div class="cflash"></div></div>
      <div class="cbot"><button type="button" class="cthumb" data-creview aria-label="Review photos"><img alt=""><b></b></button><button type="button" class="cshut" data-cshut aria-label="Take photo"></button><button type="button" class="csave" data-csave>Save</button></div>`;
    document.body.appendChild(ov); document.body.style.overflow = "hidden";
    const video = ov.querySelector("video"), chip = ov.querySelector(".ctagchip");
    const stop = () => { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; };
    const start = async () => {
      stop();
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("none");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 2560 }, height: { ideal: 1920 } }, audio: false });
        video.srcObject = stream; await video.play().catch(() => {});
        ov.querySelector(".cnone").hidden = true; video.hidden = false;
      } catch { video.hidden = true; ov.querySelector(".cnone").hidden = false; }
    };
    const paint = () => {
      chip.hidden = !tag; chip.textContent = tag || "";
      const th = ov.querySelector(".cthumb"), last = shots[shots.length - 1];
      th.classList.toggle("has", !!last); th.querySelector("img").src = last ? last.url : ""; th.querySelector("b").textContent = shots.length || "";
      ov.querySelector("[data-csave]").textContent = shots.length ? `Save ${shots.length}` : "Save";
    };
    const addBlob = (blob) => { shots.push({ blob, url: URL.createObjectURL(blob), tag }); paint(); };
    const close = () => { stop(); shots.forEach((s) => URL.revokeObjectURL(s.url)); ov.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
    const pickFiles = () => {
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*"; inp.multiple = true; inp.style.display = "none"; document.body.appendChild(inp);
      inp.addEventListener("change", async () => { const fs = [...inp.files]; inp.remove(); for (const f of fs) addBlob(await shrinkPhoto(f)); }); inp.click();
    };
    const tagPicker = (current, onPick) => {
      const box = document.createElement("div"); box.className = "ctagsheet";
      box.innerHTML = `<div class="ctaghead"><b>Tag photos</b><button type="button" data-tx aria-label="Close">${I.x}</button></div>
        <div class="ctaglist"><button type="button" class="${!current ? "on" : ""}" data-t="">No tag</button>${camTags().map((t) => `<button type="button" class="${t === current ? "on" : ""}" data-t="${esc(t)}">${esc(t)}</button>`).join("")}</div>
        <form class="ctagnew"><input class="i" placeholder="New tag" maxlength="40"><button class="btn small primary">Add</button></form>`;
      ov.appendChild(box);
      const done = (v) => { box.remove(); onPick(v); };
      box.querySelector("[data-tx]").addEventListener("click", () => box.remove());
      box.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => done(b.dataset.t || null)));
      box.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); const v = box.querySelector("input").value.trim(); if (!v) return; camAddTag(v); done(v); });
    };
    const review = () => {
      if (!shots.length) return;
      const box = document.createElement("div"); box.className = "ctagsheet creview";
      const draw = () => {
        if (!shots.length) { box.remove(); paint(); return; }
        box.innerHTML = `<div class="ctaghead"><b>${shots.length} photo${shots.length === 1 ? "" : "s"} to save</b><button type="button" data-tx aria-label="Back to camera">${I.x}</button></div>
          <div class="crgrid">${shots.map((s, i) => `<div class="crit"><img src="${s.url}" alt=""><button type="button" class="crtag" data-rt="${i}">🏷️ ${esc(s.tag || "Tag")}</button><button type="button" class="crdel" data-rd="${i}" aria-label="Delete photo">${I.trash}</button></div>`).join("")}</div>
          <div style="display:flex;gap:8px;margin-top:12px"><button type="button" class="btn ghost" data-tx2>Take more</button><button type="button" class="btn primary" data-rsave>Save ${shots.length} to the job</button></div>`;
        box.querySelector("[data-tx]").addEventListener("click", () => { box.remove(); paint(); });
        box.querySelector("[data-tx2]").addEventListener("click", () => { box.remove(); paint(); });
        box.querySelector("[data-rsave]").addEventListener("click", () => { box.remove(); save(); });
        box.querySelectorAll("[data-rd]").forEach((b) => b.addEventListener("click", () => { const [s] = shots.splice(+b.dataset.rd, 1); URL.revokeObjectURL(s.url); draw(); }));
        box.querySelectorAll("[data-rt]").forEach((b) => b.addEventListener("click", () => tagPicker(shots[+b.dataset.rt].tag, (v) => { shots[+b.dataset.rt].tag = v; draw(); })));
      };
      ov.appendChild(box); draw();
    };
    const save = () => {
      if (saving) return; if (!shots.length) return close();
      saving = true;
      const stamp = new Date().toLocaleString("en-US", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(/[\\/:,]/g, "-").replace(/\s+/g, "");
      const items = shots.map((s, i) => {
        const ext = (s.blob.type || "image/jpeg").split("/")[1].replace("jpeg", "jpg");
        const base = (s.tag || "Photo").replace(/[^\w .-]+/g, "").trim() || "Photo";
        return { file: new File([s.blob], `${base} ${j.job_no} ${stamp}-${i + 1}.${ext}`, { type: s.blob.type || "image/jpeg" }), tag: s.tag || "" };
      });
      shots.length = 0; close();
      photoUploads(j, items, reload);
    };
    ov.querySelector("[data-cx]").addEventListener("click", () => {
      if (shots.length && !confirmInline()) return; close();
    });
    // a second tap on ✕ within 3 seconds throws away unsaved photos (no browser dialogs)
    let armed = 0; function confirmInline() { if (Date.now() - armed < 3000) return true; armed = Date.now(); toast(`Tap ✕ again to throw away ${shots.length} unsaved photo${shots.length === 1 ? "" : "s"}`); return false; }
    ov.querySelector("[data-ctag]").addEventListener("click", () => tagPicker(tag, (v) => { tag = v; paint(); }));
    ov.querySelector("[data-cflip]").addEventListener("click", () => { facing = facing === "environment" ? "user" : "environment"; start(); });
    ov.querySelector("[data-cpick]").addEventListener("click", pickFiles);
    ov.querySelector("[data-creview]").addEventListener("click", review);
    ov.querySelector("[data-csave]").addEventListener("click", save);
    ov.querySelector("[data-cshut]").addEventListener("click", () => {
      if (!stream || !video.videoWidth) return pickFiles();
      if (window.SepticGlasses && window.SepticGlasses.owns(stream)) { // Meta glasses: ask them for a full photo, not a copy of the preview
        const sh = ov.querySelector("[data-cshut]"), was = tag; if (sh.disabled) return; sh.disabled = true;
        window.SepticGlasses.photo(stream).then(async (b) => { const f = await shrinkPhoto(b); if (!ov.isConnected) return; const t = tag; tag = was; addBlob(f); tag = t; paint(); }).catch((e) => toast(e.message)).finally(() => { sh.disabled = false; });
        return;
      }
      const k = Math.min(1, PHOTO_MAX / Math.max(video.videoWidth, video.videoHeight));
      const c = document.createElement("canvas"); c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k);
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      const fl = ov.querySelector(".cflash"); fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go");
      c.toBlob((b) => b && addBlob(b), "image/jpeg", 0.82);
    });
    paint(); start();
  }

  const PHOTO_MAX = 1920; // long side, px: sharp enough for tank lids and filters, small enough for a weak cell signal
  async function shrinkPhoto(f) {
    try {
      if (!/^image\/(jpeg|png|webp|heic|heif)/i.test(f.type || "")) return f;
      const bm = await createImageBitmap(f, { imageOrientation: "from-image" });
      const k = Math.min(1, PHOTO_MAX / Math.max(bm.width, bm.height));
      if (k === 1 && f.size < 900000 && /jpeg/i.test(f.type)) { bm.close && bm.close(); return f; }
      const c = document.createElement("canvas"); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k);
      c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height); bm.close && bm.close();
      const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
      return b && b.size < f.size ? b : f;
    } catch { return f; }
  }

  // Background photo upload: one photo per request with retries, a small progress pill, and the job's diary refreshed when done.
  const UPQ = []; let upBusy = false;
  function photoUploads(j, items, reload) {
    items.forEach((it) => UPQ.push({ ...it, j, reload, tries: 0 }));
    upPill(); if (!upBusy) upRun();
  }
  function upPill(msg, bad) {
    let p = document.querySelector(".uppill");
    if (!UPQ.length && !msg) { if (p) p.remove(); return; }
    if (!p) { p = document.createElement("div"); p.className = "uppill"; document.body.appendChild(p); }
    p.classList.toggle("bad", !!bad);
    p.innerHTML = msg || `<span class="spin"></span> Uploading ${UPQ.length} photo${UPQ.length === 1 ? "" : "s"}…`;
  }
  async function upRun() {
    upBusy = true; let done = 0; const jobs = new Map();
    while (UPQ.length) {
      const it = UPQ[0];
      const fd = new FormData(); fd.append("file", it.file); fd.append("tag", it.tag);
      try { await api(`/jobs/${it.j.id}/files`, { method: "POST", raw: fd }); UPQ.shift(); done++; jobs.set(it.j.id, it); upPill(); }
      catch (e) {
        it.tries++;
        if (it.tries >= 4) {
          upBusy = false;
          upPill(`⚠️ ${UPQ.length} photo${UPQ.length === 1 ? "" : "s"} didn't upload (${esc(e.message)}). <button type="button" data-upretry>Try again</button>`, true);
          const b = document.querySelector("[data-upretry]"); if (b) b.addEventListener("click", () => { UPQ.forEach((x) => (x.tries = 0)); upPill(); upRun(); });
          return;
        }
        upPill(`<span class="spin"></span> Weak signal, retrying… ${UPQ.length} photo${UPQ.length === 1 ? "" : "s"} left`);
        await new Promise((r) => setTimeout(r, 2500 * it.tries));
      }
    }
    upBusy = false; upPill();
    if (done) toast(`${done} photo${done === 1 ? "" : "s"} saved to the diary`);
    for (const it of jobs.values()) if (location.hash === `#/job/${it.j.id}`) { it.reload(); break; }
  }
  window.addEventListener("beforeunload", (e) => { if (UPQ.length) { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- completed work (the invoice's "Work done"), with AI help ---------- */
  function wdView(j) {
    return `${j.work_done ? `<div class="wdtext">${esc(j.work_done)}</div>` : `<div class="none">Not written yet. Once the work is finished, write what was done; it prints on the invoice.</div>`}
      <div class="wdbtns"><button type="button" class="btn small ghost" data-wdedit>${I.edit} ${j.work_done ? "Edit" : "Write it"}</button><button type="button" class="btn small primary" data-wdai>✨ Help me write</button></div>`;
  }
  function wireWorkDone(j, reload, startEdit) {
    const box = $app.querySelector("[data-wdbox]"); if (!box) return;
    const view = () => { box.innerHTML = wdView(j); box.querySelector("[data-wdedit]").addEventListener("click", () => edit(false)); box.querySelector("[data-wdai]").addEventListener("click", () => edit(true)); };
    const edit = (ai) => {
      box.innerHTML = `<label class="f" style="margin-top:0">What did you do? <span class="mini" style="font-weight:400">A few words is fine; the AI fills in the rest from the job.</span></label>
        <input class="i" data-wdhint placeholder="e.g. pumped 1000 gal tank, cleaned filter, lid cracked, replaced it" maxlength="400">
        <label class="f">Completed work (prints on the invoice)</label>
        <textarea class="i" data-wdtext rows="8" placeholder="We pumped the septic tank…">${esc(j.work_done || "")}</textarea>
        <div class="wdbtns"><button type="button" class="btn small primary" data-wdgo>✨ Help me write</button><span style="flex:1"></span>
          <button type="button" class="btn small ghost" data-wdcancel>Cancel</button><button type="button" class="btn small dark" data-wdsave>Save</button></div>`;
      const ta = box.querySelector("[data-wdtext]"), hint = box.querySelector("[data-wdhint]"), go = box.querySelector("[data-wdgo]");
      go.addEventListener("click", async () => {
        go.disabled = true; const was = go.textContent; go.textContent = "✨ Writing…";
        try {
          const r = await api(`/jobs/${j.id}/work-done/draft`, { method: "POST", body: { hint: hint.value.trim(), current: ta.value.trim() } });
          ta.value = r.draft || ta.value; ta.focus(); toast("Check it over and fix anything, then Save", 3500);
        } catch (e) { toast(e.message); }
        go.disabled = false; go.textContent = was;
      });
      box.querySelector("[data-wdcancel]").addEventListener("click", view);
      box.querySelector("[data-wdsave]").addEventListener("click", async (e) => {
        e.target.disabled = true;
        try { const r = await api(`/jobs/${j.id}/work-done`, { method: "PUT", body: { work_done: ta.value } }); j.work_done = r.work_done; toast("Saved for the invoice"); reload(); }
        catch (err) { toast(err.message); e.target.disabled = false; }
      });
      (ai ? hint : ta).focus();
    };
    view();
    if (startEdit) { $app.querySelector("[data-wdcard]").scrollIntoView({ behavior: "smooth", block: "center" }); edit(true); }
  }

  /* ---------- after checking in: remind them to take site photos ---------- */
  function photoNudge(jobId) {
    if (!jobId) return;
    const open = async () => {
      if (location.hash !== `#/job/${jobId}`) { location.hash = `#/job/${jobId}`; await new Promise((r) => setTimeout(r, 1500)); }
      const b = document.querySelector('[data-ja="camera"]'); if (b) b.click();
      else { const more = document.querySelector("[data-jamore]"); if (more) { more.click(); setTimeout(() => { const c = document.querySelector('[data-jk="camera"]'); if (c) c.click(); }, 400); } }
    };
    sheet("📷 Take site photos", `<p style="margin-top:0">You're checked in. Before you start, take photos of the site: the tank lids, where you'll be working, and anything already broken or damaged.</p>
      <p class="mini" style="margin-bottom:0">Then take more during the work and when you're done.${S.meta && S.meta.photo_reminder_min > 0 && S.meta.sms_enabled ? ` If there are no photos in ${S.meta.photo_reminder_min} minutes, you'll get a text reminder.` : ""}</p>`, {
      submitLabel: "Open camera", submit: async () => { setTimeout(open, 50); },
    });
  }
  window.addEventListener("crm:checkin", (e) => setTimeout(() => photoNudge(e.detail && e.detail.job_id), 700));

  /* ---------- document scanner → one PDF on the job ---------- */
  function scanToJob(j, reload) {
    if (!window.DocScanner) return toast("The scanner didn't load. Close the CRM and open it again.");
    window.DocScanner.open({ title: `Job #${j.job_no}`, onDone: async (pages) => {
      try {
        await loadScript("/crm/vendor/pdf-lib.min.js");
        const { PDFDocument } = window.PDFLib, pdf = await PDFDocument.create();
        for (const p of pages) {
          const bytes = new Uint8Array(await p.blob.arrayBuffer());
          const img = p.blob.type === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
          const W = 612, H = Math.round((612 * p.h) / p.w); // letter width, height from the page's own shape
          pdf.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
        }
        pdf.setTitle(`Scan, job #${j.job_no}`); pdf.setProducer("Septic Specialists CRM");
        const stamp = new Date().toLocaleString("en-US", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(/[\/:,]/g, "-").replace(/\s+/g, "");
        const file = new File([await pdf.save()], `Scan ${j.job_no} ${stamp} (${pages.length} page${pages.length === 1 ? "" : "s"}).pdf`, { type: "application/pdf" });
        photoUploads(j, [{ file, tag: "Document" }], reload);
      } catch (e) { toast("Couldn't make the PDF: " + e.message); }
    } });
  }

  /* ---------- navigate to a job, then offer check-in on arrival ---------- */
  const NAV_KEY = "crmNav", NAV_APP = "crmNavApp", ARRIVE_M = 250;
  const isApple = () => /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && "ontouchend" in document;
  const navGet = () => { try { const n = JSON.parse(localStorage.getItem(NAV_KEY) || "null"); return n && Date.now() - n.at < 10 * 3600e3 ? n : null; } catch { return null; } };
  const navSet = (n) => { try { n ? localStorage.setItem(NAV_KEY, JSON.stringify(n)) : localStorage.removeItem(NAV_KEY); } catch {} };
  function navUrl(app, v) {
    const ll = v.lat && v.lng ? `${v.lat},${v.lng}` : "", a = encodeURIComponent(v.site_address || "");
    if (app === "apple") return `https://maps.apple.com/?daddr=${ll || a}&dirflg=d`;
    if (app === "waze") return ll ? `https://waze.com/ul?ll=${ll}&navigate=yes` : `https://waze.com/ul?q=${a}&navigate=yes`;
    return `https://www.google.com/maps/dir/?api=1&destination=${ll || a}&travelmode=driving`;
  }
  function navigateTo(v, app) {
    let saved = null; try { saved = localStorage.getItem(NAV_APP); } catch {}
    app = app || saved;
    if (!app) {
      const apps = [...(isApple() ? [["apple", "Apple Maps"]] : []), ["google", "Google Maps"], ["waze", "Waze"]];
      sheet("Navigate with", `<div class="navpick">${apps.map(([k, l]) => `<button type="button" class="btn ghost big" data-napp="${k}">${l}</button>`).join("")}</div>
        <label class="chk" style="margin-top:12px"><input type="checkbox" data-nrem checked> Always use this one</label>`, {
        onOpen: (form, close) => form.querySelectorAll("[data-napp]").forEach((b) => b.addEventListener("click", () => {
          if (form.querySelector("[data-nrem]").checked) { try { localStorage.setItem(NAV_APP, b.dataset.napp); } catch {} }
          close(); navigateTo(v, b.dataset.napp);
        })),
      });
      return;
    }
    if (v.id && !v.checked_in_at) navSet({ visit_id: v.id, job_id: v.job_id, job_no: v.job_no, customer: v.customer || "", site_address: v.site_address || "", lat: v.lat || null, lng: v.lng || null, at: Date.now(), snooze: 0 });
    window.open(navUrl(app, v), "_blank", "noopener");
    if (v.id && !v.checked_in_at) setTimeout(arrivalCheck, 4000);
  }
  // Tap a job on your schedule: open it, navigate there, or check in.
  function visitChoice(v) {
    const when = v.start_at ? `${hm(v.start_at)}–${hm(v.end_at)}` : "";
    const done = v.checked_out_at, onsite = v.checked_in_at && !done;
    sheet(`#${v.job_no} ${v.customer || ""}`, `<p style="margin-top:0">${esc(v.site_address || "No address on the job")}${when ? `<br><span class="mini">${esc(when)}</span>` : ""}</p>
      <div class="navpick">
        <a class="btn dark big" href="#/job/${v.job_id}" data-vopen>${I.file} Open job</a>
        ${v.site_address ? `<button type="button" class="btn primary big" data-vnav>🧭 Navigate</button>` : ""}
        ${!done && !onsite ? `<button type="button" class="btn ghost big" data-vin>📍 I'm here: check in</button>` : ""}
        ${onsite ? `<button type="button" class="btn ghost big" data-vout>Check out</button>` : ""}
      </div>${v.site_address ? `<button type="button" class="linkbtn mini" data-vapp style="margin-top:10px">Change maps app</button>` : ""}`, {
      onOpen: (form, close) => {
        const on = (sel, fn) => { const b = form.querySelector(sel); if (b) b.addEventListener("click", fn); };
        on("[data-vopen]", () => close());
        on("[data-vnav]", () => { close(); navigateTo(v); });
        on("[data-vapp]", () => { try { localStorage.removeItem(NAV_APP); } catch {} close(); navigateTo(v); });
        on("[data-vin]", async () => { try { await api(`/visits/${v.id}/checkin`, { method: "POST" }); navSet(null); close(); toast("Checked in"); location.hash = `#/job/${v.job_id}`; } catch (e) { toast(e.message); } });
        on("[data-vout]", async () => { try { await api(`/visits/${v.id}/checkout`, { method: "POST" }); close(); toast("Checked out"); route(); } catch (e) { toast(e.message); } });
      },
    });
  }
  const meters = (a, b) => { const R = 6371000, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  let arrivalOpen = false, arrivalTimer = 0;
  function arrivalCheck() {
    const n = navGet(); clearTimeout(arrivalTimer);
    if (!n || !S.me || arrivalOpen || document.hidden) return;
    if (n.snooze && Date.now() < n.snooze) { arrivalTimer = setTimeout(arrivalCheck, n.snooze - Date.now() + 500); return; }
    const again = () => { arrivalTimer = setTimeout(arrivalCheck, 30000); };
    if (n.lat && n.lng && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((pos) => {
        const d = meters({ lat: pos.coords.latitude, lng: pos.coords.longitude }, { lat: +n.lat, lng: +n.lng });
        if (d <= ARRIVE_M + Math.min(150, pos.coords.accuracy || 0)) arrivePrompt(n, true); else again();
      }, () => { if (Date.now() - n.at > 3 * 60e3) arrivePrompt(n, false); else again(); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 });
    } else if (Date.now() - n.at > 3 * 60e3) arrivePrompt(n, false); else again();
  }
  function arrivePrompt(n, near) {
    if (arrivalOpen) return; arrivalOpen = true;
    sheet(near ? "You're at the job" : "Did you make it to the job?", `<p style="margin-top:0"><b>#${esc(n.job_no)} ${esc(n.customer)}</b><br>${esc(n.site_address)}</p><p class="mini" style="margin-bottom:0">Check in so the office knows you're on site.</p>`, {
      submitLabel: "Check in", extraFoot: `<button type="button" class="btn ghost" data-asnooze>Not yet</button><button type="button" class="btn ghost" data-astop>Stop asking</button>`,
      onOpen: (form, close) => {
        form.querySelector("[data-asnooze]").addEventListener("click", () => { navSet({ ...n, snooze: Date.now() + 5 * 60e3 }); arrivalOpen = false; close(); arrivalCheck(); });
        form.querySelector("[data-astop]").addEventListener("click", () => { navSet(null); arrivalOpen = false; close(); });
        const cancel = form.querySelector(".foot [data-close]"); if (cancel) cancel.remove();
        const obs = new MutationObserver(() => { if (!document.body.contains(form)) { arrivalOpen = false; obs.disconnect(); } }); obs.observe(document.body, { childList: true, subtree: true });
      },
      submit: async () => {
        try { await api(`/visits/${n.visit_id}/checkin`, { method: "POST" }); }
        catch (e) { if (!/already/i.test(e.message)) throw e; }
        navSet(null); arrivalOpen = false; toast("Checked in"); location.hash = `#/job/${n.job_id}`;
      },
    });
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(arrivalCheck, 800); });
  window.addEventListener("focus", () => setTimeout(arrivalCheck, 800));

  function noteSheet(j, reload) {
    sheet(`Note · job #${j.job_no}`, `<textarea class="i" name="body" rows="6" placeholder="What happened, what you found, anything the office should know" required></textarea>`, {
      submitLabel: "Add note", onOpen: (f) => setTimeout(() => f.querySelector("[name=body]").focus(), 250),
      submit: async (f) => { await api(`/jobs/${j.id}/notes`, { method: "POST", body: { body: f.body } }); toast("Note added"); reload(); },
    });
  }

  // Client sign-off: the customer signs on the screen; it's saved to the job as a picture with their name, the date and what they signed for.
  function signoffSheet(j, reload) {
    sheet(`Client sign-off · job #${j.job_no}`, `
      <label class="f" style="margin-top:0">What they're signing for</label><input class="i" name="what" value="The work was completed and the site left clean." maxlength="200">
      <label class="f">Customer's name</label><input class="i" name="name" required maxlength="80" autocomplete="off">
      <label class="f">Signature</label><div class="sigwrap"><canvas data-sig></canvas><button type="button" class="btn small ghost" data-sigclear>Clear</button></div>
      <p class="mini">The customer signs with a finger. It's saved to the job's photos and diary.</p>`, {
      submitLabel: "Save sign-off",
      onOpen: (form) => {
        const cv = form.querySelector("[data-sig]"), ctx = cv.getContext("2d");
        const size = () => { const r = cv.getBoundingClientRect(); cv.width = r.width * 2; cv.height = r.height * 2; ctx.scale(2, 2); ctx.lineWidth = 2.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111"; };
        setTimeout(size, 50); let drawing = false, any = false;
        const pt = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
        cv.addEventListener("pointerdown", (e) => { drawing = true; any = true; cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pt(e)); e.preventDefault(); });
        cv.addEventListener("pointermove", (e) => { if (!drawing) return; ctx.lineTo(...pt(e)); ctx.stroke(); e.preventDefault(); });
        cv.addEventListener("pointerup", () => { drawing = false; });
        form.querySelector("[data-sigclear]").addEventListener("click", () => { ctx.clearRect(0, 0, cv.width, cv.height); any = false; });
        form._sig = () => (any ? cv : null);
      },
      submit: async (f, form) => {
        const sig = form._sig && form._sig(); if (!sig) throw new Error("Have the customer sign first.");
        const W = 1200, H = 600, out = document.createElement("canvas"); out.width = W; out.height = H; const c = out.getContext("2d");
        c.fillStyle = "#fff"; c.fillRect(0, 0, W, H); c.fillStyle = "#1F3D0C"; c.font = "bold 36px sans-serif"; c.fillText(`Client sign-off · Job #${j.job_no}`, 40, 64);
        c.fillStyle = "#333"; c.font = "26px sans-serif"; c.fillText(String(f.what || "").slice(0, 90), 40, 112);
        c.drawImage(sig, 40, 140, W - 80, 330); c.strokeStyle = "#999"; c.beginPath(); c.moveTo(40, 480); c.lineTo(W - 40, 480); c.stroke();
        c.fillStyle = "#111"; c.font = "28px sans-serif"; c.fillText(`${f.name} · ${new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}`, 40, 530);
        c.fillStyle = "#666"; c.font = "22px sans-serif"; c.fillText(`Witnessed by ${(S.me && S.me.name) || ""} · ${j.site_address || ""}`.slice(0, 100), 40, 568);
        const blob = await new Promise((r) => out.toBlob(r, "image/png"));
        const fd = new FormData(); fd.append("file", new File([blob], `Client sign-off ${String(f.name).replace(/[^\w .-]/g, "")}.png`, { type: "image/png" }));
        await api(`/jobs/${j.id}/files`, { method: "POST", raw: fd });
        await api(`/jobs/${j.id}/notes`, { method: "POST", body: { body: `Client sign-off: ${f.name} signed — "${f.what}"` } });
        toast("Sign-off saved"); reload();
      },
    });
  }

  /* ---------- as-built site plan: the permit site plan redrawn as installed (installers, techs and the office) ---------- */
  async function asBuiltPopup(j, done) {
    const r = await api(`/jobs/${j.id}/asbuilt`);
    const copy = (x) => JSON.parse(JSON.stringify(x));
    const startPlan = (pc) => { const p0 = r.permit_plan ? copy(r.permit_plan) : defaultPlan(pc); p0.title = "AS-BUILT SITE PLAN"; return p0; };
    let parcel = r.parcel, plan = r.asbuilt ? r.asbuilt : parcel ? startPlan(parcel) : null;
    const asOf = () => mdY(today());
    sheet(`As-built site plan · job #${j.job_no}`, `
      <div class="note-info" style="margin-top:0">${r.asbuilt ? `Last saved ${esc(when(r.asbuilt_at))}${r.asbuilt_by ? " by " + esc(r.asbuilt_by) : ""}. Change anything that's different and save again; each save keeps a dated PDF.`
        : r.permit_plan ? "This starts from the permit site plan. Move each item to where it was really installed (drag it, or type the measured distances), add anything new, and save."
        : "There's no permit site plan on this job. Look the property up, then draw what was installed."}</div>
      ${r.asbuilt && r.permit_plan ? `<button type="button" class="btn small ghost" data-abrestart style="margin-bottom:8px">Start over from the permit site plan</button>` : ""}
      <div class="propbox"><div class="propin">
        <div class="lookrow ${parcel ? "hidden" : ""}" data-ablook><input class="i" data-paddr value="${esc((parcel && parcel.address) || j.site_address || "")}" placeholder="Property address, e.g. 1234 Main St, Jacksonville FL 32207">
          <button type="button" class="btn small dark" data-plook>${I.search} Look up</button></div>
        <div data-pinfo></div><div data-plan></div></div></div>
      <p class="mini" style="margin-top:8px">Saving puts a PDF of the as-built on this job${j.permit_id ? " and on the permit (As-Built Site Plan)" : ""}.</p>`, {
      wide: true, submitLabel: "Save as-built",
      onOpen: (form) => {
        const ctl = {
          get: () => ({ parcel, plan }),
          set: (np, nplan) => { parcel = np; plan = nplan; },
          date: asOf, asbuilt: true, auto: false, isNew: false, onParcel: () => {},
          startPlan,
          lookup: async (addr) => { const x = await api(`/jobs/${j.id}/asbuilt/lookup`, { method: "POST", body: { address: addr } }); r.permit_plan = x.permit_plan; form.querySelector("[data-ablook]").classList.add("hidden"); return x.parcel; },
        };
        propertyUi(form, ctl);
        const rs = form.querySelector("[data-abrestart]");
        if (rs) rs.addEventListener("click", () => {
          if (!confirm("Throw away the saved as-built changes and start again from the permit site plan?")) return;
          plan = startPlan(parcel); form.querySelector("[data-plan]").innerHTML = ""; propertyUi(form, ctl); rs.remove();
        });
      },
      submit: async () => {
        if (!parcel) throw new Error("Look the property up first.");
        const p2 = plan || startPlan(parcel); p2.title = "AS-BUILT SITE PLAN";
        const { PDFLib } = await pdfLibs();
        const doc = await PDFLib.PDFDocument.create(); doc.setTitle("As-built site plan " + ((parcel.parcel && parcel.parcel.site_address) || ""));
        await window.SitePlan.toPdf(PDFLib, doc, window.SitePlan.layout(parcel, p2, agentInfo(), asOf()));
        const fd = new FormData();
        fd.append("plan", JSON.stringify(p2));
        fd.append("file", new Blob([await doc.save()], { type: "application/pdf" }), "as-built.pdf");
        const res = await api(`/jobs/${j.id}/asbuilt`, { method: "POST", raw: fd });
        toast(res.permit_doc ? "As-built saved to the job and the permit" : "As-built saved to the job"); done();
      },
    });
  }

  /* ---------- materials pop-up (Inventory job list, tied to this job) ---------- */
  async function materialsPopup(j, d, done) {
    if (!j.sm8_uuid) return toast("This job isn't in ServiceM8 yet, so Inventory can't attach a list to it.", 5000);
    const [it, tp] = await Promise.all([apiI("/items"), apiI("/templates").catch(() => ({ templates: [] }))]);
    const items = it.items, templates = tp.templates || [];
    const open = (d.materials.lists || []).find((l) => l.status === "Open" || l.status === "Short") || null;
    const cur = open ? await apiI(`/lists/${open.id}`) : null;
    const lines = new Map(); // item_id -> qty
    if (cur) cur.lines.forEach((l) => lines.set(l.item_id, Number(l.qty)));
    const itemOf = (id) => items.find((x) => x.id === id) || (cur && cur.lines.find((l) => l.item_id === id) && { id, name: cur.lines.find((l) => l.item_id === id).name, unit: "", qty: 0 });
    const linesHtml = () => lines.size ? [...lines].map(([id, q]) => { const x = itemOf(id) || { name: "Item " + id, unit: "" }; const short = Number(x.qty) < q;
      return `<div class="mline"><div class="bd"><b>${esc(x.name)}</b><div class="mini ${short ? "overdue" : ""}">${esc(n0(x.qty))} ${esc(x.unit || "")} on hand${x.location_name ? " · " + esc(x.location_name) : ""}${x.bin ? " · " + esc(x.bin) : ""}${short ? " · not enough" : ""}</div></div>
        <input class="i q" inputmode="decimal" data-q="${id}" value="${esc(n0(q))}"><span class="mini">${esc(x.unit || "")}</span><button type="button" class="iconbtn" data-rm="${id}" aria-label="Remove">${I.trash}</button></div>`; }).join("")
      : `<div class="none">No materials on this list yet. Search above or use a template.</div>`;
    sheet(`${open ? "Material list" : "Add materials"} · job #${j.job_no}`, `
      ${templates.length ? `<label class="f" style="margin-top:0">Templates</label><div>${templates.map((t) => `<button type="button" class="chip" data-t="${t.id}" style="margin:0 6px 6px 0">${I.plus.replace("<svg", '<svg width="14" height="14"')} ${esc(t.name)}</button>`).join("")}</div>` : ""}
      <label class="f">Add an item</label><div class="search"><span>${I.search}</span><input class="i" data-iq placeholder="Search inventory" autocomplete="off"></div><div data-ires style="margin-top:6px"></div>
      <label class="f">On this list</label><div data-lines>${linesHtml()}</div>
      <div class="grid2"><div><label class="f">List name</label><input class="i" name="title" value="${esc(cur ? cur.list.title || "" : "")}" placeholder="e.g. Drainfield install"></div><div></div></div>
      <label class="f">Notes for the crew</label><textarea class="i" name="notes">${esc(cur ? cur.list.notes || "" : "")}</textarea>
      <p class="mini" style="margin-top:8px">Installers pick from this list in Inventory and the pulls show on this job. <a href="/inventory/#/lists" target="_blank" rel="noopener">Open Inventory</a></p>`, {
      wide: true, submitLabel: "Save & back to job",
      onOpen: (form) => {
        const box = form.querySelector("[data-lines]");
        const redraw = () => { box.innerHTML = linesHtml(); wire(); };
        const wire = () => {
          box.querySelectorAll("[data-q]").forEach((x) => x.addEventListener("input", () => { const n = Number(x.value); if (n > 0) lines.set(+x.dataset.q, n); }));
          box.querySelectorAll("[data-rm]").forEach((x) => x.addEventListener("click", () => { lines.delete(+x.dataset.rm); redraw(); }));
        };
        wire();
        form.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => {
          const t = templates.find((x) => x.id === +b.dataset.t);
          t.lines.forEach((l) => lines.set(l.item_id, (lines.get(l.item_id) || 0) + Number(l.qty)));
          redraw(); toast(`Added ${t.name}`);
        }));
        const q = form.querySelector("[data-iq]"), res = form.querySelector("[data-ires]");
        q.addEventListener("input", () => {
          const t = q.value.trim().toLowerCase();
          if (t.length < 2) { res.innerHTML = ""; return; }
          const hits = items.filter((x) => [x.name, x.category, ...(x.codes || [])].some((v) => String(v || "").toLowerCase().includes(t))).slice(0, 10);
          res.innerHTML = hits.map((x) => `<button type="button" class="chip" data-add="${x.id}" style="margin:0 6px 6px 0">${esc(x.name)} <b>${esc(n0(x.qty))}</b></button>`).join("") || `<span class="mini">Nothing in inventory matches.</span>`;
          res.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => {
            const id = +b.dataset.add; lines.set(id, (lines.get(id) || 0) + 1); redraw(); q.value = ""; res.innerHTML = "";
            const inp = box.querySelector(`[data-q="${id}"]`); if (inp) { inp.focus(); inp.select(); }
          }));
        });
      },
      submit: async (f) => {
        const body = { title: f.title, notes: f.notes, lines: [...lines].map(([item_id, qty]) => ({ item_id, qty })) };
        if (!body.lines.length) throw new Error("Add at least one item.");
        if (open) await apiI(`/lists/${open.id}`, { method: "PATCH", body });
        else await apiI("/lists", { method: "POST", body: { ...body, job_uuid: j.sm8_uuid } });
        toast("Material list saved");
        done();
      },
    });
  }
  const n0 = (v) => (v === null || v === undefined || v === "" ? "" : String(Math.round(Number(v) * 1000) / 1000));

  /* ---------- invoice card on the job page ---------- */
  const taxName = (id) => { const t = byId(S.meta.tax_rates, id); return t ? `${t.rate}%` : "—"; };
  function invoiceCard(j, b) {
    const t = b.totals, JC = S.jobCan || {}, bill = JC.billing !== false, pay = JC.payments !== false;
    const state = j.paid ? `<span class="pill st-completed">Paid</span>` : j.invoice_sent ? `<span class="pill st-work-order">Invoiced ${esc(j.invoice_date || "")}</span>` : j.quote_sent ? `<span class="pill st-quote">Estimate sent</span>` : "";
    const appr = j.approved_at ? `<div class="apprline">✓ Estimate approved and signed by <b>${esc(j.approved_name)}</b> on ${esc(new Date(String(j.approved_at).replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))}${j.approved_total !== null && Math.abs(j.approved_total - t.total) > 0.005 ? ` (was ${money(j.approved_total)}, now ${money(t.total)})` : ""}</div>` : "";
    return `<div class="card inv"><h3>Estimate & invoice ${state}<span class="act" style="display:flex;gap:6px">${bill ? `<button class="btn small ghost" data-item-add>${I.plus} Line</button>` : ""}</span></h3>${appr}
      ${b.items.length ? `<table class="t lines"><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Tax</th><th class="n">Amount</th></tr>
        ${b.items.map((i) => `<tr data-item="${i.id}" class="click"><td>${esc(i.name)}${bill ? lineMargin(i, b) : ""}</td><td class="n">${+Number(i.qty).toFixed(3)}</td><td class="n">${money(i.price)}</td><td class="n">${i.tax_rate ? esc(i.tax_rate) + "%" : "—"}</td><td class="n">${money(i.qty * i.price)}</td></tr>`).join("")}</table>`
        : `<div class="none">${t.total ? `No line items (total from ServiceM8: ${money(t.total)}).` : "No line items yet. Add them from your materials or type your own."}</div>${bill ? `<div class="tplrow"><button type="button" class="btn small primary" data-autoquote>✨ Auto quote</button><button type="button" class="btn small ghost" data-fromtpl>${I.file} Add from template</button><button type="button" class="btn small ghost" data-item-add>${I.plus} Add a line</button></div>` : ""}`}
      <table class="t tots"><tr><td>Subtotal</td><td class="n">${money(t.subtotal)}</td></tr>${t.tax ? `<tr><td>Tax</td><td class="n">${money(t.tax)}</td></tr>` : ""}
        <tr class="big"><td>Total</td><td class="n">${money(t.total)}</td></tr>
        <tr class="dep" ${!bill && !t.deposit ? "hidden" : ""}><td>${bill ? `<label class="depsw" title="Ask the customer for a deposit when they approve"><input type="checkbox" data-depsw ${t.deposit ? "checked" : ""}><span>Deposit</span></label>` : "Deposit"}
          ${t.deposit ? `<button type="button" class="linkbtn" ${bill ? "data-deposit" : "disabled"}>${t.deposit_label ? esc(t.deposit_label) + (t.deposit_default ? ", default" : "") : "set amount"}</button> ${t.deposit_due < 0.005 ? `<span class="pill st-completed">Paid</span>` : `<span class="pill st-quote">${money(t.deposit_due)} due</span>`}`
            : `<span class="mini">${j.deposit_type === "none" ? "off for this job" : j.cust_no_deposit ? "off for this customer" : !S.meta.default_deposit_pct ? "off" : j.status === "Quote" || j.approved_at ? "none" : "only on estimates"}</span>`}</td>
          <td class="n">${t.deposit ? money(t.deposit) : ""}</td></tr>
        ${b.payments.map((p) => `<tr ${pay ? `data-pay="${p.id}" class="click"` : ""}><td class="mini">Paid ${esc(p.paid_at)} · ${esc(p.method || "")}${p.online ? " · <b>online</b>" : ""}${p.note ? " · " + esc(p.note) : ""}${qboOn() ? (p.qbo_id ? ` <span title="In QuickBooks" style="color:var(--forest-2)">✓ QB</span>` : p.qbo_error ? ` <span title="${esc(p.qbo_error)}" style="color:#B4382B">⚠ QB</span>` : "") : ""}</td><td class="n">−${money(p.amount)}</td></tr>`).join("")}
        ${b.payments.length ? `<tr class="big ${t.balance > 0.005 ? "owe" : ""}"><td>Balance due</td><td class="n">${money(Math.max(0, t.balance))}</td></tr>` : ""}</table>
      ${bill ? marginBox(b) : ""}
      <div class="invbtns">
        ${bill ? `<button class="btn small ghost" data-send="quote">Email estimate</button>
        <button class="btn small primary" data-send="invoice">Email invoice</button>
        <button class="btn small ghost" data-textdoc="quote">Text estimate</button>
        <button class="btn small ghost" data-textdoc="invoice">Text invoice</button>` : ""}
        ${pay && S.meta.stripe_enabled && t.balance >= 0.5 ? `<button class="btn small primary" data-paylink>${t.deposit_due >= 0.5 ? "Take deposit" : "Card / bank payment"}</button>` : ""}
        ${pay ? `<button class="btn small ghost" data-pay-add>Record payment</button>` : ""}
        ${bill && b.items.length ? `<button type="button" class="btn small ghost" data-autoquote>✨ Auto quote</button>` : ""}
        ${bill && b.items.some((i) => i.kind !== "labor") ? `<button type="button" class="btn small ghost" data-savetpl>Save as template</button>` : ""}
        ${bill ? `<a class="btn small ghost" target="_blank" rel="noopener" href="/api/crm/jobs/${j.id}/doc?type=${j.status === "Quote" ? "quote" : "invoice"}">View / print</a>
        <a class="btn small ghost" target="_blank" rel="noopener" href="/api/crm/jobs/${j.id}/doc.pdf?type=${j.status === "Quote" ? "quote" : "invoice"}">PDF</a>` : ""}
      </div>${qboOn() && j.status !== "Quote" ? qboLine(b.qbo, t) : ""}</div>`;
  }
  /* ---------- margin, markup and crew labor (never on what the customer sees) ---------- */
  const PR = window.CrmPricing;
  const mPct = (v) => (v === null || v === undefined ? "—" : `${(+v).toFixed(1).replace(/\.0$/, "")}%`);
  const numIn = (v) => { const t = String(v ?? "").replace(/[$,%\s]/g, ""); return t === "" || !isFinite(t) ? null : +t; };
  function lineMargin(i, b) {
    if (PR.missing(i)) return `<div class="lm need">No cost entered</div>`;
    if (!PR.hasCost(i)) return "";
    const m = PR.marginOf(i.price, i.no_cost ? 0 : i.cost), own = i.price_mode === "margin" ? " · own margin" : i.price_mode === "manual" ? " · your price" : "";
    return `<div class="lm ${m !== null && m < 0 ? "need" : ""}">Cost ${money(i.no_cost ? 0 : i.cost)} · ${mPct(m)} margin${own}</div>`;
  }
  function numbersHtml(s) {
    return `<div class="mgrid"><div><b>${mPct(s.margin)}</b><span>Gross margin</span></div><div><b>${money(s.profit)}</b><span>Gross profit</span></div><div><b>${money(s.cost)}</b><span>Cost${s.labor ? ` (labor ${money(s.labor)})` : ""}</span></div><div><b>${mPct(s.markup)}</b><span>Markup</span></div></div>`;
  }
  const missNote = (n) => (n ? `<div class="mneed">${n} line${n === 1 ? " has" : "s have"} no cost, so the real margin is lower than this. Tap the line to add it.</div>` : "");
  function marginBox(b) {
    if (!b.pricing) return "";
    const s = PR.summary(b.items, b.pricing), p = b.pricing;
    return `<div class="mbox"><div class="mhead"><b>Your margin</b><span class="mini">Only the office sees this</span><button type="button" class="btn small ${p.target === null ? "primary" : "ghost"}" data-margin>${p.target === null && !p.labor.length ? "Set margin & labor" : "Change"}</button></div>
      ${b.items.length ? numbersHtml(s) + missNote(s.missing.length) : `<div class="mini">Add lines, then set your margin and crew days.</div>`}
      ${p.target !== null || p.labor.length ? `<div class="mini mset">${[p.target !== null ? `Target ${mPct(p.target)}` : "", ...p.labor.map((l) => `${l.crew} man crew, ${l.days} day${l.days === 1 ? "" : "s"} at ${money(l.rate)}`), p.labor.length ? (p.labor_mode === "spread" ? "labor spread into the lines" : "labor on its own line") : ""].filter(Boolean).map(esc).join(" · ")}</div>` : ""}</div>`;
  }
  // Margin % and markup % boxes that keep each other in step.
  function linkPct(mg, mk, onChange) {
    const f1 = (v) => (v === null ? "" : String(+(+v).toFixed(2)));
    mg.addEventListener("input", () => { mk.value = f1(PR.toMarkup(numIn(mg.value))); onChange(); });
    mk.addEventListener("input", () => { mg.value = f1(PR.toMargin(numIn(mk.value))); onChange(); });
    return (m) => { mg.value = f1(m); mk.value = m === null ? "" : f1(PR.toMarkup(m)); };
  }
  function pricingSheet(j, b, reload) {
    const p = b.pricing, rates = S.meta.crew_rates || {}, had = Object.fromEntries(p.labor.map((l) => [l.crew, l]));
    const anyRate = [1, 2, 3].some((k) => rates[k]);
    sheet("Margin & labor", `
      ${b.price_locked ? `<div class="note-info" style="margin-top:0">The customer already approved this estimate, or it's been invoiced. Saving can change the prices they agreed to.</div>` : ""}
      <div class="grid2"><div><label class="f" for="pg">Gross margin %</label><input class="i" id="pg" data-mg inputmode="decimal" value="${esc(p.target ?? "")}" placeholder="e.g. 35"></div>
        <div><label class="f" for="pk">Same as markup %</label><input class="i" id="pk" data-mk inputmode="decimal" value="${p.target === null ? "" : +PR.toMarkup(p.target).toFixed(2)}"></div></div>
      <p class="mini" style="margin-top:6px">Prices every line that has a cost. Lines with their own margin or a price you typed stay as they are. Leave it blank to keep all prices.</p>
      <label class="f">Crew labor</label>
      <div class="crewt"><span></span><span class="mini">Days</span><span class="mini">Daily cost</span>
        ${[1, 2, 3].map((k) => `<label for="cd${k}">${k} man crew</label><input class="i" id="cd${k}" data-cd="${k}" inputmode="decimal" value="${esc(had[k] ? had[k].days : "")}" placeholder="0"><input class="i" data-cr="${k}" aria-label="${k} man crew daily cost" inputmode="decimal" value="${esc(had[k] ? had[k].rate : rates[k] || "")}" placeholder="$ per day">`).join("")}</div>
      ${can("settings") ? `<label class="check"><input type="checkbox" data-keep ${anyRate ? "" : "checked"}> Remember these daily costs for new estimates</label>` : ""}
      <label class="f">Charge labor as</label>
      <label class="check"><input type="radio" name="lm" value="line" ${p.labor_mode !== "spread" ? "checked" : ""}> Its own "Installation labor" line</label>
      <label class="check"><input type="radio" name="lm" value="spread" ${p.labor_mode === "spread" ? "checked" : ""}> Spread into the other lines, so the customer sees no labor line</label>
      <div data-prev></div>`, {
      submitLabel: "Save prices",
      onOpen: (form) => {
        const mg = form.querySelector("[data-mg]"), mk = form.querySelector("[data-mk]"), prev = form.querySelector("[data-prev]");
        const read = () => ({ target: numIn(mg.value), labor_mode: form.querySelector("[name=lm]:checked").value, labor: [1, 2, 3].map((k) => ({ crew: k, days: numIn(form.querySelector(`[data-cd="${k}"]`).value) || 0, rate: numIn(form.querySelector(`[data-cr="${k}"]`).value) })).filter((l) => l.days > 0) });
        const draw = () => {
          const np = read(), L = PR.laborCost(np);
          let items = b.items.map((i) => ({ ...i }));
          const li = items.find((i) => i.kind === "labor");
          if (np.labor_mode === "line" && L > 0) { if (li) { li.cost = L; li.qty = 1; } else items.push({ id: "labor", name: "Installation labor", kind: "labor", qty: 1, cost: L, price: PR.priceFor(L, np.target ?? 0), price_mode: "job" }); }
          else items = items.filter((i) => i.kind !== "labor");
          PR.reprice(items, np).forEach((c) => (items.find((i) => i.id === c.id).price = c.price));
          const s = PR.summary(items, np), old = new Map(b.items.map((i) => [i.id, i.price])), ch = items.filter((i) => old.get(i.id) === undefined || Math.abs(old.get(i.id) - i.price) > 0.004);
          const stuck = np.labor_mode === "spread" && L > 0 && np.target !== null && !items.some((i) => (!i.price_mode || i.price_mode === "job") && i.cost > 0);
          prev.innerHTML = `<div class="mbox"><div class="mhead"><b>New total ${money(s.sell)}</b><span class="mini">was ${money(b.items.reduce((t, i) => t + i.qty * i.price, 0))}, before tax</span></div>${numbersHtml(s)}${missNote(s.missing.length)}
            ${stuck ? `<div class="mneed">No line can take the labor yet. Add a cost to a line, or put labor on its own line.</div>` : ""}
            ${ch.length ? `<ul class="mch">${ch.map((i) => `<li><span>${esc(i.name.slice(0, 60))}</span><b>${old.has(i.id) ? `${money(old.get(i.id))} → ` : "new "}${money(i.price)}</b></li>`).join("")}</ul>` : `<div class="mini mset">No prices change.</div>`}</div>`;
        };
        linkPct(mg, mk, draw);
        form.addEventListener("input", (e) => { if (e.target.dataset.cd || e.target.dataset.cr) draw(); });
        form.addEventListener("change", (e) => { if (e.target.name === "lm") draw(); });
        form._read = read; draw();
      },
      submit: async (f, form) => {
        const body = form._read();
        if (form.querySelector("[data-mg]").value.trim() && !PR.okMargin(body.target)) throw new Error(`The margin has to be a number from 0 to ${PR.MAX}.`);
        const noRate = body.labor.find((l) => !(l.rate > 0)); if (noRate) throw new Error(`Enter the daily cost for the ${noRate.crew} man crew.`);
        if (b.price_locked) { if (!confirm("The customer already approved this estimate, or it's been invoiced. Change the prices anyway?")) return false; body.force = true; }
        const keep = form.querySelector("[data-keep]");
        if (keep && keep.checked) {
          const r = { ...rates }; [1, 2, 3].forEach((k) => { const v = numIn(form.querySelector(`[data-cr="${k}"]`).value); if (v > 0) r[k] = v; });
          S.meta.crew_rates = (await api("/crew-rates", { method: "PUT", body: r })).crew_rates;
        }
        const r = await api(`/jobs/${j.id}/pricing`, { method: "PUT", body });
        toast(`Saved · new total ${money(r.totals.total)}`); reload();
      },
    });
  }
  /* ---------- estimate templates ---------- */
  const crewText = (l) => (l || []).map((x) => `${x.crew} man crew, ${x.days} day${x.days === 1 ? "" : "s"}`).join(" · ");
  function saveTemplateSheet(j) {
    let taken = false;
    sheet("Save as template", `<p class="mini" style="margin-top:0">Saves these lines, prices and crew days so you can start another estimate from them. This job doesn't change.</p>
      <label class="f" for="tn">Template name</label><input class="i" id="tn" name="name" placeholder="e.g. 1060 septic with mound">
      <label class="check hidden" data-rep><input type="checkbox" name="replace"> Replace the one with this name</label>`, {
      submitLabel: "Save template",
      submit: async (f, form) => {
        try { await api(`/jobs/${j.id}/save-template`, { method: "POST", body: { name: f.name, replace: taken && !!f.replace } }); toast("Template saved"); }
        catch (e) { if (/already a template/.test(e.message)) { taken = true; form.querySelector("[data-rep]").classList.remove("hidden"); } throw e; }
      },
    });
  }
  function templateSheet(j, b, reload, preset) {
    let pick = null, list = null, added = false;
    const s = sheet("Add from template", `<div data-tl>${loading()}</div>`, {
      wide: true, submitLabel: "Add lines",
      onOpen: async (form) => {
        const box = form.querySelector("[data-tl]"), foot = form.querySelector(".foot"), h = form.querySelector(".sh h2");
        const showList = () => {
          pick = null; foot.classList.add("hidden"); h.textContent = "Add from template";
          box.innerHTML = `${list.map((t) => `<div class="tplitem"><button type="button" class="pick" data-t="${t.id}"><b>${esc(t.name)}</b><small>${t.lines.length} line${t.lines.length === 1 ? "" : "s"} · ${money(t.lines.reduce((x, l) => x + l.qty * (l.price || 0), 0))}${t.source ? " · from " + esc(t.source.replace(/^Job/, "job")) : ""}</small></button><button type="button" class="iconbtn" data-del="${t.id}" aria-label="Delete ${esc(t.name)}">${I.trash}</button></div>`).join("") || `<div class="none">No templates yet. Open an estimate you like and tap Save as template.</div>`}
            <label class="f" for="cpj">Or copy the lines from a past job</label><div class="lookrow"><input class="i" id="cpj" data-cp inputmode="numeric" placeholder="Job #"><button type="button" class="btn small ghost" data-cpgo>Get lines</button></div><div data-cpmsg></div>`;
          box.querySelectorAll("[data-t]").forEach((e) => e.addEventListener("click", () => showLines(list.find((t) => t.id === +e.dataset.t))));
          box.querySelectorAll("[data-del]").forEach((e) => e.addEventListener("click", async () => {
            const t = list.find((x) => x.id === +e.dataset.del); if (!confirm(`Delete the template "${t.name}"? Estimates made from it don't change.`)) return;
            try { await api(`/estimate-templates/${t.id}`, { method: "DELETE" }); list = list.filter((x) => x !== t); showList(); } catch (err) { toast(err.message); }
          }));
          const cp = box.querySelector("[data-cp]"), go = async () => {
            const no = cp.value.replace(/\D/g, ""), msg = box.querySelector("[data-cpmsg]"); if (!no) return cp.focus();
            msg.innerHTML = `<div class="mini">Looking…</div>`;
            try {
              showLines(await api(`/estimate-templates/job/${no}`));
            } catch (err) { msg.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
          };
          box.querySelector("[data-cpgo]").addEventListener("click", go);
          cp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
        };
        const showLines = (t) => {
          pick = { ...t, lines: t.lines.map((l) => ({ ...l, on: !preset || l.price !== null })) }; foot.classList.remove("hidden"); h.textContent = t.name;
          const crew = crewText(t.labor), rates = S.meta.crew_rates || {}, okRates = (t.labor || []).every((l) => rates[l.crew] > 0);
          pick.useCrew = !!crew && okRates;
          const ask = preset ? [...preset.questions, ...preset.checks] : [];
          box.innerHTML = `${preset ? `${ask.length ? `<div class="pswarn"><b>Check these</b><ul>${ask.map((q) => `<li>${esc(q)}</li>`).join("")}</ul></div>` : ""}<p class="mini">Untick or change anything before you add it.</p>` : `<button type="button" class="linkbtn" data-back>‹ All templates</button>`}
            ${pick.lines.map((l, i) => `<div class="psline ${l.on ? "" : "off"}"><label class="check"><input type="checkbox" data-on="${i}" ${l.on ? "checked" : ""}><span>${esc(l.name.slice(0, 140))}${l.why ? `<small>${esc(l.why)}</small>` : ""}</span></label>
              <div class="psnum"><label>Qty<input class="i" inputmode="decimal" data-q="${i}" value="${esc(l.qty)}"></label><label>Price each<input class="i" inputmode="decimal" data-p="${i}" value="${esc(l.price ?? "")}" placeholder="Enter price"></label></div>
              ${l.last_price && l.last_price !== l.price ? `<button type="button" class="linkbtn" data-last="${i}">Use ${money(l.last_price)}, charged on #${esc(l.last_job)}</button>` : preset && l.price !== null && !l.list_price ? `<div class="psm">Price charged on #${esc(l.last_job)}</div>` : ""}
              ${l.check ? `<div class="pschk">Check: ${esc(l.check)}</div>` : ""}${preset && l.price === null ? `<div class="pschk">No price on file. Enter one and tick it to add this line.</div>` : ""}</div>`).join("")}
            ${crew ? `<label class="check" style="margin-top:8px"><input type="checkbox" data-crew ${okRates ? "checked" : "disabled"}> Crew labor: ${esc(crew)}${okRates ? "" : " (set your crew costs first)"}</label>` : ""}
            <div class="pstotal"><span>Total before labor</span><b data-tt></b></div>
            ${b.pricing && b.pricing.target !== null ? `<div class="mini">This job is set to ${mPct(b.pricing.target)} margin, so lines with a cost get priced from that unless you change the price here.</div>` : ""}`;
          const tot = () => (box.querySelector("[data-tt]").textContent = money(pick.lines.filter((l) => l.on).reduce((x, l) => x + (l.qty || 0) * (l.price || 0), 0)));
          box.querySelectorAll("[data-last]").forEach((e) => e.addEventListener("click", () => { const l = pick.lines[+e.dataset.last]; l.price = l.last_price; l.price_mode = "manual"; box.querySelector(`[data-p="${e.dataset.last}"]`).value = l.price; e.remove(); tot(); }));
          if (!preset) box.querySelector("[data-back]").addEventListener("click", () => (added ? toast("Some lines are already on the estimate. Finish adding the rest, or close this.") : showList()));
          box.querySelectorAll("[data-on]").forEach((e) => e.addEventListener("change", () => { pick.lines[+e.dataset.on].on = e.checked; e.closest(".psline").classList.toggle("off", !e.checked); tot(); }));
          box.querySelectorAll("[data-q]").forEach((e) => e.addEventListener("input", () => { pick.lines[+e.dataset.q].qty = numIn(e.value); tot(); }));
          box.querySelectorAll("[data-p]").forEach((e) => e.addEventListener("input", () => { const l = pick.lines[+e.dataset.p]; l.price = numIn(e.value); l.price_mode = "manual"; tot(); }));
          const cr = box.querySelector("[data-crew]"); if (cr) cr.addEventListener("change", () => (pick.useCrew = cr.checked));
          tot(); form.querySelector(".body").scrollTop = 0;
        };
        if (preset) return showLines(preset);
        foot.classList.add("hidden");
        try { list = (await api("/estimate-templates")).templates; showList(); } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      },
      submit: async (f, form) => {
        const L = pick.lines.filter((l) => l.on), btn = form.querySelector("button[type=submit]");
        if (!L.length) throw new Error("Tick at least one line.");
        const no = L.find((l) => !(l.qty > 0) || l.price === null || l.price === undefined); if (no) throw new Error(`Enter a quantity and price for "${no.name.slice(0, 60)}", or untick it.`);
        try {
          for (const [i, l] of L.entries()) if (!l.saved) {
            btn.textContent = `Adding ${i + 1} of ${L.length}…`;
            const own = l.price_mode === "margin" && l.cost > 0;
            await api(`/jobs/${j.id}/items`, { method: "POST", body: { material_id: l.material_id || null, name: l.name, qty: l.qty, price: l.price, cost: l.cost ?? null, no_cost: !!l.no_cost, tax_rate_id: l.tax_rate_id || null, price_mode: own ? "margin" : l.price_mode === "manual" ? "manual" : "job", margin: own ? l.margin : null } });
            l.saved = true; added = true;
          }
          if (pick.useCrew) {
            const r = S.meta.crew_rates || {}, body = { labor: pick.labor.map((x) => ({ crew: x.crew, days: x.days, rate: r[x.crew] })), labor_mode: pick.labor_mode };
            if (b.pricing && b.pricing.target === null && pick.target !== null && pick.target !== undefined) body.target = pick.target;
            await api(`/jobs/${j.id}/pricing`, { method: "PUT", body });
          }
        } catch (e) { throw new Error(added ? `${e.message} The lines added so far are kept. Tap Add lines to finish the rest.` : e.message); }
        finally { btn.textContent = "Add lines"; if (added) setTimeout(reload, 0); }
        toast(`${L.length} line${L.length === 1 ? "" : "s"} added`);
      },
    });
    return s;
  }
  function crewRatesSheet() {
    const r = S.meta.crew_rates || {};
    sheet("Crew labor cost", `<p class="mini" style="margin-top:0">What each crew costs you for one day: wages, payroll taxes, insurance, and the truck if you want it counted. Estimates that already have crew days keep the cost they were made with.</p>
      ${[1, 2, 3].map((k) => `<label class="f" for="rr${k}">${k} man crew, per day</label><input class="i" id="rr${k}" name="r${k}" inputmode="decimal" value="${esc(r[k] || "")}" placeholder="$">`).join("")}`, {
      submit: async (f) => { S.meta.crew_rates = (await api("/crew-rates", { method: "PUT", body: { 1: f.r1, 2: f.r2, 3: f.r3 } })).crew_rates; toast("Crew costs saved"); } });
  }
  const qboOn = () => !!(S.meta.qbo && S.meta.qbo.connected);
  function qboLine(q, t) {
    q = q || {};
    const st = q.error ? `<span style="color:#B4382B">⚠ ${esc(q.error)}</span>`
      : q.invoice_id ? (q.stale ? `In QuickBooks, but the total changed since` : `✓ In QuickBooks${q.synced_at ? ` · ${esc(when(q.synced_at))}` : ""}`)
      : `Not in QuickBooks yet${S.meta.qbo.auto ? " (goes over when the invoice is emailed)" : ""}`;
    return `<div class="mini" style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>QuickBooks:</b> <span>${st}</span>
      ${t.total > 0 ? `<button class="btn small ghost" data-qbo>${q.invoice_id && !q.stale && !q.error ? "Send again" : "Send to QuickBooks"}</button>` : ""}</div>`;
  }
  const matPic = (m, cls = "matpic") => (m.photo ? `<img class="${cls}" src="/api/crm/materials/${m.id}/photo?v=${encodeURIComponent(m.photo)}" alt="" loading="lazy">` : "");
  function itemSheet(j, item, done, pricing) {
    const it = item || { qty: 1 }, target = pricing ? pricing.target : null, labor = it.kind === "labor";
    let mode = it.price_mode || (target !== null ? "job" : "manual"), matCost = null;
    sheet(item ? "Edit line" : "Add a line", `
      ${item ? "" : `<label class="f">From your materials</label><div class="search"><span>${I.search}</span><input class="i" data-mat-q placeholder="Search materials (or type your own below)" autocomplete="off"></div><div data-mat-res style="margin-top:6px"></div><input type="hidden" name="material_id">`}
      <label class="f">Description</label><input class="i" name="name" value="${esc(it.name || "")}" required>
      <div class="grid2"><div><label class="f">Qty</label><input class="i" name="qty" inputmode="decimal" value="${esc(it.qty ?? 1)}"></div>
        <div><label class="f">Cost each</label><input class="i" name="cost" inputmode="decimal" value="${esc(it.no_cost ? 0 : it.cost || "")}" placeholder="${labor ? "" : "Your cost"}" ${labor ? "readonly" : ""}></div></div>
      ${labor ? `<p class="mini" style="margin-top:4px">Labor cost comes from the crew days. Change it under Your margin.</p>` : `<label class="check" data-savecost hidden><input type="checkbox" name="save_cost" checked> Save this cost in Materials too</label>
      <label class="check"><input type="checkbox" name="no_cost" ${it.no_cost ? "checked" : ""}> This line has no cost to us</label>`}
      <label class="f">How this line is priced</label><select class="i" data-mode><option value="job" ${mode === "job" ? "selected" : ""}>${target !== null ? `Job margin (${mPct(target)})` : "Job margin (not set yet)"}</option><option value="margin" ${mode === "margin" ? "selected" : ""}>Its own margin or markup</option><option value="manual" ${mode === "manual" ? "selected" : ""}>A price I type in</option></select>
      <div class="grid3"><div><label class="f">Margin %</label><input class="i" data-mg inputmode="decimal"></div><div><label class="f">Markup %</label><input class="i" data-mk inputmode="decimal"></div>
        <div><label class="f">Price each</label><input class="i" name="price" inputmode="decimal" value="${esc(it.price ?? "")}" placeholder="0.00"></div></div>
      <div class="mini" data-lineinfo style="margin-top:6px"></div>
      <label class="f">Tax</label><select class="i" name="tax_rate_id">${opts(S.meta.tax_rates.filter((t) => t.active || t.id === it.tax_rate_id).map((t) => ({ id: t.id, name: `${t.name} (${t.rate}%)` })), it.tax_rate_id || "", "No tax")}</select>`, {
      submitLabel: item ? "Save" : "Add line",
      extraFoot: item ? `<button type="button" class="btn danger" data-del>${I.trash}</button>` : "",
      onOpen: (form, close) => {
        const del = form.querySelector("[data-del]");
        if (del) del.addEventListener("click", async () => { try { await api(`/items/${item.id}`, { method: "DELETE" }); close(); done(); } catch (e) { toast(e.message); } });
        // Cost, margin, markup and price follow each other; typing in one picks how the line is priced.
        const $ = (s) => form.querySelector(s), cost = $("[name=cost]"), price = $("[name=price]"), mg = $("[data-mg]"), mk = $("[data-mk]"), md = $("[data-mode]"), nc = $("[name=no_cost]"), info = $("[data-lineinfo]"), sc = $("[data-savecost]"), qty = $("[name=qty]");
        const C = () => (nc && nc.checked ? 0 : numIn(cost.value)), L = pricing ? PR.laborCost(pricing) : 0;
        const say = () => {
          const c = C(), pr = numIn(price.value), m = c !== null && (c > 0 || (nc && nc.checked)) ? PR.marginOf(pr, c) : null, q2 = numIn(qty.value) || 0;
          info.innerHTML = m === null ? (pr > 0 ? `<span class="mneedt">Enter your cost to see the margin.</span>` : "") : `Margin <b>${mPct(m)}</b> · profit <b>${money((pr - c) * q2)}</b> on this line${mode === "job" && L > 0 && pricing.labor_mode === "spread" && !labor ? ". Labor gets spread in when you save, so the price can go up." : ""}`;
          if (sc) sc.hidden = !(can("settings") && ((item && item.material_id) || ($("[name=material_id]") && $("[name=material_id]").value)) && c > 0 && c !== matCost);
        };
        const setPct = linkPct(mg, mk, () => { mode = md.value = "margin"; const m = numIn(mg.value); if (PR.okMargin(m) && C() > 0) price.value = PR.priceFor(C(), m); say(); });
        const fromCost = () => {
          const m = mode === "job" ? target : mode === "margin" ? numIn(mg.value) : null, spread = mode === "job" && L > 0 && pricing.labor_mode === "spread";
          if (m !== null && PR.okMargin(m) && C() > 0 && !(spread && item)) price.value = PR.priceFor(C(), m);
          if (mode !== "margin") setPct(C() !== null && numIn(price.value) > 0 && (C() > 0 || (nc && nc.checked)) ? Math.max(0, PR.marginOf(numIn(price.value), C())) : null);
          say();
        };
        cost.addEventListener("input", fromCost); qty.addEventListener("input", say);
        if (nc) nc.addEventListener("change", () => { cost.disabled = nc.checked; fromCost(); });
        if (nc && nc.checked) cost.disabled = true;
        price.addEventListener("input", () => { mode = md.value = "manual"; fromCost(); });
        md.addEventListener("change", () => { mode = md.value; fromCost(); });
        form._mode = () => mode;
        matCost = item ? it.cost || null : null;
        if (mode === "margin") setPct(it.margin); fromCost0();
        function fromCost0() { if (mode !== "margin") setPct(it.cost > 0 && it.price > 0 ? Math.max(0, PR.marginOf(it.price, it.cost)) : null); say(); }
        const q = form.querySelector("[data-mat-q]"); if (!q) return;
        const res = form.querySelector("[data-mat-res]"); let t;
        q.addEventListener("input", () => {
          clearTimeout(t); if (q.value.trim().length < 2) { res.innerHTML = ""; return; }
          t = setTimeout(async () => {
            const d = await api(`/materials?q=${encodeURIComponent(q.value.trim())}`);
            res.innerHTML = d.materials.slice(0, 8).map((m) => `<button type="button" class="chip" data-m="${m.id}" style="margin:0 6px 6px 0">${matPic(m, "matpic sm")}${esc(m.name)} · ${money(m.price)}</button>`).join("") || `<span class="mini">No match — type it below.</span>`;
            res.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => {
              const m = d.materials.find((x) => x.id === +b.dataset.m);
              form.querySelector("[name=material_id]").value = m.id; form.querySelector("[name=name]").value = m.name;
              matCost = m.cost > 0 ? m.cost : null; cost.value = matCost ?? ""; price.value = m.price ?? "";
              mode = md.value = target !== null && matCost ? "job" : "manual"; fromCost(); form.querySelector("[name=tax_rate_id]").value = m.tax_rate_id || "";
              res.innerHTML = `<span class="pill st-completed">✓ ${esc(m.name)}</span>`; form.querySelector("[name=qty]").focus();
            }));
          }, 200);
        });
      },
      submit: async (f, form) => {
        const mode = form._mode(), m = numIn(form.querySelector("[data-mg]").value);
        const body = { name: f.name, qty: f.qty, price: f.price, tax_rate_id: f.tax_rate_id || null, price_mode: mode, margin: mode === "margin" ? m : null };
        if (!labor) { body.no_cost = !!f.no_cost; body.cost = f.no_cost ? null : f.cost || null; }
        if (mode === "margin" && !(PR.okMargin(m) && numIn(f.cost) > 0)) throw new Error("Enter your cost and a margin from 0 to 95 percent, or type the price instead.");
        if (f.material_id) body.material_id = f.material_id;
        const mid = f.material_id || (item && item.material_id), box = form.querySelector("[data-savecost]");
        if (mid && box && !box.hidden && f.save_cost && !f.no_cost && numIn(f.cost) > 0) await api(`/materials/${mid}`, { method: "PATCH", body: { cost: f.cost } });
        if (item) await api(`/items/${item.id}`, { method: "PATCH", body }); else await api(`/jobs/${j.id}/items`, { method: "POST", body });
        done();
      },
    });
  }
  function wireInvoice(j, d, reload) {
    const b = d.billing;
    const card = $app.querySelector(".card.inv"); if (!card) return;
    card.querySelectorAll("[data-item-add]").forEach((ia) => ia.addEventListener("click", () => itemSheet(j, null, reload, b.pricing)));
    { const ft = card.querySelector("[data-fromtpl]"); if (ft) ft.addEventListener("click", () => templateSheet(j, b, reload)); }
    { const aq = card.querySelector("[data-autoquote]"); if (aq) aq.addEventListener("click", () => autoQuoteSheet(j, d, reload)); }
    { const st = card.querySelector("[data-savetpl]"); if (st) st.addEventListener("click", () => saveTemplateSheet(j)); }
    { const mb = card.querySelector("[data-margin]"); if (mb) mb.addEventListener("click", () => pricingSheet(j, b, reload)); }
    if ((S.jobCan || {}).billing !== false) card.querySelectorAll("[data-item]").forEach((r) => r.addEventListener("click", () => itemSheet(j, b.items.find((i) => i.id === +r.dataset.item), reload, b.pricing)));
    card.querySelectorAll("[data-pay]").forEach((r) => r.addEventListener("click", () => {
      const p = b.payments.find((x) => x.id === +r.dataset.pay);
      sheet("Remove payment?", `<p>${money(p.amount)} · ${esc(p.method || "")} · ${esc(p.paid_at)}${p.recorded_by ? ` · recorded by ${esc(p.recorded_by)}` : ""}</p>`, {
        submitLabel: "Remove payment", danger: true, submit: async () => { await api(`/payments/${p.id}`, { method: "DELETE" }); reload(); } });
    }));
    { const dp = card.querySelector("[data-deposit]"); if (dp) dp.addEventListener("click", () => depositSheet(j, b, reload)); }
    { const sw = card.querySelector("[data-depsw]"); if (sw) sw.addEventListener("change", async () => {
      sw.disabled = true;
      try { const r = await api(`/jobs/${j.id}/deposit`, { method: "PUT", body: { type: sw.checked ? "on" : "none" } }); toast(sw.checked ? `Deposit on · ${money(r.totals.deposit)}` : "No deposit on this estimate"); reload(); }
      catch (e) { toast(e.message); sw.checked = !sw.checked; sw.disabled = false; }
    }); }
    const pl = card.querySelector("[data-paylink]");
    if (pl) pl.addEventListener("click", () => payLinkSheet(j, d));
    const qb = card.querySelector("[data-qbo]");
    if (qb) qb.addEventListener("click", async () => {
      qb.disabled = true; qb.textContent = "Sending…";
      try { const r = await api(`/jobs/${j.id}/qbo`, { method: "POST" }); toast(`Sent to QuickBooks${r.payments ? ` with ${r.payments} payment${r.payments === 1 ? "" : "s"}` : ""}`); }
      catch (e) { toast(e.message, 7000); }
      reload();
    });
    const pa = card.querySelector("[data-pay-add]");
    if (pa) pa.addEventListener("click", () => sheet("Record payment", `
      <div class="grid2"><div><label class="f">Amount</label><input class="i" name="amount" inputmode="decimal" value="${b.totals.deposit_due >= 0.5 ? b.totals.deposit_due.toFixed(2) : b.totals.balance > 0 ? b.totals.balance.toFixed(2) : ""}" required></div>
        <div><label class="f">Date</label><input class="i" type="date" name="paid_at" value="${esc(today())}"></div></div>
      <label class="f">Method</label><select class="i" name="method">${opts(S.meta.pay_methods, "Check")}</select>
      <label class="f">Note</label><input class="i" name="note" placeholder="Check #, last 4 of card, etc.">`, {
      submitLabel: "Save payment", submit: async (f) => { const r = await api(`/jobs/${j.id}/payments`, { method: "POST", body: f }); toast(r.totals.balance <= 0.005 ? "Paid in full" : `Saved · ${money(r.totals.balance)} still owed`); reload(); } }));
    card.querySelectorAll("[data-textdoc]").forEach((btn) => btn.addEventListener("click", () => textDocSheet(j, d, btn.dataset.textdoc, reload)));
    card.querySelectorAll("[data-send]").forEach((btn) => btn.addEventListener("click", () => {
      const type = btn.dataset.send, word = type === "quote" ? "estimate" : "invoice";
      const billing = d.contacts.find((c) => c.type === "BILLING") || d.contacts[0] || {};
      const to = billing.email || (d.customer && d.customer.email) || "";
      const files = (d.files || []).slice(0, 60);
      const fileRow = (f, on) => `<label class="attrow"><input type="checkbox" name="att" value="${f.id}" ${on ? "checked" : ""}>${/^image\//.test(f.mime || "") && !/heic/i.test(f.mime || "") ? `<img src="/api/crm/files/${f.id}" alt="" loading="lazy">` : `<span class="ic">${esc((f.name.split(".").pop() || "").slice(0, 4).toUpperCase())}</span>`}<span>${esc(f.name)}</span></label>`;
      sheet(`Email ${word} #${j.job_no}`, `
        <label class="f">To</label><input class="i" name="to" type="email" value="${esc(to)}" required>
        <div class="msghead"><label class="f" for="sendmsg">Message</label><button type="button" class="btn small ghost" data-ai>✨ Write it for me</button></div>
        <textarea class="i" name="message" id="sendmsg" rows="6" placeholder="${type === "quote" ? "Thanks for choosing Septic Specialists. Here's your estimate for the work we discussed." : "Thank you for your business. Here's your invoice for the work we completed."}"></textarea>
        <input class="i" data-ainotes placeholder="Anything to mention? (optional, e.g. we can start next week)" style="margin-top:6px">
        <label class="f">Attach photos or documents</label>
        <div class="attlist" data-attlist>${files.length ? files.map((f) => fileRow(f, false)).join("") : `<div class="mini">No files on this job yet.</div>`}</div>
        <label class="btn small ghost" style="margin-top:6px">${I.cam} Upload photos / documents<input type="file" data-attup multiple accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx" hidden></label>
        <label class="check"><input type="checkbox" name="copy_me" checked> Send me a copy</label>
        <p class="mini">They get an email with a button to view the ${word}${type === "quote" ? " and approve it with their signature" : ""}. Total: <b>${money(b.totals.total)}</b>.
          <a href="/api/crm/jobs/${j.id}/doc?type=${type}" target="_blank" rel="noopener">Preview</a></p>`, {
        submitLabel: "Send",
        onOpen: (form) => {
          const ta = form.querySelector("[name=message]"), ai = form.querySelector("[data-ai]");
          ai.addEventListener("click", async () => {
            ai.disabled = true; ai.textContent = "Writing…";
            try { const r = await api(`/jobs/${j.id}/send/draft`, { method: "POST", body: { type, notes: form.querySelector("[data-ainotes]").value } }); ta.value = r.message || ""; ta.focus(); ai.textContent = "✨ Rewrite"; }
            catch (e) { toast(e.message, 6000); ai.textContent = "✨ Write it for me"; }
            ai.disabled = false;
          });
          form.querySelector("[data-attup]").addEventListener("change", async (e) => {
            const picked = [...e.target.files]; if (!picked.length) return;
            const fd = new FormData(); picked.forEach((f) => fd.append("file", f));
            toast("Uploading…");
            try {
              const r = await api(`/jobs/${j.id}/files`, { method: "POST", raw: fd });
              const list = form.querySelector("[data-attlist]"); if (!files.length) list.innerHTML = "";
              (r.saved || []).forEach((sv, k) => { const f = { id: sv.id, name: sv.name, mime: picked[k] && picked[k].type }; files.push(f); list.insertAdjacentHTML("afterbegin", fileRow(f, true)); });
              toast("Uploaded and attached");
            } catch (err) { toast(err.message); }
            e.target.value = "";
          });
          form.dataset.attForm = "1";
        },
        submit: async (f) => {
          const att = [...document.querySelectorAll("[data-attlist] [name=att]:checked")].map((x) => +x.value);
          await api(`/jobs/${j.id}/send`, { method: "POST", body: { type, to: f.to, message: f.message, copy_me: !!f.copy_me, attach_ids: [...new Set(att)] } });
          toast(`${type === "quote" ? "Estimate" : "Invoice"} sent${att.length ? ` with ${att.length} attachment${att.length > 1 ? "s" : ""}` : ""}`); reload();
        } });
    }));
  }

  /* ---------- deposit: a dollar amount or a percent of the total ---------- */
  function depositSheet(j, b, reload) {
    const t = b.totals, ty = j.deposit_type && j.deposit_type !== "none" ? j.deposit_type : "percent", dp = S.meta.default_deposit_pct || 0;
    const now = j.deposit_type === "none" ? "No deposit on this job." : !j.deposit_type ? (dp ? `Using the estimate default: <b>${dp}%</b>${t.deposit ? ` (${money(t.deposit)})` : ""}, asked for when the customer approves.` : "No deposit (the estimate default is off).") : "";
    sheet(`Deposit for job #${j.job_no}`, `
      ${now ? `<div class="note-info" style="margin-top:0">${now}</div>` : ""}
      <p class="mini" style="margin-top:0">The estimate and invoice show the deposit, and the online pay link charges it first (the customer can still choose to pay it all). Customers who approve the estimate online go straight to paying it. Payments count toward it.</p>
      <div class="seg" data-seg><button type="button" data-t="percent" class="${ty === "percent" ? "on" : ""}">Percent %</button><button type="button" data-t="amount" class="${ty === "amount" ? "on" : ""}">Dollar amount $</button></div>
      <input type="hidden" name="type" value="${esc(ty)}">
      <label class="f" data-lbl>${ty === "percent" ? "Percent of the total" : "Deposit amount"}</label>
      <input class="i" name="value" inputmode="decimal" value="${j.deposit_value ? esc(+j.deposit_value) : ty === "percent" ? "50" : ""}" placeholder="${ty === "percent" ? "50" : "500.00"}" required>
      <div class="chips" data-quick style="margin:8px 0 0;padding:0">${[25, 30, 50].map((n) => `<button type="button" class="chip" data-q="${n}">${n}%</button>`).join("")}</div>
      <p class="mini" data-calc style="margin-top:10px"></p>`, {
      submitLabel: "Save deposit",
      extraFoot: `<span style="margin-right:auto;display:flex;gap:6px;flex-wrap:wrap">${j.deposit_type !== "none" ? `<button type="button" class="btn ghost" data-none>No deposit</button>` : ""}${j.deposit_type ? `<button type="button" class="btn ghost" data-rm>${dp ? `Use the default (${dp}%)` : "Use the default"}</button>` : ""}</span>`,
      onOpen: (el, close) => {
        const tyEl = el.querySelector("[name=type]"), v = el.querySelector("[name=value]"), calc = el.querySelector("[data-calc]"), lbl = el.querySelector("[data-lbl]"), quick = el.querySelector("[data-quick]");
        const paint = () => {
          const pct = tyEl.value === "percent", n = parseFloat(v.value) || 0;
          const amt = pct ? Math.round(t.total * Math.min(n, 100)) / 100 : Math.min(n, t.total || n);
          lbl.textContent = pct ? "Percent of the total" : "Deposit amount"; quick.style.display = pct ? "" : "none";
          calc.innerHTML = n > 0 ? `Deposit: <b>${money(amt)}</b> of ${money(t.total)}${t.paid ? ` · ${money(t.paid)} already paid` : ""}${t.total ? "" : " · add line items so the percent has a total"}` : "";
        };
        el.querySelectorAll("[data-seg] button").forEach((bt) => bt.addEventListener("click", () => {
          el.querySelectorAll("[data-seg] button").forEach((x) => x.classList.toggle("on", x === bt)); tyEl.value = bt.dataset.t; paint(); v.focus();
        }));
        quick.querySelectorAll("[data-q]").forEach((c) => c.addEventListener("click", () => { v.value = c.dataset.q; paint(); }));
        v.addEventListener("input", paint); paint();
        const rm = el.querySelector("[data-rm]");
        if (rm) rm.addEventListener("click", async () => { await api(`/jobs/${j.id}/deposit`, { method: "PUT", body: { type: null } }); close(); toast("Back to the default deposit"); reload(); });
        const no = el.querySelector("[data-none]");
        if (no) no.addEventListener("click", async () => { await api(`/jobs/${j.id}/deposit`, { method: "PUT", body: { type: "none" } }); close(); toast("No deposit on this job"); reload(); });
      },
      submit: async (f) => {
        const r = await api(`/jobs/${j.id}/deposit`, { method: "PUT", body: { type: f.type, value: parseFloat(String(f.value).replace(/[$,%\s]/g, "")) } });
        toast(`Deposit set · ${money(r.totals.deposit)}`); reload();
      } });
  }

  /* ---------- take a card / bank payment (Stripe) ---------- */
  async function payLinkSheet(j, d) {
    let r;
    try { r = await api(`/jobs/${j.id}/paylink`, { method: "POST" }); } catch (e) { toast(e.message, 6000); return; }
    const phones = (d.contacts || []).filter((c) => c.mobile || c.phone).map((c) => ({ value: c.mobile || c.phone, label: `${[c.first, c.last].filter(Boolean).join(" ") || c.type} · ${c.mobile || c.phone}` }));
    const msg = r.deposit ? `Hi, this is Septic Specialists. Here's a secure link to pay the ${money(r.deposit)} deposit for job #${j.job_no} by card or bank transfer: ${r.url}`
      : `Hi, this is Septic Specialists. Here's a secure link to pay ${money(r.balance)} for job #${j.job_no} by card or bank transfer: ${r.url}`;
    sheet(`Payment for job #${j.job_no}`, `
      <p style="margin-top:0">${r.deposit ? `Deposit due: <b>${money(r.deposit)}</b> (balance ${money(r.balance)}). The link charges the deposit first and lets the customer pay it all if they want; after the deposit is paid it` : `Balance: <b>${money(r.balance)}</b>. The link`} always charges what's still owed when it's opened, and the payment is recorded on the job by itself${qboOn() && S.meta.qbo.auto ? " and sent to QuickBooks" : ""}.</p>
      <a class="btn primary" href="${esc(r.url)}" target="_blank" rel="noopener" style="display:block;text-align:center;margin:12px 0">Take the payment now</a>
      <p class="mini" style="margin-top:-4px">Opens the secure Stripe page: type in the card the customer gives you, or hand them the phone.</p>
      <label class="f">Or send the customer this link</label>
      <div style="display:flex;gap:8px"><input class="i" readonly value="${esc(r.url)}" data-url><button type="button" class="btn ghost" data-copy>Copy</button></div>
      ${phones.length ? `<label class="f">Text it to</label><select class="i" data-to>${opts(phones, phones[0].value)}</select>
        <textarea class="i" data-msg style="margin-top:6px">${esc(msg)}</textarea>
        <button type="button" class="btn ghost" data-text style="margin-top:8px">${S.meta.sms_enabled ? "Send text" : "Open in Messages"}</button>` : ""}
      <p class="mini">Emailing the invoice also gives them a "Pay online" button.</p>`, {
      onOpen: (form, close) => {
        form.querySelector("[data-copy]").addEventListener("click", async () => {
          const inp = form.querySelector("[data-url]");
          try { await navigator.clipboard.writeText(inp.value); } catch { inp.select(); document.execCommand("copy"); }
          toast("Link copied");
        });
        const tb = form.querySelector("[data-text]");
        if (tb) tb.addEventListener("click", async () => {
          const to = form.querySelector("[data-to]").value, body = form.querySelector("[data-msg]").value;
          try {
            if (S.meta.sms_enabled) { await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body } }); toast("Text sent"); }
            else { await api(`/jobs/${j.id}/sms`, { method: "POST", body: { to, body, via_phone: true } }); location.href = `sms:${to.replace(/[^\d+]/g, "")}?&body=${encodeURIComponent(body)}`; }
            close();
          } catch (e) { toast(e.message, 6000); }
        });
      },
    });
  }

  /* ---------- More → Payments & QuickBooks (admin) ---------- */
  async function showPayments(params) {
    $app.innerHTML = shell("more", loading());
    const d = await api("/payments/setup");
    const s = d.stripe, q = d.qbo, cfg = q.cfg || {};
    const flag = params.get("qbo");
    const on = (x) => `<span class="pill st-completed">${x}</span>`, off = (x) => `<span class="pill st-unsuccessful">${x}</span>`;
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Payments &amp; QuickBooks</h1></div>
      ${flag === "connected" ? `<div class="card" style="border-color:var(--lime)"><b>QuickBooks is connected.</b> Pick the product/service below, then turn on "Send automatically".</div>` : ""}
      ${flag === "error" ? `<div class="err">QuickBooks didn't connect: ${esc(params.get("msg") || "unknown error")}</div>` : ""}
      <div class="card"><h3>Online payments (Stripe)</h3>
        <p>${s.on ? on(s.test ? "Connected · TEST mode" : "Connected") : off("Not connected")} ${s.on && !s.webhook ? off("Webhook secret missing – payments won't be recorded") : ""}</p>
        <p class="mini">Customers get a <b>Pay online</b> button on emailed invoices, and the office can take a card or text a pay link from any job (<b>Card / bank payment</b>). Payments are recorded on the job automatically.</p>
        ${s.on && s.webhook ? "" : `<ol class="mini" style="padding-left:18px;line-height:1.6">
          <li>Stripe → Developers → API keys → <b>Create restricted key</b> (Checkout Sessions: Write, PaymentIntents: Write, Confirmation Tokens: Read, Charges: Read) and put it (rk_live_…) in the Cloudflare secret <code>STRIPE_SECRET_KEY</code>.</li>
          <li>Stripe → Developers → Webhooks → Add endpoint: <code>${esc(s.webhook_url)}</code>, events <code>checkout.session.completed</code>, <code>checkout.session.async_payment_succeeded</code>, <code>checkout.session.async_payment_failed</code>, <code>payment_intent.succeeded</code>, <code>payment_intent.payment_failed</code>, <code>charge.refunded</code>.</li>
          <li>Copy that endpoint's <b>Signing secret</b> (whsec_…) into the Cloudflare secret <code>STRIPE_WEBHOOK_SECRET</code>.</li>
          <li>For bank (ACH) payments: Stripe → Settings → Payment methods → turn on <b>ACH Direct Debit</b>.</li></ol>`}
        <p class="mini">Cloudflare → Workers &amp; Pages → septic-specialists-site → Settings → Variables and Secrets (type: Secret). Don't paste keys in chat.</p>
        ${s.on ? `<form id="scfg" style="border-top:1px solid var(--line,#E3E8DA);margin-top:12px;padding-top:12px">
          <b>Card processing fee (surcharge)</b> ${s.surcharge.enabled && s.pk ? on("On") : off("Off")}
          <p class="mini" style="margin:4px 0 8px">Adds a fee to <b>credit card</b> payments only (US limit 3%). Debit cards and bank payments never get it. Customers see the fee and the new total before they pay, and it shows on Stripe's receipt. The job records the invoice amount; the fee is noted separately.</p>
          ${s.pk ? "" : `<p class="err">Needs the Stripe publishable key (pk_live_…) in the Cloudflare secret <code>STRIPE_PUBLISHABLE_KEY</code>, and the secret key needs <b>PaymentIntents: Write</b> and <b>Confirmation Tokens: Read</b>.</p>`}
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label class="check"><input type="checkbox" name="enabled" ${s.surcharge.enabled ? "checked" : ""}> Charge the fee</label>
            <input class="i" type="number" name="pct" min="0.1" max="3" step="0.1" value="${esc(s.surcharge.pct)}" style="width:90px"> %
            <button class="btn small primary">Save</button></div>
          <p class="mini" style="margin-top:6px">Card rules: Visa must be notified 30 days before you start (ask Stripe support to register this account for surcharging); refunds must include the fee.</p></form>${window.TakePay ? window.TakePay.settings(s.tap) : ""}` : ""}</div>
      <div class="card"><h3>QuickBooks Online</h3>
        ${!q.keys ? `<p>${off("Not set up")}</p><ol class="mini" style="padding-left:18px;line-height:1.6">
            <li>Sign in at <b>developer.intuit.com</b> with the QuickBooks admin login → Dashboard → <b>Create an app</b> → QuickBooks Online and Payments → scope <b>Accounting</b>.</li>
            <li>In the app's <b>Production</b> settings → Redirect URIs, add <code>${esc(q.redirect_uri)}</code>. (Intuit asks a few compliance questions before production keys show.)</li>
            <li>Copy the Production <b>Client ID</b> and <b>Client Secret</b> into the Cloudflare secrets <code>QBO_CLIENT_ID</code> and <code>QBO_CLIENT_SECRET</code>, then come back here.</li></ol>`
        : !q.connected ? `<p>${off("Not connected")}${q.sandbox ? " (sandbox)" : ""}</p><a class="btn primary" href="/api/crm/qbo/connect">Connect to QuickBooks</a>
            <p class="mini">Redirect URI in the Intuit app must be <code>${esc(q.redirect_uri)}</code>.</p>`
        : `<p>${on("Connected")} <b>${esc(q.company || "")}</b>${q.sandbox ? " (sandbox)" : ""} <span class="mini">· by ${esc(q.connected_by || "")} ${esc(when(q.connected_at || ""))}</span></p>
          <form id="qcfg">
            <label class="f">Product/service for invoice lines</label>
            <div style="display:flex;gap:8px;flex-wrap:wrap"><select class="i" name="item_id" style="max-width:360px" data-items><option value="${esc(cfg.item_id || "")}">${esc(cfg.item_name || "Loading…")}</option></select></div>
            <p class="mini">Lines whose name matches a QuickBooks product/service exactly use that one; everything else uses this. The line's description, qty and price come across as-is.</p>
            <label class="f">Send invoices dated on or after</label><input class="i" type="date" name="start" value="${esc(cfg.start || "")}" style="max-width:200px">
            <p class="mini">Older invoices and their payments stay out, so nothing already in QuickBooks gets doubled.</p>
            <label class="check"><input type="checkbox" name="auto" ${cfg.auto ? "checked" : ""}> Send automatically: an invoice goes over when it's emailed, payments when they're recorded (including online ones), and changes follow</label>
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn primary">Save</button>
              <button type="button" class="btn ghost" data-sync>Send what's waiting now (${q.waiting_invoices} invoice${q.waiting_invoices === 1 ? "" : "s"}, ${q.waiting_payments} payment${q.waiting_payments === 1 ? "" : "s"})</button>
              <button type="button" class="btn ghost danger" data-disc>Disconnect</button></div>
          </form>
          <p class="mini" style="margin-top:10px">⚠ If ServiceM8's own QuickBooks add-on is also on, every invoice and payment would land in QuickBooks twice. Turn that off in ServiceM8 (Settings → Add-ons) before turning on "Send automatically" here.</p>
          <p class="mini">Payments go to <b>Undeposited Funds</b>, same as Receive payment in QuickBooks. Stripe pays out in batches minus its fee; match those with Bank deposit and record the fee there.</p>`}
      </div>
      ${d.log.length ? `<div class="card"><h3>QuickBooks activity${q.errors ? ` <span class="pill st-unsuccessful">${q.errors} need attention</span>` : ""}</h3>
        <table class="t">${d.log.map((l) => `<tr><td class="mini" style="white-space:nowrap">${esc(when(l.at))}</td><td>${l.job_no ? `<a href="#/job/${l.job_id}">#${esc(l.job_no)}</a>` : ""}</td>
          <td class="mini" style="${l.ok ? "" : "color:#B4382B"}">${l.ok ? "" : "⚠ "}${esc(l.message)}</td></tr>`).join("")}</table></div>` : ""}`);
    if (window.TakePay) window.TakePay.wireSettings({ api, toast, done: () => showPayments(new URLSearchParams()) });
    const sf = document.getElementById("scfg");
    if (sf) sf.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(sf);
      try { await api("/payments/surcharge", { method: "PUT", body: { enabled: !!fd.get("enabled"), pct: Number(fd.get("pct")) } }); toast("Saved"); showPayments(new URLSearchParams()); }
      catch (err) { toast(err.message, 7000); }
    });
    const f = document.getElementById("qcfg");
    if (!f) return;
    api("/qbo/items").then((r) => {
      const sel = f.querySelector("[data-items]");
      sel.innerHTML = opts(r.items.map((i) => ({ value: i.id, label: `${i.name} (${i.type})` })), cfg.item_id || "", "Pick one…");
    }).catch((e) => { f.querySelector("[data-items]").innerHTML = `<option value="">${esc(e.message)}</option>`; });
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const sel = f.querySelector("[data-items]");
      const fd = Object.fromEntries(new FormData(f));
      try {
        await api("/qbo/settings", { method: "PUT", body: { item_id: fd.item_id || null, item_name: sel.selectedOptions[0] ? sel.selectedOptions[0].textContent.replace(/ \(\w+\)$/, "") : "", start: fd.start, auto: !!fd.auto } });
        await loadMeta(); toast("Saved");
      } catch (err) { toast(err.message, 6000); }
    });
    f.querySelector("[data-sync]").addEventListener("click", async (e) => {
      e.target.disabled = true; e.target.textContent = "Sending…";
      try { const r = await api("/qbo/sync", { method: "POST" }); toast(r.skipped ? "Set a start date first." : `Sent ${r.invoices} invoice(s) and ${r.payments} payment(s)${r.failed ? ` · ${r.failed} failed (see below)` : ""}`, 6000); }
      catch (err) { toast(err.message, 6000); }
      showPayments(new URLSearchParams());
    });
    f.querySelector("[data-disc]").addEventListener("click", () => sheet("Disconnect QuickBooks?", `<p>Nothing more goes to QuickBooks until you connect again. What's already there stays.</p>`, {
      submitLabel: "Disconnect", danger: true, submit: async () => { await api("/qbo/disconnect", { method: "POST" }); await loadMeta(); showPayments(new URLSearchParams()); } }));
  }

  /* ---------- invoicing ---------- */
  async function showInvoicing(params) {
    const views = [["ready", "Ready to invoice"], ["unpaid", "Sent, not paid"], ["paid", "Paid"], ["quotes", "Estimates to send"]];
    const view = params.get("view") || S.invView || "ready"; S.invView = view;
    $app.innerHTML = shell("invoicing", `<div class="pagehead"><h1>Invoicing</h1><div class="search"><span>${I.search}</span><input class="i" id="q" placeholder="Job #, customer or address"></div></div>
      <div class="chips">${views.map(([v, l]) => `<a class="chip ${view === v ? "on" : ""}" href="#/invoicing?view=${v}">${l}</a>`).join("")}<a class="chip" href="#/collections">📞 Payment reminders</a></div>
      <div id="list">${loading()}</div>`);
    const load = async (q = "") => {
      const d = await api(`/invoicing?view=${view}${q ? "&q=" + encodeURIComponent(q) : ""}`);
      const box = document.getElementById("list"); if (!box) return;
      const label = { ready: "to invoice", unpaid: "owed", paid: "collected (shown)", quotes: "estimated" }[view];
      if (!d.jobs.length) { box.innerHTML = `<div class="empty">${{ ready: "Nothing waiting to be invoiced.", unpaid: "Nothing outstanding. 🎉", paid: "No paid jobs yet.", quotes: "No estimates waiting to be sent." }[view]}</div>`; return; }
      chunked(box, d.jobs.map((j) => `<a class="jr" href="#/job/${j.id}"><div class="no">#${esc(j.job_no ?? "")}</div><div class="bd"><div class="nm">${esc(j.customer || "No customer")}</div>
          <div class="sub">${esc(j.site_address || "")}</div>
          <div class="sub">${view === "unpaid" ? `Invoiced ${esc(j.invoice_date || "")}` : view === "ready" ? `Completed ${esc(j.completion_date || "")}` : view === "quotes" ? `Estimate ${esc(j.quote_date || "")}` : ""}${j.items ? ` · ${j.items} line${j.items === 1 ? "" : "s"}` : " · no line items"}</div></div>
          <div class="rt"><b style="font-size:1rem;color:var(--forest)">${money(view === "unpaid" ? (j.total || 0) - (j.amount_paid || 0) : j.total || 0)}</b>${view === "unpaid" && j.amount_paid ? `<span>of ${money(j.total)}</span>` : ""}</div></a>`));
      box.insertAdjacentHTML("afterbegin", `<p class="mini" style="margin-bottom:8px"><b>${d.jobs.length}</b> job${d.jobs.length === 1 ? "" : "s"} · <b>${money(d.sum)}</b> ${label}</p>`);
    };
    let t; document.getElementById("q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); });
    load();
  }

  /* ---------- materials (price list) ---------- */
  async function showMaterials() {
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Materials</h1><div class="search"><span>${I.search}</span><input class="i" id="q" placeholder="Name or item #"></div>
      <button class="btn primary" data-new>${I.plus} Add</button></div>
      <p class="mini" style="margin:-6px 0 10px">Your price list. Pick from it when adding lines to an estimate or invoice.${isAdmin() ? ` To bring in your ServiceM8 price list, use <a href="#/import">Import from ServiceM8</a>.` : ""}</p>
      <div class="card" id="list">${loading()}</div>`);
    let rows = [];
    const load = async (q = "") => {
      rows = (await api(`/materials?all=1${q ? "&q=" + encodeURIComponent(q) : ""}`)).materials;
      document.getElementById("list").innerHTML = rows.length ? `<table class="t mats"><tr><th></th><th>Name</th><th>Item #</th><th class="n">Price</th><th class="n">Cost</th><th>Tax</th></tr>
        ${rows.map((m) => `<tr class="click" data-m="${m.id}" style="${m.active ? "" : "opacity:.5"}"><td class="pic">${matPic(m) || `<span class="matpic none">${I.cam || I.plus}</span>`}</td><td><b>${esc(m.name)}</b>${m.description ? `<div class="mini">${esc(m.description.slice(0, 90))}</div>` : ""}</td>
          <td class="mini">${esc(m.item_number || "")}</td><td class="n">${money(m.price)}</td><td class="n mini">${m.cost !== null ? money(m.cost) : ""}</td><td class="mini">${m.tax_rate !== null && m.tax_rate !== undefined ? esc(m.tax_rate) + "%" : "—"}</td></tr>`).join("")}</table>`
        : `<div class="empty">No materials yet.</div>`;
      document.querySelectorAll("[data-m]").forEach((r) => r.addEventListener("click", () => edit(rows.find((x) => x.id === +r.dataset.m))));
    };
    const edit = (m) => {
      m = m || { active: 1 };
      let photo = null, dropPhoto = false, purl = "";
      sheet(m.id ? "Edit material" : "Add material", `
        <label class="f">Picture</label><div class="matedit"><span data-pic></span>
          <label class="btn ghost small">Choose picture<input type="file" accept="image/*" data-photo hidden></label>
          <button type="button" class="btn ghost small" data-nophoto>Remove</button></div>
        <label class="f">Name</label><input class="i" name="name" value="${esc(m.name || "")}" required>
        <div class="grid2"><div><label class="f">Item #</label><input class="i" name="item_number" value="${esc(m.item_number || "")}"></div>
          <div><label class="f">Tax</label><select class="i" name="tax_rate_id">${opts(S.meta.tax_rates.filter((t) => t.active || t.id === m.tax_rate_id).map((t) => ({ id: t.id, name: `${t.name} (${t.rate}%)` })), m.tax_rate_id || "", "No tax")}</select></div></div>
        <div class="grid2"><div><label class="f">Sell price</label><input class="i" name="price" inputmode="decimal" value="${esc(m.price ?? "")}"></div>
          <div><label class="f">Cost</label><input class="i" name="cost" inputmode="decimal" value="${esc(m.cost ?? "")}"></div></div>
        <label class="f">Description</label><textarea class="i" name="description">${esc(m.description || "")}</textarea>
        <label class="check"><input type="checkbox" name="active" ${m.active ? "checked" : ""}> Active</label>`, {
        onOpen: (form) => {
          const box = form.querySelector("[data-pic]"), rm = form.querySelector("[data-nophoto]"), inp = form.querySelector("[data-photo]");
          const show = () => {
            const has = photo || (m.photo && !dropPhoto);
            box.innerHTML = photo ? `<img class="matpic lg" src="${purl}" alt="">` : has ? `<a href="/api/crm/materials/${m.id}/photo?v=${encodeURIComponent(m.photo)}" target="_blank" rel="noopener">${matPic(m, "matpic lg")}</a>` : `<span class="mini">No picture yet</span>`;
            rm.hidden = !has;
          };
          inp.addEventListener("change", async () => {
            const f = inp.files[0]; if (!f) return;
            photo = await shrinkPhoto(f); if (purl) URL.revokeObjectURL(purl); purl = URL.createObjectURL(photo); dropPhoto = false; inp.value = ""; show();
          });
          rm.addEventListener("click", () => { photo = null; dropPhoto = true; show(); });
          show();
        },
        submit: async (f) => {
          const body = { ...f, active: !!f.active, tax_rate_id: f.tax_rate_id || null };
          if (m.id) await api(`/materials/${m.id}`, { method: "PATCH", body }); else m.id = (await api("/materials", { method: "POST", body })).id;
          if (photo) { const fd = new FormData(); fd.append("photo", photo, "photo.jpg"); await api(`/materials/${m.id}/photo`, { method: "POST", raw: fd }); }
          else if (dropPhoto && m.photo) await api(`/materials/${m.id}/photo`, { method: "DELETE" });
          load(document.getElementById("q").value.trim());
        },
      });
    };
    let t; document.getElementById("q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); });
    $app.querySelector("[data-new]").addEventListener("click", () => edit(null));
    load();
  }

  function showWording() {
    const L0 = JSON.parse(JSON.stringify(S.meta.doc_layout || {}));
    const L = { logo: L0.logo !== false, accent: L0.accent || "#8DC63F", contact: L0.contact !== false,
      quote: L0.quote || { title: "Estimate", cols: { item: true, qty: true, price: true, tax: true, amount: true }, desc: true, subtotal: true },
      invoice: L0.invoice || { title: "Invoice", cols: { item: true, qty: true, price: true, tax: true, amount: true }, desc: true, subtotal: true } };
    const terms = { quote: S.meta.quote_terms || "", invoice: S.meta.invoice_terms || "" };
    let tab = "quote", depPct = S.meta.default_deposit_pct ?? 50;
    const COLS = [["item", "Item"], ["qty", "Qty"], ["price", "Price"], ["tax", "Tax"], ["amount", "Amount"]];
    const ACCENTS = ["#8DC63F", "#1F3D0C", "#2B6CB0", "#B4382B", "#E0A100", "#444444"];
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Estimate & invoice layout</h1></div>
      <div class="layoutgrid"><form class="card" id="wf">
        <div class="seg" role="tablist"><button type="button" data-tab="quote" class="on">Estimates</button><button type="button" data-tab="invoice">Invoices</button></div>
        <div data-pane></div>
        <label class="f">For both</label>
        <label class="check"><input type="checkbox" data-g="logo"> Show the logo at the top</label>
        <label class="check"><input type="checkbox" data-g="contact"> Show the customer's email</label>
        <label class="f">Accent colour</label><div class="swatches">${ACCENTS.map((c) => `<span class="swatch" data-acc="${c}" style="background:${c}" role="button" tabindex="0" aria-label="${c}"></span>`).join("")}</div>
        <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary">Save</button><span class="mini" data-dirty></span></div>
      </form>
      <div class="card prevcard"><h3>Preview<span class="mini" style="margin-left:auto">a recent job, with these settings</span></h3><iframe data-prev title="Preview" sandbox="allow-same-origin"></iframe></div></div>`);
    const form = document.getElementById("wf"), pane = form.querySelector("[data-pane]"), frame = $app.querySelector("[data-prev]");
    let timer = null;
    const preview = () => { clearTimeout(timer); timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/crm/doc-preview", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: tab, layout: L, terms: terms[tab] }) });
        frame.srcdoc = await res.text();
      } catch (e) { frame.srcdoc = `<p style="font:14px sans-serif;padding:16px">${esc(e.message)}</p>`; }
    }, 250); };
    const dirty = () => { form.querySelector("[data-dirty]").textContent = "Not saved yet"; preview(); };
    const drawPane = () => {
      const T = L[tab];
      pane.innerHTML = `<label class="f">Title</label><input class="i" data-t="title" maxlength="40" value="${esc(T.title)}" placeholder="${tab === "quote" ? "Estimate" : "Invoice"}">
        <label class="f">Columns</label><div class="colpick">${COLS.map(([k, l]) => `<label class="check"><input type="checkbox" data-col="${k}" ${T.cols[k] ? "checked" : ""}> ${l}</label>`).join("")}</div>
        <p class="mini" style="margin-top:2px">Turn off Price and Amount to show a lump-sum ${tab === "quote" ? "estimate" : "invoice"} with just the total. Turn them all off to hide the item list.</p>
        <label class="check"><input type="checkbox" data-t="desc" ${T.desc ? "checked" : ""}> Show the ${tab === "quote" ? "job description" : "work done"} above the items</label>
        <label class="check"><input type="checkbox" data-t="subtotal" ${T.subtotal ? "checked" : ""}> Show the subtotal line</label>
        <label class="f">Printed at the bottom of every ${tab === "quote" ? "estimate" : "invoice"}</label><textarea class="i" data-terms rows="4">${esc(terms[tab])}</textarea>
        ${tab === "quote" ? `<label class="f">Deposit when the customer approves</label><div style="display:flex;align-items:center;gap:8px"><input class="i" data-dep type="number" min="0" max="100" step="5" value="${esc(depPct)}" style="max-width:110px"><span>% of the estimate</span></div>
          <p class="mini" style="margin-top:4px">Customers who approve online go straight to paying it (card or bank), or can pay later. 0 turns it off. Change or turn it off for one job from its Estimate &amp; invoice card.</p>` : ""}`;
      pane.querySelector("[data-t=title]").addEventListener("input", (e) => { T.title = e.target.value.trim() || (tab === "quote" ? "Estimate" : "Invoice"); dirty(); });
      pane.querySelectorAll("[data-col]").forEach((c) => c.addEventListener("change", () => { T.cols[c.dataset.col] = c.checked; dirty(); }));
      pane.querySelectorAll("input[type=checkbox][data-t]").forEach((c) => c.addEventListener("change", () => { T[c.dataset.t] = c.checked; dirty(); }));
      pane.querySelector("[data-terms]").addEventListener("input", (e) => { terms[tab] = e.target.value; dirty(); });
      const dEl = pane.querySelector("[data-dep]"); if (dEl) dEl.addEventListener("input", () => { depPct = dEl.value; form.querySelector("[data-dirty]").textContent = "Not saved yet"; });
    };
    form.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => {
      tab = b.dataset.tab; form.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x === b)); drawPane(); preview();
    }));
    form.querySelectorAll("[data-g]").forEach((c) => { c.checked = !!L[c.dataset.g]; c.addEventListener("change", () => { L[c.dataset.g] = c.checked; dirty(); }); });
    const markAcc = () => form.querySelectorAll("[data-acc]").forEach((s) => s.classList.toggle("on", s.dataset.acc === L.accent));
    form.querySelectorAll("[data-acc]").forEach((s) => { const pick = () => { L.accent = s.dataset.acc; markAcc(); dirty(); }; s.addEventListener("click", pick); s.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } }); });
    markAcc(); drawPane(); preview();
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await api("/settings", { method: "PATCH", body: { doc_layout: L, quote_terms: terms.quote, invoice_terms: terms.invoice, default_deposit_pct: Number(depPct) || 0 } }); await loadMeta(); form.querySelector("[data-dirty]").textContent = ""; toast("Saved"); }
      catch (err) { toast(err.message); }
    });
  }

  /* ---------- forms: library, setup, filling ---------- */
  const scripts = {};
  const loadScript = (src) => (scripts[src] ||= new Promise((ok, no) => { const t = document.createElement("script"); t.src = src; t.onload = ok; t.onerror = () => no(new Error("Couldn't load " + src)); document.head.appendChild(t); }));
  async function pdfLibs() {
    await Promise.all([loadScript("/crm/vendor/pdf-lib.min.js"), loadScript("/crm/vendor/pdf.min.js")]);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "/crm/vendor/pdf.worker.min.js";
    return { PDFLib: window.PDFLib, pdfjs: window.pdfjsLib };
  }
  // What a blank can be filled with.
  const SOURCES = [
    ["Job", [["job_no", "Job #"], ["today", "Today's date"], ["site_address", "Job address (full)"], ["street", "Job street"], ["city", "Job city"], ["state", "Job state"], ["zip", "Job ZIP"],
      ["description", "Job description"], ["work_done", "Work done"], ["category", "Job category"], ["po_number", "PO #"], ["next_visit", "Next booking date"], ["next_tech", "Tech on next booking"],
      ["completion_date", "Completed date"], ["total", "Job total"]]],
    ["Customer", [["customer_name", "Customer name"], ["first_name", "Customer first name"], ["last_name", "Customer last name"], ["customer_phone", "Customer phone"],
      ["customer_email", "Customer email"], ["billing_address", "Billing / mailing address"], ["contact_name", "Job contact name"], ["contact_phone", "Job contact phone"], ["contact_email", "Job contact email"]]],
    ["Permit", [["permit_no", "Permit #"], ["county", "County"], ["system_type", "System type"], ["permit_date", "Permit date"], ["inspector", "Inspector"], ["inspector_type", "Inspector type"], ["permit_status", "Permit status"]]],
    ["Permit application", [["owner_of_record", "Applicant / owner of record"], ["owner_mailing", "Owner mailing address (full)"], ["owner_street", "Owner mailing street"],
      ["owner_city", "Owner city"], ["owner_state", "Owner state"], ["owner_zip", "Owner ZIP"], ["parcel_id", "Parcel ID"], ["legal", "Legal description"], ["str", "Section-Township-Range"],
      ["section", "Section"], ["township", "Township"], ["range", "Range"], ["lot_sqft", "Lot size (sq ft)"], ["lot_acres", "Lot size (acres)"], ["parcel_county", "County (from parcel)"],
      ["prop_street", "Property street (county)"], ["prop_city", "Property city (county)"], ["prop_zip", "Property ZIP (county)"],
      ["agent_name", "Agent name"], ["agent_phone", "Agent phone"], ["agent_email", "Agent email"], ["submitted_by", "Submitted by"], ["submitted_title", "Submitted by title"], ["app_date", "Date permit was started"]]],
    ["Company", [["company_name", "Septic Specialists LLC"], ["company_phone", "Company phone"], ["company_email", "Company email"], ["company_web", "Company website"], ["my_name", "Name of who fills it"]]],
    ["Other", [["ask", "Fill in when filling"], ["fixed", "Fixed text (type it)"], ["check", "Always ticked"], ["none", "Leave blank"]]],
  ];
  const SRC_LABEL = Object.fromEntries(SOURCES.flatMap(([, l]) => l));
  const srcOpts = (sel, isCheck) => SOURCES.map(([g, list]) => `<optgroup label="${g}">${list.filter(([k]) => isCheck ? ["ask", "check", "none"].includes(k) : k !== "check")
    .map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(l)}</option>`).join("")}</optgroup>`).join("");
  const mdY = (s) => { if (!s) return ""; const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : String(s); };
  function jobValues(d) {
    const j = d.job, c = d.customer || {}, p = d.permit || {};
    const jc = d.contacts.find((x) => x.type === "JOB") || d.contacts[0] || {};
    const bc = d.contacts.find((x) => x.type === "BILLING") || jc;
    // "2510 Ocie Street, Jacksonville, FL 32207" or "151 Main St, Jacksonville FL 32207" or "…, Jacksonville FL"
    const parts = String(j.site_address || "").replace(/,?\s*(USA|United States)$/i, "").split(",").map((x) => x.trim()).filter(Boolean);
    let city = "", st = "", zip = "";
    const tail = parts.length > 1 ? parts[parts.length - 1] : "";
    let m = tail.match(/^([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/);
    if (m && parts.length > 2) { city = parts[parts.length - 2]; st = m[1]; zip = m[2] || ""; }
    else if ((m = tail.match(/^(.*?)\s+([A-Za-z]{2})\s*(\d{5}(?:-\d{4})?)?$/))) { city = m[1]; st = m[2]; zip = m[3] || ""; }
    else if (tail) city = tail;
    const sz = [null, st.toUpperCase(), zip];
    const cname = c.name || [bc.first, bc.last].filter(Boolean).join(" ");
    const [first, ...rest] = (bc.first || bc.last) ? [bc.first || "", bc.last || ""] : cname.includes(",") ? cname.split(",").map((x) => x.trim()).reverse() : cname.split(" ");
    const upcoming = d.visits.filter((v) => v.start_at.slice(0, 10) >= today()).sort((a, b) => a.start_at.localeCompare(b.start_at))[0];
    const cat = catOf(j.category_id);
    return {
      job_no: String(j.job_no || ""), today: mdY(today()), site_address: j.site_address || "", street: parts[0] || "", city, state: sz[1] || (city ? "FL" : ""), zip: sz[2] || "", description: j.description || "", work_done: j.work_done || "", category: cat ? cat.name : "",
      po_number: j.po_number || "", next_visit: upcoming ? mdY(upcoming.start_at) : "", next_tech: upcoming ? upcoming.staff || "" : "", completion_date: mdY(j.completion_date),
      total: d.billing && d.billing.totals.total ? money(d.billing.totals.total) : "",
      customer_name: cname, first_name: first || "", last_name: Array.isArray(rest) ? rest.join(" ") : rest || "",
      customer_phone: bc.mobile || bc.phone || c.mobile || c.phone || "", customer_email: bc.email || c.email || "", billing_address: j.billing_address || c.billing_address || c.address || j.site_address || "",
      contact_name: [jc.first, jc.last].filter(Boolean).join(" "), contact_phone: jc.mobile || jc.phone || "", contact_email: jc.email || "",
      permit_no: p.permit_no || "", county: p.county || "", system_type: p.system_type || "", permit_date: mdY(p.permit_date), inspector: p.inspector || "", inspector_type: p.inspector_type || "", permit_status: p.status || "",
      ...(() => { const a = (d.parcel && d.parcel.parcel) || {}, ag = agentInfo(); return {
        owner_of_record: a.owner || "", owner_mailing: a.owner_address || "", owner_street: a.owner_street || "", owner_city: a.owner_city || "", owner_state: a.owner_state || "", owner_zip: a.owner_zip || "",
        parcel_id: a.parcel_id || "", legal: a.legal || "", str: [a.section, a.township, a.range].filter(Boolean).join("-"), section: a.section || "", township: a.township || "", range: a.range || "",
        lot_sqft: a.lot_sqft ? Number(a.lot_sqft).toLocaleString("en-US") : "", lot_acres: a.lot_sqft ? (a.lot_sqft / 43560).toFixed(2) : "", parcel_county: a.county || p.county || "",
        prop_street: a.site_street || "", prop_city: a.site_city || "", prop_zip: a.site_zip || "",
        agent_name: ag.name, agent_phone: ag.phone, agent_email: ag.email, submitted_by: ag.submitted_by, submitted_title: ag.title, app_date: mdY(p.created_at || today()) }; })(),
      company_name: "Septic Specialists LLC", company_phone: "(904) 999-0087", company_email: "info@septicspecialistsllc.com", company_web: "septicspecialistsllc.com", my_name: S.me.name,
    };
  }
  // Best guess at what a fillable PDF field is for, from its name.
  function guessSource(name, type) {
    const n = String(name || "").toLowerCase().replace(/[_\-.\[\]0-9]+/g, " ");
    if (type === "check") return "ask";
    const R = [[/sign/, "none"], [/agent.*(phone|tel)/, "agent_phone"], [/agent.*mail/, "agent_email"], [/agent/, "agent_name"],
      [/submit.*title|\btitle\b/, "submitted_title"], [/submit/, "submitted_by"], [/parcel|property\s*id|\bpin\b|tax\s*id|re\s*#/, "parcel_id"], [/legal/, "legal"],
      [/\bsec(tion)?\b/, "section"], [/township|\btwp\b/, "township"], [/\brange\b|\brng\b/, "range"], [/acre/, "lot_acres"], [/lot\s*(size|area)|sq\s*f/, "lot_sqft"],
      [/(owner|applicant).*(phone|tel|cell)/, "customer_phone"], [/(owner|applicant).*mail.*addr|(owner|applicant).*addr/, "owner_mailing"], [/(owner|applicant).*e-?mail/, "customer_email"],
      [/(owner|applicant).*city/, "owner_city"], [/(owner|applicant).*state/, "owner_state"], [/(owner|applicant).*zip/, "owner_zip"], [/applicant|owner/, "owner_of_record"], [/permit/, "permit_no"], [/job\s*(no|num|#)|work order/, "job_no"], [/e-?mail/, "customer_email"], [/phone|tel|cell|mobile/, "customer_phone"],
      [/county/, "county"], [/zip|postal/, "zip"], [/\bcity\b/, "city"], [/\bstate\b|\bst\b/, "state"], [/date/, "app_date"],
      [/contractor|company|business|firm/, "company_name"], [/first\s*name/, "first_name"], [/last\s*name/, "last_name"],
      [/customer|client|\bname\b/, "customer_name"], [/mail(ing)?\s*addr|billing/, "billing_address"],
      [/address|street|site|property|location/, "site_address"], [/system|tank\s*type|atu/, "system_type"], [/inspector/, "inspector"]];
    for (const [re, src] of R) if (re.test(n)) return src;
    return "ask";
  }
  const pretty = (n) => String(n || "").replace(/\[\d+\]/g, "").split(".").pop().replace(/[_\-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim() || "Field";
  const toPdfText = (v) => String(v ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/→/g, "->").replace(/…/g, "...").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");
  async function formBytes(id) {
    const res = await fetch(`/api/crm/forms/${id}/pdf`, { credentials: "same-origin" });
    if (!res.ok) throw new Error("Couldn't load the form.");
    return new Uint8Array(await res.arrayBuffer());
  }
  // Read a PDF's pages and its fillable fields (names, types, positions).
  async function readPdf(bytes, scale) {
    const { pdfjs } = await pdfLibs();
    const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    const pages = [], acro = new Map();
    for (let i = 1; i <= doc.numPages; i++) {
      const pg = await doc.getPage(i);
      const vp = pg.getViewport({ scale: typeof scale === "function" ? scale(pg.getViewport({ scale: 1 })) : scale || 1 });
      pages.push({ pg, vp });
      for (const a of await pg.getAnnotations()) {
        if (a.subtype !== "Widget" || !a.fieldName) continue;
        const type = a.checkBox ? "check" : a.radioButton ? "radio" : a.fieldType === "Ch" ? "choice" : a.fieldType === "Tx" ? "text" : a.fieldType === "Btn" ? "button" : "text";
        if (type === "button") continue;
        const r = acro.get(a.fieldName) || { name: a.fieldName, type, widgets: [], options: a.options ? a.options.map((o) => o.displayValue || o.exportValue) : [] };
        r.widgets.push({ page: i - 1, rect: a.rect });
        acro.set(a.fieldName, r);
      }
    }
    return { doc, pages, acro: [...acro.values()] };
  }
  async function buildPdf(form, values, extra = {}) {
    const { PDFLib } = await pdfLibs();
    const pdf = await PDFLib.PDFDocument.load(await formBytes(form.id), { ignoreEncryption: true });
    const font = await pdf.embedFont(PDFLib.StandardFonts.Helvetica);
    const f = pdf.getForm();
    for (const fld of form.fields.filter((x) => x.kind === "acro")) {
      const v = values[fld.id];
      let field; try { field = f.getField(fld.name); } catch { continue; }
      try { // (instanceof, not constructor names: the minified library renames its classes)
        if (field instanceof PDFLib.PDFCheckBox) { v ? field.check() : field.uncheck(); }
        else if (field instanceof PDFLib.PDFRadioGroup) { if (v && field.getOptions().includes(v)) field.select(v); }
        else if (field instanceof PDFLib.PDFDropdown) { if (v) { if (field.getOptions().includes(v) || field.isEditable()) field.select(v); } }
        else if (field instanceof PDFLib.PDFOptionList) { if (v && field.getOptions().includes(v)) field.select(v); }
        else if (field instanceof PDFLib.PDFTextField) { let t = toPdfText(v); const max = field.getMaxLength(); if (max && t.length > max) t = t.slice(0, max); field.setText(t || undefined); }
      } catch (e) { console.warn("field", fld.name, e); }
    }
    try { f.updateFieldAppearances(font); f.flatten(); } catch (e) { console.warn("flatten", e); }
    // Flattening removes the fill-in boxes but leaves the pages pointing at them; drop those dead links.
    for (const pg of pdf.getPages()) {
      const annots = pg.node.lookup(PDFLib.PDFName.of("Annots"));
      if (!(annots instanceof PDFLib.PDFArray)) continue;
      for (let i = annots.size() - 1; i >= 0; i--) { const r = annots.get(i); if (r instanceof PDFLib.PDFRef && !pdf.context.lookup(r)) annots.remove(i); }
      if (annots.size() === 0) pg.node.delete(PDFLib.PDFName.of("Annots"));
    }
    // Copy the pages into a fresh file so the removed form fields don't leave broken references behind.
    const clean = await PDFLib.PDFDocument.create();
    (await clean.copyPages(pdf, pdf.getPageIndices())).forEach((pg) => clean.addPage(pg));
    const cfont = await clean.embedFont(PDFLib.StandardFonts.Helvetica);
    const pages = clean.getPages();
    for (const fld of form.fields.filter((x) => x.kind === "box")) {
      const t = toPdfText(values[fld.id]); const pg = pages[fld.page || 0];
      if (!t || !pg) continue;
      const size = fld.size || 10;
      pg.drawText(t, { x: fld.x, y: fld.y - size, size, font: cfont, maxWidth: fld.w || 200, lineHeight: size * 1.18, color: PDFLib.rgb(0.05, 0.1, 0.35) });
    }
    if (extra.parcel) await window.SitePlan.toPdf(PDFLib, clean, window.SitePlan.layout(extra.parcel, extra.parcel.plan, agentInfo(), extra.date));
    return clean.save();
  }

  async function showForms() {
    $app.innerHTML = shell("more", loading());
    const d = await api("/forms?all=1");
    const byCat = {};
    d.forms.forEach((f) => (byCat[f.category || "Other"] ||= []).push(f));
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Forms</h1><div class="grow"></div><button class="btn primary" data-up>${I.plus} Upload a form</button></div>
      <p class="mini" style="margin:-6px 0 12px">Upload a PDF (or a photo of a paper form), then tell it what goes in each blank. On any job, tap <b>Form</b> in the diary to fill it from the job.</p>
      ${d.forms.length ? Object.entries(byCat).map(([cat, list]) => `<h3 style="margin:14px 0 8px">${esc(cat)}</h3><div class="jlist two">${list.map((f) => {
        const acro = f.fields.filter((x) => x.kind === "acro").length, box = f.fields.filter((x) => x.kind === "box").length, set = f.fields.filter((x) => x.source && x.source !== "ask" && x.source !== "none").length;
        return `<a class="jr" href="#/form/${f.id}" style="${f.active ? "" : "opacity:.55"}"><div class="bd"><div class="nm">${esc(f.name)}</div>
          <div class="sub">${f.pages ? f.pages + " page" + (f.pages > 1 ? "s" : "") + " · " : ""}${acro ? acro + " fillable blanks" : ""}${acro && box ? " + " : ""}${box ? box + " text boxes" : ""}${!acro && !box ? "Not set up yet" : ` · ${set} filled from the job`}</div></div>
          <div class="rt">${f.active ? "" : `<span class="pill st-unsuccessful">Hidden</span>`}<span class="btn small ghost">Set up</span></div></a>`; }).join("")}</div>`).join("")
        : `<div class="empty">No forms yet. Upload your first one: a DOH application, operating permit, ATU agreement, checklist…</div>`}`);
    $app.querySelector("[data-up]").addEventListener("click", () => sheet("Upload a form", `
      <label class="f" style="margin-top:0">Form name</label><input class="i" name="name" placeholder="e.g. DOH Application for Construction Permit" required>
      <label class="f">Category</label><select class="i" name="category">${opts(d.categories, "Permits")}</select>
      <label class="f">File</label><input class="i" type="file" name="file" accept="application/pdf,image/jpeg,image/png" required>
      <p class="mini">A fillable PDF works best (its blanks are found automatically). For a scan or photo you place text boxes where the writing goes.</p>`, {
      submitLabel: "Upload", submit: async (f, form) => {
        const file = form.querySelector("[name=file]").files[0];
        if (!file) throw new Error("Pick the file.");
        const { PDFLib } = await pdfLibs();
        let bytes = new Uint8Array(await file.arrayBuffer()), pages = 1;
        if (/^image\//.test(file.type)) { // photo of a paper form → one-page PDF
          const pdf = await PDFLib.PDFDocument.create();
          const img = file.type === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
          const sc = Math.min(612 / img.width, 792 / img.height, 1);
          const pg = pdf.addPage([img.width * sc, img.height * sc]); pg.drawImage(img, { x: 0, y: 0, width: img.width * sc, height: img.height * sc });
          bytes = await pdf.save();
        } else { try { pages = (await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount(); } catch { throw new Error("That PDF couldn't be opened. Try saving it again as a PDF."); } }
        const fd = new FormData(); fd.append("name", f.name); fd.append("category", f.category); fd.append("pages", pages);
        fd.append("file", new Blob([bytes], { type: "application/pdf" }), "form.pdf");
        const r = await api("/forms", { method: "POST", raw: fd });
        location.hash = `#/form/${r.id}`;
      } }));
  }

  async function showFormSetup(id) {
    $app.innerHTML = shell("more", loading(), { wide: true });
    const [list] = await Promise.all([api("/forms?all=1"), pdfLibs()]);
    const form = list.forms.find((f) => f.id === id);
    if (!form) { $app.innerHTML = shell("more", `<div class="empty">Form not found.</div>`); return; }
    const bytes = await formBytes(id);
    const W = Math.min(820, window.innerWidth - (window.innerWidth > 1100 ? 470 : 40));
    const P = await readPdf(bytes, (vp1) => W / vp1.width);
    // Merge saved setup with what's in the PDF.
    const saved = new Map(form.fields.filter((x) => x.kind === "acro").map((x) => [x.name, x]));
    let fields = P.acro.map((a, i) => ({ id: saved.get(a.name)?.id || "a" + i, kind: "acro", name: a.name, type: a.type, label: saved.get(a.name)?.label || "",
      source: saved.get(a.name)?.source || guessSource(a.name, a.type), text: saved.get(a.name)?.text || "", widgets: a.widgets, options: a.options }));
    fields = fields.concat(form.fields.filter((x) => x.kind === "box"));
    let addMode = false, sel = null;
    const fieldRow = (x) => `<div class="fr ${sel === x.id ? "sel" : ""}" data-f="${esc(x.id)}">
      <div class="frh"><b>${esc(x.label || (x.kind === "box" ? "Text box" : pretty(x.name)))}</b><span class="mini">${x.kind === "box" ? `page ${x.page + 1}` : esc(x.type === "check" ? "checkbox" : x.type)}</span>
        ${x.kind === "box" ? `<button type="button" class="iconbtn" data-del="${esc(x.id)}" aria-label="Remove">${I.trash}</button>` : ""}</div>
      <select class="i" data-src="${esc(x.id)}">${srcOpts(x.source, x.type === "check")}</select>
      ${x.source === "fixed" ? `<input class="i" data-text="${esc(x.id)}" value="${esc(x.text || "")}" placeholder="Text to always put here (e.g. license #)">` : ""}
      <input class="i lbl" data-label="${esc(x.id)}" value="${esc(x.label || "")}" placeholder="Label shown when filling${x.kind === "acro" ? ` (${esc(pretty(x.name))})` : ""}">
      ${x.kind === "box" ? `<div class="bx"><label>Size <input class="i" data-size="${esc(x.id)}" type="number" min="6" max="24" value="${x.size || 10}"></label><label>Width <input class="i" data-w="${esc(x.id)}" type="number" min="20" max="600" value="${Math.round(x.w || 200)}"></label></div>` : ""}</div>`;
    $app.innerHTML = shell("more", `<a class="back" href="#/forms">${I.left} Forms</a>
      <div class="fsetup"><div class="fprev">${P.pages.map((p, i) => `<div class="fpage" data-p="${i}" style="width:${p.vp.width}px;height:${p.vp.height}px"><canvas width="${Math.floor(p.vp.width)}" height="${Math.floor(p.vp.height)}"></canvas><div class="fov" data-ov="${i}"></div></div>`).join("")}</div>
        <div class="fside"><div class="card">
          <label class="f" style="margin-top:0">Form name</label><input class="i" id="fname" value="${esc(form.name)}">
          <div class="grid2"><div><label class="f">Category</label><select class="i" id="fcat">${opts(list.categories, form.category)}</select></div>
            <div><label class="f">Show on jobs</label><select class="i" id="fact">${opts([{ id: 1, name: "Yes" }, { id: 0, name: "No (hidden)" }], form.active)}</select></div></div>
          <div class="fbtns"><button class="btn ${addMode ? "dark" : "ghost"}" id="addbox">${I.plus} Add a text box</button><button class="btn primary" id="fsave">Save setup</button></div>
          <div class="mini" id="fhint">${P.acro.length ? `Found ${P.acro.length} fillable blank${P.acro.length > 1 ? "s" : ""}. Click one on the form to find it in the list. ` : "No fillable blanks in this PDF. "}Use <b>Add a text box</b>, then click on the form where writing should go. Drag boxes to move them.</div>
          <div class="fbtns"><input class="i" id="tryno" placeholder="Job # to try it on" inputmode="numeric" style="max-width:170px"><button class="btn ghost" id="try">Try it on a job</button></div>
        </div><div class="flist">${fields.map(fieldRow).join("") || `<div class="none">No blanks yet.</div>`}</div></div></div>`, { wide: true });
    for (let i = 0; i < P.pages.length; i++) { const { pg, vp } = P.pages[i]; pg.render({ canvasContext: $app.querySelector(`[data-p="${i}"] canvas`).getContext("2d"), viewport: vp }); }
    const byId = (fid) => fields.find((x) => x.id === fid);
    const drawOverlays = () => {
      $app.querySelectorAll(".dov").forEach((o) => (o.innerHTML = ""));
      for (const x of fields) {
        if (x.kind === "acro") for (const w of x.widgets || []) {
          const vp = P.pages[w.page].vp; const [x1, y1, x2, y2] = vp.convertToViewportRectangle(w.rect);
          const el = document.createElement("div"); el.className = `fw ${x.source === "ask" ? "ask" : x.source === "none" ? "none" : "set"} ${sel === x.id ? "sel" : ""}`; el.dataset.f = x.id;
          Object.assign(el.style, { left: Math.min(x1, x2) + "px", top: Math.min(y1, y2) + "px", width: Math.abs(x2 - x1) + "px", height: Math.abs(y2 - y1) + "px" });
          el.title = `${pretty(x.name)}: ${SRC_LABEL[x.source] || x.source}`; $app.querySelector(`[data-ov="${w.page}"]`).appendChild(el);
        } else {
          const vp = P.pages[x.page].vp; const [vx, vy] = vp.convertToViewportPoint(x.x, x.y);
          const el = document.createElement("div"); el.className = `fbox ${sel === x.id ? "sel" : ""}`; el.dataset.f = x.id;
          Object.assign(el.style, { left: vx + "px", top: vy + "px", width: (x.w || 200) * vp.scale + "px", fontSize: (x.size || 10) * vp.scale + "px" });
          el.textContent = x.source === "fixed" ? x.text || "Fixed text" : SRC_LABEL[x.source] || "?"; $app.querySelector(`[data-ov="${x.page}"]`).appendChild(el);
        }
      }
    };
    const redrawList = () => { $app.querySelector(".flist").innerHTML = fields.map(fieldRow).join("") || `<div class="none">No blanks yet.</div>`; wireList(); };
    const select = (fid, scroll) => { sel = fid; drawOverlays(); $app.querySelectorAll(".fr").forEach((r) => r.classList.toggle("sel", r.dataset.f === fid));
      if (scroll) { const r = $app.querySelector(`.fr[data-f="${CSS.escape(fid)}"]`); if (r) r.scrollIntoView({ block: "center", behavior: "smooth" }); } };
    const wireList = () => {
      $app.querySelectorAll("[data-src]").forEach((e) => e.addEventListener("change", () => { byId(e.dataset.src).source = e.value; redrawList(); drawOverlays(); }));
      $app.querySelectorAll("[data-text]").forEach((e) => e.addEventListener("input", () => { byId(e.dataset.text).text = e.value; drawOverlays(); }));
      $app.querySelectorAll("[data-label]").forEach((e) => e.addEventListener("input", () => { byId(e.dataset.label).label = e.value; }));
      $app.querySelectorAll("[data-size]").forEach((e) => e.addEventListener("input", () => { byId(e.dataset.size).size = +e.value || 10; drawOverlays(); }));
      $app.querySelectorAll("[data-w]").forEach((e) => e.addEventListener("input", () => { byId(e.dataset.w).w = +e.value || 200; drawOverlays(); }));
      $app.querySelectorAll("[data-del]").forEach((e) => e.addEventListener("click", () => { fields = fields.filter((x) => x.id !== e.dataset.del); redrawList(); drawOverlays(); }));
      $app.querySelectorAll(".fr").forEach((r) => r.addEventListener("focusin", () => select(r.dataset.f)));
    };
    wireList(); drawOverlays();
    $app.querySelector("#addbox").addEventListener("click", (e) => { addMode = !addMode; e.currentTarget.classList.toggle("dark", addMode); e.currentTarget.classList.toggle("ghost", !addMode);
      $app.querySelector(".fprev").classList.toggle("adding", addMode); });
    // Click on the form: pick a blank, or place a new text box. Drag text boxes to move them.
    let drag = null;
    $app.querySelectorAll(".dov").forEach((ov) => {
      ov.addEventListener("pointerdown", (e) => {
        const page = +ov.dataset.ov, vp = P.pages[page].vp, r = ov.getBoundingClientRect();
        const t = e.target.closest("[data-f]");
        if (t && !addMode) {
          select(t.dataset.f, true);
          const x = byId(t.dataset.f);
          if (x && x.kind === "box") { drag = { x, page, vp, r, dx: e.clientX - t.getBoundingClientRect().left, dy: e.clientY - t.getBoundingClientRect().top }; ov.setPointerCapture(e.pointerId); }
          return;
        }
        if (!addMode) return;
        const [px, py] = vp.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top);
        const nb = { id: "b" + Date.now().toString(36), kind: "box", page, x: Math.round(px), y: Math.round(py), w: 200, size: 10, source: "ask", label: "", text: "" };
        fields.push(nb); addMode = false; const ab = $app.querySelector("#addbox"); ab.classList.remove("dark"); ab.classList.add("ghost"); $app.querySelector(".fprev").classList.remove("adding");
        redrawList(); select(nb.id, true);
      });
      ov.addEventListener("pointermove", (e) => {
        if (!drag) return;
        const [px, py] = drag.vp.convertToPdfPoint(e.clientX - drag.r.left - drag.dx, e.clientY - drag.r.top - drag.dy);
        drag.x.x = Math.round(px); drag.x.y = Math.round(py); drawOverlays();
      });
      ov.addEventListener("pointerup", () => { drag = null; });
    });
    const save = async () => {
      await api(`/forms/${id}`, { method: "PATCH", body: { name: $app.querySelector("#fname").value, category: $app.querySelector("#fcat").value, active: $app.querySelector("#fact").value === "1",
        pages: P.pages.length, fields: fields.map(({ widgets, options, ...x }) => x) } });
    };
    $app.querySelector("#fsave").addEventListener("click", async () => { try { await save(); toast("Form saved"); } catch (e) { toast(e.message); } });
    $app.querySelector("#try").addEventListener("click", async () => {
      const no = $app.querySelector("#tryno").value.replace(/\D/g, ""); if (!no) return toast("Enter a job number.");
      try { await save(); const r = await api(`/jobs/no/${no}`); const d = await api(`/jobs/${r.id}`); fillForm({ ...form, fields: fields.map(({ widgets, ...x }) => x) }, d.job, d, () => {}); } catch (e) { toast(e.message); }
    });
  }

  async function pickForm(j, d, done) {
    const r = await api("/forms");
    const byCat = {}; r.forms.forEach((f) => (byCat[f.category || "Other"] ||= []).push(f));
    sheet(`Fill a form · job #${j.job_no}`, `<label class="f">Reports</label><a class="pick" style="text-decoration:none" href="/service/#/inspect/job/${j.id}"><b>ATU biannual inspection</b><small>Florida maintenance report</small></a>` + Object.entries(byCat).map(([c, list]) => `<label class="f">${esc(c)}</label>${list.map((f) => `<button type="button" class="pick" data-fid="${f.id}"><b>${esc(f.name)}</b><small>${f.pages || 1} page${(f.pages || 1) > 1 ? "s" : ""}</small></button>`).join("")}`).join(""), {
      onOpen: (form, close) => form.querySelectorAll("[data-fid]").forEach((b) => b.addEventListener("click", () => { close(); fillForm(r.forms.find((f) => f.id === +b.dataset.fid), j, d, done); })),
    });
  }

  function fillForm(form, j, d, done) {
    const vals = jobValues(d);
    const fields = form.fields.filter((x) => x.source !== "none");
    if (!fields.length) return toast(isOffice() ? "This form isn't set up yet: open it under More → Forms." : "This form isn't set up yet.", 4000);
    const start = (x) => x.source === "check" ? true : x.source === "fixed" ? x.text || "" : x.source === "ask" ? "" : vals[x.source] ?? "";
    const label = (x) => x.label || (x.kind === "box" ? SRC_LABEL[x.source] || "Text" : pretty(x.name));
    const pagesOf = [...new Set(fields.map((x) => (x.kind === "box" ? x.page : 0) ?? 0))];
    const row = (x) => x.type === "check" ? `<label class="check"><input type="checkbox" data-v="${esc(x.id)}" ${start(x) ? "checked" : ""}> ${esc(label(x))}</label>`
      : `<label class="f">${esc(label(x))}${x.source !== "ask" && x.source !== "fixed" ? ` <span class="mini">· ${esc(SRC_LABEL[x.source] || "")}</span>` : ""}</label>
         ${String(start(x)).length > 60 || /description|work_done/.test(x.source) ? `<textarea class="i" data-v="${esc(x.id)}" rows="3">${esc(start(x))}</textarea>` : `<input class="i" data-v="${esc(x.id)}" value="${esc(start(x))}">`}`;
    const asks = fields.filter((x) => x.source === "ask"), filled = fields.filter((x) => x.source !== "ask");
    const planOk = !!(d.parcel && d.parcel.ring);
    const planDefault = planOk && /permit|application|septic|osts|site/i.test(form.name + " " + (form.category || ""));
    const ext = (fm) => (planOk && fm.querySelector("[data-addplan]") && fm.querySelector("[data-addplan]").checked ? { parcel: d.parcel, date: vals.app_date } : {});
    sheet(`${form.name} · job #${j.job_no}`, `
      ${planOk ? `<label class="check" style="margin:0 0 10px"><input type="checkbox" data-addplan ${planDefault ? "checked" : ""}> Add the site plan as the last page</label>` : ""}
      ${asks.length ? `<div class="note-info" style="margin-top:0">${asks.length} blank${asks.length > 1 ? "s" : ""} to fill in. The rest came from the job. Check them, change anything, then save.</div>${asks.map(row).join("")}<hr class="sep">` : `<div class="note-info" style="margin-top:0">Everything below came from the job. Check it, then save.</div>`}
      ${filled.map(row).join("")}`, {
      wide: true, submitLabel: "Save to job",
      extraFoot: `<button type="button" class="btn ghost" data-prev>Preview</button>`,
      onOpen: (fm) => fm.querySelector("[data-prev]").addEventListener("click", async (e) => {
        e.target.disabled = true;
        try { const bytes = await buildPdf(form, collect(fm), ext(fm)); window.open(URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })), "_blank"); }
        catch (err) { toast(err.message); } e.target.disabled = false;
      }),
      submit: async (f, fm) => {
        const bytes = await buildPdf(form, collect(fm), ext(fm));
        const fd = new FormData();
        fd.append("file", new Blob([bytes], { type: "application/pdf" }), `${form.name.replace(/[\\/:*?"<>|]+/g, "-")} - job ${j.job_no} - ${today()}.pdf`);
        fd.append("form_name", form.name);
        await api(`/jobs/${j.id}/files`, { method: "POST", raw: fd });
        toast(`${form.name} saved to job #${j.job_no}`); done();
      },
    });
    function collect(fm) { const v = {}; fm.querySelectorAll("[data-v]").forEach((e) => (v[e.dataset.v] = e.type === "checkbox" ? e.checked : e.value)); return v; }
  }

  /* ---------- texts ---------- */
  async function showTexts(params) {
    const view = params.get("view") || "unread";
    const tabs = [["unread", "New replies"], ["unmatched", "Not on a job"], ["all", "All texts"]];
    $app.innerHTML = shell("texts", `<div class="pagehead"><h1>Texts</h1></div>
      ${S.meta.sms_enabled ? "" : `<div class="note-info">Texting through Twilio isn't connected yet${isAdmin() ? ` — see <a href="#/texting">More → Texting</a>` : ""}. Texts sent from phones still show here.</div>`}
      <div class="chips">${tabs.map(([v, l]) => `<a class="chip ${view === v ? "on" : ""}" href="#/texts?view=${v}">${l}</a>`).join("")}</div><div id="list">${loading()}</div>`);
    const d = await api(`/texts?view=${view}`);
    const box = document.getElementById("list"); if (!box) return;
    box.innerHTML = d.texts.length ? `<div class="jlist">${d.texts.map((t) => {
      const inbound = t.direction === "in";
      return `<div class="jr txt ${inbound ? "in" : ""} ${t.unread ? "unread" : ""}"><div class="bd">
        <div class="nm">${inbound ? `From ${esc(t.from_addr)}` : `To ${esc(t.to_addr)}`}${t.customer ? ` · ${esc(t.customer)}` : ""}${t.job_no ? ` · <a href="#/job/${t.job_id}">job #${esc(t.job_no)}</a>` : ` · <b class="overdue">not on a job</b>`}</div>
        <div class="msgb">${esc(t.body || "")}${t.attachments ? `<div class="mini">📷 ${JSON.parse(t.attachments).length} photo(s)</div>` : ""}</div>
        <div class="mini">${esc(when(t.sent_at))}${!inbound && t.sent_by ? ` · ${esc(t.sent_by)}` : ""}${!inbound && t.status ? ` · ${esc(t.status)}` : ""}${t.via === "phone" ? " · from phone" : ""}</div></div>
        <div class="rt">${t.job_id ? `<a class="btn small dark" href="#/job/${t.job_id}">Open job</a>` : `<button class="btn small primary" data-move="${t.id}">Move to job #</button>`}
          ${t.unread ? `<button class="btn small ghost" data-read="${t.id}">Mark read</button>` : ""}</div></div>`; }).join("")}</div>`
      : `<div class="empty">${{ unread: "No new replies.", unmatched: "Every text is on a job.", all: "No texts yet." }[view]}</div>`;
    box.querySelectorAll("[data-read]").forEach((b) => b.addEventListener("click", async () => { await api(`/texts/${b.dataset.read}`, { method: "PATCH", body: { read: true } }); await loadMeta(); showTexts(params); }));
    box.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => sheet("Move text to a job", `<label class="f" style="margin-top:0">Job number</label><input class="i" name="job_no" inputmode="numeric" placeholder="e.g. 1451" required>
      <p class="mini">Other texts from the same number come along, and future texts from it will go to that job too.</p>`, {
      submitLabel: "Move", submit: async (f) => { const r = await api(`/texts/${b.dataset.move}`, { method: "PATCH", body: { job_no: f.job_no, read: true } }); toast("Moved"); location.hash = `#/job/${r.job_id}`; } })));
  }

  /* ---------- work tracking ---------- */
  function showTeam() {
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Team</h1><button class="btn ghost" data-wt>Work types</button></div>
      <p class="mini" style="margin-top:-6px">How much work each person did, by day, week or month. Tap someone for their board.</p><div id="ws"></div>`, { wide: true });
    window.WorkStats.team(document.getElementById("ws"), { onPick: (id) => (location.hash = `#/team/${id}`) });
    $app.querySelector("[data-wt]").addEventListener("click", async () => {
      const r = await api(`/stats/team?period=day`);
      sheet("Work types", `<p class="mini" style="margin-top:0">Which job categories count as installs, service calls and pump-outs.</p>
        ${r.categories.map((c) => `<div class="grid2" style="align-items:center"><div><b>${esc(c.name)}</b></div><select class="i" name="c${c.id}">${opts(Object.entries(r.types).map(([id, name]) => ({ id, name })), c.type)}</select></div>`).join("")}`, {
        submitLabel: "Save",
        submit: async (f) => {
          const map = {}; for (const [k, v] of Object.entries(f)) map[k.slice(1)] = v;
          await api("/stats/work-types", { method: "PUT", body: { map } }); toast("Saved"); showTeam();
        },
      });
    });
  }
  function showTeamMember(id) {
    const st = (S.meta.staff || []).find((x) => x.id === id);
    $app.innerHTML = shell("more", `<a class="back" href="#/team">${I.left} Team</a><div class="pagehead"><h1>${esc(st ? st.name : "Employee")}</h1></div><div id="ws"></div>`, { wide: true });
    window.WorkStats.board(document.getElementById("ws"), { staffId: id, jobHref: (jid) => `#/job/${jid}` });
  }
  function showProgress() {
    $app.innerHTML = shell("progress", `<div class="pagehead"><h1>My progress</h1></div><div id="ws"></div>`, { wide: true });
    window.WorkStats.board(document.getElementById("ws"), { jobHref: (jid) => `#/job/${jid}` });
  }

  /* ---------- suppliers: sand pits & dump stations (truck receipts) ---------- */
  async function showSuppliers() {
    $app.innerHTML = shell("more", `<div class="empty">Loading…</div>`);
    const [{ suppliers }, setup] = await Promise.all([api("/suppliers?all=1"), api("/driver/setup")]);
    const row = (x) => `<button class="row" data-sup="${x.id}" style="width:100%;text-align:left"><span><b>${esc(x.name)}</b>${x.active ? "" : " <small>(hidden)</small>"}<br>
      <small>${x.kind === "dump" ? "Dump station" : "Sand pit"}${x.email ? " · " + esc(x.email) : " · no email"}${x.phone ? " · " + esc(x.phone) : ""}</small></span>›</button>`;
    const pits = suppliers.filter((x) => x.kind === "pit"), dumps = suppliers.filter((x) => x.kind === "dump");
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Suppliers</h1><button class="btn primary" data-addsup>${I.plus} Add supplier</button></div>
      <p class="mini" style="margin-top:-6px">Drivers pick these on truck receipts. Receipts are emailed to the supplier's email.</p>
      <div class="card"><h3>Sand pits</h3><div class="list">${pits.map(row).join("") || `<div class="none">No sand pits yet.</div>`}</div></div>
      <div class="card"><h3>Dump stations</h3><div class="list">${dumps.map(row).join("") || `<div class="none">No dump stations yet.</div>`}</div></div>
      <div class="card"><h3>Receipt lists</h3><form id="ropt"><div class="grid2">
        <div><label class="f">Materials (one per line; Sand is the default)</label><textarea class="i" name="materials" rows="7">${esc(setup.materials.join("\n"))}</textarea></div>
        <div><label class="f">Truck numbers (one per line)</label><textarea class="i" name="trucks" rows="7">${esc(setup.trucks.join("\n"))}</textarea></div></div>
        <button class="btn primary" style="margin-top:10px">Save lists</button></form></div>`);
    const edit = (x) => sheet(x ? x.name : "Add supplier", `
      <label class="f">Type</label><select class="i" name="kind">${opts([{ id: "pit", name: "Sand pit" }, { id: "dump", name: "Dump station" }], x ? x.kind : "pit")}</select>
      <label class="f">Name</label><input class="i" name="name" value="${esc(x ? x.name : "")}" required>
      <label class="f">Email (receipts are sent here; separate several with commas)</label><input class="i" name="email" value="${esc(x ? x.email || "" : "")}" inputmode="email">
      <div class="grid2"><div><label class="f">Phone</label><input class="i" name="phone" value="${esc(x ? x.phone || "" : "")}" inputmode="tel"></div>
        <div><label class="f">Address</label><input class="i" name="address" value="${esc(x ? x.address || "" : "")}"></div></div>
      <label class="f">Notes</label><textarea class="i" name="notes" rows="2">${esc(x ? x.notes || "" : "")}</textarea>
      ${x ? `<label class="check" style="margin-top:10px"><input type="checkbox" name="active" ${x.active ? "checked" : ""}> Show to drivers</label>` : ""}`, {
      submitLabel: x ? "Save" : "Add supplier",
      submit: async (f) => {
        const body = { ...f, active: x ? f.active === "on" : true };
        await api(x ? `/suppliers/${x.id}` : "/suppliers", { method: x ? "PATCH" : "POST", body });
        toast("Saved"); showSuppliers();
      },
    });
    $app.querySelector("[data-addsup]").addEventListener("click", () => edit(null));
    $app.querySelectorAll("[data-sup]").forEach((b) => b.addEventListener("click", () => edit(suppliers.find((x) => x.id === +b.dataset.sup))));
    document.getElementById("ropt").addEventListener("submit", async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try { await api("/receipt-options", { method: "PUT", body: { materials: f.materials.split("\n"), trucks: f.trucks.split("\n") } }); toast("Saved"); } catch (err) { toast(err.message); }
    });
  }

  function showApplicant() {
    const a = agentInfo();
    const row = (k, l, extra = "") => `<label class="f">${l}</label><input class="i" name="${k}" value="${esc(a[k] || "")}" ${extra}>`;
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Permit applications</h1></div>
      <div class="card" style="max-width:620px"><p class="mini" style="margin-top:0">Used on every new permit: the <b>applicant</b> is always the owner of record from the county parcel records (not the customer). These fill the agent and "submitted by" blanks, and the date is the day the permit was started.</p>
      <form id="agf">${row("name", "Agent name")}<div class="grid2">${row("phone", "Agent phone", 'inputmode="tel"')}${row("email", "Agent email", 'type="email"')}</div>
        <div class="grid2">${row("submitted_by", "Submitted by")}${row("title", "Title")}</div>
        ${row("address", "Mailing address on the application (office)")}
        <button class="btn primary" style="margin-top:12px">Save</button></form></div>
      ${isAdmin() ? `<div class="card" style="max-width:620px"><h3>Signature</h3><p class="mini" style="margin-top:0">Signed on the SIGNATURE line of every DEP 4015 application packet. Sign with your finger or mouse, or upload a picture of your signature (dark ink on white paper works best).</p>
        <div class="sigbox"><canvas id="sigc" width="900" height="240" aria-label="Signature pad"></canvas><div class="sigline">Sign above the line</div></div>
        <div class="btns" style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn ghost small" id="sigclr">Clear</button>
          <label class="btn ghost small" style="cursor:pointer">Upload a picture<input type="file" accept="image/*" id="sigup" hidden></label>
          <button type="button" class="btn primary small" id="sigsave">Save signature</button><button type="button" class="btn ghost small" id="sigdel">Remove saved signature</button></div>
        <div class="mini" id="sigmsg" style="margin-top:6px"></div></div>` : ""}`);
    if (isAdmin()) signaturePad();
    document.getElementById("agf").addEventListener("submit", async (e) => {
      e.preventDefault();
      try { await api("/settings", { method: "PATCH", body: { agent: Object.fromEntries(new FormData(e.target)) } }); await loadMeta(); toast("Saved"); } catch (err) { toast(err.message); }
    });
  }

  async function signaturePad() {
    const c = document.getElementById("sigc"), ctx = c.getContext("2d"), msg = document.getElementById("sigmsg");
    let drawn = false, last = null;
    const reset = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); drawn = false; };
    reset();
    try { const r = await api("/signature"); if (r.signature) { const im = new Image(); im.onload = () => { reset(); const h = c.height * 0.8, w = Math.min(c.width, (im.width / im.height) * h); ctx.drawImage(im, 10, (c.height - h) / 2, w, h); drawn = true; }; im.src = r.signature; msg.textContent = "Your saved signature is shown."; } else msg.textContent = "No signature saved yet."; } catch {}
    const pos = (e) => { const b = c.getBoundingClientRect(); return [((e.clientX - b.left) / b.width) * c.width, ((e.clientY - b.top) / b.height) * c.height]; };
    c.addEventListener("pointerdown", (e) => { e.preventDefault(); c.setPointerCapture(e.pointerId); if (!drawn) reset(); last = pos(e); drawn = true; });
    c.addEventListener("pointermove", (e) => {
      if (!last) return; const p = pos(e);
      ctx.strokeStyle = "#0b1f4d"; ctx.lineWidth = 5; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); last = p;
    });
    const up = () => (last = null); c.addEventListener("pointerup", up); c.addEventListener("pointercancel", up);
    document.getElementById("sigclr").addEventListener("click", () => { reset(); msg.textContent = ""; });
    document.getElementById("sigup").addEventListener("change", (e) => {
      const f = e.target.files[0]; if (!f) return; const im = new Image();
      im.onload = () => { reset(); const h = c.height * 0.85, w = Math.min(c.width - 20, (im.width / im.height) * h); ctx.drawImage(im, 10, (c.height - h) / 2, w, h); drawn = true; URL.revokeObjectURL(im.src); msg.textContent = "Check it, then Save signature."; };
      im.src = URL.createObjectURL(f);
    });
    // Save just the ink: crop to what was drawn and make the white background transparent.
    document.getElementById("sigsave").addEventListener("click", async () => {
      if (!drawn) { msg.textContent = "Sign first."; return; }
      const d = ctx.getImageData(0, 0, c.width, c.height), px = d.data; let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4, lum = (px[i] + px[i + 1] + px[i + 2]) / 3;
        if (lum > 200) px[i + 3] = 0; else { px[i + 3] = 255; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 <= x0 || y1 <= y0) { msg.textContent = "Nothing to save — sign first."; return; }
      const out = document.createElement("canvas"); out.width = x1 - x0 + 8; out.height = y1 - y0 + 8;
      const tmp = document.createElement("canvas"); tmp.width = c.width; tmp.height = c.height; tmp.getContext("2d").putImageData(d, 0, 0);
      out.getContext("2d").drawImage(tmp, x0 - 4, y0 - 4, out.width, out.height, 0, 0, out.width, out.height);
      try { await api("/signature", { method: "PUT", body: { signature: out.toDataURL("image/png") } }); msg.textContent = "Saved. It will be on the next application packet."; } catch (err) { msg.textContent = err.message; }
    });
    document.getElementById("sigdel").addEventListener("click", async () => { try { await api("/signature", { method: "PUT", body: { signature: null } }); reset(); msg.textContent = "Removed."; } catch (err) { msg.textContent = err.message; } });
  }

  function showTexting() {
    const on = S.meta.sms_enabled, base = location.origin;
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Texting (Twilio)</h1></div>
      <div class="card"><h3>Status</h3>${on ? `<p><span class="pill st-completed">Connected</span> Texts go out from <b>${esc(S.meta.sms_from || "your Twilio number")}</b>.</p>
          <form id="tt" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><input class="i" name="to" type="tel" placeholder="Your mobile number" style="max-width:240px"><button class="btn primary">Send a test text</button></form>`
        : `<p><span class="pill st-unsuccessful">Not connected</span> Until it is, the Text button opens your phone's Messages app instead.</p>`}</div>
      <div class="card"><h3>In Twilio, set your number's messaging webhooks to</h3>
        <dl class="kv"><dt>A message comes in</dt><dd><code>${esc(base)}/api/crm/public/twilio/sms</code> (HTTP POST)</dd>
        <dt>Status callback</dt><dd><code>${esc(base)}/api/crm/public/twilio/status</code> (sent automatically with each text)</dd></dl>
        <p class="mini" style="margin-top:8px">If you use a Messaging Service, put the incoming URL on the Messaging Service's "Integration" page instead.</p></div>
      ${on && isAdmin() ? `<div class="card" data-hook><h3>Customer replies</h3><div data-hookst class="mini">Checking Twilio…</div></div>` : ""}
      <div class="card"><h3>Cloudflare secrets</h3><p>Add these in Cloudflare → Workers &amp; Pages → septic-specialists-site → Settings → Variables and Secrets (type: Secret). Don't paste them in chat.</p>
        <dl class="kv"><dt>TWILIO_ACCOUNT_SID</dt><dd>Twilio Console home page (starts with AC)</dd><dt>TWILIO_AUTH_TOKEN</dt><dd>Next to the Account SID</dd>
        <dt>TWILIO_FROM</dt><dd>Your Twilio number, like +19045551234</dd><dt>TWILIO_MESSAGING_SERVICE_SID</dt><dd>Optional: the Messaging Service your A2P campaign is attached to (starts with MG). Used instead of TWILIO_FROM when set.</dd></dl></div>
      <form class="card" id="pf"><h3>Crew photo reminder</h3><label class="f" style="margin-top:0">Text the person who checked in if no photos are on the job after this many minutes (0 = off)</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="i" name="photo_reminder_min" type="number" min="0" max="240" value="${esc(String(S.meta.photo_reminder_min ?? 10))}" style="max-width:120px"><button class="btn ghost">Save</button></div></form>
      <form class="card" id="nf"><h3>Reply alerts</h3><label class="f" style="margin-top:0">Email this address when a customer texts in</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="i" name="sms_notify_email" type="email" value="${esc(S.meta.sms_notify_email || "")}" style="max-width:320px"><button class="btn ghost">Save</button></div></form>`);
    const hook = $app.querySelector("[data-hook]");
    const showHook = (r) => {
      const st = hook.querySelector("[data-hookst]");
      st.innerHTML = r.ok
        ? `<p><span class="pill st-completed">Working</span> Replies to ${esc(r.number)} come into the CRM${r.fixed ? " (just fixed)" : ""}.</p>${r.service ? `<p class="mini">Messaging Service "${esc(r.service.name)}" passes replies to the number's setting.</p>` : ""}`
        : `<p><span class="pill st-unsuccessful">Not reaching the CRM</span> Replies to ${esc(r.number)} are going to: <code>${esc(r.number_sms_url || "(nothing set)")}</code>${r.service && !r.service.defers_to_number ? `<br>and the Messaging Service "${esc(r.service.name)}" handles incoming texts itself${r.service.inbound_url ? ` (<code>${esc(r.service.inbound_url)}</code>)` : ""}.` : ""}</p>
           <p class="mini">Fixing it points incoming texts to <code>${esc(r.want)}</code>${r.service ? ` and sets the Messaging Service to pass them to the number` : ""}. Texts you send aren't affected.</p>
           <button type="button" class="btn primary" data-hookfix>Fix it in Twilio</button>`;
      const fx = st.querySelector("[data-hookfix]");
      if (fx) fx.addEventListener("click", async () => { fx.disabled = true; fx.textContent = "Fixing…"; try { showHook(await api("/texts/webhook", { method: "POST" })); toast("Fixed. Text the company number from your phone to test it."); } catch (e) { toast(e.message, 8000); fx.disabled = false; fx.textContent = "Fix it in Twilio"; } });
    };
    if (hook) api("/texts/webhook").then(showHook).catch((e) => { hook.querySelector("[data-hookst]").innerHTML = `<div class="err">${esc(e.message)}</div>`; });
    const tt = document.getElementById("tt");
    if (tt) tt.addEventListener("submit", async (e) => { e.preventDefault(); try { await api("/texts/test", { method: "POST", body: Object.fromEntries(new FormData(tt)) }); toast("Test text sent. Reply to it to check replies come back."); } catch (err) { toast(err.message, 6000); } });
    document.getElementById("pf").addEventListener("submit", async (e) => { e.preventDefault(); try { await api("/settings", { method: "PATCH", body: { photo_reminder_min: Number(new FormData(e.target).get("photo_reminder_min")) } }); await loadMeta(); toast("Saved"); } catch (err) { toast(err.message); } });
    document.getElementById("nf").addEventListener("submit", async (e) => { e.preventDefault(); try { await api("/settings", { method: "PATCH", body: Object.fromEntries(new FormData(e.target)) }); await loadMeta(); toast("Saved"); } catch (err) { toast(err.message); } });
  }

  /* ---------- job card: fold away the less-used cards (remembered per device) ---------- */
  function fold(key, html) {
    if (!html) return "";
    return html.replace(/<div class="card([^"]*)"/, (m, c) => `<div class="card${c} fold" data-fold="${key}"`);
  }
  function setupFolds(root) {
    let open = {};
    try { open = JSON.parse(localStorage.getItem("jobFolds") || "{}"); } catch (e) {}
    root.querySelectorAll(".card.fold").forEach((c) => {
      const k = c.dataset.fold, h = c.querySelector("h3");
      const isOpen = k in open ? open[k] : c.dataset.foldDefault === "open";
      if (!isOpen) c.classList.add("shut");
      if (!h) return;
      h.setAttribute("role", "button"); h.tabIndex = 0;
      const tog = (e) => {
        if (e.target.closest("button, a, input, select, label") && e.target.closest("h3") === h && !e.target.closest(".foldtog")) return;
        c.classList.toggle("shut");
        open[k] = !c.classList.contains("shut");
        try { localStorage.setItem("jobFolds", JSON.stringify(open)); } catch (err) {}
      };
      h.addEventListener("click", tog);
      h.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === h) { e.preventDefault(); tog(e); } });
    });
  }

  /* ---------- book / edit a visit ---------- */
  function bookSheet({ job, visit, staffId, start, members }, done) {
    const v = visit || {};
    const who0 = new Set((members && members.length ? members : [v.staff_id || staffId]).filter(Boolean).map(Number));
    const day = (v.start_at || start || "").slice(0, 10) || (S.sched.day || today());
    const st = (v.start_at || start || day + " 08:00").slice(11, 16) || "08:00";
    let en = (v.end_at || "").slice(11, 16);
    if (!en) { const [h, m] = st.split(":").map(Number); en = `${pad(Math.min(h + 2, 23))}:${pad(m)}`; }
    const staff = S.meta.staff.filter((s) => s.active && s.on_schedule);
    const sand = job && job.sand;
    const kind0 = v.kind || (job && job.kind) || "job";
    const loads0 = sand && (sand.needed || sand.quoted) ? sand.needed || sand.quoted : "";
    sheet(v.id ? "Change booking" : `Schedule${job && job.job_no ? " job #" + job.job_no : ""}`, `
      ${job ? `<p class="mini" style="margin-bottom:4px">${esc(job.customer || "")}</p>` : `<label class="f">Job number</label><input class="i" name="job_no" inputmode="numeric" placeholder="e.g. 1433" required>`}
      <label class="f">What for</label><div class="kindpick">${VKINDS.map(([k, l]) => `<label><input type="radio" name="kind" value="${k}" ${k === kind0 ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>
      <div data-loads ${kind0 === "dump" ? "" : "hidden"}><label class="f">Loads needed on this job</label><input class="i" name="loads" inputmode="decimal" value="${esc(loads0)}" placeholder="e.g. 4">
        <p class="mini">${sand && sand.quoted ? `The estimate has ${esc(sand.quoted)}. ` : ""}${sand && sand.delivered ? `${esc(sand.delivered)} delivered so far. ` : ""}Shows on the dump truck board.</p></div>
      <label class="f">Who <span class="mini" style="text-transform:none;letter-spacing:0">(tick everyone going)</span></label>
      <div class="whopick">${staff.map((s) => `<label><input type="checkbox" name="who" value="${s.id}" ${who0.has(s.id) ? "checked" : ""}><span><i style="background:${esc(s.color || "#5A6652")}"></i>${esc(s.name)}</span></label>`).join("")}</div>
      <label class="f">Day</label><input class="i" type="date" name="day" value="${esc(day)}" required>
      <div class="grid2"><div><label class="f">Start</label><input class="i" type="time" name="start" step="900" value="${esc(st)}" required></div>
        <div><label class="f">End</label><input class="i" type="time" name="end" step="900" value="${esc(en)}" required></div></div>
      <label class="f">Note for the crew</label><input class="i" name="note" value="${esc(v.note || "")}">`, {
      submitLabel: v.id ? "Save" : "Book it",
      extraFoot: v.id ? `<button type="button" class="btn danger" data-del>${I.trash}</button>` : "",
      onOpen: (form, close) => {
        const lb = form.querySelector("[data-loads]");
        form.querySelectorAll("[name=kind]").forEach((r) => r.addEventListener("change", () => (lb.hidden = form.querySelector("[name=kind]:checked").value !== "dump")));
        const del = form.querySelector("[data-del]");
        if (del) del.addEventListener("click", async () => {
          const many = who0.size > 1;
          if (!confirm(many ? "Remove this booking for everyone on it?" : "Remove this booking?")) return;
          try { await api(`/visits/${v.id}${many ? "?all=1" : ""}`, { method: "DELETE" }); close(); toast("Booking removed"); done(); } catch (e) { toast(e.message); }
        });
      },
      submit: async (f) => {
        const ids = [...document.querySelectorAll(".scrim [name=who]:checked")].map((x) => +x.value);
        if (!ids.length) throw new Error("Tick who's going.");
        const body = { staff_ids: ids, start_at: `${f.day} ${f.start}`, end_at: `${f.day} ${f.end}`, note: f.note, kind: f.kind || "job" };
        if (f.kind === "dump" && String(f.loads || "").trim() !== "" && String(f.loads) !== String(loads0)) body.loads = f.loads;
        if (v.id) await api(`/visits/${v.id}`, { method: "PATCH", body });
        else {
          let jobId = job && job.id;
          if (!jobId) jobId = (await api(`/jobs/no/${encodeURIComponent(String(f.job_no || "").replace(/\D/g, ""))}`)).id;
          await api(`/jobs/${jobId}/visits`, { method: "POST", body });
        }
        toast(ids.length > 1 ? `Booked ${ids.length} people` : "Booked"); done();
      },
    });
  }
  // Everyone on the same booking as v (staff ids), from a list of visits.
  const groupOf = (v, list) => (v.grp ? list.filter((x) => x.grp === v.grp).map((x) => x.staff_id) : [v.staff_id]);

  /* ---------- dispatch map: the day's jobs, GPS-tracked trucks and help requests ---------- */
  function loadScriptOnce(src) {
    return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return window.SSMap ? res() : setTimeout(() => (window.SSMap ? res() : rej(new Error("Map didn't load"))), 1500);
      const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("The map didn't load.")); document.head.appendChild(s); });
  }
  let dmapTimer = null;
  // Route lines on the dispatch map: road-following, one colour per person, from the shop through their stops in order.
  const RKEY = "crmRoutes";
  const rPrefs = () => { try { return { on: true, shop: true, hide: [], ...JSON.parse(localStorage.getItem(RKEY) || "{}") }; } catch { return { on: true, shop: true, hide: [] }; } };
  const rSave = (p) => { try { localStorage.setItem(RKEY, JSON.stringify(p)); } catch {} };
  const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m} min`);
  async function drawRoutes(map, layer, byStaff, day) {
    const box = document.getElementById("droutes"); if (!box) return;
    const L = window.L;
    const people = [...byStaff.entries()].filter(([, stops]) => stops.length);
    const pr = rPrefs();
    const info = new Map(); // staff id -> route result
    const paint = () => {
      const p = rPrefs();
      box.innerHTML = `<h3 style="display:flex;align-items:center;gap:8px">Routes <label class="mini" style="margin-left:auto;font-weight:600;display:flex;gap:6px;align-items:center"><input type="checkbox" data-ron ${p.on ? "checked" : ""}> Show</label></h3>
        ${people.length ? `<div class="routes">${people.map(([sid, stops]) => { const r = info.get(sid);
          return `<label class="rrow"><input type="checkbox" data-rsid="${esc(String(sid))}" ${p.hide.includes(String(sid)) ? "" : "checked"} ${p.on ? "" : "disabled"}>
            <i style="background:${esc(staffColor(sid))}"></i><span><b>${esc(staffName(sid) || "Unassigned")}</b><small>${stops.length} stop${stops.length === 1 ? "" : "s"}${r ? r.rough ? " · straight lines (road route unavailable)" : ` · ${r.miles} mi · ${dur(r.minutes)} driving` : " · working out the route…"}</small></span></label>`; }).join("")}</div>
          <label class="mini" style="display:flex;gap:6px;align-items:center;margin:6px 0 12px"><input type="checkbox" data-rshop ${p.shop ? "checked" : ""} ${p.on ? "" : "disabled"}> Start each route at the shop (Dawin Rd)</label>`
        : `<p class="mini">No jobs with a map location this day.</p>`}`;
      box.querySelector("[data-ron]")?.addEventListener("change", (e) => { rSave({ ...rPrefs(), on: e.target.checked }); draw(); });
      box.querySelector("[data-rshop]")?.addEventListener("change", (e) => { rSave({ ...rPrefs(), shop: e.target.checked }); info.clear(); draw(); });
      box.querySelectorAll("[data-rsid]").forEach((c) => c.addEventListener("change", () => {
        const q = rPrefs(), id = c.dataset.rsid; q.hide = c.checked ? q.hide.filter((x) => x !== id) : [...new Set([...q.hide, id])]; rSave(q); draw();
      }));
    };
    let gen = 0;
    const draw = async () => {
      const my = ++gen; layer.clearLayers(); paint();
      const p = rPrefs(); if (!p.on) return;
      let shopDrawn = false;
      await Promise.all(people.filter(([sid]) => !p.hide.includes(String(sid))).map(async ([sid, stops]) => {
        let r = info.get(sid);
        if (!r) {
          try { r = await api("/dispatch/route", { method: "POST", body: { stops: stops.map((v) => [v.lng, v.lat]), from_shop: p.shop } }); }
          catch { r = { coords: stops.map((v) => [v.lat, v.lng]), rough: true }; }
          info.set(sid, r);
        }
        if (my !== gen) return;
        const col = staffColor(sid), name = staffName(sid) || "Unassigned";
        if (r.coords && r.coords.length > 1) {
          L.polyline(r.coords, { color: "#fff", weight: 9, opacity: 0.9, interactive: false }).addTo(layer);
          L.polyline(r.coords, { color: col, weight: 5, opacity: 0.9, dashArray: r.rough ? "8 8" : null })
            .bindTooltip(`${esc(name)}: ${stops.length} stop${stops.length === 1 ? "" : "s"}${r.rough ? "" : ` · ${r.miles} mi · ${dur(r.minutes)}`}`, { sticky: true }).addTo(layer);
        }
        if (r.shop && !shopDrawn) { shopDrawn = true; L.marker(r.shop, { icon: L.divIcon({ className: "", iconSize: [30, 30], iconAnchor: [15, 15], html: `<div class="ssm-shop" title="Shop">🏠</div>` }) }).bindTooltip("Shop · 2615 Dawin Rd N").addTo(layer); }
      }));
      if (my === gen) paint();
    };
    draw();
  }
  async function showDispatchMap(day) {
    $app.innerHTML = shell("dispatch", `<div class="dhead"><h1><small class="mini" style="display:block;font-family:Archivo;font-weight:700;letter-spacing:.06em;text-transform:uppercase">Dispatch map</small>${esc(dayLabel(day, { weekday: "long", month: "long", day: "numeric" }))}</h1>
        <button class="iconbtn" data-nav="-1" aria-label="Previous">${I.left}</button><button class="btn small ghost" data-nav="0">Today</button><button class="iconbtn" data-nav="1" aria-label="Next">${I.right}</button>
        <input class="i" type="date" id="pick" value="${esc(day)}" style="max-width:170px;min-height:40px">
        <div class="seg"><button data-view="agenda">List</button><button data-view="day">Day</button><button data-view="week">Week</button><button data-view="map" class="on">Map</button></div></div>
      <div id="dalerts"></div><div id="tgauge"></div>
      <div class="dispatch"><div class="card" style="padding:0;overflow:hidden"><div id="dmap" style="height:min(72vh,680px)"></div></div>
        <div class="card uns"><div id="droutes"></div><h3>On the map</h3><div id="dside">${loading()}</div><p class="mini" id="dupd"></p></div></div>`, { wide: true });
    const reload = () => showSchedule(new URLSearchParams());
    truckGauge();
    $app.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", () => { const n = +b.dataset.nav; S.sched.day = n === 0 ? today() : addDays(day, n); reload(); }));
    document.getElementById("pick").addEventListener("change", (e) => { if (e.target.value) { S.sched.day = e.target.value; reload(); } });
    $app.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { S.sched.view = b.dataset.view; try { localStorage.setItem("crmSchedView", S.sched.view); } catch {} reload(); }));
    try { await loadScriptOnce("/fleet/live-map.js?v=2"); await window.SSMap.load(); }
    catch (e) { document.getElementById("dmap").innerHTML = `<div class="none">${esc(e.message)}</div>`; return; }
    const map = window.SSMap.create(document.getElementById("dmap"));
    const L = window.L, rl = L.layerGroup().addTo(map), jl = L.layerGroup().addTo(map), vl = L.layerGroup().addTo(map), al = L.layerGroup().addTo(map), tl = L.layerGroup().addTo(map);
    const d = await api(`/schedule?from=${day}&to=${day}`);
    // One route per person: their stops in booking order, numbered 1, 2, 3… in their own colour.
    const vs = d.visits.map((v) => ({ ...v, staff_name: staffName(v.staff_id) })).sort((a, b) => a.start_at.localeCompare(b.start_at));
    const byStaff = new Map();
    vs.forEach((v) => { if (!byStaff.has(v.staff_id)) byStaff.set(v.staff_id, []); if (v.lat && v.lng) { const L2 = byStaff.get(v.staff_id); if (!L2.some((x) => x.job_id === v.job_id && x.lat === v.lat)) L2.push(v); v.num = L2.findIndex((x) => x.job_id === v.job_id && x.lat === v.lat) + 1; } });
    const visits = vs;
    window.SSMap.jobs(jl, visits, (v) => staffColor(v.staff_id));
    drawRoutes(map, rl, byStaff, day);
    const noLoc = visits.filter((v) => !v.lat || !v.lng);
    let fleet = null, first = true;
    map.on("popupopen", async (e) => { const t = e.popup.getElement().querySelector("[data-trail]"); if (t) t.onclick = async () => {
      const r = await fetch(`/api/fleet/assets/${t.dataset.trail}/track?date=${day}`, { credentials: "same-origin" }).then((x) => x.json()).catch(() => ({ points: [] }));
      const b = window.SSMap.trail(tl, r.points || []); if (b) map.fitBounds(b, { padding: [40, 40] }); else toast("No trail for that day yet."); }; });
    const tick = async () => {
      if (!document.getElementById("dmap")) { clearInterval(dmapTimer); return; }
      try { const r = await fetch("/api/fleet/map", { credentials: "same-origin" }); fleet = r.ok ? await r.json() : null; } catch { fleet = null; }
      if (fleet) {
        window.SSMap.vehicles(vl, fleet.vehicles);
        window.SSMap.alerts(al, fleet.alerts, {});
        document.getElementById("dalerts").innerHTML = fleet.alerts.map((a) => `<div class="err" style="margin-bottom:10px"><b>${esc(a.user_name)} needs help — ${esc(a.kind)}</b>${a.asset_name ? " · " + esc(a.asset_name) : ""}${a.note ? ` · “${esc(a.note)}”` : ""}
          ${a.status === "Acknowledged" ? ` · ${esc(a.ack_by)} is on it` : ""} <a href="/fleet/#/map" style="margin-left:8px">Open in Fleet</a>${a.phone ? ` · <a href="tel:${esc(a.phone)}">Call ${esc(a.phone)}</a>` : ""}</div>`).join("");
      }
      document.getElementById("dside").innerHTML = `
        ${visits.length ? [...visits].sort((a, b) => String(staffName(a.staff_id) || "~").localeCompare(String(staffName(b.staff_id) || "~")) || a.start_at.localeCompare(b.start_at)).map((v) => `<div class="kc" style="border-left:4px solid ${esc(staffColor(v.staff_id))}"><div class="t">${v.num ? v.num + ". " : ""}${hm(v.start_at)} #${esc(v.job_no)} ${esc(v.customer || "")}</div><div class="s">${esc(staffName(v.staff_id))} · ${esc((v.site_address || "").split(",")[0])}${v.lat ? "" : " · no map location"}</div></div>`).join("") : `<div class="none">No jobs booked this day.</div>`}
        ${fleet ? `<h3 style="margin-top:14px">Trucks & equipment</h3>${fleet.vehicles.length ? fleet.vehicles.map((v) => `<div class="kc" data-veh="${v.id}" style="cursor:pointer"><div class="t"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${window.SSMap.STATE[v.state][0]}"></span> ${esc(v.name)}</div><div class="s">${esc(window.SSMap.STATE[v.state][1])}${v.state === "moving" ? ` · ${Math.round(v.speed)} mph` : ""}${v.driver ? " · " + esc(v.driver) : ""}</div></div>`).join("") : `<div class="none">No GPS trackers reporting. Link them in Fleet → Map → GPS trackers.</div>`}` : ""}`;
      document.querySelectorAll("[data-veh]").forEach((el) => el.onclick = () => { const v = fleet.vehicles.find((x) => x.id === +el.dataset.veh); map.setView([v.lat, v.lng], 15); });
      document.getElementById("dupd").textContent = fleet ? `Trucks update every 15 seconds${noLoc.length ? ` · ${noLoc.length} job${noLoc.length > 1 ? "s" : ""} without a map location` : ""}` : noLoc.length ? `${noLoc.length} job(s) without a map location` : "";
      if (first) { first = false; window.SSMap.fit(map, [...visits.filter((v) => v.lat).map((v) => [v.lat, v.lng]), ...(fleet ? fleet.vehicles.map((v) => [v.lat, v.lng]) : [])]); }
    };
    clearInterval(dmapTimer); await tick(); dmapTimer = setInterval(tick, 15000);
  }

  // Live gauge from the Pump truck app. Stays empty for logins without that app.
  async function truckGauge() {
    try { await loadScriptOnce("/service/gauge.js?v=2"); } catch { return; }
    const el = document.getElementById("tgauge"); if (!el) return; el.style.maxWidth = "560px"; window.TruckGauge.mount(el, { small: true, link: "/pump/#/route" });
  }
  /* ---------- schedule / dispatch ---------- */
  const DAY_START = 7, DAY_HOURS = 11; // 7am – 6pm
  const pct = (s) => { const h = +s.slice(11, 13) + +s.slice(14, 16) / 60; return Math.max(0, Math.min(100, ((h - DAY_START) / DAY_HOURS) * 100)); };
  async function showSchedule(params) {
    if (params.get("day")) S.sched.day = params.get("day");
    const day = S.sched.day || today();
    S.sched.day = day;
    const view = S.sched.view;
    if (view === "map") return showDispatchMap(day);
    const from = view === "week" ? addDays(day, -((parseDay(day).getDay() + 6) % 7)) : day;
    const to = view === "week" ? addDays(from, 6) : day;
    $app.innerHTML = shell("dispatch", loading(), { wide: true });
    const side = S.sched.side || "tobook", tbk = S.sched.tbk || "Work Order";
    const [d, u, lists] = await Promise.all([api(`/schedule?from=${from}&to=${to}`), api(`/unscheduled${tbk === "Quote" ? "?status=Quote" : ""}`), side === "tobook" ? null : api("/dispatch/lists")]);
    // Colour by job status; the person's colour shows as a stripe on the left.
    const SC = { Quote: "#E0A100", "Work Order": "#2B6CB0", Completed: "#3F8A2E", Unsuccessful: "#8A8F86" };
    const stCol = (st) => SC[st] || "#2B6CB0";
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
    const blk = (v, r = 0) => `<a class="blk ${v.checked_out_at ? "done" : v.checked_in_at ? "in" : ""} ${v.status === "Quote" ? "dark" : ""}" draggable="true" data-v="${v.id}" style="top:${4 + r * 50}px;height:46px;bottom:auto;left:${pct(v.start_at)}%;width:${Math.max(3, pct(v.end_at) - pct(v.start_at))}%;background:${stCol(v.status)};box-shadow:inset 6px 0 0 ${esc(staffColor(v.staff_id))},0 2px 6px -2px rgba(0,0,0,.35)" title="#${esc(v.job_no)} ${esc(v.customer || "")} ${hm(v.start_at)}–${hm(v.end_at)}">
      <b>#${esc(v.job_no)} ${esc(v.customer || "")}</b><span>${hm(v.start_at)}–${hm(v.end_at)} · ${esc((v.site_address || "").split(",")[0])}</span></a>`;
    const dayGrid = `<div class="dgrid"><div class="hours"><div></div><div class="h">${Array.from({ length: DAY_HOURS }, (_, i) => `<span>${hm(`0000-00-00 ${pad(DAY_START + i)}:00`)}</span>`).join("")}</div></div>
      ${staff.map((s) => `<div class="drow"><div class="who"><i style="background:${esc(s.color || "#5A6652")}"></i>${esc(s.name)}</div>
        ${lane(d.visits.filter((v) => v.staff_id === s.id), `data-staff="${s.id}"`)}</div>`).join("")}
      ${d.visits.some((v) => !staff.find((s) => s.id === v.staff_id)) ? `<div class="drow"><div class="who">Other / unassigned</div>${lane(d.visits.filter((v) => !staff.find((s) => s.id === v.staff_id)))}</div>` : ""}</div>`;
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    // List view (phones): each person's bookings for the day as cards. Tap one for details; tap a job on the right to book it.
    const dayVisits = d.visits.filter((v) => v.start_at.slice(0, 10) === day);
    const forWho = (s) => dayVisits.filter((v) => (s.id ? v.staff_id === s.id : !staff.find((x) => x.id === v.staff_id))).sort((a, b) => a.start_at.localeCompare(b.start_at));
    const free = staff.filter((s) => !forWho(s).length);
    const agenda = `<div class="agenda">${[...staff.filter((s) => forWho(s).length), { id: null, name: "Other / unassigned" }].map((s) => {
        const list = forWho(s);
        if (!list.length) return "";
        return `<div class="ag-who"><h4><i style="background:${esc(s.color || "#5A6652")}"></i>${esc(s.name)}<span class="count">${list.length}</span></h4>${list.length ? list.map((v) => `<a class="ag-v" data-v="${v.id}" style="border-left-color:${stCol(v.status)}">
          <b>${hm(v.start_at)}–${hm(v.end_at)}</b><span class="t">#${esc(v.job_no)} ${esc(v.customer || "")}${v.kind && v.kind !== "job" ? ` <span class="vkind ${esc(v.kind)}">${esc(vkLabel(v.kind))}</span>` : ""}</span>
          <span class="s">${esc((v.site_address || "").split(",")[0])}${v.checked_out_at ? " · done" : v.checked_in_at ? " · on site" : ""}</span></a>`).join("") : `<div class="mini" style="padding:4px 0 8px">Nothing booked.</div>`}</div>`;
      }).join("")}${free.length ? `<div class="mini ag-free">Nothing booked: ${free.map((s) => esc(s.name)).join(", ")}</div>` : ""}${!dayVisits.length ? `<div class="none">Nothing booked this day.</div>` : ""}</div>`;
    const weekGrid = `<div class="week">${days.map((dd) => `<div class="day ${dd === today() ? "today" : ""}"><h5><a href="#/dispatch?day=${dd}" data-dayview>${esc(dayLabel(dd))}</a></h5>
      ${d.visits.filter((v) => v.start_at.slice(0, 10) === dd).map((v) => `<a class="ev" draggable="true" data-v="${v.id}" style="border-color:${stCol(v.status)};box-shadow:inset -4px 0 0 ${esc(staffColor(v.staff_id))}"><b>${hm(v.start_at)}</b> #${esc(v.job_no)} ${esc(v.customer || "")}<br><span class="mini">${esc(staffName(v.staff_id))}</span></a>`).join("")}</div>`).join("")}</div>`;
    $app.innerHTML = shell("dispatch", `<div class="dhead"><h1><small class="mini" style="display:block;font-family:Archivo;font-weight:700;letter-spacing:.06em;text-transform:uppercase">Dispatch board</small>${esc(title)}</h1>
        <button class="iconbtn" data-nav="-1" aria-label="Previous">${I.left}</button><button class="btn small ghost" data-nav="0">Today</button><button class="iconbtn" data-nav="1" aria-label="Next">${I.right}</button>
        <input class="i" type="date" id="pick" value="${esc(day)}" style="max-width:170px;min-height:40px">
        <div class="seg"><button data-view="agenda" class="${view === "agenda" ? "on" : ""}">List</button><button data-view="day" class="${view === "day" ? "on" : ""}">Day</button><button data-view="week" class="${view === "week" ? "on" : ""}">Week</button><button data-view="map">Map</button></div>
        <a class="btn small ghost" href="#/sand">Sand planner</a><button class="btn primary small" data-book>${I.plus} Book</button></div>
      <div id="tgauge"></div>
      <div class="dispatch"><div>${view === "week" ? weekGrid : view === "agenda" ? agenda : dayGrid}
        <div class="legend">${[["Work Order", "Work order"], ["Quote", "Estimate"], ["Completed", "Completed"]].map(([k, l]) => `<span><i style="background:${SC[k]}"></i>${l}</span>`).join("")}<span class="mini">Stripe = who's going</span></div>
        <p class="mini" style="margin-top:6px">${view === "agenda" ? "Tap a booking to see or change it. Tap a job in To book to book it." : view === "day" ? "Drag a job from the right onto a person's row to book it (2 hours). Drag a booking to move it — everyone on that booking moves with it. Click an empty spot to book with details." : "Drag a booking to another day to move it. Switch to Day to drag new jobs onto someone's row."}</p></div>
        <div class="card uns"><div class="seg sidetabs">${[["tobook", "To book"], ["booked", "Booked"], ["done", "Completed"]].map(([k, l]) => `<button type="button" data-side="${k}" class="${side === k ? "on" : ""}">${l}</button>`).join("")}</div>
          ${side === "tobook" ? `<div class="chips" style="margin:8px 0">${[["Work Order", "Work orders"], ["Quote", "Estimates"]].map(([k, l]) => `<button type="button" class="chip ${tbk === k ? "on" : ""}" data-tbk="${k}">${l}</button>`).join("")}<span class="count">${u.jobs.length}</span></div>` : ""}
          <div class="cards" style="display:grid;gap:8px;max-height:70vh;overflow:auto;margin-top:8px">
          ${side === "tobook" ? u.jobs.map((j) => `<div class="kc" draggable="true" data-job="${j.id}" style="border-left:5px solid ${stCol(j.status)}"><div class="t">#${esc(j.job_no)} ${esc(j.customer || "")}</div><div class="s">${esc(j.site_address || "")}</div>
            <div class="s">${esc((j.description || "").slice(0, 80))}</div></div>`).join("") || `<div class="none">${tbk === "Quote" ? "No estimates waiting for a visit." : "Every work order is booked."}</div>`
          : (side === "booked" ? lists.booked : lists.completed).map((j) => `<a class="kc" href="#/job/${j.id}" style="border-left:5px solid ${stCol(j.status)}"><div class="t">#${esc(j.job_no)} ${esc(j.customer || "")}</div><div class="s">${esc(j.site_address || "")}</div>
            <div class="s">${side === "booked" ? `<b>${esc(localWhen(j.next_visit))}</b>${j.staff ? " · " + esc(j.staff) : ""}` : `Completed ${esc(String(j.completion_date || "").slice(0, 10))}`}</div></a>`).join("") || `<div class="none">${side === "booked" ? "Nothing booked from today on." : "Nothing completed in the last 30 days."}</div>`}</div></div></div>`, { wide: true });

    const reload = () => showSchedule(new URLSearchParams());
    truckGauge();
    $app.querySelectorAll("[data-side]").forEach((b) => b.addEventListener("click", () => { S.sched.side = b.dataset.side; reload(); }));
    $app.querySelectorAll("[data-tbk]").forEach((b) => b.addEventListener("click", () => { S.sched.tbk = b.dataset.tbk; reload(); }));
    // Drag and drop: no pop-up. New jobs book 2 hours on that person; bookings keep their length and move everyone on them.
    let dragV = null, grabOff = 0;
    const isoAdd = (t, mins) => { const dd = new Date(t.replace(" ", "T").slice(0, 16) + ":00Z"); dd.setUTCMinutes(dd.getUTCMinutes() + mins); return dd.toISOString().slice(0, 16).replace("T", " "); };
    const mins = (a, b) => Math.round((new Date(b.replace(" ", "T").slice(0, 16) + ":00Z") - new Date(a.replace(" ", "T").slice(0, 16) + ":00Z")) / 60000);
    $app.querySelectorAll(".blk[data-v], .ev[data-v]").forEach((el) => {
      el.addEventListener("dragstart", (e) => {
        dragV = d.visits.find((x) => x.id === +el.dataset.v);
        const r = el.getBoundingClientRect(), lane = el.closest(".lane");
        grabOff = lane ? ((e.clientX - r.left) / lane.getBoundingClientRect().width) * DAY_HOURS * 60 : 0;
        e.dataTransfer.setData("text/plain", "v" + el.dataset.v); e.dataTransfer.effectAllowed = "move";
      });
      el.addEventListener("dragend", () => setTimeout(() => (dragV = null), 50));
    });
    const moveVisit = async (v, start, staffId) => {
      const len = Math.max(15, mins(v.start_at, v.end_at));
      const body = { start_at: start, end_at: isoAdd(start, len) };
      if (staffId && staffId !== v.staff_id) body.staff_id = staffId;
      try { await api(`/visits/${v.id}`, { method: "PATCH", body }); toast(`Moved #${v.job_no} to ${hm(start)}${v.grp ? " (everyone on the booking)" : ""}`); } catch (e) { toast(e.message, 6000); }
      reload();
    };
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
        onOpen: (form, close) => form.querySelector("[data-change]").addEventListener("click", () => { close(); bookSheet({ visit: v, job: { id: v.job_id, job_no: v.job_no, customer: v.customer }, members: groupOf(v, d.visits) }, reload); }),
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
      lane.addEventListener("drop", async (e) => {
        e.preventDefault(); lane.classList.remove("drop");
        const data = e.dataTransfer.getData("text/plain"), sid = +lane.dataset.staff;
        if (data.startsWith("v") && dragV) { // move a booking
          const r = lane.getBoundingClientRect(), h = DAY_START + Math.max(0, Math.min(DAY_HOURS - 0.25, ((e.clientX - r.left) / r.width) * DAY_HOURS - grabOff / 60));
          const q = Math.round(h * 4) / 4;
          return moveVisit(dragV, `${day} ${pad(Math.floor(q))}:${pad(Math.round((q % 1) * 60))}`, sid);
        }
        const j = u.jobs.find((x) => x.id === +data); if (!j) return;
        const start = slotTime(lane, e.clientX);
        const cn = (catOf(j.category_id) && catOf(j.category_id).name) || "";
        const kind = /pump/i.test(cn) ? "pump" : /atu|aerobic/i.test(cn) ? "atu" : "job";
        try { await api(`/jobs/${j.id}/visits`, { method: "POST", body: { staff_ids: [sid], start_at: start, end_at: isoAdd(start, 120), kind } }); toast(`Booked #${j.job_no} for ${staffName(sid)} at ${hm(start)}`); } catch (err) { toast(err.message, 6000); }
        reload();
      });
    });
    // Week view: drop a booking on another day (same time and people).
    $app.querySelectorAll(".week .day").forEach((col, i) => {
      col.addEventListener("dragover", (e) => { if (dragV) { e.preventDefault(); col.classList.add("drop"); } });
      col.addEventListener("dragleave", () => col.classList.remove("drop"));
      col.addEventListener("drop", (e) => { e.preventDefault(); col.classList.remove("drop"); if (!dragV) return; const dd = addDays(from, i); if (dd === dragV.start_at.slice(0, 10)) return; moveVisit(dragV, `${dd} ${dragV.start_at.slice(11, 16)}`, null); });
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
      <label class="f">Notes</label><textarea class="i" name="notes">${esc(c.notes || "")}</textarea>
      <label class="check" style="margin-top:10px"><input type="checkbox" name="ask_deposit" ${c.no_deposit ? "" : "checked"}> Ask for a deposit when they approve an estimate</label>`, {
      submit: async (f) => {
        f.no_deposit = f.ask_deposit ? 0 : 1; delete f.ask_deposit;
        const r = c.id ? await api(`/customers/${c.id}`, { method: "PATCH", body: f }) : await api("/customers", { method: "POST", body: f });
        done(r.id || c.id);
      },
    });
  }
  // What a job still owes: invoiced and not covered by payments (same rule as payment reminders).
  const jobOwed = (j) => (!["Quote", "Unsuccessful"].includes(j.status) && j.invoice_sent && (j.total || 0) - (j.amount_paid || 0) > 0.5 ? j.total - (j.amount_paid || 0) : 0);
  const histDate = (j) => { const t = String(j.completion_date || j.job_date || j.created_at || "").slice(0, 10); return t ? dayLabel(t, { month: "short", day: "numeric", year: "numeric" }) : ""; };
  function histRow(j, showMoney) {
    const owed = jobOwed(j), paid = j.amount_paid || 0;
    const tag = !showMoney || !j.total || j.status === "Quote" || j.status === "Unsuccessful" ? "" : owed ? `<span class="overdue">${money(owed)} owed</span>` : paid >= j.total - 0.5 ? `<span class="hpaid">Paid</span>` : j.status === "Completed" && !j.invoice_sent ? `<span>Not invoiced</span>` : "";
    return `<a class="jr" href="#/job/${j.id}"><div class="no">#${esc(j.job_no ?? "–")}</div><div class="bd"><div class="nm">${esc(j.site_address || "No address")}</div>
      <div class="sub">${esc(histDate(j))}</div><div class="sub">${esc((j.description || "").split("\n")[0].slice(0, 110))}</div></div>
      <div class="rt"><span class="pill ${stClass(j.status)}">${esc(stl(j.status))}</span>${j.total && showMoney ? `<span>${money(j.total)}</span>` : ""}${tag}</div></a>`;
  }
  function moneyBox(m) {
    const k = (l, v, c, sub) => `<div class="kpi money ${c || ""}"><b>${money(v)}</b><span>${l}</span>${sub ? `<small>${sub}</small>` : ""}</div>`;
    return `<div class="kpis cust">${k("Total billed", m.billed, "", m.booked ? `${money(m.booked)} more booked` : "")}${k("Paid", m.paid, "", m.years.length > 1 ? m.years.slice(0, 3).map((y) => `${y.year}: ${money(y.paid)}`).join(" · ") : "")}${k("Outstanding", m.owed, m.owed > 0 ? "warn" : "", m.owed_n ? `${m.owed_n} unpaid invoice${m.owed_n === 1 ? "" : "s"}` : "")}${k("Open estimates", m.quoted)}</div>
      ${m.not_invoiced ? `<div class="mini" style="margin:-6px 0 12px">${money(m.not_invoiced)} of finished work hasn't been invoiced yet, so it isn't in Outstanding.</div>` : ""}`;
  }

  /* ---------- permit emails ---------- */
  const mailScript = (key) => `// Septic Specialists: sends permit emails to the CRM. Keep this private.
var CRM = "${location.origin}/api/crm/public/permit-mail";
var KEY = "${key}";

function start() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("checkPermitEmails").timeBased().everyMinutes(10).create();
  look(14);
}
function checkPermitEmails() { look(3); }

function look(days) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var me = Session.getEffectiveUser().getEmail(), since = Date.now() - days * 86400000, found = {};
    var q = "newer_than:" + days + "d has:attachment filename:pdf {permit septic 4016 OSTDS PBTS} -in:trash -in:spam -from:notification.intuit.com";
    GmailApp.search(q, 0, 60).forEach(function (t) {
      t.getMessages().forEach(function (m) {
        if (m.getDate().getTime() < since || m.isInTrash()) return;
        // Our own emails only count when they pass one along.
        if (/@septicspecialistsllc\\.com/i.test(m.getFrom()) && !/^\\s*(fwd?|fw)\\s*:/i.test(m.getSubject())) return;
        found[m.getHeader("Message-ID") || m.getId()] = m;
      });
    });
    var ids = Object.keys(found), want = [];
    for (var i = 0; i < Math.max(1, ids.length); i += 80) want = want.concat(send({ mailbox: me, check: ids.slice(i, i + 80) }).want || []);
    want.forEach(function (id) {
      var m = found[id], total = 0;
      var files = m.getAttachments({ includeInlineImages: false, includeAttachedImages: false }).filter(function (a) {
        if (!/\\.pdf$/i.test(a.getName()) || /invoice|receipt|insurance|workers|w-?9/i.test(a.getName()) || a.getSize() > 15000000) return false;
        total += a.getSize(); return total < 25000000;
      });
      if (!files.length) return;
      send({ mailbox: me, msg_id: id, from: m.getFrom(), people: "To: " + m.getTo() + " Cc: " + m.getCc(), subject: m.getSubject(), date: m.getDate().toISOString(), body: m.getPlainBody().slice(0, 8000),
        files: files.map(function (a) { return { name: a.getName(), data: Utilities.base64Encode(a.getBytes()) }; }) });
    });
  } finally { lock.releaseLock(); }
}
function send(body) {
  var r = UrlFetchApp.fetch(CRM, { method: "post", contentType: "application/json", headers: { Authorization: "Bearer " + KEY }, payload: JSON.stringify(body), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error("CRM said " + r.getResponseCode() + ": " + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
`;
  function connectMailSheet(done) {
    sheet("Connect a mailbox", `<p class="mini" style="margin-top:0">Do this once in each mailbox, on a computer. It takes about 3 minutes. If info@ or lorenp@ forwards into a mailbox you've already connected, skip it.</p>
      <ol class="steps"><li>Sign in to Google as the mailbox (for example info@septicspecialistsllc.com).</li><li>Go to <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com</a> and start a new project.</li>
        <li>Delete what's there and paste this in: <button type="button" class="btn small primary" data-mk>Make the script and copy it</button></li>
        <li>Press Save, pick <b>start</b> in the list at the top, and press Run.</li><li>Google asks for permission. Choose the mailbox and allow it. If it says the app isn't verified, that's because it's your own script: choose Advanced, then continue.</li></ol>
      <textarea class="i hidden" rows="6" readonly data-sc style="font-family:monospace;font-size:.78rem"></textarea>
      <p class="mini">It only sends emails with a PDF that mention a permit, from the last 14 days on. Each script has its own private key, so don't share it.</p>`, {
      wide: true, submitLabel: "Done", submit: async () => { done(); },
      onOpen: (form) => { const b = form.querySelector("[data-mk]"), t = form.querySelector("[data-sc]"); b.addEventListener("click", async () => {
        b.disabled = true;
        try { if (!t.value) t.value = mailScript((await api("/permit-mail/key", { method: "POST", body: {} })).key); t.classList.remove("hidden"); try { await navigator.clipboard.writeText(t.value); } catch { t.select(); document.execCommand("copy"); } b.textContent = "Copied"; } catch (e) { toast(e.message); }
        b.disabled = false; }); },
    });
  }
  async function showPermitMail() {
    $app.innerHTML = shell("more", loading());
    const d = await api("/permit-mail"), need = d.items.filter((x) => x.status === "review"), rest = d.items.filter((x) => x.status !== "review");
    const LBL = { made: "New job", attached: "Added to job", known: "Already had it", skipped: "Not a permit", error: "Couldn't read", new: "Waiting", working: "Reading" };
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Permit emails</h1>${isAdmin() ? `<button class="btn ${d.connected ? "ghost" : "primary"}" data-connect>${I.plus} Connect a mailbox</button>` : ""}</div>
      <p class="mini">Septic permits that arrive by email are read every few minutes. A new address gets a job card under the matching customer, or a new customer. An address that already has a job just gets the permit in its files.</p>
      <div class="card"><h3>Mailboxes</h3>${d.mailboxes.map((m) => { const old = Date.now() - new Date(m.at) > 36e5 * 3; return `<div class="contact"><div class="bd"><b>${esc(m.email)}</b><div class="mini ${old ? "overdue" : ""}">${old ? "Hasn't checked in since" : "Last checked"} ${esc(new Date(m.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}</div></div></div>`; }).join("") || `<div class="none">${d.connected ? "Script made. Waiting for the mailbox to check in." : "No mailbox is connected yet."}</div>`}${d.waiting ? `<div class="mini">${d.waiting} email${d.waiting === 1 ? "" : "s"} waiting to be read</div>` : ""}
        ${isAdmin() && d.connected ? `<button type="button" class="linkbtn" data-off>Disconnect all mailboxes</button>` : ""}</div>
      ${need.length ? `<div class="card"><h3>Needs a customer<span class="count">${need.length}</span></h3>${need.map((x) => `<div class="pmrow" data-id="${x.id}"><b>${esc(x.address || x.name)}</b><div class="mini">${esc([x.permit_no, x.applicant && "Owner: " + x.applicant].filter(Boolean).join(" · "))}</div><div class="mini">From ${esc(x.from_addr || "")}: ${esc(x.subject || "")}</div>${x.note ? `<div class="pschk">${esc(x.note)}</div>` : ""}
        <div class="wdbtns">${x.plan && x.plan.customer_id ? `<button type="button" class="btn small primary" data-use="${x.plan.customer_id}">Use ${esc(x.plan.customer)}</button>` : x.plan && x.plan.new_name ? `<button type="button" class="btn small primary" data-mknew>New customer: ${esc(x.plan.new_name)}</button>` : ""}<button type="button" class="btn small ghost" data-pick>Pick a customer</button><button type="button" class="btn small ghost" data-skip>Skip</button></div></div>`).join("")}</div>` : ""}
      <div class="card"><h3>Recent</h3>${rest.map((x) => `<${x.job_id ? `a href="#/job/${x.job_id}"` : "div"} class="pmrow"><span class="pill ${x.status === "made" ? "" : "dim"}">${LBL[x.status] || esc(x.status)}</span> <b>${esc(x.job_no ? `#${x.job_no} · ` : "")}${esc(x.address || x.name)}</b>${x.customer ? `<div class="mini">${esc(x.customer)}${x.new_customer ? " (new customer)" : ""}</div>` : ""}<div class="mini">${esc(x.subject || "")} · ${esc(x.from_addr || "")}</div>${x.note && x.status !== "skipped" ? `<div class="mini">${esc(x.note)}</div>` : ""}${x.status === "error" && x.mail_status === "error" ? `<button type="button" class="linkbtn" data-retry="${x.id}">Try again</button>` : ""}</${x.job_id ? "a" : "div"}>`).join("") || `<div class="none">Nothing yet.</div>`}</div>`);
    const act = async (id, body) => { try { const r = await api(`/permit-mail/${id}`, { method: "POST", body }); toast(r.job_no ? `Job #${r.job_no} made` : "Done"); showPermitMail(); } catch (e) { toast(e.message, 5000); } };
    { const c = $app.querySelector("[data-connect]"); if (c) c.addEventListener("click", () => connectMailSheet(showPermitMail)); }
    { const o = $app.querySelector("[data-off]"); if (o) o.addEventListener("click", async () => { if (confirm("Disconnect every mailbox? New permits won't come in until you connect again.")) { await api("/permit-mail/key", { method: "POST", body: { reset: true } }); showPermitMail(); } }); }
    $app.querySelectorAll("[data-retry]").forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); act(b.dataset.retry, { retry: true }); }));
    need.forEach((x) => {
      const r = $app.querySelector(`.pmrow[data-id="${x.id}"]`), on = (s, f) => { const b = r.querySelector(s); if (b) b.addEventListener("click", async () => { b.disabled = true; await f(b); b.disabled = false; }); };
      on("[data-use]", (b) => act(x.id, { customer_id: +b.dataset.use })); on("[data-mknew]", () => act(x.id, { new_customer: { name: x.plan.new_name, email: x.plan.new_email, phone: x.plan.new_phone } })); on("[data-skip]", () => act(x.id, { skip: true }));
      on("[data-pick]", () => pickMailCustomer(x, act));
    });
  }
  function pickMailCustomer(x, act) {
    const s = sheet("Who is the customer?", `<p class="mini" style="margin-top:0">${esc(x.address)}</p><input class="i" data-q placeholder="Search customers"><div data-res></div><label class="f">Or a new customer</label><input class="i" name="name" placeholder="Name" value="${esc((x.plan && x.plan.new_name) || "")}"><div class="grid2"><input class="i" name="email" type="email" placeholder="Email" value="${esc((x.plan && x.plan.new_email) || "")}"><input class="i" name="phone" type="tel" placeholder="Phone" value="${esc((x.plan && x.plan.new_phone) || "")}"></div>`, {
      submitLabel: "Make new customer", submit: async (f) => { if (!f.name.trim()) throw new Error("Pick a customer above, or type the new one's name."); await act(x.id, { new_customer: { name: f.name, email: f.email, phone: f.phone } }); },
      onOpen: (form) => { let t; const q = form.querySelector("[data-q]"), res = form.querySelector("[data-res]"); q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(async () => {
        const v = q.value.trim(); if (v.length < 2) return (res.innerHTML = "");
        const L = (await api(`/customers?q=${encodeURIComponent(v)}`)).customers.slice(0, 8);
        res.innerHTML = L.map((c) => `<button type="button" class="pick" data-c="${c.id}"><b>${esc(c.name)}</b><small>${esc(c.address || c.email || "")}</small></button>`).join("") || `<div class="none">No match.</div>`;
        res.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", () => { form.querySelector("[data-close]").click(); act(x.id, { customer_id: +b.dataset.c }); }));
      }, 250); }); },
    });
    return s;
  }
  async function showCustomer(id) {
    $app.innerHTML = shell("customers", loading());
    const d = await api(`/customers/${id}`);
    const c = d.customer;
    $app.innerHTML = shell("customers", `<a class="back" href="#/customers">${I.left} Customers</a>
      <div class="jh"><h1>${esc(c.name)}<small>${c.address ? `<a href="${mapLink(c.address)}" target="_blank" rel="noopener">${esc(c.address)}</a>` : ""}</small></h1>
        <button class="btn ghost" data-edit>${I.edit} Edit</button><button class="btn primary" data-new>${I.plus} New job</button></div>
      ${d.money ? moneyBox(d.money) : ""}
      ${d.also && d.also.length ? `<div class="note-info">This customer is in here ${d.also.length + 1} times. The history and totals below include all of them: ${d.also.map((x) => `<a href="#/customer/${x.id}">${esc(x.address || x.name)}</a>`).join(" · ")}</div>` : ""}
      <div class="cols"><div><div class="card"><h3>Job history<span class="count" data-hn>${d.jobs.length}</span></h3>
        ${d.jobs.length > 1 ? `<div class="chips" data-hf><button type="button" class="chip on" data-f="">All</button>${d.money && d.money.owed > 0 ? `<button type="button" class="chip" data-f="owed">Owes</button>` : ""}<button type="button" class="chip" data-f="open">Open</button><button type="button" class="chip" data-f="Completed">Completed</button><button type="button" class="chip" data-f="Quote">Estimates</button></div>` : ""}
        ${d.jobs.length > 12 ? `<input class="i" data-hq placeholder="Find by address, job # or work" style="margin:6px 0 10px">` : ""}
        <div data-hist></div></div></div>
      <div><div class="card"><h3>Details</h3><dl class="kv"><dt>Mobile</dt><dd>${tel(c.mobile) || "—"}</dd><dt>Phone</dt><dd>${tel(c.phone) || "—"}</dd>
        <dt>Email</dt><dd>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : "—"}</dd><dt>Billing</dt><dd>${esc(c.billing_address || c.address || "—")}</dd></dl>
        <label class="check" style="margin-top:10px"><input type="checkbox" data-custdep ${c.no_deposit ? "" : "checked"}> Ask for a deposit when they approve an estimate${S.meta.default_deposit_pct ? ` (${S.meta.default_deposit_pct}%)` : " (the default is off)"}</label>
        ${c.notes ? `<p style="margin-top:10px;white-space:pre-wrap">${esc(c.notes)}</p>` : ""}</div>
        <div class="card"><h3>Documents<span class="count">${(d.docs || []).length}</span></h3><div data-docs></div></div>
        <div class="card"><h3>Contacts</h3>${d.contacts.map((x) => `<div class="contact"><div class="bd"><div class="ty">${esc(x.type || "")}${x.is_primary ? " · PRIMARY" : ""}</div><b>${esc([x.first, x.last].filter(Boolean).join(" "))}</b>
          <div class="mini">${[tel(x.mobile), tel(x.phone), esc(x.email || "")].filter(Boolean).join(" · ")}</div></div></div>`).join("") || `<div class="none">No contacts.</div>`}</div>
        <div class="card" id="collect">${loading()}</div></div></div>`);
    {
      const box = $app.querySelector("[data-hist]"), hq = $app.querySelector("[data-hq]"); let f = "", all = false;
      const paint = () => {
        const q = hq ? hq.value.trim().toLowerCase().replace(/^#/, "") : "";
        const L = d.jobs.filter((j) => (!f || (f === "owed" ? jobOwed(j) > 0 : f === "open" ? j.status === "Work Order" : j.status === f)) && (!q || `${j.job_no || ""} ${j.site_address || ""} ${j.description || ""}`.toLowerCase().includes(q)));
        box.innerHTML = L.slice(0, all ? 1000 : 40).map((j) => histRow(j, !!d.money)).join("") || `<div class="none">${d.jobs.length ? "None like that." : "No jobs yet."}</div>`;
        if (L.length > 40 && !all) box.insertAdjacentHTML("beforeend", `<button type="button" class="btn small ghost" data-hall>Show all ${L.length}</button>`);
        const b = box.querySelector("[data-hall]"); if (b) b.addEventListener("click", () => { all = true; paint(); });
        $app.querySelector("[data-hn]").textContent = L.length;
      };
      $app.querySelectorAll("[data-hf] [data-f]").forEach((b) => b.addEventListener("click", () => { f = b.dataset.f; $app.querySelectorAll("[data-hf] .chip").forEach((x) => x.classList.toggle("on", x === b)); paint(); }));
      if (hq) hq.addEventListener("input", paint);
      paint();
    }
    {
      const box = $app.querySelector("[data-docs]"), docs = d.docs || [];
      const paint = (n) => { box.innerHTML = docs.slice(0, n).map((f) => `<div class="doc"><a class="name" target="_blank" rel="noopener" href="/api/crm/files/${f.id}">${esc(f.name)}<small>${esc([f.tag, when(f.created_at), f.job_no ? "job #" + f.job_no : "", String(f.site_address || "").split(",")[0]].filter(Boolean).join(" · "))}</small></a></div>`).join("") + (docs.length > n ? `<button type="button" class="btn small ghost" data-more>Show all ${docs.length}</button>` : "") || `<div class="none">No documents yet. PDFs from their jobs and ATU inspections show up here.</div>`;
        const b = box.querySelector("[data-more]"); if (b) b.addEventListener("click", () => paint(docs.length)); };
      paint(8);
    }
    $app.querySelector("[data-edit]").addEventListener("click", () => customerSheet(c, () => showCustomer(id)));
    $app.querySelector("[data-custdep]").addEventListener("change", async (e) => {
      try { await api(`/customers/${id}`, { method: "PATCH", body: { no_deposit: e.target.checked ? 0 : 1 } }); c.no_deposit = e.target.checked ? 0 : 1; toast(e.target.checked ? "Deposits on for this customer's estimates" : "No deposits for this customer's estimates"); }
      catch (x) { toast(x.message); e.target.checked = !e.target.checked; }
    });
    collectCard(id);
    $app.querySelector("[data-new]").addEventListener("click", () => {
      newJob({ site_address: c.address });
      setTimeout(() => { const f = document.querySelector(".scrim form"); if (!f) return; f.querySelector("[name=customer_id]").value = c.id; f.querySelector("[data-cust-q]").value = c.name; f.querySelector("[data-newcust]").classList.add("hidden"); }, 30);
    });
  }

  /* ---------- payment reminders (calls / texts / emails for unpaid invoices) ---------- */
  const DAYN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const hm12 = (t) => { const [h, m] = String(t).split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
  const hoursText = (c) => `${c.days.map((d) => DAYN[d]).join(", ") || "no days"} · ${hm12(c.start)}–${hm12(c.end)}`;
  const nextDue = (x) => (!x.collect_on ? "" : !x.collect_last ? "next round" : (() => { const d = new Date(x.collect_last.replace(" ", "T") + "Z"); d.setDate(d.getDate() + Number(x.collect_every)); return d.toLocaleDateString("en-US", { month: "short", day: "numeric" }); })());
  const logRow = (l, withName) => `<tr><td class="mini" style="white-space:nowrap">${esc(when(l.at))}</td>${withName ? `<td><a href="#/customer/${l.customer_id}">${esc(l.name)}</a></td>` : ""}
    <td>${{ call: "📞 Call", text: "💬 Text", email: "✉️ Email" }[l.channel] || esc(l.channel)}</td><td class="mini">${esc(l.to_addr || "")}</td>
    <td class="mini" style="${l.ok ? "" : "color:#B4382B"}">${esc(l.result || "")}${l.by && l.by !== "Automatic" ? ` · by ${esc(l.by)}` : ""}</td></tr>`;

  async function collectCard(id) {
    const box = document.getElementById("collect"); if (!box) return;
    let d; try { d = await api(`/customers/${id}/collect`); } catch (e) { box.innerHTML = `<h3>Payment reminders</h3><div class="none">${esc(e.message)}</div>`; return; }
    const st = d.settings, o = d.owed;
    box.innerHTML = `<h3>Payment reminders${st.collect_on ? ` <span class="pill st-completed">On the list</span>` : ""}</h3>
      ${o ? `<p style="margin-top:0"><b>${money(o.owed)}</b> owed on ${o.n} invoice${o.n === 1 ? "" : "s"} · oldest ${o.days} days</p>` : `<p class="none" style="margin-top:0">Nothing owed on a sent invoice.</p>`}
      <label class="check"><input type="checkbox" data-k="collect_on" ${st.collect_on ? "checked" : ""}> Send this customer payment reminders</label>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0">Every <input class="i" type="number" min="3" max="90" data-k="collect_every" value="${st.collect_every}" style="width:76px"> days by
        <label class="check"><input type="checkbox" data-k="collect_call" ${st.collect_call ? "checked" : ""}> Call</label>
        <label class="check"><input type="checkbox" data-k="collect_text" ${st.collect_text ? "checked" : ""}> Text</label>
        <label class="check"><input type="checkbox" data-k="collect_email" ${st.collect_email ? "checked" : ""}> Email</label></div>
      <p class="mini">${o ? `Calls/texts to ${esc(o.phone || "— no phone")} · email to ${esc(o.email || "— no email")}<br>` : ""}${d.enabled ? `Goes out ${esc(hoursText(d.cfg))}` : `<b>Reminders are switched off</b> for everyone (Invoicing → Payment reminders)`}${st.collect_on && o ? ` · next: ${esc(nextDue(st))}` : ""}${st.collect_count ? ` · sent ${st.collect_count} time${st.collect_count === 1 ? "" : "s"}` : ""}</p>
      ${st.collect_stop_calls ? `<p class="mini" style="color:#B4382B">Customer pressed 9 to stop reminder calls. <a href="#" data-clear="calls">Turn calls back on</a> (only if they asked)</p>` : ""}
      ${st.collect_stop_texts ? `<p class="mini" style="color:#B4382B">Customer replied STOP to texts; they won't get texts until they text START.</p>` : ""}
      ${o ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${["call", "text", "email"].map((ch) => `<button class="btn small ghost" data-now="${ch}" ${d.in_hours ? "" : "disabled title='Outside calling hours'"}>${{ call: "Call now", text: "Text now", email: "Email now" }[ch]}</button>`).join("")}</div>` : ""}
      ${d.log.length ? `<table class="t" style="margin-top:10px">${d.log.map((l) => logRow(l)).join("")}</table>` : ""}`;
    const save = async (body) => { try { await api(`/customers/${id}/collect`, { method: "PATCH", body }); toast("Saved"); collectCard(id); } catch (e) { toast(e.message, 6000); } };
    box.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("change", () => save({ [el.dataset.k]: el.type === "checkbox" ? el.checked : Number(el.value) })));
    const cl = box.querySelector("[data-clear]"); if (cl) cl.addEventListener("click", (e) => { e.preventDefault(); save({ clear_stop_calls: true }); });
    box.querySelectorAll("[data-now]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { const r = await api(`/customers/${id}/collect/now`, { method: "POST", body: { only: b.dataset.now } }); toast(r.done.join(", ")); } catch (e) { toast(e.message, 6000); }
      setTimeout(() => collectCard(id), 1500);
    }));
  }

  async function showCollections() {
    $app.innerHTML = shell("invoicing", loading());
    const d = await api("/collections");
    const c = d.cfg;
    const on = d.list.filter((x) => x.collect_on).length;
    $app.innerHTML = shell("invoicing", `<a class="back" href="#/invoicing">${I.left} Invoicing</a><div class="pagehead"><h1>Payment reminders</h1></div>
      <div class="card"><h3>${c.enabled ? `<span class="pill st-completed">On</span>` : `<span class="pill st-unsuccessful">Off</span>`} Automatic reminders</h3>
        <p style="margin-top:0">Ticked customers get a call, a text and an email (whichever are ticked for them) with a link to see and pay what they owe, then again every so many days until it's paid.
        Goes out <b>${esc(hoursText(c))}</b>, invoices at least <b>${c.wait_days}</b> days old.${d.in_hours ? "" : " <i>(Outside calling hours right now.)</i>"}</p>
        ${!d.twilio ? `<p class="err">Twilio isn't connected, so only emails will go out.</p>` : !d.voice ? `<p class="err">Calls need a Twilio phone number (TWILIO_FROM); only texts and emails will go out.</p>` : `<p class="mini">Calls and texts come from ${esc(d.from)}. Press 1 rings ${esc(c.transfer)}; press 9 stops calls to that customer.</p>`}
        ${isAdmin() ? `<button class="btn small ${c.enabled ? "ghost" : "primary"}" data-toggle>${c.enabled ? "Switch off" : "Switch on"}</button> <button class="btn small ghost" data-cfg>Hours &amp; wording</button>` : ""}</div>
      <div class="card"><h3>Who owes<span class="count">${d.list.length}</span></h3>
        <p class="mini" style="margin-top:0"><b>${on}</b> ticked · ${money(d.list.reduce((a, x) => a + x.owed, 0))} owed in total. Tick who should get reminders. Check old balances against QuickBooks first: some may already be paid.
        ${d.no_customer && d.no_customer.n ? `<br>${d.no_customer.n} unpaid invoice${d.no_customer.n === 1 ? "" : "s"} (${money(d.no_customer.owed)}) have no customer on the job, so they can't be reminded until one is added.` : ""}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px"><button class="btn small ghost" data-bulk="1">Tick selected</button><button class="btn small ghost" data-bulk="0">Untick selected</button>
          <label class="check"><input type="checkbox" data-all> Select all</label></div>
        <div style="overflow-x:auto"><table class="t"><tr><th></th><th>Customer</th><th class="n">Owed</th><th>Oldest</th><th>On list</th><th>Every</th><th>How</th><th>Last</th></tr>
        ${d.list.map((x) => `<tr data-id="${x.id}"><td><input type="checkbox" data-sel></td><td><a href="#/customer/${x.id}">${esc(x.name)}</a><div class="mini">${esc(x.send_call || "no phone")} · ${esc(x.send_email || "no email")}</div></td>
          <td class="n">${money(x.owed)}<div class="mini">${x.n} inv.</div></td><td class="mini">${x.days} days</td>
          <td><input type="checkbox" data-on ${x.collect_on ? "checked" : ""}></td>
          <td><input class="i" type="number" min="3" max="90" data-every value="${x.collect_every}" style="width:64px"></td>
          <td class="mini">${[x.collect_call && !x.collect_stop_calls ? "📞" : "", x.collect_text && !x.collect_stop_texts ? "💬" : "", x.collect_email ? "✉️" : ""].join(" ")}${x.collect_stop_calls ? " <span title='Pressed 9'>no calls</span>" : ""}</td>
          <td class="mini">${x.collect_last ? esc(when(x.collect_last)) : "—"}${x.last_result ? `<div>${esc(x.last_result)}</div>` : ""}${x.collect_on ? `<div>next ${esc(nextDue(x))}</div>` : ""}</td></tr>`).join("")}</table></div></div>
      ${d.recent.length ? `<div class="card"><h3>Recent reminders</h3><table class="t">${d.recent.map((l) => logRow(l, true)).join("")}</table></div>` : ""}`);
    const patch = async (body) => { try { await api("/collections/bulk", { method: "PATCH", body }); toast("Saved"); } catch (e) { toast(e.message, 6000); } };
    $app.querySelectorAll("tr[data-id]").forEach((tr) => {
      const id = +tr.dataset.id;
      tr.querySelector("[data-on]").addEventListener("change", (e) => patch({ ids: [id], collect_on: e.target.checked }));
      tr.querySelector("[data-every]").addEventListener("change", (e) => patch({ ids: [id], collect_every: Number(e.target.value) }));
    });
    $app.querySelector("[data-all]").addEventListener("change", (e) => $app.querySelectorAll("[data-sel]").forEach((x) => { x.checked = e.target.checked; }));
    $app.querySelectorAll("[data-bulk]").forEach((b) => b.addEventListener("click", async () => {
      const ids = [...$app.querySelectorAll("tr[data-id]")].filter((tr) => tr.querySelector("[data-sel]").checked).map((tr) => +tr.dataset.id);
      if (!ids.length) return toast("Select some customers first");
      await patch({ ids, collect_on: b.dataset.bulk === "1" }); showCollections();
    }));
    const tg = $app.querySelector("[data-toggle]");
    if (tg) tg.addEventListener("click", () => {
      if (c.enabled) return api("/collections/settings", { method: "PUT", body: { enabled: false } }).then(showCollections);
      sheet("Switch on payment reminders?", `<p>The <b>${on}</b> ticked customer${on === 1 ? "" : "s"} will start getting calls, texts and emails <b>${esc(hoursText(c))}</b>, then again on their schedule until paid.</p>
        <p class="mini">Calls are automated (a recorded-style voice). Customers can press 9 to stop calls or reply STOP to texts. Make sure the balances are right first.</p>`,
        { submitLabel: "Switch on", submit: async () => { await api("/collections/settings", { method: "PUT", body: { enabled: true } }); showCollections(); } });
    });
    const cf = $app.querySelector("[data-cfg]");
    if (cf) cf.addEventListener("click", () => sheet("Hours & wording", `
      <div class="grid2"><div><label class="f">Start</label><input class="i" type="time" name="start" value="${esc(c.start)}"></div><div><label class="f">Stop</label><input class="i" type="time" name="end" value="${esc(c.end)}"></div></div>
      <label class="f">Days</label><div style="display:flex;gap:10px;flex-wrap:wrap">${DAYN.map((n, i) => `<label class="check"><input type="checkbox" name="d${i}" ${c.days.includes(i) ? "checked" : ""}> ${n}</label>`).join("")}</div>
      <div class="grid2"><div><label class="f">Start after invoice is (days old)</label><input class="i" type="number" name="wait_days" value="${c.wait_days}"></div>
        <div><label class="f">New customers: every (days)</label><input class="i" type="number" name="every_default" min="3" value="${c.every_default}"></div></div>
      <div class="grid2"><div><label class="f">Skip if owed under ($)</label><input class="i" type="number" name="min_owed" value="${c.min_owed}"></div>
        <div><label class="f">Press 1 rings</label><input class="i" type="tel" name="transfer" value="${esc(c.transfer)}"></div></div>
      <p class="mini">You can use {name}, {amount}, {link} and {phone}.</p>
      <label class="f">What the call says</label><textarea class="i" name="call">${esc(c.call)}</textarea>
      <label class="f">Text</label><textarea class="i" name="text">${esc(c.text)}</textarea>
      <label class="f">Email</label><textarea class="i" name="email" rows="4">${esc(c.email)}</textarea>`, {
      submit: async (f) => {
        f.days = DAYN.map((_, i) => (f["d" + i] ? i : -1)).filter((i) => i >= 0);
        await api("/collections/settings", { method: "PUT", body: f }); showCollections();
      },
    }));
  }

  /* ---------- more ---------- */
  function showMore() {
    $app.innerHTML = shell("more", `<div class="pagehead"><h1>More</h1></div>
      <div class="card more">
        ${isOffice() && can("assistant") ? `<a class="row" href="#/agents"><span>Agents<br><small>Office admin, collections, bookkeeper, operations, CSR, marketing and accountant</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="#/staff"><span>Staff & schedule colours<br><small>Who shows on the schedule, and which login is theirs</small></span>›</a>` : ""}
        ${isOffice() && can("texts") ? `<a class="row" href="#/texts"><span>Texts<br><small>${S.meta.sms_enabled ? "Replies and texts not matched to a job" : "Texting isn't connected yet"}</small></span>${S.meta.unread_texts ? `<b class="nbadge">${S.meta.unread_texts}</b>` : "›"}</a>` : ""}
        ${isOffice() && can("jobs_edit") ? `<a class="row" href="#/permit-mail"><span>Permit emails<br><small>New permits by email become job cards</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="#/applicant"><span>Permit applications<br><small>Agent &amp; submitted by: ${esc(agentInfo().name)}</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="#/texting"><span>Texting (Twilio)<br><small>${S.meta.sms_enabled ? "Connected · " + esc(S.meta.sms_from || "") : "Not connected yet"}</small></span>›</a>` : ""}
        ${can("team") ? `<a class="row" href="#/team"><span>Team<br><small>Work by day, week and month: installs, service calls, pump-outs, loads and revenue per person</small></span>›</a>` : `<a class="row" href="#/progress"><span>My progress<br><small>Your installs, service calls, pump-outs and loads by day, week and month</small></span>›</a>`}
        ${can("settings") ? `<a class="row" href="#/suppliers"><span>Suppliers<br><small>Sand pits and dump stations for truck receipts · materials and trucks</small></span>›</a>` : ""}
        ${can("settings") ? `<a class="row" href="#/forms"><span>Forms<br><small>Upload PDF forms and set what fills each blank from the job</small></span>›</a>` : ""}
        <a class="row" href="#/tasks"><span>Tasks & reminders<br><small>To-dos, reminders, repeating</small></span>›</a>
        ${can("settings") ? `<a class="row" href="#/materials"><span>Materials<br><small>Your price list for estimates and invoices</small></span>›</a>` : ""}
        ${can("settings") && can("billing") ? `<button type="button" class="row" data-crewrates><span>Crew labor cost<br><small>${[1, 2, 3].some((k) => (S.meta.crew_rates || {})[k]) ? [1, 2, 3].filter((k) => S.meta.crew_rates[k]).map((k) => `${k} man ${money(S.meta.crew_rates[k])}`).join(" · ") + " a day" : "Daily cost of a 1, 2 and 3 man crew"}</small></span>›</button>` : ""}
        ${isAdmin() ? `<a class="row" href="#/payments"><span>Payments &amp; QuickBooks<br><small>${S.meta.stripe_enabled ? "Online payments on" : "Online payments not connected"} · QuickBooks ${S.meta.qbo && S.meta.qbo.connected ? (S.meta.qbo.auto ? "sending automatically" : "connected") : "not connected"}</small></span>›</a>` : ""}
        ${can("settings") ? `<a class="row" href="#/wording"><span>Estimate & invoice layout<br><small>Columns, title, logo, colour and the note at the bottom</small></span>›</a>` : ""}
        ${isAdmin() ? `<a class="row" href="#/import"><span>Import from ServiceM8<br><small>${S.meta.mode === "sync" ? "Running side by side" : "Switched over"}${S.meta.last_sync ? ` · last sync ${esc(S.meta.last_sync.slice(0, 16))}` : ""}</small></span>›</a>` : ""}
        ${isOffice() ? `<a class="row" href="/permits/"><span>Permit Progress<br><small>Permits, inspections and documents</small></span>›</a>` : ""}
        ${S.me.role !== "driver" ? `<a class="row" href="/inventory/"><span>Inventory<br><small>Materials and job lists</small></span>›</a>` : ""}
        ${!isOffice() && S.meta.apps && S.meta.apps.driver ? `<a class="row" href="/driver/"><span>Truck receipts<br><small>Dump truck: pit runs and receipts</small></span>›</a>` : ""}${!isOffice() && S.meta.apps && S.meta.apps.pump ? `<a class="row" href="/pump/"><span>Pump truck<br><small>Pump truck: pick-ups and dumps</small></span>›</a>` : ""}
        <button class="row" data-logout><span>Log out<br><small>${esc(S.me.name)} · ${esc(S.me.email)}</small></span>›</button>
      </div>`);
    { const cr = $app.querySelector("[data-crewrates]"); if (cr) cr.addEventListener("click", crewRatesSheet); }
    $app.querySelector("[data-logout]").addEventListener("click", async () => { await api("/auth/logout", { method: "POST", auth: true }).catch(() => {}); S.me = null; authScreen("login"); });
  }

  const PALETTE = ["#2E5A12", "#2F7FA8", "#A86A00", "#B4382B", "#6B4FA0", "#0E8A7A", "#C2551E", "#5A6652", "#8A6A3F", "#3D6FD1", "#9A3D7A", "#4D8B1F", "#1F6E5A", "#7A5C00", "#B0476A"];
  function showStaff() {
    const admin = isAdmin();
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Staff</h1><div class="grow"></div>${admin ? `<button class="btn primary" data-new>${I.plus} Add</button>` : ""}</div>
      <div class="note-info" style="margin-bottom:12px">People, logins and access are managed in the <a href="/staff/#/team">Staff app</a>. Everyone active here is brought in automatically; name, title, phone, board row and colour saved there update this list.</div>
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
    $app.innerHTML = shell("more", `<a class="back" href="#/more">${I.left} More</a><div class="pagehead"><h1>Import from ServiceM8</h1></div>
      <div class="card"><h3>What's here now</h3>
        <dl class="kv"><dt>Customers</dt><dd>${c.customers}</dd><dt>Jobs</dt><dd>${c.jobs}</dd><dt>Bookings</dt><dd>${c.visits}</dd><dt>Notes</dt><dd>${c.notes}</dd><dt>Files</dt><dd>${c.files}</dd><dt>Staff</dt><dd>${c.staff}</dd></dl>
        <p class="mini" style="margin-top:8px">${st.imported_at ? `Imported ${esc(st.imported_at.slice(0, 16))}. ` : "Nothing imported yet. "}${st.last_sync ? `Last sync ${esc(st.last_sync.slice(0, 16))}.` : ""}</p></div>
      <div class="card"><h3>Import from ServiceM8</h3>
        ${st.sm8_connected ? `<p>Copies staff, categories, badges, queues, job templates, tax rates, materials, customers, contacts, every job with its line items and payments, the schedule, notes and the list of job files. Running it again updates what's here instead of making duplicates. Files are copied the first time someone opens them.</p>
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
          if (["staff", "category", "badge", "queue", "jobtemplate", "taxrate"].includes(r.id)) await loadMeta();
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
      if ((m = p.match(/^\/job\/(\d+)$/))) { await showJob(+m[1]); if (params && params.get && params.get("asbuilt") === "1") { history.replaceState(null, "", `#/job/${m[1]}`); const b = $app.querySelector("[data-asbuilt]"); if (b) b.click(); } return; }
      if (p === "/tasks") return await showTasks(params);
      if (p === "/progress") return showProgress();
      if (p === "/dispatch" || p === "/schedule") { if (can("schedule")) return await showSchedule(params); location.hash = "#/"; return; }
      if (p === "/invoicing") { if (can("billing")) return await showInvoicing(params); location.hash = "#/"; return; }
      if (p === "/team" && can("team")) return showTeam();
      if (p.startsWith("/team/") && can("team")) return showTeamMember(+p.split("/")[2]);
      if (p === "/texts" && can("texts") && isOffice()) return await showTexts(params);
      if (p === "/materials" && can("settings")) return await showMaterials();
      if (p === "/wording" && can("settings")) return showWording();
      if (p === "/forms" && can("settings")) return await showForms();
      if (p === "/permit-mail" && can("jobs_edit")) return await showPermitMail();
      if (p === "/suppliers" && can("settings")) return await showSuppliers();
      if ((m = p.match(/^\/form\/(\d+)$/)) && can("settings")) return await showFormSetup(+m[1]);
      if (p === "/collections" && can("payments")) return await showCollections();
      if (!isOffice()) { location.hash = "#/"; return; }
      if (p === "/sand" && can("schedule")) { $app.innerHTML = shell("dispatch", loading(), { wide: true }); return await window.SandPlan.page({ app: $app, shell, toast, sheet }); }
      if (p === "/agents" && can("assistant")) { $app.innerHTML = shell("more", loading()); return await Agents.showList({ app: $app, shell, api, toast }); }
      if ((m = p.match(/^\/agents\/([a-z]+)$/)) && can("assistant")) { $app.innerHTML = shell("more", loading()); return await Agents.showOne(m[1], { app: $app, shell, api, toast, sheet, staff: S.meta.staff.filter((s) => s.active) }); }
      if (p === "/jobs") return await showJobs(params);
      if (p === "/texting" && isAdmin()) return showTexting();
      if (p === "/payments" && isAdmin()) return await showPayments(params);
      if (p === "/applicant" && isAdmin()) return showApplicant();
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
      if (!["admin", "staff", "crew", "driver"].includes(S.me.role)) { $app.innerHTML = `<div class="auth"><div class="card"><h1>No CRM access</h1><p class="c">Your login is for Permit Progress only.</p><p style="text-align:center"><a href="/permits/">Open Permit Progress</a></p></div></div>`; return; }
      await loadMeta();
      route();
      pollNotif();
    } catch (e) { $app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  /* ---------- notifications bell ---------- */
  const NICON = { text: "sms", email: "mail", approved: "file", paid: "money", inspection: "cal", permit: "file", suggestion: "edit", task: "check", reminder: "bell", agent: "chart" };
  const nAgo = (t) => { const d = new Date(String(t).replace(" ", "T") + "Z"), m = Math.round((Date.now() - d) / 60000); if (isNaN(m)) return ""; if (m < 60) return `${Math.max(1, m)} min ago`; if (m < 1440) return `${Math.round(m / 60)} hr ago`; return d.toLocaleDateString("en-US", { month: "short", day: "numeric" }); };
  function paintBell() {
    const n = (S.notif && S.notif.count) || 0;
    document.querySelectorAll(".bell .bcount").forEach((b) => { b.hidden = !n; b.textContent = n > 99 ? "99+" : String(n); });
    document.querySelectorAll(".bell").forEach((b) => b.setAttribute("aria-label", n ? `Notifications, ${n} new` : "Notifications"));
  }
  let notifAt = 0;
  async function pollNotif(soft) {
    if (!S.me || !isOffice() || document.hidden) return;
    if (soft && Date.now() - notifAt < 15000) return;
    notifAt = Date.now();
    try { S.notif = await api("/notifications"); paintBell(); } catch (e) {}
  }
  setInterval(pollNotif, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollNotif(); });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-bell]"), panel = document.querySelector(".notifp");
    if (!b) { if (panel && !panel.hidden && !e.target.closest(".notifp")) { panel.hidden = true; document.querySelector("[data-bell]").setAttribute("aria-expanded", "false"); } return; }
    if (!panel) return;
    if (!panel.hidden) { panel.hidden = true; b.setAttribute("aria-expanded", "false"); return; }
    panel.hidden = false; b.setAttribute("aria-expanded", "true");
    panel.innerHTML = `<div class="mini" style="padding:12px">Loading…</div>`;
    try { S.notif = await api("/notifications"); } catch (err) { panel.innerHTML = `<div class="err" style="margin:10px">${esc(err.message)}</div>`; return; }
    const items = S.notif.items || [];
    panel.innerHTML = `<div class="nhead"><b>Notifications</b><span class="mini">last 14 days</span></div>` + (items.length ? items.map((n) => `<a class="nitem ${n.new ? "new" : ""}" href="${esc(n.href)}">
        <span class="nic k-${esc(n.kind)}">${I[NICON[n.kind]] || ""}</span><span class="nb"><b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ""}<small>${esc(nAgo(n.at))}</small></span></a>`).join("")
      : `<div class="mini" style="padding:14px">Nothing new. Texts, emails, approvals, online payments and permit inspection updates show up here.</div>`);
    panel.querySelectorAll(".nitem").forEach((a) => a.addEventListener("click", () => { panel.hidden = true; }));
    if (S.notif.count) { try { await api("/notifications/seen", { method: "POST" }); } catch (err) {} S.notif.count = 0; paintBell(); }
  });

  window.addEventListener("hashchange", () => setTimeout(() => pollNotif(true), 400));
  window.addEventListener("hashchange", route);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/crm/sw.js").catch(() => {});
  boot();
})();
