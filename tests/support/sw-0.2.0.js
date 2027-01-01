/*
 * The service worker exactly as Fieldline 0.2.0 shipped it (commit e6b7cde), kept so
 * tests/browser/update.test.js can install it and prove that the current worker replaces it, and
 * keeps its open pages working, without any user action. Never edit this file.
 */
importScripts("sw-manifest.js");

const PREFIX = "fieldline-shell-";
const VERSION = `${PREFIX}${self.FIELDLINE_VERSION}`;
const META = "fieldline-sw-meta";
const scope = self.registration.scope;
const at = (path) => new URL(path, scope).href;
const STATE_URL = at("./__fieldline-sw-state");
const NETWORK = "network";

/*
 * Persistent state, because the browser stops idle workers and in-memory data goes with them:
 * active   the release cache of the last worker of this generation that activated
 * clients  client id -> the release cache its page loaded from, or "network" for website pages
 * retired  caches of earlier releases, deleted once no open page uses them
 */
let state = null;
let reading = null;
let writing = Promise.resolve();
// Pages whose navigation this worker answered but that may not be listed by clients.matchAll() yet.
const loading = new Set();

/** `fresh` rereads the stored copy, which another worker may have changed since this one read it. */
function loadState({ fresh = false } = {}) {
  if (reading && !fresh) return reading;
  reading = (async () => {
    await writing;
    const saved = await (await caches.open(META)).match(STATE_URL);
    const parsed = saved ? await saved.json().catch(() => null) : null;
    state = { active: parsed?.active ?? null, clients: parsed?.clients ?? {}, retired: parsed?.retired ?? [] };
    return state;
  })();
  return reading;
}

function saveState() {
  writing = writing.then(async () => {
    const body = JSON.stringify(state);
    await (await caches.open(META)).put(STATE_URL, new Response(body, { headers: { "Content-Type": "application/json" } }));
  }).catch(() => {});
  return writing;
}

async function assign(clientId, release) {
  if (!clientId) return;
  const s = await loadState();
  s.clients[clientId] = release;
  loading.add(clientId);
  await saveState();
}

/** Forgets closed pages and deletes retired release caches that no open page uses any more. */
async function prune() {
  const s = await loadState();
  const open = new Set((await self.clients.matchAll({ type: "window", includeUncontrolled: true })).map((c) => c.id));
  for (const id of Object.keys(s.clients)) {
    if (open.has(id)) loading.delete(id);
    else if (!loading.has(id)) delete s.clients[id];
  }
  const used = new Set(Object.values(s.clients));
  const gone = s.retired.filter((name) => name !== VERSION && !used.has(name));
  s.retired = s.retired.filter((name) => !gone.includes(name));
  await Promise.all(gone.map((name) => caches.delete(name)));
  await saveState();
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      // addAll is atomic: if any file fails, the install fails and the old version stays active.
      await cache.addAll(self.FIELDLINE_SHELL.map((p) => new Request(p, { cache: "reload" })));
      // A worker from before this generation never records itself in the state, and its page code
      // can never offer a waiting worker to the user, so those users would stay on it forever.
      // Take over from such a worker once; from then on every update waits for the user's Reload.
      const s = await loadState({ fresh: true });
      const predatesFix = self.registration.active && !(s.active && (await caches.has(s.active)));
      if (predatesFix) await self.skipWaiting();
    })(),
  );
});

// Open pages switch to this worker before its activate event runs, and their requests arrive
// at once, before those pages are recorded as belonging to the previous release.
let activated;
const activation = new Promise((resolve) => (activated = resolve));

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const s = await loadState({ fresh: true });
      const others = (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== VERSION);
      // Pages already open loaded from the release that was active until now: the recorded one, or
      // for a worker from before this generation, the oldest cache (caches.keys() keeps creation order).
      const previous = s.active && s.active !== VERSION && others.includes(s.active) ? s.active : (others[0] ?? VERSION);
      for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) s.clients[c.id] ??= previous;
      s.active = VERSION;
      s.retired = [...new Set([...s.retired, ...others])];
      await saveState();
      await prune();
      await self.clients.claim();
    })().finally(activated),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "skip-waiting") self.skipWaiting();
});

/**
 * Prunes once the new page is listed. On a reload the page it replaces is gone by then, so the
 * previous release's cache can go as soon as the last page using it has been replaced.
 */
async function settle(clientId) {
  for (let i = 0; clientId && i < 50 && !(await self.clients.get(clientId)); i++) await new Promise((r) => setTimeout(r, 200));
  await prune();
}

async function navigate(event, path) {
  const editor = path === "app" || path === "app.html";
  const cache = await caches.open(VERSION);
  const shell = await cache.match(at("./app.html"));
  if (editor && shell) {
    // Cache-first, revalidated in the background by an update check: a new release installs as a
    // whole and is offered to the user, instead of new HTML arriving next to old modules.
    event.waitUntil(Promise.all([assign(event.resultingClientId, VERSION).then(() => settle(event.resultingClientId)), self.registration.update().catch(() => {})]));
    return shell;
  }
  event.waitUntil(assign(event.resultingClientId, editor ? VERSION : NETWORK).then(() => settle(event.resultingClientId)));
  try {
    return await fetch(event.request);
  } catch {
    // The website pages are not cached; offline, the editor is the useful place to land.
    if (!editor && shell) return Response.redirect(at("./app"), 302);
    return new Response("Fieldline is offline and the app shell is not cached yet.", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

async function subresource(event) {
  const req = event.request;
  if ((await loadState()).active !== VERSION) await Promise.race([activation, new Promise((r) => setTimeout(r, 3000))]);
  const s = await loadState();
  const release = s.clients[event.clientId] ?? VERSION;
  if (release === NETWORK) {
    try {
      return await fetch(req);
    } catch (error) {
      const hit = await (await caches.open(VERSION)).match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw error;
    }
  }
  const name = release !== VERSION && (await caches.has(release)) ? release : VERSION;
  const hit = await (await caches.open(name)).match(req, { ignoreSearch: true });
  return hit ?? fetch(req);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname.slice(new URL(scope).pathname.length);
  // Account and share requests always go to the network and are never cached.
  if (path.startsWith("api/")) return;
  event.respondWith(req.mode === "navigate" ? navigate(event, path) : subresource(event));
});
