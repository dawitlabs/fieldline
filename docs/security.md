# Security and privacy

## What is protected

Private drawings and images on the user's device, the integrity of saved boards, and the browser itself (no code execution, no resource exhaustion from a hostile file).

## Entry points and how each is handled

| Entry point | Risk | Handling | Evidence |
|---|---|---|---|
| Native board file import | Malformed or hostile JSON, prototype pollution, huge numbers, broken references, newer formats | Parsed with `JSON.parse`, then every element is rebuilt from known keys only (`normalizeElement`), validated (`elementErrors`), and the whole document is checked for structure (`graphErrors`). All-or-nothing: one invalid element rejects the file. Newer formats are refused without rewriting. Imports always create a new board. | `tests/unit/formats.test.js` (native format, prototype keys), `tests/browser/product.test.js` (hostile imports) |
| Embedded images in files | Fake types, oversized data | Decoded from base64, type identified by magic bytes, size limited to 25 MB per image; anything else is dropped with a warning | `decodeAssetData` in `src/formats/native.js` |
| Image files (picker, drop, paste) | Decoder bombs, wrong types | Type sniffed from bytes (PNG, JPEG, WebP, GIF only), 25 MB, 16,384 px per side and 50 megapixels maximum, decoded with `createImageBitmap` before anything is stored | `prepareImage` in `src/engine/assets.js`, browser image test |
| SVG import | Scripts, entities, external references, event handlers | Own tokenizer, no DOM insertion. DOCTYPE and entity declarations rejected. Only static shapes and a few presentation attributes are read; `url()` values in styles are ignored. Everything dropped is listed to the user before import. | `tests/unit/formats.test.js` (SVG import) |
| Mermaid import | Code execution | Plain string parsing of a documented subset; nothing is evaluated or rendered by a third-party library | `parseMermaid` tests |
| Clipboard paste | Same as native import | Same normalization and validation per element; invalid elements are skipped | clipboard payload test |
| SVG export | Injection through user text | All text and attribute values are XML-escaped, invalid XML characters stripped, colors validated against a pattern; no scripts, handlers, `foreignObject` or external references are ever emitted | SVG export test |
| Links in metadata | `javascript:` and data URLs | Only `http:`, `https:` and `mailto:` are accepted; links open in a new tab with `rel="noopener noreferrer"` only on explicit click | `isSafeUrl`, metadata test |
| Extensions | Arbitrary code | Trusted by design (see ADR 0007). Documents never load or run code. | extension browser test |
| Worker messages | Malformed requests | The layout worker accepts only known layout kinds and finite numeric node data | `src/workers/layout-worker.js` |
| Service worker | Stale or mixed code, cache poisoning | Caches only the app's own files with a content-hash version; installs atomically; deletes only its own old caches; never caches user documents | `sw.js`, offline browser test |

## Hard limits

Defined in `src/engine/state/schema.js` (`LIMITS`): 200,000 elements per board, coordinates within ±10,000,000, 50,000 characters of text per element, 2,000 points per line, 20,000 points per pen stroke, 64 connector bends, nesting depth 12, 200 MB per imported file, 16,384 px per exported image side.

## Network behaviour

The editor makes no requests outside its own origin while you work: no analytics, fonts, CDNs or telemetry. The browser journey test records every request and fails on any cross-origin URL. The service worker only fetches the app's own static files.

## Content Security Policy

`index.html` carries a meta CSP (`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`, images from self, blob and data URLs). `style-src` allows inline styles because the editor positions overlays with `element.style`. Hosts that can set headers should send the same policy as a header and add `frame-ancestors` to control embedding; `scripts/serve.js` shows the full header set. A meta CSP cannot set `frame-ancestors`.

## Privacy

Boards stay in this browser's storage for this site until the user exports them. Fieldline makes no claim of encryption, secure deletion or backup; any script on the same origin can read IndexedDB, and clearing site data removes everything. Read-only mode protects against accidental edits in the app; it is not access control.

## Reporting a vulnerability

A security contact will be added when the project is published. Until then, open a private report with the repository owner.
