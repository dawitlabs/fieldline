# Performance

All numbers are measured, not estimated. Reproduce with `node benchmarks/run.js --repeat=3`. Raw machine-readable results are in `benchmarks/results/`.

## Environment

- Hardware: HP EliteBook 840 G3, Intel Core i5-6300U (2 cores, 4 threads, 2.4 GHz), Intel HD 520, 15.5 GB RAM. This is the brief's owner reference laptop.
- OS: Arch Linux, kernel 7.3.11. Power: mains.
- Browser: Chromium 159.0.8154.112, **headless**, viewport 1366×768 at device pixel ratio 1, 60 Hz nominal frame interval. Headless Chromium may rasterize differently from a visible window; headed runs on this machine and other browsers are not measured yet.
- Fixtures: seeded generator `benchmarks/fixtures.js` (deterministic). Commit `6a7cdb0`, medians of three runs (`benchmarks/results/2026-12-31-6a7cdb0.json`).

## Scenarios

| Scenario | Content |
|---|---|
| S0 | 30 shapes, 20 connectors |
| S1 | typical architecture: 200 shapes with text (some rotated), 150 connectors, 4 frames (354 elements) |
| S2-1k | 700 shapes, 300 connectors, uniform |
| S2-10k | 7,000 shapes, 3,000 connectors, clustered (dense areas) |
| S2-10k-spread | 7,000 shapes, 3,000 straight connectors, far spread |
| S3 | 100,000 plain rectangles (stress) |
| S4 | 50 shapes, 20 connectors, 200 pen strokes × 2,000 points |

"Sparse" pans at zoom 1 (part of the board visible). "Dense" pans at zoom-to-fit (everything visible). Render time is the CPU time of scene plus overlay painting per frame; frame interval is the time between animation frames.

## Results (median of 3 runs, commit 6a7cdb0, before the pan work below)

| Scenario | Elements | Load ms | Sparse render median / p95 ms (visible) | Dense render median / p95 ms | Drag preview p95 ms | Move commit ms | Undo ms | Hit test p95 ms | Snapshot ms | Heap MB |
|---|---|---|---|---|---|---|---|---|---|---|
| S0 | 50 | 13 | 1.9 / 3.2 (18) | 2.2 / 4.2 | 3.1 | 4.7 | 6.6 | 0.1 | 1 | 5 |
| S1 | 354 | 76 | 2.1 / 2.6 (64) | 3.0 / 4.8 | 2.3 | 4.1 | 2.8 | 0.1 | 5.1 | 9 |
| S2-1k | 1,000 | 156 | 2.4 / 3.4 (106) | 5.8 / 8.6 | 2.5 | 5.4 | 2.2 | 0.1 | 13.9 | 22 |
| S2-10k | 10,000 | 383 | 6.2 / 8.3 (857) | 12.6 / 20.7 | 8.3 | 8.3 | 6.9 | 0.6 | 139 | 56 |
| S2-10k-spread | 10,000 | 357 | 5.3 / 8.5 (792) | 6.3 / 9.1 | 5.2 | 1.8 | 1.6 | 0.3 | 142 | 57 |
| S3 | 100,000 | 2,588 | 1.8 / 3.9 (4) | 37.8 / 49.2 | 2.7 | 12.3 | 12.7 | 0.0 | 1,295 | 338 |
| S4 | 270 | 406 | 2.4 / 4.5 (106) | 3.1 / 4.5 | 2.9 | 17.3 | 7.9 | 0.9 | 558 | 130 |

Frame interval p95 while panning the sparse view: 16.7 to 16.8 ms (one 60 Hz frame) for S0, S1, S2-1k, S2-10k-spread and S3; 33.4 ms for S2-10k (fixed since, see "Panning 10,000 elements"); 167 ms for S4. In S4 the render time stays under 5 ms, so the slow frames come from other main-thread work after loading 1.2 million stroke points (long tasks up to about 600 ms were recorded); the cause has not been profiled yet.

Idle: 0 to 1 frames per second once nothing changes, in every scenario (the scheduler does not run while idle).

Autosave to IndexedDB, measured in the app (5 saves each): S1 median 18 ms (max 44 ms); S2-10k median 173 ms (max 196 ms).

## Against the brief's budgets

