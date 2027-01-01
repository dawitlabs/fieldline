/**
 * Durable queue of collaboration operations the room has not acknowledged yet, one record per
 * board and tab (client id). A tab holds a Web Lock on its record while it lives; records whose
 * lock is free belong to closed tabs and are adopted by the next session on the same board, so
 * edits made offline survive a reload.
 *
 * Interface shared with createMemoryOutbox: load() -> {clock, ops}, save({clock, ops}), close().
 */

const DB_NAME = "fieldline-collab";
const STORE = "outbox";
const lockName = (key) => `fieldline-collab:${key}`;

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openDb() {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => {
    const store = req.result.createObjectStore(STORE, { keyPath: "key" });
    store.createIndex("board", "boardId");
  };
  return request(req);
}

const done = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

const claim = (ops, clientId) => ops.map((op) => ({ ...op, client: clientId }));

export function createIndexedDbOutbox(boardId, clientId) {
  const key = `${boardId}:${clientId}`;
  const locks = globalThis.navigator?.locks;
  let release = null;
  const held = locks
    ? new Promise((ready) => {
        locks.request(lockName(key), () => {
          ready();
          return new Promise((r) => (release = r));
        });
      })
    : Promise.resolve();
  const db = openDb();

  /** True when the tab that owned `otherKey` is gone (its lock is free). */
  const orphaned = (otherKey) => (locks ? locks.request(lockName(otherKey), { ifAvailable: true }, (lock) => lock !== null) : Promise.resolve(false));

  return {
    async load() {
      await held;
      const d = await db;
      const records = await request(d.transaction(STORE).objectStore(STORE).index("board").getAll(boardId));
      let clock = 0;
      const ops = [];
      const adopted = [];
      for (const rec of records) {
        clock = Math.max(clock, rec.clock ?? 0);
        if (rec.key === key) ops.push(...claim(rec.ops, clientId));
        else if (await orphaned(rec.key)) {
          ops.push(...claim(rec.ops, clientId));
          adopted.push(rec.key);
        }
      }
      if (adopted.length) {
        const tx = d.transaction(STORE, "readwrite");
        for (const k of adopted) tx.objectStore(STORE).delete(k);
        tx.objectStore(STORE).put({ key, boardId, clientId, clock, ops, updatedAt: Date.now() });
        await done(tx);
      }
      return { clock, ops };
    },

    async save({ clock, ops }) {
      const d = await db;
      const tx = d.transaction(STORE, "readwrite");
      if (ops.length) tx.objectStore(STORE).put({ key, boardId, clientId, clock, ops, updatedAt: Date.now() });
      else tx.objectStore(STORE).delete(key);
      await done(tx);
    },

    async close() {
      release?.();
      (await db).close();
    },
  };
}

/** Same interface over a Map, for tests and for hosts without IndexedDB. Orphans are never adopted. */
export function createMemoryOutbox(records = new Map(), key = "memory") {
  return {
    records,
    async load() {
      const rec = records.get(key);
      return { clock: rec?.clock ?? 0, ops: structuredClone(rec?.ops ?? []) };
    },
    async save({ clock, ops }) {
      if (ops.length) records.set(key, { clock, ops: structuredClone(ops) });
      else records.delete(key);
    },
    async close() {},
  };
}
