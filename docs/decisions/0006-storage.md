# 0006 Storage, autosave and multiple tabs

Status: accepted, 2027-01-01

## Decision
IndexedDB database `fieldline` (version 1) with stores `boards`, `docs`, `revisions`, `assets`, `library` and `prefs`. Each save writes the board record and the full validated document snapshot in one readwrite transaction and resolves only on `complete`. Images are content-addressed (`a_` + SHA-256 prefix) blobs stored once.

The save queue debounces 400 ms with a 2 s maximum wait, runs one save at a time, and reports "saved" only for the revision whose transaction completed.

Every board record carries `saveSeq`. A save states the sequence it was based on; if the stored value differs, the save is refused with a conflict instead of overwriting. Web Locks give one tab the editing lock per board (others open read-only and can ask to take over); BroadcastChannel announces saves so read-only tabs refresh. Neither channel is trusted for correctness: the `saveSeq` check is the backstop.

## Alternatives
A write-ahead log of operations: smaller writes, but more failure modes. An S1 autosave measured 18 ms median; a 10,000-element board takes about 170 ms per save, which shows as a short pause during continuous editing (docs/performance.md). Per-element records written incrementally are the planned remedy.

## Consequences
The worst-case unsaved window is about 2 seconds of continuous editing. A browser crash during a save keeps the previous snapshot because the transaction is atomic.
