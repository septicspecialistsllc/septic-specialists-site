/* Field Helper: photo, video and voice help for the installation and service crews. Talks to /api/helper. */
(() => {
  "use strict";
  const $app = document.getElementById("app");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const I = {
    mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
    cam: svg('<path d="M4 7h3l2-3h6l2 3h3v13H4z"/><circle cx="12" cy="13" r="3.500"/>'),
    vid: svg('<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>'),
    pic: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m3 16 5-5 5 5 3-3 5 5"/><circle cx="16" cy="9" r="1.500"/>'),
    send: svg('<path d="M12 20V5M5 12l7-7 7 7"/>'),
    job: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3"/>'),
  };
  const STARTS = {
    service: ["High water alarm is going off", "Pump hums but won't move water", "Toilets are backing up but the tank level looks normal", "Aerobic unit has no air", "What is this part, and what replaces it?"],
    install: ["Check my tank and pipe slope from these photos", "How do I wire this pump panel and floats?", "Water is coming into the hole", "How should these chambers and the header go together?", "What will the inspector look for here?"],
  };
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

  let me, chat = fresh(), att = [], busy = false, rec = null, reading = false;
  const originals = new Map(); // upload id -> the original file, while this page is open (so Save to job keeps full quality)
  function fresh(job) { return { id: null, crew: ls.get("helperCrew") || "service", job: job || null, messages: [] }; }

  async function api(path, { method = "GET", body, raw } = {}) {
    let res;
    try { res = await fetch("/api/helper" + path, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: raw || (body ? JSON.stringify(body) : undefined) }); }
    catch { throw new Error("No connection. Check your signal and try again."); }
    let d = {}; try { d = await res.json(); } catch {}
    if (res.status === 401) { location.href = "/portal/"; throw new Error("Please log in."); }
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  let tt;
  function toast(t, ms = 3500) { document.querySelectorAll(".toast2").forEach((e) => e.remove()); const e = document.createElement("div"); e.className = "toast2"; e.setAttribute("role", "status"); e.textContent = t; document.body.appendChild(e); clearTimeout(tt); tt = setTimeout(() => e.remove(), ms); }

  function md(text) {
    const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)"'<>]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    const out = []; let list = null;
    const end = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const line of String(text || "").split("\n")) {
      const b = line.match(/^\s*[-*•]\s+(.*)$/), n = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      if (b || n) { const tag = b ? "ul" : "ol"; if (list !== tag) { end(); list = tag; out.push(n ? `<ol start="${n[1]}">` : "<ul>"); } out.push(`<li>${inline(b ? b[1] : n[2])}</li>`); }
      else if (line.trim()) { end(); out.push(`<p>${inline(line.replace(/^#+\s*/, ""))}</p>`); }
    }
    end(); return out.join("");
  }

  /* ---------- photos and video, prepared on the phone ---------- */
  const jpeg = (src, w, h, max, q) => new Promise((ok, no) => {
    const k = Math.min(1, max / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
    c.toBlob((b) => (b ? ok(b) : no(new Error("That picture couldn't be read."))), "image/jpeg", q);
  });
  const upload = async (blob) => { const fd = new FormData(); fd.append("file", blob, "p.jpg"); return (await api("/media", { method: "POST", raw: fd })).id; };
  const once = (el, ev, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error("timeout")), ms); el.addEventListener(ev, () => { clearTimeout(t); ok(); }, { once: true }); el.addEventListener("error", () => { clearTimeout(t); no(new Error("unreadable")); }, { once: true }); });

  async function addPhoto(a) {
    const url = URL.createObjectURL(a.file);
    try {
      const im = new Image(); im.src = url;
      try { await im.decode(); } catch { throw new Error("That photo type can't be read here. Take it with the Photo button instead."); }
      const blob = await jpeg(im, im.naturalWidth, im.naturalHeight, 1568, 0.86);
      a.thumb = URL.createObjectURL(blob); a.status = "Sending"; draw();
      a.id = await upload(blob); originals.set(a.id, a.file);
    } finally { URL.revokeObjectURL(url); }
  }

  async function addVideo(a) {
    const url = URL.createObjectURL(a.file), v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.setAttribute("playsinline", ""); v.src = url;
    try {
      try { if (v.readyState < 2) await once(v, "loadeddata", 20000); } catch { throw new Error("That video can't be read on this phone. Try a shorter one, or send photos."); }
      try { await v.play(); v.pause(); } catch {} // iPhones won't draw a frame until the video has played once
      let dur = v.duration;
      if (!isFinite(dur)) { v.currentTime = 1e7; try { await once(v, "seeked", 8000); } catch {} dur = isFinite(v.duration) ? v.duration : v.currentTime; }
      dur = Math.max(0.2, dur || 0.2); a.seconds = dur;
      const n = Math.max(4, Math.min(12, Math.ceil(dur / 1.5))), frames = [];
      for (let i = 0; i < n; i++) {
        const t = dur * (i + 0.5) / n;
        a.status = `${i + 1}/${n}`; draw();
        const done = once(v, "seeked", 8000); v.currentTime = t;
        try { await done; } catch { continue; }
        const blob = await jpeg(v, v.videoWidth, v.videoHeight, 1100, 0.8);
        if (!a.thumb) a.thumb = URL.createObjectURL(blob);
        frames.push({ t, blob });
      }
      if (!frames.length) throw new Error("I couldn't get any pictures out of that video. Send photos instead.");
      a.status = "Sending"; draw();
      const got = [];
      for (let i = 0; i < frames.length; i += 3) got.push(...await Promise.all(frames.slice(i, i + 3).map(async (f) => ({ t: Math.round(f.t * 10) / 10, id: await upload(f.blob) }))));
      a.frames = got; originals.set(got[0].id, a.file);
      if (me.voice && a.file.size < 40e6) { // what was said in the video; skipped if it has no sound
        a.status = "Listening"; draw();
        try { const w = await toWav(await a.file.arrayBuffer(), 90); if (w) a.speech = (await api("/transcribe?video=1", { method: "POST", raw: w })).text; } catch {}
      }
    } finally { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); }
  }

  function addFiles(files) {
    const list = [...files];
    for (const file of list) {
      const video = /^video\//.test(file.type) || /\.(mov|mp4|m4v|webm)$/i.test(file.name);
      if (video && att.filter((a) => a.video).length >= 3) { toast("3 videos at a time is the most."); continue; }
      if (!video && att.filter((a) => !a.video).length >= 10) { toast("10 photos at a time is the most."); continue; }
      const a = { file, video, status: "…" }; att.push(a);
      a.ready = (video ? addVideo(a) : addPhoto(a)).then(() => { a.status = ""; }, (e) => { a.failed = true; att = att.filter((x) => x !== a); toast(e.message, 6000); }).then(draw);
    }
    draw();
  }
  function pickFiles(accept, capture) {
    const i = document.createElement("input"); i.type = "file"; i.accept = accept; i.style.display = "none";
    if (capture) i.setAttribute("capture", "environment"); else i.multiple = true;
    i.addEventListener("change", () => { addFiles(i.files); i.remove(); });
    document.body.appendChild(i); i.click();
  }

  /* ---------- voice ---------- */
  const AC = window.AudioContext || window.webkitAudioContext;
  // Any recording the phone can play -> 16 kHz mono WAV, which is what the speech reader wants. null = silence.
  async function toWav(buf, maxSec) {
    const ac = new AC(); let au;
    try { au = await new Promise((ok, no) => { const p = ac.decodeAudioData(buf, ok, no); if (p && p.catch) p.catch(no); }); } finally { ac.close().catch(() => {}); }
    const len = Math.floor(Math.min(au.duration, maxSec) * 16000); if (len < 4000) return null;
    const off = new OfflineAudioContext(1, len, 16000), s = off.createBufferSource(); s.buffer = au; s.connect(off.destination); s.start();
    const d = (await off.startRendering()).getChannelData(0);
    let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    if (peak < 0.008) return null;
    const v = new DataView(new ArrayBuffer(44 + len * 2)), str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, 36 + len * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, len * 2, true);
    for (let i = 0; i < len; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 32767, true);
    return new Blob([v.buffer], { type: "audio/wav" });
  }

  // One player for every answer. Phones only allow sound that starts from a tap, so it's "unlocked" on the Talk and Send taps.
  const player = new Audio(); let unlocked = false, clipFor = null, clipUrl = null;
  const SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
  function unlock() { if (unlocked) return; unlocked = true; player.src = SILENT; player.play().catch(() => {}); try { speechSynthesis.speak(new SpeechSynthesisUtterance("")); } catch {} }
  function hush() { player.pause(); try { speechSynthesis.cancel(); } catch {} if (reading !== false) { reading = false; paintListen(); } }
  player.addEventListener("ended", () => { if (player.src !== SILENT) { reading = false; paintListen(); } });
  let turn = 0;
  async function readOut(index) {
    const m = chat.messages[index]; if (!m || !m.spoken) return;
    hush(); reading = index; paintListen(); const mine = ++turn, key = chat.id + ":" + index;
    try {
      if (!me.voice) throw 0;
      if (clipFor !== key) {
        const res = await fetch("/api/helper/speak", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat.id, index }) });
        if (!res.ok) throw 0;
        const b = await res.blob(); if (clipUrl) URL.revokeObjectURL(clipUrl); clipUrl = URL.createObjectURL(b); clipFor = key;
      }
      if (mine !== turn || reading !== index) return;
      player.src = clipUrl; await player.play();
    } catch (e) {
      if (mine !== turn || reading !== index) return;
      if (e && e.name === "NotAllowedError") { reading = false; paintListen(); toast("Tap Listen to hear the answer."); return; }
      if (!window.speechSynthesis) { reading = false; paintListen(); return; }
      const u = new SpeechSynthesisUtterance(m.spoken); u.lang = m.lang === "es" ? "es-US" : "en-US"; // the phone's own voice
      u.onend = u.onerror = () => { if (reading === index) { reading = false; paintListen(); } };
      speechSynthesis.speak(u);
    }
  }
  const paintListen = () => document.querySelectorAll("[data-listen]").forEach((b) => { b.textContent = reading === +b.dataset.listen ? "Stop" : "Listen"; });

  async function startRec() {
    unlock(); hush();
    if (!me.voice || !navigator.mediaDevices || !window.MediaRecorder) { document.querySelector("textarea").focus(); return toast("Use the microphone on your phone's keyboard to talk.", 5000); }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch { document.querySelector("textarea").focus(); return toast("The microphone is blocked. Allow it for this app in your phone's settings, or use the mic on your keyboard.", 7000); }
    const mr = new MediaRecorder(stream), chunks = [], ac = new AC(), an = ac.createAnalyser(), d = new Uint8Array(an.fftSize);
    ac.createMediaStreamSource(stream).connect(an);
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const t0 = Date.now(), r = { mr, keep: false };
    r.tick = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000), c = document.querySelector("[data-clock]"), l = document.querySelector("[data-level]");
      an.getByteTimeDomainData(d); let p = 0; for (const x of d) p = Math.max(p, Math.abs(x - 128));
      if (c) c.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      if (l) l.style.width = Math.min(100, p * 1.6) + "%";
      if (s >= 120) stopRec(true);
    }, 120);
    mr.onstop = async () => {
      clearInterval(r.tick); stream.getTracks().forEach((t) => t.stop()); ac.close().catch(() => {}); rec = null;
      if (!r.keep) return draw();
      busy = "Writing down what you said"; draw();
      try {
        const raw = new Blob(chunks, { type: mr.mimeType }); let wav;
        try { wav = await toWav(await raw.arrayBuffer(), 125); } catch { wav = raw; }
        if (!wav) throw new Error("I didn't hear anything. Hold the phone closer and try again.");
        const { text } = await api("/transcribe", { method: "POST", raw: wav });
        busy = false; const typed = document.querySelector("textarea").value.trim();
        await sendMsg([typed, text].filter(Boolean).join("\n"), true);
      } catch (e) { busy = false; draw(); toast(e.message, 5000); }
    };
    mr.start(1000); rec = r; draw();
  }
  function stopRec(keep) { if (rec && rec.mr.state !== "inactive") { rec.keep = keep; rec.mr.stop(); } }

  /* ---------- asking ---------- */
  async function sendMsg(text, voice) {
    text = String(text || "").trim();
    if (busy || (!text && !att.length)) return;
    hush();
    const ta = document.querySelector("textarea");
    if (att.some((a) => a.status)) { busy = "Getting your pictures ready"; draw(); await Promise.all(att.map((a) => a.ready)); busy = false; }
    if (!text && !att.length) return draw();
    const mine = att; att = []; ta.value = ""; ta.style.height = "";
    const msg = { role: "user", text, voice, photos: mine.filter((a) => !a.video).map((a) => a.id), videos: mine.filter((a) => a.video).map((a) => ({ seconds: a.seconds, speech: a.speech || "", frames: a.frames })) };
    chat.messages.push(msg);
    await run({ ...msg, chat_id: chat.id, crew: chat.crew, job_id: chat.job && chat.job.id }, voice, () => { chat.messages.pop(); att = mine.concat(att); ta.value = text; });
  }

  async function run(body, voice, undo) {
    const pics = (body.photos && body.photos.length) || (body.videos && body.videos.length);
    busy = pics ? "Looking at your pictures and checking manuals. This can take a minute." : "Working on it and checking manuals. This can take a minute."; draw(true);
    const c = chat; let started = false, got = null, err = null;
    try {
      const res = await fetch("/api/helper/ask", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!(res.headers.get("Content-Type") || "").includes("ndjson")) { let d = {}; try { d = await res.json(); } catch {} throw Object.assign(new Error(d.error || "Something went wrong. Try again."), { said: true }); }
      const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
      const line = (s) => { if (!s.trim()) return; const o = JSON.parse(s); if (o.chat_id) { c.id = o.chat_id; started = true; } if (o.t === "done") got = o; if (o.t === "error") err = o.error; };
      for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); const parts = buf.split("\n"); buf = parts.pop(); parts.forEach(line); }
      line(buf);
    } catch (e) {
      if (!started && undo && c === chat) { undo(); busy = false; draw(); return toast(e.said ? e.message : "No connection. Your message is still here: try again when you have signal.", 7000); }
      if (e.said) err = e.message;
    }
    // Lost the signal part way: the answer is saved on the server, so look for it.
    for (let i = 0; !got && !err && i < 24 && c === chat && c.id; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      try { const m = (await api("/chats/" + c.id)).chat.messages; if (m.length && m[m.length - 1].role === "assistant") got = { index: m.length - 1, message: m[m.length - 1], all: m }; } catch {}
    }
    if (got && !got.all && got.index !== c.messages.length) { try { got.all = (await api("/chats/" + c.id)).chat.messages; } catch {} } // an earlier question went unanswered
    if (c !== chat) return;
    busy = false;
    if (got) { if (got.all) c.messages = got.all; else c.messages[got.index] = got.message; c.failed = null; }
    else c.failed = err || "The answer didn't come through.";
    draw(true);
    if (got && (voice || ls.get("helperRead") === "1")) readOut(got.index);
  }

  /* ---------- screens ---------- */
  function sheet(title, html, onOpen) {
    const o = document.createElement("div"); o.className = "ovl";
    o.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="h"><h2>${esc(title)}</h2><button class="btn ghost small" data-x>Close</button></div><div data-b>${html}</div></div>`;
    const close = () => { o.remove(); document.removeEventListener("keydown", key); }, key = (e) => { if (e.key === "Escape") close(); };
    o.addEventListener("click", (e) => { if (e.target === o || e.target.closest("[data-x]")) close(); });
    document.addEventListener("keydown", key); document.body.appendChild(o); o.querySelector("[data-x]").focus();
    if (onOpen) onOpen(o.querySelector("[data-b]"), close);
  }
  function jobSheet(title, then, none) {
    sheet(title, `${me.office ? `<input class="i" type="search" placeholder="Job number or address" aria-label="Search jobs" style="margin-bottom:10px">` : ""}<div data-l><p class="mini">Loading…</p></div>${none ? `<button class="btn ghost block" data-none>No job, just a question</button>` : ""}`, (b, close) => {
      const l = b.querySelector("[data-l]"), s = b.querySelector("input"); let t, n = 0;
      const load = async () => {
        const k = ++n;
        try {
          const { jobs } = await api("/jobs" + (s && s.value.trim() ? "?q=" + encodeURIComponent(s.value.trim()) : "")); if (k !== n) return;
          l.innerHTML = jobs.map((j, i) => `<button class="pick" data-i="${i}"><b>#${esc(j.job_no)}</b> ${esc(j.address)}<small>${esc(j.about)}</small></button>`).join("") || `<p class="mini">${s ? "Search by job number or address." : "You don't have any jobs booked this week."}</p>`;
          l.querySelectorAll("[data-i]").forEach((x) => (x.onclick = () => { close(); then(jobs[+x.dataset.i]); }));
        } catch (e) { l.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      };
      if (s) s.oninput = () => { clearTimeout(t); t = setTimeout(load, 300); };
      if (none) b.querySelector("[data-none]").onclick = () => { close(); then(null); };
      load();
    });
  }
  function history() {
    sheet("Past questions", `<p class="mini">Loading…</p>`, async (b, close) => {
      const load = async () => {
        try {
          const { chats } = await api("/chats");
          b.innerHTML = chats.map((c) => `<div class="hrow"><button class="pick" data-o="${c.id}">${esc(c.title || "Question")}<small>${esc(new Date(c.updated_at.replace(" ", "T") + "Z").toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))}${c.job_no ? " · job #" + esc(c.job_no) : ""}</small></button><button class="btn ghost small" data-d="${c.id}" aria-label="Delete ${esc(c.title || "question")}">Delete</button></div>`).join("") || `<p>Nothing here yet. Your questions save by themselves.</p>`;
          b.querySelectorAll("[data-o]").forEach((x) => (x.onclick = () => { if (busy) return toast("Wait for the answer first."); close(); open(+x.dataset.o); }));
          b.querySelectorAll("[data-d]").forEach((x) => (x.onclick = async () => {
            if (busy) return toast("Wait for the answer first.");
            if (x.dataset.sure !== "1") { x.dataset.sure = "1"; x.textContent = "Sure?"; return; }
            try { await api("/chats/" + x.dataset.d, { method: "DELETE" }); if (chat.id === +x.dataset.d) { hush(); chat = fresh(chat.job); draw(); } load(); } catch (e) { toast(e.message); }
          }));
        } catch (e) { b.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
      };
      load();
    });
  }
  async function open(id) {
    try {
      hush(); const { chat: c } = await api("/chats/" + id); chat = { id: c.id, crew: c.crew, job: null, messages: c.messages };
      if (c.job_id) { try { chat.job = (await api("/jobs/" + c.job_id)).job; } catch {} }
      const last = c.messages[c.messages.length - 1]; if (last && last.role === "user") chat.failed = "This one didn't get an answer yet.";
      draw(true);
    } catch (e) { toast(e.message); }
  }

  // Puts a note and the pictures on the job card, through the CRM (same rules as adding them there).
  function saveToJob(i) {
    const go = (job) => {
      const upto = chat.messages.slice(0, i + 1), asked = upto.filter((m) => m.role === "user" && m.text).map((m) => m.text);
      const pics = upto.filter((m) => m.role === "user").flatMap((m) => [...m.photos.map((id) => ({ id })), ...m.videos.map((v) => ({ id: v.frames[0].id, frames: v.frames }))]);
      const note = `Problem: ${asked[0] || "see photos"}\nField Helper (AI) suggested: ${chat.messages[i].spoken}\nWhat we found: `;
      sheet(`Save to job #${job.job_no}`, `<p class="mini" style="margin-top:0">Goes in the job's diary, where the office can see it. Fix anything that isn't right and add what you found.</p>
        <textarea class="i" rows="9" aria-label="Note">${esc(note)}</textarea>
        ${pics.length ? `<label class="check" style="margin:10px 0"><input type="checkbox" checked> Add the ${pics.length === 1 ? "picture" : pics.length + " pictures and videos"} too</label>` : ""}
        <button class="btn primary block" data-save>Save to job</button>`, (b, close) => {
        const btn = b.querySelector("[data-save]"); let noted = false;
        btn.onclick = async () => {
          const crm = async (p, o) => { const r = await fetch(`/api/crm/jobs/${job.id}${p}`, { method: "POST", credentials: "same-origin", ...o }); if (!r.ok) { let d = {}; try { d = await r.json(); } catch {} throw new Error(d.error || "That didn't save. Try again."); } };
          btn.disabled = true; btn.textContent = "Saving…";
          try {
            if (!noted) { await crm("/notes", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: b.querySelector("textarea").value }) }); noted = true; }
            const ck = b.querySelector("input");
            if (ck && ck.checked) {
              for (const [n, p] of pics.entries()) {
                const fd = new FormData(), o = originals.get(p.id);
                if (o && o.size < 45e6) fd.append("file", o, o.name || (p.frames ? "video.mp4" : "photo.jpg"));
                else for (const f of p.frames || [p]) { const r = await fetch("/api/helper/media/" + f.id, { credentials: "same-origin" }); if (!r.ok) throw new Error("The note saved, but a picture didn't. Try again."); fd.append("file", await r.blob(), `helper-${n + 1}${p.frames ? "-" + f.t + "s" : ""}.jpg`); }
                await crm("/files", { body: fd });
                pics[n] = null;
              }
            }
            close(); toast(`Saved to job #${job.job_no}`);
          } catch (e) { for (let k = pics.length; k--;) if (!pics[k]) pics.splice(k, 1); btn.disabled = false; btn.textContent = "Try again"; toast(e.message, 6000); }
        };
      });
    };
    chat.job ? go(chat.job) : jobSheet("Which job?", (j) => { if (j) { chat.job = j; draw(); go(j); } });
  }
  function bigPic(id) { const o = document.createElement("div"); o.className = "ovl pic"; o.innerHTML = `<img src="/api/helper/media/${id}" alt="Picture you sent, full size">`; o.onclick = () => o.remove(); document.body.appendChild(o); }

  function msgHtml(m, i) {
    if (m.role === "user") {
      const p = (m.photos || []).map((id) => `<button data-pic="${id}" aria-label="Open photo"><img src="/api/helper/media/${id}" alt="" loading="lazy"></button>`).join("")
        + (m.videos || []).map((v) => `<button data-pic="${v.frames[0].id}" aria-label="Video still"><img src="/api/helper/media/${v.frames[0].id}" alt="" loading="lazy"><span class="vt">▶ ${Math.max(1, Math.round(v.seconds))}s</span></button>`).join("");
      return `<div class="msg u">${p ? `<div class="pics">${p}</div>` : ""}${m.text ? `<div class="t">${esc(m.text)}</div>` : ""}</div>`;
    }
    return `<div class="msg a">${md(m.text)}${m.sources && m.sources.length ? `<div class="src"><b>Where this came from</b>${m.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`).join("")}</div>` : ""}
      ${m.web_off ? `<p class="mini">Web lookups are off right now, so this wasn't checked against a manual.</p>` : ""}
      ${m.spoken ? `<div class="acts"><button class="btn ghost small" data-listen="${i}">Listen</button><button class="btn ghost small" data-savejob="${i}">Save to job</button></div>` : ""}</div>`;
  }

  let shell = false;
  function frame() {
    $app.innerHTML = `<header class="top"><a class="home" href="/portal/" aria-label="Back to the team portal">‹</a><b class="ttl">Field Helper</b><div class="spacer"></div>
        <button class="btn ghost small" data-hist>Past</button><button class="btn ghost small" data-new>New</button></header>
      <main class="hp" style="width:min(720px,100%)"><div class="bar"><div class="seg" role="group" aria-label="Type of work"><button data-crew="service">Service call</button><button data-crew="install">Installation</button></div>
        <button class="jobchip" data-job>${I.job}<span></span></button></div><div data-main></div></main>
      <div class="dock"><div class="in"><div class="att" hidden></div>
        <div data-idle><div class="tools"><button data-photo>${I.cam}Photo</button><button data-video>${I.vid}Video</button><button data-lib>${I.pic}Gallery</button></div>
          <div class="say"><textarea class="i" rows="1" placeholder="What's going on?" aria-label="What's going on?"></textarea><button class="talk" data-talk>${I.mic}Talk</button><button class="send" data-send aria-label="Send">${I.send}</button></div>
          <div class="foot"><label><input type="checkbox" data-read ${ls.get("helperRead") === "1" ? "checked" : ""}>Read answers aloud</label><a href="tel:${me.phone.replace(/\D/g, "")}">Call the office</a></div></div>
        <div data-rec class="rec" hidden><button class="btn ghost" data-cancel>Cancel</button><div class="lvl"><b>Listening <span data-clock>0:00</span></b><div class="meter"><i data-level></i></div></div><button class="btn dark" data-done>Done, send it</button></div></div></div>`;
    const q = (s) => $app.querySelector(s), ta = q("textarea");
    q("[data-hist]").onclick = history;
    q("[data-new]").onclick = () => { if (busy) return toast("Wait for the answer first."); hush(); chat = fresh(chat.job); att = []; draw(); };
    $app.querySelectorAll("[data-crew]").forEach((b) => (b.onclick = () => { chat.crew = b.dataset.crew; ls.set("helperCrew", chat.crew); draw(); }));
    q("[data-job]").onclick = () => jobSheet("Which job is this for?", (j) => { chat.job = j; draw(); }, true);
    q("[data-photo]").onclick = () => pickFiles("image/*", true);
    q("[data-video]").onclick = () => pickFiles("video/*", true);
    q("[data-lib]").onclick = () => pickFiles("image/*,video/*", false);
    q("[data-talk]").onclick = startRec; q("[data-cancel]").onclick = () => stopRec(false); q("[data-done]").onclick = () => stopRec(true);
    q("[data-send]").onclick = () => { unlock(); sendMsg(ta.value); };
    q("[data-read]").onchange = (e) => { unlock(); ls.set("helperRead", e.target.checked ? "1" : "0"); if (!e.target.checked) hush(); };
    ta.oninput = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight + 2, 130) + "px"; };
    shell = true;
  }
  function draw(jump) {
    if (!shell) frame();
    const q = (s) => $app.querySelector(s), main = q("[data-main]");
    $app.querySelectorAll("[data-crew]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.crew === chat.crew)));
    q(".jobchip span").textContent = chat.job ? `#${chat.job.job_no} ${chat.job.address}` : "Pick the job";
    q("[data-idle]").hidden = !!rec; q("[data-rec]").hidden = !rec;
    $app.querySelectorAll("[data-talk],[data-send],[data-photo],[data-video],[data-lib]").forEach((b) => (b.disabled = !!busy));
    const box = q(".att"); box.hidden = !att.length;
    box.innerHTML = att.map((a, i) => `<div class="a">${a.thumb ? `<img src="${a.thumb}" alt="">` : ""}${a.status ? `<span class="st">${esc(a.status)}</span>` : a.video ? `<span class="st">▶ ${Math.max(1, Math.round(a.seconds))}s</span>` : ""}<button class="x" data-rm="${i}" aria-label="Remove"><i>✕</i></button></div>`).join("");
    box.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { att.splice(+b.dataset.rm, 1); draw(); }));
    main.innerHTML = !me.ready ? `<div class="err">The helper isn't connected yet. Ask the office.</div>`
      : !chat.messages.length && !busy ? `<div class="intro"><h1>What's the problem?</h1><p>Take a photo or a short video and tell me what's going on. For a pump, panel or aerobic unit, get the label too.</p><div class="starts">${STARTS[chat.crew].map((s) => `<button>${esc(s)}</button>`).join("")}</div></div>`
      : `<div class="log" aria-live="polite">${chat.messages.map(msgHtml).join("")}${busy ? `<div class="msg a wait"><div class="spin"></div><span>${esc(busy)}</span></div>` : chat.failed ? `<div class="err">${esc(chat.failed)}<div class="acts"><button class="btn small ghost" data-retry>Try again</button></div></div>` : ""}</div>`;
    main.querySelectorAll(".starts button").forEach((b) => (b.onclick = () => { const ta = q("textarea"); ta.value = b.textContent; ta.oninput(); ta.focus(); }));
    main.querySelectorAll("[data-pic]").forEach((b) => (b.onclick = () => bigPic(b.dataset.pic)));
    main.querySelectorAll("[data-listen]").forEach((b) => (b.onclick = () => { unlock(); reading === +b.dataset.listen ? hush() : readOut(+b.dataset.listen); }));
    main.querySelectorAll("[data-savejob]").forEach((b) => (b.onclick = () => saveToJob(+b.dataset.savejob)));
    const rt = main.querySelector("[data-retry]"); if (rt) rt.onclick = () => { unlock(); chat.failed = null; run({ retry: true, chat_id: chat.id }, false); };
    paintListen();
    if (jump) { const l = main.querySelectorAll(".msg"); if (l.length) { const el = l[l.length - 1]; window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + scrollY - 90), behavior: "smooth" }); } }
  }

  (async () => {
    try {
      me = await api("/me");
      const id = new URLSearchParams(location.search).get("job");
      if (id) { try { chat.job = (await api("/jobs/" + (+id || 0))).job; } catch (e) { toast(e.message); } }
      draw();
    } catch (e) { $app.innerHTML = `<div class="empty">${esc(e.message)}<p><a href="/portal/">Back to the team portal</a></p></div>`; }
  })();
})();
