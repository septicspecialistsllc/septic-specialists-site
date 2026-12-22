/* Document scanner for the CRM job card.
   Live camera with the page outline found automatically (OpenCV, loaded the first time the scanner opens),
   drag the corners to adjust, the page is flattened (perspective corrected) and cleaned up in Color, Gray or B&W.
   Several pages per scan. DocScanner.open({ title, onDone(pages) }) — pages are { blob, w, h, mode }. */
(function () {
  "use strict";
  const MAX_OUT = 2200;          // longest side of a finished page, px (about 200 dpi on letter paper)
  const DETECT_W = 480;          // frame width used to find the page
  const MODES = [["color", "Color"], ["gray", "Gray"], ["bw", "B&W"]];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = { get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

  /* ---------- OpenCV (page finding only; everything else is plain canvas) ---------- */
  let cvP = null;
  function loadCV() {
    if (cvP) return cvP;
    cvP = new Promise((ok, no) => {
      const done = (c) => { window.__cv = c; ok(c); };
      const s = document.createElement("script"); s.src = "/crm/vendor/opencv.js?v=4100"; s.async = true;
      s.onload = () => {
        const c = window.cv;
        if (!c) return no(new Error("OpenCV missing"));
        if (c.Mat) return done(c);
        if (typeof c.then === "function" && !("onRuntimeInitialized" in c)) {
          // newer builds hand back a promise for the module; strip its then() so it can't resolve into itself
          return c.then((m) => { try { delete m.then; } catch {} m.Mat ? done(m) : (m.onRuntimeInitialized = () => done(m)); }, no);
        }
        c.onRuntimeInitialized = () => { try { delete c.then; } catch {} done(c); };
        setTimeout(() => { if (window.cv && window.cv.Mat) { try { delete window.cv.then; } catch {} done(window.cv); } }, 1500);
      };
      s.onerror = () => { cvP = null; no(new Error("Couldn't load the page finder")); };
      document.head.appendChild(s);
    });
    return cvP;
  }

  // Order 4 points: top-left, top-right, bottom-right, bottom-left
  function order(pts) {
    const s = pts.map((p) => p.x + p.y), d = pts.map((p) => p.y - p.x);
    return [pts[s.indexOf(Math.min(...s))], pts[d.indexOf(Math.min(...d))], pts[s.indexOf(Math.max(...s))], pts[d.indexOf(Math.max(...d))]];
  }

  // Find the page in a small canvas. Returns 4 ordered points (in that canvas's pixels) or null.
  function findPage(cv, small) {
    let src, gray, edges, k, contours, hier;
    try {
      src = cv.imread(small); gray = new cv.Mat(); edges = new cv.Mat();
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
      cv.Canny(gray, edges, 40, 140);
      k = cv.Mat.ones(3, 3, cv.CV_8U); cv.dilate(edges, edges, k);
      contours = new cv.MatVector(); hier = new cv.Mat();
      cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      const area0 = small.width * small.height; let best = null, bestA = 0;
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i), a = cv.contourArea(c);
        if (a > area0 * 0.12 && a > bestA) {
          const ap = new cv.Mat(); cv.approxPolyDP(c, ap, 0.02 * cv.arcLength(c, true), true);
          if (ap.rows === 4 && cv.isContourConvex(ap)) {
            const pts = []; for (let r = 0; r < 4; r++) pts.push({ x: ap.data32S[r * 2], y: ap.data32S[r * 2 + 1] });
            best = order(pts); bestA = a;
          }
          ap.delete();
        }
        c.delete();
      }
      return best;
    } catch (e) { return null; }
    finally { [src, gray, edges, k, contours, hier].forEach((m) => m && m.delete && m.delete()); }
  }

  /* ---------- perspective flattening (homography, bilinear) ---------- */
  function homography(from, to) { // 3x3 mapping points "to" -> "from" (for inverse warping)
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const { x, y } = to[i], X = from[i].x, Y = from[i].y;
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
    }
    for (let c = 0; c < 8; c++) { // gaussian elimination
      let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
    }
    return b.map((v, i) => v / A[i][i]).concat(1);
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  // True width/height of a rectangle seen at an angle (Zhang & He, whiteboard scanning), camera centre at the image centre.
  function trueAspect(q, cw, ch) {
    const u0 = cw / 2, v0 = ch / 2, P = (p) => [p.x, p.y, 1];
    const m1 = P(q[0]), m2 = P(q[1]), m3 = P(q[3]), m4 = P(q[2]); // TL, TR, BL, BR
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3), k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    const n2 = m2.map((v, i) => k2 * v - m1[i]), n3 = m3.map((v, i) => k3 * v - m1[i]);
    const simple = Math.sqrt((n2[0] ** 2 + n2[1] ** 2) / (n3[0] ** 2 + n3[1] ** 2));
    if (Math.abs(n2[2]) < 1e-6 || Math.abs(n3[2]) < 1e-6) return simple; // looking straight down
    const f2 = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0) + (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / (n2[2] * n3[2]);
    if (!(f2 > 0)) return simple;
    const M = (n) => { const a = n[0] - u0 * n[2], b = n[1] - v0 * n[2]; return (a * a + b * b) / f2 + n[2] * n[2]; };
    const r = Math.sqrt(M(n2) / M(n3));
    return isFinite(r) && r > 0.2 && r < 5 ? r : simple;
  }
  function flatten(img, q) { // img: canvas, q: 4 ordered points in img pixels
    let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    let ar = trueAspect(q, img.width, img.height);
    for (const std of [8.5 / 11, 11 / 8.5, 210 / 297, 297 / 210, 8.5 / 14, 14 / 8.5]) if (Math.abs(ar / std - 1) < 0.07) { ar = std; break; } // snap to letter / A4 / legal
    if (w / h > ar) h = w / ar; else w = h * ar;
    const k = Math.min(1, MAX_OUT / Math.max(w, h)); w = Math.max(10, Math.round(w * k)); h = Math.max(10, Math.round(h * k));
    const H = homography(q, [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]);
    const sw = img.width, sh = img.height, S = img.getContext("2d").getImageData(0, 0, sw, sh).data;
    const out = document.createElement("canvas"); out.width = w; out.height = h;
    const oc = out.getContext("2d"), O = oc.createImageData(w, h), D = O.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const z = H[6] * x + H[7] * y + 1, fx = (H[0] * x + H[1] * y + H[2]) / z, fy = (H[3] * x + H[4] * y + H[5]) / z;
        const x0 = Math.max(0, Math.min(sw - 2, fx | 0)), y0 = Math.max(0, Math.min(sh - 2, fy | 0)), ax = Math.min(1, Math.max(0, fx - x0)), ay = Math.min(1, Math.max(0, fy - y0));
        const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const t = S[i00 + c] + (S[i10 + c] - S[i00 + c]) * ax, u = S[i01 + c] + (S[i11 + c] - S[i01 + c]) * ax;
          D[o + c] = t + (u - t) * ay;
        }
        D[o + 3] = 255;
      }
    }
    oc.putImageData(O, 0, 0);
    return out;
  }

  /* ---------- clean-up: even out the lighting, then Color / Gray / B&W ---------- */
  function enhance(src, mode) {
    const w = src.width, h = src.height;
    // paper brightness estimate: shrink, take the brightest nearby, smooth, stretch back up
    const sw = Math.max(8, Math.round(w / 24)), sh = Math.max(8, Math.round(h / 24));
    const s = document.createElement("canvas"); s.width = sw; s.height = sh; const sc = s.getContext("2d");
    sc.imageSmoothingQuality = "high"; sc.drawImage(src, 0, 0, sw, sh);
    const sd = sc.getImageData(0, 0, sw, sh), m = new Uint8ClampedArray(sd.data);
    for (let pass = 0; pass < 2; pass++) for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const o = (y * sw + x) * 4;
      for (let c = 0; c < 3; c++) {
        let mx = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = Math.min(sh - 1, Math.max(0, y + dy)), xx = Math.min(sw - 1, Math.max(0, x + dx)); mx = Math.max(mx, (pass ? sd.data : m)[(yy * sw + xx) * 4 + c]); }
        (pass ? m : sd.data)[o + c] = mx;
      }
    }
    sc.putImageData(new ImageData(m, sw, sh), 0, 0);
    const big = document.createElement("canvas"); big.width = w; big.height = h; const bc = big.getContext("2d");
    bc.filter = "blur(2px)"; bc.imageSmoothingQuality = "high"; bc.drawImage(s, 0, 0, w, h);
    const B = bc.getImageData(0, 0, w, h).data;
    const ctx = src.getContext("2d"), I = ctx.getImageData(0, 0, w, h), P = I.data;
    for (let i = 0; i < P.length; i += 4) {
      let r = Math.min(255, (P[i] / Math.max(40, B[i])) * 250), g = Math.min(255, (P[i + 1] / Math.max(40, B[i + 1])) * 250), b = Math.min(255, (P[i + 2] / Math.max(40, B[i + 2])) * 250);
      if (mode === "color") { // a little extra contrast so ink stays strong
        P[i] = r < 235 ? r * 0.92 : r; P[i + 1] = g < 235 ? g * 0.92 : g; P[i + 2] = b < 235 ? b * 0.92 : b;
      } else {
        let L = 0.299 * r + 0.587 * g + 0.114 * b;
        if (mode === "bw") L = L > 185 ? 255 : L < 140 ? 0 : ((L - 140) / 45) * 255;
        else L = L < 235 ? L * 0.9 : L;
        P[i] = P[i + 1] = P[i + 2] = L;
      }
    }
    ctx.putImageData(I, 0, 0);
    return src;
  }
  const cloneCanvas = (c) => { const o = document.createElement("canvas"); o.width = c.width; o.height = c.height; o.getContext("2d").drawImage(c, 0, 0); return o; };
  function rotate(c) { const o = document.createElement("canvas"); o.width = c.height; o.height = c.width; const x = o.getContext("2d"); x.translate(o.width, 0); x.rotate(Math.PI / 2); x.drawImage(c, 0, 0); return o; }
  const toBlob = (c, mode) => new Promise((r) => c.toBlob(r, mode === "bw" ? "image/png" : "image/jpeg", 0.85));

  /* ---------- the scanner screen ---------- */
  function open({ title = "Scan", onDone, onCancel } = {}) {
    const pages = []; // { blob, url, w, h, mode }
    let stream = null, mode = store.get("crmScanMode", "color"), live = null, cv = null, timer = 0, busy = false;
    const ov = document.createElement("div"); ov.className = "cam scan";
    ov.innerHTML = `<div class="ctop"><button type="button" data-x aria-label="Close scanner">✕</button><div class="smodes">${MODES.map(([k, l]) => `<button type="button" data-mode="${k}">${l}</button>`).join("")}</div><button type="button" data-pick aria-label="Pick a photo">🖼️</button></div>
      <div class="cview"><video playsinline autoplay muted></video><canvas class="sline"></canvas><div class="shint">${esc(title)}: hold the page flat in view</div><div class="cflash"></div></div>
      <div class="cbot"><button type="button" class="cthumb" data-review aria-label="Pages"><img alt=""><b></b></button><button type="button" class="cshut" data-shut aria-label="Scan page"></button><button type="button" class="csave" data-save>Save</button></div>`;
    document.body.appendChild(ov); document.body.style.overflow = "hidden";
    const video = ov.querySelector("video"), line = ov.querySelector(".sline"), hint = ov.querySelector(".shint");
    const paintModes = (root = ov) => root.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
    const paint = () => {
      paintModes();
      const th = ov.querySelector(".cthumb"), last = pages[pages.length - 1];
      th.classList.toggle("has", !!last); th.querySelector("img").src = last ? last.url : ""; th.querySelector("b").textContent = pages.length || "";
      ov.querySelector("[data-save]").textContent = pages.length ? `Save ${pages.length}` : "Save";
    };
    const stop = () => { clearInterval(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; };
    const close = (cancel) => { stop(); pages.forEach((p) => URL.revokeObjectURL(p.url)); ov.remove(); if (!document.querySelector(".scrim")) document.body.style.overflow = ""; if (cancel && onCancel) onCancel(); };

    // the video is shown "contain", so frame pixels map to the screen with one scale + offset
    const frameBox = () => { const r = video.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight, k = Math.min(r.width / vw, r.height / vh); return { k, ox: (r.width - vw * k) / 2, oy: (r.height - vh * k) / 2, r }; };
    const small = document.createElement("canvas");
    const detectLive = () => {
      if (!cv || !video.videoWidth || busy || document.hidden) return;
      const k = DETECT_W / video.videoWidth; small.width = DETECT_W; small.height = Math.round(video.videoHeight * k);
      small.getContext("2d").drawImage(video, 0, 0, small.width, small.height);
      const q = findPage(cv, small); live = q ? q.map((p) => ({ x: p.x / k, y: p.y / k })) : null;
      const b = frameBox(); line.width = b.r.width * devicePixelRatio; line.height = b.r.height * devicePixelRatio;
      const c = line.getContext("2d"); c.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); c.clearRect(0, 0, b.r.width, b.r.height);
      if (live) {
        c.beginPath(); live.forEach((p, i) => c[i ? "lineTo" : "moveTo"](b.ox + p.x * b.k, b.oy + p.y * b.k)); c.closePath();
        c.fillStyle = "rgba(141,198,63,.22)"; c.fill(); c.lineWidth = 3; c.strokeStyle = "#8DC63F"; c.stroke();
      }
      hint.textContent = live ? "Page found: tap the button" : "Hold the page flat in view, on a darker surface if you can";
    };
    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 3264 }, height: { ideal: 2448 } }, audio: false });
        video.srcObject = stream; await video.play().catch(() => {});
      } catch { hint.textContent = "Camera isn't available here: tap 🖼️ to scan a photo instead"; }
      loadCV().then((c) => { cv = c; detectLive(); }).catch(() => { hint.textContent = "Couldn't load the page finder: drag the corners yourself after you snap."; });
      timer = setInterval(detectLive, 300);
    };

    // corner adjust + preview of one page
    const adjust = (img, quad0) => {
      busy = true;
      const box = document.createElement("div"); box.className = "sadj";
      box.innerHTML = `<div class="ctop"><button type="button" data-back>Retake</button><div class="smodes">${MODES.map(([k, l]) => `<button type="button" data-mode="${k}">${l}</button>`).join("")}</div><button type="button" data-auto title="Find the page again">⟲</button></div>
        <div class="sstage"><canvas class="simg"></canvas><svg class="squad"></svg></div>
        <div class="sfoot"><span class="mini">Drag the corners to the page edges</span><button type="button" class="btn primary" data-keep>Next ›</button></div>`;
      ov.appendChild(box); paintModes(box);
      const cvs = box.querySelector(".simg"), svg = box.querySelector(".squad"), stage = box.querySelector(".sstage");
      const sr = stage.getBoundingClientRect(), k = Math.min(sr.width / img.width, sr.height / img.height);
      cvs.width = Math.round(img.width * k); cvs.height = Math.round(img.height * k); cvs.getContext("2d").drawImage(img, 0, 0, cvs.width, cvs.height);
      const ox = (sr.width - cvs.width) / 2, oy = (sr.height - cvs.height) / 2;
      cvs.style.left = ox + "px"; cvs.style.top = oy + "px";
      const inset = (m) => [{ x: img.width * m, y: img.height * m }, { x: img.width * (1 - m), y: img.height * m }, { x: img.width * (1 - m), y: img.height * (1 - m) }, { x: img.width * m, y: img.height * (1 - m) }];
      let q = (quad0 || inset(0.06)).map((p) => ({ ...p }));
      const drawQ = () => {
        const P = q.map((p) => [ox + p.x * k, oy + p.y * k]);
        svg.innerHTML = `<polygon points="${P.map((p) => p.join(",")).join(" ")}" fill="rgba(141,198,63,.18)" stroke="#8DC63F" stroke-width="3"/>` +
          P.map((p, i) => `<circle data-h="${i}" cx="${p[0]}" cy="${p[1]}" r="18" fill="rgba(255,255,255,.35)" stroke="#fff" stroke-width="3"/>`).join("");
      };
      drawQ();
      let drag = -1;
      svg.addEventListener("pointerdown", (e) => {
        const r = svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        let bi = -1, bd = 60; q.forEach((p, i) => { const d = Math.hypot(ox + p.x * k - x, oy + p.y * k - y); if (d < bd) { bd = d; bi = i; } });
        if (bi < 0) return; drag = bi; svg.setPointerCapture(e.pointerId); e.preventDefault();
      });
      svg.addEventListener("pointermove", (e) => {
        if (drag < 0) return; const r = svg.getBoundingClientRect();
        q[drag] = { x: Math.max(0, Math.min(img.width, (e.clientX - r.left - ox) / k)), y: Math.max(0, Math.min(img.height, (e.clientY - r.top - oy) / k)) }; drawQ();
      });
      svg.addEventListener("pointerup", () => { drag = -1; });
      box.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; store.set("crmScanMode", mode); paintModes(box); paintModes(); }));
      box.querySelector("[data-auto]").addEventListener("click", () => {
        if (!cv) return; const kk = DETECT_W / img.width; small.width = DETECT_W; small.height = Math.round(img.height * kk);
        small.getContext("2d").drawImage(img, 0, 0, small.width, small.height);
        const f = findPage(cv, small); q = f ? f.map((p) => ({ x: p.x / kk, y: p.y / kk })) : inset(0.06); drawQ();
      });
      box.querySelector("[data-back]").addEventListener("click", () => { box.remove(); busy = false; });
      box.querySelector("[data-keep]").addEventListener("click", () => { box.remove(); preview(img, q); });
    };

    const preview = (img, q) => {
      const box = document.createElement("div"); box.className = "sadj";
      box.innerHTML = `<div class="ctop"><button type="button" data-back>‹ Corners</button><div class="smodes">${MODES.map(([k, l]) => `<button type="button" data-mode="${k}">${l}</button>`).join("")}</div><button type="button" data-rot title="Rotate">↻</button></div>
        <div class="sstage"><div class="swork">Straightening…</div><img class="sprev" alt=""></div>
        <div class="sfoot"><button type="button" class="btn ghost" data-retake>Retake</button><button type="button" class="btn primary" data-add>Keep page</button></div>`;
      ov.appendChild(box); paintModes(box);
      let flat = null, shown = null, turns = 0;
      const render = () => setTimeout(() => {
        let c = cloneCanvas(flat); for (let t = 0; t < turns; t++) c = rotate(c);
        shown = enhance(c, mode); const im = box.querySelector(".sprev"); im.src = shown.toDataURL("image/jpeg", 0.8); box.querySelector(".swork").hidden = true;
      }, 30);
      setTimeout(() => { flat = flatten(img, q); render(); }, 30);
      box.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; store.set("crmScanMode", mode); paintModes(box); paintModes(); if (flat) render(); }));
      box.querySelector("[data-rot]").addEventListener("click", () => { turns = (turns + 1) % 4; if (flat) render(); });
      box.querySelector("[data-back]").addEventListener("click", () => { box.remove(); adjust(img, q); });
      box.querySelector("[data-retake]").addEventListener("click", () => { box.remove(); busy = false; });
      box.querySelector("[data-add]").addEventListener("click", async () => {
        if (!shown) return; const blob = await toBlob(shown, mode);
        pages.push({ blob, url: URL.createObjectURL(blob), w: shown.width, h: shown.height, mode }); box.remove(); busy = false; paint();
      });
    };

    const snapFrame = () => {
      const c = document.createElement("canvas"); c.width = video.videoWidth; c.height = video.videoHeight; c.getContext("2d").drawImage(video, 0, 0);
      const fl = ov.querySelector(".cflash"); fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go");
      adjust(c, live ? live.map((p) => ({ ...p })) : null);
    };
    const pickPhoto = () => {
      const inp = document.createElement("input"); inp.type = "file"; inp.accept = "image/*"; inp.style.display = "none"; document.body.appendChild(inp);
      inp.addEventListener("change", async () => {
        const f = inp.files[0]; inp.remove(); if (!f) return;
        try {
          const bm = await createImageBitmap(f, { imageOrientation: "from-image" }), k = Math.min(1, 3200 / Math.max(bm.width, bm.height));
          const c = document.createElement("canvas"); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k); c.getContext("2d").drawImage(bm, 0, 0, c.width, c.height);
          let q = null; if (cv) { const kk = DETECT_W / c.width; small.width = DETECT_W; small.height = Math.round(c.height * kk); small.getContext("2d").drawImage(c, 0, 0, small.width, small.height); const f2 = findPage(cv, small); q = f2 && f2.map((p) => ({ x: p.x / kk, y: p.y / kk })); }
          adjust(c, q);
        } catch { alertBox("Couldn't open that picture."); }
      });
      inp.click();
    };
    const alertBox = (msg) => { hint.textContent = msg; };
    const review = () => {
      if (!pages.length) return;
      const box = document.createElement("div"); box.className = "ctagsheet creview";
      const draw = () => {
        if (!pages.length) { box.remove(); paint(); return; }
        box.innerHTML = `<div class="ctaghead"><b>${pages.length} page${pages.length === 1 ? "" : "s"}</b><button type="button" data-tx aria-label="Back">✕</button></div>
          <div class="crgrid">${pages.map((p, i) => `<div class="crit"><img src="${p.url}" alt="" style="aspect-ratio:auto;object-fit:contain;background:#eee"><span class="crtag">Page ${i + 1} · ${p.mode === "bw" ? "B&amp;W" : p.mode === "gray" ? "Gray" : "Color"}</span><button type="button" class="crdel" data-rd="${i}" aria-label="Delete page">✕</button>${i ? `<button type="button" class="crup" data-up="${i}" aria-label="Move page up">↑</button>` : ""}</div>`).join("")}</div>
          <div style="display:flex;gap:8px;margin-top:12px"><button type="button" class="btn ghost" data-tx2>Scan more</button><button type="button" class="btn primary" data-rs>Save ${pages.length} page${pages.length === 1 ? "" : "s"}</button></div>`;
        box.querySelector("[data-tx]").addEventListener("click", () => { box.remove(); paint(); });
        box.querySelector("[data-tx2]").addEventListener("click", () => { box.remove(); paint(); });
        box.querySelector("[data-rs]").addEventListener("click", () => { box.remove(); save(); });
        box.querySelectorAll("[data-rd]").forEach((b) => b.addEventListener("click", () => { const [p] = pages.splice(+b.dataset.rd, 1); URL.revokeObjectURL(p.url); draw(); }));
        box.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => { const i = +b.dataset.up; [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; draw(); }));
      };
      ov.appendChild(box); draw();
    };
    let armed = 0;
    ov.querySelector("[data-x]").addEventListener("click", () => {
      if (pages.length && Date.now() - armed > 3000) { armed = Date.now(); hint.textContent = `Tap ✕ again to throw away ${pages.length} page${pages.length === 1 ? "" : "s"}`; return; }
      close(true);
    });
    const save = () => { if (!pages.length) return close(true); const out = pages.map((p) => ({ blob: p.blob, w: p.w, h: p.h, mode: p.mode })); pages.length = 0; close(); onDone && onDone(out); };
    ov.querySelectorAll(".ctop [data-mode]").forEach((b) => b.addEventListener("click", () => { mode = b.dataset.mode; store.set("crmScanMode", mode); paint(); }));
    ov.querySelector("[data-pick]").addEventListener("click", pickPhoto);
    ov.querySelector("[data-review]").addEventListener("click", review);
    ov.querySelector("[data-save]").addEventListener("click", save);
    ov.querySelector("[data-shut]").addEventListener("click", () => { if (busy) return; if (!stream || !video.videoWidth) return pickPhoto(); snapFrame(); });
    paint(); start();
  }

  window.DocScanner = { open, loadCV };
})();
