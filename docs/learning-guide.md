# Learning guide: how Fieldline works, and how to rebuild it yourself

This is a study plan for understanding the engine without AI help. Each unit names the real files, the idea in plain English, an exercise to build yourself from scratch, and questions to answer before comparing with the code. Do the exercises in a blank folder with one HTML file and one JS file.

## 1. The camera: why zoom keeps the cursor still

Files: `src/engine/scene/camera.js`, `tests/unit/camera.test.js`.

The board has world coordinates; the screen has CSS pixels. The camera is a scale and an offset: `screen = world * zoom + offset`. To zoom at the cursor, find the world point under it first, change the zoom, then choose the offset that puts that same world point back under the cursor.

Exercise: draw 20 squares on a canvas. Implement wheel zoom that keeps the point under the mouse fixed, and drag-to-pan. Then add a "fit all" button.

Questions: What goes wrong if you change zoom and keep the offset? Why store the camera as a value and derive each frame from the camera at gesture start instead of adding small deltas?

## 2. Transforms: rotate, resize, flip

Files: `src/engine/geometry/matrix.js`, `src/engine/scene/geometry.js` (`elementMatrix`, `toLocal`), `src/engine/scene/transform.js` (`resizeElement`).

A shape is an unrotated box plus a rotation about its center. To test a click or resize a rotated shape, convert the pointer into the shape's own coordinates with the inverse matrix, do the simple axis-aligned math there, then convert back.

Exercise: one rotated rectangle with eight resize handles. Make the opposite corner stay fixed in world space while you drag a corner.

Questions: What happens if the matrix cannot be inverted (width 0)? Why does dragging past the opposite edge flip the shape instead of giving it a negative width?

## 3. Hit testing and the spatial index

Files: `src/engine/scene/spatial-index.js`, `src/engine/editor.js` (`hitTest`), `tests/unit/scene.test.js`.

Two phases: ask a coarse index which shapes are near the point (cheap, may return extras), then run exact geometry on just those, top-most first. The index is a grid of cells; each shape is listed in the cells its box touches. Huge shapes go to a separate list so they do not fill thousands of cells.

Exercise: 10,000 random rectangles. Measure click hit testing with a brute-force loop, then with a grid. Write a test that compares grid results with brute force for random queries.

Questions: Why may the grid return false positives but never false negatives? What cell size would you choose, and how would you measure it?

## 4. Transactions and undo

Files: `src/engine/state/store.js`, `src/engine/state/history.js`, `tests/unit/store.test.js` (the randomized undo test).

Every change is a list of `id → [before, after]`. Nothing is applied until the whole result is valid. Undo applies the same list with before and after swapped. Elements are frozen objects, so "before" can be a reference instead of a copy.

Exercise: a tiny store with create, update and remove, a transaction function that rolls back if any step throws, and undo/redo. Then write a test that runs 100 random operations and undoes back to the empty document.

Questions: Why should a drag record one undo step instead of one per mouse move? Why must a failed transaction never appear in history?

## 5. The render loop

Files: `src/engine/render/renderer.js`, `src/engine/render/painter.js`.

Draw only when something changed: set a dirty flag and request one animation frame. Keep a second transparent canvas for selection handles so hovering does not repaint the whole board. Skip shapes outside the view (ask the spatial index), and draw shapes that are only a few pixels big as plain blocks.

Exercise: a canvas with 5,000 shapes. Add a frame counter. Make it draw zero frames while idle and only the visible shapes while panning.

Questions: Why is `requestAnimationFrame` called at most once per frame? What does `devicePixelRatio` change and why is the backing store capped?

## 6. Connector routing

Files: `src/engine/graph/routing.js`, ADR 0005.

Orthogonal connectors use horizontal and vertical segments. First try a few simple elbow shapes; if all hit an obstacle, search a grid made of the obstacles' edges with A*, where each bend costs extra so routes stay simple.

Exercise: two boxes and one obstacle between them. Implement the "try simple elbows first" step. Then implement A* on a small grid and count expansions.

Questions: Why are obstacles padded? Why does the search have a hard limit, and what happens when it is reached?

## 7. Layered layout

Files: `src/engine/graph/layout.js`, `tests/unit/graph.test.js`.

Steps: remove cycles by reversing back edges, give every node a rank (its longest distance from a source), add invisible nodes on edges that skip ranks, reorder each rank to reduce crossings (barycenter), then place nodes left to right with gaps and nudge them toward their neighbours.

Exercise: lay out a 10-node graph by hand on paper with these steps, then code ranks and barycenter ordering.

Questions: Why can't a cycle be ranked? What does a virtual node buy you?

## 8. IndexedDB and safe saving

Files: `src/storage/idb.js`, `src/storage/repository.js`, `src/storage/save-queue.js`, ADR 0006.

A save is a transaction that writes the board record and the document together; it counts as saved only when the transaction completes. Each save says which version it was based on, so a second tab cannot overwrite newer work by accident.

Exercise: save a JSON document to IndexedDB on every change with a 400 ms debounce. Open two tabs and make the second tab's stale save fail instead of overwriting.

Questions: Why not save on every pointer move? Why is `beforeunload` not a reliable place to save? How would you detect a conflict without trusting timestamps?

## 9. Workers

Files: `src/workers/layout-worker.js`, `runLayout` in `src/app/app-commands.js`.

Heavy pure functions can run in a worker; the page sends plain data and gets plain data back. Validate messages, time out, and throw away results that arrive after the board changed.

Exercise: move a slow function (a large layout) into a worker and keep the page responsive with a spinner you can cancel.

## 10. Accessibility on a canvas

Files: `src/ui/outline.js`, `src/ui/palette.js`, `docs/interaction-matrix.md`.

Canvas pixels mean nothing to a screen reader. Provide a real DOM view of the same data (the outline tree), make every action reachable from the keyboard (palette, Alt+C to connect, arrows to move), and announce meaningful changes in a live region.

Exercise: build a list view of your shapes that stays in sync with the canvas selection, with arrow-key navigation and Enter to select.

## 11. Profiling

Files: `benchmarks/`, `docs/performance.md`.

Measure first. The routing fast path, Path2D caching and level of detail in Fieldline each came from a profile that showed one hot function. Use `node --cpu-prof` for pure code and the browser performance panel for rendering.

Exercise: run `node benchmarks/run.js S1`, change something, run it again, and explain the difference in one sentence with numbers.
