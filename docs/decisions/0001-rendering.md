# 0001 Rendering: Canvas 2D with a separate overlay

Status: accepted, 2027-01-01

## Context
The brief requires an original renderer, Canvas 2D as the baseline, WebGL or workers only where measurement justifies them, and identical output between screen and export.

## Decision
Two stacked canvases per editor: a scene canvas (opaque, document content) and a transparent overlay (selection, handles, guides, marquee, in-progress strokes). One requestAnimationFrame scheduler with `scene` and `overlay` dirty flags; nothing is scheduled while idle. Shapes describe their outline once as path commands (`src/engine/geometry/commands.js`), which the canvas painter, the SVG exporter and hit testing all consume. Path2D objects are cached per immutable element.

## Alternatives
- SVG DOM rendering: simple, but tens of thousands of nodes make pan and zoom slow and memory heavy.
- WebGL: fastest for dense scenes but needs text, dashes, arcs and antialiasing re-implemented; not justified by the measurements in docs/performance.md.
- OffscreenCanvas in a worker: worth it only if main-thread painting dominated; it does not for typical boards (S1 renders in under 6 ms at p95).

## Consequences
Hover and selection changes repaint only the overlay. Dense zoomed-out scenes rely on level of detail (shapes under 6 px become blocks) rather than a GPU path.
