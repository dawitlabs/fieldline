# Getting started with Fieldline

## Your boards

Fieldline opens your last board, or a new one on first visit. The mark in the top-left corner opens the board library, where you can search boards (titles and the text inside them), sort, duplicate, download, move boards to the trash and restore them. Everything is stored in this browser on this device. Download a backup from the library menu to keep copies.

## Drawing

Pick a tool from the rail on the left or press its key: V select, H hand, R rectangle, O ellipse, D diamond, C connector, A arrow, L line, P pen, M highlighter, E eraser, T text, S sticky note, F frame. Hold the shapes button for triangles, polygons and flowchart shapes. Drag to size a shape, or click for its default size. Shift keeps proportions, Alt draws from the center. Drawing tools return to Select after one use unless "Keep drawing tools active" is on in Settings.

The components button opens architecture symbols (service, database, cache, queue, gateway, clients, external system, storage, user, network boundary, sequence lifeline), flowchart shapes and wireframe parts. Click to insert or drag onto the board. Select shapes and choose "Save selection" in the My components tab to reuse them on any board.

## Text

Double-click a shape or press Enter to edit its label; double-click empty space for free text. Escape or clicking away finishes. Text, font, size, alignment and color are in the properties panel on the right.

## Connecting

Use the connector tool (C) and drag from one shape to another. Ends snap to a side when you release near one of the four side dots, and otherwise float along the outline so the line stays tidy when shapes move. Hold Alt to leave an end free. With two or more shapes selected, Alt+C connects them in order. Select a connector to switch between straight, elbow and curved routes, set arrowheads, set the relationship (request, event, replication, dependency), drag bends, or double-click it to add a label.

## Arranging

Drag to move; Shift locks the direction. Objects snap to the grid (when enabled) and to the edges and centers of neighbours; hold Ctrl/Cmd to move freely. Group with Ctrl/Cmd+G and double-click a group to work inside it. Frames (F) collect what you draw inside them and become slides in presentation mode; drag things onto a frame to put them in it. The properties panel aligns and distributes selections, sets order, locks and hides. The outline (Ctrl/Cmd+Shift+O) lists everything and lets you reorder by dragging.

## Automatic layout and graph tools

Open the command palette (Ctrl/Cmd+K) and type "layout": top to bottom, left to right, tree, mind map or grid. You get a preview first; Apply makes it one undo step. "Graph insights" lists cycles, isolated shapes and connectors that are not attached at both ends. Select a shape and use "Upstream" or "Downstream" in the properties panel to highlight what it depends on or what depends on it.

"Impact" in the properties panel (or "Impact analysis" in the palette) lists everything downstream and upstream of the selected shape, grouped by how many steps away it is; click a name to select it, or select everything downstream at once. "Check architecture" runs a checklist: unconnected shapes, cycles, connectors with a free end, duplicate names, and services using another service's database (set the database's kind to "database owned by Orders service" to declare the owner). Click a finding to select what it is about.

## Images

Drop, paste or insert PNG, JPEG, WebP or GIF images (GIFs show their first frame). Crop and replace them from the properties panel.

## Presenting

Ctrl/Cmd+Alt+P or the Present button shows each frame as a slide, top to bottom and left to right. Arrow keys move between slides; Escape returns you where you were. Editing is off while presenting.

## Exporting and backups

Export (Ctrl/Cmd+Shift+E) produces PNG (1× to 4×, with or without background), SVG, a Fieldline board file, graph JSON, a Mermaid flowchart or a text summary, for the whole board, the selection or one frame. Only the board file keeps everything; keep one as a backup. Version history (board menu) saves automatic checkpoints every 10 minutes of editing and named checkpoints on request; restoring is undoable. "Compare" in version history, or "Compare with a board file" in the palette, lists what was added, removed, moved, restyled, relabelled or reconnected, and "Show on canvas" marks each change on the board without editing it.

Architecture text is a plain-text description of nodes, containers and connections (see docs/format.md). Export it from the export dialog, edit it anywhere, and bring it back with "Import architecture text" in the palette: it opens as a new board, laid out automatically.

## Sharing

Choose Share in the board menu or the action bar. "Link with the board inside" puts a view-only copy of the board into the link itself, after the `#`, so it is never uploaded and needs no account. Images are left out, and the link works for boards up to 100 KB of link text. Anyone with the link sees the board read-only, can pan and zoom, and can choose "Save a copy" to keep it in their own library. A link keeps the board as it was when you made it; make a new link after changes.

For larger boards, a hosted link stores one board on Fieldline's server. It needs a free account, and the board is uploaded only when you press "Create hosted link". From the same dialog you can copy the link, update it to the current version of the board, or revoke it. Your account page lists every hosted link.

## Accounts

Accounts are optional; drawing, saving and exporting never need one. Sign up with a username and a password of 15 to 128 characters. There is no email address, so you get ten recovery codes once, at sign-up: download or copy them and keep them safe. If you forget your password, "Recover account" takes your username, one recovery code and a new password, and each code works once. The account page shows your sessions (sign out any of them, or everywhere else), your hosted links, lets you change your password or get new recovery codes, and deletes the account. Signing in, signing out and deleting an account never touch the boards on your device.

## Cloud boards

With an account, "Save to cloud" in the board menu uploads a copy of the board; the board on your device stays as it was. Cloud boards are listed in the library's Cloud tab, together with invitations from other people. The owner invites people by username as viewers, commenters or editors from "Members" (also in the Share dialog), and can change a role or remove someone at any time.

Commenters and editors can comment on the board or on a shape, edit their own comments and resolve them. Cloud boards keep their own version history ("Cloud version history" in the board menu): preview any of the newest 50 versions and restore one as a new version, which you can undo. The local "Version history" and "Save checkpoint" do not apply to cloud boards, and the save indicator reads "Saved to the cloud".

When the live service is reachable, everyone on a cloud board edits together: changes appear as they are made, and you see who is there with their cursors and selections. Offline, your edits stay in this browser and sync when the connection returns. Each person's undo covers only their own changes.

## Two tabs

If a board is open in two tabs, only one edits; the other follows along read-only and can take over. If something still gets out of step, Fieldline refuses to overwrite and offers to keep your version as a copy.

## Touch

One finger draws or moves; two fingers pan and zoom. Long-press for the context menu. Properties and the outline open as sheets from the bottom on small screens.
