# 0009 Application UI structure

Status: accepted, 2027-01-01

The app shell is plain DOM built by small modules (`src/ui/*`) with one helper (`h()`) that creates elements and inserts text as text nodes. There is no virtual DOM or reactivity layer: panels subscribe to editor events and re-render their own subtree, deferring while a field inside them has focus so typing is never interrupted. Every action goes through the editor's command registry, so the toolbar, menus, shortcuts, palette and API behave the same. Dialogs use native `<dialog>` for focus trapping and inert backgrounds.

Code that is not needed to draw (dialogs, exporters, importers, templates, the library screen, palette, presentation, components panel) loads on first use and is prefetched when the browser is idle, keeping startup JavaScript under the 150 KiB gzip budget.
