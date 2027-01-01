# Fieldline file format

Files use the extension `.fieldline.json`. They are UTF-8 JSON. The native format is the only one that keeps everything; PNG, SVG, graph JSON and Mermaid are exports for other tools.

## Board file

```json
{
  "format": "fieldline",
  "version": 1,
  "exportedAt": "2027-01-01T09:00:00.000Z",
  "board": {
    "meta": { "schemaVersion": 1, "id": "b_x7k2...", "title": "Payments", "background": "#ffffff", "createdAt": 1767225600000, "updatedAt": 1767229200000 },
    "elements": [ ... ],
    "assets": [ { "id": "a_3f9c...", "mime": "image/png", "width": 800, "height": 600, "bytes": 51234, "name": "screen.png" } ]
  },
  "assetData": { "a_3f9c...": "data:image/png;base64,..." }
}
```

`assetData` is optional. Without it, images show as missing on another device.

## Element

Every element has the same fields. Unknown fields are rejected on import.

| Field | Type | Meaning |
|---|---|---|
| `id` | string, 1 to 64 of `A-Z a-z 0-9 _ -` | Stable identity, kept across saves and imports |
| `type` | string | A registered type (see below); unknown types import as `unknown` placeholders |
| `parentId` | string or null | Containing group or frame |
| `z` | number | Order among siblings (higher paints on top) |
| `x`, `y`, `w`, `h` | number | Unrotated box in world units (top-left, size). Connectors and groups ignore them |
| `rotation` | number | Radians in [0, 2π), about the box center |
| `flipX`, `flipY` | boolean | Mirroring about the box center |
| `locked`, `hidden` | boolean | Locked elements cannot be edited on the canvas; hidden ones are not drawn or exported |
| `name` | string ≤ 200 | Optional name shown in the outline |
| `text` | string ≤ 50,000 | Label or content |
| `style` | object | All of: `stroke`, `fill` (`#rrggbb`, `#rrggbbaa` or `transparent`), `fillStyle` (`solid` or `hatch`), `strokeWidth` (0 to 64), `strokeStyle` (`solid`, `dashed`, `dotted`), `opacity` (0 to 1), `radius`, `sketch` (boolean), `fontFamily` (`sans`, `serif`, `mono`), `fontSize` (4 to 512), `fontWeight` (400, 500, 600, 700), `fontStyle`, `textAlign`, `verticalAlign`, `lineHeight`, `textColor` |
| `meta` | object | `kind`, `tech`, `notes`, `url` (http, https or mailto), `tags` (up to 32 strings) |
| `data` | object | Type-specific, below |

## Types and their data

- Box shapes, no data: `rect`, `ellipse`, `diamond`, `triangle`, `pill`, `parallelogram`, `document`, `sticky`, `service`, `database`, `cache`, `queue`, `gateway`, `client`, `mobile`, `external`, `storage`, `actor`, `boundary`, `lifeline`, `wire-window`, `wire-button`, `wire-input`, `wire-image`.
- `polygon`: `{ "sides": 3..24 }`.
- `text`: `{ "autoWidth": boolean }`.
- `frame`: `{ "clip": boolean }`. Children with this frame as `parentId` belong to it.
- `group`: no data; bounds come from children.
- `image`: `{ "assetId": "a_...", "crop": { "x", "y", "w", "h" } }`, crop normalized to the source image.
- `path` (lines and polylines): `{ "points": [x0, y0, x1, y1, ...], "closed": boolean, "curved": boolean }`, points in the element's local box.
- `freehand`: `{ "points": [x, y, pressure, ...], "highlighter": boolean }`.
- `connector`: `{ "start": End, "end": End, "route": "straight" | "orthogonal" | "curved", "waypoints": [{x, y}], "arrowStart", "arrowEnd": "none" | "arrow" | "triangle" | "dot" | "bar" | "diamond", "labelPos": 0..1, "edgeKind": "generic" | "request" | "event" | "replication" | "dependency" }` where `End` is `{ "x", "y", "targetId": string | null, "anchor": { "nx", "ny" } | null }`. A bound end follows its target; `anchor: null` attaches to the outline facing the other end.
- `unknown`: `{ "originalType": string, "payload": string }`, an element from a type this version does not know, kept unchanged.
- Extension types use `namespace:name`.

