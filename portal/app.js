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
  const stat = (n, label, cls = "") => (n === null || n === undefined ? "" : `<div><b class="${n ? cls : ""}">${n}</b><span>${esc(label)}</span></div>`);
  const stats = (...cells) => { const c = cells.filter(Boolean); return c.length ? `<div class="stats" style="grid-template-columns:repeat(${c.length},1fr)">${c.join("")}</div>` : ""; };

  function login(kind = "login") {
    const forms = {
      login: `<h1>Team login</h1><p class="c">CRM · Permits · Inventory</p>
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
    const role = d.user.role, office = role === "admin" || role === "staff";
    const c = d.crm || {}, p = d.permits || {}, v = d.inventory || {};
    const tiles = [];
    if (d.apps.crm) tiles.push(`<div class="tile crm"><a class="hd" href="/crm/"><div class="ico">${I.crm}</div><div><h2>CRM</h2><div class="d">${office ? "Jobs, dispatch board, invoicing and customers" : "Your jobs, check in and out, notes and photos"}</div></div></a>
      ${office && d.crm && !c.imported && role === "admin" ? `<div class="next">ServiceM8 data isn't in yet. Open the CRM → More → ServiceM8 → Start import.</div>` : ""}
      ${!office && c.next ? `<div class="next">Next: <b>${hm(c.next.start_at)}</b> · #${esc(c.next.job_no)} ${esc(c.next.customer || "")}<br>${esc(c.next.site_address || "")}</div>` : ""}
      ${!office && d.crm && c.linked === false ? `<div class="next">Your login isn't linked to your name on the schedule yet. Ask the office.</div>` : ""}
      ${office ? `<div class="quick"><a href="/crm/#/dispatch">Dispatch board</a><a href="/crm/#/invoicing">Invoicing</a><a href="/crm/#/jobs">Jobs</a><a href="/crm/#/customers">Customers</a></div>` : ""}
      ${office ? stats(stat(c.to_schedule, "To schedule", "warn"), stat(c.to_invoice, "To invoice", "warn"), stat(c.unpaid, "Unpaid", "bad")) : stats(stat(c.my_today, "My jobs today"))}
      <a class="open" href="/crm/">Open CRM <span>›</span></a></div>`);
    if (d.apps.permits) tiles.push(`<div class="tile permits"><a class="hd" href="/permits/"><div class="ico">${I.permits}</div><div><h2>Permits</h2><div class="d">${office ? "Permits, inspections, PPI and finals" : "Inspections requested from you"}</div></div></a>
      ${office ? `<div class="quick"><a href="/permits/#/">All permits</a><a href="/permits/#/inspections">Inspections</a></div>` : ""}
      ${office ? stats(stat(p.open, "Open permits"), stat(p.requested, "Insp. requested", "warn"), stat(p.waiting_final, "Waiting final")) : stats(stat(p.requested, "Requested", "warn"), stat(p.scheduled, "Scheduled"))}
      <a class="open" href="/permits/">Open Permits <span>›</span></a></div>`);
    if (d.apps.inventory) tiles.push(`<div class="tile inventory"><a class="hd" href="/inventory/"><div class="ico">${I.inventory}</div><div><h2>Inventory</h2><div class="d">${office ? "Materials, job lists and reorders" : "Pull materials for your jobs"}</div></div></a>
      ${office ? `<div class="quick"><a href="/inventory/#/">Scan</a><a href="/inventory/#/lists">Job lists</a><a href="/inventory/#/reorder">Reorder</a></div>` : ""}
      ${office ? stats(stat(v.low, "Low stock", "bad"), stat(v.open_lists, "Open job lists"), stat(v.items, "Items")) : stats(stat(v.open_lists, "Open job lists"))}
      <a class="open" href="/inventory/">Open Inventory <span>›</span></a></div>`);
    const hr = new Date().getHours();
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><div class="who">${esc(d.user.name)}</div></header>
      <div class="hub"><h1>Good ${hr < 12 ? "morning" : hr < 17 ? "afternoon" : "evening"}, ${esc(d.user.name.split(" ")[0])}</h1>
        <p class="lead">Everything in one place. Tap an app to open it.</p>
        <div class="tiles">${tiles.join("") || `<div class="empty">Your login doesn't have access to any apps yet. Ask the office.</div>`}</div>
        <div class="idea"><div class="ico">${I.idea}</div><div class="sp"><b>Have an idea to make these apps better?</b><p>Send a suggestion. Add a photo, screenshot or document to show what you mean.</p></div>
          <div class="acts"><button class="btn primary small" id="sg">Make a suggestion</button><a class="btn ghost small" href="#/suggestions">${role === "admin" ? "See all suggestions" : "My suggestions"}</a></div></div>
        <div class="foot"><span>Add this page to your phone's home screen to open everything from one icon.</span><button class="btn ghost small" id="lo">Log out</button></div></div>`;
    document.getElementById("sg").addEventListener("click", () => suggest());
    document.getElementById("lo").addEventListener("click", async () => { await api("/api/permits/auth/logout", { method: "POST" }).catch(() => {}); login(); });
  }

  /* ---------- suggestions ---------- */
  const AREAS = ["CRM", "Permits", "Inventory", "Portal", "Phone app", "Other"];
  const X = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
  function suggest() {
    const files = [];
    const scrim = document.createElement("div"); scrim.className = "scrim";
    scrim.innerHTML = `<form class="sheet" novalidate><div class="sh"><h2>Make a suggestion</h2><button type="button" class="iconbtn" data-close aria-label="Close">${X}</button></div>
      <div class="body">
        <label class="f">What is it about?</label><select class="i" name="area">${AREAS.map((a) => `<option>${a}</option>`).join("")}</select>
        <label class="f">Your suggestion</label><textarea class="i" name="body" rows="5" placeholder="What would make your day easier? What's missing, confusing or broken?"></textarea>
        <label class="f">Photos or documents (optional)</label>
        <div class="drop" tabindex="0">Tap to add a photo, screenshot, PDF or document<br><small>or drag files here · up to 6 files, 20 MB each</small></div>
        <input type="file" multiple hidden accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv">
        <div class="thumbs"></div></div>
      <div class="errbox"></div>
      <div class="foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary" type="submit">Send suggestion</button></div></form>`;
    const close = () => { scrim.remove(); document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    const form = scrim.querySelector("form"), input = form.querySelector("input[type=file]"), drop = form.querySelector(".drop"), thumbs = form.querySelector(".thumbs"), box = form.querySelector(".errbox");
    const draw = () => {
      thumbs.innerHTML = files.map((f, i) => `<div class="t">${/^image\//.test(f.type) ? `<img src="${URL.createObjectURL(f)}" alt="">` : esc(f.name)}<button type="button" data-rm="${i}" aria-label="Remove">×</button></div>`).join("");
    };
    const add = (list) => {
      box.innerHTML = "";
      for (const f of list) {
        if (files.length >= 6) { box.innerHTML = `<div class="err">Up to 6 files.</div>`; break; }
        if (f.size > 20 * 1024 * 1024) { box.innerHTML = `<div class="err">${esc(f.name)} is over 20 MB (${fmtSize(f.size)}).</div>`; continue; }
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
    form.addEventListener("paste", (e) => { const fs = [...(e.clipboardData && e.clipboardData.files || [])]; if (fs.length) { e.preventDefault(); add(fs); } });
    thumbs.addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { files.splice(+b.dataset.rm, 1); draw(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); box.innerHTML = "";
      const body = form.body.value.trim();
      if (body.length < 3) { box.innerHTML = `<div class="err">Write your suggestion first.</div>`; return; }
      const btn = form.querySelector("button[type=submit]"); btn.disabled = true; btn.textContent = files.length ? "Uploading…" : "Sending…";
      const fd = new FormData(); fd.append("area", form.area.value); fd.append("body", body); files.forEach((f) => fd.append("file", f, f.name));
      try {
        const res = await fetch("/api/crm/suggestions", { method: "POST", body: fd, credentials: "same-origin" });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
        form.querySelector(".body").innerHTML = `<div class="note-info" style="font-size:1rem">Thanks! Your suggestion was sent to the office.</div>`;
        form.querySelector(".foot").innerHTML = `<a class="btn ghost" href="#/suggestions" data-close>My suggestions</a><button type="button" class="btn primary" data-close>Done</button>`;
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; btn.disabled = false; btn.textContent = "Send suggestion"; }
    });
    document.body.appendChild(scrim); document.body.style.overflow = "hidden";
    setTimeout(() => form.body.focus(), 50);
  }

  async function showSuggestions() {
    $app.innerHTML = `<div class="empty">Loading…</div>`;
    let d; try { d = await api("/api/crm/suggestions"); } catch (e) { $app.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const when = (s) => new Date(s.replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const card = (x) => `<div class="sugg" data-id="${x.id}"><div class="meta"><span class="pill ${esc(x.status.replace(/\s/g, ""))}">${esc(x.status)}</span><span class="pill">${esc(x.area || "Other")}</span>
        ${d.admin ? `<b>${esc(x.user_name)}</b>` : ""}<span>${when(x.created_at)}</span></div>
      <div class="txt">${esc(x.body)}</div>
      ${x.files.length ? `<div class="files">${x.files.map((f) => `<a href="/api/crm/suggestions/${x.id}/files/${f.i}" target="_blank" rel="noopener">${/^image\//.test(f.type) ? "📷" : "📄"} ${esc(f.name)}</a>`).join("")}</div>` : ""}
      ${x.reply && !d.admin ? `<div class="reply"><b>Office:</b> ${esc(x.reply)}</div>` : ""}
      ${d.admin ? `<div class="admin"><select class="i" data-st style="max-width:150px">${d.statuses.map((s) => `<option ${s === x.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        <input class="i" data-rp placeholder="Reply they'll see (optional)" value="${esc(x.reply || "")}"><button class="btn small primary" data-save>Save</button></div>` : ""}</div>`;
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Team</small></div><div class="spacer"></div><a class="btn ghost small" href="#/">‹ Back</a></header>
      <div class="hub"><h1>${d.admin ? "Suggestions" : "My suggestions"}</h1><p class="lead">${d.admin ? "Everything the team has sent. Set a status and reply so they know it was heard." : "What you've sent and what the office said."}</p>
        <button class="btn primary" id="sg" style="margin-bottom:14px">Make a suggestion</button>
        ${d.items.length ? d.items.map(card).join("") : `<div class="empty">No suggestions yet.</div>`}</div>`;
    document.getElementById("sg").addEventListener("click", () => suggest());
    $app.querySelectorAll("[data-save]").forEach((b) => b.addEventListener("click", async () => {
      const c = b.closest(".sugg");
      try { await api(`/api/crm/suggestions/${c.dataset.id}`, { method: "PATCH", body: { status: c.querySelector("[data-st]").value, reply: c.querySelector("[data-rp]").value } }); b.textContent = "Saved ✓"; setTimeout(() => showSuggestions(), 700); }
      catch (e) { alert(e.message); }
    }));
  }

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
