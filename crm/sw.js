// CRM service worker: lets the app install to the home screen and open fast.
// The app shell is cached; job data and files always come from the network.
const CACHE = "crm-v68";
const SHELL = ["/crm/", "/crm/app.css?v=38", "/crm/app.js?v=56", "/crm/pay.js?v=1", "/crm/pricing.js?v=1", "/crm/permitscan.js?v=3", "/crm/assistant.js?v=7", "/crm/agents.js?v=2", "/crm/siteplan.js?v=8", "/crm/receipts.js?v=9", "/portal/net.js?v=1", "/portal/glasses.js?v=1", "/crm/workorders.js?v=1", "/crm/sandplan.js?v=1", "/crm/scanner.js?v=2", "/crm/stats.js?v=1", "/portal/bars.js?v=1", "/crm/icon-192.png", "/crm/icon-180.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // Versioned files (?v=…) and vendor libraries: show the saved copy straight away (fast on phones),
  // and refresh it in the background so the next load has any change.
  if (/[?&]v=/.test(url.search) || url.pathname.includes("/vendor/")) {
    e.respondWith(caches.open(CACHE).then((c) => c.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    })));
    return;
  }
  if (!url.pathname.startsWith("/crm/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/crm/")))
  );
});
