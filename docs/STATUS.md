# Status

Handoff file between sessions. Updated 2027-01-01.

## Where things stand

- Branch `feat/v1` (local only; nothing pushed, no remote exists). `main` holds only the brief.
- Run: `node scripts/serve.js` then open http://127.0.0.1:4173/ (port 4173 is approved for this project). Tests: `node --test tests/unit/`.
- The editor, board library, storage, autosave, templates, exports and UI panels exist and run in Chromium with no console errors in the smoke and exploration scripts.

## Built (code exists; see docs/acceptance.md for verification state)

- Engine: geometry, camera, document store with atomic validated transactions, history with coalescing and bounds, z-order keys, spatial grid index, scene index (bounds, routes), orthogonal A* routing with obstacles, straight/curved routes, transforms (resize, rotate, flip, scale), structural operations (group, frame membership, align, distribute, clone with id remap).
- Rendering: Canvas 2D scene + overlay, culling, frame clipping, LOD for tiny text, sketch style, hatch fill, freehand variable width, arrowheads, labels.
- Input: pointer state machine with pinch, space/middle pan, wheel policy, double-click on release, long-press menu; tools for select, hand, all shapes, connector, arrow, line/polyline, pen, highlighter, eraser (segment split), text, sticky, frame, architecture components.
- App: IndexedDB repository (boards, docs, revisions, assets, library, prefs), save queue, multi-tab locks + BroadcastChannel + saveSeq conflict check, board library (search, sort, trash, backup/restore), templates (8), inspector, outline (tree, drag reorder, rename), components panel (built-in symbols, user library), command palette, export dialog (PNG, SVG, native, graph JSON, Mermaid, text), settings, shortcuts, version history (checkpoints, compare, restore), graph insights, auto layouts with preview, presentation mode, context menus, service worker.

## Next (in order)

1. Unit tests for formats: hostile native imports, SVG export escaping, SVG import whitelist, Mermaid round trip, graph export, layouts.
2. Browser E2E suite in tests/browser (journey 1 architecture diagram, library, multi-tab conflict, offline reload, export dimensions, keyboard-only flow, touch pinch).
3. Benchmarks S0 to S4 on this laptop (it is the reference HP EliteBook i5-6300U).
4. Docs: README, ADRs, acceptance matrix, security, format, API, performance, learning guide, CONTRIBUTING, CHANGELOG.
5. Embed and extension examples; CI workflow; dependency and size scripts.

## Known issues

- None confirmed open beyond the items above; fixed during this session: first-visit reload by the service worker, double-click on press, arc loops on short connector jogs, dark-board template connectors.

## Decisions waiting for Dawit

- License (MIT proposed). Public repository and any push. Product name clearance.
