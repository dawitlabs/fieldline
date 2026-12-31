# FIELDLINE — Claude Code master brief
Version 0.1 • proposed working name • 31 December 2026

## Mission

Build a genuinely original, open-source, local-first infinite canvas application and embeddable engine for developers and technical thinkers. Use HTML5, native CSS and modern vanilla JavaScript ES modules. Treat this as a serious engineering portfolio project, not a generated demo. The user will learn the implementation and should be able to explain the geometry, state, rendering and persistence algorithms.

**The first release must be a real, usable editor:** create a document, draw a system architecture diagram, move and connect components, undo changes, reload without losing edits, export the diagram, and open it again. The editor must be pleasant on an older Linux laptop (HP EliteBook 840 G3, i5-6300U, Intel HD 520), not just on a modern machine. Performance targets below are hypotheses until measured.

## Non-negotiables

- Original product identity, layout, interaction designs, icons, code and sample diagrams. Study competing products at a conceptual level; do not duplicate their distinctive UI, assets, or implementation.
- Production runtime: HTML, CSS and JavaScript, browser-native APIs only. No React, Vue, Svelte, TypeScript, Tailwind, existing diagram/rendering engines, external UI components, or runtime packages. Avoid CDN dependencies. Author simple original icons using native CSS or other appropriate original assets; do not copy an existing product's icon set.
- Native ES modules; no mandatory bundler. Static hosting over HTTP(S). Node.js development server and Node's built-in test runner are permitted. Browser automation tools may be development-only dependencies, clearly disclosed in package.json. Keep production dependency count at zero.
- No server or sign-in required for the initial release. A service worker may provide an offline app shell after first successful visit. IndexedDB is device-local storage, not a guarantee of permanent backup.
- Do not hide failures behind fake UI, mock persistence, stubs, or impressive-looking metrics. Only claim tested features. Don't add unused abstractions.
- Never run destructive Git commands, publish, force-push, change unrelated user files, or add paid services without authorization. Work in the designated repository. Report all changes and blockers.
- Name and license are proposed, not legally cleared. Recommend MIT if the owner agrees; do not misrepresent license status.

## Product benchmark and design positioning

Read public documentation for these products for feature and conceptual comparison only:

- Excalidraw: https://github.com/excalidraw/excalidraw
- tldraw: https://github.com/tldraw/tldraw
- draw.io editor: https://www.drawio.com/docs/getting-started/
- draw.io layout features: https://www.drawio.com/docs/manual/layouts/
- Web platform: https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API
- Scheduling: https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame
- Worker rendering: https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas

Feature competition is not a claim of superiority. Fieldline should distinguish itself by a clean technical-diagram style, fast keyboard interaction, measurable low-end hardware performance, native browser architecture and useful system-design tooling. Mature competitors have years of engineering behind them; do not claim to beat them without controlled measurements.

## Product experience

Design a restrained desktop-first editor: clean technical linework, typography, low-contrast grid, neutral surfaces and one accent color. Do not imitate another product's exact toolbar, visual hierarchy or styling.

Proposed layout:
- Compact document bar with editable document title, board switcher, save state when needed, export and command search.
- Slim left-side tool rail grouped by selection/navigation, drawing, connections and text.
- Collapsible right inspector for the active selection. Show only pertinent controls.
- Uncluttered canvas in the middle, zoom controls and an optional navigator at the bottom.
- Layer/object outline drawer, accessible without using the canvas.
- Support light/dark themes using semantic CSS tokens.
- For narrow screens, hide inspector and outline behind drawers. Touch gestures must not rely on hovering.
- Use labels and tooltips where they improve accessibility, not redundant ornamental text or badges.
- No promotional hero or fake dashboard in the editing area. First launch opens a blank working board with a subtle actionable hint; optional examples are clearly separate.

Specify interaction states for hover, focus, selection, disabled, dragging, editing, saving, failure, empty, and offline states. Honor prefers-reduced-motion. Menus must close predictably with Escape; keyboard shortcuts must not steal typed text from an active editor. Ensure native focus management and accessibility labels. Use genuine controls rather than clickable divs.

## Phase 0 — inspect, plan, bootstrap

