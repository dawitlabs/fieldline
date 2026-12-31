# FIELDLINE — WORLD-CLASS 1.0
## Master implementation mandate for Claude Code

Revision 2.0 • 31 December 2026 • Supersedes the earlier v0.1/v0.2 implementation brief
Project: Fieldline (working name, not a trademark-clearance claim)
Owner: Dave / dawitlabs
Delivery: complete original local-first infinite canvas product and reusable web-platform engine

---

# 0. THE MISSION — READ THIS FIRST

You are the lead engineer and product designer for Fieldline. Build the actual product from first principles. This is NOT an MVP exercise, tutorial, mockup, UI-only prototype, temporary demo, or plan-writing assignment. The final objective is Fieldline 1.0: a coherent, original, polished, useful, dependable, testable, documented, open-source-ready infinite canvas and technical diagram editor.

Fieldline competes in the same broad category as Excalidraw, tldraw, professional diagram editors and visual collaboration products, but is its own product. Study public concepts, patterns and user problems; do not replicate an existing product's proprietary interface, distinctive visual assets, exact tool arrangement, icons, branding, examples or implementation. The differentiators are native-browser engineering, local ownership of documents, fluid input, precise diagramming, system-design intelligence, developer portability, extensibility and measured performance on modest hardware.

The owner wants to become an exceptional HTML/CSS/JavaScript developer. Every system must therefore be understandable without a complex framework stack. The engineering value is not measured in lines of code. It is measured in correctness, clear architecture, usable interactions, predictable performance, meaningful tests, reliable data handling and the owner's ability to explain the implementation.

## 0.1 End state, not a stopping point

The release is complete only when the mandatory requirements in this document are implemented and evidenced. Phase 1, 2, or other intermediate working states are checkpoints, not alternative finish lines. Passing a handful of tests, successfully drawing rectangles, or creating an attractive screenshot is not completion.

You must continue through the remaining scope after each milestone while authorized environment, resources and time permit. Prioritize building a working vertical slice, then steadily deepen it without breaking it. A blocked feature is a tracked release blocker, not an opportunity to pretend the feature works. If a machine, tool, account, browser, credentials, time budget, or owner decision is unavailable, complete everything you legitimately can, make the repository resumable, and clearly identify what remains and how to finish it. Never claim 1.0 release-ready when any mandatory release gate is red or unverified. Do not promise unattended work beyond actual execution capability.

## 0.2 What world-class means here

- A blank board can become a realistic architecture diagram, flowchart, mind map, annotated image, process map or visual exploration without user frustration.
- Every fundamental interaction is coherent at different zoom levels and with mouse, keyboard, trackpad, touch and supported stylus input.
- Edits never silently vanish, become duplicated, corrupt references, or unexpectedly overwrite another board.
- Interaction latency is measured, not guessed. Complex scenes stay responsive within explicit measured bounds; degradation is understandable.
- Tools, object properties, keyboard shortcuts, context menus, selection, undo, copy/paste, export and storage have consistent semantics.
- The engine is embeddable and independently testable. Integrators do not need to copy the app or learn its private internal state.
- Data belongs to the user: native files, validated imports, meaningful export, migration, recovery and explicit storage limitations.
- Browser-only functionality works without a remote account or analytics. Static hosting is sufficient.
- An actual user guide, an API guide, contributor documentation, architecture decisions, test suites, realistic sample boards, performance evidence and a reproducible release procedure ship with the product.

## 0.3 Hard constraints

1. Production runtime is HTML5, semantic native browser UI, CSS and vanilla JavaScript ES modules only. No React, Vue, Svelte, Angular, TypeScript, JSX, Tailwind, Bootstrap, prebuilt component libraries, Fabric.js, Konva, Excalidraw, tldraw, existing canvas/geometry/layout frameworks, runtime npm packages, or remotely loaded CDN scripts/fonts. No hidden iframe with another editor.
2. Author Fieldline's camera, state, commands, geometry, renderer, input, graph logic, spatial query, routing, persistence, migration, file formats and UI. Native Canvas 2D, DOM APIs, Web APIs and optionally WebGL/OffscreenCanvas are allowed. Use Canvas 2D as the baseline. Employ workers/WebGL only where measured benefit and correctness warrant them, and preserve a functional fallback.
3. Use the standard web platform, not a hand-built general-purpose framework. Prefer native HTML controls, event delegation, CSS architecture and modest explicit modules. Do not create a virtual DOM, custom reactivity framework, dependency injection container, or abstract plugin framework merely for pattern worship.
4. No mandatory server, account, cloud service or backend for 1.0. A service worker supports offline use after initial installation/cache. Local files and IndexedDB are primary. There is no claim that browser storage is permanent, that offline always works before first load, or that backups exist without user action.
5. True internet multiplayer, cross-device sync, account/organization management, billing, hosted workspaces, remote plugin marketplaces and server-side access controls are explicitly outside the STATIC 1.0 contract. They require additional infrastructure, privacy/security and tested synchronization. Do not fake them. Prepare clean document/operation boundaries for a later authorized collaboration design. Multi-tab conflict handling is mandatory and not marketed as multiplayer.
6. No mandatory build step for the shipped editor. Node.js built-in tooling may serve modules and run tests. Development-only browser automation and optional lint/format tools are allowed, pinned and disclosed. Runtime dependency count must be zero. Static deployment must run without Node on the host.
7. No copied competitor source, exact interface, artwork or custom asset packs; build original examples and branding. If using any externally licensed asset with owner permission, record provenance and license, but default to zero third-party assets. Use semantic CSS and original simple geometric icons. Do not claim the name/license is cleared. Propose a permissive license such as MIT, and obtain/record owner choice before public release.
8. No hidden telemetry, advertising, analytics, remote user-document upload, AI service, external request in editor runtime, tracking or paid service. No embedded executable content from imported files/plugins. Explicit user-triggered links may leave the app, visibly.
9. Do not silently change scope, stack, test expectations, architecture or data guarantees to pass a broken build. If a tradeoff is necessary, document rationale, limitations, alternatives and impact.
10. Respect repository ownership and currently dirty work. Never delete unrelated files, overwrite uncommitted work, deploy, publish, push, force-push, reset, expose secrets or spend money without authorization. Work in designated repo and report all changes. Do not disable safeguards to continue.

---

# 1. PRODUCT STRATEGY AND RESEARCH

## 1.1 Target use cases and differentiation

Primary user: software engineer who wants to think in diagrams quickly, from a rough sketch to a precise architecture diagram. Secondary users: technical product designers, students, educators, process designers and anyone who needs private visual thinking tools. Do not narrow general-purpose drawing so much that simple tasks become difficult.

The product must support these real journeys:
A. From nothing to a clear technical architecture: gateway -> services -> message bus -> database/cache, request/event labels, layers, export.
B. From messy brainstorm to organized nodes: sticky notes, frames, grouping, layout preview/apply, undo, presentation.
C. From screenshot to review: image import, annotation, arrows/highlights, crop, export selected frame.
D. From document to long-term ownership: new board, autosave, rename, search, duplicate, revision checkpoint, native-file backup, restore and migration.
E. From one board to many: local library of boards, sorting/search, duplicate template, board switching, recycle bin, recovery.
F. From editor to developer workflow: graph extraction, Mermaid subset export, native file inspection, embeddable editor example and read-only view.
G. From keyboard-first work to accessible review: command palette, object outline, focus, editing/selection alternatives and meaningful screen-reader status.
H. From a small laptop or touchscreen: no hover-only controls, usable drawers, panning and consistent editing.

## 1.2 Benchmark research (conceptual, not a cloning instruction)

Consult official public documentation:
- Excalidraw — https://github.com/excalidraw/excalidraw (infinite canvas, sketching, bindings, libraries, offline, collaboration concepts).
- tldraw — https://github.com/tldraw/tldraw (tool/shape/binding extensibility, runtime API concepts, selection, pressure-sensitive drawing).
- draw.io — https://www.drawio.com/docs/getting-started/ and https://www.drawio.com/docs/manual/layouts/ (advanced diagrams, layouts, layers and portability).
- MDN Canvas API — https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API
- MDN requestAnimationFrame — https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame
- MDN OffscreenCanvas — https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas
- MDN Pointer Events, IndexedDB, Service Worker API, Clipboard API, Web Workers and File API.
- W3C WCAG 2.2 and WAI-ARIA Authoring Practices for accessibility patterns; consult official current pages before asserting conformance.
- Visually study multiple independent products and general interaction principles, optionally using the owner's Mobbin access if available; do not use that as an implementation asset source.

Make docs/research.md: sources, observed capability or principle, why it matters, a Fieldline-specific interpretation and any actual measured competitor comparisons. Do not make up competitor flaws, numerical benchmark results or user interviews. Use identical scenarios/hardware/browser/data and disclose differences if comparing performance. "Better than Excalidraw" is an aspiration, not a marketing claim until substantiated.

## 1.3 Scope classification

Everything labelled REQUIRED is within 1.0 and must be built, tested and documented; CONDITIONAL means gated by verified capability/owner decision or measured benefit. POST-1.0 items are roadmap only. There may be incremental commits and runnable checkpoints, but no release-ready declaration until the required matrix is green.

---

# 2. PRODUCT DESIGN SYSTEM AND INTERACTION QUALITY

## 2.1 Original visual identity

Design Fieldline as a restrained, precise technical workspace. Choose a neutral, warm or cool surface family with a distinct accent, legible system typography, crisp lines, and carefully calibrated density. No generic dashboard card soup, promotional text, decorative numbering, redundant badges, oversized toolbars, gratuitous shadows or useless empty-state copy. The board is the main content. Use iconography only where a familiar action is clear; provide accessible names and tooltips for ambiguous tools. Avoid copying competitor layout or color signatures.

Design first through working HTML/CSS prototypes inside the actual application, not disconnected mockups that never become functional. Compare at 1366x768 and 360x800 from the beginning. Provide screenshots and inspect the real rendered UI after significant changes.

Visual system:
- CSS tokens: surfaces, text, muted text, border, control, accent, active, focus, destructive, warning, success, canvas background, grid, selection/guide colors; semantic names. Light and dark palettes with contrast checks.
- Spacing scale, radius, font sizes/line heights, tool hit-target sizes, panel widths and elevation. Define CSS cascade layers for reset/tokens/base/layout/components/utilities if helpful. Avoid magic numbers outside clearly measured geometry thresholds.
- System font stack, no mandatory webfont downloads. Board text font choices must fall back predictably. Do not make UI text tiny to create an illusion of density.
- CSS responsive rules and grid/flex layouts; container queries where useful. Avoid calculating UI layouts in JS unless geometry requires it.
- Real native buttons, inputs and dialogs with proper associated labels/focus; menus, tooltips and tabs with expected keyboard behavior. Accessible screen reader names for tool icons. Clear focus-visible outlines.
- Reduced-motion mode; no essential information solely in animation or color. Use purposeful transitions ~100–180 ms as a proposed interaction range; do not animate an object away from the pointer or animate every frame of direct manipulation.
- Canvas object style is independent of application theme; changing theme must not unexpectedly recolor user drawings. Export chosen background/transparent explicitly.

## 2.2 Information architecture

Required surfaces:
1. Editor route (default blank/last board): title and document switcher; compact tool access; canvas; selection-aware inspector; layer/object outline; command search; bottom camera/navigator controls. Interface should collapse rather than permanently cover small canvas.
2. Board library: list/grid switch if useful, search/filter/sort, preview thumbnails, create from blank/template, rename/duplicate, recycle bin and restore. Use real timestamps, actual thumbnails, no fake workspace/team labels.
3. Template picker: original working layouts for architecture, flowchart, sequence, mind map, sticky-note brainstorm, wireframe, timeline and blank. Template content editable immediately.
4. Object library: reusable user-created components/symbols with previews, categorization/search, insertion and portability.
5. Settings/help: theme, grid/snap, shortcuts, input preferences, storage usage and backup guidance, import/compatibility and version info. Preferences device-local, never override document content.
6. Read-only viewer / frame presentation with fit, navigation, keyboard and exit. Do not advertise permission-enforced sharing when the viewer is just a local mode.
7. Error/recovery surfaces: failed save, quota, unavailable storage, corrupt import, migration conflict, concurrent editor, offline shell update, unsupported file, massive export, no matching search. Never show success where work did not persist.

