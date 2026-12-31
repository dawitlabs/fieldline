# Changelog

Versions follow semantic versioning for the engine API (`API_VERSION`) and the file format (`format` version), which are versioned separately. See docs/api.md and docs/format.md.

## 1.0.0-rc.1 (unreleased, local)

First release candidate.

- Engine: camera, geometry, validated transactional document store, bounded history with coalescing, spatial grid index, obstacle-aware orthogonal routing, straight and curved connectors, transforms, structural operations, per-editor registries and trusted extensions, public API (`src/engine/index.js`).
- Editor: all shape, line, pen, highlighter, eraser, text, sticky, frame, image and connector tools; selection, marquee, resize, rotate, flip, snapping and guides, grouping, frames, ordering, lock and hide, align and distribute, copy and paste with id remapping, keyboard commands, command palette, inspector, outline, context menus, presentation mode, automatic layouts, graph insights.
- App: board library with search, trash and backup; autosave to IndexedDB with conflict-safe saves across tabs; templates; components library; version history; exports to PNG, SVG, board file, graph JSON, Mermaid and text; imports of board files, restricted SVG, Mermaid and graph JSON; offline app shell; light and dark themes; responsive layout.
- Format: version 1 (docs/format.md).
