# Changelog

Versions follow semantic versioning for the engine API (`API_VERSION`) and the file format (`format` version), which are versioned separately. See docs/api.md and docs/format.md.

## Unreleased (beta)

- Website: a landing page at `/`, with features, pricing, templates (one page per template, each opening straight into the editor), docs, changelog, security, about, privacy and terms pages. The editor moved to `/app`; old links to the root still open it, and boards already in the browser stay where they are.
- Sharing: view-only links that carry the board inside the link (no account, nothing uploaded, up to 100 KB of link text), and hosted links for larger boards that can be updated, set to expire or revoked. Shared boards open read-only with "Save a copy".
- Accounts, optional: a username and a password, no email. Ten single-use recovery codes at sign-up, account recovery, password change, new recovery codes, sessions with sign out, and account deletion. Local boards are never touched by signing in or out.
- Cloud boards, with an account: save a copy of a board to the cloud, invite people by username as viewers, commenters or editors, comment on shapes, browse and restore the newest 50 cloud versions, and edit together live with cursors, selections and offline edits that sync on reconnect.
- Fieldline is marked as a beta across the website and the app.

## 1.0.0-rc.1 (unreleased, local)

First release candidate.

- Engine: camera, geometry, validated transactional document store, bounded history with coalescing, spatial grid index, obstacle-aware orthogonal routing, straight and curved connectors, transforms, structural operations, per-editor registries and trusted extensions, public API (`src/engine/index.js`).
- Editor: all shape, line, pen, highlighter, eraser, text, sticky, frame, image and connector tools; selection, marquee, resize, rotate, flip, snapping and guides, grouping, frames, ordering, lock and hide, align and distribute, copy and paste with id remapping, keyboard commands, command palette, inspector, outline, context menus, presentation mode, automatic layouts, graph insights.
- App: board library with search, trash and backup; autosave to IndexedDB with conflict-safe saves across tabs; templates; components library; version history; exports to PNG, SVG, board file, graph JSON, Mermaid and text; imports of board files, restricted SVG, Mermaid and graph JSON; offline app shell; light and dark themes; responsive layout.
- Format: version 1 (docs/format.md).