## Rules checked on import

Finite numbers within limits, unique ids, valid parents that are containers (frames cannot be inside groups), no cycles, nesting at most 12 deep, connector ends that reference existing bindable elements. A file that breaks any rule is rejected as a whole.

## Versioning

`version` is the format version. Files from a newer version are refused without changes. Older versions upgrade step by step through `MIGRATIONS` in `src/formats/native.js`, each covered by a fixture test. Version 1 is the first release.

## Other files

- Multi-board backup: `{ "format": "fieldline-backup", "version": 1, "boards": [board...], "library": [...], "assetData": {...} }`.
- Component library: `{ "format": "fieldline-library", "version": 1, "items": [{ "name", "category", "elements", "assets" }], "assetData": {...} }`.
- Graph export: `{ "format": "fieldline-graph", "version": 1, "nodes": [{id, type, label, kind, technology?, tags?, notes?, url?, parent?}], "edges": [{id, source, target, label?, kind, direction}], "warnings": [] }`. Nodes are bindable shapes that have connections or are architecture components; connectors not attached at both ends are left out and reported.
- Mermaid export: `flowchart LR` with nodes `n1, n2, ...` and escaped labels. Positions, sizes, styles, routes, frames, drawings and images are not representable and are listed as lost.

## Architecture text (`.arch.txt`)

A small line-based format for writing or reviewing a system's structure as text: nodes with a type, label, kind and technology; containers (frames, groups, boundaries); and connections with labels and a relationship kind. It keeps structure only. Positions are computed by the layered auto layout on import, and styles, sizes, routes, drawings and images are not kept (the export dialog lists what was left out). Import creates a new board; the current board is never changed. Parser and writer: `src/formats/architecture.js`.

```text
fieldline-architecture 1
title "Web service architecture"

boundary private_network "Private network" {
  gateway api_gateway "API gateway" tech "TLS, rate limits"
  service orders "Orders service" tech "Node.js"
  database orders_db "Orders DB" kind "database owned by Orders service" tech "PostgreSQL"
  queue order_events "order-events" kind "topic"
}
client web_app "Web app" tech "Browser"

web_app -> api_gateway "HTTPS" request
api_gateway -> orders request
orders -> orders_db "SQL"
orders -> order_events "publish" event
```

Rules:

- The first line that is not blank or a comment must be exactly `fieldline-architecture 1`. Lines starting with `#` are comments. Indentation is ignored; the writer indents two spaces per level.
- Header lines, at the top level only: `title "<text>"` (the new board's title) and `direction LR` or `direction TB` (layout direction on import, default `LR`).
- Node: `<type> <id> "<label>"`, then optionally `kind "<text>"` and `tech "<text>"` in that order. `<type>` is any element type except `connector`, `path`, `freehand`, `image` and `unknown` (for example `service`, `database`, `queue`, `sticky`, `text`, `lifeline`). `kind` is written only when it differs from the type's default kind.
- Container: a node line of type `frame`, `group` or `boundary` ending in `{`, its members on the following lines, and a line holding only `}`. Containers nest up to 12 levels. Frames and groups own their members (`parentId`). A boundary is drawn around its members instead: on export an element belongs to the smallest boundary of the same parent that contains its center.
- Connection: `<id> <arrow> <id>`, then optionally `"<label>"` and a kind: `request`, `event`, `replication` or `dependency` (no kind means `generic`). Arrows: `->` (arrow at the second node), `<-` (arrow at the first), `<->` (both), `--` (none). Connections may name nodes declared further down.
- Ids: a letter or `_`, then letters, digits, `_` or `-`, at most 64 characters, unique in the file. Imported elements keep these ids, so exporting an imported board gives the same ids back. Elements created in the editor get ids made from their labels (`Orders service` becomes `orders_service`, then `orders_service_2` for a second one).
- Quoted text uses JSON string syntax: `\"`, `\\`, `\n` and `\uXXXX` escapes.
- Limits: 2 MB of text, 5,000 nodes, 20,000 connections, labels up to 5,000 characters, `kind` up to 64 and `tech` up to 200. An error names the line and the problem, and nothing is imported.
- Round trip: writing a board, reading the text back and building a board from it gives the same text again. This is tested on every built-in template (`tests/unit/architecture.test.js`).