Desktop structure: modest document bar, slender original grouping of drawing/navigation affordances, expandable inspector and outline, primary canvas uncluttered. Proposed left-side rail/right inspector, but this is a design decision to validate; do not blindly mimic another editor. On tablet, collapsible panels and touch-first placement. On mobile, a compact action tray, tool picker, modal/drawer inspector and clear pan/zoom controls. Preserve enough space for the actual board; support landscape/portrait and safe-area insets where relevant.

## 2.3 Interaction contract — required behavior

Build a consistent state model before polishing. Record every shortcut in one registry, including platform mappings, scope, conflict resolution, help, and command palette. The following are conventions, not an exact copied keymap. Choose coherent alternatives where conflicts exist and document them.

- Selection: click selects the topmost eligible visible unlocked shape; Shift toggles membership; click empty clears; marquee with explicit intersection/containment semantics; Escape cancels gesture or deselects at the appropriate hierarchy; Ctrl/Cmd+A scoped to editable board or active text. Multi-selection has useful common properties only and mixed value states.
- Panning: Space temporary pan when not typing, middle-mouse drag where supported, explicit hand tool, touch pan; no page scroll during direct canvas gesture when appropriate. A pan gesture never moves shapes. Space release restores original tool even if focus changes.
- Zoom: wheel/trackpad policy documented to avoid accidental browser zoom, pinch focal point fixed, explicit +/-/reset controls, fit all and selection. Preserve visual anchoring. Do not block browser accessibility zoom everywhere.
- Creation: drag-to-size and click-default-size with predictable anchor; Shift aspect constraints, modifier center creation if supported; Escape cancel before commit. A tiny accidental click does not leave garbage unless tool's default-size behavior is intended.
- Move: preserve offset between press and actual shape. Drag threshold prevents jitter-click movement. Capture pointer. Preview only during gesture; commit one command at end. Snap threshold in screen pixels. Use correct directional constraints and multi-selection coordinated deltas.
- Resize: eight handles for applicable shapes with constant screen hit area. Distinguish visual bounds, interaction bounds and actual geometry. Aspect ratio, anchored opposite corner, center resize where supported, flipping/mirroring or normalized crossing with documented semantics. Text and connector resizing must not pretend to support generic geometry if not meaningful.
- Rotate: stable pivot, angle snapping with modifier, correct nested transforms, visual handles and accurate hit testing. Avoid cumulative floating-point drift from repeated pointer samples; derive from gesture-start state.
- Freehand: sampled pointer input preserves final stroke, stylus pressure fallback, clear start/end behavior, reasonable simplification, no giant unbounded paths; coalesced samples where supported; smoothing must not add excessive input lag.
- Text: double-click/Enter edit, multiline input with IME composition, native caret/selection, correct position/scale, keyboard shortcuts scoped to text; distinguish commit/cancel; auto-grow or explicit wrap consistently; undo separates text edits from unrelated geometry commands.
- Connect: hover valid anchors, show endpoint preview and feedback, attach/detach/reconnect with local coordinates, endpoint dragging, labels, route edit handles. Invalid references rejected, not left dangling secretly.
- Context menus: only appropriate actions for empty canvas, single selection, multi-selection, frame, link or locked element. Open by right click and keyboard, clamp to viewport, Escape closes, restore focus.
- Clipboard: copy/cut/duplicate real selected closure, clone asset references intentionally, remap IDs/bindings/groups, maintain relative positions, offset repeated paste or place at cursor/viewport by explicit policy. Copy text normally within text input. Provide permission-denied fallback, no clipboard reads outside authorized gesture.
- History: undo/redo keyboard and visible controls; gestures coalesced; selection/camera not document state unless explicit operation warrants it; redo cleared after new committed edit; failed mutation never creates phantom history.
- Layers: ordering, lock, hide, collapse, search and select; hidden/locked selection behavior explicit; frame nesting drag restrictions; no group can contain itself. Focus follows deliberate UI commands.
- Touch: pointer transitions correctly when second touch enters/exits; pinch/pan, intentional selection and movement, long-press menu only with adequate delay/feedback; cancel gracefully on OS gesture; no reliance on Shift, right-click or hover for mandatory controls. Tap controls large enough for touch, ideally 44 CSS px target or adequate equivalent spacing.
- Stylus: pressure and tilt only where available, palm rejection best-effort based on supported events, no assumption all touch is palm. Always work with mouse.
- Keyboard: commands for selection/cycle, tools, nudging (normal/large step), rotate, group/ungroup, order, duplicate, delete, lock, hide, undo/redo, zoom, find and presentation. Native inputs must retain ordinary behavior; do not hijack browser/assistive-tech shortcuts indiscriminately.
- Cancellation: pointercancel, lostpointercapture, window blur, resize, board change, Escape, modal open, stale async load, invalid drag end. Every transient state exits deterministically, clears guides/overlays and leaves document/history valid. No stuck tool or pan mode.
- Microinteraction states: hover/focus/pressed, tool active, inactive, selected, locked, invalid target, drag, snapping, saving, saved, failure, offline, loading. Convey status without verbose persistent labels. No blocking spinners for tiny local operations.

## 2.4 UX validation requirements

Create docs/design.md and docs/interaction-matrix.md with initial wireflow, state transitions, keyboard mapping, accessibility alternatives, and actual screenshot evidence. Conduct scenario-based reviews on the editor, not just screenshots: new diagram, resize after rotate, text editing at zoom, frame movement, connected group changes, undo, export, reload, touch pan, keyboard-only editing, failed save. Check both themes and multiple screen sizes. Note which checks were automated vs manual vs untested. Fix clipping, misalignment, stuck tool, cursor mismatch, visible jitter, focus loss and any unworkable control before release. Use owner-provided low-end machine for final manual hardware testing when available.

---

# 3. ARCHITECTURE — BUILD A SMALL PRODUCT ENGINE, NOT A MESS

## 3.1 Boundaries and responsibility

Core document/commands/geometry/graph code must be testable without the DOM. Renderer consumes read-only snapshots/derived data and does not mutate the document. Input controller interprets device events into intent. UI dispatches the same public commands as keyboard shortcuts and plugins. Persistence consumes validated committed changes. The editor facade coordinates lifecycle; avoid UI -> private store mutation, tool -> direct IndexedDB writes, renderer -> command dispatch, and circular imports.

Conceptual dependency flow:
  App/UI / Input / Public Editor API
    -> Command dispatcher and editor coordinator
    -> Canonical document model + history + schema validation
    -> Derived geometry/bounds/spatial index/graph caches
    -> Render scheduler / scene painter / overlays
  Committed transactions -> persistence journal/checkpoints
  Validated read snapshots -> exporters / layout calculations / worker tasks
  Results return as explicit proposals or transactions (never mutate from a background job silently).

Runtime state domains:
- Durable board content: schema version, doc ID, title, elements, order, groups/frame tree, assets, bindings, layers, extension data with contract, revision.
- Derived model indexes: ID map, children, adjacency, bounds, spatial query, text layout, asset cache; reconstructible from document.
- View state: camera, active board, panels, selected object IDs, current tool, theme/preferences, UI focus. Some preferences may persist independently.
- Transient interaction: active pointer IDs, gesture start snapshot, preview geometry, snap guides, current text draft, route ghost, drag threshold.
- Services: save state/queue, revision metadata, capabilities, worker jobs, import/export jobs. No service objects in serialized document.

## 3.2 Recommended module map, adapt to scale

    fieldline/
      index.html
      styles/{tokens,base,layout,controls,editor,library,print}.css
      src/
        main.js
        app/{shell,router,preferences,services}.js
        engine/
          editor.js
          state/{document,schema,transactions,history,selectors}.js
          geometry/{vector,matrix,bounds,path,intersection,hit-test}.js
          scene/{camera,spatial-index,order,tree,selection}.js
          graph/{bindings,adjacency,layout,routing,analysis}.js
          render/{scheduler,canvas-renderer,overlay,shape-painter,text-layout,asset-cache}.js
          input/{controller,gestures,keymap,tools/}.js
          entities/{registry,shape-definitions,styles,assets}.js
          extensions/{registry,contracts,builtins}.js
        ui/{toolbar,inspector,outline,board-library,menus,commands,dialogs,navigator,presentation}.js
        storage/{repository,indexed-db,save-queue,migrations,recovery,conflicts}.js
        formats/{schema,validate,native,svg,png,graph,mermaid}.js
        workers/{protocol,layout-worker,export-worker}.js
      public/ (only real shipped assets, manifest/service worker at documented path)
      tests/{unit,integration,browser,fixtures,property,visual,performance}/
      benchmarks/
      examples/
      docs/
      scripts/
      README.md

Keep modules cohesive and sized by responsibility, not arbitrary line limits. Start with the simplest structure that maintains boundaries. No unused directories or placeholder modules. Use clear JavaScript names and JSDoc for data contracts, parameters, errors and return values; do not turn JSDoc into unreadable pseudo-TypeScript. Include high-value comments explaining why invariants, units and algorithms exist. Use consistent code style; no generic catch-all utilities dumping ground.

## 3.3 Public interfaces and lifecycle

Design stable versioned public interface; exact names illustrative but behavior required:
- createEditor(container, options) -> Editor, owns a viewport and DOM lifecycle
- editor.load(document, options) with validated atomic replacement; editor.getSnapshot() exposes detached read-only/serialized data, not mutable internal state
- editor.dispatch(command), editor.transaction(label, commands) with result/errors; validate command arguments
- editor.getSelection(), setSelection(ids), setTool(tool), getCamera(), setCamera(camera), fit(bounds, opts), query(bounds)
- editor.undo(), redo(), canUndo(), canRedo()
- editor.export(format, options) -> Promise/Blob or documented return type
- editor.subscribe(event, listener) -> unsubscribe; document committed, selection, camera, tool, save state, error
- editor.setReadOnly(boolean); prevents editing via ALL paths, including shortcuts, command palette, import, paste, plugin commands and direct API where policy applies; read-only is not an authorization boundary for someone holding a local file
- editor.dispose(); idempotent; release listeners, pointer capture, timers, RAF, observers, workers, object URLs and owned DOM. Multiple instances coexist without global shortcut conflicts or cross-document leakage.
- DocumentRepository interface (list/load/create/save/trash/restore/etc.) separated from UI and engine. Memory implementation only for tests/demos, honestly flagged. IndexedDB is actual product storage.
- Extensions declare supported types, commands and tools via explicit registration. Version contract and duplicate ID handling. Do not make registry a global mutable singleton accidentally shared by all editor instances.
- Avoid exposing mutable maps/objects or internal listener lists. Document event ordering, sync/async boundaries, error semantics, reentrancy and unsubscribe behavior. Event notifications fire after coherent transaction and index update.

## 3.4 Canonical document invariants

Document schema is versioned and deterministic enough for repeatable tests. Example conceptual fields (design JSON schema-like manual validation in JS):
  schemaVersion: integer
  id: stable unique string
  title: string
  revision: monotonic local revision, not global time
  elements: [{id, type, parentId?, transform, geometry, style, metadata, order, locked, hidden, ...}]
  bindings: [{id, connectorId, endpoint, targetId, anchorSpec, ...}]
  layers / order / frames: choose one canonical hierarchy and explicit container semantics
  assets: metadata and references, native file optionally carries safe embedded bytes
  annotations/extension payloads: namespaced, size/schema constrained
  createdAt/updatedAt: descriptive timestamps, not conflict resolution alone

