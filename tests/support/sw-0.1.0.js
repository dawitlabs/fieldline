/*
 * The service worker exactly as Fieldline 0.1.0 shipped it, kept so tests/browser/update.test.js can
 * install it and prove that the current worker moves its users to a new version on its own.
 * Never edit this file: real browsers still run this code.
 */
importScripts("sw-manifest.js");

const VERSION = `fieldline-shell-${self.FIELDLINE_VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      // addAll is atomic: if any file fails, the install fails and the old version stays active.
      await cache.addAll(self.FIELDLINE_SHELL.map((p) => new Request(p, { cache: "reload" })));
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("fieldline-shell-") && k !== VERSION).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "skip-waiting") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  // Account and share requests always go to the network and are never cached.
  if (path.startsWith("api/")) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      if (req.mode === "navigate") {
        const editor = path === "app" || path === "app.html";
        const cached = editor ? await cache.match(new URL("./app.html", self.registration.scope).href) : null;
        try {
          const fresh = await fetch(req);
          return fresh.ok || !cached ? fresh : cached;
        } catch {
          if (cached) return cached;
          // The website pages are not cached; offline, the editor is the useful place to land.
          if (!editor && (await cache.match(new URL("./app.html", self.registration.scope).href))) return Response.redirect(new URL("./app", self.registration.scope).href, 302);
          return new Response("Fieldline is offline and the app shell is not cached yet.", { status: 503, headers: { "Content-Type": "text/plain" } });
        }
      }
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return fetch(req);
    })(),
  );
});
