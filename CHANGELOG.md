# Changelog

Versions follow semantic versioning for the engine API (`API_VERSION`) and the file format (`format` version), which are versioned separately. See docs/api.md and docs/format.md. The app itself has its own version, shown in Settings and in the keyboard shortcuts dialog.

## 0.2.0 (beta)

- Website: a landing page at `/`, with features, pricing, templates (one page per template, each opening straight into the editor), docs, changelog, security, about, privacy and terms pages. The editor moved to `/app`; old links to the root still open it, and boards already in the browser stay where they are.
- Sharing: view-only links that carry the board inside the link (no account, nothing uploaded, up to 100 KB of link text), and hosted links for larger boards that can be updated, set to expire or revoked. Shared boards open read-only with "Save a copy".
- Accounts, optional: a username and a password, no email. Ten single-use recovery codes at sign-up, account recovery, password change, new recovery codes, sessions with sign out, and account deletion. Local boards are never touched by signing in or out.
- Cloud boards, with an account: save a copy of a board to the cloud, invite people by username as viewers, commenters or editors, comment on shapes, browse and restore the newest 50 cloud versions, and edit together live with cursors, selections and offline edits that sync on reconnect.
- Fieldline is marked as a beta across the website and the app.
- Privacy: only anonymous daily totals (page views, editor opens, sign-ups and hosted shares created, with no cookies, IP addresses or identifiers) and redacted error reports are sent, and nothing at all under Do Not Track or Global Privacy Control.
- Updates: a new version is offered as soon as it is ready, including one that finished downloading while Fieldline was closed. Fieldline checks for one every hour and when you return to the tab, and saves your work before it reloads. Users of the previous version move over on their next visit without having to close every tab. The editor never mixes files from two versions, and a "What's new" panel appears once after each update.
- Phones: the welcome screen opens at the top, the example and templates open at a readable zoom with Fit all one tap away, and the live demo on the landing page no longer traps page scrolling.

## 0.1.0

First release candidate, called 1.0.0-rc.1 before the app had its own version number.


- Engine: camera, geometry, validated transactional document store, bounded history with coalescing, spatial grid index, obstacle-aware orthogonal routing, straight and curved connectors, transforms, structural operations, per-editor registries and trusted extensions, public API (`src/engine/index.js`).
- Editor: all shape, line, pen, highlighter, eraser, text, sticky, frame, image and connector tools; selection, marquee, resize, rotate, flip, snapping and guides, grouping, frames, ordering, lock and hide, align and distribute, copy and paste with id remapping, keyboard commands, command palette, inspector, outline, context menus, presentation mode, automatic layouts, graph insights.
- App: board library with search, trash and backup; autosave to IndexedDB with conflict-safe saves across tabs; templates; components library; version history; exports to PNG, SVG, board file, graph JSON, Mermaid and text; imports of board files, restricted SVG, Mermaid and graph JSON; offline app shell; light and dark themes; responsive layout.
- Format: version 1 (docs/format.md).