Use UUID/random IDs with safe collision handling where supported. IDs stable across rename/move/export-native-import, remapped only when merging/duplicating to avoid collisions. Maintain finite values and bounds, valid types, valid references, acyclic parent tree, unique ordered element IDs, consistent group/frame membership, endpoint rules, valid assets and explicit unit semantics. Decide whether transforms store affine matrices or decomposed parameters; avoid ambiguous simultaneous sources of truth. Rotation normalized where appropriate. Hidden means not rendered, locked means not directly editable by tools; define effects on dependent connector updates.

Separate asset binary storage from JSON records. No stored DOM nodes, functions, arbitrary executable content, object URLs, cyclic references, typed runtime caches or application settings in board format. Use null/explicit defaults intentionally rather than undefined holes. Unknown extension types round-trip as inert validated records where possible, with visible fallback or import warning; never execute supplied code. Document migration policy for older/newer versions. Forward unknown documents must not be silently rewritten and stripped.

Ordering: use simple deterministic ordered list initially; if frequent inserts demand rank keys, justify rebalancing and test collisions. Groups and frames: nesting allowed within defined depth and no cycles; groups geometric container vs frames logical clipping/presentation semantics must be precisely distinct. Cross-frame connectors remain valid by ID. Exports and bounds agree with clipping policy.

## 3.5 Commands, atomicity and history

All document changes flow through transaction boundary, including property inspector, bulk operations, plugins, import-merge, layout apply and undo. Commands validate preconditions and either succeed completely or leave current scene unchanged. Derive inverse and affected IDs. Ensure referential integrity during deletion, reparenting, transforms, paste, asset eviction and group operations. Model/index updates atomic from observers' perspective; no event fires seeing half applied state. If an exceptional error occurs mid-transaction, rollback or rebuild known coherent snapshot before returning failure.

Preview is not durable: move/resize/freehand ghost can use a temporary overlay or a derived preview state, but no per-event persisted revisions. On gesture end commit exact final state in one operation; on cancellation restore prior state. Keyboard nudge repeats coalesce by explicit policy; typing editing sessions group sensible user transactions; inspector slider drag should be one history unit. New successful mutation after undo clears redo branch. Empty/no-op commands don't add history or trigger unnecessary saves.

Use reversible deltas, inverse operations or bounded snapshots; benchmark memory cost. Large deletes/paste/images and layout actions must remain undoable within declared policy. History bounded by both entry count and estimated memory; clear or compact oldest safely, don't evict required active assets. Undo/redo of graph edits restores deleted bindings, parent links, z-order and asset references. Persisted checkpoint history is separate from session undo stack. If session undo isn't restored on reload, say so in help. Failed save does not destroy undo history. Undo must work if document is locally unsaved. Test with randomized sequences obeying invariant and undo/redo round-trip to canonical snapshots.

# 4. GRAPHICS AND INTERACTION ENGINE — DETAILED REQUIRED WORK

## 4.1 Coordinate system and camera mathematics

Represent geometry in world units with double-precision JS numbers. Device-independent screen positions are relative to the canvas viewport in CSS pixels; backing buffer uses device pixels. Keep these domains distinct:
  client pointer coordinates -> subtract viewport rect -> local CSS coordinates;
  local CSS = world * zoom + translation (or equivalent affine camera);
  world = (local CSS - translation) / zoom;
  backing pixel = CSS * effective device pixel ratio.
When zoom changes from old to new, compute world anchor from current screen point and set translation = screenAnchor - worldAnchor * newZoom. Keep the point under cursor/focal pinch midpoint stable. Pan in CSS pixels; convert movement to world units only for object edits and queries. Document scaling and rotation conventions.

Camera API: screenToWorld, worldToScreen, viewportToWorldBounds, panBy, zoomAt, fit, reset, clamps and optional smooth programmatic navigation. Fit on empty scene defaults to sensible zoom, excludes hidden shapes by policy, handles zero-area bounds with padding, respects available viewport not covered by UI. Fit selection must account for rotated extents. Support negative coordinates and practical large coordinates; declare tested bounds and finite-number handling. No literal mathematical infinity claim; consider camera-relative calculations or rebasing only if precision tests expose issues. Reject/normalize NaN, Infinity and invalid zoom.

Handle viewport ResizeObserver, DPR changes, browser page zoom, window transitions and CSS sizes. Backing store updates only when dimensions change; avoid repeated expensive allocations. Test scale and rounding at fractional DPR 1.25/1.5 as well as 1/2. Cap backing allocation if necessary on constrained devices, visibly/documented or based on measured adaptive policy. Pointer affordances and guide thickness in CSS pixels remain usable regardless of world zoom. Define grid interval adaptation; use modulo/floor robust for negative world positions. Do not draw an enormous background grid beyond viewport.

Camera tests: inverse within scale-aware epsilon, anchored zoom invariant, repeated alternating zoom, pinch midpoint translation and scaling, viewport resize policies, negative/far coordinates, fit degenerate and rotated objects, non-default DPR pointer selection, no unexpected scroll, keyboard fit and reset.

## 4.2 Geometry primitives and robustness

Build vectors, AABB, oriented bounds, matrix inversion/multiplication, point/vector transforms, angle and rotation, rectangle/ellipse/polygon paths, curve evaluation, distance to segment, segment intersection and polyline operations. Inverse transforms must guard singular/nonfinite matrices. Define epsilon relative to domain; don't use arbitrary equality for floats. Preserve original geometry and transform order. Avoid accumulated delta errors from repeated resize/rotation, rederive from gesture start and current pointer.

- Distinguish local-space shape path, world transform, visual bounds (stroke, arrowhead, text), broad-phase bounds and screen hit region (handles/hit slop). Cache with invalidation keys; stale caches break correctness.
- Compute conservative AABBs of rotated/scaled shapes and paths; shape picking uses broad-phase candidate query then narrow-phase in local geometry. Use fill vs stroke hit policy; empty shapes and transparent interiors intentionally selectable or not per settings. Clip frames and respect hidden/locked ancestors.
- For ellipses use analytic/local normalized geometry with stroke tolerance approximation documented. For lines and curves use point-to-polyline or adaptive subdivision with bounded error; beware unbounded recursion and very long paths. Respect stroke thickness and CSS-pixel hit slop converted to world.
- Selection hit tests: reverse effective z-order, distinguish object body vs transform handles vs connector endpoints vs text editing. Never accidentally pick hidden or out-of-frame clipped items. Marquee contains/intersects according to modifiers and documented policy.
- Resize calculations support rotated objects through world-to-local deltas, anchor constraints and dimensions normalized or explicit flips. Decide local nonuniform scale vs resizing editable geometry and text; preserve stroke/typography rules.
- Group transforms use coherent local-to-world composition. Reparenting (group/ungroup/frame) preserves visible position by calculating new local transform from inverse parent transform. Test nested groups and boundary cases.
- Connections derive endpoint anchor world position from target geometry and local anchor specification; route updates with moves, rotation, shape-size changes, deletion and ancestor transform. Do not serialize cached computed route as second canonical truth unless editable bends are explicitly persisted.
- Crop images in normalized source coordinates, preserving preview/export consistency. Keep original asset available for non-destructive crop. Widget resize adjusts crop display with explicit policy; no negative pixel source dimensions.

## 4.3 Rendering pipeline and invalidation

Start Canvas 2D, using a scene canvas and optional transparent overlay. Render from readonly document plus preview state. Native DOM overlay for text editing, menus, list/inspector and accessible alternatives. A single main scheduler coordinates rendering.
1. Mark semantic invalidation flags (camera, document, overlay, selection, resize, assets/text, theme/background, UI).
2. Schedule at most one requestAnimationFrame; collect coalesced input samples and changes. If additional work arrives during frame, schedule next frame. Don't keep RAF busy while idle.
3. Apply viewport metrics and camera transform once per relevant draw; clear using identity transform. Query visible world bounds expanded for strokes/shadows/handles; filter ancestor visibility and respect stacking/clipping.
4. Draw stable ordered visible scene with consistent painter contract. Minimize unnecessary canvas state changes and create paths only when geometry/style changed. Maintain visual correctness over premature batching.
5. Draw interaction overlay for handles, marquess, snap guides, route previews, freehand transient stroke as appropriate. Cached base scene should not redraw solely for a hover that only affects overlay unless necessary. If dragging moves thousands of visible elements, measure correct preview strategy.
6. Schedule follow-up only for active animation or invalidation. Cancel RAF on dispose/hidden when appropriate; resume with coherent scene.
7. Emit optional dev-only profiling counters: render duration, visited vs rendered objects, index query time, visible counts, text cache hits, allocations proxy, skipped frames. In production profiling default disabled; no data leaves device.

Painter requirements:
- Shared shapes and styles backend between screen and export where feasible, deterministic crisp rendering and antialiasing; no visual drift between SVG/PNG except documented raster/font differences.
- Fill, stroke, line cap/join/dash, opacity, corner radius, arrowheads and labels. Define order and compositing. For alignment avoid unnecessary world rounding; screen-constant hairlines for guides not object stroke.
- Clean style preset (precise vector) and optional original sketch-style stroke treatment. If sketch effect, deterministic per ID/seed so objects don't flicker between frames or export; don't imitate Excalidraw's distinctive drawing style. Default clean technical.
- Images async decode and placeholders only while loading; show real error if decoding fails. Asset cache tracks reference/lifetime, frees image bitmap/object URL where applicable, bounded by memory.
- Text: font resolution/metrics, line heights, wrapping, alignment, multiline, scripts/emoji, zoom. Cache by content/font/width and invalidation. Respect IME and native shaping as much as canvas permits. Use explicit known fallback system fonts and tests; do not claim pixel identical layout across OS. Label geometry and SVG text escaping.
- Frame clipping, layer opacity/visibility, order, selected state and read-only view. Avoid leaking canvas ctx save/restore state; assert in tests/dev if helpful.
- Grid modes: dots, lines, none; adjustable interval and snap separate toggles; adaptive coarser lines at low zoom/density. Grid always anchored in world and doesn't jump during pan.

Optimization sequence: profile -> identify slow path -> hypothesis -> measured change -> regression tests -> document result. Begin with full viewport redraw when needed; culling, derived path/metric caches, overlays and bounded assets first. Consider dirty rectangles only for stable camera when compositing/overlap correctness established; otherwise redraw. Consider tiling only when measured scene density warrants it. OffscreenCanvas/worker rendering is a CONDITIONAL optimization, not a feature checkbox: feature detect, preserve fallback, define message sequence/revisions and coalesce to latest, avoid serializing entire scene every pointer event, cancellation on board switch, error recovery, transfer ownership once correctly. WebGL acceleration is CONDITIONAL and only justified by a measured bottleneck and tested parity; don't rewrite working Canvas 2D merely to mention GPU.

## 4.4 Spatial acceleration, graph indexes and culling

Implement real spatial indexing once basic picking correct. Start with uniform grid with configurable cell scale or simple hierarchical spatial index; test real distributions, clusters, giant spanning shapes and sparse far coordinates. AABB broad phase must conservatively include all candidates. Large spanning objects can use overflow bucket rather than explode grid cells. Update dirty IDs from transaction affected set; move/rotate/reparent propagates descendants. If many objects changed, benchmark rebuild vs incremental update. Index is derived, rebuildable and never persisted as truth. Query time and visited count visible in local dev diagnostics. Use ordered z-rank lookup for candidate sorting, not re-sort whole scene per pointer. Graph adjacency indexed by endpoint/target to avoid scanning all connectors on each shape move.

Property tests with reproducible seeds: insert/move/remove/reparent shapes of varied sizes and rotations and compare index query results against brute force; assert no missing candidates. Broad-phase false positives allowed; exact hit picks verified narrow-phase. Culling checks for objects partially visible, long crossing connectors and text/shadows outside geometry. Test extreme zoom and zoom-to-fit: if most shapes visible, culling alone won't solve throughput; use semantic zoom and level-of-detail with clear display policy.

## 4.5 Input state machine and timing

