# Contributing to Fieldline

## Setup

Requirements: Node.js 22 or newer, pnpm, and a Chromium-based browser for browser tests.

```sh
pnpm install            # dev-only: playwright-core, used to drive your installed Chromium
node scripts/serve.js   # http://127.0.0.1:4173/
```

There is no build step. Edit files and reload.

## Checks

```sh
node --test "tests/unit/*.test.js"                          # pure engine, formats, graph (fast)
node --test --test-concurrency=1 "tests/browser/*.test.js"  # real Chromium: journeys, storage, offline, engine API
node scripts/check-deps.js                       # zero runtime dependencies in the editor, relative imports only, secret scan
node scripts/size-report.js                      # startup JavaScript budget (150 KiB gzip)
node benchmarks/run.js S1                        # performance scenario (see docs/performance.md)
```

Set `CHROMIUM_PATH` if Chromium is not at `/usr/bin/chromium`. After changing shipped files, run `node scripts/build-sw-manifest.js` (it rewrites `sw-manifest.js` and the BUILD line in `sw.js`).

## Rules

- Runtime code is HTML, CSS and vanilla JavaScript modules. No runtime packages, frameworks, TypeScript or CDNs. Dev tools must be pinned and disclosed in package.json.
- Every document change goes through a transaction (`editor.transaction` or a command). Never mutate elements; they are frozen.
- Comments explain why, not what. No commented-out code or TODO markers; open an issue instead.
- New behaviour needs a test: unit tests for pure code, a browser test for anything involving the DOM, storage or input.
- Changes to the file format, history, storage or public API need a migration or compatibility note and a CHANGELOG entry.

## Adding a shape

Add a definition to `src/engine/entities/builtins.js` (or ship it as an extension, see `examples/extension/`). Provide `defaults()`, `geometry(el)` returning path commands in the element's local box, and `normalizeData`/`validateData` if it has data. Geometry drives drawing, SVG export and hit testing at once. Add a tool in `src/engine/input/tools/index.js` and an icon in `index.html` if it belongs in the UI.

## Adding a command

Register it in `src/engine/builtin-commands.js` (engine) or `src/app/app-commands.js` (app). Give it an id, label, category, optional keys, `mutates: true` if it changes the document, and `when()` returning `true` or the reason it is unavailable. It then appears in the palette and shortcut reference automatically.

## Reporting performance problems

Do not attach private boards. Reproduce with a generated fixture (`benchmarks/fixtures.js`), or describe the element counts and types, and include the output of `node benchmarks/run.js` plus your browser and hardware.

## License

Fieldline is [MIT licensed](LICENSE). Contributions are accepted under the same license.
