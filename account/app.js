/* Septic Specialists customer account. Read-only; talks to /api/customer/* (worker/customer.js). */
(() => {
  "use strict";
  const $a = document.getElementById("a"), esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), day = (s) => (s ? new Date(String(s).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
  async function api(p, body) { const r = await fetch("/api/customer" + p, { method: body ? "POST" : "GET", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || "Something went wrong. Try again."), { status: r.status }); return d; }
  function signIn(msg) {
    $a.innerHTML = `<h1>Your account</h1><p>Enter the email we have on file. We'll send you a link to sign in, so there's no password to remember.</p>${msg ? `<div class="err">${esc(msg)}</div>` : ""}<form class="card" novalidate><label class="f">Email<input class="i" type="email" name="email" autocomplete="email" required></label><button class="btn primary block" style="margin-top:14px;min-height:50px">Email me a link</button></form><p class="mini">Need help? Call <a href="tel:9049990087">(904) 999-0087</a>.</p>`;
    $a.querySelector("form").addEventListener("submit", async (e) => { e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true; try { await api("/link", { email: e.target.email.value.trim() }); $a.innerHTML = `<h1>Check your email</h1><p>If that address is on file, a sign-in link is on its way. It works for 20 minutes.</p><p class="mini">Nothing after a few minutes? Look in your spam folder, or call <a href="tel:9049990087">(904) 999-0087</a>.</p>`; } catch (x) { signIn(x.message); } });
  }
  async function show() {
    const d = await api("/me"), est = d.jobs.filter((j) => j.estimate && !j.approved), due = d.jobs.filter((j) => j.balance >= 0.5), up = d.jobs.filter((j) => j.next_visit), old = d.jobs.filter((j) => !est.includes(j) && !due.includes(j));
    const row = (j, right) => `<div class="row"><div><b>${esc(j.what || "Septic work")} #${esc(j.no)}</b><small>${esc(j.address || "")}</small><small>${day(j.date)}</small></div><div class="btns">${right}</div></div>`, a = (u, l, c = "ghost") => `<a class="btn ${c}" target="_blank" rel="noopener" href="${esc(u)}">${l}</a>`;
    $a.innerHTML = `<h1>${esc(d.name)}</h1><p class="mini">Signed in as ${esc(d.email)} · <button class="linkbtn" id="out">Sign out</button></p>
      ${up.length ? `<div class="card"><h2>Coming up</h2>${up.map((j) => `<div class="row"><div><b>${day(j.next_visit)}</b><small>${esc(j.what || "Septic work")} at ${esc(j.address || "")}</small></div></div>`).join("")}</div>` : ""}
      ${due.length ? `<div class="card"><h2>To pay</h2>${due.map((j) => row(j, `<b>${usd(j.balance)}</b>${a(j.invoice, "View")}${j.pay ? a(j.pay, "Pay", "primary") : ""}`)).join("")}</div>` : `<div class="card"><p>You're all paid up. Nothing is owed right now.</p></div>`}
      ${est.length ? `<div class="card"><h2>Estimates to review</h2>${est.map((j) => row(j, `<b>${usd(j.total)}</b>${a(j.estimate, "Review", "primary")}`)).join("")}</div>` : ""}
      ${d.systems.length ? `<div class="card"><h2>Your septic system</h2>${d.systems.map((s) => `<div class="row"><div><b>${esc(s.address)}</b><small>${esc([s.type, s.tank ? Number(s.tank).toLocaleString("en-US") + " gallon tank" : ""].filter(Boolean).join(" · "))}</small>${s.pumped ? `<small>Last pumped by us ${day(s.pumped)}</small>` : ""}${s.due ? `<small>Suggested next pump-out ${day(s.due)}</small>` : ""}</div></div>`).join("")}<div class="btns" style="margin-top:10px"><a class="btn primary" href="/book-pumping">Book a pump-out</a></div></div>` : ""}
      ${d.docs.length ? `<div class="card"><h2>Permits and papers</h2>${d.docs.map((x) => `<div class="row"><div><b>${esc(x.kind)}</b><small>${esc(x.address || "")}</small></div>${a("/api/customer/docs/" + x.id, "Open")}</div>`).join("")}</div>` : ""}
      ${old.length ? `<div class="card"><h2>Service history</h2>${old.map((j) => row(j, j.invoice ? a(j.invoice, "Invoice") : j.estimate ? a(j.estimate, "Estimate") : "")).join("")}</div>` : ""}<p class="mini">Something look wrong? Call <a href="tel:9049990087">(904) 999-0087</a>.</p>`;
    document.getElementById("out").addEventListener("click", async () => { await api("/out", {}).catch(() => {}); signIn(); });
  }
  (async () => {
    const t = (location.hash.match(/^#t=([0-9a-f]{64})$/) || [])[1];
    // A button press opens the link, so email scanners that load pages can't use it up.
    if (t) { history.replaceState(null, "", "/account/"); $a.innerHTML = `<h1>Your account</h1><button class="btn primary" id="go" style="min-height:52px">Sign in</button>`; document.getElementById("go").addEventListener("click", async (e) => { e.target.disabled = true; try { await api("/open", { token: t }); await show(); } catch (x) { signIn(x.message); } }); return; }
    try { await show(); } catch (e) { if (e.status === 401) signIn(); else $a.innerHTML = `<h1>Your account</h1><p>${esc(e.message)}</p>`; }
  })();
})();
