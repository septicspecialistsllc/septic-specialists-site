// Fleet app service worker: lets the app install to the home screen and open fast.
// The app shell is cached; equipment, readings and photos always come from the network.
const CACHE = "fleet-v10";
const SHELL = ["/fleet/", "/fleet/app.js?v=9", "/fleet/help.js?v=1", "/fleet/live-map.js?v=1", "/crm/app.css?v=16", "/fleet/icon-192.png", "/fleet/icon-180.png", "/inventory/vendor/qrcode.js", "/inventory/vendor/html5-qrcode.min.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("fleet-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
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
