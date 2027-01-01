# Gotchas

Traps found while building Fieldline. One line each, the rule first.

- **Reload on `controllerchange` only after the user accepted an update.** The first service-worker install also fires it (because of `clients.claim()`), so an unconditional reload throws away a fresh visitor's first edits. Found 2027-01-01: new boards lost their first shapes.
- **Detect double-click on the second release, not the second press.** Treating the second press as a double-click makes "click to select, then quickly drag" do nothing.
- **Clamp polyline corner radii to half of each adjacent segment.** `arcTo` with a radius larger than a short jog draws a visible loop on orthogonal connectors.
- **Never show an element's label while its text editor is open.** The painter skips `editingId`; forgetting that draws the text twice, offset by sub-pixel rounding.
- **Give generated evidence files a full timestamp in the name.** Naming benchmark results by date and commit let a later single-scenario run overwrite the three-run results the docs cited.
- **Densify a pen stroke before cutting it with the eraser.** Simplification leaves long straight strokes with two samples, so a sample-based eraser misses their middle.
- **Run the clean-checkout check before calling the build reproducible.** It found a lockfile that no longer matched package.json.
- **Firefox tests run over WebDriver BiDi, where some Playwright options do nothing.** `reducedMotion` and `forcedColors` need Firefox prefs (the harness sets them), `hasTouch` gives no touch at all, and Playwright's sandboxed helper trips our CSP with an inline-script report from "sandbox eval code". The harness drops only that report and fails on any other CSP violation.
- **Playwright routing never sees a service worker update check.** To publish a new worker version in a test, write it to the dev server's `FIELDLINE_OVERRIDE_DIR` folder instead.
- **Never run two browser test files in parallel.** Each starts the dev server on port 4173; `--test-concurrency=1` is required, and without it the run hangs.
- **Run `node scripts/build-sw-manifest.js` after changing any file under `src/`, `styles/`, `public/icons` or `index.html`, and commit it with the change.** The manifest hash is how returning visitors get new code; CI fails when it is stale. Found 2027-01-01: four commits of fixes shipped with the old hash.
- **Pass test files to `node --test` as quoted globs (`"tests/unit/*.test.js"`), never a folder.** Node 26 accepts a folder; Node 22 (CI) treats it as a missing file and fails. Found on the first CI run, 2027-01-01.
- **Miniflare 5 refuses the option shape its own README shows.** Build options from the real config with `unstable_getMiniflareWorkerOptions("wrangler.toml")` (from wrangler), drop `modulesRules` for a single-file bundle, and pass them through `convertV4MiniflareOptions`. Found 2027-01-01 writing the realtime Worker tests.
- **Playwright's `waitForFunction` does not await a promise the page function returns.** An async predicate passes at once; poll `page.evaluate` from Node instead (see `pollPage` in `tests/browser/collab.test.js`).
- **Only HTTP 410 from the write-back endpoint means a board is deleted.** The room wipes its storage on 410; treating 404 the same would erase every room the moment the endpoint is misrouted or not yet deployed.
- **Vercel serves a matching file before it applies a rewrite.** A root `index.html` would always answer `/`, so the landing rewrite never ran; the editor is `app.html` for that reason. `scripts/serve.js` reads `vercel.json` and follows the same order, so a local run shows the problem too. Found 2027-01-01.
- **Every non-2xx `fetch` logs "Failed to load resource" in the browser console, and no script can prevent it.** Tests of API error paths filter exactly those lines (`unexpectedErrors` in `tests/browser/api-stub.js`); the app itself makes no API request until the user asks for an account or hosted link, so the normal console stays clean.
- **Rebuild the website after changing `site/pages/`, `CHANGELOG.md`, the rendered docs or a template:** `node scripts/build-site.js` (after a template change, `node scripts/build-template-previews.js` and `node scripts/build-og-images.js` first). The output in `site/` is committed and served as is.
- **Playwright's `routeWebSocket` replaces the page's WebSocket, so the CSP never sees the socket.** A browser test that passes with it proves nothing about `connect-src`; check the CSP separately. Found 2027-01-01 writing `tests/browser/cloud.test.js`.
- **Vercel Sensitive variables cannot be read back, not even by `vercel env pull`.** A secret that another service (the realtime Worker) must share has to be generated once and kept elsewhere before it is added; see docs/realtime.md, Deploy.
