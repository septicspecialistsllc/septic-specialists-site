// Agents: the office's AI team. Office Admin leads the others.
// Screens for /api/crm/agents (worker/agents.js). Approving runs the change through the normal CRM routes.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const IC = {
    phone: svg('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2z"/>'),
    book: svg('<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/>'),
    truck: svg('<path d="M2 6h12v10H2zM14 10h4l4 3v3h-8z"/><circle cx="7" cy="18" r="2"/><circle cx="17.5" cy="18" r="2"/>'),
    chat: svg('<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>'),
    folder: svg('<path d="M3 6h6l2 2h10v11H3z"/><path d="M8 13h8"/>'),
    megaphone: svg('<path d="M4 10v4h4l8 5V5l-8 5zM19.5 9a4 4 0 0 1 0 6M8 14l1.5 6h2.5l-1-5"/>'),
    chart: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  };
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const t12 = (t) => { const [h, m] = t.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  const daysText = (d) => (d.join() === "1,2,3,4,5" ? "Weekdays" : d.length === 7 ? "Every day" : d.map((x) => DAYS[x]).join(", "));
  const schedule = (a) => `${daysText(a.days)} at ${a.times.map(t12).join(" and ")}`;
  const ago = (t) => { const d = new Date(String(t).replace(" ", "T") + "Z"); if (isNaN(d)) return ""; const m = Math.round((Date.now() - d) / 60000); return m < 2 ? "just now" : m < 60 ? `${m} min ago` : d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[([^\]]+)\]\((#\/[\w\-/?=&.%]+)\)/g, '<a href="$2">$1</a>');
  function md(text) {
    let html = "", open = false;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.trim(), b = line.match(/^[-*•]\s+(.*)$/);
      if (b) { if (!open) { html += "<ul>"; open = true; } html += `<li>${inline(b[1])}</li>`; }
      else { if (open) { html += "</ul>"; open = false; } if (line) html += `<p>${inline(line.replace(/^#+\s*/, ""))}</p>`; }
    }
    return html + (open ? "</ul>" : "");
  }
  const VERB = { send_text: "Send text", send_email: "Send email", send_reminder: "Send reminder", book_visit: "Book it", change_visit: "Change booking", draft_post: "Mark as posted" };
  const DID = { task: "Added task", note: "Added note", closed: "Closed task", withdrew: "Withdrew", rerun: "Re-ran" };

  function actionCard(a, showAgent) {
    const live = a.status === "pending" || a.status === "failed";
    return `<div class="ag-act ${esc(a.status)}" data-act="${a.id}">
      ${showAgent ? `<small class="ag-from">${esc(showAgent)}</small>` : ""}<b>${esc(a.title)}</b>
      ${a.detail ? `<div class="ag-det">${esc(a.detail)}</div>` : ""}
      ${a.message ? (live ? `<label class="f" for="agm${a.id}">Message (you can edit it)</label><textarea class="i" id="agm${a.id}" data-msg rows="6">${esc(a.message)}</textarea>` : `<div class="ag-det">${esc(a.message)}</div>`) : ""}
      ${a.reason ? `<div class="ag-why">Why: ${esc(a.reason)}</div>` : ""}
      ${a.job_id ? `<a class="ag-open" href="#/job/${a.job_id}">Open the job</a>` : a.customer_id ? `<a class="ag-open" href="#/customer/${a.customer_id}">Open the customer</a>` : ""}
      ${a.status === "failed" ? `<div class="err">${esc(a.note || "That didn't work.")}</div>` : ""}
      ${live ? `<div class="ag-btns">${a.tool === "draft_post" ? `<button type="button" class="btn small primary" data-copy>Copy post</button>` : ""}<button type="button" class="btn small ${a.tool === "draft_post" ? "ghost" : "primary"}" data-yes>${a.status === "failed" ? "Try again" : VERB[a.tool] || "Approve"}</button><button type="button" class="btn small ghost" data-no>Dismiss</button></div>`
        : a.status === "working" ? `<div class="mini">Working…</div>` : `<div class="mini">${a.status === "done" ? (a.tool === "draft_post" ? "✓ Posted" : "✓ Done") : "Dismissed"} by ${esc(a.decided_by || "someone")} · ${esc(ago(a.decided_at))}${a.status === "dismissed" && a.note ? `<br>${esc(a.note)}` : ""}</div>`}</div>`;
  }
  function wireActions(root, api, toast, after) {
    root.querySelectorAll("[data-act]").forEach((el) => {
      const id = el.dataset.act, yes = el.querySelector("[data-yes]"), no = el.querySelector("[data-no]");
      if (!yes) return;
      const cp = el.querySelector("[data-copy]");
      if (cp) cp.addEventListener("click", async () => { try { await navigator.clipboard.writeText(el.querySelector("[data-msg]").value); toast("Copied. Paste it into your post."); } catch (e) { el.querySelector("[data-msg]").select(); toast("Press and hold to copy."); } });
      const lock = (on) => { yes.disabled = no.disabled = on; };
      no.addEventListener("click", async () => { lock(true); try { await api(`/agents/actions/${id}/dismiss`, { method: "POST" }); toast("Dismissed"); } catch (e) { toast(e.message, 5000); } after(); });
      yes.addEventListener("click", async () => {
        const box = el.querySelector("[data-msg]");
        if (box && !box.value.trim()) return toast("Write a message first.");
        lock(true); yes.textContent = "Working…";
        let step;
        try { step = await api(`/agents/actions/${id}/start`, { method: "POST" }); } catch (e) { toast(e.message, 6000); return after(); }
        let ok = true, note = "";
        if (step.path) try { await api(step.path, { method: step.method, body: box ? { ...step.body, body: box.value.trim() } : step.body }); } catch (e) { ok = false; note = e.message; }
        try { await api(`/agents/actions/${id}/finish`, { method: "POST", body: { ok, note } }); } catch (e) {}
        toast(ok ? "Done" : note, ok ? 2600 : 6000); after();
      });
    });
  }

  async function showList({ app, shell, api, toast }) {
    const d = await api("/agents"), nameOf = (k) => (d.agents.find((a) => a.key === k) || {}).name;
    const draw = () => {
      app.innerHTML = shell("more", `<a class="back" href="#/more">‹ More</a><div class="pagehead"><h1>Agents</h1></div>
        ${d.ready ? "" : `<div class="err" style="margin-bottom:12px">The agents need the ANTHROPIC_API_KEY secret in Cloudflare.</div>`}
        ${d.waiting.length ? `<div class="card"><h3>Needs your OK<span class="count">${d.waiting.length}</span></h3><div class="ag-acts">${d.waiting.slice(0, 5).map((a) => actionCard(a, nameOf(a.agent))).join("")}</div>
          ${d.waiting.length > 5 ? `<p class="mini" style="margin-top:10px">Showing the newest 5. Open an agent to see the rest.</p>` : ""}</div>` : ""}
        <div class="ag-grid">${[...d.agents].sort((a, b) => b.lead - a.lead).map((a) => `<a class="ag-card${a.lead ? " lead" : ""}" href="#/agents/${a.key}"><span class="ag-ic">${IC[a.icon]}</span>
          <span class="ag-main"><span class="ag-top"><b>${esc(a.name)}</b><span class="pill ${a.on ? "st-completed" : "ag-off"}">${a.on ? "On" : "Off"}</span></span>
            <span class="ag-line">${esc(a.last && a.last.status === "ok" ? a.last.headline : a.blurb)}</span>
            <small>${a.last && /running|queued/.test(a.last.status) ? "Working now…" : a.last && a.last.status === "failed" ? "Last run didn't finish" : a.last ? esc(ago(a.last.finished_at)) : a.on ? "First run: " + esc(schedule(a)) : "Not running on a schedule"}${a.waiting ? ` · <b class="ag-n">${a.waiting} to approve</b>` : ""}</small></span></a>`).join("")}</div>
        <p class="mini" style="margin-top:14px">Agents add tasks and internal notes on their own. Anything that goes to a customer or changes a job, booking or invoice waits here for someone to approve it.</p>`);
      wireActions(app, api, toast, () => showList({ app, shell, api, toast }));
    };
    draw();
  }

  async function showOne(key, ctx) {
    const { app, shell, api, toast, sheet, staff } = ctx;
    const d = await api(`/agents/${key}`), a = d.agent, last = d.runs[0], ok = d.runs.find((r) => r.status === "ok");
    const did = (r) => (r.did || []).length ? `<div class="ag-did"><b>Did on its own</b><ul>${r.did.map((x) => `<li>${DID[x.kind] || "Did"}: ${esc(x.text)}${x.job_id ? ` <a href="#/job/${x.job_id}">#${esc(x.job_no)}</a>` : ""}</li>`).join("")}</ul></div>` : "";
    app.innerHTML = shell("more", `<a class="back" href="#/agents">‹ Agents</a>
      <div class="ag-head"><span class="ag-ic big">${IC[a.icon]}</span><div><h1>${esc(a.name)}</h1><p>${esc(a.blurb)}</p></div></div>
      <div class="ag-bar"><span class="pill ${a.on ? "st-completed" : "ag-off"}">${a.on ? "On" : "Off"}</span><span class="mini">${a.on ? esc(schedule(a)) : "Runs only when you tap Run now"}</span>
        <span class="ag-bbtns"><button type="button" class="btn small primary" data-run ${d.ready && !(last && /running|queued/.test(last.status)) ? "" : "disabled"}>${last && /running|queued/.test(last.status) ? "Working…" : "Run now"}</button>${d.admin ? `<button type="button" class="btn small ghost" data-set>Settings</button>` : ""}</span></div>
      ${last && last.status === "failed" ? `<div class="err" style="margin-bottom:12px">The last run didn't finish: ${esc(last.error || "unknown problem")}</div>` : ""}
      ${d.waiting.length ? `<div class="card"><h3>Needs your OK<span class="count">${d.waiting.length}</span></h3><div class="ag-acts">${d.waiting.map((x) => actionCard(x)).join("")}</div></div>` : ""}
      <div class="card"><h3>Latest report${ok ? `<small class="ag-when">${esc(ago(ok.finished_at))}</small>` : ""}</h3>
        ${ok ? `<div class="ag-rep"><p class="ag-hl">${inline(ok.headline)}</p>${md(ok.report)}${did(ok)}</div>` : `<p class="mini">No report yet. Tap Run now for the first one. It takes a minute or two.</p>`}</div>
      <div id="agentchat" style="margin-top:14px"></div>
      ${d.runs.filter((r) => r.status === "ok" && r !== ok).length ? `<div class="card"><h3>Earlier reports</h3>${d.runs.filter((r) => r.status === "ok" && r !== ok).map((r) => `<details class="ag-old"><summary><b>${esc(r.headline)}</b><small>${esc(ago(r.finished_at))}</small></summary><div class="ag-rep">${md(r.report)}${did(r)}</div></details>`).join("")}</div>` : ""}
      ${d.decided.length ? `<div class="card"><h3>Already handled</h3><div class="ag-acts">${d.decided.map((x) => actionCard(x)).join("")}</div></div>` : ""}`);
    const again = () => { if (location.hash === `#/agents/${key}`) showOne(key, ctx).catch((e) => toast(e.message, 6000)); };
    wireActions(app, api, toast, again);
    if (window.Assistant) Assistant.mount(document.getElementById("agentchat"), { api, agent: { key, name: a.name, asks: a.asks } });
    app.querySelector("[data-run]").addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "Working…"; toast(`${a.name} is on it. This takes a minute or two.`, 5000);
      try { await api(`/agents/${key}/run`, { method: "POST" }); toast("Report's ready"); } catch (err) { toast(err.message, 7000); }
      again();
    });
    const set = app.querySelector("[data-set]");
    if (set) set.addEventListener("click", () => sheet(`${a.name} settings`, `
      <label class="check"><input type="checkbox" name="on" ${a.on ? "checked" : ""}> Run on a schedule</label>
      <label class="f">Days</label><div style="display:flex;gap:10px;flex-wrap:wrap">${DAYS.map((n, i) => `<label class="check"><input type="checkbox" name="d${i}" ${a.days.includes(i) ? "checked" : ""}> ${n}</label>`).join("")}</div>
      <div class="grid2"><div><label class="f">Time</label><input class="i" type="time" name="t0" value="${esc(a.times[0])}" required></div><div><label class="f">Second time (optional)</label><input class="i" type="time" name="t1" value="${esc(a.times[1] || "")}"></div></div>
      <label class="f">Give its tasks to</label><select class="i" name="staff_id"><option value="">Nobody in particular</option>${staff.map((s) => `<option value="${s.id}" ${s.id === a.staff_id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
      <label class="f">Extra instructions</label><textarea class="i" name="extra" rows="4" placeholder="${key === "marketing" ? "Example: our Google review link is https://…" : "Example: skip builders on net 30 until day 35"}">${esc(a.extra)}</textarea>`, {
      submit: async (f) => {
        await api(`/agents/${key}/settings`, { method: "PUT", body: { on: !!f.on, days: DAYS.map((_, i) => (f["d" + i] ? i : -1)).filter((i) => i >= 0), times: [f.t0, f.t1].filter(Boolean), staff_id: f.staff_id, extra: f.extra } });
        toast("Saved"); again();
      },
    }));
  }

  // Dashboard strip: only shows when something is waiting for an OK.
  async function homeCard(el, api) {
    if (!el) return;
    try {
      const d = await api("/agents"), lead = d.agents.find((a) => a.lead), r = lead && lead.last;
      if (r && r.status === "ok" && Date.now() - new Date(r.finished_at.replace(" ", "T") + "Z") < 864e5) el.innerHTML = `<a class="ag-strip sum" href="#/agents/${lead.key}"><span><small>Morning summary</small><b>${esc(r.headline)}</b></span>›</a>`;
      if (!d.waiting.length) return;
      const by = d.agents.filter((a) => a.waiting).map((a) => `${a.name} ${a.waiting}`).join(" · ");
      el.innerHTML += `<a class="ag-strip" href="#/agents"><span><b>${d.waiting.length} thing${d.waiting.length === 1 ? "" : "s"} from your agents need${d.waiting.length === 1 ? "s" : ""} an OK</b><small>${esc(by)}</small></span>›</a>`;
    } catch (e) {}
  }
  window.Agents = { showList, showOne, homeCard };
})();
