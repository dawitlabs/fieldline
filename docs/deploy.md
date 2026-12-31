# Deploying Fieldline

Fieldline is static files. There is no build step and no server code.

## What to upload

`index.html`, `manifest.webmanifest`, `sw.js`, `sw-manifest.js`, `styles/`, `src/`, `public/`. Optional: `examples/`, `benchmarks/`, `docs/`. Do not upload `node_modules/`, `tests/` or `test-results/`.

Before uploading a changed version, regenerate the service-worker file list and cache version:

```sh
node scripts/build-sw-manifest.js
```

## Hosting at a sub-path

All URLs are relative, so the app works at the root (`https://example.com/`) and at a sub-path such as GitHub Pages (`https://user.github.io/fieldline/`). The service worker registers with scope `./`, so it controls only its own folder. Serve over HTTPS (or `localhost`): service workers, the async clipboard and Web Locks need a secure context. Without them the editor still works online; offline use and some clipboard paths are unavailable.

Local check of a sub-path: `BASE_PATH=/fieldline/ node scripts/serve.js` and open `http://127.0.0.1:4173/fieldline/`.

## Recommended headers

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
```

Serve `.js` as `text/javascript` and `.webmanifest` as `application/manifest+json`. Cache `sw.js` and `sw-manifest.js` with `no-cache` so updates are noticed; other files can be cached normally because the service worker controls updates.

## Updates

When a new version is deployed, open tabs show "A new version of Fieldline is ready" with a Reload button. Reloading first saves pending changes. Old caches are deleted only after the new version activates.

## Rollback

Redeploy the previous files and regenerate `sw-manifest.js`; the changed hash makes clients install it as a new version. Boards in IndexedDB are not touched by deployments. A future format change would ship a migration and refuse to open newer files in older versions (docs/format.md).