Use Pointer Events; track pointer IDs/type/buttons/capture and normalized local positions. One controller per active editor. State machine explicit and testable:
 idle -> pressed -> dragging/translating | marquee | pan | create | resize | rotate | draw | connect | crop | text-edit
 active states -> committed/canceled -> idle or retained tool
 touch one-pointer -> multi-pointer pinch/pan with documented transition: cancel or safely finish earlier gesture; no jump on second pointer release. Rebase gesture start.
Tool interface handles pointer start/move/end/cancel, key behavior, cursor and overlays; tools dispatch editor commands at correct boundary. Distinguish pointer click threshold (CSS px), double click and hold; avoid conflict with text editing and browser context menu. Use capture for drag and cleanup on lostpointercapture, changed pointer state, visibility, blur. Handle coalesced events when supported; don't require pointer raw events or assume event frequency. If many samples in one frame, preserve freehand points as needed without repainting for each one. Avoid layout reads and writes alternating per move; cache viewport bounds and update on real changes.

Use wheel event normalization (deltaMode), distinguish explicit zoom gesture/modifier vs pan policy, and listeners passive when safe. preventDefault only in appropriate focused canvas gestures; native scroll outside editor stays normal. Manage CSS touch-action deliberately per region. Context menu/selection suppression scoped to drawing, never text inputs. Avoid document-global listeners that intercept an unrelated embed. Ensure text editor can use browser IME, Ctrl/Cmd+C, selection, native undo within draft, then document command boundary.

Performance: direct-manipulation preview tracks pointer with no animation interpolation lag. Any smoothing for programmatic camera transition is cancellable immediately on user input, uses RAF timestamps (not frame counter), respects reduced motion. Use measured duration and target easing; no spring overshoot into unwanted coordinates.

# 5. REQUIRED EDITOR CAPABILITIES — FULL 1.0 TOOLSET

Build all capabilities in this chapter, with actual behavior, context-menu/keyboard integration, history, export, persistence, accessibility and test coverage. Avoid superficial dozens of shape variants that are only icons. A shape has a real registered definition, bounds, hit testing, render/export, editable properties, transform semantics and serialization validation.

## 5.1 Drawing and native objects

- Geometry tools: rectangle, rounded rectangle, ellipse/circle, diamond, triangle, polygon (configurable sides within bounds), straight line, polyline, arrow, curved path, freehand pen, highlighter and eraser. Use one shared geometry infrastructure. Implement a practical editable path/polyline with add/remove/move vertices and curve handles for the supported curved type; document limits rather than claiming full professional vector boolean tooling.
- Text and sticky notes: standalone multiline and bound labels, font family/size/weight/style, alignment, line spacing, wrap, color; link metadata separate from text. Sticky note default size/style editable. Native text entry under camera transform with composition, selection and real caret. Do not embed untrusted HTML.
- Frames: named regions for organization and presentation, choose nesting and clipping policy and expose it, optional border/background, order, fit and export. Frame movement moves children according to explicit membership; no accidental reparenting on hover. Provide add/remove membership and visibility in outline.
- Raster image import from local file/drop/clipboard (validated PNG/JPEG/WebP/GIF policy; if GIF only first frame, disclose). Decode safely, preserve aspect ratio, crop/uncrop, fit/fill, opacity, rotation and asset metadata. Support original local image replacement without losing position. Do not load arbitrary external URLs; protect against huge dimensions and storage explosion. Safe restricted SVG import is mandatory for the documented Fieldline-produced subset described in section 8; arbitrary SVG is not silently accepted. No active embeds.
- Connectors: distinct element type, straight/orthogonal/curved, arrowheads both ends, labels, editable endpoint/waypoint anchors, explicit attach/detach, obstacle-aware routing within declared limits. See chapter 6.
- Freehand path: sample points with optional pressure, cap count and simplify by a tolerance that respects display/world; build smooth path using documented algorithm (e.g. simplification then midpoint or spline); preserve deliberate corners and stroke shape. Eraser uses stroke/object erase policy: object-level erase required; segment-level splitting for freehand strokes required with one atomic history entry and correct new IDs; avoid deleting unrelated nearby shapes based on AABB alone. Highlighter uses appropriate transparency without destructive compositing.
- Style fields: fill (none/solid), border color/width/dash, opacity, corner radius, arrowheads/line join/cap, text style, clean or original sketch preset. Optional simple gradient/pattern if implemented without breaking canonical format; don't advertise unsupported styles. Inspector provides clear input bounds, mixed states, palette/recent colors and sensible reset.
- Style operations: copy/paste style separately from copy/paste objects, select same style/type, apply to multi-selection transaction, configurable default style remembered locally. Reusable theme/preset can style selected objects but won't silently overwrite whole board.

## 5.2 Manipulation and structural editing

- Translate, resize from handles, rotate, flip horizontal/vertical for supported shapes, numerical x/y/w/h/angle entry, keyboard nudge, proportional resize, constrained axis movement, duplicate in place/offset, multi-duplicate along a chosen delta if sensible.
- Single/multi-selection, deselect, select all, inverse selection if useful, marquee, selection cycling for overlaps, selecting within groups, edit child vs parent, locked/hidden status. Maintain primary selected ID and deterministic order for alignment anchor.
- Group/ungroup/nested groups, frames and layer assignment. Prevent cycles and accidental loss of world transforms. Moving a group with bound child connectors and external connectors must update both. Selection handles for group bounds.
- Ordering: send to front/back, forward/backward within correct parent/layer; drag order in outline; maintain order across copy/history/migrations. Hide/show lock/unlock individual objects or groups. Multi-layer select with clear policies.
- Align left/center/right/top/middle/bottom; distribute horizontal/vertical spacing; tidy grid selection; match width/height according to primary selection; preserve locked elements by explicit rule. All operate on chosen geometry bounds and are single reversible transactions. Reject invalid operation rather than corrupting negative sizes.
- Smart guides: snap to grid, edges, centers, nearby ports and relevant spacing. Query candidate neighborhood via index. Snap threshold CSS-pixel constant converted to world; use tie-break rules and modest hysteresis to prevent jitter. Display guide with actual target line/measurement; show only active guides, clear immediately on cancellation. Modifier temporarily disable or constrain. Don't globally scan 10k elements at every pointer event.
- Selection measurement: optional gap/size display during resize/drag, in document units; align feedback and precise keyboard measurements. Don't flood canvas with labels.
- Search object names, labels, metadata and supported text; results select/fit/highlight with stable ID; keyboard navigate. Case-insensitive ordinary text matching and unicode-safe behavior. No unbounded regex evaluation from user input.

## 5.3 Developer-friendly shape library and reusable components

Required native original visual symbols: generic service/process, client/browser/mobile, API gateway/load balancer, database/storage, cache, queue/topic/event bus, external system, network/boundary, user/actor, sequence lifeline/message, decision/start/end and simple UI wireframe placeholders. Avoid third-party corporate logos by default; text names are sufficient. Symbols composed of own paths and labels; editable metadata, consistent style, extensible type IDs. Document a single node interface so graph logic isn't tied to painted pixels.

User library: save selected object/group as reusable item, preview and named category/tag, search, insert at cursor or viewport, duplicate/rename/delete item, import/export safe library format. A library item inserts detached copies by default, ID remap; define optional linked master/instance if supported but don't fake live linked updates. Native library backups include referenced assets. Test empty names, name duplicates, invalid types, references after deleted source board and missing asset recovery.

Templates: original real sample content built using engine commands; architecture, event-driven system, flowchart, sequence, brainstorm, mind map, wireframe and project timeline. Instantiate independent copy. Provide no fake "community count" or cloud templates. Screen captures and real downloadable examples, not copied examples.

## 5.4 Keyboard, palette and inspector

Command registry required: stable command ID, human label, optional aliases, keybindings, contextual availability and implementation. Same command invoked from menu, shortcut, toolbar, palette, editor API. Disable with understandable reason when unavailable. Search matches label/alias/shortcut; arrow navigation, Enter, Escape, restore focus. Show relevant actions and recent commands only if actual.
Inspector selection-aware: no selection -> board/grid settings, one shape -> exact properties, many -> common/mixed properties and applicable actions. Numeric input validates finite bounds; committed edits only on valid confirm/blur policy, Escape restores; slider preview coalesces. Shape and layer naming editable; avoid rerendering entire inspector on every pointer move, preserve focused input and caret.
Provide shortcut reference generated from registry and discoverable via help; platform Ctrl vs Cmd policy consistent. Shortcuts don't shadow browser navigation or screen reader commands unnecessarily. Tool tips explain key only where useful.

## 5.5 Navigation, viewer and presentation

Minimap/navigator renders simplified scene, viewport bounds, click-to-navigate and drag viewport where appropriate; throttle independently and reuse derived bounds; hide or simplify at extreme content extent. Keep accessible list/zoom equivalents. Semantic zoom suppresses fine detail/labels below defined effective screen size but selected objects retain meaningful feedback. Search/fit selected or frame works with distant content. Provide user-defined bookmarks (named camera or frame reference), navigation history if useful, and reset.
Presentation mode: choose ordered frames, start selected/first, next/previous via keyboard and visible controls, fit target reliably, exit with Escape, show notes/slide index only if useful, no accidental editing while in mode. Handle empty frames, skipped/deleted frames, resize, manual navigation and return original camera according to documented behavior. Read-only viewer can pan/zoom/select or inspect as allowed; no edit command path. Export frames individually and as set via documented choices (separate image/vector files; no fake multi-file download if browser blocks it). Browser print styles for frame/page and actual print preview; do not promise custom PDF generation if using browser Print to PDF.

---

# 6. GRAPH-AWARE DIAGRAM ENGINE — REQUIRED DIFFERENTIATORS

## 6.1 Binding model and routing

A connector endpoint is either free world point or a binding to target shape with normalized/local anchor spec (side, port, perimeter/projection or explicit local point). Invariant one source and one destination; binding points resolved after parent transforms. Store connector style, label, route type, manual waypoints and endpoint IDs. Orphan semantics: deleting target either deletes incident connector or converts endpoint to resolved free position, consistently documented with history and user feedback; no dead references. Support self-loops and multiple parallel edges with deliberate routes. Target lock prevents editing target but doesn't prevent bound connector following it. Avoid binding connector-to-connector unless explicitly supported.
 
Routing:
- Straight route from resolved endpoints, arrowhead orientation from last nonzero segment.
- Orthogonal route (Manhattan segments): use deterministic efficient approach. Resolve exit/entry direction for port, clearance padding so route doesn't hug shapes. Start with direct/elbow, add bounded obstacle-aware search over candidate horizontal/vertical channels or grid A* when needed. Obstacles are relevant nearby visible nodes, not the connector itself; exclude own target/source with egress rules. Use conservative bounding obstacles for rotated shapes and state limitation. Cost combines path length + bend penalty, deterministic tie-break. Limit search nodes/time and return valid explicit fallback route; never freeze main thread for route search. Manual bend points can constrain subroutes. Avoid unnecessary global reroutes on every pointer sample; update incident edges and route candidates impacted by moved obstacle, preview cheap while dragging, recompute on commit; apply generation ID to discard stale worker results.
- Curved route (quadratic/cubic), endpoints/tangents and control handle edits; actual hit testing and export of curve.
- Labels anchored at route fraction or offset, readable orientation, collision avoidance basic/bounded and editable. Arrowheads at endpoints, dash patterns, line joins and caps matching export.
- Validate degenerate zero-length/self-edge cases, overlapping shapes, ports on rotated frames/groups, shape delete, undo, import, free endpoint reattach, route blocked and extreme coordinates.
- Preserve manual path when moving endpoints according to documented semantics. Route preview must not cause visible twitch. Test repeated identical input produces stable output; obstacle routes do not cross padded obstacle in supported cases; fallback is visibly meaningful.

## 6.2 Graph semantics and analysis

