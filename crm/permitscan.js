/* Septic Specialists CRM — upload a permit (DEP 4016): read it, check it against the blank form,
   then make the job card, the permit record, the site plan document and the estimate.
   PermitScan.open(ctx, { job, files })  job = add to this job; files = files already on that job. */
(() => {
  const RASTER = 2200; // long side of a photographed page, px: small print stays readable

  async function photoToJpeg(file) {
    let bm;
    try { bm = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch { throw new Error(`Couldn't open ${file.name || "that photo"}. Save it as a JPG or PDF and try again.`); }
    const k = Math.min(1, RASTER / Math.max(bm.width, bm.height));
    const c = document.createElement("canvas"); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bm, 0, 0, c.width, c.height); bm.close && bm.close();
    return canvasJpeg(c);
  }
  const canvasJpeg = (c) => new Promise((ok, no) => c.toBlob(async (b) => (b ? ok({ bytes: new Uint8Array(await b.arrayBuffer()), w: c.width, h: c.height }) : no(new Error("Couldn't read that page."))), "image/jpeg", 0.85));
  async function addJpeg(doc, j) {
    const img = await doc.embedJpg(j.bytes), k = 792 / Math.max(j.w, j.h);
    doc.addPage([j.w * k, j.h * k]).drawImage(img, { x: 0, y: 0, width: j.w * k, height: j.h * k });
  }
  async function renderPage(pdf, n, long) {
    const pg = await pdf.getPage(n), v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: long / Math.max(v1.width, v1.height) });
    const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await pg.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    return c;
  }

  // Everything picked (PDFs and photos, in order) becomes one PDF.
  async function toPacket(ctx, files) {
    const { PDFLib, pdfjs } = await ctx.pdfLibs();
    const isPdf = (f) => /pdf$/i.test(f.type || "") || /\.pdf$/i.test(f.name || "");
    let bytes;
    if (files.length === 1 && isPdf(files[0])) bytes = new Uint8Array(await files[0].arrayBuffer());
    else {
      const doc = await PDFLib.PDFDocument.create();
      for (const f of files) {
        if (!isPdf(f)) { await addJpeg(doc, await photoToJpeg(f)); continue; }
        const b = new Uint8Array(await f.arrayBuffer());
        const src = await pdfjs.getDocument({ data: b.slice() }).promise;
        await copyInto(PDFLib, doc, b, src, Array.from({ length: src.numPages }, (_, i) => i + 1));
      }
      bytes = await doc.save();
    }
    let pdf;
    try { pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise; } catch { throw new Error("That PDF won't open. If it has a password, save a copy without one."); }
    return { bytes, pdf, count: pdf.numPages };
  }
  // Copy pages as they are; if the PDF is locked against editing, copy a picture of each page instead.
  async function copyInto(PDFLib, doc, bytes, pdf, nums) {
    let src = null;
    try { src = await PDFLib.PDFDocument.load(bytes); } catch {}
    if (src) { (await doc.copyPages(src, nums.map((n) => n - 1))).forEach((p) => doc.addPage(p)); return; }
    for (const n of nums) await addJpeg(doc, await canvasJpeg(await renderPage(pdf, n, RASTER)));
  }
  async function pickPages(ctx, packet, nums) {
    const { PDFLib } = await ctx.pdfLibs(), doc = await PDFLib.PDFDocument.create();
    await copyInto(PDFLib, doc, packet.bytes, packet.pdf, nums);
    return doc.save();
  }

  function open(ctx, preset = {}) {
    const { sheet, esc, I } = ctx, job = preset.job || null;
    const onJob = (preset.files || []).filter((f) => /\.pdf$/i.test(f.name) || /^(application\/pdf|image\/(jpeg|png|webp))$/i.test(f.mime || ""))
      .map((f) => ({ ...f, hit: /permit|4016/i.test(f.name) })).filter((f) => f.hit || /\.pdf$/i.test(f.name)).sort((a, b) => b.hit - a.hit).slice(0, 6);
    const picked = []; let working = false;
    sheet(job ? `Upload permit · job #${job.job_no}` : "New job from a permit", `
      <p class="mini" style="margin-top:0">Upload the construction permit (DEP 4016) with all its pages. It gets read and checked, then you look it over before anything is saved.</p>
      <div class="psbtns"><label class="btn primary">${I.file} Choose files<input type="file" data-psf multiple accept="application/pdf,image/*" hidden></label>
        <label class="btn ghost">${I.cam} Take a photo<input type="file" data-psf accept="image/*" capture="environment" hidden></label></div>
      ${onJob.length ? `<label class="f">Or read a file already on this job</label>${onJob.map((f) => `<button type="button" class="pick" data-pshave="${f.id}">${esc(f.name)}</button>`).join("")}` : ""}
      <div data-pslist></div>
      <button type="button" class="btn dark block hidden" data-psread style="margin-top:12px">Read permit</button>
      <div data-psmsg role="status"></div>`, {
      onOpen: (form, close) => {
        const list = form.querySelector("[data-pslist]"), go = form.querySelector("[data-psread]"), msg = form.querySelector("[data-psmsg]");
        const draw = () => {
          list.innerHTML = picked.length ? `<label class="f">Pages, in order</label>` + picked.map((f, i) => `<div class="psfile"><span>${i + 1}. ${esc(f.name || "Photo")}</span><button type="button" class="iconbtn" data-psdel="${i}" aria-label="Remove">${I.x}</button></div>`).join("") : "";
          go.classList.toggle("hidden", !picked.length);
          list.querySelectorAll("[data-psdel]").forEach((b) => b.addEventListener("click", () => { if (!working) { picked.splice(+b.dataset.psdel, 1); draw(); } }));
        };
        const read = async (files, fromJob) => {
          if (working) return; working = true; go.disabled = true;
          const say = (t) => (msg.innerHTML = `<div class="psbusy"><div class="spin"></div><span>${t}</span></div>`);
          try {
            say("Getting the pages ready…");
            const packet = await toPacket(ctx, files);
            if (packet.count > 60) throw new Error("That's over 60 pages. Upload just the permit packet.");
            say(`Reading ${packet.count} page${packet.count === 1 ? "" : "s"}. This can take up to a minute.`);
            const fd = new FormData(); fd.append("file", new Blob([packet.bytes], { type: "application/pdf" }), "permit.pdf"); fd.append("pages", packet.count);
            const r = await ctx.api("/permit-scan", { method: "POST", raw: fd });
            if (!document.body.contains(form)) return; // closed while it was reading
            close(); review(ctx, { r, packet, job, fromJob });
          } catch (e) { msg.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
          working = false; go.disabled = false;
        };
        form.querySelectorAll("[data-psf]").forEach((inp) => inp.addEventListener("change", () => { if (!working) { picked.push(...inp.files); draw(); } inp.value = ""; }));
        go.addEventListener("click", () => read([...picked], false));
        form.querySelectorAll("[data-pshave]").forEach((b) => b.addEventListener("click", async () => {
          if (working) return;
          const f = onJob.find((x) => x.id === +b.dataset.pshave);
          msg.innerHTML = `<div class="psbusy"><div class="spin"></div><span>Opening ${esc(f.name)}…</span></div>`;
          try {
            const res = await fetch(`/api/crm/files/${f.id}`, { credentials: "same-origin" });
            if (!res.ok) throw new Error("Couldn't open that file.");
            read([new File([await res.blob()], f.name, { type: res.headers.get("Content-Type") || f.mime || "" })], true);
          } catch (e) { msg.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
        }));
      },
    });
  }

  function review(ctx, { r, packet, job, fromJob }) {
    const { sheet, esc, I, money, api, apiP, S, opts, toast, PR } = ctx, f = r.fields, M = r.matches;
    const bill = ctx.can("billing");
    const cats = S.meta.categories.filter((c) => c.active);
    const catRe = r.system === "ATU" ? [/atu.*install/i, /install/i] : /Repair|Modif/.test(r.system) ? [/repair/i] : [/^septic install/i, /install/i];
    const cat = catRe.map((re) => cats.find((c) => re.test(c.name))).find(Boolean);
    const blanks = r.form.flatMap((s) => s.rows).filter((x) => x.need && !x.value);
    const fullAddr = [f.address, f.city, [f.state || "FL", f.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const planPages = new Set(r.pages.filter((p) => p.kind === "site_plan").map((p) => p.page));
    const warns = r.checks.filter((c) => c.level === "warn"), infos = r.checks.filter((c) => c.level !== "warn");
    const openJobs = M.jobs.filter((j) => /Quote|Work Order/.test(j.status));
    const pre = job ? job.id : openJobs.length ? openJobs[0].id : "new";
    const jl = (s) => (s === "Quote" ? "Estimate" : s);
    let lines = [], linesReady = !bill, target = null;
    const p1 = (m) => (m === null ? "" : `${(+m).toFixed(1).replace(/\.0$/, "")}%`);
    const state = { jobId: null, permitId: null, done: {} }; // what has saved, so trying again never makes a second job

    sheet("Check the permit", `
      <div class="pshead"><b>${esc(f.application_no || f.permit_no || "No permit number")}</b>${f.permit_no && f.application_no ? `<span>Permit ${esc(f.permit_no)}</span>` : ""}<span>${esc([f.type, r.system].filter(Boolean).join(" · "))}</span></div>
      ${warns.length || blanks.length ? `<div class="pswarn"><b>Check these</b><ul>${warns.map((c) => `<li>${esc(c.text)}</li>`).join("")}${blanks.length ? `<li>Blank on the permit: ${esc(blanks.map((b) => b.label).join(", "))}.</li>` : ""}</ul></div>` : `<div class="psok">Every blank the form needs is filled in.</div>`}
      ${infos.length ? `<ul class="psinfo">${infos.map((c) => `<li>${esc(c.text)}</li>`).join("")}</ul>` : ""}
      <details class="psform"><summary>Everything on the permit, blank by blank</summary>${r.form.map((s) => `<h4>${esc(s.title)}</h4><dl class="kv">${s.rows.map((x) => `<dt>${esc(x.label)}</dt><dd class="${x.value ? "" : x.need ? "miss" : "nil"}">${x.value ? esc(x.value) : "blank"}</dd>`).join("")}</dl>`).join("")}</details>

      <h3 class="psh">Job card</h3>
      ${job ? `<p class="mini">Goes on job #${esc(job.job_no)}${job.customer ? ` · ${esc(job.customer)}` : ""}.</p><input type="hidden" name="target" value="${job.id}">`
        : M.jobs.length ? `<div class="note-info" style="margin-top:0">There's already a job at this address.</div>${M.jobs.map((j) => `<label class="psopt"><input type="radio" name="target" value="${j.id}" ${pre === j.id ? "checked" : ""}><span><b>Use job #${esc(j.job_no)}</b> · ${esc(jl(j.status))}<small>${esc([j.customer, j.site_address, j.lines ? `${j.lines} estimate line${j.lines === 1 ? "" : "s"}, ${money(j.total || 0)}` : "no estimate lines yet"].filter(Boolean).join(" · "))}</small></span></label>`).join("")}
          <label class="psopt"><input type="radio" name="target" value="new" ${pre === "new" ? "checked" : ""}><span><b>Make a new job</b></span></label>` : `<input type="hidden" name="target" value="new">`}
      <div data-newjob class="${pre === "new" ? "" : "hidden"}">
        ${ctx.customerPicker()}
        <p class="mini" style="margin-top:6px">The applicant on the permit is the property owner. Change the customer if someone else hired you.</p>
        ${M.customers.length ? `<p class="mini">Similar name on file: <b>${esc(M.customers.map((c) => c.name).join(", "))}</b>. Search above to use it.</p>` : ""}
        <div class="grid2"><div><label class="f">Category</label><select class="i" name="category_id">${opts(cats, cat ? cat.id : "", "Pick one")}</select></div>
          <div><label class="f">Status</label><select class="i" name="status">${opts(["Quote", "Work Order"], "Quote")}</select></div></div>
        <label class="f">Job description</label><textarea class="i" name="description" rows="7">${esc(r.summary)}</textarea></div>

      <h3 class="psh">Permit record</h3>
      <div class="grid2"><div><label class="f">Permit #</label><input class="i" name="permit_no" value="${esc(f.application_no || f.permit_no)}"></div><div><label class="f">Date issued</label><input class="i" type="date" name="permit_date" value="${esc(f.date_issued)}"></div></div>
      <label class="f">Job address</label><input class="i" name="address" value="${esc(fullAddr)}">

      <h3 class="psh">Site plan</h3>
      <p class="mini">${planPages.size ? "The site plan pages are ticked. They're saved as their own Site plan document." : "No site plan found in these pages. If you see it below, tick it."}</p>
      <div class="pspages">${r.pages.map((p) => `<label class="pspage"><input type="checkbox" data-plan="${p.page}" ${planPages.has(p.page) ? "checked" : ""}><span class="th" data-th="${p.page}"></span><small>${p.page}. ${esc(p.title)}</small></label>`).join("")}</div>

      ${bill ? `<h3 class="psh">Estimate</h3><div data-est><div class="psbusy"><div class="spin"></div><span>Working out lines from your price list and similar jobs…</span></div></div>` : ""}`, {
      wide: true, submitLabel: "Save to job card",
      onOpen: (form) => {
        const nj = form.querySelector("[data-newjob]");
        ctx.wireCustomerPicker(form);
        form.querySelector("[name=nc_name]").value = f.applicant;
        form.addEventListener("change", (e) => {
          if (e.target.name === "target") { nj.classList.toggle("hidden", e.target.value !== "new"); paintDup(); }
          if (e.target.dataset.plan) { const n = +e.target.dataset.plan; e.target.checked ? planPages.add(n) : planPages.delete(n); }
        });
        (async () => { for (const p of r.pages) { if (!document.body.contains(form)) return; try { form.querySelector(`[data-th="${p.page}"]`).replaceChildren(await renderPage(packet.pdf, p.page, 320)); } catch {} } })();
        const box = form.querySelector("[data-est]");
        // A job that already has an estimate: don't add a second set of lines unless they say so.
        const dup = () => { const t = form.querySelector("[name=target]:checked") || form.querySelector("[name=target]"); const m = M.jobs.find((x) => String(x.id) === t.value); return job && +t.value === job.id ? job.lines || 0 : m ? m.lines : 0; };
        function paintDup() { if (!box || !lines.length) return; const n = dup(); lines.forEach((l) => (l.on = !n && l.price !== null)); paint(); }
        const total = () => lines.filter((l) => l.on).reduce((t, l) => t + (l.qty || 0) * (l.price || 0), 0);
        // Margin per line and for the ticked lines together (crew labor is added on the job card).
        const lm = (l) => (l.cost > 0 ? `Cost ${money(l.cost)}${l.price > 0 ? ` · ${p1(PR.marginOf(l.price, l.cost))} margin` : ""}` : l.price > 0 ? "No cost in Materials, so no margin yet" : "");
        const gm = () => { const on = lines.filter((l) => l.on), s = PR.summary(on.map((l) => ({ ...l, qty: l.qty || 0, price: l.price || 0 })), {}); return !on.length ? "" : s.missing.length ? `Margin can't be worked out yet: ${s.missing.length} ticked line${s.missing.length === 1 ? " has" : "s have"} no cost. Add costs and crew days on the job card.` : `Margin before labor: ${p1(s.margin)}. Add crew days on the job card.`; };
        function paint() {
          const n = dup();
          box.innerHTML = `${n ? `<div class="note-info">This job already has ${n} estimate line${n === 1 ? "" : "s"}, so nothing is ticked. Tick any you want to add.</div>` : `<p class="mini">Suggested from your price list. Untick or change anything before you save.</p>`}
            <div class="pstarget"><label for="pstg">Gross margin %</label><input class="i" id="pstg" inputmode="decimal" data-target value="${target ?? ""}" placeholder="e.g. 35"><button type="button" class="btn small ghost" data-applyt>Set prices</button></div>
            ${lines.map((l, i) => `<div class="psline ${l.on ? "" : "off"}"><label class="check"><input type="checkbox" data-on="${i}" ${l.on ? "checked" : ""}><span>${esc(l.name)}<small>${esc(l.why)}</small></span></label>
              <div class="psnum"><label>Qty<input class="i" inputmode="decimal" data-qty="${i}" value="${esc(l.qty)}"></label><label>Price each<input class="i" inputmode="decimal" data-price="${i}" value="${l.price === null ? "" : esc(l.price)}" placeholder="Enter price"></label></div>
              ${l.last_price !== null && l.last_price !== l.price ? `<button type="button" class="linkbtn" data-last="${i}">Use ${money(l.last_price)}, charged on #${esc(l.last_job)}</button>` : l.list_price !== null && l.list_price !== l.price ? `<button type="button" class="linkbtn" data-listp="${i}">Use price list ${money(l.list_price)}</button>` : ""}
              <div class="psm" data-lm="${i}">${lm(l)}</div>
              ${l.check ? `<div class="pschk">Check: ${esc(l.check)}</div>` : ""}${l.price === null ? `<div class="pschk">No price on file. Enter one to add this line.</div>` : ""}</div>`).join("")}
            <div class="pstotal"><span>Estimate total</span><b data-tot>${money(total())}</b></div><div class="mini" data-gm>${gm()}</div>`;
          const upd = () => { box.querySelector("[data-tot]").textContent = money(total()); box.querySelector("[data-gm]").textContent = gm(); box.querySelectorAll("[data-lm]").forEach((e) => (e.textContent = lm(lines[+e.dataset.lm]))); };
          const val = (s) => { const t = String(s).replace(/[$,\s]/g, ""); return t === "" || !isFinite(t) ? null : +t; };
          box.querySelectorAll("[data-on]").forEach((e) => e.addEventListener("change", () => { lines[+e.dataset.on].on = e.checked; e.closest(".psline").classList.toggle("off", !e.checked); upd(); }));
          box.querySelectorAll("[data-qty]").forEach((e) => e.addEventListener("input", () => { lines[+e.dataset.qty].qty = val(e.value); upd(); }));
          box.querySelectorAll("[data-price]").forEach((e) => e.addEventListener("input", () => { const l = lines[+e.dataset.price]; l.price = val(e.value); l.mode = "manual"; upd(); }));
          box.querySelectorAll("[data-last]").forEach((e) => e.addEventListener("click", () => { const l = lines[+e.dataset.last]; l.price = l.last_price; l.mode = "manual"; paint(); }));
          box.querySelectorAll("[data-listp]").forEach((e) => e.addEventListener("click", () => { const l = lines[+e.dataset.listp]; l.price = l.list_price; l.mode = "manual"; paint(); }));
          box.querySelector("[data-applyt]").addEventListener("click", () => {
            const m = val(box.querySelector("[data-target]").value);
            if (!PR.okMargin(m)) return toast(`Enter a margin from 0 to ${PR.MAX}.`);
            const c = lines.filter((l) => l.cost > 0 && l.mode !== "manual");
            target = m; c.forEach((l) => { l.price = PR.priceFor(l.cost, m); l.mode = "job"; });
            toast(c.length ? `${c.length} line${c.length === 1 ? "" : "s"} priced at ${p1(m)} margin` : "None of these lines has a cost in Materials yet."); paint();
          });
        }
        if (box) api("/permit-scan/estimate", { method: "POST", body: { summary: r.summary, system: r.system } })
          .then((e) => { linesReady = true; if (state.jobId) return; lines = e.lines; if (lines.length) paintDup(); else box.innerHTML = `<div class="none">No suggestions. Add lines on the job card.</div>`; })
          .catch((e) => { linesReady = true; box.innerHTML = `<div class="err">${esc(e.message)} You can still save and add the estimate lines on the job card.</div>`; });
      },
      submit: async (v, form) => {
        if (!linesReady && !confirm("The estimate is still being worked out. Save without estimate lines?")) return false;
        const on = lines.filter((l) => l.on);
        const badLine = on.find((l) => l.price === null || !(l.qty > 0));
        if (badLine) throw new Error(`Enter a quantity and price for "${badLine.name.slice(0, 60)}", or untick it.`);
        if (!v.address.trim()) throw new Error("Enter the job address.");
        const step = async (key, label, fn) => { if (state.done[key]) return; btn.textContent = label; await fn(); state.done[key] = true; };
        const btn = form.querySelector("button[type=submit]"), was = btn.textContent;
        try {
          // 1) the job card
          if (!state.jobId) {
            if (v.target !== "new") state.jobId = +v.target;
            else {
              btn.textContent = "Making the job…";
              const body = { customer_id: v.customer_id || null, site_address: v.address, category_id: v.category_id || null, status: v.status, description: v.description };
              if (!v.customer_id && v.nc_name) body.new_customer = { name: v.nc_name, mobile: v.nc_mobile, email: v.nc_email, address: v.address };
              state.jobId = (await api("/jobs", { method: "POST", body })).id;
              state.made = true;
            }
            form.querySelectorAll("[name=target]").forEach((x) => (x.disabled = true));
          }
          const id = state.jobId, where = (f.address || v.address).replace(/[\\/:*?"<>|#]+/g, "-"), day = f.date_issued || ctx.today();
          // 2) the permit record: this job's own, or one already in Permit Progress with this number, or a new one
          await step("permit", "Saving the permit…", async () => {
            const jd = await api(`/jobs/${id}`), norm = (s) => String(s || "").toUpperCase().replace(/\s+/g, ""), no = norm(v.permit_no), nos = [no, f.permit_no, f.application_no].filter(Boolean);
            const mine = jd.permit && (!jd.permit.permit_no || nos.includes(norm(jd.permit.permit_no))) ? jd.permit : null;
            const known = mine || M.permits.find((p) => nos.includes(norm(p.permit_no))) || M.permits.find((p) => !p.permit_no && !p.archived);
            const vals = { permit_no: no, permit_date: v.permit_date, address: v.address, system_type: r.system, county: f.county };
            if (known) {
              const cur = (await apiP(`/p/${known.id}`)).permit, body = {};
              for (const k of Object.keys(vals)) if (!cur[k] && vals[k]) body[k] = vals[k];
              if (!cur.status || /^(Not Started|Applied|Application)$/i.test(cur.status)) body.status = "Approved";
              if (Object.keys(body).length) await apiP(`/p/${known.id}`, { method: "PATCH", body });
              state.permitId = known.id;
            } else if (!state.permitId) {
              const c = jd.contacts.find((x) => x.type === "JOB") || jd.contacts[0] || {};
              state.permitId = (await apiP("/list", { method: "POST", body: { ...vals, status: "Approved", job_no: String(jd.job.job_no || ""), customer_name: jd.job.customer || f.applicant,
                customer_phone: c.mobile || c.phone || "", customer_email: c.email || "", sm8_job_uuid: jd.job.sm8_uuid || undefined, note: r.summary } })).id;
            }
            if (jd.job.permit_id !== state.permitId) await api(`/jobs/${id}/permit`, { method: "POST", body: { permit_id: state.permitId } });
          });
          // 3) the files: whole packet under Permit, site plan pages under Site plan
          const pdf = (b) => new Blob([b], { type: "application/pdf" });
          const toPermit = (cat, b, name) => { const fd = new FormData(); fd.append("category", cat); fd.append("file", pdf(b), name); return apiP(`/p/${state.permitId}/docs`, { method: "POST", raw: fd }); };
          const toJob = (b, name) => { const fd = new FormData(); fd.append("file", pdf(b), name); return api(`/jobs/${id}/files`, { method: "POST", raw: fd }); };
          const pname = `Permit ${v.permit_no || f.permit_no} - ${where}.pdf`, sname = `Site plan - ${where} - ${day}.pdf`;
          await step("doc", "Uploading the permit…", () => toPermit("permit", packet.bytes, pname));
          if (!fromJob) await step("docjob", "Uploading the permit…", () => toJob(packet.bytes, pname));
          if (planPages.size) {
            const plan = await pickPages(ctx, packet, [...planPages].sort((a, b) => a - b));
            await step("plan", "Saving the site plan…", () => toPermit("application", plan, sname));
            await step("planjob", "Saving the site plan…", () => toJob(plan, sname));
          }
          // 4) the estimate (a job that already had lines keeps its own margin; these get theirs)
          const hadLines = (M.jobs.find((x) => x.id === id) || {}).lines > 0 || !!(job && job.id === id && job.lines);
          for (const [i, l] of on.entries()) if (!l.saved) {
            btn.textContent = `Adding estimate line ${i + 1} of ${on.length}…`;
            await api(`/jobs/${id}/items`, { method: "POST", body: { material_id: l.material_id, name: l.name, qty: l.qty, price: l.price, price_mode: l.mode === "job" ? (hadLines ? "margin" : "job") : "manual", margin: l.mode === "job" && hadLines ? target : null } });
            l.saved = true;
          }
          if (target !== null && !hadLines && on.length) await step("margin", "Setting the margin…", () => api(`/jobs/${id}/pricing`, { method: "PUT", body: { target } }));
          if (!state.made) await step("note", "Finishing…", () => api(`/jobs/${id}/notes`, { method: "POST", body: { body: r.summary } }));
          toast(`${state.made ? "Job made" : "Saved to the job"} · permit${planPages.size ? ", site plan" : ""}${on.length ? ` and ${on.length} estimate line${on.length === 1 ? "" : "s"}` : ""} added`, 5000);
          ctx.goJob(id);
        } catch (e) {
          throw new Error(state.jobId ? `${e.message} What saved so far is kept. Tap ${was} to finish the rest.` : e.message);
        } finally { btn.textContent = was; }
      },
    });
  }

  // Read a permit that's already on a job (for the auto quote and the job description). Remembered until the page reloads.
  const seen = new Map();
  async function read(ctx, src) {
    if (seen.has(src.url)) return seen.get(src.url);
    const res = await fetch(src.url, { credentials: "same-origin" });
    if (!res.ok) throw new Error("Couldn't open the permit on this job.");
    const blob = await res.blob(), packet = await toPacket(ctx, [new File([blob], src.name || "permit.pdf", { type: blob.type || src.mime || "" })]);
    if (packet.count > 60) throw new Error("That permit file is over 60 pages. Upload just the permit pages.");
    const fd = new FormData(); fd.append("file", new Blob([packet.bytes], { type: "application/pdf" }), "permit.pdf"); fd.append("pages", packet.count);
    const r = await ctx.api("/permit-scan", { method: "POST", raw: fd });
    seen.set(src.url, r); return r;
  }
  window.PermitScan = { open, read };
})();
