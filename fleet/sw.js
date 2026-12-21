// Fleet app service worker: lets the app install to the home screen and open fast.
// The app shell is cached; equipment, readings and photos always come from the network.
const CACHE = "fleet-v3";
const SHELL = ["/fleet/", "/fleet/app.js?v=3", "/fleet/help.js?v=1", "/fleet/live-map.js?v=1", "/crm/app.css?v=13", "/fleet/icon-192.png", "/fleet/icon-180.png", "/inventory/vendor/qrcode.js", "/inventory/vendor/html5-qrcode.min.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("fleet-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (!url.pathname.startsWith("/fleet/")) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/fleet/")))
  );
});
