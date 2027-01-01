# Status

Handoff between sessions. Updated 2027-01-01.

## Verdict

**Ready for beta testers; not yet 1.0.** Verified in Chromium and Firefox. Live for beta testers at https://fieldline.dawit.lol (landing page at /site/). Open gates for 1.0: no license chosen, Safari and real touch devices unverified, no session with a real screen reader. Details in docs/acceptance.md (54 of 57 requirements VERIFIED, 1 IN PROGRESS, 2 BLOCKED).

## Repository state

- GitHub: private `dawitlabs/fieldline`; `feat/v1` holds the work, PR #1 into `main` is open with CI green.
- Vercel: project `fieldline` in team `dawit` (dawit7), git-connected, production branch `main`, Standard protection (previews private, custom domain public). `fieldline.dawit.lol` is a DNS-only Cloudflare CNAME to Vercel. Live build was made from `feat/v1` at connect time; merging PR #1 rebuilds production from `main`.
- Run: `node scripts/serve.js` → http://127.0.0.1:4173/ (port 4173 approved for this project).
- Dev dependency: `playwright-core` 1.66.1 (pinned, drives the installed Chromium). Runtime dependencies: none.

## Last full verification (2027-01-01, reference laptop, Chromium 159 and Firefox 162 headless)

| Check | Command | Result |
|---|---|---|
| Runtime dependencies | `node scripts/check-deps.js` | pass, 0 dependencies |
| Unit tests | `node --test "tests/unit/*.test.js"` | 75 / 75 pass |
| Browser tests, Chromium | `node --test --test-concurrency=1 "tests/browser/*.test.js"` | 36 / 36 pass, no console errors or CSP violations asserted in every test |
| Browser tests, Firefox | `BROWSER=firefox node --test --test-concurrency=1 "tests/browser/*.test.js"` | 36 / 36 pass (WebDriver BiDi; mouse and keyboard only) |
| Sub-path hosting | `BASE_PATH=/fieldline/` journey A and offline tests | pass |
| Startup size | `node scripts/size-report.js` | 145.7 KiB gzip initial JS (budget 150) |
| Clean checkout | fresh clone, `pnpm install --frozen-lockfile --offline`, gates, journey A | pass (after a lockfile fix found by this check) |
| Benchmarks | `node benchmarks/run.js --repeat=3` | docs/performance.md, raw in benchmarks/results/ |
| CI workflow | GitHub Actions on PR #1 | pass (run 53102545271) |

## Open items, in order

1. Decide the license (MIT proposed) and whether and where to publish. Needs Dawit.
2. Push to a GitHub repository so CI runs (RL-01). Needs Dawit.
3. Beta testers: Safari on macOS and iOS, a real phone and tablet with touch and a stylus (QA-05), and at least one session with a screen reader (QA-01). These need hardware or software this machine does not have.
4. Storage scaling: save individual element records incrementally so 10,000-element boards stop pausing about 170 ms per autosave (docs/performance.md, ADR 0006).
5. Profile the slow frames after loading S4 (heavy pen strokes).

## Fixed during the build (all with tests)

Service worker reloaded the page on first install and lost edits; double-click fired on the second press, blocking "click then drag"; corner arcs looped on short connector jogs; template connectors invisible on dark boards; app shortcuts dead while a panel had focus; hollow shapes could not be labelled by double-click; the eraser missed the middle of long straight strokes; tablet document bar overlapped the action bar; minimap overlapped the touch zoom bar; long hyphenated labels broke mid-word; frozen lockfile did not match the exact dev-dependency pin; a full-storage error retried a doomed save and re-alerted on every edit; a missing image file was labelled as a decode failure; forced-colors mode hid the selected tool, the chosen options and every color swatch; selecting a connector announced only "Connector".

## Decisions waiting for Dawit

- License, publishing target and repository name; product name clearance (the brief calls "Fieldline" a working name).
- Whether 10,000-element boards are a supported editing size (then item 7 above becomes a release requirement).
