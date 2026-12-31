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

## Results (median of 3 runs)

| Scenario | Elements | Load ms | Sparse render median / p95 ms (visible) | Dense render median / p95 ms | Drag preview p95 ms | Move commit ms | Undo ms | Hit test p95 ms | Snapshot ms | Heap MB |
|---|---|---|---|---|---|---|---|---|---|---|
| S0 | 50 | 13 | 1.9 / 3.2 (18) | 2.2 / 4.2 | 3.1 | 4.7 | 6.6 | 0.1 | 1 | 5 |
| S1 | 354 | 76 | 2.1 / 2.6 (64) | 3.0 / 4.8 | 2.3 | 4.1 | 2.8 | 0.1 | 5.1 | 9 |
| S2-1k | 1,000 | 156 | 2.4 / 3.4 (106) | 5.8 / 8.6 | 2.5 | 5.4 | 2.2 | 0.1 | 13.9 | 22 |
| S2-10k | 10,000 | 383 | 6.2 / 8.3 (857) | 12.6 / 20.7 | 8.3 | 8.3 | 6.9 | 0.6 | 139 | 56 |
| S2-10k-spread | 10,000 | 357 | 5.3 / 8.5 (792) | 6.3 / 9.1 | 5.2 | 1.8 | 1.6 | 0.3 | 142 | 57 |
| S3 | 100,000 | 2,588 | 1.8 / 3.9 (4) | 37.8 / 49.2 | 2.7 | 12.3 | 12.7 | 0.0 | 1,295 | 338 |
| S4 | 270 | 406 | 2.4 / 4.5 (106) | 3.1 / 4.5 | 2.9 | 17.3 | 7.9 | 0.9 | 558 | 130 |

Frame interval p95 while panning the sparse view: 16.7 to 16.8 ms (one 60 Hz frame) for S0, S1, S2-1k, S2-10k-spread and S3; 33.4 ms for S2-10k; 167 ms for S4. In S4 the render time stays under 5 ms, so the slow frames come from other main-thread work after loading 1.2 million stroke points (long tasks up to about 600 ms were recorded); the cause has not been profiled yet.

Idle: 0 to 1 frames per second once nothing changes, in every scenario (the scheduler does not run while idle).

Autosave to IndexedDB, measured in the app (5 saves each): S1 median 18 ms (max 44 ms); S2-10k median 173 ms (max 196 ms).

## Against the brief's budgets

| Budget (brief §11.2) | Result | Verdict |
|---|---|---|
| Zero production dependencies | `node scripts/check-deps.js` passes | Met |
| Initial compressed JS ≤ 150 KiB | 144.9 KiB gzip (`node scripts/size-report.js`); about 158 KiB including CSS and HTML | Met, with little headroom |
| S1 p95 frame interval ≤ 20 ms during pan, zoom, drag | Render p95 2.6 ms sparse, 4.8 ms dense; frame interval p95 16.7 ms (one 60 Hz frame) | Met in headless Chromium; headed browser not yet measured |
| S1 common mutation < 50 ms | Move commit 4.1 ms, undo 2.8 ms | Met |
| 1k sparse similar to S1 | Render p95 3.4 ms | Met |
| 10k sparse p95 ≤ 33 ms (stretch) | Frame interval p95 33.4 ms, render p95 8.3 ms | At the limit (33.4 against 33) |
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
| Autosave deep-copied every element before IndexedDB copied it again | Pass frozen elements by reference | Saves no longer clone twice (S1 snapshot 5 ms) |

## Known limits

- Saving a 10,000-element board takes about 170 ms, mostly IndexedDB's structured clone on the main thread; continuous editing of very large boards shows a short pause at each autosave. The planned fix is storing elements as individual records and writing only changed ones (ADR 0006 alternative).
- Loading 100,000 elements is one 2.6 s task, and its snapshot takes 1.3 s. Boards of that size are a stress test, not a supported editing size.
- Obstacle-aware routes on dense 10k boards finish refining about 14 s after load, during idle time. Until then some connectors take simple elbow routes.
- S4 (heavy pen strokes) shows slow frames after loading even though painting is fast; not yet profiled.
- Measured in headless Chromium only. Firefox, Safari, a visible window, high-DPI displays and real touch devices are not measured yet.