| Budget (brief §11.2) | Result | Verdict |
|---|---|---|
| Zero production dependencies | `node scripts/check-deps.js` passes | Met |
| Initial compressed JS ≤ 150 KiB | 146.1 KiB gzip (`node scripts/size-report.js`) after the cloud, ops and engine merges, with the outline panel loaded on first open; about 162 KiB including CSS and HTML | Met, with little headroom |
| S1 p95 frame interval ≤ 20 ms during pan, zoom, drag | Render p95 2.6 ms sparse, 4.8 ms dense; frame interval p95 16.7 ms (one 60 Hz frame) | Met in headless Chromium; headed browser not yet measured |
| S1 common mutation < 50 ms | Move commit 4.1 ms, undo 2.8 ms | Met |
| 1k sparse similar to S1 | Render p95 3.4 ms | Met |
| 10k sparse p95 ≤ 33 ms (stretch) | Frame interval p95 16.7 to 16.8 ms, 0 of 90 frames missed in 3 of 3 runs; steady pan 0 to 1 of 120 missed; in the full app 1 to 4 of 120 missed (section below) | Met, at 60 fps, with the load averages noted below |
| Idle with no continuous loop | 0 to 1 frames/s | Met |
| 100k characterized | Loads in 2.6 s (one long task), sparse pan render 3.9 ms p95, dense pan render 49 ms p95 (about 20 fps), 338 MB heap | Characterized; not a smoothness claim |

## What was optimized, with before and after

All on this laptop, same fixtures. Routing rows were measured with `node benchmarks/profile-scene.js <scenario>` (Node, no rendering); rendering rows with the browser benchmark.

| Problem found by profiling | Change | Before → after |
|---|---|---|
| Orthogonal routing ran an A* search for every connector, even when a simple elbow was clear (95% of load time) | Try four simple elbows first; A* only if all are blocked | S1 scene build 727 → 473 ms |
| A* used hash maps and tested every obstacle on every expansion | Typed arrays; blocked grid edges precomputed (the grid contains every obstacle edge, so a midpoint test is exact) | S1 scene build 473 → 157 ms; S1 move commit 155 → 26 ms |
| After a move, every connector whose bounding box touched the area was rerouted | Test actual route segments; reroute more than 8 passers-by in idle time | 10k move commit 1,757 → 29 ms |
| 10k boards routed 3,000 connectors around obstacles synchronously at load | Fast first pass without obstacles, then refine in idle callbacks, paused while the user pans or drags | 10k scene build 5,343 → 306 ms; refinement completes in about 14 s of idle time |
| Pen strokes rebuilt their outline every frame | Cache a Path2D per immutable element | S4 sparse render p95 98 → 3.5 ms |
| Shapes were re-traced every frame | Cache Path2D per geometry command list | S2-10k dense p95 204 → 47 ms |
| Thousands of shapes too small to see were fully painted | Level of detail: under 6 px they draw as one rectangle with no save/transform | S2-10k dense p95 47 → 18 ms; S3 dense p95 153 → 48 ms |
| Panning 10k re-rasterized every visible connector each frame, outside the measured render (Chrome trace) | Scroll the last frame by whole device pixels and repaint only the exposed strips; cull connector segments, heads and labels to the painted area | S2-10k sparse pan frame interval p95 33.4 to 50.1 → 16.7 to 16.8 ms (next section) |
| The app's minimap redrew every element rectangle on each camera change | Cache the minimap's element layer until the document, size, theme or scale changes | App pan at 10k: 115 to 119 → 1 to 4 of 120 frames missed (with the renderer change) |
| Autosave deep-copied every element before IndexedDB copied it again | Pass frozen elements by reference | Saves no longer clone twice (S1 snapshot 5 ms) |

## Panning 10,000 elements (2027-01-01)

### What the trace showed

The 10k board (`S2-10k`) panned with a frame-interval p95 of 33.4 ms and 59 of 120 frames missed while the measured render p95 was only 12.6 ms. A Chrome trace of the steady pan (`node benchmarks/trace-pan.js S2-10k`, which records `Tracing` and a CPU profile over CDP) put the missing time on the renderer main thread inside `Commit`: 2,562 ms of 4,397 ms, about 21 ms per frame, with no traced children, ending in `CanvasResource::PrepareTransferableResource`. Headless Chromium here has no GPU process, so canvas 2D records draw calls during the frame's JavaScript and rasterizes them in software during `Commit`, where no `performance.now()` timer sees them. The JavaScript profile had nothing comparable (the largest entries were `fillRect` 170 ms and `stroke` 168 ms of calls).

