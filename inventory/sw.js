// Inventory service worker: lets the app install to the home screen and open fast.
// The app shell is cached; inventory data and photos always come from the network.
const CACHE = "inventory-v1";
const SHELL = ["/inventory/", "/inventory/app.css?v=1", "/inventory/app.js?v=1", "/inventory/icon-192.png", "/inventory/icon-180.png", "/inventory/vendor/qrcode.js", "/inventory/vendor/html5-qrcode.min.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (!url.pathname.startsWith("/inventory/")) return;
  // network first, fall back to cache when offline
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("/inventory/")))
  );
});
