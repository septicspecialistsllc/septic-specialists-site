/* Septic Specialists – Paralegal: notices, liens and small claims. Talks to /api/paralegal/* (worker/legal.js). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (s) => (s ? new Date(s.slice(0, 10) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  let ME = null, chat = [], chatJob = null, seq = 0;
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch("/api/paralegal" + path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let d = {}; try { d = await res.json(); } catch {}
    if (res.status === 401) { location.href = "/portal/"; throw new Error("Please log in."); }
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  function toast(m) { const t = document.createElement("div"); t.className = "toast"; t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), 3500); }
  const shell = (on, inner) => { $app.innerHTML = `<header class="top"><a class="home" href="/portal/" aria-label="Back to the portal">‹</a><div class="brand">Septic Specialists<small>Paralegal</small></div><div class="spacer"></div><div class="who">${esc(ME ? ME.user.name : "")}</div></header>
    <div class="pl">${inner}</div>
    <nav class="bot">${[["#/", "todo", "To do"], ["#/jobs", "jobs", "Jobs"], ["#/ask", "ask", "Ask"], ["#/settings", "settings", "Settings"]].map(([h, k, l]) => `<a href="${h}" class="${on === k ? "on" : ""}">${l}</a>`).join("")}</nav>`; };
  const spin = `<div class="loading"><div class="spin"></div></div>`;
  // Run a button's work once, with its error shown.
  const act = (el, fn) => el && el.addEventListener("click", async () => { if (el.disabled) return; el.disabled = true; try { await fn(); } catch (e) { toast(e.message); } finally { el.disabled = false; } });
  const q = (s) => $app.querySelector(s), qa = (s) => [...$app.querySelectorAll(s)];

  /* ---------- to do ---------- */
  const dueText = (i) => (i.days_left === null ? "" : i.days_left < 0 ? `${-i.days_left} day${i.days_left === -1 ? "" : "s"} past` : i.days_left === 0 ? "Today" : `${i.days_left} day${i.days_left === 1 ? "" : "s"} left`);
  async function showTodo(n) {
    shell("todo", spin);
    const d = await api("/board"); if (n !== seq) return;
    const sec = (title, list) => (list.length ? `<div class="card"><h3>${title}<span class="count">${list.length}</span></h3>${list.slice(0, 60).map((i) => `<a class="todo" href="#/job/${i.job_id}"><div class="r"><b>${esc(i.label)}</b><span class="when ${i.level}">${esc(dueText(i))}</span></div>
        <div>#${esc(i.job_no)} ${esc(i.customer || "No customer")}${i.balance > 0.5 ? ` · ${money(i.balance)} owed` : ""}</div><small>${esc(i.why)}${i.doc ? ` <b>${i.doc.status === "draft" ? "Draft made." : "Ready to print."}</b>` : ""}</small></a>`).join("")}${list.length > 60 ? `<p class="mini">And ${list.length - 60} more. Clear these first, or find a job under Jobs.</p>` : ""}</div>` : "");
    const f = (ks, l) => d.items.filter((i) => (!l || l.includes(i.level)) && ks.includes(i.key));
    const NOTICE = ["who", "noc", "nto"], LIEN = ["lien", "serve_lien", "lien_expires", "release"], MISSED = ["nto_missed", "lien_missed", "mail_back"];
    shell("todo", `<h1>Notices & liens</h1><p class="lead">${d.items.length ? "Most urgent first in each list." : "Nothing needs attention right now."}</p>
      ${ME.settings.signer ? "" : `<div class="warnbox">Before the first lien: add who signs for the company in <a href="#/settings">Settings</a>.</div>`}
      ${d.waiting.length ? `<div class="card"><h3>Waiting for approval<span class="count">${d.waiting.length}</span></h3>${d.waiting.slice(0, 40).map((w) => `<a class="todo" href="#/doc/${w.doc_id}"><div class="r"><b>${esc(w.label)}</b><span class="when">${money(w.amount)}</span></div><div>#${esc(w.job_no)} ${esc(w.customer || "")}</div></a>`).join("")}</div>` : ""}
      ${sec("Liens", f(LIEN))}${sec("Notices", f(NOTICE))}${sec("Demand letters", f(["demand"]))}${sec("Court", f(["court"]))}${sec("Problems", f(MISSED))}`);
  }

  /* ---------- jobs ---------- */
  function showJobs() {
    shell("jobs", `<h1>Jobs</h1><p class="lead">Work orders and completed jobs.</p><input class="i" id="s" type="search" placeholder="Job #, customer or address" aria-label="Search jobs"><div id="r" style="margin-top:12px"></div>`);
    let t, k = 0; const s = q("#s"), r = q("#r"); s.focus();
    s.addEventListener("input", () => { clearTimeout(t); t = setTimeout(async () => { const mine = ++k; if (!s.value.trim()) { r.innerHTML = ""; return; }
      try { const d = await api("/jobs?q=" + encodeURIComponent(s.value.trim())); if (mine !== k) return; r.innerHTML = d.jobs.length ? `<div class="card">${d.jobs.map((j) => `<a class="todo" href="#/job/${j.id}"><div class="r"><b>#${esc(j.job_no)} ${esc(j.customer || "No customer")}</b><span class="when">${j.balance > 0.5 ? money(j.balance) + " owed" : "Paid"}</span></div><small>${esc(j.site_address || "")} · ${esc(j.status)}</small></a>`).join("")}</div>` : `<div class="none">No jobs match.</div>`; } catch (e) { r.innerHTML = `<div class="err">${esc(e.message)}</div>`; } }, 250); });
  }

  /* ---------- one job ---------- */
  const F = [["owner", "Owner of record"], ["owner_address", "Owner's mailing address"], ["county", "County"], ["parcel_id", "Parcel ID"], ["legal", "Legal description", "area"], ["site_address", "Property address"], ["work", "What we did, in a sentence", "area"]];
  const F2 = [["debtor", "Who owes us (customer)"], ["debtor_address", "Their mailing address"], ["titleholder", "Fee simple titleholder, if not the owner"], ["lender", "Construction lender (name and address)"], ["surety", "Payment bond surety (name and address)"], ["noc_agent", "Owner's Florida agent for notices"], ["noc_copy", "Other person named to get notices"], ["contractor", "Contractor on the Notice of Commencement, if different"], ["contractor_address", "That contractor's address"], ["contractor_phone", "That contractor's phone"], ["notes", "Notes", "area"]];
  const GC = [["gc", "General contractor"], ["gc_address", "General contractor's address"]];
  const input = (v, [k, l, t]) => `<label class="f" for="f_${k}">${esc(l)}</label>${t === "area" ? `<textarea class="i" id="f_${k}" name="${k}">${esc(v[k])}</textarea>` : `<input class="i" id="f_${k}" name="${k}" value="${esc(v[k])}">`}`;
  const STATUS = { draft: "Needs approval", ready: "Ready to print" };
  function docList(d) {
    const by = d.job.hired_by, order = by === "owner" ? ["noc"] : by ? ["nto"] : [];
    if (d.job.balance > 0.5) order.push("demand", ...(d.job.routine ? [] : ["lien"]), "court");
    for (const x of d.docs) if (!order.includes(x.type)) order.push(x.type);
    if (d.docs.some((x) => x.type === "lien" && x.status === "done") && !order.includes("release")) order.push("release");
    return order.map((t) => { const x = d.docs.find((y) => y.type === t), T = ME.types[t], miss = d.missing[t];
      return `<div class="docrow"><div class="r"><b>${esc(T.label)}</b>${x ? `<span class="pill ${x.status === "done" ? "st-completed" : x.status === "ready" ? "st-quote" : "st-work-order"}">${x.status === "done" ? `${esc(T.done)} ${esc(day(x.done_on))}` : STATUS[x.status]}</span>` : ""}</div>
        ${!x && miss.length ? `<div class="need">Still needs: ${esc(miss.join("; "))}.</div>` : ""}
        <div class="btns">${x ? `<a class="btn small ${x.status === "done" ? "ghost" : "primary"}" href="#/doc/${x.id}">Open</a>` : ""}${!x || x.status !== "done" ? `<button class="btn small ${x ? "ghost" : "primary"}" data-make="${t}" ${miss.length ? "disabled" : ""}>${x ? "Prepare again" : "Prepare"}</button>` : ""}</div></div>`; }).join("") || `<div class="none">Say who hired us first.</div>`;
  }
  async function showJob(id, n) {
    shell("jobs", spin); const d = await api("/jobs/" + id); if (n !== seq) return; drawJob(d);
  }
  function drawJob(d) {
    const j = d.job, v = d.fields, by = j.hired_by, id = j.id;
    const diff = v.owner && j.customer && by !== "builder" && by !== "sub" && !v.owner.toUpperCase().split(/[^A-Z]+/).some((w) => w.length > 2 && j.customer.toUpperCase().includes(w));
    shell("jobs", `<h1>#${esc(j.job_no)} ${esc(j.customer || "No customer")}</h1><p class="lead">${esc(j.site_address || "No address")} · <a href="/crm/#/job/${id}">Open in CRM</a></p>
      ${d.steps.length ? `<div class="card"><h3>Next</h3>${d.steps.map((s) => `<div class="todo"><div class="r"><b>${esc(s.label)}</b><span class="when ${s.level}">${s.due ? "by " + esc(day(s.due)) : ""}</span></div><small>${esc(s.why)}</small></div>`).join("")}</div>` : ""}
      <div class="card"><h3>Who hired us?</h3><div class="pick3">${[["owner", "The property owner", "Notice of Commencement"], ["builder", "A builder (general contractor)", "Notice to Owner"], ["sub", "Another subcontractor", "Notice to Owner, with a copy to the general contractor"]].map(([k, l, s]) => `<button data-hired="${k}" aria-pressed="${by === k}">${l}<small>${s}${!by && j.hired_guess === k ? " · same as this customer's last job" : ""}</small></button>`).join("")}</div>
        ${diff ? `<div class="warnbox">The county lists the owner as <b>${esc(v.owner)}</b>, not ${esc(j.customer)}. Make sure you know which one hired us.</div>` : ""}</div>
      <div class="card"><h3>Money and dates</h3><div class="money"><div><b>${money(j.total)}</b>Total</div><div><b>${money(j.paid)}</b>Paid</div><div><b>${money(j.balance)}</b>Owed</div></div>
        <form id="dates"><div class="g2"><div><label class="f" for="fd">First day of work</label><input class="i" type="date" id="fd" name="first_day" max="${today()}" value="${esc(j.first_day || "")}"></div><div><label class="f" for="ld">Last day of work</label><input class="i" type="date" id="ld" name="last_day" max="${today()}" value="${esc(j.last_day || "")}"></div></div>
        <p class="mini" style="margin-top:8px">${j.first_set && j.last_set ? "Set by the office." : "Taken from the job's visits. Check them: every deadline counts from these."} Warranty trips don't count as the last day.${by && by !== "owner" && d.nto_by ? ` Notice to Owner by <b>${esc(day(d.nto_by))}</b>.` : ""}${!j.routine && d.lien_by && j.balance > 0.5 ? ` Lien by <b>${esc(day(d.lien_by))}</b>.` : ""}</p>
        <div class="btns"><button class="btn small ghost" type="submit">Save dates</button></div></form></div>
      <div class="card"><h3>Paperwork</h3>${docList(d)}</div>
      <div class="card"><h3>Details for the forms<button class="btn small ghost act" id="look">Look up in county records</button></h3><form id="det">${F.slice(0, 5).map((x) => input(v, x)).join("")}
        <div class="warnbox">County records often shorten the legal description. Compare it with the deed before a lien or Notice of Commencement.</div>
        ${F.slice(5).map((x) => input(v, x)).join("")}${by === "builder" || by === "sub" ? GC.map((x) => input(v, x)).join("") : ""}
        <details style="margin-top:14px"><summary style="cursor:pointer;font-weight:700;padding:8px 0">More: billing, lender, bond, notes</summary>${F2.map((x) => input(v, x)).join("")}</details>
        <div class="btns"><button class="btn primary" type="submit">Save details</button></div></form></div>
      <div class="card"><h3>Ask about this job</h3><p class="mini" style="margin-bottom:10px">The paralegal agent can check this job, fill in what's missing and prepare the paperwork.</p><button class="btn dark" id="askj">Ask the paralegal</button></div>
      <div class="btns"><button class="btn small ghost" id="rt">${j.routine ? "Turn on notices and liens for this job" : "No notice or lien on this job"}</button><button class="btn small ghost" id="cl">${j.closed ? "Reopen reminders" : "Stop reminders for this job"}</button></div>`);
    const put = async (body, msg) => { const y = scrollY; drawJob(await api("/jobs/" + id, { method: "PUT", body })); scrollTo(0, y); if (msg) toast(msg); };
    qa("[data-hired]").forEach((b) => act(b, () => put({ hired_by: b.dataset.hired })));
    const form = (sel, fn) => q(sel).addEventListener("submit", async (e) => { e.preventDefault(); const b = e.target.querySelector("[type=submit]"); b.disabled = true; try { await fn(new FormData(e.target)); } catch (x) { toast(x.message); b.disabled = false; } });
    form("#dates", (fd) => { const b = {}; for (const [k, was] of [["first_day", j.first_day], ["last_day", j.last_day]]) if (fd.get(k) !== (was || "")) b[k] = fd.get(k); if (!Object.keys(b).length) { b.first_day = j.first_day; b.last_day = j.last_day; } return put(b, "Dates saved"); });
    form("#det", (fd) => { const b = {}; for (const [k, x] of fd) if (x.replace(/\r\n/g, "\n") !== String(v[k] || "")) b[k] = x; return put(b, "Details saved"); });
    act(q("#look"), async () => { const r = await api(`/jobs/${id}/property`, { method: "POST" }); drawJob(r); const kept = r.found.kept_what_was_saved_for; toast(kept.length ? `County records differ from what you saved for: ${kept.map((k) => (F.find((x) => x[0] === k) || [k, k])[1].toLowerCase()).join(", ")}. Yours was kept.` : `Found: ${r.found.owner || r.found.matched || "property"}`); });
    qa("[data-make]").forEach((b) => act(b, async () => { const r = await api(`/jobs/${id}/docs`, { method: "POST", body: { type: b.dataset.make } }); location.hash = "#/doc/" + r.id; }));
    act(q("#rt"), () => put({ no_lien: !j.routine }, "Saved")); act(q("#cl"), () => put({ closed: !j.closed }, "Saved"));
    act(q("#askj"), async () => { if (!chatJob || chatJob.id !== id) { chat = []; chatJob = { id, job_no: j.job_no }; } location.hash = "#/ask"; });
  }

  /* ---------- one document ---------- */
  const SF = `<a href="https://simplifile.com" target="_blank" rel="noopener">Simplifile</a>`;
  const HOWTO = {
    noc: (d) => [`Print it. The <b>owner</b> signs in front of a notary. Nobody can sign for them.`, `Scan it and record it in ${SF}: <b>${esc(d.county)} County</b>, document type <b>Notice of Commencement</b>.`, `Do this before work starts. Post a certified copy at the job site.`, `Enter the recording number below.`],
    nto: () => [`Print it and sign it.`, `Buy and print a certified mail label below for the owner and everyone under "Copies to". Hand the envelopes over at the post office counter and get a stamped receipt.`, `This one isn't recorded, so it doesn't go in Simplifile.`, `Enter the mailing date and tracking number below.`],
    demand: () => [`Print it and sign it.`, `Buy and print the certified mail label below, and email a copy to the customer from the job in the CRM.`, `Enter the date below. If it's still unpaid after 10 days, the next step shows up in To do.`],
    lien: (d) => [`Check the legal description against the deed, and the amount against the invoice.`, `Print it. The person named on it signs in front of a <b>notary</b>.`, `Scan it and record it in ${SF}: <b>${esc(d.county)} County</b>, document type <b>Claim of Lien</b>.`, `Enter the recording number below.`, `Then send the owner a copy by certified mail within <b>15 days</b>.`],
    release: (d) => [`Print it and sign it in front of a notary.`, `Record it in ${SF}: <b>${esc(d.county)} County</b>, document type <b>Release of Lien</b>.`, `Send the owner a copy and enter the recording number below.`],
    court: (d) => (d.small ? [`Print it and sign it. Compare it with the clerk's own small claims form for ${esc(d.county)} County and use theirs if they ask for it.`, `Attach the signed estimate, the invoice, photos and the demand letter.`, `File it at <a href="https://www.myflcourtaccess.com" target="_blank" rel="noopener">myflcourtaccess.com</a>, by mail or at the clerk's office. You'll pay the filing fee, a summons fee and the sheriff's service fee.`, `Enter the case number below.`] : [`This is a summary for your attorney, not a court form. Over $8,000 the company generally needs one.`, `Send it with the signed estimate, the invoice, photos, notices and the demand letter.`, `Enter the date you sent it below.`]),
  };
  async function showDoc(id, n) {
    shell("jobs", spin); const { doc: d } = await api("/docs/" + id); if (n !== seq) return;
    const T = ME.types[d.type], refL = d.type === "court" ? "Case number" : ["nto", "demand"].includes(d.type) ? "Tracking number" : "Recording number (instrument, or book and page)";
    const hows = d.type === "court" ? ["E-filing portal", "At the clerk's office", "By mail", "Sent to the attorney"] : ["nto", "demand"].includes(d.type) ? ["certified mail", "hand delivery", "overnight delivery"] : ["Simplifile", "At the clerk's office", "By mail"];
    const mark = (fid, how, withRef, label) => `<form id="${fid}"><div class="g2"><div><label class="f" for="${fid}d">Date</label><input class="i" type="date" id="${fid}d" name="date" max="${today()}" value="${today()}" required></div><div><label class="f" for="${fid}h">How</label><select class="i" id="${fid}h" name="how">${how.map((h) => `<option>${h}</option>`).join("")}</select></div></div>${withRef ? `<label class="f" for="${fid}r">${refL}</label><input class="i" id="${fid}r" name="ref">` : ""}<div class="btns"><button class="btn primary" type="submit">${label}</button></div></form>`;
    shell("jobs", `<h1>${esc(d.type === "court" && !d.small ? "Attorney summary" : d.label)}</h1><p class="lead"><a href="#/job/${d.job_id}">Job #${esc(d.job_no)}</a> · ${esc(d.customer || "")}</p>
      <div class="card"><div class="docrow" style="padding-top:0"><div class="r"><b>${d.status === "done" ? `${esc(T.done)} ${esc(day(d.done_on))}` : STATUS[d.status]}</b><span class="when">${money(d.amount)} owed when prepared</span></div>
        <div class="need">Prepared by ${esc(d.created_by || "")}${d.approved_by ? ` · approved by ${esc(d.approved_by)}` : ""}${d.done_how ? ` · ${esc(d.done_how)}` : ""}${d.ref ? ` · ${esc(d.ref)}` : ""}</div>
        <div class="btns"><a class="btn ${d.status === "draft" ? "dark" : "primary"}" href="/api/paralegal/docs/${id}/pdf" target="_blank" rel="noopener">${d.status === "draft" ? "Read the draft" : "Open PDF to print"}</a></div></div></div>
      ${d.status === "draft" ? `<div class="card"><h3>Approval</h3>${ME.admin ? `<p>Read the draft first. Check the names, dates and the ${money(d.amount)}.${d.type === "lien" ? " A lien for more than you're owed can be thrown out and cost you money." : ""}</p><div class="btns"><button class="btn primary" id="ap">Approve</button></div>` : `<p>Heath or Lucy has to approve this before it can go out.</p>`}</div>` : ""}
      ${d.status === "ready" ? `<div class="card" id="todo1"><h3>What to do</h3><ol class="steps">${HOWTO[d.type](d).map((s) => `<li>${s}</li>`).join("")}</ol></div><div class="card"><h3>Mark it ${esc(T.done.toLowerCase())}</h3>${mark("dn", hows, true, `Mark ${T.done.toLowerCase()}`)}</div>` : ""}
      <div id="mail"></div>
      ${d.type === "lien" && d.status === "done" ? `<div class="card"><h3>Copy to the owner</h3>${d.served_on ? `<p>Sent ${esc(day(d.served_on))}${d.served_how ? " by " + esc(d.served_how) : ""}.</p>` : `<p>Send the recorded lien to the owner by certified mail within 15 days of recording.</p>${mark("sv", ["certified mail", "hand delivery", "overnight delivery"], false, "Mark sent to the owner")}`}</div>` : ""}
      ${d.status !== "done" || ME.admin ? `<div class="btns"><button class="btn small danger" id="vd">${d.status === "done" ? "Undo: this wasn't " + esc(T.done.toLowerCase()) : "Throw this away"}</button></div>` : ""}`);
    const again = () => showDoc(id, seq);
    if (d.status === "done" || (d.status === "ready" && !["lien", "release"].includes(d.type))) mailCard(id, d, n);
    act(q("#ap"), async () => { await api(`/docs/${id}/approve`, { method: "POST" }); toast("Approved"); again(); });
    for (const [f, p] of [["#dn", "done"], ["#sv", "served"]]) if (q(f)) q(f).addEventListener("submit", async (e) => { e.preventDefault(); const b = e.target.querySelector("[type=submit]"); b.disabled = true; try { await api(`/docs/${id}/${p}`, { method: "POST", body: Object.fromEntries(new FormData(e.target)) }); toast("Saved on the job"); again(); } catch (x) { toast(x.message); b.disabled = false; } });
    const vd = q("#vd"); if (vd) { let sure = false; act(vd, async () => { if (!sure) { sure = true; vd.textContent = "Tap again to confirm"; return; } await api(`/docs/${id}/void`, { method: "POST" }); location.hash = "#/job/" + d.job_id; }); }
  }

  /* ---------- certified mail (Stamps.com) ---------- */
  const A = [["name", "Name"], ["line1", "Street"], ["line2", "Apt, suite or c/o"], ["city", "City"], ["state", "State"], ["zip", "ZIP"]];
  async function mailCard(id, d, n) {
    const box = q("#mail"); if (!box) return; let r;
    try { r = await api(`/docs/${id}/mail`); } catch (e) { return; }
    if (n !== seq || !r.recipients.length || !box.isConnected) return;
    if (d.status === "ready") q("#todo1").after(box);
    const live = (s) => r.mail.filter((m) => m.slot === s && !["void", "resent"].includes(m.status)).pop(), st = r.stamps;
    const state = (m) => m.status === "practice" ? "Practice label. Don't mail it." : m.status === "buying" ? "No answer from Stamps.com yet" : m.track_state === "delivered" ? `Delivered${m.delivered_on ? " " + day(m.delivered_on) : ""}${m.signed_by ? ", signed by " + m.signed_by : ""}` : m.track_status || "Label bought";
    box.innerHTML = `<div class="card"><h3>Certified mail</h3>${!st.connected ? `<div class="warnbox">Stamps.com isn't connected yet. ${ME.admin ? `<a href="#/settings">Connect it in Settings</a>` : "An admin can connect it in Settings"}. For now, buy the postage on Stamps.com with these addresses and type in the tracking number.</div>` : st.practice ? `<div class="warnbox">Practice mode: labels are free samples to test the printer. ${ME.admin ? `Turn it off in <a href="#/settings">Settings</a>` : "An admin can turn it off in Settings"} to buy real postage.</div>` : ""}
      ${r.recipients.map((p) => { const m = live(p.slot); return `<div class="docrow"><b>${esc(m ? m.to_name : p.name)}</b> <span class="mini">${esc(p.role)}</span><div class="need">${esc(m ? m.to_address : [p.line1, p.line2, p.city, `${p.state} ${p.zip}`].filter((x) => x && x.trim()).join(", "))}</div>
        ${m ? `<div class="need">${m.tracking ? `<a href="https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(m.tracking)}" target="_blank" rel="noopener">${esc(m.tracking)}</a> · ` : ""}<b>${esc(state(m))}</b>${m.cost != null && m.status === "bought" ? ` · ${money(m.cost)}` : ""}</div>` : ""}
        <div class="btns">${m && m.has_label && m.status !== "buying" ? `<a class="btn small primary" href="/api/paralegal/mail/${m.id}/label" target="_blank" rel="noopener">Print label</a>` : ""}${m && m.status === "buying" ? `<button class="btn small primary" data-retry="${p.slot}">Try again</button><button class="btn small ghost" data-mvoid="${m.id}">Clear</button>` : ""}${m && m.status === "bought" && !m.track_state ? `<button class="btn small ghost" data-mvoid="${m.id}">Void label</button>` : ""}${st.connected && (!m || m.status === "practice" || m.track_state === "returned") ? `<button class="btn small ${m ? "ghost" : "primary"}" data-post="${p.slot}">${m && m.track_state === "returned" ? "Send again" : st.practice ? "Make a practice label" : "Get certified postage"}</button>` : ""}</div><div data-form="${p.slot}"></div></div>`; }).join("")}
      ${r.mail.some((m) => m.status === "bought") ? `<div class="btns"><button class="btn small ghost" id="trk">Check delivery</button></div>` : ""}</div>`;
    const again = () => mailCard(id, d, n), on = (s, fn) => box.querySelectorAll(s).forEach((b) => act(b, () => fn(b)));
    // Fill in the tracking numbers where it's marked served or sent.
    const ref = q("#dnr"), nums = r.mail.filter((m) => m.status === "bought" && m.tracking).map((m) => m.tracking).join(", "); if (ref && nums && !ref.value && ["nto", "demand"].includes(d.type)) ref.value = nums;
    on("#trk", async () => { await api(`/docs/${id}/mail/track`, { method: "POST" }); toast("Updated"); again(); });
    on("[data-retry]", async (b) => { try { await api(`/docs/${id}/mail/buy`, { method: "POST", body: { slot: b.dataset.retry } }); toast("Label ready"); } finally { again(); } });
    box.querySelectorAll("[data-mvoid]").forEach((b) => { let sure = false; act(b, async () => { if (!sure) { sure = true; b.textContent = "Tap again to confirm"; return; } await api(`/mail/${b.dataset.mvoid}/void`, { method: "POST" }); toast("Done"); again(); }); });
    box.querySelectorAll("[data-post]").forEach((b) => b.addEventListener("click", () => postForm(id, r.recipients.find((x) => x.slot === b.dataset.post), st, box, again)));
  }
  function postForm(id, p, st, box, again) {
    const w = box.querySelector(`[data-form="${p.slot}"]`);
    w.innerHTML = `<form>${A.map(([k, l]) => `<label class="f" for="m_${p.slot}${k}">${l}</label><input class="i" id="m_${p.slot}${k}" name="${k}" value="${esc(p[k])}">`).join("")}
      <div class="g2"><div><label class="f" for="m_${p.slot}w">Weight (ounces)</label><input class="i" id="m_${p.slot}w" name="weight" type="number" inputmode="numeric" min="1" max="13" value="2"></div><div><label class="f" for="m_${p.slot}r">Proof of delivery</label><select class="i" id="m_${p.slot}r" name="receipt"><option value="electronic">Electronic signature</option><option value="card">Green card</option></select></div></div>
      <p class="mini">Use a large flat envelope (9 x 12). The label prints 4 x 6. A green card also needs USPS Form 3811 on the envelope.</p>
      <div data-q></div><div class="btns"><button class="btn small primary" type="submit">Check address and price</button></div></form>`;
    const f = w.querySelector("form"), out = f.querySelector("[data-q]"), data = () => Object.fromEntries(new FormData(f)); let k = 0;
    f.addEventListener("input", () => { k++; out.innerHTML = ""; });
    f.addEventListener("submit", async (e) => { e.preventDefault(); const b = f.querySelector("[type=submit]"), mine = ++k; b.disabled = true;
      try { const x = await api(`/docs/${id}/mail/quote`, { method: "POST", body: data() }); if (mine !== k) return;
        out.innerHTML = `${x.suggested ? `<div class="warnbox">USPS has it as <b>${esc([x.suggested.line1, x.suggested.line2, x.suggested.city, x.suggested.state + " " + x.suggested.zip].filter(Boolean).join(", "))}</b>. <button type="button" class="linkbtn" data-use>Use that</button></div>` : ""}${x.address_check ? `<p class="mini" style="margin-top:10px">Address check: ${esc(x.address_check)}</p>` : ""}
          <div class="money"><div><b>${money(x.cost)}</b>Certified postage</div>${x.balance != null ? `<div><b>${money(x.balance)}</b>Stamps.com balance</div>` : ""}</div>${!st.practice && x.balance != null && x.balance < x.cost ? `<div class="warnbox">There isn't enough in your Stamps.com balance. Add money at Stamps.com first.</div>` : `<div class="btns"><button type="button" class="btn dark" data-buy>${st.practice ? "Make the free practice label" : `Buy for ${money(x.cost)}`}</button></div>`}`;
        const u = out.querySelector("[data-use]"); if (u) u.addEventListener("click", () => { for (const [n2, v] of Object.entries(x.suggested)) f.elements[n2].value = v; k++; f.requestSubmit(b.disabled ? undefined : b); });
        act(out.querySelector("[data-buy]"), async () => { try { await api(`/docs/${id}/mail/buy`, { method: "POST", body: { ...data(), slot: p.slot, quoted: x.cost } }); toast("Label ready to print"); again(); } catch (err) { if (/didn't answer/.test(err.message)) again(); throw err; } });
      } catch (err) { toast(err.message); } finally { b.disabled = false; } });
    f.elements.name.focus({ preventScroll: true }); w.scrollIntoView({ block: "nearest" });
  }

  /* ---------- ask the paralegal ---------- */
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((#\/[\w\-/]+)\)/g, '<a href="$2">$1</a>').replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  function md(text) {
    let h = "", open = ""; const shut = () => { if (open) h += `</${open}>`; open = ""; };
    for (const raw of String(text).split("\n")) { const l = raw.trim(), b = l.match(/^[-*•]\s+(.*)$/), o = l.match(/^\d+[.)]\s+(.*)$/), k = b ? "ul" : o ? "ol" : "";
      if (k) { if (open !== k) { shut(); h += `<${k}>`; open = k; } h += `<li>${inline((b || o)[1])}</li>`; } else if (l) { shut(); h += `<p>${inline(l.replace(/^#+\s*/, ""))}</p>`; } }
    shut(); return h;
  }
  let busy = false;
  function showAsk() {
    const starts = chatJob ? ["What does this job need next?", "Look up the owner and legal description", "Prepare the next document"] : ["What's due this week?", "Which jobs are close to the lien deadline?", "Prepare the notices that are ready to go", "How do I record a lien in Simplifile?"];
    shell("ask", `<h1>Ask the paralegal</h1><p class="lead">${chatJob ? `About job <a href="#/job/${chatJob.id}">#${esc(chatJob.job_no)}</a> · <button class="linkbtn" id="nj">Ask about something else</button>` : "It checks your jobs, fills in the forms and walks you through filing."}</p>
      ${ME.agent ? "" : `<div class="err">The agent isn't connected yet (ANTHROPIC_API_KEY).</div>`}
      <div class="log" aria-live="polite">${chat.map((m) => (m.role === "user" ? `<div class="m u">${esc(m.content)}</div>` : `<div class="m a">${md(m.content)}${(m.docs || []).map((d) => `<div class="btns"><a class="btn small primary" href="#/doc/${d.id}">Open ${esc(d.label)}, #${esc(d.job_no)}</a></div>`).join("")}</div>`)).join("")}${busy ? `<div class="m a">Working on it…</div>` : ""}</div>
      ${chat.length ? "" : `<div class="starts">${starts.map((s) => `<button data-s="${esc(s)}">${esc(s)}</button>`).join("")}</div>`}
      <form class="say" id="say"><textarea class="i" name="t" rows="2" maxlength="6000" placeholder="Ask about a job, a deadline or a form" aria-label="Your question"></textarea><button class="btn primary" type="submit" ${busy ? "disabled" : ""}>Send</button></form>
      <p class="mini" style="margin-top:10px">Not a lawyer. It prepares paperwork; people approve, sign and file it.</p>`);
    qa("[data-s]").forEach((b) => b.addEventListener("click", () => send(b.dataset.s)));
    if (q("#nj")) q("#nj").addEventListener("click", () => { chat = []; chatJob = null; showAsk(); });
    q("#say").addEventListener("submit", (e) => { e.preventDefault(); send(e.target.t.value.trim()); });
    if (chat.length) { const l = q(".log").lastElementChild; if (l) l.scrollIntoView({ block: "start", behavior: "auto" }); scrollBy(0, -80); }
  }
  async function send(t) {
    if (!t || busy) return; busy = true; const mine = chat; mine.push({ role: "user", content: t }); showAsk();
    let r; try { r = await api("/agent", { method: "POST", body: { messages: mine.map(({ role, content }) => ({ role, content })), job_no: chatJob && chatJob.job_no } }); mine.push({ role: "assistant", content: r.reply, docs: r.docs }); }
    catch (e) { mine.pop(); toast(e.message); }
    busy = false; if (location.hash === "#/ask") { showAsk(); if (!r) q("#say").t.value = t; }
  }

  /* ---------- settings ---------- */
  function showSettings() {
    const s = ME.settings, dis = ME.admin ? "" : "disabled", f = (k, l, h) => `<label class="f" for="s_${k}">${l}</label><input class="i" id="s_${k}" name="${k}" value="${esc(s[k])}" ${dis}>${h ? `<p class="mini">${h}</p>` : ""}`;
    const c = (k, l) => `<label style="display:flex;gap:10px;align-items:center;min-height:48px;font-weight:600"><input type="checkbox" name="${k}" ${s[k] ? "checked" : ""} ${dis} style="width:22px;height:22px;flex:none">${l}</label>`;
    shell("settings", `<h1>Settings</h1><p class="lead">${ME.admin ? "What goes on every form." : "Only an admin can change these."}</p><form id="st">
      <div class="card"><h3>Our company on the forms</h3>${f("lienor", "Company claiming the lien", "The company your customer's contract is with. Ask the attorney if the license is under another company.")}${f("lienor_address", "Address")}${f("lienor_phone", "Phone")}${f("lienor_email", "Email")}${f("signer", "Who signs", "Printed on liens, notices and letters.")}${f("signer_title", "Their title")}</div>
      <div class="card"><h3>Contractor on Notices of Commencement</h3><p class="mini">Leave blank to use the company above.</p>${f("contractor", "Contractor")}${f("contractor_address", "Address")}${f("contractor_phone", "Phone")}${f("license", "License number (for your records)")}</div>
      <div class="card">${c("email_on", "Email the office the deadlines on weekday mornings")}${c("reviewed", "Our attorney has reviewed the forms")}</div>
      ${ME.admin ? `<button class="btn primary block" type="submit">Save</button>` : ""}</form>
      <div class="card" style="margin-top:14px"><h3>Certified mail (Stamps.com)</h3>${(() => { const t = ME.stamps; if (!ME.admin) return `<p>${t.connected ? "Connected." : "Not connected yet."}</p>`;
        if (!t.keys) return `<p>Not connected yet. It needs a free developer key from Stamps.com, one time:</p><ol class="steps"><li>Sign up at <a href="https://developer.stamps.com" target="_blank" rel="noopener">developer.stamps.com</a> and ask for REST API (SERA) production access for your own account.</li><li>Give them this redirect address:<br><b style="overflow-wrap:anywhere">${esc(t.redirect)}</b></li><li>In Cloudflare, add the two values they give you as secrets named <b>STAMPS_CLIENT_ID</b> and <b>STAMPS_CLIENT_SECRET</b>.</li><li>Come back here and tap Connect.</li></ol>`;
        if (!t.connected) return `<p>The keys are in. Sign in with your Stamps.com account to finish.</p><div class="btns"><a class="btn primary" href="/api/paralegal/stamps/connect">Connect Stamps.com</a></div>`;
        return `<p>Connected${t.by ? " by " + esc(t.by) : ""}. ${t.practice ? "<b>Practice mode is on.</b> Labels are free samples that can't be mailed. Print one, check it, then turn practice mode off." : "Labels use real postage from your balance."}</p><div class="btns"><button class="btn small ${t.practice ? "primary" : "ghost"}" id="prac">${t.practice ? "Turn off practice mode" : "Go back to practice mode"}</button><button class="btn small ghost" id="disc">Disconnect</button></div>`; })()}</div>`);
    const put = async (body) => { ME.stamps = (await api("/stamps", { method: "PUT", body })).stamps; showSettings(); };
    act(q("#prac"), () => put({ practice: !ME.stamps.practice })); act(q("#disc"), () => put({ disconnect: true }));
    q("#st").addEventListener("submit", async (e) => { e.preventDefault(); const b = Object.fromEntries(new FormData(e.target)); for (const k of ["email_on", "reviewed"]) b[k] = e.target[k].checked; try { ME.settings = (await api("/settings", { method: "PUT", body: b })).settings; toast("Saved"); } catch (x) { toast(x.message); } });
  }

  async function route() {
    const n = ++seq, h = location.hash.replace(/^#/, "").split("?")[0] || "/", msg = new URLSearchParams(location.hash.split("?")[1] || "").get("stamps"); let m; scrollTo(0, 0);
    try {
      if (!ME) ME = await api("/me");
      if (msg) { history.replaceState(null, "", "#/settings"); toast(msg === "Connected" ? "Stamps.com is connected" : msg); }
      if ((m = h.match(/^\/job\/(\d+)$/))) return await showJob(+m[1], n);
      if ((m = h.match(/^\/doc\/(\d+)$/))) return await showDoc(+m[1], n);
      if (h === "/jobs") return showJobs(); if (h === "/ask") return showAsk(); if (h === "/settings") return showSettings();
      await showTodo(n);
    } catch (e) { if (n === seq) shell("", `<div class="err">${esc(e.message)}</div><p style="margin-top:12px"><a href="/portal/">Back to the portal</a></p>`); }
  }
  addEventListener("hashchange", route); route();
})();
