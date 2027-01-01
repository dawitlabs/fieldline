# Fieldline mobile and tablet QA audit, 2027-01-01

Target: the live site https://fieldline.dawit.lol (landing, website pages, editor at /app).
Tools: playwright-core 1.66.1, Chromium (`/usr/bin/chromium`) with `isMobile: true, hasTouch: true`, DPR 2 or 3, a fresh page load for every size. Firefox 162 (`channel: "moz-firefox"`) was used to cross-check the worst findings.
Sizes: phones 320x568, 360x740, 375x667, 390x844, 430x932; phone landscape 844x390; tablets 768x1024 and 1024x768.
Touch input: CDP `Input.dispatchTouchEvent` sequences (tap, double tap, long press, drag, two-finger pinch and pan) unless a finding says otherwise. Editor state was read through `/app?debug` (`window.fieldline`), never written, except where a finding says the setup used the API.

Scripts: `/tmp/claude-1000/s/245311887723/scratchpad/mobile-qa/` (site-audit.mjs, editor-core.mjs, dialogs.mjs, misc.mjs, env.mjs, landing-demo.mjs, gesture-debug.mjs, longpress-debug.mjs, edit-debug.mjs, sticky-mouse.mjs, rail.mjs, toast.mjs, firefox-check.mjs).
Screenshots: `/home/dave/dev/projects/fieldline/test-results/mobile-qa/` (578 files; names are `<area>-<step>-<WxH>.png`).

Important: the live deployment is older than the local repo. `styles/app.css`, `site/site.css`, `src/app/shared-board.js`, `src/ui/share-dialog.js` and `src/ui/account-view.js` differ. Two findings below (19, 20) are already fixed in the local source but not deployed. Every other finding was checked against the local source, which still has the cause.

## Summary

| Severity | Count |
|---|---|
| Blocker (feature unusable) | 4 |
| Major (works badly or partly) | 14 |
| Minor (cosmetic or small) | 13 |
| **Total** | **31** |

## Fix status (non-editor defects, 2027-01-01)

Fixed on the branch `worktree-agent-aa8898b498379dbca`, each with a failing browser test first (`tests/browser/mobile-site.test.js`, Chromium with `isMobile` and `hasTouch` at 320x568, 390x844 and 844x390). The editor chrome defects (1 to 10, 15 to 24, 30) belong to the editor agent and are not covered here.

| Defect | Status | Commit |
|---|---|---|
| 11 Landing demo traps scrolling | Fixed: on touch screens the demo starts behind a "Tap to try the editor" button that lets swipes scroll the page; Done gives scrolling back; the demo is at most 62 % of the viewport height | e58c5f9 |
| 12 Landing demo unreadable | Fixed: small hosts fit the core services with a minimum zoom of 0.625 (16 px labels at 10 px) | e58c5f9 |
| 13 Example and templates open zoomed out | Fixed: on screens under 600 px in either direction a board opened without a saved view shows the middle of the diagram at zoom 0.625 or more; Zoom to fit shows everything | 025f5d9 |
| 14 Welcome opens scrolled down | Fixed: focus moves to the example without scrolling | 1e27dfd |
| 25 Website tap targets | Fixed for coarse pointers: brand, breadcrumb, header links, demo buttons and docs links are 44 px tall | e58c5f9 |
| 26 Website menu stays open | Fixed: an outside tap or Escape closes it | e58c5f9 |
| 27 Demo title truncated | Fixed: the demo bar wraps its buttons below the title under 720 px | e58c5f9 |
| 28 Fixed px type | Partly fixed: website type is in rem and follows the reader's font size; the app's px scale in `styles/tokens.css` is unchanged (editor chrome) | e58c5f9 |
| 29 Permissions-Policy warning | Fixed: `interest-cohort` removed | 56639c8 |
| 31 Small links | Partly fixed: the welcome screen's "Open it" is a 44 px target on touch; account and library targets are unchanged | 1e27dfd |

## Fix log (editor scope, 2027-01-01)

Branch `worktree-agent-aff32c24772e4c4ac`, on top of release/beta-accounts at 51b080b. Regression tests: `tests/browser/mobile.test.js` (Chromium, `isMobile` and `hasTouch`, CDP touch, every size the audit lists for each finding).

| Commit | What it fixes |
|---|---|
| 09f1729 | 1, 5 (release), 6, 8, 23 |
| 52bbf7f | 5 (menu placement) |
| a8623aa | 2, 3, 4, 7, 9, 10, 15, 16, 17, 18, 22 (touch part), 24, 28 (app), 31 |
| 8bb0742 | 16 (canvas text editor); on-screen keyboard handling (visualViewport), see below |
| aabb565 | 21, 22 (Close button); its signed-out account change was undone in 5e904f8 |
| 5e904f8 | 20 (touch height), 30 (blob: URL, likely cause) |
| b39e434, bd34fd3 | tests |

