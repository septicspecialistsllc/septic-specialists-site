/* Keeps the bottom bars at the bottom on phones.
   After the keyboard closes, an iPhone can leave fixed bars sitting where the top of the keyboard was, in the
   middle of the page. This nudges the page so the phone lays them out again, and if they're still too high,
   moves them down by the missing distance until the phone catches up. */
(() => {
  const root = document.documentElement;
  const css = document.createElement("style");
  css.textContent = ".tabs,.jobbar,.fab,.toast,.actions{translate:0 var(--bar-drop,0px)}#svh-probe{position:absolute;top:0;left:0;width:0;height:100vh;height:100svh;visibility:hidden;pointer-events:none}";
  document.head.appendChild(css);
  const probe = document.createElement("div"); probe.id = "svh-probe"; probe.setAttribute("aria-hidden", "true"); document.body.appendChild(probe);
  let drop = 0, timers = [];
  const typing = () => { const e = document.activeElement; return !!e && (e.tagName === "TEXTAREA" || e.tagName === "SELECT" || (e.tagName === "INPUT" && !/^(checkbox|radio|button|submit|file|range|color)$/i.test(e.type)) || e.isContentEditable); };
  const set = (n) => { if (n === drop) return; drop = n; n ? root.style.setProperty("--bar-drop", n + "px") : root.style.removeProperty("--bar-drop"); };
  function measure() {
    const bar = document.querySelector(".tabs"), vv = window.visualViewport;
    if (!bar || !bar.offsetHeight || typing() || (vv && vv.scale > 1.01)) return set(0);
    const bottom = bar.getBoundingClientRect().bottom - drop;
    const screen = Math.max(innerHeight, probe.offsetHeight, vv ? vv.height : 0), gap = Math.round(screen - bottom);
    set(gap > 40 && gap < screen * 0.7 ? gap : 0);
  }
  function nudge() {
    if (typing()) return;
    const y = window.scrollY, d = y > 0 ? -1 : 1;
    window.scrollTo({ top: y + d, behavior: "instant" });
    requestAnimationFrame(() => { if (Math.abs(window.scrollY - y) <= 1) window.scrollTo({ top: y, behavior: "instant" }); measure(); });
  }
  const settle = () => { timers.forEach(clearTimeout); timers = [60, 350, 900].map((t) => setTimeout(nudge, t)); };
  document.addEventListener("focusin", () => { if (typing()) set(0); });
  document.addEventListener("focusout", settle);
  // A pop-up that closes with the cursor still in it doesn't always say the field was left.
  new MutationObserver((ms) => { if (ms.some((m) => [...m.removedNodes].some((n) => n.classList && n.classList.contains("scrim")))) settle(); }).observe(document.body, { childList: true });
  let raf = 0; const soon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; measure(); }); };
  addEventListener("scroll", soon, { passive: true }); addEventListener("resize", soon); addEventListener("orientationchange", settle); addEventListener("pageshow", settle);
  if (window.visualViewport) visualViewport.addEventListener("resize", soon);
})();
