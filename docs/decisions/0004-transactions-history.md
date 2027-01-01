# 0004 Transactions and history

Status: accepted, 2027-01-01

## Decision
All document changes run through `DocumentStore.transact(fn)`. The function works on a pending `Transaction` view; nothing touches the store until the whole result validates (per-element schema plus cross-element structure: parents exist and accept the child, no cycles, depth limit, bindings target existing bindable elements). Then the change set applies atomically, derived indexes update, and listeners run once. A thrown error leaves the document untouched.

History stores the committed change sets (references to immutable before/after objects). Undo commits the inverse change set through the same validation. Entries with the same coalesce key inside 800 ms merge (nudges, slider drags, typing). History is bounded by 300 entries and an estimated 64 MB.

Gesture previews (drag, resize, rotate, connector edits, drawing) are separate overlays of replacement elements; they never touch the store or history. The gesture commits once at the end.

## Consequences
A randomized test (tests/unit/store.test.js) applies 120 random operations for five seeds, undoes everything back to the initial document and redoes to the final one, comparing snapshots at every step.
