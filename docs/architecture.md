# Architecture

```
 App shell (src/app, src/ui)          Engine (src/engine)                       Storage (src/storage)
 ─────────────────────────           ──────────────────────────────────         ─────────────────────
 Board library, panels,     ──────▶  Editor facade (editor.js)                  BoardRepository (IndexedDB)
 dialogs, palette, menus    commands   ├─ CommandRegistry  ◀── shortcuts         SaveQueue (debounced)
                                       ├─ InputController ── tools               TabCoordinator (locks,
 Formats (src/formats)                 │      │ previews (never stored)          BroadcastChannel)
 PNG, SVG, native, graph,   ◀────────  ├─ DocumentStore ── Transaction ─▶ commit ─────────▶ autosave
 Mermaid, SVG import          snapshot │      │ change sets ─▶ History
                                       ├─ SceneIndex (bounds, routes, spatial grid)
                                       └─ Renderer (scene + overlay canvases, one rAF)
```

## Data flow

1. Input events become tool calls in `InputController`. Tools show previews through `editor.setPreview()` and commit once through `editor.transaction()`.
2. `DocumentStore.transact()` runs the change against a pending view, validates the result and applies it atomically. It emits one event per commit.
3. The editor's first subscriber updates `SceneIndex` (world bounds, connector routes, spatial grid). Only then do other listeners run, so nobody observes half-applied state.
4. `History` records the change set; the renderer marks the scene dirty; the app's `SaveQueue` schedules a save.
5. Exports and the graph tools read `getSnapshot()`, a detached copy.

## State domains

- Durable: document meta, elements, asset records (the store). Serialized.
- Derived: paint order, paint rank, children and binding indexes (store), bounds, routes and spatial grid (scene index), geometry and Path2D caches keyed by immutable element objects. Rebuildable, never serialized.
- View: camera, selection, tool, entered group, panel state. Not in history.
- Transient: preview overrides, overlay state (guides, marquee), active pointers. Cleared on every cancellation path.
- Services: save queue, tab coordinator, asset cache, workers. Never in the document.

## Key algorithms

| Topic | Where | Notes |
|---|---|---|
| Camera math | `scene/camera.js` | Anchored zoom keeps the world point under the cursor; pinch derives from the gesture-start camera |
| Element transforms | `scene/geometry.js`, `scene/transform.js` | Local box to world via center pivot; resize in the element's own frame; all from gesture-start state |
| Hit testing | `editor.hitTest` → `scene/geometry.js` | Spatial grid candidates sorted by paint rank, then narrow phase in local space on flattened outlines |
| Spatial index | `scene/spatial-index.js` | Uniform grid, oversize items in an overflow list, conservative queries; property-tested against brute force |
| Routing | `graph/routing.js` | Simple elbows first, then A* over obstacle edges with precomputed blocked edges; idle refinement on large boards (ADR 0005) |
| Layout | `graph/layout.js` | Layered (Sugiyama style), tidy tree, mind map, grid; worker above 1,200 nodes |
| Graph analysis | `graph/analysis.js` | Iterative Tarjan SCC, BFS reachability and shortest path |
| Impact and lint | `graph/impact.js`, `graph/lint.js` | Downstream and upstream by hop count; pure lint rules returning `{message, ids}` findings |
| Diagram diff | `diff.js` | Pairs elements by id, then by unique type and label; classifies added, removed, moved, restyled, relabelled, reconnected, other |
| Architecture text | `src/formats/architecture.js` | Line-based format (docs/format.md); import lays out each container separately, then places it as one box in its parent |
| Pan scrolling | `render/renderer.js` | Camera-only frames shift the last frame by whole device pixels through a back buffer and repaint only the exposed strips |
| Text | `render/text-layout.js` | Measured word wrap with per-font caches; level of detail below 3.5 px |
| Storage | `storage/*` | Atomic snapshots, saveSeq conflict check (ADR 0006) |

## When not to optimize

Every optimization in the code answered a measured problem (docs/performance.md): the routing fast path and typed-array search, deferred route refinement, Path2D caching, level of detail, and pan scrolling with connector culling. Dirty rectangles for edits, tiling, worker or WebGL rendering were not added because measurements did not call for them.
