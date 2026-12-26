/* Take payment on a job: the customer taps a card on this phone (Septic Team app, Stripe Tap to Pay), or scans a code and pays on their own phone. */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const usd = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cap = window.Capacitor;
  const plugin = () => (cap && cap.isNativePlatform && cap.isNativePlatform() && cap.isPluginAvailable && cap.isPluginAvailable("TapToPay") ? (cap.Plugins.TapToPay || cap.registerPlugin("TapToPay")) : null);
  const css = `.tpamt{font-family:'Fraunces',Georgia,serif;font-size:2.6rem;font-weight:700;color:var(--forest);line-height:1.1;text-align:center;margin:2px 0}
.tpsub{text-align:center;color:var(--muted);margin:0 0 14px}.tpgo{width:100%;min-height:58px;font-size:1.1rem}
.tptest{background:var(--amber-soft);color:#6b4a00;font-weight:700;border-radius:10px;padding:10px 12px;margin-bottom:12px;text-align:center}
.tpqr{width:min(230px,70vw);margin:10px auto;background:#fff;padding:10px;border:1px solid var(--line);border-radius:14px}.tpqr svg{display:block;width:100%;height:auto}
.tpor{display:flex;align-items:center;gap:10px;color:var(--muted);font-weight:700;margin:16px 0 4px}.tpor:before,.tpor:after{content:"";flex:1;height:1px;background:var(--line)}
.tpok{text-align:center;padding:8px 0}.tpok i{display:flex;width:68px;height:68px;margin:0 auto 10px;border-radius:50%;background:var(--lime);color:var(--forest);align-items:center;justify-content:center;font-style:normal;font-size:2.2rem;font-weight:800}
.paynow{display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:var(--lime-soft);border:1px solid #cfe3ae;border-radius:14px;padding:12px 14px;margin-bottom:12px}.paynow .sp{flex:1;min-width:130px}
.paynow b{display:block;font-size:1.35rem;color:var(--forest)}.paynow small{color:var(--muted);font-weight:700}`;
  const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);

  let qrLoad;
  const qrLib = () => (window.qrcode ? Promise.resolve() : (qrLoad ||= new Promise((ok, no) => { const s = document.createElement("script"); s.src = "/inventory/vendor/qrcode.js"; s.onload = ok; s.onerror = () => { qrLoad = null; no(new Error("The code couldn't load.")); }; document.head.appendChild(s); })));

  // The amount-due strip near the top of a job.
  const strip = (p) => (!p ? "" : p.paid ? `<div class="paynow"><div class="sp"><small>Paid in full</small></div></div>` : p.due < 0.5 ? "" : `<div class="paynow"><div class="sp"><small>${p.deposit ? "Deposit due" : "Amount due"}</small><b>${usd(p.due)}</b></div><button type="button" class="btn primary" data-takepay>Take payment</button></div>`);

  async function open(j, { api, sheet, toast, reload }) {
    let d;
    try { d = await api(`/jobs/${j.id}/tap`); } catch (e) { return toast(e.message, 6000); }
    if (d.due < 0.5) return toast("Nothing is owed on this job.");
    const P = plugin();
    let phone = null;
    if (P && d.mode !== "off") { try { phone = await P.support(); } catch { phone = null; } }
    const test = d.mode === "test";
    const canTap = phone && phone.supported && (test || !phone.simulated);
    const why = d.mode === "off" ? "" : !P ? (cap && cap.isNativePlatform && cap.isNativePlatform() ? "Card taps aren't in this version of the app yet." : "To take a card tap, open this job in the Septic Team app on an Android phone.")
      : !phone ? "Card taps didn't start on this phone. Close the app and open it again." : !phone.supported ? phone.reason : phone.simulated && !test ? "This is the test copy of the app, so it can't take real cards." : "";
    let full = false, busy = false, shut = () => {}, paid = false;
    const due = () => (full ? d.balance : d.due);
    sheet(`Take payment · job #${j.job_no}`, `<div data-tp></div>`, { onOpen: (form, close) => {
      const box = form.querySelector("[data-tp]"); shut = close;
      const done = (r) => {
        paid = true;
        box.innerHTML = `${r.test ? `<div class="tptest">Practice payment. No card was charged and nothing was recorded.</div>` : ""}<div class="tpok"><i>✓</i><h2>${usd(r.charged / 100)} paid</h2>
          <p>${esc(r.card)}${r.fee ? `<br><span class="mini">${usd((r.charged - r.fee) / 100)} plus a ${usd(r.fee / 100)} card fee</span>` : ""}</p>${r.test ? "" : `<p class="mini">${r.left > 0.005 ? `${usd(r.left)} is still owed. ` : ""}It's on the job. The office has been told.</p>`}</div>
          <button type="button" class="btn primary tpgo" data-fin>Done</button>`;
        box.querySelector("[data-fin]").onclick = () => { close(); reload(); };
      };
      const draw = (msg) => {
        box.innerHTML = `${test && canTap ? `<div class="tptest">Practice mode. Card taps don't charge anyone.</div>` : ""}
          <div class="tpamt">${usd(due())}</div><p class="tpsub">${d.deposit && !full ? "Deposit due" : "Amount due"}</p>
          ${d.deposit && d.balance - d.due >= 0.5 ? `<label class="check" style="justify-content:center;margin:-6px 0 14px"><input type="checkbox" data-full ${full ? "checked" : ""}> Pay the full ${usd(d.balance)} instead</label>` : ""}
          ${msg ? `<div class="err" role="alert" style="margin:0 0 12px">${esc(msg)}</div>` : ""}
          ${canTap ? `<button type="button" class="btn primary tpgo" data-tap ${busy ? "disabled" : ""}>${busy ? "Getting ready…" : "Tap a card"}</button>
            <p class="mini" style="text-align:center">Card, Apple Pay or Google Pay.${d.fee_pct && !(phone && phone.simulated) ? ` Tell the customer first: credit cards add a ${esc(d.fee_pct)}% fee. Debit cards have no fee.` : ""}</p>` : why ? `<p class="mini" style="text-align:center">${esc(why)}</p>` : ""}
          ${d.pay_url ? `${canTap ? `<div class="tpor">or</div>` : ""}<p style="text-align:center;margin:6px 0 0"><b>Customer scans this to pay on their phone</b></p><div class="tpqr" data-qr></div>
            <p class="mini" style="text-align:center">${test ? "This code takes a real payment. " : ""}Any card, Apple Pay, Google Pay or bank transfer. It goes on the job by itself.</p>` : ""}`;
        const f = box.querySelector("[data-full]"); if (f) f.onchange = () => { full = f.checked; draw(); };
        const t = box.querySelector("[data-tap]"); if (t) t.onclick = tap;
        const q = box.querySelector("[data-qr]");
        if (q) qrLib().then(() => { const c = window.qrcode(0, "M"); c.addData(d.pay_url + (full && d.deposit ? "?full=1" : "")); c.make(); q.innerHTML = c.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); q.setAttribute("role", "img"); q.setAttribute("aria-label", "Payment code"); }).catch((e) => { q.textContent = e.message; });
      };
      // Whatever the phone thinks happened, Stripe has the last word: ask before saying it failed, so no one is charged twice.
      const settle = async (id) => { for (let i = 0; i < 4; i++) { try { return await api(`/jobs/${j.id}/tap/done`, { method: "POST", body: { id } }); } catch (e) { if (i === 3) throw e; await new Promise((r) => setTimeout(r, 2500)); } } };
      const tap = async () => {
        if (busy) return; busy = true; draw();
        let s = null, err = null;
        try {
          s = await api(`/jobs/${j.id}/tap`, { method: "POST", body: { full, expected: Math.round(due() * 100), simulated: !!phone.simulated } });
          if (s.already) { busy = false; return done(s); }
          await P.pay({ id: s.id, clientSecret: s.client_secret, location: s.location, notice: s.notice || "", mode: s.mode, jobId: String(j.id) });
        } catch (e) { err = e; }
        busy = false;
        if (!s) return draw(err.message);
        try {
          const r = await settle(s.id);
          if (r.status === "succeeded") return done(r);
          if (r.status === "processing") return draw("The card is still going through. Wait a minute, then open Take payment again to see if it's done. Don't charge it again.");
        } catch { return draw("I couldn't check with Stripe whether that went through. Get a signal and open Take payment again before you charge another card."); }
        draw(err && err.code === "canceled" ? "" : (err && err.message) || "That card didn't go through. Try another card.");
      };
      draw();
      // Watch for the customer paying on their own phone with the code.
      const watch = setInterval(async () => {
        if (!box.isConnected) return clearInterval(watch);
        if (busy || paid || document.hidden) return;
        let n; try { n = await api(`/jobs/${j.id}/tap`); } catch { return; }
        if (busy || paid || !box.isConnected || n.balance > d.balance - 0.5) return;
        paid = true; clearInterval(watch);
        box.innerHTML = `<div class="tpok"><i>✓</i><h2>${usd(d.balance - n.balance)} paid</h2><p class="mini">${n.balance > 0.005 ? `${usd(n.balance)} is still owed. ` : ""}Paid on the customer's phone. It's on the job.</p></div><button type="button" class="btn primary tpgo" data-fin>Done</button>`;
        box.querySelector("[data-fin]").onclick = () => { close(); reload(); };
      }, 5000);
      form.addEventListener("click", (e) => { if (paid && e.target.closest("[data-close]")) reload(); });
    } });
    return shut;
  }

  /* ---------- More → Payments: the switch ---------- */
  const settings = (t) => `<form id="tapcfg" style="border-top:1px solid var(--line,#E3E8DA);margin-top:12px;padding-top:12px"><b>Take payments on site (Tap to Pay)</b>
      <p class="mini" style="margin:4px 0 8px">Crews open a job and tap <b>Take payment</b>. On an Android phone with the Septic Team app the customer taps their card on it. On any phone the customer can scan a code instead. Choose who can do this in Staff → Access → "Take payments on site".</p>
      <label class="f">Card taps</label><select class="i" name="mode" style="max-width:320px">${[["off", "Off (the scan code still works)"], ["test", "Practice: no real charges" + (t.test_key ? "" : " (needs a test key)")], ["live", "On: real charges"]].map(([v, l]) => `<option value="${v}" ${t.mode === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${t.test_key ? "" : `<p class="mini">For practice, copy your Stripe <b>test</b> secret key into the Cloudflare secret <code>STRIPE_TEST_SECRET_KEY</code>.</p>`}
      <p class="mini">Turning it on needs your live Stripe key to have <b>Terminal: Write</b> (Stripe → Developers → API keys).</p>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label class="check"><input type="checkbox" name="fee" ${t.fee ? "checked" : ""}> Add the card fee to tapped credit cards</label>
        <input class="i" type="number" name="pct" min="0.1" max="3" step="0.1" value="${esc(t.pct)}" style="width:90px" aria-label="Fee percent"> %
        <button class="btn small primary">Save</button></div>
      <p class="mini" style="margin-top:6px">A card fee can't be more than the card costs you. Tapped cards cost less than online ones (about 2.7% plus 15¢), so this is set apart from the online fee.</p></form>`;
  function wireSettings({ api, toast, done }) {
    const f = document.getElementById("tapcfg"); if (!f) return;
    f.addEventListener("submit", async (e) => {
      e.preventDefault(); const b = f.querySelector("button"); b.disabled = true;
      try { await api("/tap/settings", { method: "PUT", body: { mode: f.mode.value, fee: f.fee.checked, pct: Number(f.pct.value) } }); toast("Saved"); done(); }
      catch (x) { toast(x.message, 8000); b.disabled = false; }
    });
  }
  window.TakePay = { open, strip, settings, wireSettings };
})();
