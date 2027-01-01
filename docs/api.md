# Engine API (version 1)

Import from `src/engine/index.js`. Everything else is internal. The engine needs `styles/engine.css` on the page and a positioned container.

```js
import { createEditor, createDocumentMeta, registerExporters } from "./src/engine/index.js";

registerExporters();
const editor = createEditor(document.getElementById("host"), {
  document: { meta: createDocumentMeta({ title: "Demo" }), elements: [] },
  readOnly: false,
});
editor.createElement("service", { x: 0, y: 0, text: "API" });
const off = editor.subscribe("change", ({ revision }) => console.log(revision));
const png = await editor.export("png", { scale: 2 });
off();
editor.dispose();
```

Working examples: `examples/embed/` (two independent editors, one read-only) and `examples/extension/` (a custom shape, tool and command).

## createEditor(container, options)

| Option | Meaning |
|---|---|
| `document` | `{meta, elements, assets}` to load; validated like an import |
| `readOnly` | Start read-only |
| `assetSource` | `{ get(id): Promise<Blob|null>, put?(id, blob, record) }` for images; defaults to memory |
| `prefs` | `grid` (`dots`, `lines`, `none`), `gridSize`, `snapToGrid`, `snapToObjects`, `wheelZooms`, `keepToolActive`, `reducedMotion` |
| `extensions` | Trusted extensions to install (see below) |
| `getInsets` | Function returning `{top, right, bottom, left}` CSS px covered by your UI, used by fit and centering |
| `theme` | Overlay colors (selection, grid, guides) |
| `defaultStyle` | Style applied to new shapes |
| `label` | Accessible name for the canvas |

## Editor

Document
- `load(doc, {camera, fit})`: atomic replacement after validation; throws and keeps the current document on failure. Clears history.
- `getSnapshot()`: detached plain copy `{meta, elements, assets}`.
- `transaction(label, (tx, env) => value, {select, coalesceKey})`: one atomic change and one undo step. Returns `{ok, value}` or `{ok: false, error}`. Inside, `tx.get(id)`, `tx.create(el)`, `tx.update(id, patch)`, `tx.replace(el)`, `tx.remove(id)`, `tx.setMeta(patch)`, `tx.newId()`.
- `createElement(type, props, {select})`, `createConnectorProps(fromId, toId, data)`.
- `dispatch(commandId, args)`: run any registered command (the same path as menus and shortcuts). Returns `{ok:false, error}` when unavailable, with the reason.
- `undo()`, `redo()`, `canUndo()`, `canRedo()`.
- `export(format, options)`: `png` → Blob, `svg` → string, `native` → string, `graph` → object, `graph-text` → string, `mermaid` → `{text, lost}`. Requires `registerExporters()` once. Never changes camera, selection or history.

Selection, tools, camera
- `getSelection()`, `setSelection(ids)`, `getSelectedElements()`.
- `setTool(id)`, `getTool()`.
- `getCamera()`, `setCamera({x, y, zoom}, {animate})`, `fit("all" | "selection" | ids | bounds)`, `zoomBy(factor)`, `centerOn(point)`, `screenToWorld(p)`, `worldToScreen(p)`.
- `query(bounds)`: ids whose bounds intersect (broad phase); `hitTest(worldPoint)`: top-most element and the part hit.

State and lifecycle
- `setReadOnly(boolean)`: blocks commands that change the document, transactions, undo, redo and editing tools. It is interaction protection, not access control.
- `subscribe(event, listener) → unsubscribe`. Events: `change` `{revision, changes, reset, source}`, `selection`, `camera`, `tool`, `history` `{canUndo, canRedo}`, `readonly`, `error` `{message}`, `notice`, `contextmenu`, `edit-text`, `resize`, `load`, `hover`, `prefs`, `command`. Listeners run after the change and all indexes are updated; a throwing listener does not affect others.
- `focus()`, `dispose()` (idempotent; releases listeners, observers, animation frames, timers, image bitmaps and DOM).

## Extensions

```js
const extension = {
  id: "acme",               // lowercase, digits, dashes
  version: "1.0.0",
  apiVersion: 1,            // must equal API_VERSION
  shapes: [{ type: "acme:badge", label: "Badge", defaults, geometry, normalizeData, validateData, bindable, editableText }],
  tools: [boxTool("acme:badge", { id: "acme:badge-tool", label: "Badge", key: "b" })],
  commands: [{ id: "acme.cycle", label: "Cycle", keys: ["Alt+S"], mutates: true, when, run }],
};
editor.installExtension(extension);
```

A shape's `geometry(el)` returns path commands in the element's local box (`fill`, `stroke`, `outline`, `extra`, `text` box); the same description drives drawing, SVG export and hit testing. Install is all-or-nothing; duplicate ids and other API versions are refused; `uninstallExtension(id)` is refused while the board has elements of its types. Extension code runs with page privileges.

## Compatibility

The API version is `API_VERSION` (1). Additive changes keep the version; breaking changes increment it and are listed in CHANGELOG.md. The file format is versioned separately (docs/format.md).
