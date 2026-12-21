// CRM service worker: lets the app install to the home screen and open fast.
// The app shell is cached; job data and files always come from the network.
const CACHE = "crm-v20";
const SHELL = ["/crm/", "/crm/app.css?v=14", "/crm/app.js?v=14", "/crm/assistant.js?v=4", "/crm/siteplan.js?v=7", "/crm/receipts.js?v=5", "/crm/stats.js?v=1", "/crm/icon-192.png", "/crm/icon-180.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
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
