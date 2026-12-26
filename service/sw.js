// Service app: opens without a signal. The app itself is saved on the phone; the last tank records and hauling screen seen are kept
// by app.js, which also holds pick-ups logged offline and sends them when the signal is back.
const CACHE = "service-v11";
const SHELL = ["/service/", "/service/app.js?v=9", "/service/gauge.js?v=2", "/portal/net.js?v=1", "/portal/glasses.js?v=1", "/service/app.css?v=1", "/crm/app.css?v=38", "/service/icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith("service-") && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request).then((r) => r || (e.request.mode === "navigate" ? caches.match("/service/") : Response.error()))));
});
