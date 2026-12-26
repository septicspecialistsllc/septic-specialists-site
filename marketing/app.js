/* Septic Specialists – Marketing: results, leads, reviews, posts and connections. Talks to /api/marketing/* (worker/marketing.js). */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const money2 = (n) => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (n) => (Number(n) || 0).toLocaleString("en-US");
  const day = (s) => (s ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T12:00:00Z" : String(s).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z")).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" }) : "");
  const dayt = (s) => (s ? new Date(String(s).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z")).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) : "");
  // A local date-time with no zone (Google Ads reports in the account's own time zone): show it as written.
  const local = (s) => { const m = String(s || "").match(/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/); if (!m) return s || ""; const h = +m[4]; return `${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m[2] - 1]} ${+m[3]}, ${h % 12 || 12}:${m[5]} ${h < 12 ? "AM" : "PM"}`; };
  let ME = null, seq = 0;
  let DAYS = (() => { try { return Number(localStorage.getItem("mkDays")) || 30; } catch { return 30; } })();
  async function api(path, { method = "GET", body, raw } = {}) {
    const res = await fetch("/api/marketing" + path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: raw || (body ? JSON.stringify(body) : undefined) });
    let d = {}; try { d = await res.json(); } catch {}
    if (res.status === 401) { location.href = "/portal/"; throw new Error("Please log in."); }
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  function toast(m, ms = 3500) { const t = document.createElement("div"); t.className = "toast"; t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), ms); }
  const TABS = [["#/", "dash", "Results"], ["#/leads", "leads", "Leads"], ["#/reviews", "reviews", "Reviews"], ["#/posts", "posts", "Posts"], ["#/connect", "connect", "Connect"]];
  const shell = (on, inner) => { $app.innerHTML = `<header class="top"><a class="home" href="/portal/" aria-label="Back to the portal">‹</a><div class="brand">Septic Specialists<small>Marketing</small></div><div class="spacer"></div><div class="who">${esc(ME ? ME.user.name : "")}</div></header>
    <div class="pl">${inner}</div><nav class="bot">${TABS.map(([h, k, l]) => `<a href="${h}" class="${on === k ? "on" : ""}">${l}</a>`).join("")}</nav>`; };
  const spin = `<div class="loading"><div class="spin"></div></div>`;
  const act = (el, fn) => el && el.addEventListener("click", async () => { if (el.disabled) return; el.disabled = true; try { await fn(); } catch (e) { toast(e.message, 6000); } finally { el.disabled = false; } });
  const q = (s) => $app.querySelector(s), qa = (s) => [...$app.querySelectorAll(s)];
  const rangeBar = () => `<div class="range">${[[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "12 months"]].map(([d, l]) => `<button data-days="${d}" class="${DAYS === d ? "on" : ""}">${l}</button>`).join("")}</div>`;
  const wireRange = (again) => qa("[data-days]").forEach((b) => b.addEventListener("click", () => { DAYS = +b.dataset.days; try { localStorage.setItem("mkDays", DAYS); } catch {} again(); }));
  const notConn = (what, how) => `<p class="off">${what} isn't connected yet. ${ME.user.admin ? `<a href="#/connect">${how || "Connect it"}</a>` : "Ask an admin to connect it."}</p>`;
  const errLine = (x) => `<p class="off" style="color:var(--red)">${esc(x.error)}</p>`;
  const chTag = (c) => `<span class="tag ${/Google Ads|LSA/.test(c) ? "ads" : /Facebook/.test(c) ? "fb" : /Not tracked|Direct/.test(c || "") ? "none" : ""}">${esc(c || "Not tracked")}</span>`;

  /* ---------- results ---------- */
  async function showDash(n, fresh) {
    shell("dash", `<h1>Marketing results</h1>${rangeBar()}${spin}`);
    const d = await api(`/dashboard?days=${DAYS}${fresh ? "&fresh=1" : ""}`); if (n !== seq) return;
    const g = d.google || {}, m = d.meta || {}, L = d.leads || { total: 0, by: {} }, gp = ME.google.picks || {}, mp = ME.meta.picks || {};
    const ads = g.ads && g.ads.ok ? g.ads : null, lsa = g.lsa && g.lsa.ok ? g.lsa : null, fbads = m.fbads && m.fbads.ok ? m.fbads : null;
    const spend = (ads ? ads.cost : 0) + (fbads ? fbads.cost : 0);
    const by = L.by || {}, sumOf = (re, k) => Object.entries(by).filter(([c]) => re.test(c)).reduce((t, [, v]) => t + (v[k] || 0), 0);
    const adLeads = sumOf(/Google Ads/, "leads") + (lsa ? lsa.count : 0) + sumOf(/Facebook \/ Instagram ads/, "leads") + (fbads ? fbads.leads : 0);
    const booked = Object.values(by).reduce((t, v) => t + v.booked, 0), value = Object.values(by).reduce((t, v) => t + v.value, 0);
    const kpi = (v, l, s) => `<div class="kpi"><b>${v}</b><span>${l}</span>${s ? `<small>${s}</small>` : ""}</div>`;
    const card = (lg, cls, title, body) => `<div class="card"><div class="ch"><span class="lg ${cls}">${lg}</span><h3>${title}</h3></div>${body}</div>`;
    const tiles = (arr) => `<div class="mini3">${arr.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join("")}</div>`;
    shell("dash", `<h1>Marketing results</h1><p class="lead">${esc(day(d.from))} – ${esc(day(d.to))} · <button class="linkbtn" id="fresh">Refresh</button></p>${rangeBar()}
      <div class="kpis">${kpi(num(L.total + (lsa ? lsa.count : 0)), "Leads", "Website, chat, online booking" + (lsa ? " and LSA" : ""))}
        ${kpi(spend ? money(spend) : "—", "Ad spend", [ads ? "Google" : "", fbads ? "Facebook" : ""].filter(Boolean).join(" + ") || "No ad account connected")}
        ${kpi(spend && adLeads ? money2(spend / adLeads) : "—", "Cost per ad lead", adLeads ? `${adLeads} leads from ads` : "")}
        ${kpi(num(booked), "Booked jobs", value ? money(value) + " in estimates/invoices" : "From tracked leads")}
        ${g.gbp && g.gbp.ok ? kpi(num(g.gbp.calls), "Calls from Google profile") : ""}</div>
      ${card("W", "w", "Leads by where they came from", Object.keys(by).length ? `<div class="tw"><table class="t"><thead><tr><th>Channel</th><th class="n">Leads</th><th class="n">Booked</th><th class="n">Booked value</th></tr></thead><tbody>
          ${Object.entries(by).sort((a, b) => b[1].leads - a[1].leads).map(([c, v]) => `<tr><td>${chTag(c)}</td><td class="n">${v.leads}</td><td class="n">${v.booked}</td><td class="n">${v.value ? money(v.value) : "—"}</td></tr>`).join("")}</tbody></table></div>
          <p class="mini" style="margin-top:8px">Counted from the website's own forms. Phone calls aren't included until call tracking is set up. <a href="#/leads">See every lead</a></p>`
        : `<p class="off">No website leads in this period yet. Each new form, chat request and online booking shows up here with where the visitor came from.</p>`)}
      ${card("G", "g", "Google Ads", !gp.ads ? notConn("Google Ads", "Connect Google and pick the ad account") : !g.ads ? spin : !ads ? errLine(g.ads) : `${tiles([[money(ads.cost), "Spent"], [num(ads.clicks), "Clicks"], [num(ads.calls), "Calls from ads"], [num(Math.round(ads.conversions)), "Conversions"], [ads.clicks ? money2(ads.cost / ads.clicks) : "—", "Per click"]])}
          ${ads.campaigns.length ? `<div class="tw" style="margin-top:10px"><table class="t"><thead><tr><th>Campaign</th><th class="n">Spent</th><th class="n">Clicks</th><th class="n">Calls</th><th class="n">Conv.</th></tr></thead><tbody>${ads.campaigns.map((c) => `<tr><td>${esc(c.name)}${c.type === "LOCAL_SERVICES" ? ' <span class="tag">LSA</span>' : ""}${c.status !== "ENABLED" ? ` <small>${esc(c.status.toLowerCase())}</small>` : ""}</td><td class="n">${money2(c.cost)}</td><td class="n">${num(c.clicks)}</td><td class="n">${num(c.calls)}</td><td class="n">${Math.round(c.conversions)}</td></tr>`).join("")}</tbody></table></div>` : ""}`)}
      ${card("L", "l", "Local Services Ads (Google Guaranteed)", !gp.ads ? notConn("Local Services Ads", "Connect Google") : !g.lsa ? "" : !lsa ? errLine(g.lsa) : `${tiles([[num(lsa.count), "LSA leads"], [num(lsa.charged), "Charged"], [ads && ads.lsa_cost ? money(ads.lsa_cost) : "—", "LSA spend"], [ads && ads.lsa_cost && lsa.charged ? money2(ads.lsa_cost / lsa.charged) : "—", "Per charged lead"]])}
          ${lsa.leads.length ? `<div class="tw" style="margin-top:10px"><table class="t"><thead><tr><th>When</th><th>Type</th><th>Who</th><th>Status</th></tr></thead><tbody>${lsa.leads.slice(0, 25).map((l) => `<tr><td>${esc(local(l.at))}</td><td>${esc(String(l.type || "").toLowerCase())}</td><td>${esc(l.name || "")} ${esc(l.phone || "")}</td><td>${esc(String(l.status || "").toLowerCase().replace(/_/g, " "))}${l.charged ? ' <span class="tag">charged</span>' : ""}</td></tr>`).join("")}</tbody></table></div>` : ""}`)}
      ${card("B", "b", "Google Business Profile", !gp.gbp ? notConn("Business Profile", "Connect Google and pick the location") : !g.gbp ? spin : !g.gbp.ok ? errLine(g.gbp) : tiles([[num(g.gbp.views), "Times shown"], [num(g.gbp.calls), "Calls"], [num(g.gbp.website), "Website clicks"], [num(g.gbp.directions), "Directions"], [g.gbp.rating ? `${g.gbp.rating.toFixed(1)}★` : "—", `${num(g.gbp.reviews)} reviews`]]))}
      ${card("f", "f", "Facebook & Instagram", !mp.page ? notConn("Facebook", "Connect Facebook and pick the Page") : !m.fb ? spin : !m.fb.ok ? errLine(m.fb) : tiles([[num(m.fb.followers), "Facebook followers"], [m.fb.rating ? `${m.fb.rating.toFixed(1)}★` : "—", `${num(m.fb.reviews)} ratings`], ...(m.fb.ig && !m.fb.ig.error ? [[num(m.fb.ig.followers), "Instagram followers"]] : [])])
          + (mp.ad ? (fbads ? `<div style="margin-top:10px">${tiles([[money(fbads.cost), "Facebook ad spend"], [num(fbads.clicks), "Clicks"], [num(fbads.leads), "Lead forms"], [num(fbads.reach), "People reached"]])}</div>` : m.fbads ? errLine(m.fbads) : "") : "")) }
      ${card("A", "a", "Website (Google Analytics)", !gp.ga ? notConn("Google Analytics", "Connect Google and pick the property") : !g.ga ? spin : !g.ga.ok ? errLine(g.ga) : `${tiles([[num(g.ga.sessions), "Visits"], [num(g.ga.users), "Visitors"], [num(g.ga.key_events), "Key events"]])}
          <div class="tw" style="margin-top:10px"><table class="t"><thead><tr><th>Came from</th><th class="n">Visits</th><th class="n">Key events</th></tr></thead><tbody>${g.ga.rows.map((r) => `<tr><td>${esc(r.channel)}</td><td class="n">${num(r.sessions)}</td><td class="n">${num(r.key_events)}</td></tr>`).join("")}</tbody></table></div>`)}
      ${card("S", "s", "What people search (Search Console)", !gp.sc ? notConn("Search Console", "Connect Google and pick the site") : !g.sc ? spin : !g.sc.ok ? errLine(g.sc) : g.sc.rows.length ? `<div class="tw"><table class="t"><thead><tr><th>Search</th><th class="n">Clicks</th><th class="n">Shown</th><th class="n">Avg. position</th></tr></thead><tbody>${g.sc.rows.map((r) => `<tr><td>${esc(r.query)}</td><td class="n">${num(r.clicks)}</td><td class="n">${num(r.impressions)}</td><td class="n">${r.position}</td></tr>`).join("")}</tbody></table></div>` : `<p class="off">No search data for these dates yet.</p>`)}
      <p class="mini">Updated ${esc(dayt(d.at))}. Numbers are kept for 30 minutes; Refresh gets them again.</p>`);
    wireRange(() => route()); act(q("#fresh"), () => showDash(seq, true));
  }

  /* ---------- leads ---------- */
  async function showLeads(n) {
    shell("leads", `<h1>Leads</h1>${rangeBar()}${spin}`);
    const d = await api(`/leads?days=${DAYS}`); if (n !== seq) return;
    const STAT = ["new", "contacted", "booked", "not a fit", "spam"];
    shell("leads", `<h1>Leads</h1><p class="lead">Every website form, chat request and online booking, with where the visitor came from and the job it became.</p>${rangeBar()}
      <input class="i" id="lf" type="search" placeholder="Search name, phone, town or channel" style="margin-bottom:12px">
      <div class="card" id="ll">${d.leads.length ? "" : `<p class="off">No leads in this period. New ones show up here as they come in.</p>`}</div>`);
    const draw = (f) => {
      const list = d.leads.filter((l) => !f || `${l.name} ${l.phone} ${l.email} ${l.address} ${l.channel} ${l.service}`.toLowerCase().includes(f));
      if (!d.leads.length) return;
      q("#ll").innerHTML = list.map((l) => `<div class="lead-row"><div class="r"><b>${esc(l.name || "No name")}</b><small>${esc(dayt(l.created_at))}</small></div>
        <div style="margin:4px 0">${chTag(l.channel)} <small>${esc(l.source || "")}${l.service ? " · " + esc(l.service) : ""}</small></div>
        <small>${l.phone ? `<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a> · ` : ""}${l.email ? esc(l.email) + " · " : ""}${esc(l.address || "")}</small>
        ${l.details ? `<div class="mini" style="margin-top:4px">${esc(String(l.details).slice(0, 220))}</div>` : ""}
        <div class="btns" style="align-items:center">${l.job_id ? `<a class="btn small ghost" href="/crm/#/job/${l.job_id}">Job #${esc(l.job_no)} · ${esc(l.job_status || "")}${l.job_total ? " · " + money(l.job_total) : ""}</a>` : `<small>${l.sm8_uuid ? "Job not synced yet" : "No job made"}</small>`}
          <select class="st" data-st="${l.id}" aria-label="Lead status">${STAT.map((s) => `<option ${s === l.status ? "selected" : ""}>${s}</option>`).join("")}</select>
          ${l.attr && (l.attr.utm_campaign || l.attr.landing) ? `<small>${l.attr.utm_campaign ? "Campaign: " + esc(l.attr.utm_campaign) + " · " : ""}${l.attr.landing ? "Landed on " + esc(String(l.attr.landing).split("?")[0]) : ""}</small>` : ""}</div></div>`).join("") || `<p class="off">No one matches.</p>`;
      qa("[data-st]").forEach((s) => s.addEventListener("change", async () => { try { await api(`/leads/${s.dataset.st}`, { method: "PUT", body: { status: s.value } }); toast("Saved"); } catch (e) { toast(e.message); } }));
    };
    draw(""); q("#lf").addEventListener("input", (e) => draw(e.target.value.trim().toLowerCase()));
    wireRange(() => route());
  }

  /* ---------- reviews ---------- */
  async function showReviews(n) {
    shell("reviews", `<h1>Reviews</h1>${spin}`);
    const d = await api("/reviews"); if (n !== seq) return;
    const gp = ME.google.picks || {}, mp = ME.meta.picks || {};
    const stars = (k) => (k ? `<span class="stars" aria-label="${k} stars">${"★".repeat(k)}${"☆".repeat(5 - k)}</span>` : "");
    const head = `<div class="kpis">${d.google.ok ? `<div class="kpi"><b>${d.google.rating ? d.google.rating.toFixed(1) + "★" : "—"}</b><span>Google · ${num(d.google.total)} reviews</span></div>` : ""}
      <div class="kpi"><b>${d.items.filter((r) => !r.reply).length}</b><span>Waiting for a reply</span></div></div>`;
    shell("reviews", `<h1>Reviews</h1><p class="lead">Google and Facebook in one list. Replies are written with AI help and posted only when you press Post.</p>
      ${!gp.gbp ? notConn("Google Business Profile") : d.google.ok ? "" : errLine(d.google)}${!mp.page ? notConn("Facebook") : d.facebook.ok ? "" : errLine(d.facebook)}
      ${head}<div class="range"><button class="on" data-f="all">All</button><button data-f="open">Needs a reply</button><button data-f="low">3 stars or less</button></div>
      <div class="card" id="rl"></div>`);
    let filt = "all";
    const draw = () => {
      const list = d.items.filter((r) => filt === "all" || (filt === "open" ? !r.reply : (r.stars && r.stars <= 3) || r.recommends === "negative"));
      q("#rl").innerHTML = list.map((r, i) => `<div class="rev"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><div><span class="tag ${r.where === "google" ? "ads" : "fb"}">${r.where === "google" ? "Google" : "Facebook"}</span> <b>${esc(r.who || (r.where === "facebook" ? "Facebook user" : "Customer"))}</b> ${stars(r.stars)}${r.recommends ? ` <small>${r.recommends === "positive" ? "recommends" : "doesn't recommend"}</small>` : ""}</div><small>${esc(day(r.at))}</small></div>
        <div style="margin-top:6px;white-space:pre-wrap">${esc(r.text) || '<span class="off">(rating only, no text)</span>'}</div>
        ${r.reply ? `<div class="reply"><b>Our reply</b> <small>${esc(day(r.reply.at))}</small><div style="white-space:pre-wrap">${esc(r.reply.text)}</div></div>` : ""}
        <div data-box="${i}"></div><div class="btns">${r.id ? `<button class="btn small ${r.reply ? "ghost" : "primary"}" data-rp="${i}">${r.reply ? "Edit reply" : "Reply"}</button>` : `<small class="off">Reply to this one on the Facebook Page.</small>`}</div></div>`).join("") || `<p class="off">${d.items.length ? "Nothing here." : "No reviews to show yet."}</p>`;
      qa("[data-rp]").forEach((b) => b.addEventListener("click", () => replyBox(list[+b.dataset.rp], q(`[data-box="${b.dataset.rp}"]`), b)));
    };
    qa("[data-f]").forEach((b) => b.addEventListener("click", () => { filt = b.dataset.f; qa("[data-f]").forEach((x) => x.classList.toggle("on", x === b)); draw(); }));
    draw();
  }
  function replyBox(r, box, btn) {
    btn.hidden = true;
    box.innerHTML = `<label class="f">Your reply</label><textarea class="i" rows="4" maxlength="4000">${esc(r.reply ? r.reply.text : "")}</textarea>
      <input class="i" placeholder="Anything the reply should mention? (optional, e.g. Tyler did the pump-out)" style="margin-top:8px" maxlength="300">
      <div class="btns"><button class="btn small ghost" data-ai>✨ Write it for me</button><span style="flex:1"></span><button class="btn small ghost" data-x>Cancel</button><button class="btn small primary" data-go>Post reply</button></div>`;
    const ta = box.querySelector("textarea"), hint = box.querySelector("input");
    act(box.querySelector("[data-ai]"), async () => { const x = await api("/reviews/draft", { method: "POST", body: { text: r.text, stars: r.stars, recommends: r.recommends, who: r.who, hint: hint.value } }); ta.value = x.draft; ta.focus(); });
    box.querySelector("[data-x]").addEventListener("click", () => { box.innerHTML = ""; btn.hidden = false; });
    act(box.querySelector("[data-go]"), async () => { await api("/reviews/reply", { method: "POST", body: { where: r.where, id: r.id, text: ta.value } }); toast("Reply posted"); route(); });
    if (!r.reply && ME.ai) box.querySelector("[data-ai]").click(); else ta.focus();
  }

  /* ---------- posts ---------- */
  async function showPosts(n) {
    shell("posts", `<h1>Posts</h1>${spin}`);
    const d = await api("/posts"); if (n !== seq) return;
    const gp = ME.google.picks || {}, mp = ME.meta.picks || {};
    const where = [["gbp", "Google Business Profile", !!gp.gbp], ["fb", "Facebook", !!mp.page], ["ig", `Instagram${mp.ig ? " @" + mp.ig.username : ""}`, !!(mp.page && mp.ig)]];
    shell("posts", `<h1>Posts</h1><p class="lead">Write once, post to Google and Facebook/Instagram together.</p>
      <div class="card"><h3>New post</h3>
        <label class="f">What's it about? <span class="mini" style="font-weight:400">A few words; AI writes the post.</span></label><input class="i" id="topic" placeholder="e.g. drain field we finished in Orange Park; signs your tank needs pumping before the holidays" maxlength="500">
        <div class="btns"><button class="btn small primary" id="ai">✨ Write the post</button></div>
        <label class="f">Post</label><textarea class="i" id="txt" rows="7" maxlength="1500" placeholder="Write the post, or let AI write it from the topic above"></textarea>
        <label class="f">Photo <span class="mini" style="font-weight:400">(Instagram needs one; job photos and Higgsfield images work great)</span></label>
        <input class="i" type="file" id="ph" accept="image/*"><img class="post-prev" id="pv" hidden alt="">
        <label class="f">Button on the Google post</label><select class="i" id="cta"><option value="CALL">Call now</option><option value="LEARN_MORE">Learn more (website)</option><option value="BOOK">Book (online booking page)</option><option value="">No button</option></select>
        <label class="f">Post to</label><div class="to3">${where.map(([k, l, ok]) => `<label${ok ? "" : ` title="Not connected"`}><input type="checkbox" value="${k}" ${ok ? (k === "ig" ? "" : "checked") : "disabled"}> ${esc(l)}${ok ? "" : " (not connected)"}</label>`).join("")}</div>
        <div class="btns"><button class="btn primary" id="go">Post now</button></div><div id="res"></div></div>
      <div class="card"><h3>Posted</h3>${d.posts.length ? d.posts.map((p) => `<div class="rev"><div style="display:flex;justify-content:space-between;gap:8px"><small>${esc(dayt(p.created_at))} · ${esc(p.created_by || "")}</small>
          <span>${Object.entries(p.results).map(([k, r]) => `<span class="tag ${r.ok ? "" : "none"}" title="${esc(r.error || "")}">${{ gbp: "Google", fb: "Facebook", ig: "Instagram" }[k]} ${r.ok ? "✓" : "✗"}</span>`).join(" ")}</span></div>
          <div style="display:flex;gap:10px;margin-top:6px">${p.photo_url ? `<img src="${esc(p.photo_url)}" alt="" style="width:64px;height:64px;object-fit:cover;border-radius:8px;flex:none">` : ""}<div style="white-space:pre-wrap">${esc(p.text.slice(0, 280))}${p.text.length > 280 ? "…" : ""}</div></div></div>`).join("") : `<p class="off">Nothing posted from here yet.</p>`}</div>`);
    let photo = null;
    q("#ph").addEventListener("change", async (e) => {
      const f0 = e.target.files[0]; if (!f0) return; let f = f0;
      // Instagram and Google take JPG: convert (and shrink) whatever the phone gave us.
      try { const bm = await createImageBitmap(f0, { imageOrientation: "from-image" }), k = Math.min(1, 2048 / Math.max(bm.width, bm.height)), c = document.createElement("canvas"); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k); c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height); const bl = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.88)); if (bl) f = new File([bl], "post.jpg", { type: "image/jpeg" }); } catch {}
      const fd = new FormData(); fd.append("photo", f);
      try { toast("Uploading the photo…"); const r = await api("/photos", { method: "POST", raw: fd }); photo = r.key; const pv = q("#pv"); pv.src = r.url; pv.hidden = false; const ig = q('.to3 input[value="ig"]'); if (ig && !ig.disabled) ig.checked = true; }
      catch (err) { toast(err.message); e.target.value = ""; }
    });
    act(q("#ai"), async () => { const x = await api("/posts/draft", { method: "POST", body: { topic: q("#topic").value, current: q("#txt").value } }); q("#txt").value = x.draft; });
    act(q("#go"), async () => {
      const to = qa(".to3 input:checked").map((x) => x.value);
      const r = await api("/posts", { method: "POST", body: { text: q("#txt").value, photo, cta: q("#cta").value, link: q("#cta").value === "BOOK" ? "https://septicspecialistsllc.com/book-pumping.html" : "https://septicspecialistsllc.com/", to } });
      const L = { gbp: "Google", fb: "Facebook", ig: "Instagram" };
      q("#res").innerHTML = Object.entries(r.results).map(([k, x]) => `<div class="${x.ok ? "okbox" : "warnbox"}">${L[k]}: ${x.ok ? "posted" + (x.link ? ` · <a href="${esc(x.link)}" target="_blank" rel="noopener">view</a>` : "") : esc(x.error)}</div>`).join("");
      if (Object.values(r.results).every((x) => x.ok)) { toast("Posted"); setTimeout(() => route(), 1500); }
    });
  }

  /* ---------- connect ---------- */
  async function showConnect(n, msg) {
    shell("connect", `<h1>Connections</h1>${spin}`);
    ME = await api("/me"); if (n !== seq) return;
    const g = ME.google, m = ME.meta, admin = ME.user.admin, origin = location.origin;
    const gSetup = `<ol class="steps">
        <li>Go to <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a> with the Google login that owns the ads and Business Profile. Create a project named "Septic Specialists".</li>
        <li><b>APIs &amp; Services → Library</b>: turn on <b>Google Ads API</b>, <b>My Business Account Management API</b>, <b>My Business Business Information API</b>, <b>Business Profile Performance API</b>, <b>Google My Business API</b>, <b>Google Analytics Data API</b>, <b>Google Analytics Admin API</b> and <b>Google Search Console API</b>.</li>
        <li><b>OAuth consent screen</b>: type External, app name "Septic Specialists Marketing", then publish it (otherwise the sign-in stops working after 7 days).</li>
        <li><b>Credentials → Create credentials → OAuth client ID</b>: Web application, redirect URI <code>${esc(origin)}/api/marketing/public/google/callback</code>.</li>
        <li>In Cloudflare (Workers &amp; Pages → septic-specialists-site → Settings → Variables and Secrets) add secrets <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code>.</li>
        <li>For Ads: in Google Ads, <b>Tools → API Center</b> (needs a free manager account) copy the <b>developer token</b>, apply for Basic access, and add it as <code>GOOGLE_ADS_DEVELOPER_TOKEN</code>.</li>
        <li>For Business Profile: Google approves API use per business. Fill in the <a href="https://developers.google.com/my-business/content/prereqs" target="_blank" rel="noopener">Business Profile API access request</a> with the project number; it takes a few days.</li></ol>`;
    const mSetup = `<ol class="steps">
        <li>Go to <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> with the Facebook login that runs the Page. <b>Create app</b> → type <b>Business</b>, name "Septic Specialists Marketing", connect it to your Business portfolio.</li>
        <li>Add <b>Facebook Login for Business</b>. Under its settings add the redirect URI <code>${esc(origin)}/api/marketing/public/meta/callback</code>.</li>
        <li>Add the <b>Instagram</b> (with Facebook login) and <b>Marketing API</b> products.</li>
        <li><b>App settings → Basic</b>: copy the App ID and App Secret. Add them in Cloudflare as <code>META_APP_ID</code> and <code>META_APP_SECRET</code>.</li>
        <li>While the app is in Development mode it works for you as the app's admin. Meta's App Review is only needed if other people will use it.</li></ol>`;
    const opt = (list, cur, val, lab) => `<option value="">— none —</option>${list.map((x) => `<option value="${esc(JSON.stringify(x))}" ${cur && val(cur) === val(x) ? "selected" : ""}>${esc(lab(x))}</option>`).join("")}`;
    shell("connect", `<h1>Connections</h1><p class="lead">Each one switches on its part of the app. The leads inbox works without any.</p>
      ${msg ? `<div class="${/connected/i.test(msg) ? "okbox" : "warnbox"}">${esc(msg)}</div>` : ""}
      <div class="card"><div class="ch"><span class="lg g">G</span><h3>Google</h3>${g.connected ? '<span class="tag">Connected</span>' : ""}</div>
        <p class="mini">Ads &amp; Local Services Ads, Business Profile (calls, reviews, posts), Analytics and Search Console. One sign-in.</p>
        ${!g.keys ? (admin ? `<div class="warnbox">One-time setup first:</div>${gSetup}` : `<p class="off">Not set up yet. Ask an admin.</p>`)
          : !g.connected ? (admin ? `<div class="btns"><a class="btn primary" href="/api/marketing/google/connect">Connect Google</a></div><p class="mini">Sign in with the Google login that owns the ads and Business Profile.</p>${g.ads_token ? "" : `<p class="mini">Google Ads also needs <code>GOOGLE_ADS_DEVELOPER_TOKEN</code> (step 6 below).</p>`}<details><summary class="mini" style="cursor:pointer">Setup steps</summary>${gSetup}</details>` : `<p class="off">Not connected. Ask an admin.</p>`)
          : `<p>Signed in as <b>${esc(g.email || "")}</b>${g.at ? ` · ${esc(day(g.at))}` : ""}</p><div class="picks" id="gp">${admin ? spin : ""}</div>
             ${admin ? `<div class="btns"><a class="btn small ghost" href="/api/marketing/google/connect">Sign in again</a><button class="btn small ghost danger" id="gdis">Disconnect</button></div>` : ""}`}</div>
      <div class="card"><div class="ch"><span class="lg f">f</span><h3>Facebook &amp; Instagram</h3>${m.connected ? '<span class="tag">Connected</span>' : ""}</div>
        <p class="mini">Facebook Page (posts, reviews, followers), Instagram posts, and Facebook ad results. One sign-in.</p>
        ${!m.keys ? (admin ? `<div class="warnbox">One-time setup first:</div>${mSetup}` : `<p class="off">Not set up yet. Ask an admin.</p>`)
          : !m.connected ? (admin ? `<div class="btns"><a class="btn primary" href="/api/marketing/meta/connect">Connect Facebook</a></div><details><summary class="mini" style="cursor:pointer">Setup steps</summary>${mSetup}</details>` : `<p class="off">Not connected. Ask an admin.</p>`)
          : `<p>Signed in as <b>${esc(m.name || "")}</b>${m.expires_at ? ` · sign in again by ${esc(day(new Date(m.expires_at).toISOString()))}` : ""}</p><div class="picks" id="mp">${admin ? spin : ""}</div>
             ${admin ? `<div class="btns"><a class="btn small ghost" href="/api/marketing/meta/connect">Sign in again</a><button class="btn small ghost danger" id="mdis">Disconnect</button></div>` : ""}`}</div>
      <div class="card" id="hatch"><div class="ch"><h3>Hatch (AI phone answering)</h3></div>${spin}</div>
      <div class="card"><h3>Track where leads come from</h3><p class="mini">The website already remembers how each visitor arrived. To tell Business Profile visitors apart from free search, set the website link on the Google profile to:</p>
        <p><code>https://septicspecialistsllc.com/?utm_source=google&amp;utm_medium=organic&amp;utm_campaign=gbp</code></p>
        <p class="mini">Google Ads clicks are recognized automatically (auto-tagging). For Facebook posts and ads, Facebook adds its own click id.</p></div>`);
    const drawHatch = (h) => {
      q("#hatch").innerHTML = `<div class="ch"><h3>Hatch (AI phone answering)</h3>${h.last ? '<span class="tag">Connected</span>' : ""}</div>
        <p class="mini">Every call Hatch answers becomes a lead here, a call-back task in the CRM and an email to the office.</p>
        ${h.last ? `<p>Last heard from Hatch: <b>${esc(dayt(h.last))}</b> · ${num(h.week)} this week</p>` : h.on ? `<p class="off">Waiting for the first call from Hatch.</p>` : `<p class="off">Not connected yet.${admin ? "" : " Ask an admin."}</p>`}
        ${h.unread ? `<div class="warnbox">${num(h.unread)} came in without a phone number or email. The office was emailed what Hatch sent.</div>` : ""}
        ${!admin ? "" : !h.address ? `<div class="btns"><button class="btn primary" id="hmake">Get the address for Hatch</button></div>` : `<label class="f" for="haddr">Private address for Hatch</label><input class="i" id="haddr" readonly value="${esc(h.address)}">
          <div class="btns"><button class="btn small primary" id="hcopy">Copy address</button><button class="btn small ghost danger" id="hnew">Make a new address</button></div>
          <ol class="steps"><li>In Hatch, open <b>Integrations</b>, then <b>Webhooks</b>, and press <b>Add Webhook</b>.</li><li>Name it "CRM calls". Trigger: <b>Assistant Conversation Completed</b>. Paste the address as the Endpoint URL and save.</li><li>Add a second one the same way with the trigger <b>Assistant Appointment Scheduled</b>.</li><li>Call the office line, let Hatch answer, and finish the call. It should show up here.</li></ol>
          <p class="mini">Treat the address like a password. A new address stops the old one.</p>`}`;
      if (!admin) return;
      const mk = async () => drawHatch(await api("/hatch/address", { method: "POST" }));
      if (q("#hmake")) act(q("#hmake"), mk);
      if (q("#hcopy")) q("#hcopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(h.address); toast("Copied"); } catch { q("#haddr").select(); toast("Press and hold to copy"); } });
      if (q("#hnew")) act(q("#hnew"), async () => { if (!confirmTap(q("#hnew"))) return; await mk(); });
    };
    api("/hatch").then((h) => { if (n === seq) drawHatch(h); }).catch((e) => { if (n === seq) q("#hatch").innerHTML = `<h3>Hatch</h3><p class="off">${esc(e.message)}</p>`; });
    if (!admin) return;
    const sel = (id, label, list, cur, val, lab, err) => `<label class="f" for="${id}">${label}</label>${err ? `<p class="off" style="color:var(--red)">${esc(err)}</p>` : ""}<select class="i" id="${id}">${opt(list, cur, val, lab)}</select>`;
    if (g.connected) {
      try {
        const o = await api("/google/options"); if (n !== seq) return; const p = g.picks || {};
        q("#gp").innerHTML = sel("g_ads", "Google Ads account", o.ads.filter((x) => !x.manager).map((x) => ({ ...x, manager: (o.ads.find((y) => y.manager) || {}).id || null })), p.ads, (x) => x.id, (x) => `${x.name} (${x.id})`, o.errors.ads)
          + sel("g_gbp", "Business Profile location", o.gbp, p.gbp, (x) => x.location, (x) => `${x.title}${x.address ? " · " + x.address : ""}`, o.errors.gbp)
          + sel("g_ga", "Google Analytics property", o.ga, p.ga, (x) => x.property, (x) => x.name, o.errors.ga)
          + sel("g_sc", "Search Console site", o.sc, p.sc, (x) => x.site, (x) => x.site, o.errors.sc)
          + `<div class="btns"><button class="btn small primary" id="gsave">Save</button></div>`;
        act(q("#gsave"), async () => { const v = (id) => (q("#" + id).value ? JSON.parse(q("#" + id).value) : null); await api("/google/picks", { method: "PUT", body: { ads: v("g_ads"), gbp: v("g_gbp"), ga: v("g_ga"), sc: v("g_sc") } }); ME = await api("/me"); toast("Saved"); });
      } catch (e) { q("#gp").innerHTML = errLine({ error: e.message }); }
      act(q("#gdis"), async () => { if (!confirmTap(q("#gdis"))) return; await api("/google/disconnect", { method: "POST" }); route(); });
    }
    if (m.connected) {
      try {
        const o = await api("/meta/options"); if (n !== seq) return; const p = m.picks || {};
        q("#mp").innerHTML = sel("m_page", "Facebook Page (and its Instagram)", o.pages, p.page, (x) => x.id, (x) => `${x.name}${x.ig ? " + Instagram @" + x.ig.username : ""}`, o.errors.pages)
          + sel("m_ad", "Facebook ad account", o.ads, p.ad, (x) => x.id, (x) => `${x.name}${x.active === false ? " (inactive)" : ""}`, o.errors.ads)
          + `<div class="btns"><button class="btn small primary" id="msave">Save</button></div>`;
        act(q("#msave"), async () => { const v = (id) => (q("#" + id).value ? JSON.parse(q("#" + id).value) : null); await api("/meta/picks", { method: "PUT", body: { page: v("m_page"), ad: v("m_ad") } }); ME = await api("/me"); toast("Saved"); });
      } catch (e) { q("#mp").innerHTML = errLine({ error: e.message }); }
      act(q("#mdis"), async () => { if (!confirmTap(q("#mdis"))) return; await api("/meta/disconnect", { method: "POST" }); route(); });
    }
  }
  // Destructive buttons: a second tap within 3 seconds confirms (no browser dialogs).
  function confirmTap(b) { if (b.dataset.sure && Date.now() - b.dataset.sure < 3000) return true; b.dataset.sure = Date.now(); const t = b.textContent; b.textContent = "Tap again to confirm"; setTimeout(() => { b.textContent = t; delete b.dataset.sure; }, 3000); return false; }

  async function route() {
    const n = ++seq, h = location.hash.replace(/^#/, "").split("?")[0] || "/", msg = new URLSearchParams(location.hash.split("?")[1] || "").get("msg"); scrollTo(0, 0);
    try {
      if (!ME) ME = await api("/me");
      if (h === "/leads") return await showLeads(n);
      if (h === "/reviews") return await showReviews(n);
      if (h === "/posts") return await showPosts(n);
      if (h === "/connect") { if (msg) history.replaceState(null, "", "#/connect"); return await showConnect(n, msg); }
      await showDash(n);
    } catch (e) { if (n === seq) shell("", `<div class="err">${esc(e.message)}</div><p style="margin-top:12px"><a href="/portal/">Back to the portal</a></p>`); }
  }
  addEventListener("hashchange", route); route();
})();