Maintain adjacency index, node/edge graph detached from painter. Recognize original architecture node kind, technology, note, tags and optional safe documentation URL. Connection types: generic, synchronous request, asynchronous event, replication/import, dependency; type metadata independent of visual style. Graph inspector: incoming/outgoing counts and edges, select/highlight neighborhood (one hop and transitive), find upstream/downstream paths within selected graph. Use BFS/DFS with visited sets and bounded work. Strongly connected components or cycle detection for graph inspection; cycles are facts, not automatically an error. Identify isolated nodes and unbound connectors with context. Optional path highlight between two chosen nodes. Do not invent actual runtime metrics, failure data, cloud capacity or security conclusions from a diagram.

Graph export includes stable IDs, labels, node metadata, edges, directedness and expected warnings. Provide explicit command to copy graph as text. Native format retains geometry and style. Graph export not equivalent to full native file.

## 6.3 Automatic layout algorithms

Required deterministic layouts:
1. Layered directed graph: find components, SCCs or explicit cycle-handling strategy, collapse cycles for DAG ordering or route back edges, topological/rank assignment, stable ordering, limited barycenter-like crossing reduction passes, assign spacing respecting real node bounds. Direction top-down/left-right selectable. Keep frame membership/locked nodes policy explicit; warn if constraints prevent clean layout.
2. Tree/mind map: identify root(s), build traversal without infinite loop, depth/branch spacing and orientation, disconnected components handled separately; choose layout for undirected or directed supported subsets.
3. Grid/tidy: align/distribute independent selected objects deterministically with real dimensions.
4. Sequence template arrangement: vertical time ordering and lifeline positions with simple typed message rows where supported; not a full UML parser.
Optional force-directed layout is CONDITIONAL only if implemented safely with bounded iterations, deterministic seed, preview/cancel and large graph limits.

All layouts are computed as proposals, preview or clear user action, then applied as one undoable command. Never auto-reposition user work just because graph changed. Preserve labels, IDs, bindings, group membership, camera optionally fit after apply, and manual route choices as documented. For expensive graphs move pure computational work into worker with request IDs, progress/cancel and generation number; main thread remains usable, stale result discarded if board revised. Handle zero nodes, one node, isolated nodes, cycles, parallel edges, large graphs, locked nodes, mixed groups/frames and manual override. Record complexity and actual limits; deterministic fixture tests and overlap checks for supported unconstrained scenarios.

---

# 7. LOCAL-FIRST DATA ENGINE, DOCUMENT LIBRARY AND RECOVERY

## 7.1 Storage guarantees and repository

Use IndexedDB with versioned object stores; proposed:
 boards (ID/title/current revision/updated time/deleted state/document metadata),
 revisions (board ID + revision/checkpoint data or journal segment),
 assets (content/blob ID, MIME, dimensions, byte size, reference metadata),
 libraryItems (ID, canonical safe template record),
 preferences (key, value),
 recovery/operations (if journaling implemented).
Choose exact store and indexing strategy, document migration and transaction boundaries. Do not store large board JSON on every pointer event or use localStorage for all document data. Use localStorage only for small non-sensitive preferences when justified; tolerate exceptions and unavailable storage. Data is scoped to origin/browser profile; changing domain/clearing site data or private browsing can erase it. Provide a first-use and settings explanation without fearmongering; manual backup/export readily available.

Saving: monitor committed document revision and dirty state, queue coalesced save with debounce/max wait, use atomic IDB transaction for board revision and dependent asset/reference data. Only acknowledge saved when transaction COMPLETE for revision, not request issued. If newer edits arrive while previous saves expire, maintain dirty state until latest persisted; sequence writes or optimistic checks so old save cannot overwrite new. Board switch/close flush best effort before intentional navigation; do not promise reliable async work in beforeunload or after OS kill. Mark unsaved if pending, provide retry/export. Handle quota, private mode, permission/transaction abort, database blocked/versionchange, corrupted document, lost access and inconsistent assets. Preserve in-memory draft and export opportunity, don't wipe store to fix errors. If durable persistence is unavailable, clearly show temporary mode and offer native download; do not market memory-only as saved.

Journal/checkpoints approach: bounded WAL-like operations or snapshot+delta strategy. For reliability simplest atomic snapshots are acceptable where benchmarks prove cost; optimize with changed records, batching and periodic checkpoint/compaction if needed. Define crash consistency and actual worst-case unsaved interval; test interruption before/after commit. Snapshot and journal sequence validated on recovery. Keep last known good version, don't overwrite healthy backup before new version validated. Clean incomplete imports/assets safely. Revision history: explicit named checkpoints plus bounded automatic snapshot policy, restore creates a new revision (not destructive deletion), diff added/removed/changed IDs and properties, preview/read-only compare. Preserve assets referenced by revisions/library/undo until no longer needed; garbage collection conservative and testable.

## 7.2 Board lifecycle and local library

Create board instantly with stable ID. Rename, duplicate (remap IDs where necessary, asset sharing managed), open, search/filter sort recent/title, actual local thumbnail with controlled generation, trash/restore, permanent delete with explicit confirmation and referenced-asset policy. Board switching commits/cancels current gesture and handles unsaved state; never render/save a previous board's async result into current. Restore trash with name collision policy. Empty library actions clear. Support multiple board files independent; no default workspace account required. Store last opened board and camera separately. Board metadata updated on committed saves, not hover/selection.

Metadata search should not load every large document unnecessarily; index board title/tags and optional derived text search with consistency checks. Thumbnails are local cached images with revision invalidation, bounded size. Corrupt thumbnail never blocks opening. File-open handling via input and drag/drop, optional OS file handling/File System Access API capability-detected with ordinary input/download fallback. No access claims outside browser permissions. User-triggered native exports and backups include clear file naming/sanitization, extension and actual content type. Do not silently overwrite user file. If supporting save-to-handle, handle revocation and explicit permission prompts.

## 7.3 Multiple tabs, conflicts and malicious documents

Required multi-tab safety: use BroadcastChannel or equivalent to announce board/revision/ownership, opportunistic Web Locks for serialized commit when available, and transactional revision check as correctness backstop. Do not rely solely on broadcast delivery or timestamps. If a second editor attempts mutable edits on same board, provide explicit conflict policy: read-only other tab, take over after safe state, or fork draft instead of overwriting. Preserve divergent unsaved data; prompt reload/duplicate/resolve. Handle tab crash, stale lock, background throttling, session identity and disconnected channel. Test with two browser contexts/tabs, concurrent saves and switching. No claim of collaborative editing here.

Native import: parse/validate in staged temporary model with size/depth/object/point/reference limits. Validate every numeric value finite and within configured tested bounds. Validate schema, ID uniqueness, shape types, enum styles, transform invertibility where needed, order and tree consistency, connector references, blob metadata, permitted colors/fonts/URLs. Reject prototypes or avoid dangerous object merges (use safe own-field reads/maps), reject cyclic/oversized nested data, untrusted HTML/JS, scripts/handlers, and unexpected MIME. Treat all imported text as inert content. Parse in worker for large documents when justified, provide cancel, progress and errors. Import to new board by default; merge explicitly and remap IDs/parents/bindings/assets, all-or-nothing. A malformed import never replaces current valid board. Newer incompatible schema -> safe rejection or readonly preserved source, not lossy rewrite. Older schemas migrate stepwise with fixtures, invariant checks, backup before migration and rollback. Deterministic canonical serialization comparison optional ignores legitimate timestamps. Test native round-trip across all supported shapes and asset types.

## 7.4 Offline and app updates

Service worker: controlled secure-context static app shell, explicit versioned cache names and assets, install/activate only after required files cached successfully, no cross-origin runtime dependencies, sensible navigation fallback. Correct under GitHub project subpath or arbitrary base path; use relative URLs, scope worker correctly. Don't cache imported user documents or sensitive bytes in app-shell caches; IndexedDB independent. Offline after one successful install/loading, not before. Update detection and user prompt/activation flow; preserve unsaved state, avoid mixing old/new modules and schema. Delete only own obsolete cache versions; never all origin storage. Migration compatibility with older tabs. Provide manifest, original icons, install/open where supported, test online fresh, offline reload, update with dirty board and failed cache install. If browser can't install PWA, editor still works normally online and local storage as supported.

---

# 8. PORTABLE FORMATS AND EXPORT ENGINE

## 8.1 Native open format

Specify actual Fieldline native file extension (propose .fieldline.json) and safe schema in docs/format.md with examples, version policy and field semantics. Board-only and portable bundle including referenced raster assets (size-bounded binary encoding or documented container) required. Native export selection or board options distinguish preserving relevant IDs, hierarchy and external edge references. Default full board round-trip preserves all supported element types, style, geometry, binding, order, layer, metadata and assets; not just a screenshot. Export/import validation deterministic, preserve unknown supported extension payload per safe schema policy or explicit error. Never promote screenshot as backup. Export local library file separately. Backup-all feature produces documented portable multi-board archive using native APIs without third-party runtime ZIP dependency unless building a safe bounded plain JSON bundle; don't implement unsafe custom decompression casually. Provide progress/cancel and size estimate, handle large assets memory.

## 8.2 Raster and vector output

PNG: full board, selection or frame; compute actual world bounds including rotate, strokes, arrows and clipping, adjustable padding, transparent/background option, scale/resolution with explicit output width/height. Offscreen dedicated export only; must not change current editor camera/selection/history. Use toBlob or equivalent; detect browser dimension/memory limitations before creating giant surfaces. For oversized output ask for smaller scale or documented split export, don't allocate unsafely. Explain estimated size and failure. Validate image assets decoded and source origin; local safe images only, handle tainted canvas errors. Revoke URLs when safe. Export worker conditional with fallback. Verify actual pixel dimensions, sample visual and alpha.

SVG: original vector geometry, transforms, grouping/layers, strokes, text, arrows, curve paths, raster assets where enabled, correct escape of XML content/attributes. No scripts, external fonts/images, foreignObject with untrusted markup, event handlers, unsafe URL, external stylesheet or executable content. Use DOM implementation/serializer or carefully escaped generation; imported user text cannot inject XML tags. Embed only permitted raster assets when portable output selected. Define SVG text/font variance across platforms/renderers; test in real browser. Background and viewBox match chosen export scope. Safe export is not proof arbitrary SVG input is safe.

SVG import: required support for a limited, documented subset of static vector shapes/paths produced by Fieldline and basic compatible SVGs. Parse detached in a safe restricted process, whitelist element/attribute types, numeric/path commands and transforms; reject DTD/entities, script, on* attributes, CSS external references, foreignObject, use/reference cycles, hyperlinks that execute, external images, unsupported filters/masks/SMIL and unbounded complexity. Never attach raw imported SVG DOM or use as trusted markup. Convert validated data into Fieldline geometry or reject with warning; don't promise all SVG roundtrip as editable, native format is authoritative. If a specific feature isn't supported, report exactly what is dropped before user proceeds or abort import. Preserve safe supported path commands with explicit bounds and finite validation.

## 8.3 Technical and developer output

Graph JSON as documented stable schema; Markdown/text summary of node and edge metadata if useful; Mermaid flowchart subset export from graph semantic nodes/edges, escape labels, deterministic safe generated identifiers, handle supported relation types, report loss (manual geometry/styles/routes not preserved). Implement constrained read-only text parsing for a safe supported Mermaid-like flowchart subset if feasible within scope; import never evals code, fetches renderer or generated HTML. Full arbitrary Mermaid language and diagram rendering is POST-1.0. Required import of simple graph JSON with validation and deterministic layout-to-board. Clipboard support for native payload, plain text, PNG when supported; capability detection and user gesture; denial not data loss. Read-only interactive viewing of exported native board; no misleading public link without hosting. Browser print path documented and tested for frame selection; custom PDF engine not required.

# 9. EXTENSIBILITY AND EMBEDDABLE ENGINE — REQUIRED

