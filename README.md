# Fieldline

A private, local-first canvas for engineers who think in diagrams. Sketch a system, turn it into a tidy architecture diagram, and keep it as a file you own. Built from scratch in plain HTML, CSS and JavaScript: no framework, no canvas library, zero runtime dependencies in the editor, no analytics. Accounts are optional and only needed for hosted share links.

![Fieldline editor showing a web service architecture](docs/evidence/editor-light-1366.png)

> Status: 1.0 release candidate, not published. The license is not chosen yet. See [docs/STATUS.md](docs/STATUS.md) for exactly what is verified and what is open.

## What it does

- **Draw**: rectangles, ellipses, diamonds, polygons, flowchart shapes, lines and polylines with editable points and curves, a pressure-aware pen, highlighter and an eraser that cuts strokes, text, sticky notes, images with crop, and frames.
- **Diagram**: connectors that stay attached when shapes move, with straight, elbow and curved routes; elbows avoid other shapes. Architecture components (service, database, cache, queue, gateway, clients, external system, storage, user, network boundary, sequence lifeline) carry metadata such as technology, tags and links.
- **Organize**: snapping and guides, align and distribute, groups, frames, layers with lock and hide, automatic layouts (layered, tree, mind map, grid) with a preview, and graph insights (cycles, isolated nodes, upstream and downstream).
- **Own your work**: autosave to this browser, a board library with search, trash and backup, version history with compare and restore, and safe handling of the same board open in two tabs. Works offline after the first visit.
- **Share out**: PNG, SVG, a complete board file, graph JSON, Mermaid flowcharts and plain-text summaries; import board files, simple SVGs, Mermaid flowcharts and graph JSON. Present frames as slides or print them.
- **Keyboard and screen reader friendly**: a command palette for everything, an outline tree of every element, and keyboard paths for creating, connecting, moving and resizing.
- **Embeddable**: the engine runs on its own with a small public API and trusted extensions for custom shapes, tools and commands.

## Run it

No build step. Any static server works.

```sh
node scripts/serve.js          # website at http://127.0.0.1:4173/, editor at http://127.0.0.1:4173/app
```

The dev server applies the same redirects, rewrites and headers as production, read from `vercel.json`. The editor is `app.html`. The website pages in `site/` are generated: edit `site/pages/*.html`, `src/app/templates.js`, `CHANGELOG.md` or the docs, then run `node scripts/build-site.js` (after changing a template, first `node scripts/build-template-previews.js`; after changing a page title or template, `node scripts/build-og-images.js` for the 1200x630 social cards). The landing page embeds the live engine; its screenshots come from the real app: `node scripts/site-screenshots.js`.

Requirements: a current Chromium, Firefox or Safari. Node.js 22+ only for the dev server and tests.

## Develop

```sh
pnpm install                                     # server packages and dev tools; the editor imports none
node --test "tests/unit/*.test.js"                          # 75 engine, format and graph tests
node --test --test-concurrency=1 "tests/browser/*.test.js"  # 36 real-browser tests (Chromium)
BROWSER=firefox node --test --test-concurrency=1 "tests/browser/*.test.js"  # same suite in Firefox
node scripts/check-deps.js                       # zero runtime dependencies in the editor, plus a secret scan
pnpm check:types                                 # type-check the server (server/, api/)
pnpm test:api                                    # API and security-gate tests against Postgres (docs/server.md)
node scripts/size-report.js                      # startup JS budget
node benchmarks/run.js                           # performance scenarios S0 to S4
```

## Performance

Measured on the reference laptop (Intel Core i5-6300U, integrated graphics) in headless Chromium: a typical 354-element architecture board pans with a render p95 under 3 ms and commits a move in about 4 ms; 10,000-element boards stay within the 33 ms frame budget; startup JavaScript is 145 KiB gzip. Full method, numbers and known limits: [docs/performance.md](docs/performance.md).

## Data and privacy

Boards live in this browser's storage for this site. Nothing is uploaded unless you create a hosted share link while signed in, and no request leaves the site while you work. Clearing site data or switching browsers starts empty, so download board files or a backup to keep copies. Details: [docs/security.md](docs/security.md).

## Documentation

- [User guide](docs/user-guide.md)
- [Architecture](docs/architecture.md) and [decision records](docs/decisions/)
- [Engine API and extensions](docs/api.md), [examples](examples/)
- [File format](docs/format.md)
- [Security and privacy](docs/security.md)
- [Interaction matrix](docs/interaction-matrix.md)
- [Performance](docs/performance.md)
- [Deploying](docs/deploy.md)
- [Server, API and database](docs/server.md)
- [Learning guide](docs/learning-guide.md): how the engine works, with exercises to rebuild each part
- [Requirements and evidence](docs/acceptance.md)
- [Contributing](CONTRIBUTING.md), [Changelog](CHANGELOG.md)

## Supported browsers

Tested automatically in Chromium 159 on Linux (desktop and simulated phone and tablet viewports). Firefox, Safari and real touch devices are expected to work through feature detection but are not verified yet; see the browser matrix in [docs/acceptance.md](docs/acceptance.md).

## License

Not chosen yet. All rights reserved until a license is added.
