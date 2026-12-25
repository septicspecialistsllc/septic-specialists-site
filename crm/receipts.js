/* Septic Specialists — dump truck receipts from the sand pits. The pump truck (pick-ups and dump station) uses /pump.
   Shared by the driver portal (/driver/) and the CRM job card. Phone first: pick job → pick pit → loads → Send.
   The filled receipt PDF goes to the job card and is emailed to the pit. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(path, { method = "GET", body, raw } = {}) {
    const res = await fetch("/api/crm" + path, { method, credentials: "same-origin",
      headers: body && !raw ? { "Content-Type": "application/json" } : {}, body: raw || (body ? JSON.stringify(body) : undefined) });
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  const X = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const today = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000); return d.toISOString().slice(0, 10); };
  const mdY = (d) => { const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : d || ""; };
  const street = (a) => String(a || "").split(",")[0].trim();
  const store = { get(k) { try { return localStorage.getItem("rcpt_" + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem("rcpt_" + k, v); } catch {} } };

  const st = document.createElement("style");
  st.textContent = `.rc-big{display:grid;gap:12px}
.rc-tile{display:flex;align-items:center;gap:14px;width:100%;text-align:left;background:#fff;border:1.5px solid var(--line);border-radius:16px;padding:16px;font:inherit;cursor:pointer;color:var(--ink)}
.rc-tile b{display:block;font-size:1.12rem;color:var(--forest)}.rc-tile small{color:var(--muted)}
.rc-tile .ic{width:48px;height:48px;border-radius:12px;background:var(--lime-soft,#eef6dc);display:flex;align-items:center;justify-content:center;flex:none;font-size:1.5rem}
.rc-tile[disabled]{opacity:.55;cursor:default}
.rc-jobs{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.rc-job{display:block;width:100%;text-align:left;background:#fff;border:1px solid var(--line);border-radius:12px;padding:12px 14px;font:inherit;cursor:pointer;color:var(--ink)}
.rc-job b{color:var(--forest)}.rc-job small{display:block;color:var(--muted);margin-top:2px}
.rc-head{background:var(--paper,#f6f8f1);border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:center}
.rc-head div{flex:1;min-width:0}.rc-head b{display:block;color:var(--forest)}.rc-head small{color:var(--muted)}
.rc-chips{display:flex;flex-wrap:wrap;gap:8px}
.rc-chip{border:1.5px solid var(--line);background:#fff;border-radius:999px;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer;color:var(--ink);min-height:44px}
.rc-chip.on{background:var(--forest,#1f3a12);border-color:var(--forest,#1f3a12);color:#fff}
.rc-step{display:flex;align-items:center;gap:10px}
.rc-step button{width:56px;height:56px;border-radius:14px;border:1.5px solid var(--line);background:#fff;font-size:1.6rem;font-weight:700;cursor:pointer;color:var(--forest)}
.rc-step input{width:90px;height:56px;text-align:center;font-size:1.5rem;font-weight:800}
.rc-more{margin-top:12px}.rc-more summary{cursor:pointer;font-weight:700;color:var(--forest-2,#2e5a1c);padding:6px 0}
.rc-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.rc-send{width:100%;min-height:56px;font-size:1.1rem}
.rc-done{text-align:center;padding:8px 0}.rc-done .no{font-size:1.6rem;font-weight:800;color:var(--forest);margin:6px 0}
.rc-list{display:flex;flex-direction:column;gap:8px}
.rc-row{display:flex;gap:10px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 12px}
.rc-row div{flex:1;min-width:0}.rc-row:has(.rc-acts){flex-wrap:wrap}.rc-row:has(.rc-acts)>div{flex:1 1 210px}.rc-row b{color:var(--forest)}.rc-row small{display:block;color:var(--muted)}
.rc-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.rc-row.voided{opacity:.6}.rc-void{font-size:.7rem;font-weight:800;color:#fff;background:var(--red,#b4382b);border-radius:6px;padding:1px 6px}
.rc-count{display:inline-block;min-width:24px;text-align:center;font-size:.8rem;background:var(--lime-soft,#eef6dc);color:var(--forest);border-radius:999px;padding:1px 8px;margin-left:4px;vertical-align:middle}`;
  document.head.appendChild(st);

  function sheet(title, inner) {
    const scrim = document.createElement("div"); scrim.className = "scrim";
    scrim.innerHTML = `<div class="sheet" role="dialog" aria-label="${esc(title)}"><div class="sh"><h2>${esc(title)}</h2><button type="button" class="iconbtn" data-close aria-label="Close">${X}</button></div><div class="body">${inner}</div><div class="errbox"></div></div>`;
    const close = () => { scrim.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; };
    scrim.addEventListener("click", (e) => { if (e.target === scrim || e.target.closest("[data-close]")) close(); });
    document.body.appendChild(scrim); document.body.style.overflow = "hidden";
    const el = scrim.querySelector(".sheet");
    return { el, body: el.querySelector(".body"), err: (m) => (el.querySelector(".errbox").innerHTML = m ? `<div class="err">${esc(m)}</div>` : ""), close };
  }

  let setupCache = null;
  const setup = async (fresh) => (setupCache && !fresh ? setupCache : (setupCache = await api("/driver/setup")));

  /* ---------- start a receipt: from a job, or pick the job first ---------- */
  function choose({ job, onDone } = {}) { job ? pit({ job, onDone }) : pickJob({ onPick: (j) => pit({ job: j, onDone }) }); }

  /* ---------- pick a job (today's and upcoming first, or search) ---------- */
  function pickJob({ onPick, title = "Which job?" }) {
    const s = sheet(title, `<input class="i" type="search" data-q placeholder="Job #, street or customer" autocomplete="off" inputmode="search">
      <div class="rc-jobs" data-list><div class="mini">Loading jobs…</div></div>`);
    const list = s.el.querySelector("[data-list]"), q = s.el.querySelector("[data-q]");
    const when = (v) => { if (!v) return ""; const d = new Date(v.replace(" ", "T")); return isNaN(d) ? "" : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }); };
    const draw = (jobs) => {
      list.innerHTML = jobs.length ? jobs.map((j, i) => `<button type="button" class="rc-job" data-i="${i}"><b>#${esc(j.job_no)}</b> · ${esc(j.customer || "")}<small>${esc(street(j.site_address))}${j.next_visit ? " · " + when(j.next_visit) : ""}</small></button>`).join("")
        : `<div class="mini">No jobs match. Try the job number.</div>`;
      list.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => { s.close(); onPick(jobs[+b.dataset.i]); }));
    };
    let t;
    const load = async () => { try { draw((await api(`/driver/jobs?q=${encodeURIComponent(q.value.trim())}`)).jobs); } catch (e) { list.innerHTML = `<div class="err">${esc(e.message)}</div>`; } };
    q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });
    load();
  }

  /* ---------- sand pit receipt ---------- */
  async function pit({ job, onDone }) {
    let S0; try { S0 = await setup(); } catch (e) { alert(e.message); return; }
    const pits = S0.suppliers.filter((x) => x.kind === "pit");
    const last = S0.last || {};
    const v = {
      job, date: today(), truck: store.get("truck") || last.truck || "", supplier_id: +(store.get("pit") || last.supplier_id || 0) || (pits[0] && pits[0].id) || null,
      material: "Sand", loads: 1, driver_name: S0.me.name, customer: job.customer || "", job_site: street(job.site_address),
    };
    if (!pits.some((p) => p.id === v.supplier_id)) v.supplier_id = pits.length === 1 ? pits[0].id : null;
    const trucks = [...new Set([...(S0.trucks || []), v.truck].filter(Boolean))];
    const s = sheet("Sand pit receipt", `
      <div class="rc-head"><div><b>#${esc(job.job_no)} · ${esc(job.customer || "")}</b><small>${esc(street(job.site_address))}</small></div><button type="button" class="btn small ghost" data-chjob>Change</button></div>
      <label class="f">Sand pit (loaded at)</label>
      ${pits.length ? `<div class="rc-chips" data-pits>${pits.map((p) => `<button type="button" class="rc-chip ${p.id === v.supplier_id ? "on" : ""}" data-id="${p.id}">${esc(p.name)}</button>`).join("")}</div>`
        : `<div class="err">No sand pits yet. ${S0.office ? "Add them in the CRM under More → Suppliers." : "Ask the office to add them."}</div>`}
      <label class="f">Loads</label>
      <div class="rc-step"><button type="button" data-dn aria-label="One less">−</button><input class="i" data-loads inputmode="decimal" value="1"><button type="button" data-up aria-label="One more">+</button></div>
      <label class="f">Truck #</label>
      ${trucks.length ? `<div class="rc-chips" data-trucks>${trucks.map((t) => `<button type="button" class="rc-chip ${t === v.truck ? "on" : ""}" data-t="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}
      <input class="i" data-truck value="${esc(v.truck)}" placeholder="${trucks.length ? "Or type another truck #" : "Truck number, e.g. 3"}" autocomplete="off" style="margin-top:${trucks.length ? 8 : 0}px">
      <label class="f">Material</label><select class="i" data-mat>${S0.materials.map((m) => `<option ${m === "Sand" ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
      <details class="rc-more"><summary>More details (date, yards, tons, hours…)</summary>
        <div class="rc-grid">
          <div><label class="f">Date</label><input class="i" type="date" data-date value="${v.date}"></div>
          <div><label class="f">Driver</label><input class="i" data-driver value="${esc(v.driver_name)}"></div>
          <div><label class="f">Cu. yds</label><input class="i" data-cy inputmode="decimal"></div>
          <div><label class="f">Tons</label><input class="i" data-tons inputmode="decimal"></div>
          <div><label class="f">Hours</label><input class="i" data-hrs inputmode="decimal"></div>
          <div><label class="f">Equipment</label><input class="i" data-eq></div>
        </div>
        <label class="f">Customer</label><input class="i" data-cust value="${esc(v.customer)}">
        <label class="f">Job site</label><input class="i" data-site value="${esc(v.job_site)}">
        <label class="f">Received by</label><input class="i" data-recv placeholder="Name of who received it (optional)">
      </details>
      <label class="check" style="margin:14px 0 4px"><input type="checkbox" data-email checked> <span data-emailtxt></span></label>
      <button type="button" class="btn primary rc-send" data-send>Save & send receipt</button>`);
    const $ = (q) => s.el.querySelector(q);
    const emailTxt = () => {
      const p = pits.find((x) => x.id === v.supplier_id);
      $("[data-emailtxt]").textContent = !p ? "Email to the pit" : p.email ? `Email to ${p.name} (${p.email})` : `${p.name} has no email saved — it'll just go on the job`;
      $("[data-email]").disabled = !(p && p.email);
    };
    emailTxt();
    $("[data-chjob]").addEventListener("click", () => { s.close(); pickJob({ onPick: (j) => pit({ job: j, onDone }) }); });
    if ($("[data-pits]")) $("[data-pits]").addEventListener("click", (e) => {
      const b = e.target.closest("[data-id]"); if (!b) return;
      v.supplier_id = +b.dataset.id; $("[data-pits]").querySelectorAll(".rc-chip").forEach((c) => c.classList.toggle("on", c === b)); emailTxt();
    });
    if ($("[data-trucks]")) {
      $("[data-trucks]").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; $("[data-truck]").value = b.dataset.t; $("[data-trucks]").querySelectorAll(".rc-chip").forEach((c) => c.classList.toggle("on", c === b)); });
      $("[data-truck]").addEventListener("input", () => $("[data-trucks]").querySelectorAll(".rc-chip").forEach((c) => c.classList.toggle("on", c.dataset.t === $("[data-truck]").value.trim())));
    }
    const L = $("[data-loads]");
    const bump = (d) => { const n = Math.max(1, (parseFloat(L.value) || 0) + d); L.value = String(n); };
    $("[data-up]").addEventListener("click", () => bump(1)); $("[data-dn]").addEventListener("click", () => bump(-1));
    $("[data-send]").addEventListener("click", async () => {
      s.err("");
      const body = { kind: "pit", job_id: job.id, supplier_id: v.supplier_id, loads: L.value, material: $("[data-mat]").value, truck: $("[data-truck]").value.trim(),
        date: $("[data-date]").value, driver_name: $("[data-driver]").value, cu_yds: $("[data-cy]").value, tons: $("[data-tons]").value, hours: $("[data-hrs]").value,
        equipment: $("[data-eq]").value, customer: $("[data-cust]").value, job_site: $("[data-site]").value, received_by: $("[data-recv]").value };
      if (!body.supplier_id) return s.err("Tap the sand pit.");
      if (!body.truck) { $("[data-truck]").focus(); return s.err("Enter the truck number."); }
      const btn = $("[data-send]"); btn.disabled = true; btn.textContent = "Saving…";
      try {
        const { receipt, extra, closed } = await api("/receipts", { method: "POST", body });
        store.set("truck", body.truck); store.set("pit", String(body.supplier_id));
        btn.textContent = "Making the receipt…";
        let bytes;
        try { bytes = await pitPdf(receipt, job); }
        catch (e) { throw new Error(`Receipt ${receipt.receipt_no} is saved, but the PDF couldn't be made (${e.message}). Tell the office so they can finish it.`); }
        btn.textContent = "Sending…";
        // Sent as JSON (base64) — the phone app's web view drops file uploads.
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        let r;
        try { r = await api(`/receipts/${receipt.id}/pdf`, { method: "POST", body: { pdf_b64: btoa(bin), email: $("[data-email]").checked && !$("[data-email]").disabled ? "1" : "0" } }); }
        catch (e) { throw new Error(e.message === "Failed to fetch" ? `Receipt ${receipt.receipt_no} is saved, but sending the PDF failed — tell the office so they can finish it.` : e.message); }
        setupCache = null;
        s.body.innerHTML = `<div class="rc-done"><div style="font-size:2.4rem">✅</div><div class="mini">Receipt</div><div class="no">${esc(receipt.receipt_no)}</div>${(closed || []).length ? `<div class="mini">All loads delivered. Work order ${esc(closed.join(", "))} closed.</div>` : ""}
          <p>${esc(receipt.loads)} load${receipt.loads == 1 ? "" : "s"} of ${esc(receipt.material)} from ${esc(receipt.supplier_name)} · saved to job #${esc(job.job_no)}.</p>
          ${r.emailed_to ? `<p class="mini">Emailed to ${esc(r.emailed_to)}.</p>` : r.email ? `<div class="err">${esc(r.email)}</div>` : ""}
          ${extra ? `<div class="note-info" style="margin-top:8px">${esc(extra.qty)} extra load${extra.qty == 1 ? "" : "s"} added to the invoice${extra.price ? ` at $${esc(extra.price)} each` : " — the office needs to set the price"}.</div>` : ""}
          <div class="rc-big" style="margin-top:12px"><a class="btn ghost" href="/api/crm/receipts/${receipt.id}/file" target="_blank" rel="noopener">View receipt</a>
          <button type="button" class="btn primary" data-again>Another load for this job</button><button type="button" class="btn ghost" data-close>Done</button></div></div>`;
        s.body.querySelector("[data-again]").addEventListener("click", () => { s.close(); pit({ job, onDone }); });
        onDone && onDone(receipt);
      } catch (e) { s.err(e.message); btn.disabled = false; btn.textContent = "Save & send receipt"; }
    });
  }

  /* ---------- fill the Sand Pit Dump Truck Receipt PDF ---------- */
  async function pdfLib() {
    if (window.PDFLib) return window.PDFLib;
    await new Promise((ok, no) => { const sc = document.createElement("script"); sc.src = "/crm/vendor/pdf-lib.min.js"; sc.onload = ok; sc.onerror = () => no(new Error("Couldn't load the PDF maker.")); document.head.appendChild(sc); });
    return window.PDFLib;
  }
  const pdfText = (s) => String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF]/g, "");
  async function pitPdf(r, job) {
    const PDFLib = await pdfLib();
    const res = await fetch("/crm/forms/sand-pit-receipt.pdf"); if (!res.ok) throw new Error("Couldn't load the receipt form.");
    const doc = await PDFLib.PDFDocument.load(new Uint8Array(await res.arrayBuffer()));
    const pg = doc.getPages()[0];
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica), bold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    const ink = PDFLib.rgb(0.05, 0.1, 0.35);
    // Fit text on a line from x to maxX (shrinks the font if it's long).
    const put = (t, x, y, maxX, size = 10, f = font) => {
      t = pdfText(t); if (!t) return;
      let sz = size; while (sz > 6 && f.widthOfTextAtSize(t, sz) > maxX - x) sz -= 0.5;
      while (f.widthOfTextAtSize(t, sz) > maxX - x && t.length > 1) t = t.slice(0, -1);
      pg.drawText(t, { x, y, size: sz, font: f, color: ink });
    };
    const mid = (t, x0, x1, y, size = 11) => { t = pdfText(t); if (!t) return; const w = bold.widthOfTextAtSize(t, size); pg.drawText(t, { x: Math.max(x0 + 2, (x0 + x1) / 2 - w / 2), y, size, font: bold, color: ink }); };
    const n = (x) => (x === null || x === undefined || x === "" ? "" : String(+x));
    put(mdY(r.receipt_date), 61, 281, 157);
    put(r.receipt_no, 236, 281, 284, 10.5, bold);
    put(r.truck, 80, 257, 118, 10.5, bold);
    put(r.driver_name, 205, 257, 277);
    put(String(job.job_no || ""), 73, 230, 284);
    put(r.customer, 87, 205, 284);
    put(r.supplier_name, 105, 176, 284);
    put(r.material, 82, 152, 284);
    put(r.job_site, 77, 122, 284);
    mid(n(r.cu_yds), 30, 79, 64); mid(n(r.tons), 79, 124, 64); mid(n(r.hours), 124, 171, 64); mid(n(r.loads), 171, 216, 64, 14);
    put(r.equipment, 219, 66, 282, 8);
    put(r.received_by, 96, 33, 284);
    return doc.save();
  }

  /* ---------- recent receipts list ---------- */
  async function recent(el, { jobId, mine } = {}) {
    el.innerHTML = `<div class="mini">Loading…</div>`;
    try {
      const { receipts } = await api(`/receipts?${jobId ? "job_id=" + jobId : ""}${mine ? "&mine=1" : ""}`);
      const office = (await setup().catch(() => ({}))).office;
      el.innerHTML = receipts.length ? `<div class="rc-list">${receipts.map((r) => `<div class="rc-row${r.voided_at ? " voided" : ""}"><div><b>${esc(r.receipt_no)}</b>${r.voided_at ? ` <span class="rc-void">VOID</span>` : ""} · ${esc(r.loads)} load${r.loads == 1 ? "" : "s"} ${esc(r.material || "")}
          <small>${esc(mdY(r.receipt_date))} · ${esc(r.supplier_name || "")} · truck ${esc(r.truck || "")}${r.emailed_at ? " · emailed" : ""}</small></div>
          <span class="rc-acts">${r.file_id ? `<a class="btn small ghost" href="/api/crm/receipts/${r.id}/file" target="_blank" rel="noopener">View</a>` : ""}${office && !r.voided_at ? `<button type="button" class="btn small ghost" data-void="${r.id}">Void</button>` : ""}</span></div>`).join("")}</div>`
        : `<div class="mini">No receipts yet.</div>`;
      el.querySelectorAll("[data-void]").forEach((b) => b.addEventListener("click", () => voidReceipt(receipts.find((x) => x.id === +b.dataset.void), () => recent(el, { jobId, mine }))));
    } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }

  /* ---------- dump truck board: scheduled pit runs, and receipts this week ---------- */
  const when = (v) => { if (!v) return "Not booked yet"; const d = new Date(String(v).replace(" ", "T")); return isNaN(d) ? v : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + (/\d{2}:\d{2}/.test(v) && !/00:00:00$/.test(v) ? " " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : ""); };
  async function board(el, { only, onDone, jobHref } = {}) {
    el.innerHTML = `<div class="mini">Loading…</div>`;
    let b; try { b = await api("/driver/board"); } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
    const sec = (id, title, rows, row, empty) => (!only || only.includes(id)) ? `<h2 id="${id}">${title} <span class="rc-count">${rows.length}</span></h2>${rows.length ? `<div class="rc-list">${rows.map(row).join("")}</div>` : `<div class="mini">${empty}</div>`}` : "";
    const link = (id, inner) => jobHref ? `<a href="${jobHref(id)}" style="color:inherit;text-decoration:none">${inner}</a>` : inner;
    el.innerHTML = sec("pits", "Scheduled pit runs", b.pit_runs, (j) => `<div class="rc-row"><div>${link(j.id, `<b>#${esc(j.job_no)}${j.wo && j.wo.open ? "-" + j.wo.open.seq : ""}</b> · ${esc(j.customer || "")}`)}<small>${esc(street(j.site_address))} · ${esc(when(j.next_visit))}</small>
          ${(j.runs || []).map((r) => `<small>${r.mine ? "<b>Yours:</b> " : esc(r.driver || "No driver") + ": "}${esc(when(r.at))}${r.loads ? `, bring ${esc(r.loads)} load${r.loads == 1 ? "" : "s"}` : ""}</small>`).join("")}<small><b>${esc(j.delivered)} of ${esc(j.needed)} loads</b> · ${esc(j.remaining)} to go${j.material ? " · " + esc(j.material) : ""}</small></div>
          <span class="rc-acts"><button type="button" class="btn small primary" data-pit="${j.id}">Receipt</button>${j.wo && j.wo.open ? `<button type="button" class="btn small ghost" data-wclose="${j.wo.open.id}" data-no="${esc(j.job_no)}-${j.wo.open.seq}">Close work order</button>` : ""}<button type="button" class="btn small ghost" data-cl="${j.id}">Cancel loads</button></span></div>`, "No pit runs scheduled. Jobs show here once a visit is booked.") + (!only || only.includes("pits") ? `<div style="margin:10px 0"><button type="button" class="btn small ghost" data-moresand>A job needs more sand</button></div>` : "")
      + sec("pitdone", "Pit receipts this week", b.pit_done, (r) => `<div class="rc-row"><div><b>${esc(r.receipt_no)}</b> · ${esc(r.loads)} load${r.loads == 1 ? "" : "s"} ${esc(r.material || "")}<small>${esc(mdY(r.receipt_date))} · ${esc(r.customer || "")} · ${esc(r.job_site || "")} · ${esc(r.supplier_name || "")} · truck ${esc(r.truck || "")}</small></div>
          <span class="rc-acts">${r.file_id ? `<a class="btn small ghost" href="/api/crm/receipts/${r.id}/file" target="_blank" rel="noopener">View</a>` : ""}${b.office ? `<button type="button" class="btn small ghost" data-void="${r.id}">Void</button>` : ""}</span></div>`, "None yet this week.");
    el.querySelectorAll("[data-pit]").forEach((btn) => btn.addEventListener("click", () => {
      const j = b.pit_runs.find((x) => x.id === +btn.dataset.pit);
      pit({ job: { id: j.id, job_no: j.job_no, customer: j.customer, site_address: j.site_address }, onDone: () => { board(el, { only, onDone, jobHref }); onDone && onDone(); } });
    }));
    const again = () => { board(el, { only, onDone, jobHref }); onDone && onDone(); };
    el.querySelectorAll("[data-cl]").forEach((btn) => btn.addEventListener("click", () => {
      const j = b.pit_runs.find((x) => x.id === +btn.dataset.cl); cancelLoads(j, again);
    }));
    el.querySelectorAll("[data-wclose]").forEach((btn) => btn.addEventListener("click", () => {
      const s = sheet(`Close ${btn.dataset.no}`, `<p class="mini" style="margin-top:0">Closes only the dump truck's work order. The install stays open. If they need more sand later, open it again from here or the job.</p><button type="button" class="btn primary rc-send" data-go>Close work order</button>`);
      s.el.querySelector("[data-go]").addEventListener("click", async () => { try { await work(`/${btn.dataset.wclose}/close`, {}); s.close(); again(); } catch (e) { s.err(e.message); } });
    }));
    const mb = el.querySelector("[data-moresand]"); if (mb) mb.addEventListener("click", () => pickJob({ title: "Which job needs more sand?", onPick: (j) => moreSand(j, again) }));
    el.querySelectorAll("[data-void]").forEach((btn) => btn.addEventListener("click", () => voidReceipt(b.pit_done.find((x) => x.id === +btn.dataset.void), again)));
    if (location.hash && el.querySelector(location.hash)) el.querySelector(location.hash).scrollIntoView({ block: "start" });
  }

  async function work(path, body) { const r = await fetch("/api/work" + path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null); if (!r) throw new Error("No signal. Try again in a minute."); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "Something went wrong."); return d; }
  function moreSand(j, done) {
    const s = sheet(`More sand · #${j.job_no}`, `<div class="rc-head"><div><b>#${esc(j.job_no)} · ${esc(j.customer || "")}</b><small>${esc(street(j.site_address))}</small></div></div><label class="f">How many more loads?</label><input class="i" data-n inputmode="decimal" value="1"><label class="f">Why? (optional)</label><input class="i" data-why placeholder="e.g. low spot by the drain field"><button type="button" class="btn primary rc-send" data-go style="margin-top:14px">Open work order</button>`);
    s.el.querySelector("[data-go]").addEventListener("click", async () => { s.err(""); try { const n = parseFloat(s.el.querySelector("[data-n]").value), why = s.el.querySelector("[data-why]").value.trim(); await work(`/job/${j.id}`, { type: "sand", loads: n, note: `${n || 0} more load${n === 1 ? "" : "s"}${why ? ": " + why : ""}` }); s.close(); done && done(); } catch (e) { s.err(e.message); } });
  }
  // Cancel some or all of a job's remaining loads (with a reason for the job diary).
  function cancelLoads(j, done) {
    const s = sheet(`Cancel loads · #${j.job_no}`, `<div class="rc-head"><div><b>#${esc(j.job_no)} · ${esc(j.customer || "")}</b><small>${esc(street(j.site_address))} · ${esc(j.delivered)} of ${esc(j.needed)} loads delivered</small></div></div>
      <label class="f">Loads to cancel</label>
      <div class="rc-step"><button type="button" data-dn aria-label="One less">−</button><input class="i" data-n inputmode="decimal" value="${esc(j.remaining)}"><button type="button" data-up aria-label="One more">+</button></div>
      <p class="mini">${esc(j.remaining)} still to go. Cancelling all of them takes the job off the pit runs list.</p>
      <label class="f">Why?</label><input class="i" data-why placeholder="e.g. customer only needs 3 loads, rain delay, job on hold">
      <button type="button" class="btn primary rc-send" data-go style="margin-top:14px">Cancel loads</button>`);
    const n = s.el.querySelector("[data-n]");
    s.el.querySelector("[data-up]").addEventListener("click", () => (n.value = String(Math.min(j.remaining, (parseFloat(n.value) || 0) + 1))));
    s.el.querySelector("[data-dn]").addEventListener("click", () => (n.value = String(Math.max(1, (parseFloat(n.value) || 0) - 1))));
    s.el.querySelector("[data-go]").addEventListener("click", async () => {
      s.err("");
      try { const r = await api("/driver/cancel-loads", { method: "POST", body: { job_id: j.id, loads: n.value, reason: s.el.querySelector("[data-why]").value } }); s.close(); done && done(r); }
      catch (e) { s.err(e.message); }
    });
  }
  function voidReceipt(r, done) {
    const s = sheet(`Void receipt ${r.receipt_no}`, `<p class="mini" style="margin-top:0">${esc(r.loads)} load${r.loads == 1 ? "" : "s"} of ${esc(r.material || "")} from ${esc(r.supplier_name || "")}. The receipt stays on file marked VOID and no longer counts as delivered.</p>
      <label class="f">Why?</label><input class="i" data-why placeholder="e.g. entered twice, wrong job">
      <button type="button" class="btn primary rc-send" data-go style="margin-top:14px">Void receipt</button>`);
    s.el.querySelector("[data-go]").addEventListener("click", async () => {
      s.err("");
      try { const x = await api(`/receipts/${r.id}/void`, { method: "POST", body: { reason: s.el.querySelector("[data-why]").value } }); s.close(); if (x.extra_line) alert("This receipt had added an extra-load line to the invoice. Check the invoice and remove it if it no longer applies."); done && done(); }
      catch (e) { s.err(e.message); }
    });
  }

  window.Receipts = { choose, pit, pickJob, recent, setup, board, voidReceipt };
})();