A genuine portfolio engine can be used independently of the bundled app. The editor package should run using ES module imports from static files; include an examples/embed/index.html that renders one standalone editable instance and one read-only instance on the same page, without app-specific global state. Include another minimal example registering a custom original shape/tool and command. Show lifecycle creation, subscription/unsubscription, document import/export and disposal. Ship a documented versioned public API with JSDoc, small examples and compatibility policy. No runtime package publishing without owner approval.

Plugin/extension system: trusted code supplied by integrator at development/runtime via explicit registration of actual JS modules owned/loaded by integrator. Define extension manifest (ID/version/compatible API version/capabilities); registries for shape definition (create/default/validate/bounds/hit/render/export/inspector props), tools, command IDs and optional graph metadata/export extension. Provide lifecycle install/remove; guard duplicate IDs, unknown versions, failure during registration, stale tool state; validate extension data with limits. Plugins use public commands and snapshots, not raw private stores. Built-in architecture symbols exercise registry so it isn't dead code. Test custom shape selection, rendering, transform, serialization, export fallback, commands, undo and cleanup. Document trust model: JS modules run with page privileges, APIs are not a security sandbox. Do not automatically execute code embedded in document, dynamically load plugin URL from import, or advertise a remote marketplace. Untrusted plugin sandbox with restricted worker/iframe capability protocol is POST-1.0 and needs threat review.

Provide stable extension namespace, deterministic fallback for missing extension shape (readonly placeholder with preserved safe data or clear import rejection), explicit migration behavior, no silent data loss. Do not promise arbitrary foreign renderer parity; document exporter hooks and supported subset. Feature capability detection for browser-specific APIs exposed in UI and API.

---

# 10. SECURITY, PRIVACY, ACCESSIBILITY AND FAILURE ENGINEERING

## 10.1 Threat model and privacy

Write docs/security.md: assets (private drawings, local files, document integrity, browser resources), entry points (imports, drag/drop, clipboard, image decode, links, extension JS, storage migration, service worker, public API), attacker capabilities and limits. No user-uploaded code execution, untrusted DOM insertion, eval/new Function, injected attributes, untrusted event handlers, raw SVG attachment, dangerous hrefs, external resources in exported SVG, surprise network requests. Use safe textContent or native input and validated structured data. Restrict URL scheme of explicit user links (https/http where appropriate, reject javascript/data and unknown); use rel=noopener/noreferrer when new tab. No auto-fetch link previews. Validate color/style values against schema rather than setting arbitrary style text. Prevent prototype pollution by own-key reads, safe Maps, allowed-field copy; no unsafe deep merge. Use hard limits for file bytes, shape count, point count, nesting depth, string size, image pixel dimensions, export resolution, queued jobs and histories based on measurement. Report exact limit and actionable alternatives. Treat imported client docs as potentially malicious. Validate worker messages and origin boundaries where relevant.

CSP: propose restrictive deployment headers (default-src/self scripts/styles/workers appropriate to implementation, object-src none, base-uri, frame-ancestors deliberate for embed). If hosting can't set headers, document what is enforced vs not; meta CSP where valid does not replace unsupported directives. Do not rely solely on CSP for input validation. No secret keys, environment tokens or personal data in repo/examples. No analytics. Add a test that editor's normal workflows produce only expected same-origin requests, including offline and export; browser/platform requests outside app report separately. Privacy statement accurate: drawings on current device unless user exports or intentionally uses another system. No claim of end-to-end encryption, secure deletion or multi-device backup; IDB accessible to same-origin JS, user/browser can clear it. Read-only mode is app interaction protection, not authorization or DRM.

## 10.2 Accessibility and keyboard architecture

Aim at WCAG 2.2 AA for applicable application UI where practical, but don't claim certification without audit. Canvas pixels aren't inherently accessible content: provide a DOM object outline with names, types, layer/parent structure and selection states; property form and commands permit keyboard manipulation, creation, text changes, connection via explicit endpoint selector, ordering, grouping, delete and undo without drawing precision. Provide accessible description/outline for read-only diagrams and graph adjacency list. Programmatic selection changes sync outline without stealing focus unexpectedly. Toolbars and menus use native semantics or appropriate ARIA pattern (roving tab index where applicable), Escape closes overlays, focus restored. Dialogs native or robust focus trap; don't trap keyboard forever; inert background semantics when modal.

- Visible focus, high contrast, non-color status cues, zoom browser accessibility, readable control sizes, text contrast, disabled states and explainable error text.
- Screen reader names and role/state for buttons, selected tool, toggle, board navigation and inspector. Use live region sparingly for semantically meaningful save/selection/error announcements; never announce every pointer event.
- Native text editing supports unicode, IME, composition, multiline, RTL where browser supports; test mixed scripts and emojis. Layout labels don't clip at larger UI text sizes; responsive controls remain usable. Interface localization architecture uses central messages/formatting where useful; English is required, do not pretend translations you don't have.
- Keyboard-only real end-to-end scenario (create rectangle, name, connect to another via accessible UI, move, group, edit, undo, export, switch boards); screen reader manual check where available. Touch coarse pointer no hover dependency. Reduced motion and forced-colors checks as applicable. Document limitations of direct canvas exploration and accessible alternatives.
- Automated accessibility checks optional dev tools plus mandatory human/manual focus and interaction checks; automated green isn't proof of full accessibility. If assistive tech unavailable, explicitly record not verified, don't certify.

## 10.3 Reliability and error handling

All user-visible async operations have success/failure/cancel states, idempotence/reentrancy and stale result guards. Central error boundary for app shell initialization and command failures without swallowing exceptions; log concise debug diagnostics locally, actionable messages not stack trace dump. If model invariant violated, fail closed, preserve last known document, allow export/recovery, report diagnostic. Never silently discard corrupt data or disable validations. No endless retries for quota or malformed file. Use optional AbortController/generation checks for loads, thumbnails, layouts, exports and external file selection. Clear pending tasks when boards change or editor disposed. Asset and worker errors don't crash unrelated UI. Graceful degradation for unsupported clipboard, worker, file handles, service worker, pressure, PWA installation.

Lifecycle stress: repeatedly mount/dispose editor, switch boards, open/close dialogs, import/replace assets, drag/cancel, undo/redo, resize viewport and switch themes. Track listeners, timers, RAF, observers, worker handles, object URLs and cache bounds. Establish no increasing unbounded resource retention under repeatable workload. Avoid reporting raw heap deltas as definitive leak proof; use available profiling and reproducible trends. Use explicit teardown. No hidden background loops while idle.

---

# 11. ENGINEERING QUALITY, TEST STRATEGY AND MEASUREMENT

## 11.1 Test layers

Tests are product requirements, not end-of-project cosmetics. Introduce tests with every module. Use Node's built-in test runner/assert for pure algorithms and transaction/state. Use browser dev-only automation (e.g. Playwright if available/authorized) for real DOM/canvas/input/storage. Pin dev dependencies, use lockfile, don't install unnecessary packages. If browser unavailable, record blocker, continue pure tests and never claim browser tests passed. Maintain deterministic fixtures and seeded randomized tests. Avoid flaky sleep-based assertions; wait for actual state/observable event. Use screenshots of actual implementation, not generated product images.

Unit:
- vector math, transform/inversion, bounds, intersection, path geometry, stroke tolerance and degenerate cases
- camera coordinate conversion/anchored zoom/fit/pinch/DPR policy
- spatial index candidate completeness vs brute-force/randomized operations
- z-order, group hierarchy, reparent, locked/hidden policies, selection
- transaction invariants, rollback, history/redo branching/compaction, undo/redo reversibility
- connector anchors and routing, bends, zero length, route determinism, obstacle case and fallback
- graph traversal, SCC/cycle, topological rank, layout deterministic and non-overlap cases
- text wrapping/serialization, style validation, command registry
- import hostile fixtures, schema versions/migrations, native serialization roundtrip and ID remap, asset reference accounting
- worker protocol and stale/canceled response policy, registry custom shape contract.

Integration:
- commit updates document/index/graph/render invalidation/save exactly once; no observer sees half-state
- drag preview cancel/commit, group/connected object change updates dependents, multi-selection transform then exact undo
- BoardRepository using real IndexedDB in browser (not just memory mock), interrupted/failing saves, transaction failure/retry, version migration, board duplication/trash/restore, recovery, quota simulation, missing asset
- multi-tab revision conflict and stale background save; no silent overwrite
- editor instance isolation, event subscription, teardown, trusted plugin registration and fallback
- import/export across all native types and asset roundtrip; unsupported version and malicious files fail without losing current doc
- actual offline after installation, update while unsaved, failed cache and version policy.

Browser E2E:
1. Cold open -> new board -> draw architecture diagram with at least 8 varied shapes and 10 mixed connections -> name/text/styles -> resize/rotate/group -> move node with bound edges -> route/label edit -> undo/redo -> save -> reload -> compare content -> export native/PNG/SVG/graph -> import native in new board -> verify consistency.
2. Board library: create/search/rename/duplicate/thumbnail/trash/restore and independent saved state.
3. Drag image, crop/undo/redo/replace, export and verify resolution; copy/cut/paste shapes with assets and groups; denied clipboard fallback.
4. Mouse/trackpad pan/zoom/fit, click/drag thresholds, marquee, snapping/align/distribute, pointer cancellation/blur/lost capture, double click text, IME composition (manual if platform automation cannot simulate faithfully).
5. Keyboard-only route from tool interactions to inspector/connect/undo/export; tabs/focus/menus/palette, active text shortcut conflicts; screen reader checks where possible.
6. Touch/pinch, transition from one to two fingers, no stuck tool, mobile drawer switching, coarse input; stylus physical pressure where hardware available (simulated event tests not proof of device behavior).
7. Technical graph path highlight, automatic layout preview/apply/cancel, undo, cyclic/disconnected graph, presentation/frame order, read-only prevents all editing paths.
8. Extension/custom shape example and multiple editors, dispose/remount; board switch while worker/export/thumbnail pending.
9. Offline shell after initial load; no external requests in normal workflow; import invalid/hostile data, storage error and missing asset user recovery; service worker update and dirty document handling.
10. Large fixture interaction: correct culling/picking and connector updates, prompt cancellation of expensive work, no data loss during input pressure.

Visual:
- deterministic screenshot fixtures (empty, dense, selected text, rotated group, bound arrows, inspector mixed state, library, command palette/menu, dark/light, mobile, presentation, errors).
- Review actual screenshots at 1366x768, 1920x1080, 768x1024, 360x800, fractional DPR where supported. Test browser text enlargement/zoom. Crop/overflow checks and no unintended overlap. Use screenshot comparisons with controlled font/platform tolerances; don't approve new baseline just to hide defect.
- Compare exported diagram against actual canvas for geometry/style, with font rasterization tolerance; test bounding box/alpha/dimensions/SVG safety.
- Manual interaction audit required for tactile feel; no screenshot can prove drag quality.

Fuzz/edge:
- seeded random valid command sequences, undo all then redo; compare canonical documents and invariants at each step; random corrupted import, invalid refs, duplicate IDs, large numeric extremes, malformed path, unsafe markup/URL, reference cycles, asset size/decode errors.
- repeated save/undo/redo/import/export and editor mount/unmount; forced exceptions; preserve valid state.
- Test near max supported counts, huge labels, empty docs, many overlapping shapes, very large spanning shape, dense connectors, negative/far coordinates, hidden nested frame, lock conflict.

## 11.2 Performance contract

Targets are proposed engineering budgets, not facts about achieved FPS. Record actual measurements and limitations. Owner reference hardware: HP EliteBook 840 G3, i5-6300U, Intel HD 520, normally 1080p Linux; do not substitute a cloud benchmark and claim this laptop passed. Measure on actual device when accessible. Otherwise report environment results separately and leave owner hardware gate unverified. Refresh rates vary; 16.67 ms is nominal 60Hz frame interval, not universal render time guarantee.

