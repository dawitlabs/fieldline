# Roadmap

Work packages from the brief (section 12.2), in dependency order. Requirement status lives in docs/acceptance.md; this file is the plan.

| Package | Scope | State |
|---|---|---|
| WP0 Foundation | Research, design tokens, app shell, server and test scripts, schema and API drafts, CI | Done |
| WP1 Canvas kernel | Geometry, camera, document, transactions, renderer, input, spatial index, history | Done |
| WP2 Interaction system | Tools, resize, rotate, groups, frames, text editing, snapping, connectors, inspector, menus, palette | Done |
| WP3 Local-first product | IndexedDB, autosave, library, trash, checkpoints, images, clipboard, import/export, offline, multi-tab | Done |
| WP4 Technical differentiators | Components, library, templates, graph analysis, routing, layouts, developer formats, minimap, presentation | Done |
| WP5 Engine and extensions | Public API, multiple instances, read-only, extension example, embed example | Done |
| WP6 Polish and QA | Interaction matrix, browser and device matrix, accessibility review, visual checks, security tests, performance tuning | Partly done; real-device, Firefox, Safari and screen-reader checks are open (docs/STATUS.md) |
| WP7 Release | Clean checkout run, static sub-path, docs, license, changelog, CI run, release decision | MIT license and publishing approved 2027-01-01; 1.0 waits for the open items in STATUS.md |

## After 1.0 (not started)

Real-time collaboration and sync (needs a server and a security review), untrusted plugin sandbox, full Mermaid and SVG import, PDF export beyond print, vector boolean operations, linked component instances, WebGL rendering if dense boards need it.
