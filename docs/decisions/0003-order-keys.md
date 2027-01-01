# 0003 Document model and sibling order keys

Status: accepted, 2027-01-01

## Decision
The document is a flat map of elements with `parentId` forming a tree (root, groups, frames). Sibling order is a numeric `z` key on each element; paint order is a depth-first walk with siblings sorted by `z`, ties by id. Inserting between two keys takes the midpoint; when the gap is below 1e-6 the siblings are renumbered inside the same transaction.

## Why
Reordering, creation and deletion are ordinary element changes, so every change set has the same shape (`id -> [before, after]`) and history entries stay proportional to what changed instead of copying a 100,000-entry order array.

## Alternatives
An ordered id array per parent: simpler to reason about, but every insert or reorder snapshots the whole array for undo.