Fixtures (seeded documented generator):
- S0 idle empty / 30 objects; startup/idle.
- S1 typical real architecture diagram: 200 shapes with text, 150 connectors, groups/frames and a few raster assets; mixed visibility.
- S2 1,000 and 10,000 geometry/text/edge objects with sparse viewport visibility ~5–20%, then dense/zoom-to-fit case with most visible. Vary distribution (uniform, clustered, far-spread, long spanning connectors). State exact element counts and asset bytes.
- S3 100,000 mixed simpler elements stress: characterize limits, index build/import/render behavior, responsiveness/cancel; not a blanket smoothness promise. Never drop elements silently to pass.
- S4 heavy assets and long freehand strokes within declared limits; test load, memory, export and recovery.
Scenarios: cold/warm startup, pan, focal zoom, marquee and precise hit-test, single/group drag with attached edges, rotate/resize, batch style, layout, import, restore, autosave, presentation, export, board switching, idle and repeated mount/dispose.

Measure reproducibly:
- browser/OS/device/CPU/GPU/version, power mode, viewport/DPR/refresh, network/cache, build commit, fixture seed/size/visibility, scenario, warmup/repetitions, profiler configuration.
- Resource budgets: zero production dependencies; initial compressed production JS target <=150 KiB for essential editor path, CSS/assets tracked separately; lazy load noncritical graph/layout/export modules where justified; report total transferred compressed/uncompressed from tested host and no CDN. Consider <=250 KiB initial total compressed native shell+essential JS/CSS as stretch budget; don't simulate compression inaccurately.
- Startup: record cold/warm timings to first interactive editor and document ready, don't report page load alone. Target usable blank editor under ~1 s warm on reference device and fast cold under controlled local-network test; disclose real network conditions and adjust budget with measurements, not marketing.
- Interaction: for S1 at 60Hz target p95 frame interval <=20 ms after warmup under common pan/zoom/drag; render CPU time and input-to-next-paint approximation separately; report median/p95/p99, missed refresh intervals and long tasks. Avoid average-FPS-only claims. S2 sparse target responsive pan/zoom, record measured p95 and visible fraction; aim similar at 1k and <=33 ms p95 at 10k sparse on reference device as stretch; dense case may require label/detail LOD, report actual. Time to finish mutation/undo for common commands target <50 ms in S1 where practical; expensive tasks scheduled cooperatively or worker with responsive cancel.
- Long tasks: identify >50 ms tasks during interactive scenarios (API availability check), don't intentionally block for every pointermove. Track input-to-visual-feedback using supported instrumentation and acknowledge measurement limitations.
- Idle: after stabilization zero continuously scheduled render loop, no polling autosave or worker churn, minimal CPU; observe actual idle samples.
- Memory: record measured heap where available, canvas backing estimate and asset cache bytes. Repeat create/destroy/switch cycles and check unbounded growth; define bounded budgets for history/cache/assets and explain tradeoff. Do not claim memory numbers across unsupported browsers.
- Storage: actual IDB commit latency, bytes written per operation/board, recovery window; save coalescing under continuous editing, no stale overwrite. Large document operations progress/cancel to extent supported.
- Export: dimensions/size/time, peak memory risks, correctly reject oversized output; worker or cooperative design where justified. No corrupted assets.
- Performance reports show baseline and improvements, not only final numbers; benchmark script runnable with clear instructions and exact fixture. Use small number of controlled repeated runs, report variability. Don't use competitor comparisons without equivalent workloads; avoid cherry-picking.

Budget violations: profile and fix root cause or explicitly revise proposed budget with reason and owner-visible evidence. If required functional/responsiveness gate fails, release blocked. No silent weakening tests, reducing fixture count, disabling rendering/output, skipping loaded fonts/assets, or excluding misses to claim success. Stretch targets can be missed transparently, with documented limits. High-DPR adaptive quality can reduce detail but not correctness or export quality. "Supports 100k" only if measured definition and scenario documented.

## 11.3 Compatibility matrix and CI

Support current major Chromium and Firefox on desktop as primary; current Safari/WebKit where available as target, mobile browser scenarios (Android/iOS where accessible). Use feature detection over UA sniff; check secure-context APIs; core edit works without OffscreenCanvas/Clipboard advanced MIME/File System Access/PWA install. Document exact browser version, tested/untested matrix. Don't claim Safari/iOS or stylus support based only on desktop emulation; separately mark engine automation vs actual device. Test DPR 1, 1.25, 2 and responsive widths; prefer-reduced-motion, dark, keyboard, touch. Test static base paths including root and project subdirectory; no bare absolute URLs breaking GitHub Pages. If unsupported browser lacks essential IDB/Canvas, clear error or temporary mode and download, not blank screen.

CI required: deterministic install/dev tooling, lint/check if configured, Node tests, real browser E2E/visual smoke in permitted runners, dependency count check, static path smoke and file-size budget report, artifact logs. Use lockfiles and least permissions, no secret upload. PR build gates should fail on test errors, not auto-ignore. Include local commands equivalent to CI. Optional scheduled benchmark not hard gate on noisy runner; maintain separate controlled reference performance report. Archive actual test results/screenshots as dev artifacts without user private documents. If CI cannot be run from current environment, validate workflow syntax and record not run; no fabricated badges.

# 12. EXECUTION PROGRAM — DO THE WORK, NOT JUST THE PLAN

## 12.1 Initial inspection and operating protocol

On first turn inspect current repo, git status, existing branches/files, project instructions, current JS/Node/browser capabilities, available dev tools, environment constraints, and owner-provided assets. If repo is empty, bootstrap minimal app and tests; if not, identify existing usable code, don't bulldoze it. Ask owner for genuinely blocking choices only (e.g. license/publication/payment/credentials); use reversible documented defaults otherwise. Do not pause after plan for routine design decisions. Keep work in authorized directory, do not change user machine config or global packages unnecessarily. No destructive Git, unauthorized commit/push/release. If normal local commits are authorized, make coherent checkpoint commits; otherwise leave changes and report diff. Publishing/hosting requires explicit authorization. Run local tests and serve app without needing credentials. Never pretend to perform remote deployment.

Create at root:
- CLAUDE.md or repo instructions only if appropriate to existing project and allowed; short durable rules, not entire long report duplicated. Refer to actual spec location.
- docs/ROADMAP.md: phase breakdown, required IDs, dependency order, status, blockers.
- docs/STATUS.md: current baseline, completed with evidence, in progress, next exact tasks, failed tests, limitations and environment facts. Update after every meaningful phase/session; no vague "95% complete".
- docs/decisions/ (ADRs): rendering, coordinate/transform model, document/schema, mutation/history, spatial index, routing/layout, storage/conflict/migration, extension contract, release scope; concise alternatives and evidence.
- docs/acceptance.md: copy requirements matrix below, each row has one of NOT STARTED / IN PROGRESS / IMPLEMENTED-UNVERIFIED / VERIFIED / BLOCKED / OUT OF SCOPE. Include test path/name, manual evidence path, commit/working state and actual result. No row becomes VERIFIED on code existence alone.
- docs/design.md, docs/interaction-matrix.md, docs/security.md, docs/format.md, docs/performance.md and docs/api.md as relevant systems mature.

Avoid spending hours creating documentation instead of runnable product. For each work slice: inspect -> define invariants/acceptance -> implement smallest complete path -> test normal and failure -> inspect live UI -> fix root issues -> integrate -> update status -> next slice. Reuse canonical implementation and avoid parallel duplicate subsystems. Don't endlessly redesign or add new features while core data safety red. If time limited, depend on status file and a coherent runnable checkpoint; carry unfinished mandatory requirements explicitly.

When context becomes constrained, write accurate handoff in STATUS before continuing/restarting: goal, decisions, exact repo state, completed verified requirements, red tests/blockers, last commands, next files/operations, assumptions. Docs are the source of continuity; no huge duplicated conversational summary needed. Never assume a new session remembers unrecorded state. Use focused file reads and test output rather than dumping entire repository into context. No infinite retry loops: diagnose, try materially different remedy, record blocker if environment prevents further action.

## 12.2 Work packages and checkpoint order

These are implementation dependencies, not release alternatives.

### WP0 — Foundation and product contract
Research comparison, original design tokens, browser/dev environment, app shell, minimal static server/test scripts, schema/API drafts, CI skeleton. Initial blank canvas opened in browser; no dummy unsupported controls. Decide shape hierarchy, camera and model invariants. Evidence: actual shell screenshot dark/light and passing baseline tests; design/ADR.

### WP1 — Correct canvas kernel
Pure geometry, camera, document and transactions, basic renderer/input, create/select/move/delete rectangle/ellipse/text, history. Add spatial index after correctness, test camera/geometry with varied DPR. A working vertical slice with connected simple shapes and native initial save before deep expansion. Evidence: core unit tests and actual browser drawing interaction.

### WP2 — Professional interaction system
Tools, freehand/polyline/arrow, resize/rotate/multi-selection/group/frame/layers, text editing/IME, smart guides/alignment, connector bindings, inspector/context menus and keyboard/palette. Responsive and accessibility alternatives. Evidence: end-to-end diagram editing and state cancellation tests. Fix direct manipulation jitter and stuck states now.

### WP3 — Real local-first product
IndexedDB, save queue/crash recovery/migrations, board library/thumbnail/trash, checkpoints/diff, assets/image crop, clipboard, native file import/export, safe SVG and PNG exports, PWA offline/update and multi-tab conflict. Evidence: actual reload, failure injection, offline and two-tab tests; no pretending save is finished.

### WP4 — Technical differentiators
Original node components, object library, real templates, graph metadata/analysis, obstacle routing and waypoint edits, deterministic layouts, developer export/import subset, search/minimap/bookmarks/semantic zoom, frame presentation and print. Evidence: realistic original sample boards, layout/route fixtures and interactions, no hidden stub.

### WP5 — Engine API, extension and integration
Public Editor and repository contracts, multiple instances, read-only edit prevention, trusted extension example, static embed examples, disposal and custom shape roundtrip. Document API compatibility, tests and sample integration. Evidence: standalone examples without bundled app globals.

### WP6 — Product polish and broad QA
Full interaction matrix, browser compatibility, mobile/tablet/keyboard, accessibility review, visual comparisons, asset/security and malicious import tests, recovery/fault injection, UI error and focus fixes. Use older laptop if accessible. Profile and tune S1–S3, improve real bottlenecks, verify no regressions. Evaluate feature detection/worker alternatives. Add no distracting scope while critical tests red.

### WP7 — Release engineering and public readiness
Run clean-environment local start/tests, build static distribution (if export step needed), static subpath, offline install/update, documentation, license choice, example boards, screenshots, version/changelog, CI, reproducible benchmark report, requirement closure. Resolve critical/high defects and mandatory gates. Create local release candidate evidence and owner handoff; do not publish or tag/push unauthorized. Only say Fieldline 1.0 ready when gates actually meet criteria; otherwise say exactly which gate remains and how to verify.

## 12.3 Defect severity

P0: data loss/corruption, import execution/security breach, silent concurrent overwrite, inability to recover or launch core; stop feature expansion and fix.
P1: broken core diagram lifecycle, incorrect history/binding, stuck/laggy common interactions, inaccessible mandatory flows, export losing supported content, unrecoverable save, common browser incompatibility, release gate failing; must resolve for 1.0.
P2: limited non-critical issue/workaround, cosmetic or rare supported edge not causing corruption; document and prioritize; no P2 may make mandatory scenario fail.
P3: refinement or stretch improvement, backlogged honestly.
Do not downgrade issues purely to pass release. Maintain evidence and reproduction steps. Changes that modify document format, routing semantics, history, storage or API require regression tests and migration/compatibility consideration.

---

# 13. 1.0 REQUIREMENTS TRACEABILITY AND ACCEPTANCE MATRIX

Each ID below is REQUIRED unless marked CONDITIONAL/POST-1.0. Expand into granular issue/checklist items in repo; keep IDs stable, don't remove requirements to improve completion percentage. Every row needs evidence and owner-visible qualification where device/tool unavailable. The criteria are intentionally behavior-based, not file-count-based.

