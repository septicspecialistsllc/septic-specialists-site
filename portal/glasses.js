/* Meta glasses (Ray-Ban Meta, Oakley Meta, Meta Ray-Ban Display) in every team app.
   Works inside the Septic Team phone app, which talks to the glasses. While a pair is connected, anything in the portal that
   opens a camera or asks for a photo offers "Glasses" next to "Phone": job photos, permits, check-outs, scanners, Field Helper.
   With no glasses, or in a plain browser, this file does nothing. Set-up page: /portal/glasses.html */
(() => {
  "use strict";
  const cap = window.Capacitor, NAME = "MetaGlasses";
  const inApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform() && cap.nativePromise && cap.isPluginAvailable && cap.isPluginAvailable(NAME));
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
  const S = { registered: false, connected: false, name: "", battery: null }, subs = new Set();
  const call = (m, o) => cap.nativePromise(NAME, m, o || {});
  const words = (e) => new Error((e && (e.message || e.errorMessage)) || "The glasses didn't answer. Try again.");
  const tell = () => subs.forEach((f) => { try { f({ ...S }); } catch {} });
  const take = (d) => { for (const k of Object.keys(S)) if (d && k in d) S[k] = d[k]; tell(); return { ...S }; };

  let listening = false;
  function listen() {
    if (listening) return; listening = true;
    cap.addListener(NAME, "device", take);
    cap.addListener(NAME, "frame", (f) => { if (live) live.frame(f); });
    cap.addListener(NAME, "stopped", (d) => { if (live) live.lost((d && d.message) || "The glasses stopped sending pictures."); });
  }
  const need = () => { if (!inApp) throw new Error("Open this in the Septic Team phone app to use the glasses."); listen(); };
  async function status() { need(); try { return take(await call("status")); } catch (e) { throw words(e); } }
  async function connect() { need(); try { const d = await call("connect"); ls.set("glassesOn", "1"); return take(d); } catch (e) { throw words(e); } }
  async function disconnect() { need(); try { const d = await call("disconnect"); ls.set("glassesOn", null); return take(d); } catch (e) { throw words(e); } }
  const usable = () => inApp && S.registered && S.connected;

  /* ---------- one live picture at a time ---------- */
  let live = null;
  async function open({ onLost } = {}) {
    if (live) live.stop();
    const canvas = document.createElement("canvas"); canvas.width = 720; canvas.height = 1280;
    const cx = canvas.getContext("2d"); let busy = false, over = false, first; const seen = new Promise((r) => { first = r; });
    const me = {
      canvas,
      frame(f) {
        if (busy || over) return; busy = true; // skip pictures the phone can't keep up with
        const im = new Image();
        im.onload = () => { busy = false; if (over) return; if (canvas.width !== im.naturalWidth || canvas.height !== im.naturalHeight) { canvas.width = im.naturalWidth; canvas.height = im.naturalHeight; } cx.drawImage(im, 0, 0); first(true); };
        im.onerror = () => { busy = false; }; im.src = "data:image/jpeg;base64," + f.data;
      },
      lost(message) { if (over) return; over = true; if (live === me) live = null; first(false); call("stop").catch(() => {}); if (onLost) onLost(message); },
      stop() { if (over) return; over = true; if (live === me) live = null; first(false); call("stop").catch(() => {}); },
      async photo() {
        if (over) throw new Error("The glasses camera is off.");
        try { const p = await call("photo"), bin = atob(p.data), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: p.type || "image/jpeg" }); }
        catch (e) { throw words(e); }
      },
    };
    live = me;
    try { await call("start"); } catch (e) { me.stop(); throw words(e); }
    if (over) throw new Error("The glasses camera was closed.");
    const ok = await Promise.race([seen, new Promise((r) => setTimeout(() => r(false), 12000))]);
    if (!ok) { const w = over; me.stop(); throw new Error(w ? "The glasses camera stopped. Try again." : "No picture came from the glasses. Put them on and try again."); }
    return me;
  }
  addEventListener("pagehide", () => { if (live) live.stop(); });

  /* ---------- screens ---------- */
  const css = `.gl{position:fixed;inset:0;z-index:100000;font-family:Archivo,system-ui,sans-serif;color:#fff}.gl *{box-sizing:border-box}.gl button{font:inherit;cursor:pointer}
.gl.ask{background:rgba(15,25,8,.55);display:flex;align-items:flex-end;justify-content:center}.gl .sh{width:min(520px,100%);background:#fff;color:#1F3D0C;border-radius:20px 20px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom))}
.gl .sh h2{font:700 1.2rem Archivo,system-ui,sans-serif;margin:0 0 12px}.gl .sh button{display:block;width:100%;min-height:54px;border-radius:14px;border:1px solid #D5DEC9;background:#fff;color:#1F3D0C;font-weight:800;margin-top:8px}.gl .sh button.m{background:#8DC63F;border-color:#8DC63F}.gl .sh button.q{border:0;font-weight:600;min-height:44px}
.gl.camg{background:#000;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}.gl .tp{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;min-height:60px}.gl .tp button,.gl .bt button.s{min-height:44px;min-width:76px;border-radius:12px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;font-weight:700;padding:0 14px}.gl .tp button[aria-pressed=true]{background:#8DC63F;border-color:#8DC63F;color:#1F3D0C}
.gl .vw{flex:1;min-height:0;position:relative;display:flex;align-items:center;justify-content:center}.gl .vw canvas{max-width:100%;max-height:100%;object-fit:contain}.gl .ms{position:absolute;left:16px;right:16px;bottom:12px;text-align:center}.gl .ms span{display:inline-block;background:rgba(0,0,0,.72);border-radius:12px;padding:10px 14px;font-weight:600}.gl .ms:empty{display:none}.gl .ms button{display:block;margin:10px auto 0;min-height:48px;border:0;border-radius:12px;background:#8DC63F;color:#1F3D0C;font-weight:800;padding:0 20px}
.gl .rw{display:flex;gap:8px;overflow-x:auto;padding:8px 14px}.gl .rw:empty{display:none}.gl .rw button{flex:none;width:58px;height:58px;border-radius:10px;border:2px solid #fff;background-size:cover;background-position:center;color:#fff;font-weight:800;text-shadow:0 0 5px #000,0 0 5px #000;padding:0}
.gl .bt{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:12px 14px 16px}.gl .shut{width:76px;height:76px;border-radius:50%;border:5px solid #fff;background:#8DC63F}.gl .shut:disabled{opacity:.4}.gl .bt .s.d{justify-self:end;background:#8DC63F;border-color:#8DC63F;color:#1F3D0C}.gl .bt .s:disabled{opacity:.4}.gl :focus-visible{outline:3px solid #fff;outline-offset:2px}.gl .sh :focus-visible{outline-color:#1F3D0C}`;
  function layer(cls, label, html) {
    if (!document.getElementById("glcss")) { const s = document.createElement("style"); s.id = "glcss"; s.textContent = css; document.head.appendChild(s); }
    const o = document.createElement("div"); o.className = "gl " + cls; o.setAttribute("role", "dialog"); o.setAttribute("aria-modal", "true"); o.setAttribute("aria-label", label); o.innerHTML = html; document.body.appendChild(o); return o;
  }
  // "glasses", "phone" or null. onPhone runs inside the tap, because phones only open the camera or photo picker from a tap.
  function choose(onPhone) {
    return new Promise((ok) => {
      const o = layer("ask", "Which camera?", `<div class="sh"><h2>Which camera?</h2><button type="button" class="m" data-v="glasses">Glasses</button><button type="button" data-v="phone">Phone</button><button type="button" class="q" data-v="">Cancel</button></div>`);
      o.addEventListener("click", (e) => { const b = e.target.closest("[data-v]"); if (!b && e.target !== o) return; e.preventDefault(); e.stopPropagation(); const v = b ? b.dataset.v : ""; o.remove(); if (v === "phone" && onPhone) onPhone(); ok(v || null); });
      o.querySelector(".m").focus();
    });
  }

  // Full-screen glasses camera. Gives back the photos taken (an empty list if closed).
  function camera({ many = true } = {}) {
    return new Promise((ok) => {
      const o = layer("camg", "Glasses camera", `<div class="tp"><button type="button" data-x>Close</button>${many ? `<button type="button" data-auto aria-pressed="false">Every 5 seconds</button>` : ""}</div><div class="vw"><div class="ms" role="status"></div></div><div class="rw"></div><div class="bt"><span></span><button type="button" class="shut" aria-label="Take photo" disabled></button>${many ? `<button type="button" class="s d" data-done disabled>Done</button>` : "<span></span>"}</div>`);
      const $ = (q) => o.querySelector(q), shots = []; let cam = null, timer = 0, snapping = false, closed = false, armed = 0, clear = 0;
      const say = (t, again) => { clearTimeout(clear); const m = $(".ms"); m.textContent = ""; if (!t) return; const s = document.createElement("span"); s.textContent = t; m.appendChild(s); if (again) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Try again"; b.onclick = begin; m.appendChild(b); } };
      const blip = (t) => { say(t); clear = setTimeout(() => say(""), 4000); };
      const auto = (on) => { clearInterval(timer); timer = on ? setInterval(snap, 5000) : 0; const b = $("[data-auto]"); if (b) b.setAttribute("aria-pressed", String(!!on)); };
      const paint = () => {
        $(".rw").replaceChildren(...shots.map((s, i) => { const b = document.createElement("button"); b.type = "button"; b.style.backgroundImage = `url(${s.url})`; b.textContent = "×"; b.setAttribute("aria-label", `Remove photo ${i + 1}`); b.onclick = () => { URL.revokeObjectURL(s.url); shots.splice(i, 1); paint(); }; return b; }));
        const d = $("[data-done]"); if (d) { d.disabled = !shots.length; d.textContent = shots.length ? `Use ${shots.length}` : "Done"; }
      };
      const end = (keep) => { if (closed) return; closed = true; auto(false); clearTimeout(clear); if (cam) cam.stop(); else if (live) live.stop(); shots.forEach((s) => URL.revokeObjectURL(s.url)); o.remove(); ok(keep ? shots.map((s) => s.file) : []); };
      async function begin() {
        say("Starting the glasses camera…"); $(".shut").disabled = true; const old = $("canvas"); if (old) old.remove();
        try {
          const c = await open({ onLost: (m) => { cam = null; if (closed) return; auto(false); $(".shut").disabled = true; say(m, true); } });
          if (closed) return c.stop(); cam = c; $(".vw").prepend(c.canvas); $(".shut").disabled = false; say("");
        } catch (e) { if (!closed) say(e.message, true); }
      }
      async function snap() {
        if (!cam || snapping || closed) return; snapping = true; $(".shut").disabled = true;
        try {
          const b = await cam.photo(); if (closed) return;
          const d = new Date(), p = (n) => String(n).padStart(2, "0"), file = new File([b], `Glasses ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${shots.length + 1}.jpg`, { type: b.type });
          shots.push({ file, url: URL.createObjectURL(b) }); if (!many) return end(true);
          paint(); if (navigator.vibrate) navigator.vibrate(40); if (shots.length >= 30) { auto(false); blip("30 photos. Tap Use to save them first."); }
        } catch (e) { if (!closed && cam) blip(e.message); }
        finally { snapping = false; if (!closed && cam) $(".shut").disabled = shots.length >= 30; }
      }
      $("[data-x]").onclick = () => { if (shots.length && Date.now() - armed > 3000) { armed = Date.now(); return blip("Tap Close again to throw these photos away."); } end(false); };
      $(".shut").onclick = snap;
      if (many) { $("[data-done]").onclick = () => end(true); $("[data-auto]").onclick = () => auto(!timer); }
      begin();
    });
  }

  /* ---------- hook into every photo button and camera in the portal ---------- */
  if (inApp) {
    const real = HTMLInputElement.prototype.click, pass = new WeakSet();
    const wants = (i) => i && i.type === "file" && !i.disabled && /image/i.test(i.accept || "") && usable();
    const phone = (i) => { pass.add(i); try { real.call(i); } finally { pass.delete(i); } };
    async function ask(i) {
      if (await choose(() => phone(i)) !== "glasses") return;
      const files = await camera({ many: i.multiple }); if (!files.length) return;
      const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); i.files = dt.files;
      i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true }));
    }
    HTMLInputElement.prototype.click = function () { if (!pass.has(this) && wants(this)) ask(this); else real.call(this); };
    document.addEventListener("click", (e) => { const i = e.target; if (!(i instanceof HTMLInputElement) || pass.has(i) || !wants(i)) return; e.preventDefault(); e.stopPropagation(); ask(i); }, true);

    // The job camera and the barcode/page scanners read live video, so they get the glasses' picture as a video.
    const md = navigator.mediaDevices, gum = md && md.getUserMedia && md.getUserMedia.bind(md);
    if (gum && HTMLCanvasElement.prototype.captureStream) md.getUserMedia = async (c) => {
      const v = c && c.video; if (!v || c.audio || !usable()) return gum(c);
      const f = v.facingMode, face = f && (f.exact || f.ideal || f); if (face === "user") return gum(c);
      const pick = await choose(); if (pick === "phone") return gum(c); if (!pick) throw new DOMException("Cancelled", "NotAllowedError");
      let track; const cam = await open({ onLost: () => { if (track) { stop(); track.dispatchEvent(new Event("ended")); } } });
      const stream = cam.canvas.captureStream(10); track = stream.getVideoTracks()[0]; const stop = track.stop.bind(track);
      track.stop = () => { cam.stop(); stop(); }; cams.set(stream, cam); return stream;
    };
    if (ls.get("glassesOn") === "1") status().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (!document.hidden && ls.get("glassesOn") === "1") status().catch(() => {}); });
  }
  const cams = new WeakMap();
  window.SepticGlasses = { inApp, status, connect, disconnect, camera, usable, owns: (s) => !!s && cams.has(s), photo: (s) => cams.get(s).photo(), onChange: (f) => { subs.add(f); f({ ...S }); } };
})();