Not fixed here: 11, 12, 13, 14, 25, 26, 27 (landing page, website, opening zoom and welcome scroll belong to other work), 29 (vercel.json header, shared with the website), and the signed-out 401 in 30 (needs a server change).

Keyboard: `src/ui/keyboard.js` follows `visualViewport` resize and scroll. It sets `--vv-top` and `--kb`, the app box and modal dialogs shrink to the visible area, the focused field scrolls into view, the board pans so the canvas text editor stays between the top bar and the keyboard, and the tray and bottom bars hide while the canvas text editor has the keyboard. Tested with a stubbed `visualViewport`; a real keyboard needs a device.

## Defects

### Blockers

#### 1. After any long press on the canvas, one-finger input stops working (drawing tools draw nothing, drags zoom instead)
- Severity: blocker
- Status: Fixed in 09f1729: the long press keeps the pointer captured until the finger lifts, and a pointer released over anything outside the canvas is dropped from the gesture map.
- Sizes: all phones (320, 360, 375, 390, 430) measured end to end; 844x390, 768x1024 and 1024x768 show the same stale pointer (downstream effect not isolated there because the test drag started on the rail)
- Steps: open a board, long press (hold 800 ms) on a shape or the empty canvas so the context menu appears, lift the finger (or pick a menu item), then choose Rectangle and drag on the canvas with one finger.
- Expected: a rectangle is drawn.
- Actual: nothing is created and the canvas zooms and pans. With the Select tool a one-finger drag also zooms (390x844: zoom 1 to 0.637, then 0.637 to 0.326). `editor.input.mode` stays `"pinch"` and `editor.input.pointers` keeps the long-pressed pointer id (`[3]`) forever. A second try still fails (`drawAfterContextMenu_2ndTry: created 0, mode pinch`). It only recovers when the window loses focus or the tab is hidden.
- Evidence: editor-core JSON `drawAfterLongPress` and `selectDragAfterLongPress` for every phone; event trace in gesture-debug (`pointerdown#9` with no `pointerup#9` on the editor root). Screenshot `editor-09b-after-longpress-draw-390x844.png`. Firefox cross-check (synthetic touch PointerEvents, same logic): `pointersAfter: [7]` after the pointerup lands on the menu, at 320 and 390.
- Likely cause: `src/engine/input/controller.js`. The long-press timer calls `this.cancel("long-press")` (line 192), and `cancel()` releases pointer capture (line 452). The menu then opens under the finger, so the pointerup is delivered to the menu (`pointerup#2@Rectangle` in longpress-debug), not to the editor root where the only `pointerup` listener lives (line 49). The pointer is never removed from `this.pointers`, so the next touch is treated as the second finger of a pinch (line 163).

