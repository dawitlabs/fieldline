# Status

Handoff between sessions. Updated 2027-01-01.

## Verdict

**Fieldline 1.0 is NOT release ready.** The product is built and verified in Chromium; three release gates stay open: no license chosen, CI has never run (no remote repository), and browsers other than Chromium are unverified. Details in docs/acceptance.md (51 of 57 requirements VERIFIED, 3 IN PROGRESS, 3 BLOCKED).

## Repository state

- Branch `feat/v1`, local only. Nothing pushed; no remote exists; nothing deployed. `main` contains only the brief.
- Run: `node scripts/serve.js` → http://127.0.0.1:4173/ (port 4173 approved for this project).
- Dev dependency: `playwright-core` 1.66.1 (pinned, drives the installed Chromium). Runtime dependencies: none.

## Last full verification (2027-01-01, reference laptop, Chromium 159 headless)

| Check | Command | Result |
|---|---|---|
| Runtime dependencies | `node scripts/check-deps.js` | pass, 0 dependencies |
| Unit tests | `node --test tests/unit/` | 75 / 75 pass |
| Browser tests | `node --test --test-concurrency=1 tests/browser/` | 29 / 29 pass, no console errors asserted in every test |
| Sub-path hosting | `BASE_PATH=/fieldline/` journey A and offline tests | pass |
| Startup size | `node scripts/size-report.js` | 145.4 KiB gzip initial JS (budget 150) |
| Clean checkout | fresh clone, `pnpm install --frozen-lockfile --offline`, gates, journey A | pass (after a lockfile fix found by this check) |
| Benchmarks | `node benchmarks/run.js --repeat=3` | docs/performance.md, raw in benchmarks/results/ |
| Firefox 162 | `firefox --headless --screenshot` | Renders the HTML and CSS shell only; the screenshot is taken before scripts run, so app behaviour in Firefox is unverified |
| CI workflow | `.github/workflows/ci.yml` | YAML parses; never run |

## Open items, in order

1. Decide the license (MIT proposed) and whether and where to publish. Needs Dawit.
2. Push to a GitHub repository so CI runs (RL-01). Needs Dawit.
3. Verify in Firefox and Safari by hand, and on a real phone and tablet with touch and a stylus (QA-05). Firefox automation needs a WebDriver BiDi setup that is not installed here.
4. Failure-injection tests for quota exceeded, aborted transactions and missing image assets (ST-03).
5. Tests for the service-worker update prompt with unsaved work and for a failed cache install (ST-07).
6. Screen-reader pass (NVDA, VoiceOver or Orca) and forced-colors mode (QA-01).
7. Storage scaling: save individual element records incrementally so 10,000-element boards stop pausing about 170 ms per autosave (docs/performance.md, ADR 0006).
8. Profile the slow frames after loading S4 (heavy pen strokes).

## Fixed during the build (all with tests)

Service worker reloaded the page on first install and lost edits; double-click fired on the second press, blocking "click then drag"; corner arcs looped on short connector jogs; template connectors invisible on dark boards; app shortcuts dead while a panel had focus; hollow shapes could not be labelled by double-click; the eraser missed the middle of long straight strokes; tablet document bar overlapped the action bar; minimap overlapped the touch zoom bar; long hyphenated labels broke mid-word; frozen lockfile did not match the exact dev-dependency pin.

## Decisions waiting for Dawit

- License, publishing target and repository name; product name clearance (the brief calls "Fieldline" a working name).
- Whether 10,000-element boards are a supported editing size (then item 7 above becomes a release requirement).
