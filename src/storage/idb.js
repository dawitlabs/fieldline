export const DB_NAME = "fieldline";
export const DB_VERSION = 1;

/**
 * Store layout (version 1). See docs/decisions/0006-storage.md.
 *   boards     {id, title, createdAt, updatedAt, deletedAt, saveSeq, revision, elementCount, searchText, thumbnail}
 *   docs       {id, saveSeq, meta, elements, assets}        full validated snapshot of one board
 *   revisions  {key (auto), boardId, name, auto, createdAt, doc}
 *   assets     {id, mime, width, height, bytes, name, blob}
 *   library    {id, name, category, tags, createdAt, updatedAt, elements, assets, thumbnail}
 *   prefs      {key, value}
 */
const MIGRATIONS = [
  (db) => {
    const boards = db.createObjectStore("boards", { keyPath: "id" });
    boards.createIndex("updatedAt", "updatedAt");
    db.createObjectStore("docs", { keyPath: "id" });
    const revisions = db.createObjectStore("revisions", { keyPath: "key", autoIncrement: true });
    revisions.createIndex("boardId", "boardId");
    db.createObjectStore("assets", { keyPath: "id" });
    db.createObjectStore("library", { keyPath: "id" });
    db.createObjectStore("prefs", { keyPath: "key" });
  },
];

export function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Resolves when the transaction commits (oncomplete), not when its requests succeed. */
export function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
  });
}

/**
 * Opens the database, running stepwise migrations. Rejects with a descriptive error when storage
 * is unavailable (private mode restrictions, disabled storage, blocked upgrade).
 * @param {{onVersionChange?: () => void, name?: string}} [opts]
 */
export function openDatabase({ onVersionChange, name = DB_NAME } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser"));
      return;
    }
    let req;
    try {
      req = indexedDB.open(name, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    req.onupgradeneeded = (event) => {
      const db = req.result;
      for (let v = event.oldVersion; v < DB_VERSION; v++) MIGRATIONS[v](db, req.transaction);
    };
    req.onblocked = () => reject(new Error("Another Fieldline tab is upgrading storage. Close other tabs and reload."));
    req.onerror = () => reject(req.error ?? new Error("Could not open storage"));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        onVersionChange?.();
      };
      resolve(db);
    };
  });
}