1. Inspect repository and existing files, git status, tooling and available browsers. Preserve unrelated changes. If the directory is empty, initialize only the necessary structure.
2. Write concise docs/architecture.md, docs/design.md and docs/acceptance.md. Record choices and alternative approaches.
3. Set up static dev server, tests and sample fixture generator; define scripts for start, test and benchmark.
4. Build a working blank editor shell with no placeholder tools that suggest unsupported functionality.
5. Keep a progress log: completed/tested/remaining/blockers. Execute the work, do not stop after writing a plan.

## Phase 1 — the canvas kernel

### Coordinate spaces

Implement a Camera with world-space center/origin, zoom, viewport dimensions and pixel ratio handled separately. Keep geometry in world units. A clear mapping is screen = world * zoom + translation; implement inverse, including pointer-local coordinates and CSS vs device pixels. Zoom must preserve the world point under the cursor. Handle resize, negative coordinates, far-from-origin precision, min/max zoom, fit-to-content, and reset. Document finite floating-point limits; "infinite" means practically unbounded interaction, not literal infinity.

Tests: inverse round-trip within epsilon; cursor-anchor invariance; zoom clamps; scrolling and panning under non-default DPR; invalid bounds; resize. Never confuse device pixels with document units.

### Model and mutations

Pure document data, separated from transient input, camera and UI state. Each shape has stable ID, type, geometry, style, order, optional parent and version metadata. Represent connectors by endpoint IDs and anchors or explicit free points. Images reference managed assets. Use schema versioning and validated migrations.

One transactional mutation interface for editor operations. Maintain referential integrity for connectors, groups and assets. Use immutable patches or isolated mutable transactions with a reliable inverse. No hidden document writes inside render callbacks. Separate runtime caches from the serialized model.

### Rendering

Start with Canvas 2D (no WebGL unless measured limitations justify it). Use a stable scene canvas and optional transparent interaction overlay; accessible DOM overlays for text editing and menus. Render only when invalidated; coalesce updates using requestAnimationFrame. Separate geometry calculations from rendering. Clip/skip offscreen objects. Account for device pixel ratio and stroke width. Cache derived paths or text metrics when beneficial; invalidate on changes. Avoid unnecessary allocations on pointer moves.

Start with correctness, measure the actual bottleneck, then add optimizations. A uniform spatial grid is an acceptable first index; use an R-tree/quadtree only if justified by workload. The index is derived state and must always match model mutations. Large spanning objects and rotated bounds need care. Test index queries against brute force. Add OffscreenCanvas/worker rendering only when benchmarks prove a worthwhile benefit and maintain a fallback.

### Input and geometry

Implement a finite-state interaction controller: idle, press, pan, marquee, create, translate, resize, rotate, draw, text edit and connector edit. Support transition cancellation, pointer capture, pointercancel, blur, touch/pinch, temporary Space-to-pan, wheel/trackpad and keyboard modifiers. Commit one transaction per completed drag, not one per event. Reset interactions on lost pointer capture. Handle preventDefault only when appropriate. Pointer Events support stylus pressure where available; use safe defaults for mouse.

Geometry library: vectors, affine transforms, rotation, local/world conversion, bounding boxes, corners, line segment distance, intersection, hit-testing and handles. Shape picking should respect actual geometry where useful, visual stacking and locked/hidden state; use broad-phase candidates and precise narrow-phase checks. Hit tolerances use screen pixels converted to world units.

## Phase 2 — functional editor

Implement and test a complete vertical slice first, then expand:

