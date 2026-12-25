/* Septic Specialists team portal: one login, then the CRM, Permit Progress and Inventory.
   Logins are the shared Permit Progress logins (/api/permits/auth/*); counts come from /api/crm/hub. */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const I = {
    crm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
    permits: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 4h6v3H9zM7 5H5v16h14V5h-2M9 12l2 2 4-4M9 17h6"/></svg>',
    inventory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/></svg>',
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M2 6h11v10H2zM13 9h4l4 4v3h-8z"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/></svg>',
    staff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2.5"/><path d="M5 17a4 4 0 0 1 8 0M15 9h3M15 13h3"/></svg>',
    fleet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h11v-5H8l-2 3H3zM14 13l3-7 4 4-2 2"/><circle cx="6" cy="19.5" r="1.5"/><circle cx="12" cy="19.5" r="1.5"/></svg>',
    helper: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5a4 4 0 0 1 5-3.9l-2.6 2.6 1.9 1.9 2.6-2.6a4 4 0 0 1-5.2 4.8L8.500 17a2.100 2.100 0 0 1-3-3l7.700-7.700"/><path d="M4 4h5M4 8h3"/></svg>',
    paralegal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16M8 20h8M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z"/></svg>',
    training: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9l10-5 10 5-10 5zM6 11.500V16c2 2.500 10 2.500 12 0v-4.500M22 9v6"/></svg>',
    marketing: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
    wrench: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8V21h3.2l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/></svg>',
    service: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="9" width="18" height="11" rx="3"/><path d="M7 9V6h4v3M15 9V7h2v2M3 14h18"/></svg>',
    idea: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/></svg>',
  };
  let me = null;
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  const hm = (s) => { if (!s) return ""; const [h, m] = s.slice(11, 16).split(":").map(Number); return `${((h + 11) % 12) + 1}${m ? ":" + String(m).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`; };
  const lstat = (n, label, href) => (n === null || n === undefined ? "" : `<div><a href="${href}" style="display:block;text-decoration:none;color:inherit"><b>${n}</b><span>${esc(label)}</span></a></div>`);
  const stat = (n, label, cls = "") => (n === null || n === undefined ? "" : `<div><b class="${n ? cls : ""}">${n}</b><span>${esc(label)}</span></div>`);
  const stats = (...cells) => { const c = cells.filter(Boolean); return c.length ? `<div class="stats" style="grid-template-columns:repeat(${c.length},1fr)">${c.join("")}</div>` : ""; };

  function login(kind = "login") {
    const forms = {
      login: `<h1>Team login</h1><p class="c">CRM · Permits · Inventory · Fleet · Staff</p>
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
        if (kind === "login") { await api("/api/permits/auth/login", { method: "POST", body: f }); await boot(); }
        else { await api("/api/permits/auth/forgot", { method: "POST", body: f }); box.innerHTML = `<div class="note-info">If that email has a login, a reset link is on its way.</div>`; }
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      finally { btn.disabled = false; }
    });
  }

  function render(d) {
    const role = d.user.role, office = d.perms ? !!d.perms.jobs_all : role === "admin" || role === "staff";
    const P = (k) => (d.perms ? !!d.perms[k] : office);
    const c = d.crm || {}, p = d.permits || {}, v = d.inventory || {};
    const tiles = [];
    if (d.apps.crm) tiles.push(`<div class="tile crm"><a class="hd" href="/crm/"><div class="ico">${I.crm}</div><div><h2>${office ? "CRM" : "My day"}</h2><div class="d">${office ? "Jobs, dispatch board, invoicing and customers" : "Your jobs, schedule, check in and out, notes, photos and activity"}</div></div></a>
      ${office && d.crm && !c.imported && role === "admin" ? `<div class="next">ServiceM8 data isn't in yet. Open the CRM → More → ServiceM8 → Start import.</div>` : ""}
      ${!office && c.next ? `<div class="next"><b>${c.on_site ? "On site now" : "Next"}: ${c.next.start_at.slice(0, 10) === d.today ? "" : esc(new Date(c.next.start_at.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })) + " "}${hm(c.next.start_at)}</b> · #${esc(c.next.job_no)} ${esc(c.next.customer || "")}<br>${esc(c.next.site_address || "")}
        <div style="margin-top:6px;display:flex;gap:12px;flex-wrap:wrap"><a href="/crm/#/job/${c.next.job_id}" style="font-weight:700">Open job</a>${c.next.site_address ? `<a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.next.site_address)}" style="font-weight:700">Directions</a>` : ""}</div></div>` : ""}
      ${!office && c.linked && !c.next ? `<div class="next">Nothing else booked for you this week.</div>` : ""}
      ${!office && c.upcoming && c.upcoming.length > 1 ? `<div class="mylist">${c.upcoming.slice(c.next ? 1 : 0, 4).map((v) => `<a href="/crm/#/job/${v.job_id}"><b>${v.start_at.slice(0, 10) === d.today ? "Today" : esc(new Date(v.start_at.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { weekday: "short" }))} ${hm(v.start_at)}</b> #${esc(v.job_no)} ${esc(v.customer || v.site_address || "")}</a>`).join("")}</div>` : ""}
      ${!office && d.crm && c.linked === false ? `<div class="next">Your login isn't linked to your name on the schedule yet. Ask the office.</div>` : ""}
      ${office ? `<div class="quick">${P("schedule") ? `<a href="/crm/#/dispatch">Dispatch board</a>` : ""}${P("billing") ? `<a href="/crm/#/invoicing">Invoicing</a>` : ""}<a href="/crm/#/jobs">Jobs</a><a href="/crm/#/customers">Customers</a>${P("team") ? `<a href="/crm/#/team">Team</a>` : ""}</div>`
        : `<div class="quick"><a href="/crm/#/">My schedule</a><a href="/crm/#/">My activity</a><a href="/crm/#/progress">My progress</a>${P("schedule") ? `<a href="/crm/#/dispatch">Dispatch</a>` : ""}</div>`}
      ${office ? stats(c.to_schedule !== undefined && P("schedule") ? stat(c.to_schedule, "To schedule", "warn") : "", P("billing") ? stat(c.to_invoice, "To invoice", "warn") : "", P("payments") ? stat(c.unpaid, "Unpaid", "bad") : "")
        : stats(stat(c.linked ? `${c.done_today || 0}/${c.my_today || 0}` : c.my_today, "Done today"), stat(c.week_ahead, "Next 7 days"), c.week ? stat(c.week.jobs, "Jobs this week") : "", c.week && c.week.loads ? stat(c.week.loads, "Loads this week") : c.week && c.week.pumpouts ? stat(c.week.pumpouts, "Pump-outs this week") : "")}
      ${!office && c.activity && c.activity.length ? `<div class="myact"><div class="h">Recent activity</div>${c.activity.slice(0, 4).map((a) => `<div>${esc(a.text.length > 70 ? a.text.slice(0, 70) + "…" : a.text)}<small>${esc(new Date(a.at.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }))} ${hm(a.at)}</small></div>`).join("")}</div>` : ""}
      <a class="open" href="/crm/">${office ? "Open CRM" : "Open my day"} <span>›</span></a></div>`);
    if (d.apps.helper) {
      const nj = !office && c.next ? c.next.job_id : null;
      tiles.push(`<div class="tile helper"><a class="hd" href="/helper/"><div class="ico">${I.helper}</div><div><h2>Field Helper</h2><div class="d">Stuck on a job? Show it a photo or video, or just talk. It helps you find the problem.</div></div></a>
      ${nj ? `<div class="quick"><a href="/helper/?job=${nj}">Help with job #${esc(c.next.job_no)}</a></div>` : ""}
      <a class="open" href="/helper/">Get help with a problem <span>›</span></a></div>`);
    }
    if (d.apps.permits) tiles.push(`<div class="tile permits"><a class="hd" href="/permits/"><div class="ico">${I.permits}</div><div><h2>Permits</h2><div class="d">${office ? "Permits, inspections, PPI and finals" : "Inspections requested from you"}</div></div></a>
      ${office ? `<div class="quick"><a href="/permits/#/">All permits</a><a href="/permits/#/inspections">Inspections</a></div>` : ""}
      ${office ? stats(stat(p.open, "Open permits"), stat(p.requested, "Insp. requested", "warn"), stat(p.waiting_final, "Waiting final")) : stats(stat(p.requested, "Requested", "warn"), stat(p.scheduled, "Scheduled"))}
      <a class="open" href="/permits/">Open Permits <span>›</span></a></div>`);
    if (d.apps.inventory) tiles.push(`<div class="tile inventory"><a class="hd" href="/inventory/"><div class="ico">${I.inventory}</div><div><h2>Inventory</h2><div class="d">${office ? "Materials, job lists and reorders" : "Pull materials for your jobs"}</div></div></a>
      ${office ? `<div class="quick"><a href="/inventory/#/">Scan</a><a href="/inventory/#/lists">Job lists</a><a href="/inventory/#/reorder">Reorder</a></div>` : ""}
      ${office ? stats(stat(v.low, "Low stock", "bad"), stat(v.open_lists, "Open job lists"), stat(v.items, "Items")) : stats(stat(v.open_lists, "Open job lists"))}
      <a class="open" href="/inventory/">Open Inventory <span>›</span></a></div>`);
    const tk = d.trucks || {};
    if (d.apps.driver) tiles.push(`<div class="tile driver"><a class="hd" href="/driver/"><div class="ico">${I.truck}</div><div><h2>Truck receipts</h2><div class="d">For the dump truck. Pit runs and receipts, sent to the job and the pit</div></div></a>
      ${d.trucks ? stats(lstat(tk.pit_runs, "Pit runs scheduled", "/driver/#pits"), lstat(tk.pit_done, "Pit receipts this week", "/driver/#pitdone")) : ""}
      <a class="open" href="/driver/">Open receipts <span>›</span></a></div>`);
    if (d.apps.fleet) {
      const f = d.fleet || {};
      tiles.push(`<div class="tile fleet"><a class="hd" href="/fleet/"><div class="ico">${I.fleet}</div><div><h2>Fleet & equipment</h2><div class="d">${f.manage ? "Trucks and machines: check-outs, miles and hours, maintenance and problems" : "Scan to check out a truck or machine, log miles and hours, report problems"}</div></div></a>
      <div class="quick"><a href="/fleet/">Scan</a>${f.manage ? `<a href="/fleet/#/due">Due</a><a href="/fleet/#/problems">Problems</a><a href="/fleet/#/log">Who used what</a>` : `<a href="/fleet/#/log">My history</a>`}</div>
      ${f.manage ? stats(stat(f.out, "Out now"), stat(f.due, "Service due", "warn"), stat(f.issues, "Problems", "bad")) : stats(stat(f.mine, "Out to you", "warn"), stat(f.out, "Out now"), stat(f.down, "Down"))}
      <a class="open" href="/fleet/">Open Fleet <span>›</span></a></div>`);
    }
    if (d.apps.pump) {
      const k = d.service || {}, all = P("jobs_all");
      tiles.push(`<div class="tile service"><a class="hd" href="/pump/"><div class="ico">${I.service}</div><div><h2>Pump truck</h2><div class="d">${all ? "The day's run, pick-ups, dumps, tank records and the driver's scoreboard" : "Your run, pick-ups, dumps, tank records and your scoreboard"}</div></div></a>
      <div class="quick"><a href="/pump/#/route">Schedule</a><a href="/pump/#/tanks">Find a tank</a><a href="/pump/#/board">Scoreboard</a></div>
      <div data-tgauge style="padding:0 14px"></div>
      ${stats(all ? lstat(k.open_pump, "Open pump-outs", "/pump/#/fit") : "", lstat(k.undumped, "Not dumped", "/pump/"))}
      <a class="open" href="/pump/">Open Pump truck <span>›</span></a></div>`);
    }
    if (d.apps.service) {
      const k = d.service || {}, all = P("jobs_all");
      tiles.push(`<div class="tile service"><a class="hd" href="/service/"><div class="ico">${I.wrench}</div><div><h2>Service</h2><div class="d">${all ? "Service calls, ATU maintenance and inspections, and the techs' scoreboard" : "Your service calls, ATU inspections and your scoreboard"}</div></div></a>
      <div class="quick"><a href="/service/">Work orders</a>${all ? `<a href="/service/#/atu">ATU contracts</a><a href="/service/#/inspections">Inspections</a>` : ""}<a href="/service/#/board">Scoreboard</a></div>
      ${all ? stats(lstat(k.open_service, "Open work", "/service/"), lstat(k.visits, "ATU visits due", "/service/#/atu"), lstat(k.drafts, "Reminders", "/service/#/reminders")) : ""}
      <a class="open" href="/service/">Open Service <span>›</span></a></div>`);
    }
    if (d.apps.marketing) {
      const k = d.marketing || {};
      tiles.push(`<div class="tile marketing"><a class="hd" href="/marketing/"><div class="ico">${I.marketing}</div><div><h2>Marketing</h2><div class="d">Google Ads, Business Profile, Facebook, reviews, posts and leads</div></div></a>
      <div class="quick"><a href="/marketing/#/leads">Leads</a><a href="/marketing/#/reviews">Reviews</a><a href="/marketing/#/posts">New post</a></div>
      ${stats(lstat(k.leads_week, "leads this week", "/marketing/#/leads"), lstat(k.new_leads, "new", "/marketing/#/leads"))}
      <a class="open" href="/marketing/">Open Marketing <span>›</span></a></div>`);
    }
    if (d.apps.paralegal) {
      const g = d.paralegal || {};
      tiles.push(`<div class="tile paralegal"><a class="hd" href="/paralegal/"><div class="ico">${I.paralegal}</div><div><h2>Paralegal</h2><div class="d">Notices to owner, liens, demand letters and small claims, with an agent that prepares them</div></div></a>
      <div class="quick"><a href="/paralegal/#/">To do</a><a href="/paralegal/#/ask">Ask the paralegal</a></div>
      ${stats(stat(g.late, "Urgent", "bad"), stat(g.now, "To do", "warn"), stat(g.approve, "To approve", "warn"))}
      <a class="open" href="/paralegal/">Open Paralegal <span>›</span></a></div>`);
    }
    if (d.apps.staff) {
      const s = d.staff || {}, mg = s.manage;
      tiles.push(`<div class="tile staff"><a class="hd" href="/staff/"><div class="ico">${I.staff}</div><div><h2>Staff</h2><div class="d">${mg ? "Timecards, pay stubs, time off, training, records and app access" : "Your hours, pay stubs, jobs, time off and training"}</div></div></a>
      ${mg ? `<div class="quick"><a href="/staff/#/team">Team</a><a href="/staff/#/timeoff">Time off</a><a href="/staff/#/hours">Hours</a><a href="/staff/#/paystubs">Pay stubs</a></div>` : `<div class="quick"><a href="/staff/#/hours">My hours</a><a href="/staff/#/pay">Pay stubs</a><a href="/staff/#/timeoff">Time off</a></div>`}
      ${mg ? stats(stat(s.pending, "Time off to OK", "warn"), stat(s.off_today, "Off today"), stat(s.expiring, "Training expiring", "bad"))
           : stats(stat(s.to_sign, "To sign", "warn"), stat(s.my_pending, "Requests pending"), stat(s.new_stubs, "New pay stubs"))}
      <a class="open" href="/staff/">Open Staff <span>›</span></a></div>`);
    }
    tiles.push(`<div class="tile training"><a class="hd" href="/training/"><div class="ico">${I.training}</div><div><h2>Training</h2><div class="d">${role === "inspector" ? "How to use the inspector portal" : role === "driver" ? "Truck driver lessons" : role === "crew" ? "Installer and service lessons" : "Lessons for installers, service techs, drivers and the inspector"} · En español también</div></div></a>
      ${office ? `<div class="quick"><a href="/training/#trainer">For the trainer</a></div>` : ""}
      <a class="open" href="/training/">Open Training <span>›</span></a></div>`);
    const hr = new Date().getHours();
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><div class="who">${esc(d.user.name)}</div></header>
      <div class="hub"><h1>Good ${hr < 12 ? "morning" : hr < 17 ? "afternoon" : "evening"}, ${esc(d.user.name.split(" ")[0])}</h1>
        <p class="lead">Everything in one place. Tap an app to open it.</p>
        ${(() => { const n = (d.fleet && d.fleet.alerts) || d.help_alerts || 0; return n ? `<a href="${d.apps.fleet ? "/fleet/#/map" : "/staff/"}" style="display:block;background:#C62828;color:#fff;border-radius:14px;padding:14px 16px;margin-bottom:14px;text-decoration:none;font-weight:800">${n} help request${n > 1 ? "s" : ""} open — someone needs help with a vehicle or equipment. Open the map ›</a>` : ""; })()}
        ${d.apps.staff && role !== "admin" && role !== "staff" ? `<div style="margin-bottom:14px"><a href="/staff/#/help" style="display:flex;align-items:center;justify-content:center;gap:8px;min-height:52px;border-radius:14px;background:#C62828;color:#fff;font-weight:800;text-decoration:none">Vehicle or equipment trouble? Get help</a></div>` : ""}
        <div class="tiles">${tiles.join("") || `<div class="empty">Your login doesn't have access to any apps yet. Ask the office.</div>`}</div>
        <div class="idea"><div class="ico">${I.idea}</div><div class="sp"><b>Have an idea to make these apps better?</b><p>Send a suggestion. Add a photo, screenshot or document to show what you mean.</p></div>
          <div class="acts"><button class="btn primary small" id="sg">Make a suggestion</button><a class="btn ghost small" href="#/suggestions">${role === "admin" ? "See all suggestions" : "My suggestions"}</a></div></div>
        <div class="foot"><span>Add this page to your phone's home screen to open everything from one icon.</span><button class="btn ghost small" id="lo">Log out</button></div></div>`;
    document.getElementById("sg").addEventListener("click", () => suggest());
    const tg = $app.querySelector("[data-tgauge]"); if (tg && window.TruckGauge) window.TruckGauge.mount(tg, { small: true });
    document.getElementById("lo").addEventListener("click", async () => { await api("/api/permits/auth/logout", { method: "POST" }).catch(() => {}); login(); });
  }

  async function showSuggestions() {
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><a class="btn ghost small" href="#/">‹ Back</a></header><div class="hub" id="sgl"></div>`;
    window.Suggest.list(document.getElementById("sgl"));
  }
  const suggest = () => window.Suggest.open();

  async function boot() {
    try {
      const st = await api("/api/permits/auth/status");
      if (!st.user) return login();
      if (location.hash === "#/suggestions") return showSuggestions();
      render(await api("/api/crm/hub"));
    } catch (e) { $app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  // Refresh the counts when the page comes back into view (e.g. after using one of the apps).
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && document.querySelector(".tiles")) boot(); });
  window.addEventListener("hashchange", () => { if (!document.querySelector(".auth")) boot(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/portal/sw.js").catch(() => {});
  boot();
})();
