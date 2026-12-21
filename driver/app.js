/* Septic Specialists — driver portal: sand pit receipts (dump station receipts coming). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let d = {}; try { d = await res.json(); } catch {}
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  function login() {
    $app.innerHTML = `<div class="auth"><form class="card" novalidate><img class="logo" src="/logo-300.webp" alt="Septic Specialists"><h1>Truck receipts</h1><p class="c">Log in with your team login</p>
      <label class="f">Email</label><input class="i" name="email" type="email" autocomplete="username" required>
      <label class="f">Password</label><input class="i" name="password" type="password" autocomplete="current-password" required>
      <div class="errbox"></div><button class="btn primary block" style="margin-top:16px">Log in</button></form></div>`;
    const form = $app.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); const box = form.querySelector(".errbox"); box.innerHTML = "";
      try { await api("/api/permits/auth/login", { method: "POST", body: Object.fromEntries(new FormData(form)) }); boot(); }
      catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    });
  }
  async function home(me) {
    const office = me.role === "admin" || me.role === "staff";
    const hr = new Date().getHours();
    $app.innerHTML = `<header class="top"><img src="/logo-300.webp" alt=""><div class="brand">Septic Specialists<small>Truck receipts</small></div><div class="spacer"></div>
        ${me.role !== "driver" ? `<a class="portalbtn" href="/portal/" aria-label="Portal: all apps"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Portal</span></a>` : `<button class="btn ghost small" id="lo">Log out</button>`}</header>
      <div class="dv"><h1>Good ${hr < 12 ? "morning" : hr < 17 ? "afternoon" : "evening"}, ${esc((me.name || "").split(" ")[0])}</h1><p class="lead">Pick the receipt, the job and the pit. A copy goes to the job card and to the pit.</p>
        <div class="rc-big">
          <button type="button" class="rc-tile" data-k="pit"><span class="ic">⛰️</span><span><b>Sand pit receipt</b><small>Dump truck · one customer per receipt</small></span></button>
          <button type="button" class="rc-tile" data-k="dump" disabled><span class="ic">🚛</span><span><b>Dump station receipt</b><small>Pump truck · several jobs per receipt · coming soon</small></span></button>
        </div>
        <div id="board"></div>
        ${!office && window.WorkStats ? `<h2>My progress</h2><div id="prog"></div>` : ""}
        ${window.Suggest ? window.Suggest.card() : ""}</div>`;
    const refresh = () => window.Receipts.board(document.getElementById("board"), { onDone: () => {} });
    $app.querySelector('[data-k="pit"]').addEventListener("click", () => window.Receipts.pickJob({ onPick: (job) => window.Receipts.pit({ job, onDone: refresh }) }));
    const lo = document.getElementById("lo");
    if (lo) lo.addEventListener("click", async () => { await api("/api/permits/auth/logout", { method: "POST" }).catch(() => {}); login(); });
    refresh();
    const pr = document.getElementById("prog"); if (pr) window.WorkStats.board(pr);
  }
  async function boot() {
    try {
      const st = await api("/api/permits/auth/status");
      if (!st.user) return login();
      if (!["admin", "staff", "crew", "driver"].includes(st.user.role)) { $app.innerHTML = `<div class="auth"><div class="card"><h1>No access</h1><p class="c">Your login isn't set up for truck receipts. Ask the office.</p><p style="text-align:center"><a href="/portal/">Back to the portal</a></p></div></div>`; return; }
      home(st.user);
    } catch (e) { $app.innerHTML = `<div class="empty" style="padding:40px">${esc(e.message)}</div>`; }
  }
  boot();
})();
