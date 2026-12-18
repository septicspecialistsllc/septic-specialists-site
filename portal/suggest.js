/* Septic Specialists: "Make a suggestion" (shared by the team portal and Permit Progress).
   Posts to /api/crm/suggestions; any login can send one, admins see them all. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
    return data;
  }
  const st = document.createElement("style");
  st.textContent = `.drop{border:2px dashed var(--line);border-radius:14px;padding:16px;text-align:center;color:var(--muted);cursor:pointer;background:var(--paper)}
.drop.over{border-color:var(--forest-2);background:var(--lime-soft)}
.thumbs{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.thumbs .t{position:relative;width:84px;height:84px;border-radius:10px;border:1px solid var(--line);background:#fff;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:.7rem;text-align:center;padding:4px;word-break:break-all}
.thumbs .t img{width:100%;height:100%;object-fit:cover;position:absolute;inset:0}
.thumbs .t button{position:absolute;top:3px;right:3px;width:22px;height:22px;border-radius:50%;border:0;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;line-height:22px;padding:0;z-index:1}
.sugg{background:#fff;border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-bottom:10px}
.sugg .meta{display:flex;gap:8px;flex-wrap:wrap;align-items:center;color:var(--muted);font-size:.82rem;margin-bottom:6px}
.sugg .pill{font-weight:700;border-radius:999px;padding:2px 9px;background:var(--paper);border:1px solid var(--line);color:var(--forest-2)}
.sugg .pill.New{background:var(--amber-soft);color:#6b4a00}.sugg .pill.Done{background:var(--lime-soft)}
.sugg .txt{white-space:pre-wrap}.sugg .files{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.sugg .files a{font-size:.84rem;font-weight:700;color:var(--forest-2);background:var(--paper);border:1px solid var(--line);border-radius:999px;padding:5px 10px;text-decoration:none}
.sugg .reply{margin-top:8px;background:var(--paper);border-radius:10px;padding:8px 10px;font-size:.9rem}
.sugg .admin{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}.sugg .admin .i{flex:1;min-width:180px}`;
  st.textContent += `.sgcard{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:18px 0 8px;background:#fff;border:1px dashed var(--line);border-radius:14px;padding:12px 14px}
.sgcard .sp{flex:1;min-width:200px}.sgcard b{display:block;color:var(--forest)}.sgcard small{color:var(--muted)}.sgcard .acts{display:flex;gap:8px;flex-wrap:wrap}`;
  document.head.appendChild(st);
  // A small "Have an idea?" card any page can drop in; buttons with data-suggest open the form.
  const card = (listHref) => `<div class="sgcard"><div class="sp"><b>Have an idea to make this better?</b><small>Send a suggestion, with a photo or document if it helps.</small></div>
    <div class="acts"><button type="button" class="btn primary small" data-suggest>Make a suggestion</button>${listHref ? `<a class="btn ghost small" href="${listHref}">My suggestions</a>` : ""}</div></div>`;
  document.addEventListener("click", (e) => { if (e.target.closest("[data-suggest]")) { e.preventDefault(); open(); } });
  const AREAS = ["CRM", "Permits", "Inventory", "Portal", "Phone app", "Other"];
  const X = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");
  function open({ onDone } = {}) {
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
        form.querySelector(".foot").innerHTML = `<button type="button" class="btn primary" data-close>Done</button>`;
        onDone && onDone();
      } catch (err) { box.innerHTML = `<div class="err">${esc(err.message)}</div>`; btn.disabled = false; btn.textContent = "Send suggestion"; }
    });
    document.body.appendChild(scrim); document.body.style.overflow = "hidden";
    setTimeout(() => form.body.focus(), 50);
  }

  async function list(el) {
    el.innerHTML = `<div class="empty">Loading…</div>`;
    let d; try { d = await api("/api/crm/suggestions"); } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    const when = (s) => new Date(s.replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const card = (x) => `<div class="sugg" data-id="${x.id}"><div class="meta"><span class="pill ${esc(x.status.replace(/\s/g, ""))}">${esc(x.status)}</span><span class="pill">${esc(x.area || "Other")}</span>
        ${d.admin ? `<b>${esc(x.user_name)}</b>` : ""}<span>${when(x.created_at)}</span></div>
      <div class="txt">${esc(x.body)}</div>
      ${x.files.length ? `<div class="files">${x.files.map((f) => `<a href="/api/crm/suggestions/${x.id}/files/${f.i}" target="_blank" rel="noopener">${/^image\//.test(f.type) ? "📷" : "📄"} ${esc(f.name)}</a>`).join("")}</div>` : ""}
      ${x.reply && !d.admin ? `<div class="reply"><b>Office:</b> ${esc(x.reply)}</div>` : ""}
      ${d.admin ? `<div class="admin"><select class="i" data-st style="max-width:150px">${d.statuses.map((s) => `<option ${s === x.status ? "selected" : ""}>${s}</option>`).join("")}</select>
        <input class="i" data-rp placeholder="Reply they'll see (optional)" value="${esc(x.reply || "")}"><button class="btn small primary" data-save>Save</button></div>` : ""}</div>`;
    el.innerHTML = `<h1>${d.admin ? "Suggestions" : "My suggestions"}</h1><p class="lead">${d.admin ? "Everything the team has sent. Set a status and reply so they know it was heard." : "What you've sent and what the office said."}</p>
        <button class="btn primary" id="sg" style="margin-bottom:14px">Make a suggestion</button>
        ${d.items.length ? d.items.map(card).join("") : `<div class="empty">No suggestions yet.</div>`}`;
    el.querySelector("#sg").addEventListener("click", () => open({ onDone: () => list(el) }));
    el.querySelectorAll("[data-save]").forEach((b) => b.addEventListener("click", async () => {
      const c = b.closest(".sugg");
      try { await api(`/api/crm/suggestions/${c.dataset.id}`, { method: "PATCH", body: { status: c.querySelector("[data-st]").value, reply: c.querySelector("[data-rp]").value } }); b.textContent = "Saved ✓"; setTimeout(() => list(el), 700); }
      catch (e) { alert(e.message); }
    }));
  }

  window.Suggest = { open, list, card };
})();