- Select, pan, rectangle, rounded rectangles, ellipse, line, freehand pen, text, arrow, sticky note, frame and image.
- Single selection and marquee; modifier selection, select all; move, resize, rotate, duplicate, delete; lock and visibility; ordering; group and ungroup with explicit transform rules.
- Precise hit testing at zoom and rotation; selection handles sized in screen pixels. Resizing across axes must not corrupt geometry.
- Shape defaults, multi-select inspector, stroke/fill/width/style, opacity, alignment, consistent text sizing and wrapping. Hide inapplicable properties.
- Freehand simplification with documented tolerance; pressure where supported; use deterministic output and avoid giant unbounded point lists.
- Smart guides: snapping to grid, edges and centers; alignment and equal spacing. Use a consistent screen-pixel snap threshold; modifier to temporarily disable snapping.
- Connector endpoints attach to objects; straight and simple orthogonal routing; reconnect/drag endpoints; labels; update when the node moves, rotates or is resized. Correct deletion behavior. Avoid promising full obstacle routing until implemented.
- Text editing via positioned textarea or other native control with correct transforms, IME handling, focus, multiline input, cancel and commit. Keep raw text as data, not HTML.
- Clipboard copy/cut/paste, internal shape duplication, safe remapping of IDs, relative positions, external plain text and image paste where supported; permissions/fallbacks explained.
- Undo/redo with bounded memory, coalesced transactions, branch invalidation on new edits, and no transient pointer states saved. Verify undo reverses dependent changes.
- Command palette, keyboard shortcut help, searchable object outline, fit selection and fit all, zoom-to-cursor and keyboard nudging.
- Responsive layout; mouse, keyboard, touch and stylus experiences. Don't use mobile support as marketing until checked.

## Phase 3 — persistence, files and reliability

- IndexedDB database: boards, snapshots/revisions, assets, metadata. Acknowledge save only after successful transaction. Debounced and throttled autosave; crash recovery within documented limits. Detect storage errors and show useful guidance. Keep explicit export available.
- Multiple boards, create, rename, duplicate and delete with confirmation/recovery. Keep document data independent from view preference.
- Document JSON with schemaVersion, elements, bindings and assets, deterministic serialization where feasible. Validate IDs, types, size bounds, references, allowed MIME types and resource limits on import. Reject malformed data without destroying current document; do not execute imported code.
- Atomic import/restore, safe migration tests, backup download. Limit history and asset sizes to measured budgets. Blob lifecycle management.
- PNG and original SVG export that preserves content, dimensions, background and typography as closely as supported. Add selection/frame export. Sanitize XML/text correctly, no injected markup/script/event handlers, unsafe remote resource loading, or blindly trusted SVG import. Respect canvas taint restrictions and explain unsupported assets. Test round trips for native format.
- Offline app shell via versioned service worker once real assets stabilize; no stale-cache surprise, clear update behavior. Never equate local browser data with durable cloud storage.
- Multi-tab behavior: detect editing conflicts using BroadcastChannel or similar, warn and avoid silent overwrites; do not advertise collaboration from this.

## Phase 4 — differentiating technical features

Do after the initial editing and persistence path works end to end. Feature gate anything incomplete.

1. **System-design components**: original shapes for services, processes, queues, databases, caches, gateways and external systems; typed metadata such as technology, notes and URLs. Keep styling editable and custom labels clear.
2. **Graph-aware canvas**: highlight incoming/outgoing dependencies, inspect orphaned nodes and cycles as informational findings. A cycle can be intentional; do not frame every cycle as an error.
3. **Automatic layout**: simple deterministic layered DAG layout; handle disconnected components and cycles explicitly. Optional force/tree layout as later algorithms. Preserve manual positions until user applies layout; single undo transaction.
4. **Typed connections**: distinguish request, async event, replication and generic links without confusing visual labels. Store link metadata separately from appearance. Support toggling connection labels.
5. **Diagram navigator**: searchable nodes, semantic zoom and optional minimap; cull labels at far zoom, fit selected group, keyboard navigation.
6. **Document timeline**: user-named checkpoints, compare changed/added/removed elements, restore via an explicit new revision. Clearly distinguish undo from saved revision history.
7. **Portable developer output**: generate a documented JSON graph and optionally Mermaid flowchart text for the supported subset, escaping identifiers/labels and reporting unsupported geometry. Do not silently lose data in native format. Implement reverse import only with a constrained safe parser, if justified.
8. **Embed API**: documented vanilla JS Editor class or custom element exposing load/export, selection, tool, commands, event subscriptions, readonly and dispose. Reuse the same engine; not a second product.

Possible later release: true multiplayer with a tested synchronization protocol, authentication/permissions as needed, and a backend or signaling infrastructure. This exceeds the static, browser-only v1 scope. Do not fake real-time collaboration, cloud backups, end-to-end encryption or multi-device sync. Discuss a separate design with the owner first.

