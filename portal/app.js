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
    if (d.apps.permits) tiles.push(`<div class="tile permits"><a class="hd" href="/permits/"><div class="ico">${I.permits}</div><div><h2>Permits</h2><div class="d">${office ? "Permits, inspections, PPI and finals" : "Inspections requested from you"}</div></div></a>
      ${office ? `<div class="quick"><a href="/permits/#/">All permits</a><a href="/permits/#/inspections">Inspections</a></div>` : ""}
      ${office ? stats(stat(p.open, "Open permits"), stat(p.requested, "Insp. requested", "warn"), stat(p.waiting_final, "Waiting final")) : stats(stat(p.requested, "Requested", "warn"), stat(p.scheduled, "Scheduled"))}
      <a class="open" href="/permits/">Open Permits <span>›</span></a></div>`);
    tiles.push(`<div class="tile training"><a class="hd" href="/training/"><div class="ico">${I.training}</div><div><h2>Training</h2><div class="d">${role === "inspector" ? "How to use the inspector portal" : role === "driver" ? "Truck driver lessons" : role === "crew" ? "Installer and service lessons" : "Lessons for installers, service techs, drivers and the inspector"} · En español también</div></div></a>
      ${office ? `<div class="quick"><a href="/training/#trainer">For the trainer</a></div>` : ""}
      <a class="open" href="/training/">Open Training <span>›</span></a></div>`);
    // The apps, small: the front page is about what to do, not where to look.
    const ico = (cls, href, svg, name, badge, bad) => `<a class="ap ${cls}" href="${href}"><span class="ico">${svg}</span>${badge ? `<i class="${bad ? "bad" : ""}" aria-label="${badge} waiting">${badge}</i>` : ""}<b>${name}</b></a>`, A = d.apps, fl = d.fleet || {}, sf = d.staff || {}, pg = d.paralegal || {}, sv = d.service || {}, nowD = d.now || {};
    const icons = [A.crm && ico("crm", "/crm/", I.crm, office ? "CRM" : "My day"), A.pump && ico("service", "/pump/", I.service, "Pump truck"), A.driver && ico("driver", "/driver/", I.truck, "Truck receipts"), A.service && ico("service", "/service/", I.wrench, "Service"), A.helper && ico("helper", "/helper/", I.helper, "Field Helper"), A.permits && ico("permits", "/permits/", I.permits, "Permits", p.requested), A.inventory && ico("inventory", "/inventory/", I.inventory, "Inventory", office ? v.low : 0), A.fleet && ico("fleet", "/fleet/", I.fleet, "Fleet", fl.manage ? (fl.issues || 0) + (fl.due || 0) : fl.mine), A.paralegal && ico("paralegal", "/paralegal/", I.paralegal, "Paralegal", (pg.late || 0) + (pg.now || 0), pg.late), A.marketing && ico("marketing", "/marketing/", I.marketing || I.idea, "Marketing"), A.staff && ico("staff", "/staff/", I.staff, "Staff", sf.manage ? sf.pending : (sf.to_sign || 0) + (sf.new_stubs || 0)), ico("training", "/training/", I.training, "Training")].filter(Boolean).join("");
    const hr = new Date().getHours();
    if (role !== "inspector") return front(d, icons, hr, d.now && d.now.track ? d.now.track === "office" : office, P);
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

  /* ---------- the front page ---------- */
  const dayName = (x) => new Date(x + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }), t12 = (s) => { const [h, m] = s.slice(11, 16).split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; }, pl = (n, a, b) => `${n} ${n === 1 ? a : b || a + "s"}`;
  const saveStart = (k) => api("/api/work/start", { method: "POST", body: { k } });
  function front(d, icons, hr, office, P) {
    const N = d.now || {}, c = d.crm || {}, st = N.start, sd = N.sand, sv = d.service || {}, tk = d.trucks || {}, W = [], add = (n, text, href, bad) => { if (n) W.push(`<a class="nw ${bad ? "bad" : ""}" href="${href}"><b>${n}</b><span>${text}</span><em>›</em></a>`); };
    if (office) {
      add(sd && sd.short, `${sd && sd.short === 1 ? "install" : "installs"} ${sd ? dayName(sd.day) : ""} without sand arranged`, "/crm/#/sand", true); add(N.texts, `${N.texts === 1 ? "customer text" : "customer texts"} to read`, "/crm/#/texts", true);
      add(N.agents, `${N.agents === 1 ? "thing" : "things"} from your agents to approve`, "/crm/#/agents"); add(N.no_driver, `${N.no_driver === 1 ? "job" : "jobs"} in the next week with nobody picked`, "/crm/#/dispatch"); add(P("schedule") ? c.to_schedule : 0, `${c.to_schedule === 1 ? "job" : "jobs"} to schedule`, "/crm/#/dispatch"); add(N.unbooked, `work ${N.unbooked === 1 ? "order" : "orders"} your crew opened, not booked`, "/crm/#/dispatch");
      add(N.ready, `${N.ready === 1 ? "job" : "jobs"} with the work done, to complete`, "/crm/"); add(P("billing") ? c.to_invoice : 0, `finished ${c.to_invoice === 1 ? "job" : "jobs"} to invoice`, "/crm/#/invoicing?view=ready"); add(N.drafts, `customer ${N.drafts === 1 ? "reminder" : "reminders"} to look over`, "/service/#/reminders"); add(d.staff && d.staff.manage && d.staff.pending, "time off requests", "/staff/#/timeoff");
    }
    const next = !office && c.next, more = next && c.upcoming ? c.upcoming.filter((v) => v.start_at.slice(0, 10) === d.today && v.job_id !== next.job_id) : [];
    const big = office ? "" : N.track === "pump" ? `<div class="hero"><div data-tgauge></div><a class="go" href="/pump/">Open my run</a></div>` : N.track === "dump" ? `<div class="hero"><small>Dump truck</small><h2>${tk.pit_runs ? pl(tk.pit_runs, "pit run") + " to do" : "No pit runs booked"}</h2><a class="go" href="/driver/">Open my pit runs</a></div>` : "";
    const job = next ? `<div class="hero"><small>${c.on_site ? "On site now" : next.start_at.slice(0, 10) === d.today ? `Next, ${t12(next.start_at)}` : `Next: ${dayName(next.start_at.slice(0, 10))}, ${t12(next.start_at)}`}</small><h2>${esc(String(next.site_address || "").split(",")[0] || "Job #" + next.job_no)}</h2><p>#${esc(next.job_no)}${next.customer ? " · " + esc(next.customer) : ""}</p><a class="go" href="/crm/#/job/${next.job_id}">Open job</a><div class="two2">${next.site_address ? `<a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(next.site_address)}">Directions</a>` : ""}${d.apps.helper ? `<a href="/helper/?job=${next.job_id}">Get help with it</a>` : ""}</div>${more.length ? `<p class="mo">Later today: ${more.map((v) => `<a href="/crm/#/job/${v.job_id}">${t12(v.start_at)} ${esc(String(v.site_address || "").split(",")[0] || "#" + v.job_no)}</a>`).join(", ")}</p>` : ""}</div>`
      : !office && !big ? `<div class="hero"><small>My day</small><h2>${c.linked === false ? "Your login isn't linked to the schedule" : "Nothing booked for you yet"}</h2><p>${c.linked === false ? "Ask the office to link it to your name." : "New jobs show up here as soon as they're booked."}</p></div>` : "";
    const LS = { phone: ["Put this on your phone's home screen", "iPhone: tap Share, then Add to Home Screen. Android: tap the menu, then Install app."], lessons: ["Do your first lessons", ""], job: [N.track === "pump" ? "Log one real load with your trainer" : N.track === "dump" ? "Make one real receipt with your trainer" : "Do one real job with your trainer", N.track === "pump" ? "A pick-up and a dump. This ticks itself." : N.track === "dump" ? "This ticks itself when the receipt is saved." : "Check in, add photos, check out. This ticks itself."] };
    const start = st && !st.done && !st.hidden ? `<section class="start"><h2>${office ? "Getting started" : "Your first day"}</h2><ol><li class="ok"><b>Log in</b></li>${st.steps.map((x) => `<li class="${x.done ? "ok" : ""}"><b>${LS[x.k][0]}${x.k === "lessons" && !x.done ? ` (${x.n} of ${x.of})` : ""}</b>${x.done ? "" : x.k === "lessons" ? `<a class="btn small primary" href="/training/#${x.next}">${x.n ? "Next lesson" : "Start"}</a>` : `<small>${LS[x.k][1]}</small>${x.k === "phone" ? `<button type="button" class="btn small ghost" data-st="phone">I did it</button>` : ""}`}</li>`).join("")}</ol>${office ? `<button type="button" class="linkbtn" data-st="hide">I know my way around. Hide this.</button>` : ""}</section>` : "";
    const help = (d.fleet && d.fleet.alerts) || d.help_alerts || 0;
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><div class="who">${esc(d.user.name)}</div></header>
      <div class="hub fp"><h1>Good ${hr < 12 ? "morning" : hr < 17 ? "afternoon" : "evening"}, ${esc(d.user.name.split(" ")[0])}</h1>
        ${help ? `<a class="alarm" href="${d.apps.fleet ? "/fleet/#/map" : "/staff/"}">${pl(help, "help request")} open. Someone needs help with a vehicle or equipment ›</a>` : ""}
        ${office ? "" : start + (N.track === "pump" || N.track === "dump" ? big + job : job)}
        ${office ? `${N.summary ? `<a class="sumry" href="/crm/#/agents/office"><small>This morning's summary</small>${esc(N.summary)}</a>` : ""}<section class="needs"><h2>Needs you</h2>${W.join("") || `<p class="mini">Nothing waiting. Nice.</p>`}</section>
          ${N.today || sd ? `<div class="facts">${N.today ? `<a href="/crm/#/dispatch"><b>${N.today.booked}</b>booked today</a><a href="/crm/#/dispatch"><b>${N.today.in}</b>checked in</a>` : ""}${sd ? `<a href="/crm/#/sand"><b>${sd.installs}</b>installs ${new Date(sd.day + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}</a><a href="/crm/#/sand"><b>${sd.undated}</b>need sand, no date</a>` : ""}</div>` : ""}
          ${d.apps.pump ? `<div data-tgauge></div>` : ""}${start}` : ""}
        <h2 class="aph">Apps</h2><div class="aps">${icons}</div>
        ${office ? `<div class="lk">${P("schedule") ? `<a href="/crm/#/sand">Sand planner</a>` : ""}${P("team") ? `<a href="#/crew">Who's set up</a>` : ""}<a href="/training/#trainer">For the trainer</a></div>` : `${P("schedule") ? `<div class="lk"><a href="/crm/#/dispatch">Dispatch board</a><a href="/crm/#/sand">Sand planner</a></div>` : ""}` + (d.apps.staff ? `<a class="sos" href="/staff/#/help">Vehicle or equipment trouble? Get help</a>` : "")}
        <div class="lk"><a href="/portal/glasses.html">Meta glasses</a><button type="button" class="linkbtn" id="sg">Make a suggestion</button><a href="#/suggestions">${d.user.role === "admin" ? "See all suggestions" : "My suggestions"}</a><button type="button" class="linkbtn" id="lo">Log out</button></div></div>`;
    document.getElementById("sg").addEventListener("click", () => suggest()); document.getElementById("lo").addEventListener("click", async () => { await api("/api/permits/auth/logout", { method: "POST" }).catch(() => {}); login(); });
    const tg = $app.querySelector("[data-tgauge]"); if (tg && window.TruckGauge) window.TruckGauge.mount(tg, { small: true, link: office ? "/pump/#/route" : "" });
    $app.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", async () => { b.disabled = true; try { await saveStart(b.dataset.st); boot(); } catch (e) { b.disabled = false; b.textContent = e.message; } }));
    // Opened from the home screen icon: that step is done.
    if (st && st.steps.some((x) => x.k === "phone" && !x.done) && (matchMedia("(display-mode: standalone)").matches || navigator.standalone)) saveStart("phone").then(boot).catch(() => {});
  }
  // For managers: who's logged in, trained and really using it.
  async function showCrew() {
    const d = await api("/api/work/crew"), T = { installer: "Installer", service: "Service", pump: "Pump truck", dump: "Dump truck", office: "Office" }, ck = (ok, l) => `<span class="ck ${ok ? "ok" : ""}">${ok ? "✓" : "–"} ${l}</span>`, rank = (p) => (!p.password ? 0 : 1) + p.lessons / (p.of || 1) + (p.job ? 1 : 0);
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><a class="btn ghost small" href="#/">‹ Back</a></header><div class="hub fp"><h1>Who's set up</h1><p class="lead">Move a crew off ServiceM8 once a full week of their jobs is checked in here.</p>
      <div class="needs">${d.people.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map((p) => `<div class="pr"><b>${esc(p.name)}</b><small>${T[p.track] || ""}${p.linked ? "" : " · not linked to the schedule"}</small><div>${ck(p.password, "Has a password")}${ck(p.phone, "On their phone")}${ck(p.lessons === p.of, `Lessons ${p.lessons} of ${p.of}`)}${p.job === null ? "" : ck(p.job, "First job")}</div>${p.booked ? `<small>Last 7 days: ${p.checked} of ${p.booked} bookings checked in here</small>` : ""}</div>`).join("")}</div>
      <p class="mini">No password yet? Send their link from <a href="/staff/#/team">Staff → Team</a>.</p></div>`;
  }

  async function showSuggestions() {
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><a class="btn ghost small" href="#/">‹ Back</a></header><div class="hub" id="sgl"></div>`;
    window.Suggest.list(document.getElementById("sgl"));
  }
  const suggest = () => window.Suggest.open();

  let turn = 0;
  async function boot() {
    const n = ++turn;
    try {
      const st = await api("/api/permits/auth/status"); if (n !== turn) return;
      if (!st.user) return login();
      if (location.hash === "#/suggestions") return showSuggestions();
      if (location.hash === "#/crew") return await showCrew();
      const d = await api("/api/crm/hub"); if (n === turn) render(d);
    } catch (e) {
      // Refreshing a page that's already up: leave it there. It refreshes again next time.
      if (n !== turn || (document.querySelector(".aps, .tiles") && !location.hash.startsWith("#/crew"))) return;
      $app.innerHTML = `<div class="empty" role="alert"><p>${esc(e.message)}</p><button type="button" class="btn primary" id="again" style="margin-top:14px;min-height:52px">Try again</button></div>`;
      document.getElementById("again").addEventListener("click", (ev) => { ev.target.disabled = true; ev.target.textContent = "Loading…"; boot(); });
    }
  }
  // Refresh the counts when the page comes back into view (e.g. after using one of the apps).
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && document.querySelector(".tiles, .aps")) boot(); });
  window.addEventListener("hashchange", () => { if (!document.querySelector(".auth")) boot(); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/portal/sw.js").catch(() => {});
  boot();
})();