Splitting the raster cost by forcing a flush after each part (`getImageData`) on the same view:

| Painted | JS ms | Raster ms |
|---|---|---|
| Whole scene (854 visible connectors, mostly long lines crossing the view) | 7.2 | 13.1 |
| Connectors only | 5.1 | 10.6 |
| The same connector paths, 2 px plain strokes | 0.8 | 9.8 |
| The same paths, 1 px strokes | 0.8 | 2.8 |
| Scene without the dot grid | 5.9 | 11.3 |

So the cause was rasterizing about 850 long anti-aliased 2 px strokes again on every pan frame (roughly 2.4 million covered pixels). The other candidates were small in the same run: spatial query 48 ms, text layout 24 ms and garbage collection 20 ms over the whole pan; switching the overlay off saved about 0.6 ms per frame; idle routing refinement had finished before the pan; level of detail does not apply at zoom 1, where these connectors are drawn in full.

### What changed

- **Pan scrolling** (`src/engine/render/renderer.js`): when only the camera changed, the renderer copies the last frame through a second canvas, shifted by the camera delta in whole device pixels, and repaints only the strips that scrolled into view. The scene's translation is rounded to whole device pixels so shifted and repainted pixels line up; the overlay uses the same rounding. Any document, preview, zoom, size or theme change repaints fully. Each strip is painted under its own rectangular clip: one clip made of both strips (an L shape) made every stroke go through a mask and cost about 10 ms of raster per frame instead of about 4 ms. Drawing the canvas onto itself instead of through the second canvas cost 4.4 ms per copy.
- **Connector culling** (`src/engine/render/painter.js`): solid polyline connectors skip segments, arrowheads and labels that are nowhere near the area being painted. This also halved full repaints of this view (JS 7.2 → 3.7 ms, raster 13.1 → 7.6 ms).
- **Minimap** (`src/ui/navigator.js`): in the full app the minimap repainted all 7,000 element rectangles on every camera change; its element layer is now cached and only the viewport rectangle moves.
- **Benchmark fix**: the interaction benchmark's drag pressed the node's center, where a connector painted above the node was hit, so it dragged the connector and reported `moved 0px` (in S1 as well). `prepareInteractive` now searches the node's box for a point where `editor.hitTest` returns the node, and `benchmarks/interaction.js` fails if a drag moves nothing.

Correctness: `tests/browser/pan-scroll.test.js` compares a frame reached through 24 fractional pans with a full repaint and checks that an edit during a pan repaints. Diagonal strokes differ by up to 70 of 255 on edge pixels because Skia anti-aliases them slightly differently under different clips (the same happens with culling switched off), so the test counts pixels that differ by more than 96; a 1 px misplaced scroll gives 74,150 such pixels and unpainted strips 11,789, both failing.

### Before and after

Same laptop and browser as above. Before is commit `16b35d4` with only the benchmark fix applied; after is commit `7f93a6e`. The two were run interleaved (before, then after, three rounds) so both saw similar background load. Other agents shared the CPU the whole time: each round started once the one-minute load average was under 1.5, but it rose during the runs (1.15 to 6.9). The load when each part started is recorded in `benchmarks/results/before-after-log-2027-01-01T08-47-31Z.txt`; raw results are the `*-16b35d4-before.json` and `*-7f93a6e.json` files of the same times.

Frame interval p95 / frames missed (over 1.5 frame intervals), each cell lists rounds 1, 2, 3:

