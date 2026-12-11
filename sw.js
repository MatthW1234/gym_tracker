const CACHE = "iron-log-v10";
const ASSETS = [
  "./index.html", "./planner.js?v=10", "./coverage.js?v=10", "./exercise-catalogue.js?v=10",
  "./manifest.json", "./icon-192.png", "./icon-512.png",
  "./vendor/react.production.min.js",
  "./vendor/react-dom.production.min.js",
  "./vendor/babel.min.js",
  "./vendor/html5-qrcode.min.js",
  "./vendor/fonts/bebas-neue-latin-400-normal.woff2",
  "./vendor/fonts/inter-latin-400-normal.woff2",
  "./vendor/fonts/inter-latin-500-normal.woff2",
  "./vendor/fonts/inter-latin-600-normal.woff2",
  "./vendor/fonts/inter-latin-700-normal.woff2",
  "./vendor/fonts/ibm-plex-mono-latin-400-normal.woff2",
  "./vendor/fonts/ibm-plex-mono-latin-500-normal.woff2",
  "./vendor/fonts/ibm-plex-mono-latin-600-normal.woff2",
];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Fetch the full release before activating, even if the HTTP cache has an older shell.
    await cache.addAll(ASSETS.map((path) => new Request(path, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("iron-log-") && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  const index = new URL("./index.html", self.registration.scope).href;
  if (request.mode === "navigate" && [self.registration.scope, index].includes(request.url.split("?")[0])) {
    e.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: "no-cache" });
        if (response.status < 500) return response;
      } catch {
        // Offline launches use the complete shell from the last installed release.
      }
      return (await caches.open(CACHE)).match(index);
    })());
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(request)) || fetch(request);
  })());
});