#### 2. Undo and Redo are covered by the zoom bar on small phones
- Severity: blocker at 320, 360, 375; minor at 390; fine at 430
- Status: Fixed in a8623aa: on portrait phones the zoom bar shows the zoom level and Zoom to fit (Zoom in and out moved to the canvas long-press menu; pinch still zooms), the action bar loses its separator, and Share moves to the Board menu below 360 px.
- Steps: open any board on a phone and look at the bar above the tool tray.
- Expected: Undo and Redo are visible and tappable.
- Actual: the zoom bar (`.navbar`, left, 193 px wide) and the action bar (`.actionbar`, right) sit at the same `bottom: 72px` and overlap. Overlap: 92x52 px at 320 (Undo and Redo both covered), 52x52 at 360 (Undo covered), 37x52 at 375 (Undo covered), 22x52 at 390 (left edge of Undo covered: `elementFromPoint` at Undo's left edge returns "Zoom to fit").
- Evidence: editor-core `chrome.overlaps` and `chrome.covered`; `editor-02-empty-320x568.png` (Undo and Redo are not visible at all), `editor-02-empty-390x844.png`.
- Likely cause: `styles/app.css` lines 230 to 231 (`.actionbar` and `.navbar` both `bottom: calc(72px + var(--safe-bottom))` in the `max-width: 760px` block) with no width budget.

#### 3. The Shapes and Draw flyouts open below the screen on 360 to 430 px phones
- Severity: blocker (Ellipse, Diamond, Triangle, Polygon, Terminal, Input/output, Document and Highlighter cannot be chosen from the tray)
- Status: Fixed in a8623aa: flyouts from the tray open above it (below only when there is no room) and are clamped to the screen.
- Sizes: 360x740, 375x667, 390x844, 430x932. Works at 320x568 (flips above), 844x390 and tablets (rail).
- Steps: long press the Shapes button in the bottom tray.
- Expected: the flyout opens fully on screen, above the tray.
- Actual: it opens to the right of the button at the tray's own height and runs off the bottom. 390x844: flyout top 779, bottom 900 on an 844 px viewport; row 1 (Rectangle to Triangle) 805 to 849 is cut by 5 px and sits over the tray, row 2 (Polygon, Terminal, Input/output, Document) 851 to 895 is entirely off screen. Draw flyout at 390: 779 to 854, Highlighter not in view. Firefox shows the same (390: 791 to 888; 320: 515 to 612 because Firefox has no coarse pointer).
- Evidence: editor-core `shapesFlyout`, env `drawFlyout`; `editor-03-shapes-flyout-390x844.png`, `editor-03-shapes-flyout-360x740.png`.
- Likely cause: `src/ui/toolbar.js` `openFlyout` lines 104 to 108: it flips above only when `r.right + 8 + 160 > innerWidth` and never checks the bottom edge.

#### 4. On a 768x1024 tablet the Board menu is unreachable; tapping it fires Redo
- Severity: blocker for every Board menu item (Settings, templates, version history, checkpoint, import, download, back up, print, shortcuts, sign in); they remain reachable only through the command palette
- Status: Fixed in a8623aa: on touch screens up to 900 px wide, Export, Graph insights and Present leave the action bar (they stay in the Board menu), so the bars no longer meet.
- Sizes: 768x1024 (desktop layout starts at 761 px)
- Steps: open a board on a 768 px wide tablet, tap the menu button at the right end of the top-left bar.
- Expected: the Board menu opens.
- Actual: the action bar (375 to 758) overlaps the document bar (10 to 450) by 75 px. Components and Board menu are under action bar buttons. A real tap on the Board menu centre hits Redo (`tap Board menu at 768: Redo, menu open: false`). The dialogs script could not open any Board menu item at this size.
- Evidence: rail.mjs output; editor-core `chrome.overlaps: .docbar x .actionbar (75x52px)`; `editor-02-empty-768x1024.png`.
- Likely cause: `styles/app.css` top bars (`.docbar` line 12, `.actionbar` line 13) have no collision handling between 761 px and roughly 850 px with 44 px coarse-pointer controls.

### Major

#### 5. The long-press menu opens under the finger and, in emulation, lifting the finger activates the item under it
- Severity: major (needs device confirmation, see "Not verifiable here")
- Status: Fixed in 09f1729 (the release lands on the canvas, not the menu) and 52bbf7f (the menu opens above the finger, or on the roomier side with a scrolling height). Still worth a device check, see "Not verifiable here".
- Sizes: all phones
- Steps: long press a shape for 800 ms, lift the finger.
- Expected: the menu stays open until an item is tapped.
- Actual: on every phone the menu was already closed after release (`menuStillOpen: false`). At 430x932 the shape disappeared (`elementsDelta: -1`, the finger was over Cut or Delete). In longpress-debug the empty-canvas menu's "Rectangle" item received `pointerup` and `click` and a rectangle was inserted. On tablets and landscape, where the menu did not sit under the finger, it stayed open.
- Evidence: editor-core `afterLongPressRelease`; longpress-debug log `pointerup#2@Rectangle click:Rectangle`; `editor-09-context-menu-390x844.png`.
- Likely cause: `src/ui/overlays.js` `showMenu` places the menu's top-left corner at the touch point; `src/ui/editor-view.js` line 116 passes the raw touch coordinates.

#### 6. A new sticky note cannot be typed into on touch devices
- Severity: major (double tap on the note afterwards does work)
- Status: Fixed in 09f1729: touch pointerdown on the canvas calls preventDefault, so no compatibility mousedown steals focus from the new editor.
- Sizes: all eight sizes
- Steps: choose Sticky note, tap the canvas.
- Expected: the note is created and its text editor opens, as it does with a mouse.
- Actual: the note is created but the editor closes at once (`editing: false`, focus on `.fl-editor`). With a mouse click the same tool opens the editor (`editing: true`).
- Evidence: sticky-mouse.mjs event trace. Touch: `pointerdown, pointerup, focusin:fl-text-editor, mousedown:fl-canvas, focusin:fl-editor`. Mouse: `pointerdown, mousedown, pointerup, focusin:fl-text-editor`. Screenshot `edit-debug-sticky-390x844.png`.
- Likely cause: `src/engine/input/tools/create.js` line 81 opens the text editor in `onUp`. On touch the browser sends compatibility mouse events after `pointerup`; that `mousedown` focuses the canvas and blurs the new textarea, which commits and closes it. The Text tool opens in `onDown` (line 129) and is not affected.

#### 7. The bottom tool tray hides 7 to 9 of its 15 tools with no sign that it scrolls
- Severity: major
- Status: Fixed in a8623aa: the tray scrolls inside an inner strip that fades its cut edge and shows a chevron on each side that hides tools.
- Sizes: 320 (9 hidden: Draw, Eraser, Text, Sticky note, Frame, Insert image, Components, Outline, Properties), 360 to 390 (8 hidden), 430 (7 hidden)
- Steps: open a board on a phone and look at the tray.
- Expected: every tool is visible, or the tray shows that more tools exist.
- Actual: tray `scrollWidth` 723 against `clientWidth` 302 to 412; `overflow-x: auto`, `scrollbar-width: none`, no mask or fade, no overflow button. Properties and Outline are only in this hidden part on phones.
- Evidence: editor-core `chrome.trayInfo`; `explore-editor-390x844.png`, `editor-02-empty-320x568.png`. Horizontal swipe scrolling of the tray itself was not exercised (see "Not verifiable here"); the finding is from layout.
- Likely cause: `styles/app.css` line 232 (`.tray`), `src/ui/toolbar.js` `build(true)`.

#### 8. Tapping inside a shape you just drew does not select it
- Severity: major on touch
- Status: Fixed in 09f1729: on touch, a tap inside a closed unfilled shape selects it when nothing drawn or filled is under the finger (the long-press menu uses the same rule). The mouse rule is unchanged.
- Sizes: all eight sizes
- Steps: draw a rectangle, tap empty canvas, tap the middle of the rectangle.
- Expected: the rectangle is selected.
- Actual: nothing is selected (`tapInsideHollowShape: selected false`); only a tap within about 12 px of the 2 px border works (`tapOnBorder: selected true`). Default rectangles are unfilled, so dragging a box by its middle starts a marquee, and a long press in its middle opens the empty-canvas menu instead of the shape menu.
- Evidence: editor-core `tapInsideHollowShape`, `tapOnBorder`; first core run, where the long press in the middle of shape B showed "Paste here, Select all, ...".
- Likely cause: `src/engine/editor.js` line 733: `fillHitsEmpty` is true only for already selected elements and images.

#### 9. Properties, Outline and Components sheets cover the tray and the selected element
- Severity: major
- Status: Fixed in a8623aa: sheets sit above the tray (max 48 % of the height), only one is open at a time on phones, and opening one or changing the selection pans the board so the selection stays between the top bar and the sheet.
- Sizes: all phones
- Steps: select a shape, open Properties from the tray.
- Expected: the sheet leaves the selection visible and the tray usable, or offers a compact height.
- Actual: the sheet is up to 62dvh (390x844: top 315, bottom 838) with `z-index: 40`, above the tray (`coversTray: true`). The selected shape at y 483 is under it, so colour and width changes cannot be seen. With Outline open, tapping the Components button hits the Outline panel (`trayButtonUnderOpenSheet: topEl "panel outline"`); a sheet must be closed before another tool or panel can be used.
- Evidence: editor-core `inspectorWithSelection`, `shapeVisibleAboveSheet`, `trayButtonUnderOpenSheet`; `editor-11-inspector-390x844.png`, `editor-12-outline-390x844.png`.
- Likely cause: `styles/app.css` lines 235 to 238.

#### 10. Phone landscape (844x390) gets the desktop layout, which does not fit
- Severity: major
- Status: Fixed in a8623aa: screens under 500 px tall use the tray (all 15 tools fit at 844 px), with the zoom controls standing on the right edge and panels opening at the sides.
- Sizes: 844x390
- Steps: load the editor in landscape.
- Expected: a layout made for a 390 px tall screen.
- Actual: the breakpoint is width only (760 px), so the rail, top bars, minimap and Properties panel all show. Rail buttons are squashed to 22 px tall (`Select 22, Hand 22, ...`); Sticky note, Frame, Insert image and Components are cut off inside the rail (rail `scrollHeight` 345, `clientHeight` 248) with no affordance. The Properties panel is open by default (268x286). The minimap (200x124) takes a third of the height. Outline and Components panels are 180 px tall; the Components list viewport is 85 px.
- Evidence: rail.mjs output, editor-core-land log (`components.bodyClientH: 85`), `editor-02-empty-844x390.png`.
- Likely cause: `styles/app.css` line 226 (`max-width: 760px` only), `.rail` line 30 (column flex without `flex-shrink: 0` on buttons), panel `max-height: calc(100% - 210px ...)` lines 54 to 55.

#### 11. The landing page's live demo traps vertical scrolling (fixed in e58c5f9)
- Severity: major
- Status: Fixed in e58c5f9 (website work, see "Fix status" above).
- Sizes: all phones; at 844x390 the demo is 97 % of the viewport height
- Steps: on the landing page, start a vertical swipe on the demo canvas.
- Expected: the page scrolls (only two fingers, or a press on a shape, should drive the demo).
- Actual: the page does not move (0 px). The same swipe on text scrolled 219 px (320) and 323 px (390), so the method works. The demo is 380 px tall: 67 % of a 320x568 screen, 45 % at 390x844, 97 % at 844x390.
- Evidence: landing-demo.mjs (`calibrationPageScrolled` against `swipeInsideDemo.pageScrolled`), method: dispatchTouchEvent drag; `landing-demo-320x568.png`.
- Likely cause: `styles/engine.css` line 2 (`.fl-editor { touch-action: none }`) applied to the embedded demo; `site/main.js` stops only wheel events (lines 51 to 58). `site/site.css` `.demo-host` height 380 px at max-width 720.

#### 12. The landing demo diagram is unreadable on phones (fixed in e58c5f9)
- Severity: major
- Status: Fixed in e58c5f9 (website work, see "Fix status" above).
- Sizes: 320 (zoom 0.226), 390 (0.331), 844x390 (0.477)
- Steps: open the landing page on a phone and scroll to the demo.
- Expected: the narrow-screen view of the core services is legible (the code intends this).
- Actual: labels render about 3 to 5 px tall; the diagram fills the middle third of the demo.
- Evidence: `landing-demo-320x568.png`, landing-demo.mjs `camBefore`.
- Likely cause: `site/main.js` lines 31 to 35 (`fit(ids, { maxZoom: 1 })` with the default 64 px padding on a 278 px wide host).

#### 13. The example board and templates open zoomed far out on phones (fixed in 025f5d9)
- Severity: major
- Status: Fixed in 025f5d9: on screens under 600 px in either direction a board opened without a saved view shows the middle of the diagram at zoom 0.625 or more. Note from the editor work: `insets()` in src/ui/editor-view.js still treated phone landscape as desktop (left 64 for a hidden rail, bottom 56 against a 62 px tray).
- Sizes: phones (measured at 390x844)
- Steps: first visit, choose "Explore an example"; or open a template page and tap "Open in Fieldline".
- Expected: readable content, or a start on the central part.
- Actual: the example opens at 20 % and every label is drawn as a grey placeholder bar; the sequence template opens at 33 % with labels about 5 px tall.
- Evidence: `env-dark-editor-390x844.png`, `dlg-palette-390x844.png` (zoom label 20 %), `site-template-cta-result-390x844.png`.
- Likely cause: the initial fit-all on board open with the mobile insets (`src/ui/editor-view.js` `insets()`, bottom 120), plus the label level of detail in `src/engine/render`.

#### 14. The first-visit welcome screen opens scrolled down, hiding the headline and "Start drawing" (fixed in 1e27dfd)
- Severity: major
- Status: Fixed in 1e27dfd (website work, see "Fix status" above).
- Sizes: all phones and 844x390 (fine on tablets)
- Steps: open /app in a fresh browser.
- Expected: the screen starts at the top.
- Actual: `scrollTop` is 625 (320), 503 (360), 595 (375), 437 (390), 290 (430), 248 (844x390). The h1 is above the viewport (top -333 at 390) and the first card "Start drawing" is partly or fully above it (320: card 1 at -306 to -61).
- Evidence: editor-core `welcome`; `explore-welcome-390x844.png`, `editor-01-welcome-320x568.png`.
- Likely cause: `src/ui/welcome-view.js` line 83, `example.button.focus()` without `{ preventScroll: true }`.

#### 15. Export dialog at 320 px: overlapping format labels and an unreachable 4x scale
- Severity: major
- Status: Fixed in a8623aa: segmented controls wrap onto extra rows with drawn dividers and never wrap a label inside a button.
- Sizes: 320x568 (labels wrap but fit at 360 and up)
- Steps: Board menu, Export image or graph.
- Expected: all formats and scales are readable and tappable.
- Actual: "Mermaid" and "Text" overprint each other, "Board file" and "Graph JSON" wrap inside 38 px tall buttons, and the Scale control's "4x" button (279 to 317) sits past the dialog's right edge (304) inside `overflow: hidden`, so it cannot be tapped.
- Evidence: `dlg-export-PNG-320x568.png`; dialogs JSON `export.overflowX: ["button. 279-317"]`.
- Likely cause: `styles/base.css` line 95 (`.seg` inline-flex with `overflow: hidden`), `src/ui/dialogs.js` format and scale `seg(...)` calls.

#### 16. Text inputs below 16 px (iOS zooms the page when they get focus)
- Severity: major (risk; the zoom itself needs iOS Safari)
- Status: Fixed in a8623aa (every input, select and textarea is at least 16 px on touch screens) and 8bb0742 (the canvas text editor lays out at 16 px or more and is scaled down to the element size). The iOS zoom itself needs a real iPhone.
- Sizes: all
- Measured font sizes: board title 13 px, library search 13 px, sort select 13 px, export "What to export" select 13 px, checkpoint name 13 px, command palette 15 px, sign-up, sign-in and recover inputs 15 px. The in-canvas text editor is 20 px scaled by a CSS transform (at 50 % zoom it renders at 10 px).
- Evidence: dialogs JSON `inputs`, misc JSON `inputs`, env `editorInputFonts`, `textEditorFontAtZoom50`.
- Likely cause: `styles/tokens.css` lines 45 to 49 (`--text-m: 13px`, `--text-l: 15px`) used for inputs in `styles/base.css` and `styles/app.css`.

#### 17. Toasts cover the tool tray; error toasts stay until dismissed
- Severity: major
- Status: Fixed in a8623aa: toasts sit above the tray and the bottom bars. Danger toasts still stay until dismissed, by design, but no longer block anything.
- Sizes: phones (measured at 320 and 390)
- Steps: tap the save indicator (or trigger any toast).
- Expected: toasts appear above the tray.
- Actual: 320: toast 496 to 552 over tray 506 to 560; 390: toast 772 to 828 over tray 782 to 836. Danger toasts use `timeout: 0`, so the tray stays blocked until the user dismisses them.
- Evidence: toast.mjs; `toast-390x844.png`.
- Likely cause: `styles/app.css` line 66 (`.toasts { bottom: calc(16px + var(--safe-bottom)) }`), `src/ui/overlays.js` `toast()`.

#### 18. Touch targets below 24 px in panels and dialogs
- Severity: major (below the WCAG 2.5.8 minimum of 24 px, far below 44 px)
- Status: Fixed in a8623aa: on touch, swatches are 44 px targets around a 30 px colour, Outline rows, Hide and Lock are 44 px (and always visible, since touch has no hover), checkbox rows are 44 px tall with 20 px boxes, segmented buttons and menu rows are 44 px.
- Sizes: all
- Measured: Properties colour swatches 22x22, custom colour 20x20; Outline Hide and Lock 24x24 on 28 px rows; Settings checkboxes 13 to 16 px; Export checkbox 13x16; share link field 16 px tall (see 20); rail buttons 22 px tall in landscape (see 10).
- Evidence: editor-core `inspectorWithSelection.smallExamples`, `outline.buttons`; dialogs `settings.small`.
- Likely cause: `.swatch` and outline row styles in `styles/app.css`; native checkboxes without enlarged hit areas.

### Minor

#### 19. Shared viewer (#/v/) shows the editing chrome on the live site
- Severity: minor (fixed in local source, not deployed)
- Status: Already fixed in local source before this work (not re-tested at phone sizes by the mobile suite).
- Sizes: all
- Steps: create an instant link from the Share dialog, open it in a fresh browser.
- Actual: the drawing tray (disabled tools), Undo, Redo and Share are visible; at 320 the zoom bar overlap from finding 2 also applies. The banner has no dismiss.
- Evidence: misc JSON `viewer`; `misc-viewer-390x844.png`. Local `src/app/shared-board.js:50` sets `data-shared` and `styles/app.css:340` hides the chrome; the live files lack both.

#### 20. Share dialog link field collapses to 16 px tall on phones
- Severity: minor (fixed in local source, not deployed)
- Status: Already fixed in local source before this work; 5e904f8 makes the field 44 px on touch phones.
- Sizes: 320 to 430
- Actual: after "Create link" the URL input is 16 px tall with 12 px text.
- Evidence: dialogs JSON `shareLink.link.h: 16`; `dlg-share-created-320x568.png`. Local `styles/app.css:348` adds `height: 40px`; live lacks it.

#### 21. Presentation mode has no swipe navigation
- Severity: minor (Previous, Next and Exit buttons work)
- Status: Fixed in aabb565: a one-finger horizontal swipe of more than 50 px turns the slide; a second finger or a vertical move does not.
- Sizes: all
- Steps: Board menu, Present frames, swipe right to left.
- Actual: the slide stays at "1 / 2" and the camera does not move; the Next button goes to "2 / 2"; Exit returns to edit mode.
- Evidence: dialogs JSON `presentSwipe`, `presentNextButton`, `presentExit`; `dlg-present-390x844.png`. File: `src/ui/presentation.js` (keyboard only).

#### 22. Command palette has no close button and shows keyboard hints on touch
- Severity: minor
- Status: Fixed in aabb565 (Close button in the palette) and a8623aa (key hints hidden and rows 44 px on touch).
- Sizes: all
- Actual: no header close button (only a backdrop tap or a hardware Escape closes it); rows show "Ctrl+Shift+E" style hints; rows are 36 px tall.
- Evidence: dialogs JSON `palette.closeBtn: false`, `itemH: 36`; `dlg-palette-390x844.png`. File: `src/ui/palette.js`, `styles/app.css` lines 140 to 150.

#### 23. Resize and rotate handles are small for fingers
- Severity: minor (they work)
- Status: Fixed in 09f1729: touch handles hit within 22 px (a 44 px target) outside the selection, 16 px inside it so small shapes can still be dragged by the middle.
- Sizes: all
- Actual: handles are drawn 8 px; the touch hit radius is 16 px (32 px target). A drag starting 10 px diagonally off the corner still resized (`resizeSE_offBy10px: dw 49`). Rotation by the top handle worked (0.82 rad).
- Evidence: editor-core `resizeSE`, `resizeSE_offBy10px`, `rotate`. File: `src/engine/render/overlay.js` lines 7 and 106.

#### 24. Tablets open with the Properties panel and minimap showing
- Severity: minor
- Status: Fixed in a8623aa: touch screens start with Properties and the minimap closed; the buttons still open them.
- Sizes: 768x1024, 1024x768 (and 844x390, see 10)
- Actual: the first board opens with an empty-selection Properties panel (268 px wide) and a 200x124 minimap.
- Evidence: rail.mjs `inspectorOpen: true`; `editor-02-empty-768x1024.png`.

#### 25. Website tap targets under 44 px (fixed in e58c5f9)
- Severity: minor
- Status: Fixed in e58c5f9 (website work, see "Fix status" above).
- Sizes: all (nav links only at 1024x768)
- Measured: header brand link 167x29, footer brand 100x26, template breadcrumb "Templates" 70x18 (below 24), demo Undo, Fit, Reset buttons 34 px tall, docs sidebar links 42 px tall, desktop nav links at 1024x768 24 px tall (a touch tablet), "Open Fieldline" 122x34 at 1024x768.
- Evidence: site-audit JSON `targetsNonInline`.

#### 26. Website menu does not close on an outside tap (fixed in e58c5f9)
- Severity: minor
- Status: Fixed in e58c5f9 (website work, see "Fix status" above).
- Sizes: every size that shows the menu (320 to 768, and 844x390)
- Actual: after opening the hamburger menu, a tap outside leaves it open (`menuClosesOnOutsideTap: false`). Opening, layout (280 px panel, 44 px links) and links are fine.
- Evidence: site-audit JSON; `site-menu-390x844.png`. File: `details.top-menu` in the site pages.

#### 27. Landing demo title truncated on phones (fixed in e58c5f9)
- Severity: minor
- Status: Fixed in e58c5f9 (website work, see "Fix status" above).
- Sizes: 320 to 430
- Actual: "Web service architecture" shows as "Web ser..." (70 px of 173 px).
- Evidence: site-audit `clipped`; `landing-demo-320x568.png`. File: `site/site.css` `.demo-title`.

#### 28. App type is fixed px and ignores the user's font size (fixed in e58c5f9 and a8623aa)
- Severity: minor
- Status: Fixed. Website type is rem in e58c5f9; the app's type tokens are rem and the root keeps the browser font size in a8623aa.
- Sizes: all
- Actual: setting the root font size to 125 % changed nothing on /features or in the app (13 px stays 13 px). The whole type scale is px (`--text-xs: 11px` to `--text-xl: 20px`); the Beta tag is 11 px; docs code blocks are 11.44 px.
- Evidence: env `fontScale`, `appTinyText`; site-audit `smallText`. File: `styles/tokens.css` lines 45 to 49.

#### 29. Console warning on every website and app page (fixed in 56639c8)
- Severity: minor
- Status: Fixed in 56639c8: `interest-cohort` removed from the Permissions-Policy header in vercel.json.
- Sizes: all
- Actual: `Error with Permissions-Policy header: Unrecognized feature: 'interest-cohort'.` on all 168 page loads.
- File: `vercel.json` Permissions-Policy header.

#### 30. Console errors in the account and library flows
- Severity: minor
- Status: Partly fixed. The `blob:` error: 5e904f8 fixes the likely cause (the library revoked the previous thumbnail URLs before the awaits that replace their cards, so a lazy image still on the page could load a revoked URL); it was never reproduced on demand, so no failing test proves it. The signed-out `GET /api/auth/session 401` is not fixed: aabb565 skipped the request when the device had no account name, but a signed-in cookie can exist without that name (the stubbed account tests do exactly this), so 5e904f8 restored the request. Removing the console line needs the server to answer "no session" with a 2xx, which is outside the editor.
- Sizes: all
- Actual: opening `#/account` while signed out logs `GET /api/auth/session 401` as a console error before redirecting to sign-in. Once per library, trash and template flow a `blob:` URL fails with `net::ERR_FILE_NOT_FOUND` (a revoked object URL; the exact step was not isolated, a shorter repeat did not reproduce it).
- Evidence: misc JSON `errors` for every size.

#### 31. Small text links and controls on the welcome, account and library screens (fixed in 1e27dfd and a8623aa)
- Severity: minor
- Status: Fixed. 1e27dfd makes the welcome "Open it" a 44 px target; a8623aa makes account inputs, buttons and text links, library tabs, the board card menu, the save indicator and presentation buttons 44 px on touch.
- Sizes: all
- Measured: welcome "Open it" 41x17; account links "Sign in" 38x17, "Use a recovery code" 113x17, "Create a free account" 120x17; account inputs and submit buttons 40 px tall; library tabs 36 px tall; board card menu button 40x40; save indicator 25x40; presentation Exit 63x40.
- Evidence: editor-core `welcome.openLink`, misc JSON `small`.

## What works (keep it working)

- Website: no horizontal overflow on any of the 21 pages at any of the 8 sizes (`scrollWidth == innerWidth`, 168 loads); no broken or oversized images; wide tables and code blocks scroll inside their own containers; Beta tag visible everywhere; hamburger menu opens with 44 px links; template "Open in Fieldline" opens the right template; demo Fit, Undo and Reset work; dragging a demo service with a finger moves it; pinch in the demo zooms.
- Editor creation by touch: rectangle, connector (bound to both shapes), arrow, line, pen, eraser (erases and splits strokes), text (opens editor, typing commits), frame, image upload through the file chooser (64x48 image inserted), component insert by tap.
- Selection and editing: tap on a border selects; drag moves; resize handles; rotate handle; double tap opens the label editor on plain, preselected and rotated shapes; marquee selects several elements and dragging one moves them all; Undo and Redo (where reachable).
- Context menu items work when the menu stays open: Duplicate, Delete, Copy, Paste here.
- Navigation: two-finger pinch zooms by the exact finger ratio (80 to 220 px gives 2.75x) and two-finger pan works; Zoom to fit, Zoom in and the Hand tool work; the minimap is hidden on portrait phones.
- Dialogs fit on every size with a reachable 44x44 close button and scrolling bodies: Settings, templates, Export (downloads PNG and Mermaid), Version history, Save checkpoint, Graph insights, Keyboard shortcuts, Share (instant link created; signed-out hosted prompt shows Create account, Sign in, Continue without an account). Board menu scrolls on short screens. Print renders the print view and calls `window.print`.
- Library: grid, search ("1 board found"), sort select, card menu, Move to trash, Trash tab, Templates button and creating a board from it.
- Shared viewer opens read-only in a fresh browser and pinch zoom works there.
- Offline: after the first visit the service worker controls the page; with the network off the library reloads with all boards and a board opens; "/" offline redirects to the app by design (`sw.js` line 54).
- Dark mode (light and dark canvas and chrome), reduced motion (camera moves jump, dialog animation 1 ms, smooth scroll off).
- No page errors in any editor or dialog flow.

## Not verifiable here

- **Virtual keyboard over the text editor.** Headless Chromium has no on-screen keyboard and `visualViewport` cannot be shrunk. Source check: nothing in `src/`, `site/` or `styles/` uses `visualViewport`, and the text editor opens with `focus({ preventScroll: true })` in canvas coordinates (`src/engine/text-editor.js`). Risk: a label in the lower half of the screen will be hidden under the keyboard on iOS and many Android browsers.
- **iOS Safari behaviour.** There is no WebKit here. The zoom on focusing inputs below 16 px (finding 16), safe-area insets on notched phones (`env(safe-area-inset-*)` is 0 in emulation, so content under the notch or home bar was not checked), and iOS long-press callouts were not checked.
- **Real long-press semantics.** In emulation Chrome fired no native `contextmenu` for a held touch and produced a `click` on release. On a real Android device a long press normally suppresses the click, so the item activation in finding 5 needs a device check. Finding 1 does not depend on the click: the `pointerup` goes to the menu either way.
- **Swipe scrolling of the tool tray, menus and sheets.** Synthesized scroll gestures are unreliable in headless Chromium. Scrollability was judged from layout (`overflow`, `scrollHeight` against `clientHeight`).
- **Firefox on touch.** Firefox cannot emulate `pointer: coarse` or CDP touch, so it used 36 px controls. It was used for the flyout position and, with synthetic PointerEvents, the long-press pointer logic only.
- **Hosted share links and account sign-up or sign-in.** Both write to the production server (accounts, uploads). They were not submitted; only layout and empty-form validation were checked.
- **Clipboard** (Copy buttons need permissions), the **native print dialog** (`window.print` was stubbed), PWA install, Android text scaling, and frame-rate or feel on real hardware.
