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
- **Measure canvas cost in a Chrome trace, not with `performance.now()` around the draw calls.** Canvas 2D only records commands; Chromium rasterizes them later inside the frame's `Commit`, which no JS timer sees. Found 2027-01-01: the 10k pan measured 12.6 ms of render but spent another 10 to 20 ms per frame in `Commit`.
- **Give each repainted strip its own rectangular clip.** One clip path made of two rectangles (an L shape) is not a rectangle to Skia, so every stroke under it went through a mask: strips cost about 11 ms of raster instead of about 4 ms.
- **Never `drawImage` a canvas onto itself to scroll it.** Chromium snapshots the canvas first (4.4 ms at 1366x768); copying through a second canvas costs about 1 ms.
- **Skia anti-aliases a diagonal stroke slightly differently under different clips.** Scrolled and repainted frames differ by up to 70 of 255 on diagonal edge pixels (with culling off too), so pixel tests compare with a threshold, not for equality.
- **Connectors paint above shapes, so the middle of a node is often a connector.** A benchmark or test that presses the node's center can drag a connector instead; find a point where `editor.hitTest` returns the node.