| Measurement | Before | After |
|---|---|---|
| S2-10k sparse pan, 90 frames (`run.js`) | 50.1 / 86, 33.4 / 28, 33.4 / 29 | 16.8 / 0, 16.7 / 0, 16.7 / 0 |
| S2-10k steady pan after routing, 120 frames (`interaction.js`) | 66.7 / 112, 33.4 / 35, 50.0 / 67 | 16.8 / 1, 16.8 / 1, 16.8 / 0 |
| S2-10k zoom, 60 frames | 66.7 / 46, 33.4 / 13, 33.3 / 9 | 16.8 / 0, 16.8 / 0, 16.8 / 0 |
| S2-10k dense pan (zoom to fit), 60 frames | 116.8 / 58, 50.1 / 58, 83.3 / 58 | 16.8 / 0, 16.7 / 0, 16.8 / 0 |
| S2-10k drag preview, 60 frames | 83.3 / 59, 50.0 / 46, 50.0 / 48 | 33.4 / 18, 33.4 / 17, 33.4 / 29 |
| Full app, 10k pan, 120 frames (`benchmarks/app-pan.js`), p50 / p95 / missed | 33.4 / 50.1 / 115, 50.0 / 66.6 / 119, 33.4 / 50.1 / 115 | 16.7 / 16.7 / 1, 16.7 / 16.8 / 4, 16.7 / 16.8 / 1 |
| S1 sparse pan | 16.8 / 0, 16.8 / 0, 16.7 / 0 | 16.7 / 0, 16.8 / 0, 16.7 / 0 |
| S1 steady pan | 16.8 / 0, 16.8 / 0, 16.7 / 0 | 16.8 / 0, 16.8 / 0, 16.7 / 0 |
| S2-1k sparse pan | 33.3 / 6, 16.8 / 0, 16.8 / 3 | 16.7 / 0, 16.7 / 0, 16.8 / 0 |
| S2-1k steady pan | 16.7 / 0, 16.7 / 0, 16.7 / 0 | 16.7 / 0, 16.7 / 1, 16.8 / 0 |

One-minute load average when each part started: after, 1.65 to 4.46; before, 1.15 to 6.92 (round 1: 1.18 to 6.92, round 2: 1.15 to 2.00, round 3: 1.38 to 4.62). The before numbers are therefore partly inflated by load in rounds 1 and 3; round 2 (load 1.15 to 2.00) is the fairest before-figure: 33.4 ms p95 with 28 to 35 missed frames at 10k, and 50 ms p50 in the app.

Pointer-to-paint latency while dragging a connected node with real mouse input (median / p95, 121 moves, node moved 104 px in S1 and S2-1k, 110 px in S2-10k):

| Scenario | Before | After |
|---|---|---|
| S1 | 8.9 / 19.3, 8.6 / 16.2, 9.1 / 20.0 | 8.3 / 16.9, 9.3 / 20.3, 9.3 / 15.2 |
| S2-1k | 8.6 / 13.2, 8.5 / 13.1, 8.7 / 20.2 | 8.9 / 16.2, 8.8 / 15.4, 9.4 / 17.2 |
| S2-10k | 26.9 / 45.7, 15.7 / 32.2, 13.1 / 29.1 | 16.9 / 29.8, 16.9 / 30.6, 16.7 / 32.4 |

Dragging uses a preview, which always repaints fully, so the drag path gained only from connector culling: 10k drag latency is not clearly better (its p95 stays about 30 ms) and the 10k drag preview still misses frames (33.4 ms p95).

Render time as reported by `run.js` changes meaning for scrolled frames: it now includes copying the last frame (the copy forces that raster into the measured JavaScript), and "visible" counts the elements painted in the last strip. S1 sparse render p95 reads 4.7 to 7.2 ms after against 3.2 to 5.5 ms before, with no change in frame interval. Heap after repeated editing is unchanged (S2-10k 38.4 → 39.6 MB before and after).

**Verdict:** steady pan at 10,000 elements runs at 60 fps on this laptop in headless Chromium, in the engine benchmark and in the full app, measured at load averages between 1.65 and 4.46. Dragging a node on the 10k board does not reach 60 fps yet.

## Known limits

- Saving a 10,000-element board takes about 170 ms, mostly IndexedDB's structured clone on the main thread; continuous editing of very large boards shows a short pause at each autosave. The planned fix is storing elements as individual records and writing only changed ones (ADR 0006 alternative).
- Loading 100,000 elements is one 2.6 s task, and its snapshot takes 1.3 s. Boards of that size are a stress test, not a supported editing size.
- Obstacle-aware routes on dense 10k boards finish refining about 14 s after load, during idle time. Until then some connectors take simple elbow routes.
- S4 (heavy pen strokes) shows slow frames after loading even though painting is fast; not yet profiled.
- Dragging a node on the 10k board repaints fully every frame (a preview disables pan scrolling): drag preview frame-interval p95 33.4 ms, pointer-to-paint p95 about 30 ms.
- Pan scrolling was measured only in headless Chromium with software raster. With GPU rasterization the original per-frame cost moves off the main thread, so the gain there is not measured.
- Measured in headless Chromium only. Firefox, Safari, a visible window, high-DPI displays and real touch devices are not measured yet.
