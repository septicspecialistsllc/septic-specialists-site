/* Septic Specialists – every team app loads this first. Phones cut requests off when you leave an app or the screen wakes up
   (Safari calls it "Load failed"). Reading is tried again by itself. Saving never is, so nothing gets saved twice. */
(() => {
  "use strict";
  const real = window.fetch.bind(window), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shown = () => (document.hidden ? new Promise((r) => { const f = () => { if (!document.hidden) { document.removeEventListener("visibilitychange", f); r(); } }; document.addEventListener("visibilitychange", f); }) : Promise.resolve());
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url || String(input), location.href), read = String((init && init.method) || (input && input.method) || "GET").toUpperCase() === "GET";
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return real(input, init);
    for (let i = 0; ; i++) {
      try { return await real(input, init); }
      catch (e) {
        if (e && e.name === "AbortError") throw e;
        if (!read) throw new TypeError("The connection dropped. Check whether it saved before you try again.");
        if (!navigator.onLine || i >= 2) throw new TypeError("No connection. Check your signal and try again.");
        await shown(); await wait(i ? 1200 : 300);
      }
    }
  };
})();
