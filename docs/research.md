# Research notes

Sources studied for concepts and interaction principles. Nothing here was copied: no source code, assets, layouts, icons or example content. No competitor benchmarks were run, so no performance comparison is claimed.

| Source | Capability or principle observed | Why it matters | Fieldline interpretation |
|---|---|---|---|
| Excalidraw (github.com/excalidraw/excalidraw) | Fast sketching, arrows that bind to shapes, a reusable library, offline editing | Binding and quick creation make diagrams feel alive | Bound connectors with floating and pinned anchors; a components panel; local storage first. Default style is clean and technical rather than hand drawn; the optional sketch treatment is our own seeded jitter. |
| tldraw (github.com/tldraw/tldraw) | Extensible shapes, tools and bindings behind a runtime API; pressure-sensitive drawing | An editor others can embed is a different product than an app | A public engine entry (`src/engine/index.js`), per-editor registries, trusted extensions with namespaced types, variable-width pen strokes |
| draw.io manual (drawio.com/docs) | Orthogonal connectors, automatic layouts, layers, shape libraries | Technical diagrams need tidy routes and one-click organization | Obstacle-aware orthogonal routing, layered, tree, mind-map and grid layouts with preview, an outline with lock and hide |
| MDN Canvas, requestAnimationFrame, OffscreenCanvas, Pointer Events, IndexedDB, Service Worker, Clipboard, File, Web Workers | Platform behaviour and constraints | The whole product is built on these directly | One rAF scheduler that idles; pointer capture and cancellation; transactions that resolve on `complete`; versioned shell cache; capability detection with fallbacks |
| W3C WCAG 2.2 and WAI-ARIA Authoring Practices (tree view, toolbar, menu, dialog, combobox) | Keyboard and screen-reader patterns | Canvas pixels are not accessible on their own | Outline as an ARIA tree, roving focus in the tool rail, native dialogs, combobox palette, visible focus everywhere |

## Measured comparisons

None. Fieldline's own measurements are in docs/performance.md. "Better than" claims about other products are not made.