## Suggested directory structure (adapt to actual project)

    fieldline/
      index.html
      styles/
        tokens.css
        layout.css
        components.css
      src/
        main.js
        core/
          editor.js
          document.js
          commands.js
          history.js
          camera.js
          geometry.js
          spatial-index.js
          schema.js
        render/
          renderer.js
          shapes.js
          overlay.js
        input/
          controller.js
          tools/
        ui/
          toolbar.js
          inspector.js
          outline.js
          palette.js
        storage/
          indexed-db.js
          files.js
          migrations.js
        export/
          png.js
          svg.js
          graph.js
        graph/
          layout.js
          bindings.js
      tests/
        unit/
        browser/
        fixtures/
      benchmarks/
      docs/
      scripts/
      README.md

Avoid gratuitous files and dependency cycles. Core should not import UI; geometry and graph algorithms should be testable without a DOM.

## Verification and objective performance

All targets are proposed, not fabricated claims. Record OS, browser version, device, viewport, DPR, refresh rate, dataset, visibility ratio and scenario. Use the older laptop when it is available; automation environment numbers are not equivalent to the laptop.

- Measure cold/warm load and production transferred resources. Initial compressed JS budget: 150 KB, review before exceeding. No external runtime requests besides the app's own assets; verify this with network tests.
- Measure 1k and 10k element synthetic scenes with reproducible fixtures, varied visible fractions and connector densities. Aim for a smooth 60Hz experience in typical scenes; 16.7 ms is a frame interval at 60Hz, not a universal guarantee. Stress at 100k elements to reveal limits, not as a baseline promise.
- Record median and p95 frame intervals, long tasks, input latency approximation and memory observations where supported. For typical scenes aim for p95 frame interval <= 20 ms on 60Hz reference hardware after warmup. Report missed budgets, don't drop data or overpromise.
- Test spatial queries, transforms, rotations, bindings, history, import corruption, schema migrations and layout via Node tests.
- Real-browser end-to-end checks: create, select, resize, rotate, connect, move, undo/redo, copy/paste, pan/zoom, text editing, board switching, reload persistence, export/import, error paths, offline after initial load.
- Browser compatibility: current Chromium and Firefox first; Safari when available. Clearly report untested browsers and hardware. Test viewport sizes 360x800, 768x1024 and 1366x768, DPR 1/2, keyboard-only, mouse and touch where available. Check screenshots manually for clipping, overlap, usable labels, focus, dark/light contrast and drag feedback.
- Accessibility: accessible tool buttons and property controls, tab order, keyboard alternatives and DOM object outline; do not claim full canvas accessibility without relevant audit.
- Security: validate all imports and file size limits, avoid innerHTML for untrusted data, use safe URLs, no eval/new Function, no malicious HTML/SVG injection, no silent network transfer of drawings. Consider CSP deployment headers and secure-context requirements.
- No unhandled console errors in tested flows. No false success notifications. No inactive buttons masquerading as working functionality.

## Milestones and final deliverables

1. M1: Camera + draw/select + deterministic document + tests.
2. M2: A usable single-board editor, connections, manipulation, history and inspector.
3. M3: Multiple boards, local persistence, import/export, offline shell, reliability and responsive polish (v0.1 release candidate).
4. M4: Technical diagram tools, graph-aware layout and developer exports (v0.2).
5. M5: Embeddable engine, reproducible benchmarks, public documentation and demonstration scenes (portfolio release).

After each milestone run tests, inspect actual UI, fix issues and update progress. Work toward the highest finished milestone feasible. Dedicate the end of the session to verification rather than adding unfinished features.

Provide:
- Working static application source, run instructions, and appropriately scoped test scripts.
- Clear README: problem, screenshots from actual editor, quick start, implemented features, limitations, browser support, document format, security/storage model, license status.
- docs/architecture.md: key invariants, render pipeline, input state machine, commands, persistence, geometry, and tradeoffs.
- docs/learning-guide.md: a self-study path for the owner to implement camera math, hit testing, history, culling, connections, and IndexedDB independently without AI; include exercises and explanations.
- Honest release report: exact commands/tests and pass/fail results, performance measurements with environment, missing features, known bugs, and recommended next steps.
- A simple example architecture board created from original shapes; optional benchmark fixtures. No copied competitor assets.

Start by inspecting the designated repo. Proceed to implementation and iterate. Do not silently replace the native web stack with a framework. The aim is quality, learning, and a product that can be independently demonstrated, not maximum code size.