| ID | Mandatory capability | Pass evidence |
|---|---|---|
| PR-01 | Original visual identity and interface | Actual light/dark screenshots and design review; no copied distinctive UI/assets |
| PR-02 | Editor, board library, template/object library, settings/help, read-only/presentation and error states | All navigable and functional; realistic scenarios |
| PR-03 | Desktop/tablet/mobile layouts | Screenshots and functional flows at defined viewports, no hidden unusable controls |
| PR-04 | Native-only runtime | Runtime audit shows no production package or external dependency; static deploy path works |
| EN-01 | Camera, world/screen/device coordinates | Unit roundtrips and anchor invariance; live zoom/pan across DPR |
| EN-02 | Canonical document, schema, invariants | Test invalid types/references/transforms/cycles and safe migration |
| EN-03 | Atomic command system and history | Invariant, rollback, coalescing and undo/redo randomized tests |
| EN-04 | Geometry and precise selection | Rotated/nested shapes, curves, stroke/handles, marquee tested |
| EN-05 | Rendering scheduler and culling | Idle no continuous RAF, visible count/index evidence, correct export comparison |
| EN-06 | Spatial and graph indexes | Randomized query vs brute force and mutation consistency tests |
| EN-07 | Input cancellation and gesture states | Mouse/keyboard/trackpad/touch scenarios, cancel/blur/reset |
| EN-08 | Resource/lifecycle safety | Mount/dispose/switch repeated, no unbounded listener/cache/worker retention |
| ED-01 | Shape creation set | Original shapes with validation, style, transforms, save and export |
| ED-02 | Freehand/highlighter/eraser/path editing | Draw, segment erase, edit vertices, undo and render verified |
| ED-03 | Text and sticky notes | Multiline wrap, editing/focus/IME, labels, export and zoom |
| ED-04 | Image asset import/crop/replace | Valid allowed images; bad files rejected; native and visual export |
| ED-05 | Selection/transform/duplicate | Single/multi and group transforms, rotation/flip/resize consistency |
| ED-06 | Frames, groups, layer hierarchy and ordering | Nest/reparent/lock/hide/z-order, connectors and undo verified |
| ED-07 | Snapping, guides, align/distribute | Correct under different zoom, modifier, tie rules and multi-select |
| ED-08 | Style inspector and copy style | Applicable fields, mixed states, no invalid size/color changes, history |
| ED-09 | Clipboard workflows | Copy/cut/paste remap/groups/assets plus denied-permission fallback |
| ED-10 | Command palette, shortcut registry, menus | Same command invoked via all surfaces; focus/text scope and Escape |
| ED-11 | Search, bookmarks, minimap, semantic zoom | Select/fit/far nodes, navigator, keyboard alternatives and no jump |
| ED-12 | Presentation, frame navigation, read-only | Frame order and fit, exit, print, no editing bypass |
| GR-01 | Bound connectors and manual endpoints | Move/resize/rotate/ancestor, attach/detach, delete and undo |
| GR-02 | Straight/orthogonal/curved routes and labels | Obstacle fixture, deterministic routing, bounded fallback, bends |
| GR-03 | Technical node/edge metadata | Real editable components and connections, export/native roundtrip |
| GR-04 | Graph analysis | Incoming/outgoing, traversal/cycles/orphans and explicit limits |
| GR-05 | Deterministic layouts | Layered/tree/grid; disconnected/cyclic fixtures; preview/apply/undo |
| GR-06 | Safe graph JSON and Mermaid export subset | Escaped output, graph import, loss warnings, unsupported type handling |
| LB-01 | Real original templates | Independent editable instance with valid assets, no copied demo |
| LB-02 | Reusable object library | Save/insert/remap/export/import/rename/delete, persistence |
| ST-01 | Real IndexedDB durable save path | Actual transaction completion, reload roundtrip and pending state |
| ST-02 | Board library and recovery | Create/rename/duplicate/search/trash/restore and asset/thumbnail tests |
| ST-03 | Save queue/crash consistency and failure recovery | Stale saves/quota/abort/missing asset, no silent data loss |
| ST-04 | Checkpoints and revision history | Name/diff/preview/restore as new revision with referenced assets |
| ST-05 | Validated migrations and canonical format | Old fixture migrate, unsupported newer safe failure, rollback |
| ST-06 | Multi-tab conflict safety | Actual concurrent tabs/revisions, preserve divergence, no silent overwrite |
| ST-07 | Offline app shell and safe updates | First cache, offline reload, dirty update, failed install and subpath |
| EX-01 | Portable native backup/document/library and restore | Full supported data/assets exact/semantic roundtrip across boards |
| EX-02 | PNG export | Correct bounds/dimensions/transparency, selection/frame and huge rejection |
| EX-03 | SVG export and restricted import | Valid static markup, safe subset edit, malicious input rejected |
| EX-04 | Actual print/frame export workflows | Browser preview and expected file output via supported controls |
| AP-01 | Public engine API and events | Reusable standalone example, documented contract, subscribe/dispose |
| AP-02 | Trusted extension and shape registry | Custom registered shape/tool/command works and validates/roundtrips |
| AP-03 | Multi-instance and read-only isolation | Two independent editor instances; no mutation via hidden API path |
| QA-01 | Accessibility alternatives | Complete keyboard flow, outline, focus, visible states; limitations recorded |
| QA-02 | Security and privacy | Hostile imports, no executable markup/data injection, network audit and threat model |
| QA-03 | Unit/integration/browser tests | Actual command output, no required skipped/failing critical coverage |
| QA-04 | Visual and interaction audit | Actual fixtures/screenshots and manual defect fixes |
| QA-05 | Browser/viewport matrix | Exact tested versions and supported fallbacks; unverified honestly marked |
| PF-01 | Reproducible benchmarks | S0–S4 fixtures, actual counts/device/browser/results/p95 and limits |
| PF-02 | Responsive typical scene and bounded resources | S1 reference measurements, no unbounded idle/retention, identified bottlenecks |
| PF-03 | Runtime/resource budgets | Actual initial/total sizes, zero production dependencies, deviations explained |
| RL-01 | Repo/CI/reproducible install | Clean checkout commands, tests, static start/subpath, lockfile if dev deps |
| RL-02 | Documentation and example boards | README, guide, API, file format, security, architecture and learning guide |
| RL-03 | Release audit and owner readiness | No P0/P1, mandatory matrix verified or clearly blocked, actual evidence, release decision honest |

Conditional: OffscreenCanvas/worker rendering, WebGL, force layout, advanced linked component instances, File System Access API, pressure/tilt and OS file handling where capability/measurement justifies (fallback required). Required browser-based asynchronous scheduling for genuinely expensive tasks even if using cooperative fallback instead of worker. POST-1.0: true multi-device collaboration/sync/accounts/backend/marketplace, arbitrary Mermaid/SVG support beyond documented subset, untrusted plugin sandbox, commercial-grade vector boolean/pathfinder suite, arbitrary web embeds, payment or AI service. These boundaries make the native zero-production-dependency 1.0 complete in its defined category; not an excuse to skip required features.

---

# 14. RELEASE PACKAGE AND PORTFOLIO QUALITY

Deliver working source, a runnable static application, real tests, original sample boards, and docs. Include:

- README: what Fieldline solves, original product identity, screenshots/GIF if actually captured, quick start, zero-runtime-dependency explanation, genuine implemented feature list, docs links, supported browsers, data ownership/offline caveats, benchmark summary with measured environment, known limits, license status. No fake stars, logos, badge claims, users, compatibility, benchmarks or public URL.
- Getting-started guide: create board, shortcuts, connectors, layouts, search, frames/presentation, exporting and backups/recovery, touch/keyboard.
- Architecture: component diagram, data flow, state domains, command/undo and atomicity, camera/coordinate spaces, renderer/culling, input FSM, spatial/graph indexes, routing/layout algorithm decisions/complexity, storage transactions/migrations/multi-tab, API and trust boundaries. Explain tradeoffs and when not to optimize.
- Public API and extension guide with working copyable examples. Native data format/schema and migrations; sample portable document and safe graph export.
- CONTRIBUTING.md: local dev commands, coding conventions, testing/fixture guidance, how to add shape/tool/command, how to fix bugs, how to provide performance reproduction without sharing private documents. Code of conduct/security reporting contact only if owner approves details; do not invent contact or response guarantees. License chosen by owner before public distribution.
- CHANGELOG and versioning plan, compatibility/deprecation policy, static deployment instructions (including project subpath and service-worker scope), release checklist, rollback/update strategy and tested build artifact. Local release packaging must not require paid hosting. No deploy/tag/push without approval.
- Performance report with raw machine-readable results and summary, fixture generator, benchmark command, baseline and actual comparison. Visual test evidence stored as development artifacts, not shipped runtime weight. State untested hardware/browsers.
- docs/learning-guide.md for Dave: a progressive self-study program independent of AI. Explain architecture in simple English, trace specific real source files and algorithm flows, provide exercises to reproduce camera zoom math, transforms, hit-testing, state transactions/history, spatial grid, path routing, DAG layout, IDB transactions, worker messaging, accessibility, canvas redraw and profiling. Include small independent exercises and questions ("why does zoom preserve the cursor?", "why not write IDB on pointermove?", "what fails if inverse is singular?", "how do you detect conflict?"). Do not turn this guide into a giant AI-generated code dump; help owner implement and reason himself, then compare to actual design.

## 14.1 Release gates

G0 Scope: all mandatory acceptance IDs implemented, tested or explicitly blocked; any blocked mandatory gate means NOT RELEASE READY. Stretch limits documented and not marketed as achieved.
G1 Correctness: no open P0/P1; core architecture drawing lifecycle passes after clean run; no unhandled console errors in tested flows; document invariants, history, routing and transformations correct.
G2 Data: native roundtrip and actual reload, migration, corruption, multi-tab, error recovery and asset tests pass; no fake saved state or data loss.
G3 UI/interaction: real manual and automated workflows, coherent design, no unintended clipping/focus loss/stuck interactions on verified viewports; keyboard alternatives and reduced motion verified to stated degree.
G4 Security/privacy: malicious import and export/URL tests; dependency/network audit; no executable imported content. Security/privacy claims match actual model.
G5 Performance: recorded reproducible S0–S4; typical scene responsiveness target met on reference hardware or explicitly not verified and release readiness qualified; no fabricated measurements. Current environment evidence distinguished from owner's laptop. Verify budgets or record explicit justified stretch deviations. Functional failures cannot be waived by budget revision.
G6 Distribution: static serving from root and subpath, offline/update, exact run/test commands, CI config and results if actual, portable examples and public API docs, owner-approved license/branding before public release.
G7 Evidence: deliver final matrix, test outputs, screenshots, benchmark environment, remaining limitations, next exact steps. No "world-class" certification just because steps were written.

## 14.2 Final response format from Claude

When stopping at a real session boundary, give:
1. Verdict: 1.0 READY / NOT READY, exact reason, what was actually implemented (not planned).
2. Working tree/repo status; local run command, actual paths, whether anything committed/pushed/deployed (separate explicit status).
3. Requirements matrix counts plus IDs incomplete/unverified/blocked; don't use percentage alone. Link repo-local docs/acceptance.md.
4. Actual tests: commands, counts/results, skipped/failures, browser versions, manual checks, screenshots/evidence. Explicit "not run" where true.
5. Actual benchmark results with scenario, hardware, browser, visibility, p95 and observed limits; no invented data.
6. Known flaws, storage/security/accessibility limitations, design choices lacking owner direction, decisions that require approval.
7. Next ordered actions, with exact file/command where known; preserve clean resumable checkpoint if unfinished. Do not claim hidden asynchronous work will continue after execution stops.

The owner wants a genuinely strong product. Quality is not code volume, a fancy screenshot, an artificial benchmark or feature names in the README. It is a complete system with evidence. Start by inspecting the actual repository, then implement through every required work package. Keep the native web stack, protect user data, make an original interface, and continue toward the full 1.0 acceptance contract without treating a usable MVP as the finish line.
