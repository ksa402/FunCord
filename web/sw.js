// Opens the site at once also on a weak connection: the newest version whenever the network answers, else the last one.
const NAME = "funcord";
self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url); if (e.request.method !== "GET" || u.origin !== location.origin || !/(^\/|\/|\.(js|css|wasm|woff2|png|mp3|webmanifest|txt))$/.test(u.pathname)) return;
  e.respondWith((async () => {
    const box = await caches.open(NAME), key = u.origin + u.pathname;
    try { const r = await fetch(e.request, { signal: AbortSignal.timeout(6000) }); if (r.ok) box.put(key, r.clone()); return r; } catch (x) { const old = await box.match(key); if (old) return old; throw x; }
  })());
});
