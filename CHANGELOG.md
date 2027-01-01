# Changelog

Versions follow semantic versioning for the engine API (`API_VERSION`) and the file format (`format` version), which are versioned separately. See docs/api.md and docs/format.md. The app itself has its own version, shown in Settings and in the keyboard shortcuts dialog.

## 0.2.2 (beta)

- Phones and tablets: the first tap on a tool button after drawing a stroke is no longer lost, so switching to the eraser or any other tool works on the first tap. Touch taps on every button now act when the finger lifts on that button.
- Tap Draw or Shapes again while it is selected to choose a pen or shape type; press and hold still works.
- A click or tap in the first 0.7 seconds after the page loads is no longer ignored.

## 0.2.1 (beta)

- Password eye on every password field: show or hide what you typed.
- Updates now apply automatically on the next visit: a new version takes over as soon as it has downloaded, pages already open keep working on the version they started with, and the next load of the editor runs the new one. A short note offers a reload, but nothing depends on it.
- The build number is shown in Settings, in the keyboard shortcuts dialog and on the account screens, as "Version 0.2.1 (build ...)".

## 0.2.0 (beta)

Released on 2027-01-01. Sharing links and optional accounts were already live earlier the same day, in 0.1.0 (below); this release adds everything else.

- Cloud boards, with an account: save a copy of a board to the cloud, invite people by username as viewers, commenters or editors, comment on shapes, browse and restore the newest 50 cloud versions, and edit together live with cursors, selections and offline edits that sync on reconnect. Boards over 4 MB of data or 20,000 elements are refused before anything is uploaded.
- Graph intelligence: an impact view of what depends on a shape, architecture checks, an architecture text format to import and export, and a diff between two versions of a diagram that leaves the board and undo history untouched.
- Smoother panning: a board with 10,000 elements pans at one frame per 60 Hz refresh (frame interval p95 16.7 ms in headless Chromium benchmarks, down from 33 to 50 ms).
- Phones and tablets, reworked after a touch audit of 31 defects: a long press no longer breaks one-finger drawing, the tool tray shows that it scrolls and its flyouts open on screen, Undo and Redo are never covered, phone landscape and tablets get layouts that fit, new sticky notes take typing, tapping inside a shape selects it, sheets sit above the tray, the long-press menu opens clear of the finger, presentations turn with a swipe, text fields stay above the on-screen keyboard and are at least 16 px, and touch targets are 44 px. On the website, the landing demo starts with "Tap to try the editor" so swipes scroll the page, and the welcome screen, the example and the templates open at the top and at a readable zoom.
- Updates: a new version is offered as soon as it is ready, including one that finished downloading while Fieldline was closed. Fieldline checks for one every hour and when you return to the tab, and saves your work before it reloads. Users of 0.1.0 move over on their next visit without having to close every tab. The editor never mixes files from two versions, and a "What's new" panel appears once after each update. The version is shown in Settings and in the keyboard shortcuts dialog.
- Privacy: only anonymous daily totals (page views, editor opens, sign-ups and hosted shares created, with no cookies, IP addresses or identifiers) and redacted error reports are sent, and nothing at all under Do Not Track or Global Privacy Control.
- Opening the account page while signed out no longer logs an error in the browser console.

## 0.1.0

Live on 2027-01-01 before 0.2.0. The engine and editor were the first release candidate, called 1.0.0-rc.1 before the app had its own version number; the website, sharing and accounts were added before it went live.

- Website: a landing page at `/`, with features, pricing, templates (one page per template, each opening straight into the editor), docs, changelog, security, about, privacy and terms pages. The editor moved to `/app`; old links to the root still open it, and boards already in the browser stay where they are.
- Sharing: view-only links that carry the board inside the link (no account, nothing uploaded, up to 100 KB of link text), and hosted links for larger boards that can be updated, set to expire or revoked. Shared boards open read-only with "Save a copy".
- Accounts, optional: a username and a password, no email. Ten single-use recovery codes at sign-up, account recovery, password change, new recovery codes, sessions with sign out, and account deletion. Local boards are never touched by signing in or out.
- Fieldline is marked as a beta across the website and the app.
- Engine: camera, geometry, validated transactional document store, bounded history with coalescing, spatial grid index, obstacle-aware orthogonal routing, straight and curved connectors, transforms, structural operations, per-editor registries and trusted extensions, public API (`src/engine/index.js`).
- Editor: all shape, line, pen, highlighter, eraser, text, sticky, frame, image and connector tools; selection, marquee, resize, rotate, flip, snapping and guides, grouping, frames, ordering, lock and hide, align and distribute, copy and paste with id remapping, keyboard commands, command palette, inspector, outline, context menus, presentation mode, automatic layouts, graph insights.
- App: board library with search, trash and backup; autosave to IndexedDB with conflict-safe saves across tabs; templates; components library; version history; exports to PNG, SVG, board file, graph JSON, Mermaid and text; imports of board files, restricted SVG, Mermaid and graph JSON; offline app shell; light and dark themes; responsive layout.
- Format: version 1 (docs/format.md).
