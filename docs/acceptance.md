# Acceptance matrix

Every requirement ID from the brief (section 13) with its state and evidence. States: VERIFIED (evidence below, run on 2027-01-01), IMPLEMENTED-UNVERIFIED (built, not yet proven), IN PROGRESS, BLOCKED (needs something outside this environment), OUT OF SCOPE.

Test files: `tests/unit/*.test.js` (Node), `tests/browser/*.test.js` (Chromium 159 via playwright-core). Screenshots from browser runs go to `test-results/` (not committed); documentation screenshots are in `docs/evidence/`.

**Counts: 57 requirements. VERIFIED 54, IN PROGRESS 1, BLOCKED 2, IMPLEMENTED-UNVERIFIED 0.** VERIFIED here means verified in Chromium and Firefox on Linux (headless, mouse and keyboard); Safari and real touch devices are tracked under QA-05.

| ID | Requirement | State | Evidence |
|---|---|---|---|
| PR-01 | Original visual identity | VERIFIED | docs/design.md (three directions, choice and tokens); `docs/evidence/editor-light-1366.png`, `editor-dark-1366.png`; self-review of screenshots. An independent design review is not done. |
| PR-02 | Editor, library, templates, components, settings and help, read-only and presentation, error states | VERIFIED | quality.test.js (opens editor, panels, export, settings, shortcuts, templates, library); product.test.js (library, presentation, read-only, hostile import messages, conflict refusal); features.test.js (components, history) |
| PR-03 | Desktop, tablet and mobile layouts | VERIFIED | quality.test.js viewport matrix 1366×768, 1920×1080, 768×1024 (touch, 2×), 360×800 (2×), 390×844 (3×): no overflow, all bars visible, properties panel fits; screenshots reviewed by eye and two layout defects fixed |
| PR-04 | Native-only runtime | VERIFIED | `node scripts/check-deps.js` (0 dependencies, relative imports only, no eval); journey A asserts every request is same-origin; static serving from root verified, sub-path see RL-01 |
| EN-01 | Camera and coordinate spaces | VERIFIED | camera.test.js (round trips to ±1e7, anchored zoom, pinch, fit, clamps); product.test.js touch pinch; features.test.js picking at DPR 1.5 |
| EN-02 | Canonical document, schema, invariants | VERIFIED | store.test.js (invalid geometry, dangling parents, cycles, missing bindings, frozen elements); formats.test.js (newer format refused, all-or-nothing import). No older format exists yet, so no migration fixture. |
| EN-03 | Atomic commands and history | VERIFIED | store.test.js (atomic rollback, no-op transactions, coalescing, five seeded 120-step random undo/redo round trips) |
| EN-04 | Geometry and precise selection | VERIFIED | geometry.test.js, scene.test.js (rotated hit tests, stroke slop, anchors); journey A selection by clicks. Marquee checked by hand only. |
| EN-05 | Render scheduler and culling | VERIFIED | product.test.js lifecycle (≤1 frame per idle second); benchmarks (visible counts, 0 idle frames); PNG export uses the same painter. A pixel comparison of canvas against export is not automated. |
| EN-06 | Spatial and graph indexes | VERIFIED | scene.test.js (3 seeds × 3,000 random operations against brute force); store bindings index used by connector tests |
| EN-07 | Input cancellation and gesture states | VERIFIED | product.test.js (second finger cancels drawing, no stuck mode, no stray element); cancel paths unified in `InputController.cancel`. Blur and lost pointer capture are covered by code review, not a dedicated test. |
| EN-08 | Resource and lifecycle safety | VERIFIED | product.test.js (six board switches: one editor, ≤3 canvases, no leftover menus, idle renderer); engine.test.js (dispose twice) |
| ED-01 | Shape creation set | VERIFIED | journey A (drag-created rectangle, ellipse, diamond; inserted architecture shapes; saved, reloaded, exported) |
| ED-02 | Freehand, highlighter, eraser, path editing | VERIFIED | features.test.js (pen stroke, eraser splits it in one undo step, polyline creation and point drag) |
| ED-03 | Text and sticky notes | VERIFIED | journey A (double-click label editing); keyboard test (Enter, type, Escape). IME composition relies on the native textarea and was not tested with a real input method. |
| ED-04 | Images: import, crop, replace | VERIFIED | product.test.js (import, crop, undo, copy and paste sharing the stored image, export); features.test.js (non-image file rejected) |
| ED-05 | Selection, transform, duplicate | VERIFIED | scene.test.js (rotated resize anchor, flip, aspect, rotation without drift, path scaling); journey A move with bound edges |
| ED-06 | Frames, groups, layers, ordering | VERIFIED | store.test.js (group, ungroup, cycles refused, frames not inside groups, reorder); journey A grouping; product.test.js presentation of frames |
| ED-07 | Snapping, guides, align, distribute | VERIFIED | store.test.js (align top keeps locked, equal-gap distribute); snapping exercised in every drag of journey A. Snap correctness at different zoom levels checked by hand only. |
| ED-08 | Style inspector and copy style | VERIFIED | features.test.js (color swatch, numeric width, invalid input rejected and marked, undo) |
| ED-09 | Clipboard workflows | VERIFIED | store.test.js (copy and paste with id remap, groups, internal bindings); product.test.js (paste with images); formats.test.js (hostile payloads). A denied system clipboard falls back to the internal copy by design; not tested with a real permission prompt. |
| ED-10 | Command palette, shortcut registry, menus | VERIFIED | keyboard test (palette, shortcuts, export dialog, Escape); quality.test.js (shortcut reference generated from the registry) |
| ED-11 | Search, bookmarks, minimap, semantic zoom | VERIFIED | features.test.js (bookmark jump); palette board search; outline search; minimap visible in screenshots; level of detail measured in benchmarks |
| ED-12 | Presentation, frame navigation, read-only, print | VERIFIED | product.test.js (presentation order, read-only while presenting, exit restores); features.test.js (print view built and removed); engine.test.js (read-only blocks commands, transactions, tools) |
| GR-01 | Bound connectors and manual endpoints | VERIFIED | scene.test.js (bound connector follows move); store.test.js (deleting a target frees the end at its last position); journey A (10 connectors bound by dragging) |
| GR-02 | Straight, orthogonal, curved routes and labels | VERIFIED | scene.test.js (obstacle avoidance, determinism); journey A (labels exported in SVG); routing fast path and fallback covered by unit tests |
| GR-03 | Technical node and edge metadata | VERIFIED | formats.test.js (graph export carries labels and kinds; native round trip keeps meta); unsafe URLs stripped |
| GR-04 | Graph analysis | VERIFIED | graph.test.js (SCC, cycles, reachability, shortest path, isolated nodes, 50,000-node chain) |
| GR-05 | Deterministic layouts | VERIFIED | graph.test.js (deterministic, overlap-free on DAGs and random graphs, cycles and disconnected parts, tree and mind map); product.test.js (preview, apply, single undo) |
| GR-06 | Graph JSON and Mermaid subset | VERIFIED | formats.test.js (escaping, round trip, parsing chains and labels, skipped statements reported, graph JSON import validation) |
| LB-01 | Original templates | VERIFIED | store.test.js (all 9 templates pass import validation in light and dark) |
| LB-02 | Reusable component library | VERIFIED | features.test.js (save selection, insert fresh bound copy on another board). Rename, delete and library file import/export are built and checked by hand only. |
| ST-01 | Durable IndexedDB save | VERIFIED | journey A (reload shows the exact saved document); saves resolve on transaction complete |
| ST-02 | Board library and recovery | VERIFIED | product.test.js (create, rename, duplicate, trash, restore, search); thumbnails in docs/evidence/library-1366.png |
| ST-03 | Save queue, crash consistency, failure recovery | VERIFIED | failure.test.js injects real IndexedDB failures: storage full (transaction aborts with QuotaExceededError) keeps the work, alerts once, stops autosave, downloads, recovers on Retry; an aborted save leaves board and document records unchanged and the retry lands on the last good saveSeq; a missing image file opens as a marked placeholder while export and saving keep working. Stale-save refusal in product.test.js. The quota test found and fixed a bug: each edit retried a doomed save and re-alerted. |
| ST-04 | Checkpoints and revision history | VERIFIED | features.test.js (named checkpoint restored, undo returns the newer content); compare view built, checked by hand |
| ST-05 | Migrations and canonical format | VERIFIED | formats.test.js (newer version refused unchanged, canonical round trip). Stepwise migration code path exists; there is no older format to migrate from yet. |
| ST-06 | Multi-tab conflict safety | VERIFIED | product.test.js (second tab read-only, follows saves, takes over without data loss; stale save refused) |
| ST-07 | Offline shell and safe updates | VERIFIED | update.test.js publishes a new service worker: it takes over with no click, the open page is never reloaded, keeps lazy-loading modules from its own version and saves an edit, and the toast's Reload saves before reloading with no leave-page prompt; a new version whose install fails is discarded, the old worker and cache stay, offline reload still works. 0.1.0 and 0.2.0 workers (kept in tests/support) are replaced without user action and without losing an unsaved edit; the build id shown in Settings, Help and the account screens matches sw-manifest.js; the registration uses `updateViaCache: "none"`; HTML and modules never come from two versions, also in a tab left open across an update; the hourly and on-visibility checks call `update()`; What's new appears once per version. Offline reload after first visit in product.test.js. Limit: the explicit save before reload and the unload save both protect the work, and the test cannot tell them apart. |
| EX-01 | Native backup and restore | VERIFIED | journey A (export, import as new board with all 19 elements); features.test.js (multi-board backup with image bytes restored into a fresh profile) |
| EX-02 | PNG export | VERIFIED | journey A (dimensions); product.test.js (selection scope); features.test.js (oversize rejected with the limit) |
| EX-03 | SVG export and restricted import | VERIFIED | formats.test.js (no scripts, handlers or external references; escaping; whitelist import; DOCTYPE rejected) |
| EX-04 | Print and frame export | VERIFIED | features.test.js (print view); export dialog offers frame scope |
| AP-01 | Public engine API and events | VERIFIED | engine.test.js on examples/embed (subscribe, load, snapshot, dispose); docs/api.md |
| AP-02 | Trusted extension and shape registry | VERIFIED | engine.test.js on examples/extension (custom shape, tool, command, validation, undo, round trip, uninstall refused while used, duplicate and API version refused) |
| AP-03 | Multi-instance and read-only isolation | VERIFIED | engine.test.js (separate registries, documents and shortcuts; read-only blocks every edit path tried) |
| QA-01 | Accessibility alternatives | IN PROGRESS | Automated in Chromium and Firefox: keyboard-only flow, every control named, AA contrast from rendered pixels in both themes, reduced motion, forced colors (selected tool and options distinguishable, swatches keep their colors; fixed both), screen-reader semantics (named toolbars and canvas, outline tree reachable by arrow keys, selection and undo announced; connector announcements now name both ends). Not done: a session with a real screen reader (NVDA, VoiceOver or Orca), none installed here. |
| QA-02 | Security and privacy | VERIFIED | docs/security.md; hostile import, SVG, clipboard and URL tests; same-origin request audit |
| QA-03 | Unit, integration, browser tests | VERIFIED | 75 unit tests and 36 browser tests pass in Chromium and in Firefox (last full run in docs/STATUS.md) |
| QA-04 | Visual and interaction audit | VERIFIED | Screenshots at five viewports and both themes reviewed by eye; defects found and fixed (minimap overlap, tablet bar overlap, stroke-width label, queue label). No pixel-baseline comparison suite. |
| QA-05 | Browser and viewport matrix | BLOCKED | Chromium 159 and Firefox 162: full browser suite passes (36/36 each, Firefox over WebDriver BiDi). Firefox runs cover mouse and keyboard only, because touch emulation does not work over BiDi. Safari and iOS: not available on this Linux machine. Real touch and stylus devices: not available. |
| PF-01 | Reproducible benchmarks | VERIFIED | `benchmarks/`, docs/performance.md, raw results in `benchmarks/results/` |
| PF-02 | Responsive typical scene, bounded resources | VERIFIED | S1 render p95 2.6 ms, commit 4 ms, idle 0 frames/s on the reference laptop |
| PF-03 | Runtime and size budgets | VERIFIED | size-report: 145.4 KiB gzip initial JS (budget 150); 0 runtime dependencies |
| RL-01 | Repository, CI, reproducible install | VERIFIED | Private repo dawitlabs/fieldline. GitHub Actions CI passes on PR #1 (run 53102545271): dependency gate, unit tests, size budget, service-worker manifest check, full browser suite, sub-path smoke test. Its first two runs found real faults (folder test paths fail on Node 22; stale shell manifest), both fixed. Clean-checkout run also verified locally. |
| RL-02 | Documentation and example boards | VERIFIED | README, user guide, architecture, ADRs, API, format, security, performance, deploy, learning guide, CONTRIBUTING, CHANGELOG; 9 templates |
| RL-03 | Release audit and owner readiness | BLOCKED | Not 1.0 ready: license not chosen, Safari and real devices unverified (QA-05), no real screen-reader session (QA-01). Approved by Dawit for beta testers (2027-01-01); live at https://fieldline.dawit.lol. |

## Conditional items

| Item | Decision |
|---|---|
| OffscreenCanvas or worker rendering | Not built: main-thread rendering measured well within budget for typical boards |
| WebGL | Not built: no measured need for typical boards; dense boards use level of detail |
| Force-directed layout | Not built |
| Linked component instances | Not built; components insert independent copies |
| File System Access API, OS file handling | Manifest declares `.fieldline.json` handling; the File System Access API is not used (download and file input instead) |
| Pressure and tilt | Pressure used when the pointer is a pen; tilt not used |
| Expensive work off the main thread | Layouts above 1,200 nodes run in a worker; route refinement runs in idle callbacks |
