// Office assistant box on the CRM dashboard. Talks to /api/crm/assistant (Claude, read-only).
(function () {
  const KEY = "crmAssistantChat";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SUGGEST = ["What's on the schedule tomorrow?", "Which jobs are ready to invoice?", "Who owes us money over 30 days?", "How many loads are left on the dump truck board?", "Revenue by person this month", "Bedrooms and tank size for 123 Main St, Jacksonville?"];

  // Small, safe markdown: bold, italics, bullets, numbered lists, line breaks, links to CRM pages and https sources.
  function md(text) {
    const inline = (t) => esc(t)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((#\/[\w\-/?=&.%]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)"'<>]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|\s)_(\S[^_]*?)_(?=\s|$|[.,])/g, "$1<i>$2</i>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
    const out = []; let list = null;
    for (const raw of String(text || "").split("\n")) {
      const line = raw.replace(/\s+$/, "");
      const b = line.match(/^\s*[-*•]\s+(.*)$/), n = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (b || n) {
        const tag = b ? "ul" : "ol";
        if (!list || list.tag !== tag) { if (list) out.push(`</${list.tag}>`); list = { tag }; out.push(`<${tag}>`); }
        out.push(`<li>${inline((b || n)[1])}</li>`); continue;
      }
      if (list) { out.push(`</${list.tag}>`); list = null; }
      out.push(line.trim() ? `<p>${inline(line.replace(/^#+\s*/, ""))}</p>` : "");
    }
    if (list) out.push(`</${list.tag}>`);
    return out.join("");
  }
  const draftOf = (t) => { const m = String(t).match(/Draft:\s*\n([\s\S]+)/i); return (m ? m[1] : t).trim(); };

  function load() { try { return JSON.parse(sessionStorage.getItem(KEY) || "[]"); } catch (e) { return []; } }
  function loadId() { try { return +sessionStorage.getItem(KEY + "Id") || null; } catch (e) { return null; } }
  let chatId = loadId(), api0 = null, saveT = null;
  // Keep this tab's copy, and save the chat to your account so it can be reopened later.
  function save(msgs) {
    try { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30))); } catch (e) {}
    if (!api0 || !msgs.length) return;
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      try { const r = await api0("/assistant/chats", { method: "POST", body: { id: chatId, messages: msgs } }); chatId = r.id; sessionStorage.setItem(KEY + "Id", String(chatId)); } catch (e) {}
    }, 400);
  }
  const ago = (t) => { const d = new Date(String(t).replace(" ", "T") + "Z"); return isNaN(d) ? "" : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };

  // agent: { key, name, asks } makes this a chat with one of the office agents. Those chats stay in this tab only.
  function mount(el, { api, agent }) {
    if (!el) return;
    if (!agent) api0 = api;
    const AK = agent && "crmAgentChat:" + agent.key;
    const store = (m) => { if (!agent) return save(m); try { sessionStorage.setItem(AK, JSON.stringify(m.slice(-30))); } catch (e) {} };
    let msgs = load(), busy = false;
    if (agent) { try { msgs = JSON.parse(sessionStorage.getItem(AK) || "[]"); } catch (e) { msgs = []; } }
    el.innerHTML = `<div class="card asst"><h3>${agent ? `Ask ${esc(agent.name)}` : "Office assistant"}<span class="act" style="display:flex;gap:6px"><button type="button" class="btn small ghost" data-hist ${agent ? "hidden" : ""} aria-expanded="false">Past chats</button><button type="button" class="btn small ghost" data-clear hidden>New chat</button></span></h3>
      <div class="asst-hist" hidden></div>
      <div class="asst-log" aria-live="polite"></div>
      <div class="asst-chips"></div>
      <form class="asst-in"><textarea class="i" rows="1" placeholder="${agent ? "Ask a question or give it something to do" : "Ask about jobs, the schedule, invoices, permits… or ask for a draft text"}" aria-label="Ask ${agent ? esc(agent.name) : "the office assistant"}"></textarea>
        <button class="btn primary" type="submit">Ask</button></form>
      <p class="mini asst-foot">Looks things up in the CRM and Permit Progress, and can make changes for you: each change shows here first and only happens when you tap Do it.</p></div>`;
    const hist = el.querySelector(".asst-hist"), hb = el.querySelector("[data-hist]");
    async function showHist() {
      hist.hidden = false; hb.setAttribute("aria-expanded", "true"); hist.innerHTML = `<div class="mini">Loading…</div>`;
      try {
        const r = await api("/assistant/chats");
        hist.innerHTML = r.chats.length ? r.chats.map((c) => `<div class="hrow${c.id === chatId ? " on" : ""}"><button type="button" class="hopen" data-open="${c.id}"><b>${esc(c.title || "Chat")}</b><small>${esc(ago(c.updated_at))}</small></button>
            <button type="button" class="iconbtn" data-del="${c.id}" aria-label="Delete this chat" title="Delete">✕</button></div>`).join("") : `<div class="mini">No saved chats yet. Chats save automatically as you go.</div>`;
        hist.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", async () => {
          try { const c = await api(`/assistant/chats/${b.dataset.open}`); msgs = c.messages || []; chatId = c.id; sessionStorage.setItem(KEY + "Id", String(chatId)); sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30))); closeHist(); render(); ta.focus(); }
          catch (e) { hist.insertAdjacentHTML("afterbegin", `<div class="err">${esc(e.message)}</div>`); }
        }));
        hist.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
          if (!confirm("Delete this chat?")) return;
          try { await api(`/assistant/chats/${b.dataset.del}`, { method: "DELETE" }); if (+b.dataset.del === chatId) { chatId = null; sessionStorage.removeItem(KEY + "Id"); } showHist(); } catch (e) {}
        }));
      } catch (e) { hist.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    }
    function closeHist() { hist.hidden = true; hb.setAttribute("aria-expanded", "false"); }
    hb.addEventListener("click", () => (hist.hidden ? showHist() : closeHist()));
    const log = el.querySelector(".asst-log"), chips = el.querySelector(".asst-chips"), form = el.querySelector("form"), ta = form.querySelector("textarea"), clr = el.querySelector("[data-clear]");

    function card(a, i, k) {
      const st = a.state || "ready";
      return `<div class="acard ${st}"><b>${esc(a.title)}</b>${a.detail ? `<div class="ad">${esc(a.detail)}</div>` : ""}
        ${a.job_id ? `<a class="mini" href="#/job/${a.job_id}">Open the job</a>` : ""}
        ${st === "ready" ? `<div class="aact"><button type="button" class="btn small primary" data-go="${i}:${k}">${a.sends ? "Send it" : "Do it"}</button><button type="button" class="btn small ghost" data-no="${i}:${k}">Cancel</button></div>`
          : st === "busy" ? `<div class="mini">Working…</div>` : st === "done" ? `<div class="aok">✓ Done${a.note ? " · " + esc(a.note) : ""}</div>` : st === "failed" ? `<div class="err">${esc(a.note || "That didn't work.")}</div><div class="aact"><button type="button" class="btn small ghost" data-go="${i}:${k}">Try again</button></div>` : `<div class="mini">Cancelled</div>`}</div>`;
    }
    async function act(i, k, go) {
      const a = msgs[i].actions[k];
      if (!go) { a.state = "cancelled"; store(msgs); render(); return; }
      a.state = "busy"; render();
      try {
        // A card can hold several steps (e.g. a whole estimate): run them in order; "{new}" is the job the first step created.
        const steps = a.steps && a.steps.length ? a.steps : [{ method: a.method, path: a.path, body: a.body }];
        const from = a.done_steps || 0; let newId = a.job_id || null, warn = [], r = null;
        for (let k = from; k < steps.length; k++) {
          const st = steps[k];
          r = await api(st.path.replace("{new}", newId), { method: st.method, body: st.body });
          if (st.path === "/jobs" && r && r.id) { newId = r.id; a.job_id = r.id; if (r.job_no) a.new_no = r.job_no; }
          if (r && r.warnings) warn.push(...r.warnings);
          a.done_steps = k + 1;
        }
        // ServiceM8 warnings: say it once, not once per line.
        const sm8w = warn.filter((w) => /ServiceM8/.test(w)), other = [...new Set(warn.filter((w) => !/ServiceM8/.test(w)))];
        const sm8note = sm8w.length ? `Saved here; ServiceM8 didn't take ${sm8w.length === 1 ? "the change" : sm8w.length + " of the changes"} yet (it'll be sent again automatically)` : "";
        a.state = "done"; a.note = [a.new_no ? `Job #${a.new_no}` : "", ...other, sm8note].filter(Boolean).join(" · ");
      } catch (e) { a.state = "failed"; a.note = e.message + (a.done_steps ? ` (${a.done_steps} of ${(a.steps || []).length || 1} done; Try again finishes the rest)` : ""); }
      store(msgs); render();
    }
    function render() {
      log.innerHTML = msgs.map((m, i) => m.role === "user"
        ? `<div class="am u"><div class="bub">${esc(m.content)}</div></div>`
        : `<div class="am a"><div class="bub">${md(m.content)}${(m.actions || []).map((a, k) => card(a, i, k)).join("")}${m.looked_at && m.looked_at.length ? `<small class="lk">Looked at: ${esc(m.looked_at.join(", "))}</small>` : ""}
            <button type="button" class="btn small ghost cp" data-copy="${i}">Copy${/Draft:/i.test(m.content) ? " draft" : ""}</button></div></div>`).join("")
        + (busy ? `<div class="am a"><div class="bub typing"><span></span><span></span><span></span></div></div>` : "");
      chips.innerHTML = msgs.length ? "" : (agent ? agent.asks : SUGGEST).map((s) => `<button type="button" class="chip">${esc(s)}</button>`).join("");
      clr.hidden = !msgs.length;
      log.hidden = !msgs.length && !busy;
      log.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(draftOf(msgs[+b.dataset.copy].content)); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); } catch (e) {}
      }));
      log.querySelectorAll("[data-go],[data-no]").forEach((b) => b.addEventListener("click", () => { const [i, k] = (b.dataset.go || b.dataset.no).split(":").map(Number); act(i, k, !!b.dataset.go); }));
      chips.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => ask(c.textContent)));
      log.scrollTop = log.scrollHeight;
    }
    async function ask(q) {
      q = String(q || "").trim(); if (!q || busy) return;
      msgs.push({ role: "user", content: q }); busy = true; ta.value = ""; render();
      try {
        const hist = msgs.map(({ role, content, actions }) => ({ role, content: content + (actions && actions.length ? `\n[Changes: ${actions.map((a) => `${a.title} — ${a.state === "done" ? "done" : a.state === "cancelled" ? "cancelled" : a.state === "failed" ? "failed: " + (a.note || "") : "not confirmed yet"}`).join("; ")}]` : "") }));
        const r = await api("/assistant", { method: "POST", body: { messages: hist, ...(agent ? { agent: agent.key } : {}) } });
        msgs.push({ role: "assistant", content: r.reply, looked_at: r.looked_at, actions: (r.actions || []).map((a) => ({ ...a, state: "ready" })) });
      } catch (e) {
        msgs.push({ role: "assistant", content: "Sorry, something went wrong: " + (e.message || "try again.") });
      }
      busy = false; store(msgs); render(); ta.focus();
    }
    form.addEventListener("submit", (e) => { e.preventDefault(); ask(ta.value); });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(ta.value); } });
    ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 160) + "px"; });
    clr.addEventListener("click", () => { msgs = []; if (agent) { store(msgs); render(); ta.focus(); return; } chatId = null; try { sessionStorage.removeItem(KEY + "Id"); sessionStorage.setItem(KEY, "[]"); } catch (e) {} closeHist(); render(); ta.focus(); });
    render();
  }
  window.Assistant = { mount };
})();
