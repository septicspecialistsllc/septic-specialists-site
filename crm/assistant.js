// Office assistant box on the CRM dashboard. Talks to /api/crm/assistant (Claude, read-only).
(function () {
  const KEY = "crmAssistantChat";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SUGGEST = ["What's on the schedule tomorrow?", "Which jobs are ready to invoice?", "Who owes us money over 30 days?", "How many loads are left on the dump truck board?", "Revenue by person this month"];

  // Small, safe markdown: bold, bullets, numbered lists, line breaks, and links to CRM pages only.
  function md(text) {
    const inline = (t) => esc(t)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((#\/[\w\-/?=&.%]+)\)/g, '<a href="$2">$1</a>')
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
  function save(msgs) { try { sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30))); } catch (e) {} }

  function mount(el, { api }) {
    if (!el) return;
    let msgs = load(), busy = false;
    el.innerHTML = `<div class="card asst"><h3>Office assistant<button type="button" class="btn small ghost act" data-clear hidden>New chat</button></h3>
      <div class="asst-log" aria-live="polite"></div>
      <div class="asst-chips"></div>
      <form class="asst-in"><textarea class="i" rows="1" placeholder="Ask about jobs, the schedule, invoices, permits… or ask for a draft text" aria-label="Ask the office assistant"></textarea>
        <button class="btn primary" type="submit">Ask</button></form>
      <p class="mini asst-foot">Looks things up in the CRM and Permit Progress. It can't change anything. Check anything important before you act on it.</p></div>`;
    const log = el.querySelector(".asst-log"), chips = el.querySelector(".asst-chips"), form = el.querySelector("form"), ta = form.querySelector("textarea"), clr = el.querySelector("[data-clear]");

    function render() {
      log.innerHTML = msgs.map((m, i) => m.role === "user"
        ? `<div class="am u"><div class="bub">${esc(m.content)}</div></div>`
        : `<div class="am a"><div class="bub">${md(m.content)}${m.looked_at && m.looked_at.length ? `<small class="lk">Looked at: ${esc(m.looked_at.join(", "))}</small>` : ""}
            <button type="button" class="btn small ghost cp" data-copy="${i}">Copy${/Draft:/i.test(m.content) ? " draft" : ""}</button></div></div>`).join("")
        + (busy ? `<div class="am a"><div class="bub typing"><span></span><span></span><span></span></div></div>` : "");
      chips.innerHTML = msgs.length ? "" : SUGGEST.map((s) => `<button type="button" class="chip">${esc(s)}</button>`).join("");
      clr.hidden = !msgs.length;
      log.hidden = !msgs.length && !busy;
      log.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(draftOf(msgs[+b.dataset.copy].content)); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); } catch (e) {}
      }));
      chips.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => ask(c.textContent)));
      log.scrollTop = log.scrollHeight;
    }
    async function ask(q) {
      q = String(q || "").trim(); if (!q || busy) return;
      msgs.push({ role: "user", content: q }); busy = true; ta.value = ""; render();
      try {
        const r = await api("/assistant", { method: "POST", body: { messages: msgs.map(({ role, content }) => ({ role, content })) } });
        msgs.push({ role: "assistant", content: r.reply, looked_at: r.looked_at });
      } catch (e) {
        msgs.push({ role: "assistant", content: "Sorry, something went wrong: " + (e.message || "try again.") });
      }
      busy = false; save(msgs); render(); ta.focus();
    }
    form.addEventListener("submit", (e) => { e.preventDefault(); ask(ta.value); });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(ta.value); } });
    ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 160) + "px"; });
    clr.addEventListener("click", () => { msgs = []; save(msgs); render(); ta.focus(); });
    render();
  }
  window.Assistant = { mount };
})();
