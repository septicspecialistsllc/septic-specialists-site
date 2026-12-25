/* Septic Specialists – Tanks & service. Talks to /api/service/* (worker/service.js). */
(() => {
  "use strict";
  const $app = document.getElementById("app"), $net = document.getElementById("net");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = (n) => (Number(n) < 0 ? "−" : "") + "$" + Math.abs(Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
  const num = (n) => (Number(n) || 0).toLocaleString("en-US");
  const day = (s) => (s ? new Date(String(s).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
  const hm = (s) => { const [h, m] = String(s).slice(11, 16).split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  const street = (a) => String(a || "").split(",")[0], town = (a) => String(a || "").split(",").slice(1).join(",").trim();
  const mapTo = (q) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
  const q = (s) => $app.querySelector(s), qa = (s) => [...$app.querySelectorAll(s)];
  const spin = `<div class="loading"><div class="spin"></div></div>`;
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem("svc_" + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem("svc_" + k, JSON.stringify(v)); return true; } catch { return false; } } };
  let ME = null, seq = 0;
  class Offline extends Error {}
  async function api(path, { method = "GET", body } = {}) {
    let res; try { res = await fetch("/api/service" + path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }); }
    catch { throw new Offline("No signal. Try again when you're back in range."); }
    let d = {}; try { d = await res.json(); } catch {}
    if (res.status === 401) { store.set("keep", null); location.href = "/portal/"; throw new Error("Please log in."); }
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  // Screens a driver needs without a signal: show the last copy.
  async function kept(path) {
    const k = store.get("keep") || {}, who = ME ? ME.user.name : k.who;
    try { const d = await api(path); const w = path === "/home" ? d.user.name : who, n = k.d && k.who === w ? k : { who: w, d: {} }; n.d[path] = d; const ks = Object.keys(n.d); if (ks.length > 30) delete n.d[ks.find((x) => x !== "/home" && x !== "/hauls")]; store.set("keep", n); return d; }
    catch (e) { if (e instanceof Offline && k.d && k.d[path]) return { ...k.d[path], old: true }; throw e; }
  }
  /* ---------- pick-ups logged with no signal ---------- */
  const waiting = () => store.get("queue", []);
  function netBar() { const w = waiting().length; $net.hidden = navigator.onLine && !w; $net.textContent = w ? `${w} saved on this phone, waiting to send` : "No signal. You can still log pick-ups and finish an inspection."; }
  let sending = false;
  async function flush() {
    if (sending || !waiting().length) return netBar(); sending = true;
    try { for (const h of waiting()) { if (h.error) continue; try { await api(h.path || "/hauls", { method: "POST", body: h }); store.set("queue", waiting().filter((x) => x.client_id !== h.client_id)); } catch (e) { if (e instanceof Offline) break; store.set("queue", waiting().map((x) => (x.client_id === h.client_id ? { ...x, error: e.message } : x))); } } }
    finally { sending = false; netBar(); }
  }
  window.addEventListener("online", () => flush().then(() => { if (location.hash === "#/hauling") route(); })); window.addEventListener("offline", netBar);

  function toast(m, ms = 3800) { const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), ms); }
  const act = (el, fn) => el && el.addEventListener("click", async (ev) => { ev.preventDefault(); if (el.disabled) return; el.disabled = true; try { await fn(el); } catch (e) { toast(e.message, 6500); } finally { el.disabled = false; } });
  const F = (label, name, value = "", attr = "") => `<label class="f">${label}<input class="i" name="${name}" value="${esc(value ?? "")}" ${attr}></label>`;
  const A = (label, name, value = "", attr = "") => `<label class="f">${label}<textarea class="i" name="${name}" ${attr}>${esc(value ?? "")}</textarea></label>`;
  const S = (label, name, opts, on) => `<label class="f">${label}<select class="i" name="${name}">${opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(on ?? "") ? "selected" : ""}>${esc(l)}</option>`; }).join("")}</select></label>`;
  function sheet(title, inner, go, label = "Save") {
    const from = document.activeElement, el = document.createElement("div"); el.className = "scrim";
    el.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-x aria-label="Close" style="font-size:1.6rem">×</button></div><form class="body" novalidate>${inner}<div class="errbox" role="alert"></div><button class="btn primary block" style="margin-top:16px;min-height:50px">${label}</button></form></div>`;
    const key = (e) => { if (e.key === "Escape") close(); }, close = () => { el.remove(); document.body.style.overflow = ""; removeEventListener("keydown", key); if (from && from.focus) from.focus(); };
    el.addEventListener("click", (e) => { if (e.target.closest("[data-x]")) close(); }); addEventListener("keydown", key);
    const f = el.querySelector("form");
    f.addEventListener("submit", async (e) => { e.preventDefault(); const b = f.querySelector("button.primary"), err = f.querySelector(".errbox"); err.innerHTML = ""; b.disabled = true;
      const v = Object.fromEntries(new FormData(f)); f.querySelectorAll("input[type=checkbox][name]").forEach((c) => { if (!c.hasAttribute("data-list")) v[c.name] = c.checked; });
      try { await go(v, f); close(); } catch (x) { err.innerHTML = `<div class="err">${esc(x.message)}</div>`; b.disabled = false; } });
    document.body.appendChild(el); document.body.style.overflow = "hidden"; return { f, close };
  }
  const tabs = () => { const p = ME.perms, t = []; if (p.jobs_all) t.push(["#/", "home", "Home"]); t.push(["#/tanks", "tanks", "Tanks"]); if (p.jobs_all && p.texts) t.push(["#/reminders", "reminders", "Reminders"]); t.push(["#/hauling", "hauling", "Hauling"]); if (p.jobs_all) t.push(["#/more", "more", "More"]); return t; };
  const shell = (on, inner) => { $app.innerHTML = `<header class="top"><a class="home" href="/portal/" aria-label="Back to the portal">‹</a><div class="brand">Septic Specialists<small>Tanks & service</small></div><div class="spacer"></div><div class="who">${esc(ME.user.name)}</div></header>
    <main class="pl">${inner}</main><nav class="bot" aria-label="Sections">${tabs().map(([h, k, l]) => `<a href="${h}" class="${on === k ? "on" : ""}" ${on === k ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`; };
  const back = (h, l) => `<a class="back" href="${h}">‹ ${l}</a>`;
  const oldNote = (d) => (d.old ? `<div class="warnbox">No signal. This is the last copy saved on this phone.</div>` : "");
  const span = (cur, set) => { const wrap = `<div class="chips">${[[30, "30 days"], [90, "90 days"], [365, "12 months"]].map(([d, l]) => `<button data-d="${d}" class="${cur === d ? "on" : ""}">${l}</button>`).join("")}</div>`; return { wrap, wire: () => qa("[data-d]").forEach((b) => b.addEventListener("click", () => set(+b.dataset.d))) }; };

  /* ---------- home ---------- */
  async function showHome(n) {
    shell("home", `<h1>Tanks & service</h1>${spin}`); const h = ME = await kept("/home"); if (n !== seq) return; const c = h.counts;
    const todo = [[c.picked, "estimate options picked by customers", "#/options"], [c.drafts, "reminders ready to look over", "#/reminders"], [c.visits, "ATU visits due in 30 days", "#/atu"], [c.review, "ATU contracts to check", "#/atu"], [c.mars, "ATU inspections to log in DEP MARS", "#/inspections"], [c.undumped, "pick-ups not dumped yet", "#/hauling"], [c.expiring, "renewals coming up", "#/renewals"]].filter(([x]) => x);
    shell("home", `<h1>Tanks & service</h1><p class="lead">What needs someone today.</p>${oldNote(h)}
      ${!h.seeded && h.perms.jobs_edit ? `<div class="card"><h2>Start here</h2><p>Fill in tank records, ATU contracts and reminders from your finished jobs. Nothing is sent to customers.</p><div class="btns"><button class="btn primary" id="seed">Fill in from past jobs</button></div></div>` : ""}
      <div class="card">${todo.length ? todo.map(([x, l, u]) => `<a class="row" href="${u}"><div><b>${num(x)}</b> ${l}</div><span aria-hidden="true">›</span></a>`).join("") : `<p class="mini">Nothing waiting.</p>`}</div>
      <div class="kpis"><a class="kpi" href="#/route"><b>Route</b><span>Today's pump-outs in the best order</span></a>${h.perms.billing ? `<a class="kpi" href="#/profit"><b>Profit</b><span>What each job really made</span></a>` : ""}${h.user.role === "admin" ? `<a class="kpi" href="#/score"><b>Scoreboard</b><span>Sales, cash and close rate</span></a>` : ""}</div>`);
    act(q("#seed"), seedNow);
  }
  async function seedNow(b) { if (b) b.textContent = "Reading your jobs…"; const r = await api("/seed", { method: "POST" }); toast(`${num(r.properties)} properties, ${num(r.contracts)} ATU contracts to check, ${num(r.drafts)} reminders ready`, 7000); route(); }

  /* ---------- tanks ---------- */
  let TF = "", TQ = "";
  async function showTanks(n) {
    const office = ME.perms.jobs_all;
    shell("tanks", `<h1>Tank records</h1><p class="lead">${office ? "One record for every property." : "The properties on your schedule."}</p>
      <label class="f" for="tq">Find a property</label><input class="i" id="tq" type="search" placeholder="Address, customer or permit" value="${esc(TQ)}"><div id="tl">${spin}</div>`);
    const load = async () => { const s = ++seq, d = await kept(`/systems?q=${encodeURIComponent(TQ)}&f=${TF}`); if (s !== seq) return; const c = d.counts;
      q("#tl").innerHTML = `${oldNote(d)}<div class="chips">${[["", "All", c.all], ["due", "Due soon", c.due], ["atu", "ATU", c.atu], ["nolid", "Lid not marked", c.nolid]].map(([k, l, x]) => `<button data-f="${k}" class="${TF === k ? "on" : ""}">${l} ${num(x)}</button>`).join("")}</div>
        ${office && ME.perms.jobs_edit ? `<div class="btns" style="margin:0 0 12px"><button class="btn ghost" id="add">Add a property</button></div>` : ""}
        <div class="card">${d.systems.map((s) => `<a class="row" href="#/tank/${s.id}"><div><b>${esc(street(s.address))}</b><small>${esc([town(s.address), s.customer].filter(Boolean).join(" · "))}</small><small>${esc([s.system_type, s.tank_gallons ? num(s.tank_gallons) + " gal" : "", s.lid ? "" : "lid not marked"].filter(Boolean).join(" · "))}</small></div>
          <div class="r ${s.next_due && s.next_due < d.today ? "late" : ""}">${s.next_due ? "Due " + esc(day(s.next_due)) : ""}</div></a>`).join("") || `<p class="mini">${TQ || TF ? "No properties match." : office ? "No records yet. Use “Fill in from past jobs” on Home." : "Nothing on your schedule yet."}</p>`}${d.total > d.systems.length ? `<p class="mini">Showing ${d.systems.length} of ${num(d.total)}. Search to narrow it down.</p>` : ""}</div>`;
      qa("[data-f]").forEach((b) => b.addEventListener("click", () => { TF = b.dataset.f; load().catch((e) => toast(e.message)); }));
      act(q("#add"), async () => sheet("Add a property", F("Street address, city, FL and ZIP", "address", "", "required autocomplete=off"), async (v) => { const r = await api("/systems", { method: "POST", body: v }); location.hash = "#/tank/" + r.id; }, "Add")); };
    let t; q("#tq").addEventListener("input", (e) => { TQ = e.target.value; clearTimeout(t); t = setTimeout(() => load().catch((x) => toast(x.message)), 250); }); await load();
  }
  async function shrink(file) {
    const u = URL.createObjectURL(file); try { const i = new Image(); await new Promise((ok, no) => { i.onload = ok; i.onerror = () => no(new Error("That photo couldn't be opened.")); i.src = u; });
      const k = Math.min(1, 1600 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement("canvas"); c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext("2d").drawImage(i, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.82); } finally { URL.revokeObjectURL(u); }
  }
  const pickPhoto = (go) => { const i = document.createElement("input"); i.type = "file"; i.accept = "image/*"; i.onchange = async () => { if (!i.files[0]) return; try { toast("Saving the photo…"); await go(await shrink(i.files[0])); } catch (e) { toast(e.message, 6000); } }; i.click(); };
  async function showTank(n, id) {
    shell("tanks", back("#/tanks", "Tank records") + spin); const d = await kept("/systems/" + id); if (n !== seq) return; const s = d.system, p = ME.perms, patch = (b) => api("/systems/" + id, { method: "PATCH", body: b });
    const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v || '<span class="mini">Not recorded</span>'}</dd>`).join("")}</dl>`;
    shell("tanks", `${back("#/tanks", "Tank records")}<h1>${esc(street(s.address))}</h1><p class="lead">${esc([town(s.address), s.customer].filter(Boolean).join(" · "))}</p>${oldNote(d)}
      <div class="btns" style="margin:0 0 14px"><a class="btn ghost" target="_blank" rel="noopener" href="${mapTo(s.address)}">Navigate</a>${s.mobile || s.phone ? `<a class="btn ghost" href="tel:${esc(String(s.mobile || s.phone).replace(/[^\d+]/g, ""))}">Call</a>` : ""}</div>
      <div class="card"><h2>Finding the lid</h2><p>${esc(s.lid_note) || '<span class="mini">No directions yet.</span>'}</p>${s.access_note ? `<p><b>Access:</b> ${esc(s.access_note)}</p>` : ""}
        <div class="btns">${s.lid_lat ? `<a class="btn primary" target="_blank" rel="noopener" href="${mapTo(s.lid_lat + "," + s.lid_lng)}">Open the lid pin</a>` : ""}<button class="btn ghost" id="pin">${s.lid_lat ? "Move the pin here" : "I'm at the lid: drop a pin"}</button><button class="btn ghost" id="lid">Edit directions</button><button class="btn ghost" id="pic">Add a photo</button></div>
        ${d.photos.length ? `<div class="ph" style="margin-top:12px">${d.photos.map((x) => `<a target="_blank" rel="noopener" href="/api/service/photos/${x.id}"><img loading="lazy" src="/api/service/photos/${x.id}" alt="Photo by ${esc(x.by_name)}"></a>`).join("")}</div>` : ""}</div>
      <div class="card"><h2>Tank and system</h2>${kv([["System", esc(s.system_type)], ["Septic tank", s.tank_gallons ? num(s.tank_gallons) + " gallons" : ""], ["Dosing tank", s.dosing_gallons ? num(s.dosing_gallons) + " gallons" : ""], ["Brand", esc(s.brand)], ["Permit #", esc(s.permit_no)], ["Notes", esc(s.notes)]])}<div class="btns"><button class="btn ghost" id="sys">Edit</button></div></div>
      <div class="card"><h2>Pump-outs</h2>${kv([["Installed", day(s.installed_on)], ["Last pumped", day(s.last_pumped)], ["Every", `${s.interval_months || d.default_interval} months${s.interval_months ? "" : " (usual)"}`], ["Next due", s.no_remind ? "Reminders off" : day(s.next_due)]])}${p.jobs_edit ? `<div class="btns"><button class="btn ghost" id="due">Edit dates</button></div>` : ""}</div>
      <div class="card"><h2>ATU inspection reports</h2>${(d.inspections || []).map((x) => `<a class="row" target="_blank" rel="noopener" href="/api/service/inspections/${x.id}/pdf"><div><b>${day(x.done_on)}</b><small>${esc(x.tech || "")} · ${x.voided ? "Voided" : x.overall === "ok" ? "In compliance" : "Repair needed"}</small></div><span aria-hidden="true">›</span></a>${x.voided ? "" : x.county_on ? `<p class="mini" style="margin:0 0 10px">Sent to the county ${day(x.county_on)}</p>` : p.jobs_all || x.mine ? `<button class="btn ghost small" data-cty="${x.id}" style="margin:0 0 12px">Email the county</button>` : ""}`).join("")}<div class="btns"><a class="btn primary" href="#/inspect/${s.id}">Fill out an ATU inspection</a></div></div>
      ${s.system_type === "ATU" || d.contracts.length || d.visits.length ? `<div class="card"><h2>ATU maintenance</h2>${d.contracts.filter((k) => k.status !== "removed").map((k) => contractRow({ ...k, address: s.address, customer: s.customer })).join("")}${d.visits.map((v) => `<div class="row"><div><b>${v.done_on ? "Visited " + day(v.done_on) : "Visit due " + day(v.due_on)}</b>${v.work ? `<small>${esc(v.work)}</small>` : ""}</div></div>`).join("")}${p.jobs_all && p.jobs_edit ? `<div class="btns"><button class="btn ghost" id="addk">Add a contract</button></div>` : ""}</div>` : ""}
      ${d.jobs.length ? `<div class="card"><h2>Jobs here</h2>${d.jobs.map((j) => `<a class="row" href="/crm/#/job/${j.id}"><div><b>#${esc(j.job_no)}</b> ${esc(j.cat || "")}<small>${esc(j.status)} · ${day(j.completion_date || j.job_date)}</small></div><span aria-hidden="true">›</span></a>`).join("")}</div>` : ""}`);
    act(q("#pin"), () => new Promise((ok, no) => { if (!navigator.geolocation) return no(new Error("This phone can't share its location.")); navigator.geolocation.getCurrentPosition(async (g) => { try { if (g.coords.accuracy > 60) throw new Error("The GPS isn't close enough yet. Wait a few seconds in the open and try again."); await patch({ lid_lat: g.coords.latitude, lid_lng: g.coords.longitude }); toast(`Pin saved, within about ${Math.round(g.coords.accuracy * 3.28)} feet`); route(); ok(); } catch (e) { no(e); } }, () => no(new Error("Turn on location for this app, then try again.")), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }); }));
    qa("[data-cty]").forEach((b) => act(b, () => countySheet(b.dataset.cty, route)));
    act(q("#lid"), async () => sheet("Finding the lid", A("Where the lid is", "lid_note", s.lid_note, 'placeholder="e.g. 12 ft off the back left corner, under the pavers"') + A("Getting in (gate, dog, parking)", "access_note", s.access_note), async (v) => { await patch(v); route(); }));
    act(q("#pic"), async () => pickPhoto(async (photo) => { await api(`/systems/${id}/photo`, { method: "POST", body: { photo } }); route(); }));
    act(q("#sys"), async () => sheet("Tank and system", S("System", "system_type", [["", "Not recorded"], "Conventional", "ATU", "Mound", "Drip", "Low pressure dosed", "Holding tank", "Other"], s.system_type) + `<div class="two">${F("Septic tank gallons", "tank_gallons", s.tank_gallons, "inputmode=numeric")}${F("Dosing tank gallons", "dosing_gallons", s.dosing_gallons, "inputmode=numeric")}</div>` + F("Brand or model", "brand", s.brand) + F("Permit #", "permit_no", s.permit_no) + A("Notes", "notes", s.notes), async (v) => { await patch(v); route(); }));
    act(q("#due"), async () => sheet("Pump-out dates", `<div class="two">${F("Installed", "installed_on", s.installed_on, "type=date")}${F("Last pumped", "last_pumped", s.last_pumped, "type=date")}</div>` + F(`Months between pump-outs (blank = ${d.default_interval})`, "interval_months", s.interval_months, "inputmode=numeric") + F("Set the next date yourself (optional)", "due_override", s.due_override, "type=date") + `<label class="sw"><input type="checkbox" name="no_remind" ${s.no_remind ? "checked" : ""}><span>Don't remind this customer</span></label>`, async (v) => { await patch(v); route(); }));
    act(q("#addk"), async () => contractSheet({ system_id: +id, status: "active" })); wireContracts(d.contracts);
  }

  /* ---------- reminders ---------- */
  let RK = "";
  async function showReminders(n) {
    shell("reminders", `<h1>Reminders</h1>${spin}`); const d = await api("/outbox"); if (n !== seq) return; const L = { estimate: "Estimate follow-ups", pump: "Pump-outs due", atu: "ATU renewals", }, rows = d.drafts.filter((x) => !RK || x.kind === RK);
    shell("reminders", `<h1>Reminders</h1><p class="lead">These are drafts. A customer only gets one when you press Send on it.</p>
      ${d.sending ? "" : `<div class="warnbox"><b>Sending is off.</b> You can read, edit and call from this list. ${ME.user.role === "admin" ? 'Switch it on in <a href="#/settings">Settings</a>.' : "An admin can switch it on."}</div>`}
      <div class="chips"><button data-k="" class="${RK ? "" : "on"}">All ${d.drafts.length}</button>${Object.entries(L).map(([k, l]) => `<button data-k="${k}" class="${RK === k ? "on" : ""}">${l} ${d.drafts.filter((x) => x.kind === k).length}</button>`).join("")}</div>
      ${rows.map((x) => `<div class="card" data-id="${x.id}"><b>${esc(x.name)}</b><div class="mini">${L[x.kind]}${x.job_no ? ` · <a href="/crm/#/job/${x.job_id}">Job #${esc(x.job_no)}</a>` : x.system_id ? ` · <a href="#/tank/${x.system_id}">Tank record</a>` : ""} · ${day(x.due_on)}</div><div class="mini">${x.to_addr ? "To " + esc(x.to_addr) : "No email we can use. Call instead."}</div>
        ${x.note ? `<div class="err">${esc(x.note)}</div>` : ""}<details><summary style="padding:12px 0;font-weight:700;cursor:pointer">${esc(x.subject)}</summary><div class="msg">${esc(x.body)}</div></details>
        <div class="btns">${x.to_addr ? `<button class="btn primary" data-send ${d.sending ? "" : "disabled"}>Send email</button><button class="btn ghost" data-edit>Edit</button>` : ""}${x.phone ? `<a class="btn ghost" href="tel:${esc(x.phone.replace(/[^\d+]/g, ""))}">Call</a>` : ""}<button class="btn ghost" data-called>Called them</button><button class="btn ghost" data-skip>Skip</button></div></div>`).join("") || `<div class="card"><p class="mini">No drafts here. They're refreshed every morning.</p></div>`}
      <div class="btns"><button class="btn ghost" id="ref">Look for new ones now</button></div>
      ${d.recent.length ? `<div class="card" style="margin-top:14px"><h2>Recently handled</h2>${d.recent.map((r) => `<div class="row"><div><b>${esc(r.name)}</b><small>${esc(r.subject)}</small></div><div class="r">${{ sent: "Sent", called: "Called", skipped: "Skipped" }[r.status]}<small>${esc(r.decided_by)}</small></div></div>`).join("")}</div>` : ""}`);
    qa("[data-k]").forEach((b) => b.addEventListener("click", () => { RK = b.dataset.k; route(); }));
    act(q("#ref"), async () => { const r = await api("/outbox/refresh", { method: "POST" }); toast(`${r.drafts} drafts`); route(); });
    qa("[data-id]").forEach((c) => { const x = rows.find((r) => r.id === +c.dataset.id), gone = async (m) => { c.remove(); toast(m); }, mark = (s, m) => async () => { await api("/outbox/" + x.id, { method: "PATCH", body: { status: s } }); gone(m); };
      act(c.querySelector("[data-send]"), async () => { await api(`/outbox/${x.id}/send`, { method: "POST" }); gone("Sent to " + x.to_addr); }); act(c.querySelector("[data-called]"), mark("called", "Marked as called")); act(c.querySelector("[data-skip]"), mark("skipped", "Skipped"));
      act(c.querySelector("[data-edit]"), async () => sheet("Edit the email", F("Subject", "subject", x.subject) + A("Message", "body", x.body, 'style="min-height:260px"'), async (v) => { await api("/outbox/" + x.id, { method: "PATCH", body: v }); route(); })); });
  }

  /* ---------- ATU contracts ---------- */
  const KS = { review: "Check the dates", active: "Active", refused: "Refused to renew", ended: "Ended", removed: "Removed" };
  const contractRow = (k) => `<div class="row"><div><b>${esc(street(k.address))}</b><small>${esc(k.customer || "")}</small><small>${day(k.starts)} to ${day(k.ends)} · ${KS[k.status]}${k.op_permit_expires ? " · operating permit to " + day(k.op_permit_expires) : ""}</small></div>${ME.perms.jobs_edit && ME.perms.jobs_all ? `<button class="btn ghost small" data-con="${k.id}">${k.status === "review" ? "Check" : "Edit"}</button>` : ""}</div>`;
  const wireContracts = (list) => qa("[data-con]").forEach((b) => act(b, async () => contractSheet(list.find((k) => k.id === +b.dataset.con))));
  function contractSheet(k) {
    sheet(k.id ? "ATU contract" : "Add an ATU contract", `${k.notes ? `<p class="mini">${esc(k.notes)}</p>` : ""}${k.status === "review" ? `<div class="warnbox">Filled in from the job. Check the dates against the signed agreement, then save it as Active.</div>` : ""}
      <div class="two">${F("Starts", "starts", k.starts, "type=date")}${F("Ends", "ends", k.ends, "type=date")}</div>${S("Status", "status", Object.entries(KS).filter(([x]) => x !== "review" || k.status === "review"), k.status === "review" ? "active" : k.status)}
      ${F("Date they refused (if they did)", "refused_on", k.refused_on, "type=date")}<label class="sw"><input type="checkbox" name="commercial" ${k.commercial ? "checked" : ""}><span>Commercial site<small>Four visits a year instead of two</small></span></label>
      ${F("Signed copy sent to the state on", "copy_sent_on", k.copy_sent_on, "type=date")}<div class="two">${F("Operating permit #", "op_permit_no", k.op_permit_no)}${F("Operating permit expires", "op_permit_expires", k.op_permit_expires, "type=date")}</div>${A("Notes", "notes", k.notes)}`,
      async (v) => { await api(k.id ? "/contracts/" + k.id : "/contracts", { method: k.id ? "PATCH" : "POST", body: { ...v, system_id: k.system_id } }); toast("Saved"); route(); });
  }
  const reportBox = (path, label, today) => `<div class="card"><h2>${label}</h2><form id="rep"><div class="two">${F("From", "from", today.slice(0, 5) + "01-01", "type=date required")}${F("To", "to", today, "type=date required")}</div><div class="btns"><button class="btn primary">Open the report</button></div></form></div>`;
  const wireReport = (path) => q("#rep") && q("#rep").addEventListener("submit", (e) => { e.preventDefault(); window.open(`/api/service${path}?${new URLSearchParams(new FormData(e.target))}`, "_blank", "noopener"); });
  async function showAtu(n) {
    shell("more", `<h1>ATU contracts</h1>${spin}`); const d = await api("/atu"); if (n !== seq) return; const g = (s) => d.contracts.filter(s), soon = new Date(Date.parse(d.today) + 60 * 864e5).toISOString().slice(0, 10);
    const rev = g((k) => k.status === "review"), end = g((k) => k.status === "active" && k.ends <= soon && !k.renewed), act_ = g((k) => k.status === "active" && k.ends > soon), rest = g((k) => k.status === "refused" || k.status === "ended");
    const box = (t, l, note) => (l.length ? `<div class="card"><h2>${t} (${l.length})</h2>${note ? `<p class="mini">${note}</p>` : ""}${l.map(contractRow).join("")}</div>` : "");
    shell("more", `${back("#/more", "More")}<h1>ATU contracts</h1>${d.no_contract ? `<div class="warnbox">${d.no_contract} ATU propert${d.no_contract === 1 ? "y has" : "ies have"} no contract on file here. <a href="#/tanks/atu">See ATU properties</a></div>` : ""}
      ${d.visits.length ? `<div class="card"><h2>Visits due (${d.visits.length})</h2>${d.visits.map((v) => `<div class="row"><div><b>${esc(street(v.address))}</b><small>${esc(v.customer || "")}</small><small class="${v.due_on < d.today ? "late" : ""}">${v.due_on < d.today ? "Was due" : "Due"} ${day(v.due_on)}</small></div>${ME.perms.jobs_edit ? `<button class="btn ghost small" data-vis="${v.id}">Mark done</button>` : ""}</div>`).join("")}</div>` : ""}
      ${box("Ending or ended", end)}${box("To check", rev, "Filled in from past jobs. They don't count until someone checks the dates and saves them as Active.")}${box("Active", act_)}${box("Refused or ended", rest)}
      ${reportBox("/atu/report", "State and county report", d.today)}`);
    wireContracts(d.contracts); wireReport("/atu/report");
    qa("[data-vis]").forEach((b) => act(b, async () => sheet("Visit done", F("Date", "done_on", d.today, "type=date") + F("Technician", "tech", ME.user.name) + A("Work performed (goes on the report)", "work", ""), async (v) => { await api("/atu/visits/" + b.dataset.vis, { method: "PATCH", body: v }); route(); })));
  }

  /* ---------- ATU inspection report ---------- */
  async function countySheet(id, done) {
    const c = await api(`/inspections/${id}/county`);
    if (!c.to && !c.can_edit) throw new Error(c.county ? `There's no email saved for ${c.county} County. Ask the office to add it.` : "The report doesn't say which county it's in. Ask the office to send it.");
    sheet("Email the county", `${c.sent ? `<div class="warnbox">It already went to ${esc(c.sent_to || "the county")} on ${day(c.sent)}. This sends it again.</div>` : ""}${c.missing.length ? `<div class="warnbox">Blank on this report: ${c.missing.map(esc).join(", ")}. The county may send it back.</div>` : ""}${c.overall === "deficient" ? `<div class="warnbox">This report says a repair is needed.</div>` : ""}
      ${c.can_edit ? F(`${esc(c.county || "County")} health department email`, "to", c.to, "type=email") : `<p>To <b>${esc(c.county)} County</b><br>${esc(c.to)}</p>`}${A("Add a note (optional)", "note", "")}<p class="mini">The signed PDF is attached. The office gets a copy at info@septicspecialistsllc.com.</p>`,
      async (v) => { const r = await api(`/inspections/${id}/county`, { method: "POST", body: { ...v, again: !!c.sent } }); toast("Sent to " + r.to, 5000); done(); }, "Send to the county");
  }
  function sigPad(box) {
    const cv = box.querySelector("canvas"), g = cv.getContext("2d"); let on = false, any = false;
    const fit = () => { const r = cv.getBoundingClientRect(); cv.width = r.width * 2; cv.height = r.height * 2; g.scale(2, 2); g.lineWidth = 2.4; g.lineCap = g.lineJoin = "round"; g.strokeStyle = "#111"; }, pt = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener("pointerdown", (e) => { if (!any) fit(); on = any = true; cv.setPointerCapture(e.pointerId); g.beginPath(); g.moveTo(...pt(e)); e.preventDefault(); }); cv.addEventListener("pointermove", (e) => { if (!on) return; g.lineTo(...pt(e)); g.stroke(); }); cv.addEventListener("pointerup", () => { on = false; });
    box.querySelector("[data-clr]").addEventListener("click", () => { any = false; g.clearRect(0, 0, cv.width, cv.height); });
    return () => { if (!any) return null; const o = document.createElement("canvas"); o.width = 500; o.height = Math.round(500 * cv.height / cv.width); o.getContext("2d").drawImage(cv, 0, 0, o.width, o.height); return o.toDataURL("image/png"); };
  }
  async function showInspect(n, q0) {
    shell("tanks", `<h1>ATU inspection</h1>${spin}`); const d = await kept("/inspections/start?" + q0); if (n !== seq) return; const dk = `insp_${d.system_id}_${d.job_id || 0}`, saved = store.get(dk, null), now = new Date(), v = { date: now.toLocaleDateString("en-CA"), time: now.toTimeString().slice(0, 5), status: {}, reading: {}, note: {}, ...d.data, ...(saved || {}) };
    const f2 = (l, k, a = "") => F(l, k, v[k], a), pick = (name, val, opts) => `<div class="seg" role="radiogroup">${opts.map(([o, l]) => `<label class="${o}"><input type="radio" name="${name}" value="${o}" ${val === o ? "checked" : ""}><span>${l}</span></label>`).join("")}</div>`;
    const pad = (id, l) => `<div id="${id}"><div class="f" style="margin-top:14px">${l}</div><canvas style="width:100%;height:150px;border:1.5px dashed var(--forest-2);border-radius:12px;background:#fff;touch-action:none;display:block" aria-label="${l}"></canvas><button type="button" class="btn ghost small" data-clr style="margin-top:6px">Clear</button></div>`;
    shell("tanks", `${back("#/tank/" + d.system_id, "Tank record")}<h1>ATU inspection</h1><p class="lead">Florida biannual maintenance report. Your work is kept on this phone until you send it.</p>${oldNote(d)}${saved ? `<div class="okbox">Picked up where you left off. <button class="linkbtn" id="fresh">Start over</button></div>` : ""}
      <form id="insp" novalidate>
      <div class="card"><h2>1. Permit and property</h2>${f2("Owner or lessee", "owner")}${f2("Service address", "address")}${f2("City, state, ZIP", "city")}<div class="two">${f2("County", "county")}${f2("Rated capacity (GPD)", "gpd", "inputmode=numeric")}</div>${f2("Manufacturer and model", "model")}${f2("Operating permit # (DEP 4081)", "op_permit")}${f2("Construction permit # (if you have it)", "con_permit")}</div>
      <div class="card"><h2>2. Visit and contract</h2><div class="f">Inspection type</div>${pick("kind", v.kind, [["r1", "Routine 1 of 2"], ["r2", "Routine 2 of 2"], ["repair", "Repair or follow-up"]])}<div class="two">${f2("Date", "date", "type=date")}${f2("Time", "time", "type=time")}</div>${f2("Technician", "tech")}${f2("License or certification #", "license")}
        <div class="two">${f2("Contract starts", "starts", "type=date")}${f2("Contract ends", "ends", "type=date")}</div>${d.dates_checked ? "" : `<p class="mini">${d.dates_from === "job" ? "These dates came from the job. Check them against the signed agreement." : "There's no contract on file for this property yet."}</p>`}${f2("Maintenance company", "entity")}${f2("Maintenance permit # (DEP 4066)", "me_permit")}</div>
      <div class="card"><h2>3. Checklist</h2>${d.parts.map(([k, l, r, u]) => `<fieldset class="part"><legend>${esc(l)}</legend>${pick("st_" + k, v.status[k], [["pass", "Pass"], ["fail", "Fail"], ["na", "N/A"]])}${r ? F(`${esc(r)} (${u})`, "rd_" + k, v.reading[k], "inputmode=decimal") : ""}${F("Notes or work done", "nt_" + k, v.note[k])}</fieldset>`).join("")}</div>
      <div class="card"><h2>4. Summary</h2>${f2("Effluent clarity and odor", "clarity", 'placeholder="e.g. clear, no odor"')}<div class="f" style="margin-top:12px">Overall</div>${pick("overall", v.overall, [["ok", "In compliance"], ["deficient", "Repair required"]])}${A("Repairs or parts replaced today", "repairs", v.repairs)}${A("Problems found and what still needs fixing", "deficiencies", v.deficiencies)}${A("Care advice for the owner", "advice", v.advice)}</div>
      <div class="card"><h2>5. Signatures</h2>${pad("sg1", "Your signature")}<div class="f" style="margin-top:18px">How does the owner get their copy?</div>${pick("owner_got", v.owner_got, [["signed", "Signing now"], ["door", "Left at door"], ["email", "Office emails it"]])}<div id="own" hidden>${f2("Name of the person signing", "owner_name")}${pad("sg2", "Owner or representative signature")}</div></div>
      <div class="errbox" role="alert"></div><button class="btn primary block" style="min-height:56px">Finish and send to the office</button><p style="text-align:center;margin-top:14px"><a target="_blank" rel="noopener" href="/api/service/inspections/blank.pdf">Print a blank form</a></p></form>`);
    const form = q("#insp"), s1 = sigPad(q("#sg1")), s2 = sigPad(q("#sg2")), own = () => { q("#own").hidden = form.owner_got.value !== "signed"; };
    const read = () => { const o = { status: {}, reading: {}, note: {} }; for (const [k, x] of new FormData(form)) { const m = k.match(/^(st|rd|nt)_(.+)$/); if (m) o[{ st: "status", rd: "reading", nt: "note" }[m[1]]][m[2]] = x; else o[k] = x; } return o; };
    own(); form.addEventListener("change", own); let t; form.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => store.set(dk, read()), 300); });
    act(q("#fresh"), async () => { store.set(dk, null); route(); });
    form.addEventListener("submit", async (e) => { e.preventDefault(); const b = form.querySelector("button.primary"), err = form.querySelector(".errbox"); err.innerHTML = ""; const x = read(), miss = d.parts.find(([k]) => !x.status[k]); b.disabled = true;
      try { if (miss) throw new Error(`Mark ${miss[1]} as Pass, Fail or N/A.`); const sig_tech = s1(), sig_owner = x.owner_got === "signed" ? s2() : null; if (!x.kind) throw new Error("Pick the inspection type."); if (!x.overall) throw new Error("Mark the overall system status."); if (!x.owner_got) throw new Error("Say how the owner gets their copy."); if (!sig_tech) throw new Error("Sign the report first.");
        if ((Object.values(x.status).includes("fail") || x.overall === "deficient") && !x.repairs.trim() && !x.deficiencies.trim()) throw new Error("Something failed. Write what was repaired today, or what still needs fixing."); if (x.owner_got === "signed" && !sig_owner) throw new Error("Have the owner sign, or pick how they'll get their copy.");
        clearTimeout(t); const body = { path: "/inspections", client_id: store.get(dk + "_id", null) || crypto.randomUUID(), system_id: d.system_id, job_id: d.job_id, data: x, sig_tech, sig_owner }; store.set(dk + "_id", body.client_id); let r = null;
        try { r = await api("/inspections", { method: "POST", body }); } catch (z) { if (!(z instanceof Offline)) throw z; if (!store.set("queue", [...waiting().filter((w) => w.client_id !== body.client_id), body])) throw new Error("No signal, and this phone couldn't save it. Keep this page open and try again in range."); }
        store.set(dk, null); store.set(dk + "_id", null); netBar(); scrollTo(0, 0);
        shell("tanks", `<h1>${r ? "Inspection sent" : "Saved on this phone"}</h1><div class="okbox">${r ? `The office has it${r.on_job ? ", and the PDF is on the job" : ""}${r.in_folder ? `${r.on_job ? " and" : ", and the PDF is"} in the customer's folder` : ""}.` : "No signal right now. It sends by itself when you're back in range. Open this app again later to be sure it went."}</div><div class="btns">${r ? `<a class="btn ghost" target="_blank" rel="noopener" href="/api/service/inspections/${r.id}/pdf">View the report</a><button class="btn primary" id="cty">Email the county</button>` : ""}${d.job_id ? `<a class="btn ghost" href="/crm/#/job/${d.job_id}">Back to the job</a>` : ""}<a class="btn ghost" href="#/tank/${d.system_id}">Tank record</a></div>`);
        if (r) act(q("#cty"), () => countySheet(r.id, () => { const b = q("#cty"); if (b) b.outerHTML = `<div class="okbox" style="width:100%;margin:0">Sent to the county.</div>`; }));
      } catch (z) { err.innerHTML = `<div class="err">${esc(z.message)}</div>`; b.disabled = false; const el = miss && form.querySelector(`[name="st_${miss[0]}"]`); if (el) el.focus(); } });
  }
  async function showInspections(n) {
    shell("more", `<h1>ATU inspections</h1>${spin}`); const d = await api("/inspections"); if (n !== seq) return; const can = ME.perms.jobs_edit;
    const st = (x, k, l) => (x[k] ? `<small>${l}: ${day(x[k])}</small>` : ""), bad = waiting().filter((w) => w.path && w.error);
    shell("more", `${back("#/more", "More")}<h1>ATU inspections</h1><p class="lead">Reports your techs filled out. Log each one in DEP MARS, then mark it here.</p>${d.me_permit ? "" : `<div class="warnbox">Your state maintenance permit number isn't set, so it's blank on new reports.${ME.user.role === "admin" ? ' Add it in <a href="#/settings">Settings</a>.' : ""}</div>`}${bad.map((w) => `<div class="err">One on this phone wasn't accepted: ${esc(w.error)}</div>`).join("")}
      <div class="btns" style="margin:0 0 14px"><a class="btn ghost" target="_blank" rel="noopener" href="https://mars.floridadep.gov/">Open DEP MARS</a><a class="btn ghost" target="_blank" rel="noopener" href="/api/service/inspections/blank.pdf">Print a blank form</a></div>
      <div class="card">${d.items.map((x) => `<div class="row"><div><b>${esc(street(x.address))}</b><small>${esc(x.customer || "")}</small><small class="${x.overall === "deficient" && !x.voided ? "late" : ""}">${day(x.done_on)} · ${esc(x.tech || "")} · ${x.voided ? "Voided" : x.overall === "ok" ? "In compliance" : "Repair needed"}</small>${x.voided ? "" : `${x.mars_on ? st(x, "mars_on", "In MARS") : `<small class="late">Not in MARS yet</small>`}${x.county_on ? st(x, "county_on", "Sent to " + esc(x.county ? x.county + " County" : "the county")) : `<small>Not sent to the county</small>`}${x.emailed_on ? st(x, "emailed_on", "Emailed to owner") : x.owner_got === "email" ? `<small class="late">Owner is waiting for a copy</small>` : ""}`}</div><div class="btns" style="margin:0"><a class="btn ghost small" target="_blank" rel="noopener" href="/api/service/inspections/${x.id}/pdf">View</a>${can && !x.voided ? `<button class="btn ghost small" data-cty="${x.id}">Email county</button><button class="btn ghost small" data-m="${x.id}">Mark</button><button class="btn ghost small" data-v="${x.id}">Void</button>` : ""}</div></div>`).join("") || `<p class="mini">None yet. Techs open the job and tap ATU inspection.</p>`}</div>`);
    qa("[data-cty]").forEach((b) => act(b, () => countySheet(b.dataset.cty, route)));
    qa("[data-m]").forEach((b) => act(b, async () => { const x = d.items.find((i) => i.id === +b.dataset.m); sheet("Where it's been sent", F("Logged in DEP MARS on", "mars_on", x.mars_on || d.today, "type=date") + F("Sent to the county on (if they need it)", "county_on", x.county_on, "type=date") + F("Emailed to the owner on", "emailed_on", x.emailed_on, "type=date"), async (v) => { await api("/inspections/" + x.id, { method: "PATCH", body: v }); route(); }); }));
    qa("[data-v]").forEach((b) => act(b, async () => sheet("Void this report?", "<p>It stays on file marked void, and the visit goes back on the to-do list.</p>" + F("Why", "void"), async (v) => { await api("/inspections/" + b.dataset.v, { method: "PATCH", body: v }); route(); }, "Void it")));
  }

  /* ---------- hauling ---------- */
  async function showHauling(n) {
    shell("hauling", `<h1>Hauling log</h1>${spin}`); await flush(); const d = await kept("/hauls"); if (n !== seq) return; const off = waiting().filter((x) => !x.path), open = d.hauls.filter((h) => !h.load_id), gal = open.reduce((t, h) => t + h.gallons, 0), full = ME.cfg.truck_gallons;
    const line = (h) => `<b>${esc(street(h.address))}</b><small>${day(h.collected_on)} · ${num(h.gallons)} gal · ${esc(h.waste)}${h.truck ? " · truck " + esc(h.truck) : ""}</small>`;
    shell("hauling", `<h1>Hauling log</h1><p class="lead">Log each pick-up, then tick them off when the truck is dumped.</p>${oldNote(d)}
      <div class="btns" style="margin:0 0 14px"><button class="btn primary" id="pick" style="flex:1;min-height:54px">Log a pick-up</button><button class="btn ghost" id="dump" style="flex:1;min-height:54px" ${open.length ? "" : "disabled"}>Dumped the truck</button></div>
      ${off.length ? `<div class="card"><h2>Saved on this phone (${off.length})</h2>${off.map((h) => `<div class="row"><div>${line(h)}${h.error ? `<small class="late">Not sent: ${esc(h.error)}</small>` : ""}</div>${h.error ? `<button class="btn ghost small" data-fix="${esc(h.client_id)}">Fix</button>` : ""}</div>`).join("")}</div>` : ""}
      <div class="card"><h2>Not dumped yet: ${num(gal)} gallons</h2>${open.length ? open.map((h) => `<div class="row"><div>${line(h)}<small>${esc(h.driver || "")}</small></div>${ME.perms.schedule ? `<button class="btn ghost small" data-void="${h.id}">Void</button>` : ""}</div>`).join("") : `<p class="mini">Every pick-up has been dumped.</p>`}</div>
      <div class="card"><h2>Dumped, last 30 days</h2>${d.hauls.filter((h) => h.load_id).slice(0, 60).map((h) => `<div class="row"><div>${line(h)}<small>${esc(h.facility)} · ${day(h.discharged_at)} ${hm(h.discharged_at)} · received by ${esc(h.ack_name)}${h.ticket_no ? " · ticket " + esc(h.ticket_no) : ""}</small></div></div>`).join("") || `<p class="mini">Nothing yet.</p>`}</div>
      ${ME.perms.schedule ? reportBox("/hauls/report", "State hauling log", d.today) : ""}`);
    wireReport("/hauls/report");
    const pickup = (h) => { const last = store.get("truck", ""), s = sheet("Log a pick-up", `${S("Job", "job_id", [["", "Not on the list: type the address"], ...d.jobs.map((j) => [j.id, `#${j.job_no} ${street(j.site_address)}${j.customer ? ", " + j.customer : ""}`])], h && h.job_id)}${F("Pick-up address", "address", h && h.address)}
        <div class="two">${F("Date", "collected_on", (h && h.collected_on) || new Date().toLocaleDateString("en-CA"), "type=date")}${F("Gallons", "gallons", h && h.gallons, "inputmode=numeric")}</div>${S("What was it", "waste", ["Septage", "Grease / food sludge", "Portable toilet", "Holding tank"], h && h.waste)}${S("Kind of place", "place", [["residence", "Home"], ["business", "Business"]], h && h.place)}<div id="biz" hidden>${F("Kind of business", "business_type", h && h.business_type, 'placeholder="e.g. restaurant, church, office"')}</div>${F("Truck #", "truck", (h && h.truck) || last)}`,
      async (v) => { const j = d.jobs.find((x) => String(x.id) === v.job_id), b = { ...v, address: v.address.trim(), customer: j ? j.customer : "", driver: ME.user.name, client_id: (h && h.client_id) || crypto.randomUUID() };
        if (!b.address) throw new Error("Enter the pick-up address."); if (!(parseInt(b.gallons, 10) > 0)) throw new Error("Enter the gallons."); if (b.place === "business" && !b.business_type.trim()) throw new Error("Enter what kind of business it is. The state log needs it.");
        store.set("truck", b.truck); const rest = waiting().filter((x) => x.client_id !== b.client_id);
        try { await api("/hauls", { method: "POST", body: b }); store.set("queue", rest); toast("Pick-up saved"); } catch (e) { if (!(e instanceof Offline)) throw e; if (!store.set("queue", [...rest, b])) throw new Error("No signal, and this phone couldn't save it. Write it down and log it later."); toast("No signal. Saved on this phone; it sends by itself later.", 6000); }
        netBar(); route(); });
      const f = s.f, biz = () => { f.querySelector("#biz").hidden = f.place.value !== "business"; }; biz(); f.place.addEventListener("change", biz); f.job_id.addEventListener("change", () => { const j = d.jobs.find((x) => String(x.id) === f.job_id.value); if (j) f.address.value = j.site_address.replace(/\n/g, " "); }); };
    act(q("#pick"), async () => pickup()); qa("[data-fix]").forEach((b) => act(b, async () => pickup(waiting().find((x) => x.client_id === b.dataset.fix))));
    qa("[data-void]").forEach((b) => act(b, async () => sheet("Void this pick-up", F("Why", "reason"), async (v) => { await api(`/hauls/${b.dataset.void}/void`, { method: "POST", body: v }); route(); }, "Void it")));
    act(q("#dump"), async () => { if (off.length) throw new Error("Wait for the saved pick-ups to send first."); const now = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16), cid = crypto.randomUUID(); let photo = null;
      const s = sheet("Dumped the truck", `<p><b>Which pick-ups were in it?</b></p>${open.map((h) => `<label class="sw"><input type="checkbox" data-list value="${h.id}" checked><span>${line(h)}</span></label>`).join("")}${S("Dumped at", "facility", [...d.facilities.map((x) => x.name), ["_", "Somewhere else"]], (d.facilities[0] || {}).name || "_")}<div id="oth" hidden>${F("Name of the place", "fac2")}${F("Its address", "facility_address")}</div>${F("Date and time dumped", "discharged_at", now, "type=datetime-local")}${F("Received by (name at the facility)", "ack_name")}<div class="two">${F("Ticket #", "ticket_no")}${F("Dump fee $ (JEA fills in by itself)", "fee", "", "inputmode=decimal")}</div><button type="button" class="btn ghost" id="tk">Add a photo of the ticket</button>`,
      async (v, f) => { const ids = [...f.querySelectorAll("[data-list]:checked")].map((c) => +c.value), other = v.facility === "_"; const r = await api("/loads", { method: "POST", body: { ...v, facility: other ? v.fac2 : v.facility, haul_ids: ids, client_id: cid, truck: store.get("truck", "") } }); if (photo) await api(`/loads/${r.id}/photo`, { method: "POST", body: { photo } }).catch((e) => toast("Saved, but the photo didn't go: " + e.message, 7000)); toast("Load saved to the log"); route(); });
      const oth = () => { s.f.querySelector("#oth").hidden = s.f.facility.value !== "_"; }; oth(); s.f.facility.addEventListener("change", oth); s.f.querySelector("#tk").addEventListener("click", () => pickPhoto(async (p) => { photo = p; s.f.querySelector("#tk").textContent = "Ticket photo added"; })); });
    if (gal >= full && open.length) toast(`About ${num(gal)} gallons on board`);
  }

  /* ---------- route ---------- */
  let RD = null;
  async function showRoute(n) {
    RD ||= ME.today; shell("more", `<h1>Pump route</h1>${spin}`); const d = await api("/route?day=" + RD); if (n !== seq) return;
    shell("more", `${back("#/more", "More")}<h1>Pump route</h1><p class="lead">The shortest order for the day's pump-outs, with dump runs for a ${num(d.truck_gallons)} gallon truck.</p>${F("Day", "rd", RD, "type=date")}
      <div class="mini" style="margin:8px 0 14px">This is a suggestion. Booked times don't move, so check the promised windows before changing the order.</div>
      ${d.routes.map((r) => `<div class="card"><h2>${esc(r.staff)}</h2>${r.legs.length ? `<p class="mini">About ${r.miles} miles straight-line${r.before > r.miles + 0.5 ? `, instead of ${r.before} in booked order` : ""}, not counting the dump runs.</p>` : ""}${r.legs.map((s, i) => s.dump ? `<div class="row"><div><b>Dump run</b><small>About ${num(s.gallons)} gallons on board</small></div></div>` : `<a class="row" href="/crm/#/job/${s.job_id}"><div><b>${r.legs.slice(0, i + 1).filter((x) => !x.dump).length}. ${esc(street(s.site_address))}</b><small>${esc([s.customer, town(s.site_address)].filter(Boolean).join(" · "))}</small><small>${num(s.gallons)} gal${s.known ? "" : " (guess)"}${s.lid_note ? " · Lid: " + esc(s.lid_note) : ""}</small></div><div class="r">${hm(s.start_at)}</div></a>`).join("")}
        ${r.nomap.map((s) => `<div class="row"><div><b>${esc(street(s.site_address) || "No address")}</b><small class="late">Not on the map, so it isn't in the order</small></div></div>`).join("")}${r.map ? `<div class="btns"><a class="btn primary" target="_blank" rel="noopener" href="${esc(r.map)}">Open in Google Maps</a></div>${r.map_partial ? `<p class="mini">Google Maps takes the first 9 stops.</p>` : ""}` : ""}</div>`).join("") || `<div class="card"><p class="mini">No pump-outs booked that day.</p></div>`}`);
    q("[name=rd]").addEventListener("change", (e) => { if (e.target.value) { RD = e.target.value; route(); } });
  }

  /* ---------- profit ---------- */
  let PD = 90;
  async function showProfit(n) {
    shell("more", `<h1>Job profit</h1>${spin}`); const d = await api("/profit?days=" + PD); if (n !== seq) return; const s = span(PD, (x) => { PD = x; route(); }), pct = (x) => (x === null ? "—" : Math.round(x) + "%");
    shell("more", `${back("#/more", "More")}<h1>Job profit</h1><p class="lead">Finished jobs: what came in, less crew, materials, sand and dump fees. Overhead isn't included.</p>${s.wrap}
      ${d.crew_rate ? "" : `<div class="warnbox">Set the daily crew cost in the CRM so labor counts.</div>`}<div class="kpis"><div class="kpi"><b>${usd(d.profit)}</b><span>Profit</span><small>on ${usd(d.revenue)}</small></div><div class="kpi"><b>${pct(d.revenue ? 100 * d.profit / d.revenue : null)}</b><span>Margin</span></div><div class="kpi"><b>${d.solid} of ${d.total}</b><span>Jobs with full costs</span><small>Only these are counted</small></div></div>
      ${d.by.length ? `<div class="card"><h2>By kind of work</h2><div class="tw"><table class="t"><tr><th>Kind</th><th class="n">Jobs</th><th class="n">Profit</th><th class="n">Margin</th></tr>${d.by.map((c) => `<tr><td>${esc(c.cat)}</td><td class="n">${c.jobs}</td><td class="n">${usd(c.profit)}</td><td class="n">${pct(c.margin)}</td></tr>`).join("")}</table></div></div>` : ""}
      <div class="card"><h2>Jobs</h2>${d.jobs.map((j) => `<a class="row" href="#/profit/${j.id}"><div><b>#${esc(j.job_no)}</b> ${esc(j.customer || "")}<small>${esc(j.cat || "")} · ${day(j.done)}</small>${j.solid ? "" : `<small>${esc(j.warn[0] || "Costs missing")}</small>`}</div><div class="r ${j.solid && j.profit < 0 ? "late" : ""}">${j.solid ? `${usd(j.profit)}<small>${pct(j.margin)}</small>` : "—"}</div></a>`).join("") || `<p class="mini">No finished jobs in this period.</p>`}</div>`); s.wire();
  }
  async function showProfitJob(n, id) {
    shell("more", spin); const d = await api("/profit/" + id); if (n !== seq) return; const j = d.job, p = j.parts, L = (k, e, a) => `<tr><td>${k}</td><td class="n">${e}</td><td class="n">${a}</td></tr>`;
    shell("more", `${back("#/profit", "Job profit")}<h1>Job #${esc(j.job_no)}</h1><p class="lead">${esc([j.customer, street(j.address)].filter(Boolean).join(" · "))} · <a href="/crm/#/job/${j.id}">Open the job</a></p>${j.warn.length ? `<div class="warnbox">${j.warn.map(esc).join(". ")}.</div>` : ""}
      <div class="card"><table class="t"><tr><th></th><th class="n">Estimate</th><th class="n">Actual</th></tr>${L("Price before tax", usd(j.revenue), usd(j.revenue))}${L("Cost", usd(j.est_cost), usd(j.cost))}${L("<b>Profit</b>", usd(j.est_profit), `<b class="${j.profit < 0 ? "late" : ""}">${usd(j.profit)}</b>`)}</table></div>
      <div class="card"><h2>Actual costs</h2><table class="t">${[[`Crew${j.labor_days ? `: ${j.labor_days} person-days` : ""}`, p.labor], ["Materials on the estimate", p.materials], [`Sand${j.sand_loads ? `: ${j.sand_loads} loads` : ""}`, p.sand], ["Dump fees", p.dump], ["Added by hand", p.other]].map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${usd(v)}</td></tr>`).join("")}</table>
      ${d.costs.map((c) => `<div class="row"><div><b>${esc(c.kind)}</b> ${usd(c.amount)}<small>${esc([c.note, c.by_name].filter(Boolean).join(" · "))}</small></div><button class="btn ghost small" data-del="${c.id}">Remove</button></div>`).join("")}<div class="btns"><button class="btn primary" id="cost">Add a cost</button></div><p class="mini" style="margin-top:10px">A labor or dump fee cost you add here replaces the automatic one.</p></div>`);
    act(q("#cost"), async () => sheet("Add a cost", S("Kind", "kind", d.kinds, "Equipment") + F("Amount $", "amount", "", "inputmode=decimal") + F("What for", "note"), async (v) => { await api(`/profit/${id}/costs`, { method: "POST", body: v }); route(); }, "Add")); qa("[data-del]").forEach((b) => act(b, async () => { await api("/costs/" + b.dataset.del, { method: "DELETE" }); route(); }));
  }

  /* ---------- estimate options ---------- */
  async function showOptions(n) {
    shell("more", `<h1>Estimate options</h1>${spin}`); const d = await api("/options"); if (n !== seq) return;
    shell("more", `${back("#/more", "More")}<h1>Estimate options</h1><p class="lead">Give a customer two or three choices on one page. When they pick, you put it on the estimate for them to sign.</p><div class="btns" style="margin:0 0 14px"><button class="btn primary" id="new">New set of options</button></div>
      ${d.sets.map((o) => `<div class="card"><b>#${esc(o.job_no)} ${esc(o.customer || "")}</b><div class="mini">${esc(street(o.site_address))}</div>${o.options.map((x, i) => `<div class="row"><div><b>${esc(x.name)}</b>${o.chosen === i ? `<small>Picked by ${esc(o.chosen_name)}</small>` : ""}</div><div class="r">${usd(x.total)}</div></div>`).join("")}
        <div class="btns">${o.status === "chosen" && !o.applied_at ? `<button class="btn primary" data-apply="${o.id}">Put it on the estimate</button>` : o.applied_at ? `<a class="btn ghost" href="/crm/#/job/${o.job_id}">On the estimate: open job</a>` : `<button class="btn ghost" data-copy="${o.token}">Copy the customer's link</button><a class="btn ghost" target="_blank" rel="noopener" href="/api/service/public/options/${o.token}">See it</a>`}</div></div>`).join("") || `<div class="card"><p class="mini">None yet.</p></div>`}`);
    qa("[data-copy]").forEach((b) => act(b, async () => { const u = `${location.origin}/api/service/public/options/${b.dataset.copy}`; try { await navigator.clipboard.writeText(u); toast("Link copied"); } catch { prompt("Copy this link:", u); } }));
    qa("[data-apply]").forEach((b) => act(b, async () => sheet("Put it on the estimate", `<p>This replaces every line now on the estimate with the lines from the option they picked. Then you can send the estimate for signing.</p>`, async () => { const r = await api(`/options/${b.dataset.apply}/apply`, { method: "POST" }); toast(r.warnings[0] || "Done", 6000); route(); }, "Replace the lines")));
    act(q("#new"), async () => sheet("New options", `${S("Estimate", "job_id", d.quotes.map((j) => [j.id, `#${j.job_no} ${j.customer || ""}, ${street(j.site_address)}`]))}${A("Short note to the customer (optional)", "intro")}${[["Good", 1], ["Better", 1], ["Best", 0]].map(([t, need], i) => `<h3 style="margin-top:18px">${need ? "" : "Third option (leave the lines blank to skip)"}</h3>${F("Name", "n" + i, t)}${S("Copy the lines from", "t" + i, [["", "A job number"], ...d.templates.map((x) => [x.id, "Template: " + x.name])])}${F("Job number", "j" + i, "", "inputmode=numeric")}${A("What they get, one point per line", "p" + i)}`).join("")}`,
      async (v) => { const options = [0, 1, 2].filter((i) => v["t" + i] || v["j" + i].trim()).map((i) => ({ name: v["n" + i], template_id: v["t" + i] || null, job_no: v["j" + i], points: v["p" + i] })); await api("/options", { method: "POST", body: { job_id: v.job_id, intro: v.intro, options } }); toast("Ready. Copy the link to send it."); route(); }, "Create"));
  }

  /* ---------- renewals ---------- */
  async function showRenewals(n) {
    shell("more", `<h1>Renewals</h1>${spin}`); const d = await api("/renewals"); if (n !== seq) return;
    const edit = (x = {}) => sheet(x.id ? "Edit" : "Add a renewal", F("What is it", "name", x.name, 'placeholder="e.g. Septic contractor registration"') + S("Kind", "kind", ["License", "Insurance", "Permit", "Vehicle registration", "Bond", "Other"], x.kind) + F("Who or what it's for", "holder", x.holder) + F("Number", "number", x.number) + F("Expires", "expires_on", x.expires_on, "type=date") + F("Warn how many days ahead", "remind_days", x.remind_days ?? 45, "inputmode=numeric") + A("Notes", "notes", x.notes), async (v) => { await api(x.id ? "/renewals/" + x.id : "/renewals", { method: x.id ? "PATCH" : "POST", body: v }); route(); });
    shell("more", `${back("#/more", "More")}<h1>Renewals</h1><p class="lead">Licenses, insurance, permits and training. The office gets one email on Mondays when something is close.</p><div class="btns" style="margin:0 0 14px"><button class="btn primary" id="add">Add one</button></div>
      <div class="card">${d.items.map((x) => `<div class="row"><div><b>${esc(x.name)}</b><small>${esc([x.holder, x.number].filter(Boolean).join(" · "))}</small></div><div class="r ${x.expires_on < d.today ? "late" : ""}">${day(x.expires_on)}${x.expires_on < d.today ? "<small class='late'>Expired</small>" : ""}</div>${x.src === "list" ? `<div class="btns" style="margin:0;width:100%"><button class="btn ghost small" data-e="${x.id}">Edit</button><button class="btn ghost small" data-r="${x.id}" aria-label="Remove ${esc(x.name)}">Remove</button></div>` : ""}</div>`).join("") || `<p class="mini">Nothing yet. Start with your septic contractor registration, septage permit, insurance and truck registrations.</p>`}</div>`);
    act(q("#add"), async () => edit()); qa("[data-e]").forEach((b) => act(b, async () => edit(d.items.find((x) => x.id === +b.dataset.e)))); qa("[data-r]").forEach((b) => act(b, async () => sheet("Remove it?", "<p>It comes off the list and stops warning you.</p>", async () => { await api("/renewals/" + b.dataset.r, { method: "DELETE" }); route(); }, "Remove")));
  }

  /* ---------- scoreboard ---------- */
  let SD = 30;
  async function showScore(n) {
    shell("more", `<h1>Scoreboard</h1>${spin}`); const d = await api("/scoreboard?days=" + SD); if (n !== seq) return; const s = span(SD, (x) => { SD = x; route(); }), a = d.now, b = d.before;
    const k = (l, v, was, sub) => `<div class="kpi"><b>${v}</b><span>${l}</span>${sub ? `<small>${sub}</small>` : ""}${was !== undefined ? `<small>Before: ${was}</small>` : ""}</div>`;
    shell("more", `${back("#/more", "More")}<h1>Scoreboard</h1><p class="lead">${day(d.from)} to ${day(d.to)}, next to the ${d.days} days before.</p>${s.wrap}
      <div class="kpis">${k("Work sold", usd(a.sold), usd(b.sold), `${a.sold_n} jobs`)}${k("Payments collected", usd(a.collected), usd(b.collected))}${k("Work finished", usd(a.finished), usd(b.finished), `${a.finished_n} jobs`)}${k("Average finished job", a.average === null ? "—" : usd(a.average), b.average === null ? "—" : usd(b.average))}${k("Estimates won so far", a.close === null ? "—" : a.close + "%", b.close === null ? "—" : b.close + "%", `${a.won} of ${a.quotes} sent, ${a.lost} lost`)}${k("Owed to you now", usd(d.owed.total), undefined, `${d.owed.n} invoices · ${usd(d.owed.old)} over 30 days`)}${k("Estimates waiting", usd(d.waiting.total), undefined, `${d.waiting.n} sent in 90 days`)}</div>
      <div class="card"><h2>Finished work by kind</h2><div class="tw"><table class="t"><tr><th>Kind</th><th class="n">Jobs</th><th class="n">Total</th></tr>${d.cats.map((c) => `<tr><td>${esc(c.cat)}</td><td class="n">${c.n}</td><td class="n">${usd(c.t)}</td></tr>`).join("")}</table></div></div><p class="mini">Totals include tax. Payments only count once they're recorded in the CRM.</p>`); s.wire();
  }

  /* ---------- calls, settings, more ---------- */
  async function showCalls(n) {
    shell("more", `<h1>Phone messages</h1>${spin}`); const d = await api("/calls"); if (n !== seq) return;
    shell("more", `${back("#/more", "More")}<h1>Phone messages</h1><p class="lead">Messages taken by the automated line. Each one is also emailed to the office.</p>${ME.cfg.phone_on ? "" : `<div class="warnbox"><b>The automated line is off.</b> To use it: in Twilio, set the Voice webhook (POST) of ${esc(d.number || "your number")} to the address below. Then have your office phone forward to that number after hours or on no answer, and switch it on in Settings.<div class="msg">${esc(d.url)}</div></div>`}
      <div class="card">${d.calls.map((c) => `<div class="row"><div><b>${esc(c.name || "No name")}</b><small>${esc(c.address || "")}</small><small>${esc(c.problem || "")}</small></div>${c.callback || c.from_no ? `<a class="btn ghost small" href="tel:${esc(String(c.callback || c.from_no).replace(/[^\d+]/g, ""))}">Call back</a>` : ""}</div>`).join("") || `<p class="mini">No messages yet.</p>`}</div>`);
  }
  async function showSettings() {
    const c = ME.cfg, sw = (k, t, s) => `<label class="sw"><input type="checkbox" name="${k}" ${c[k] ? "checked" : ""}><span><b>${t}</b><small>${s}</small></span></label>`;
    shell("more", `${back("#/more", "More")}<h1>Settings</h1><form id="cfg" novalidate><div class="card"><h2>What customers can see or get</h2>${sw("sending", "Allow reminder emails", "Someone still has to press Send on each one.")}${sw("customer_login", "Customer login", "Customers can sign in at /account to see their estimates, invoices, permits and service history.")}${sw("phone_on", "Automated phone line", "Takes messages when your office phone forwards to the Twilio number.")}${F("If a caller asks for a person, ring", "phone_transfer", c.phone_transfer, 'type=tel placeholder="A cell phone, not the office line that forwards here"')}</div>
      <div class="card"><h2>ATU inspections</h2>${F("Your state maintenance permit # (DEP 4066)", "me_permit", c.me_permit)}${A("County health department emails, one per line", "county_emails", Object.entries(c.county_emails || {}).map(([k, v]) => k + ": " + v).join("\n"), 'style="min-height:170px"')}</div>
      <div class="card"><h2>Pump-outs and trucks</h2><div class="two">${F("Usual months between pump-outs", "interval", c.interval, "inputmode=numeric")}${F("Remind how many days ahead", "lead_days", c.lead_days, "inputmode=numeric")}${F("Pump truck holds (gallons)", "truck_gallons", c.truck_gallons, "inputmode=numeric")}${F("Gallons to assume per stop", "stop_gallons", c.stop_gallons, "inputmode=numeric")}</div></div>
      <div class="card"><h2>Costs for job profit</h2><div class="two">${F("Sand, per load $", "sand_load", c.sand_load, "inputmode=decimal")}${F("JEA, per dump (full truck) $", "dump_fee_jea", c.dump_fee_jea, "inputmode=decimal")}${F("Other sites, per 1,000 gallons $", "dump_fee_1000", c.dump_fee_1000, "inputmode=decimal")}</div>${sw("digest", "Monday renewals email to the office", "Only when something is close to expiring.")}</div><div class="errbox" role="alert"></div><button class="btn primary block" style="min-height:52px">Save</button></form>`);
    q("#cfg").addEventListener("submit", async (e) => { e.preventDefault(); const f = e.target, b = Object.fromEntries(new FormData(f)); f.querySelectorAll("[type=checkbox]").forEach((x) => { b[x.name] = x.checked; }); try { ME.cfg = (await api("/settings", { method: "PUT", body: b })).cfg; toast("Saved"); } catch (x) { q(".errbox").innerHTML = `<div class="err">${esc(x.message)}</div>`; } });
  }
  function showMore() {
    const p = ME.perms, L = [["#/inspections", "ATU inspections", "Reports from your techs, and what's in MARS"], ["#/atu", "ATU contracts", "Visits, renewals and the state report"], p.schedule && ["#/route", "Pump route", "Best order for the day, with dump runs"], p.billing && ["#/profit", "Job profit", "Estimate next to what it really cost"], p.billing && ["#/options", "Estimate options", "Good, better, best"], ["#/renewals", "Renewals", "Licenses, insurance, permits, training"], ["#/calls", "Phone messages", "From the automated line"], ME.user.role === "admin" && ["#/score", "Scoreboard", "Sales, cash and close rate"], ME.user.role === "admin" && ["#/settings", "Settings", "What's switched on, and your numbers"]].filter(Boolean);
    shell("more", `<h1>More</h1><div class="card">${L.map(([h, t, s]) => `<a class="row" href="${h}"><div><b>${t}</b><small>${s}</small></div><span aria-hidden="true">›</span></a>`).join("")}</div>${p.jobs_edit ? `<div class="btns"><button class="btn ghost" id="seed">Fill in from past jobs again</button></div><p class="mini" style="margin-top:8px">This also runs every morning. It never changes what someone typed in.</p>` : ""}`); act(q("#seed"), seedNow);
  }

  async function route() {
    const n = ++seq, h = location.hash || "#/"; let m;
    try {
      if ((m = h.match(/^#\/job\/(\d+)$/))) { const r = await api("/systems/for-job/" + m[1]); location.replace("#/tank/" + r.id); return; }
      if ((m = h.match(/^#\/inspect\/(job\/)?(\d+)$/))) { await showInspect(n, (m[1] ? "job=" : "system=") + m[2]); if (n === seq) scrollTo(0, 0); return; }
      if (h === "#/tanks/atu") { TF = "atu"; location.replace("#/tanks"); return; }
      if ((m = h.match(/^#\/tank\/(\d+)$/))) return await showTank(n, m[1]); if ((m = h.match(/^#\/profit\/(\d+)$/))) return await showProfitJob(n, m[1]);
      const R = { "#/tanks": showTanks, "#/reminders": showReminders, "#/atu": showAtu, "#/hauling": showHauling, "#/route": showRoute, "#/profit": showProfit, "#/options": showOptions, "#/renewals": showRenewals, "#/score": showScore, "#/calls": showCalls, "#/settings": showSettings, "#/more": showMore, "#/inspections": showInspections };
      await (R[h] || (ME.perms.jobs_all ? showHome : showTanks))(n); scrollTo(0, 0);
    } catch (e) { if (n === seq) shell("", `<h1>That didn't load</h1><p>${esc(e.message)}</p><div class="btns"><button class="btn primary" id="again">Try again</button></div>`), act(q("#again"), route); }
  }
  (async () => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/service/sw.js").catch(() => {});
    netBar(); try { ME = await kept("/home"); } catch (e) { $app.innerHTML = `<div class="pl"><h1>Tanks & service</h1><p>${esc(e.message)}</p><a class="btn primary" href="/portal/">Go to the portal</a></div>`; return; }
    addEventListener("hashchange", route); flush(); route();
  })();
})();
