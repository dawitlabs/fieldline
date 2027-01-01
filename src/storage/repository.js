import { openDatabase, requestToPromise, transactionDone } from "./idb.js";

export class ConflictError extends Error {
  constructor(message, { storedSeq, expectedSeq } = {}) {
    super(message);
    this.name = "ConflictError";
    this.storedSeq = storedSeq;
    this.expectedSeq = expectedSeq;
  }
}

export class QuotaError extends Error {
  constructor(message = "Browser storage is full") {
    super(message);
    this.name = "QuotaError";
  }
}

const MAX_AUTO_REVISIONS = 30;

function searchTextOf(doc) {
  const parts = [doc.meta.title];
  for (const el of doc.elements) {
    if (el.text) parts.push(el.text);
    if (el.name) parts.push(el.name);
    if (el.meta?.tech) parts.push(el.meta.tech);
    if (el.meta?.tags?.length) parts.push(el.meta.tags.join(" "));
  }
  return parts.join("\n").toLowerCase().slice(0, 20_000);
}

function wrapStorageError(error) {
  if (error?.name === "QuotaExceededError") return new QuotaError();
  return error;
}

/**
 * Durable board storage over IndexedDB. Saves are atomic per board: board metadata, the document
 * snapshot and newly referenced asset records commit in one transaction, and a save only resolves
 * after the transaction completes. Each save carries the saveSeq it was based on; if another tab
 * has written since, the save is refused with ConflictError instead of overwriting.
 */
export class BoardRepository {
  constructor(db) {
    this.db = db;
  }

  static async open(opts) {
    return new BoardRepository(await openDatabase(opts));
  }

  close() {
    this.db.close();
  }

  #tx(stores, mode = "readonly") {
    return this.db.transaction(stores, mode, mode === "readwrite" ? { durability: "strict" } : undefined);
  }

  /** @returns {Promise<object[]>} board records (without thumbnails' blobs loaded lazily by caller) */
  async listBoards({ includeDeleted = false } = {}) {
    const tx = this.#tx(["boards"]);
    const all = await requestToPromise(tx.objectStore("boards").getAll());
    return all.filter((b) => includeDeleted || !b.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getBoard(id) {
    return (await requestToPromise(this.#tx(["boards"]).objectStore("boards").get(id))) ?? null;
  }

  /** @returns {Promise<{board: object, doc: object} | null>} */
  async loadBoard(id) {
    const tx = this.#tx(["boards", "docs"]);
    const [board, doc] = await Promise.all([requestToPromise(tx.objectStore("boards").get(id)), requestToPromise(tx.objectStore("docs").get(id))]);
    if (!board || !doc) return null;
    return { board, doc };
  }

  /** Creates a board from a validated document snapshot. */
  async createBoard(doc, { title } = {}) {
    const now = Date.now();
    const meta = { ...doc.meta, title: title ?? doc.meta.title, createdAt: doc.meta.createdAt ?? now, updatedAt: now };
    const board = {
      id: meta.id,
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: now,
      deletedAt: null,
      saveSeq: 1,
      elementCount: doc.elements.length,
      searchText: searchTextOf({ ...doc, meta }),
      thumbnail: null,
    };
    const tx = this.#tx(["boards", "docs"], "readwrite");
    const existing = await requestToPromise(tx.objectStore("boards").get(board.id));
    if (existing) {
      tx.abort();
      throw new Error(`A board with id ${board.id} already exists`);
    }
    tx.objectStore("boards").put(board);
    tx.objectStore("docs").put({ id: board.id, saveSeq: 1, meta, elements: doc.elements, assets: doc.assets ?? [] });
    try {
      await transactionDone(tx);
    } catch (error) {
      throw wrapStorageError(error);
    }
    return board;
  }

  /**
   * Saves a document snapshot. Resolves with the new saveSeq once committed.
   * @param {string} id
   * @param {object} doc  {meta, elements, assets}
   * @param {number} expectedSeq  saveSeq this editor last loaded or saved
   */
  async saveBoard(id, doc, expectedSeq, { thumbnail } = {}) {
    const tx = this.#tx(["boards", "docs"], "readwrite");
    const boards = tx.objectStore("boards");
    const board = await requestToPromise(boards.get(id));
    if (!board) {
      tx.abort();
      throw new Error("This board no longer exists in storage");
    }
    if (board.saveSeq !== expectedSeq) {
      tx.abort();
      throw new ConflictError("This board was changed in another tab", { storedSeq: board.saveSeq, expectedSeq });
    }
    const saveSeq = expectedSeq + 1;
    const now = Date.now();
    const meta = { ...doc.meta, updatedAt: now };
    boards.put({
      ...board,
      title: meta.title,
      updatedAt: now,
      saveSeq,
      elementCount: doc.elements.length,
      searchText: searchTextOf({ ...doc, meta }),
      thumbnail: thumbnail === undefined ? board.thumbnail : thumbnail,
    });
    tx.objectStore("docs").put({ id, saveSeq, meta, elements: doc.elements, assets: doc.assets ?? [] });
    try {
      await transactionDone(tx);
    } catch (error) {
      throw wrapStorageError(error);
    }
    return saveSeq;
  }

  async setThumbnail(id, blob) {
    const tx = this.#tx(["boards"], "readwrite");
    const board = await requestToPromise(tx.objectStore("boards").get(id));
    if (!board) return;
    tx.objectStore("boards").put({ ...board, thumbnail: blob });
    await transactionDone(tx).catch(() => {});
  }

  /** Remembers this board's hosted share link (or forgets it with null). Device-local, never exported. */
  async setShareLink(id, link) {
    const tx = this.#tx(["boards"], "readwrite");
    const board = await requestToPromise(tx.objectStore("boards").get(id));
    if (!board) return;
    tx.objectStore("boards").put({ ...board, share: link });
    await transactionDone(tx);
  }

  async renameBoard(id, title) {
    const loaded = await this.loadBoard(id);
    if (!loaded) throw new Error("Board not found");
    const doc = { ...loaded.doc, meta: { ...loaded.doc.meta, title } };
    return this.saveBoard(id, doc, loaded.board.saveSeq);
  }

  async trashBoard(id) {
    const tx = this.#tx(["boards"], "readwrite");
    const board = await requestToPromise(tx.objectStore("boards").get(id));
    if (!board) return;
    tx.objectStore("boards").put({ ...board, deletedAt: Date.now() });
    await transactionDone(tx);
  }

  async restoreBoard(id) {
    const tx = this.#tx(["boards"], "readwrite");
    const board = await requestToPromise(tx.objectStore("boards").get(id));
    if (!board) return;
    tx.objectStore("boards").put({ ...board, deletedAt: null, updatedAt: Date.now() });
    await transactionDone(tx);
  }

  /** Permanently deletes a board, its document and revisions; unreferenced assets are collected. */
  async deleteBoard(id) {
    const tx = this.#tx(["boards", "docs", "revisions"], "readwrite");
    tx.objectStore("boards").delete(id);
    tx.objectStore("docs").delete(id);
    const idx = tx.objectStore("revisions").index("boardId");
    const keys = await requestToPromise(idx.getAllKeys(id));
    for (const k of keys) tx.objectStore("revisions").delete(k);
    await transactionDone(tx);
    await this.collectAssets();
  }

  // Revisions -------------------------------------------------------------------------------

  /** Stores a checkpoint. Automatic checkpoints are bounded; named ones are kept until deleted. */
  async addRevision(boardId, doc, { name = "", auto = false } = {}) {
    const tx = this.#tx(["revisions"], "readwrite");
    const store = tx.objectStore("revisions");
    const key = await requestToPromise(store.add({ boardId, name, auto, createdAt: Date.now(), doc }));
    if (auto) {
      const all = await requestToPromise(store.index("boardId").getAll(boardId));
      const autos = all.filter((r) => r.auto).sort((a, b) => a.createdAt - b.createdAt);
      for (const r of autos.slice(0, Math.max(0, autos.length - MAX_AUTO_REVISIONS))) store.delete(r.key);
    }
    try {
      await transactionDone(tx);
    } catch (error) {
      throw wrapStorageError(error);
    }
    return key;
  }

  async listRevisions(boardId) {
    const all = await requestToPromise(this.#tx(["revisions"]).objectStore("revisions").index("boardId").getAll(boardId));
    return all.map(({ doc, ...rest }) => ({ ...rest, elementCount: doc.elements.length })).sort((a, b) => b.createdAt - a.createdAt);
  }

  async getRevision(key) {
    return (await requestToPromise(this.#tx(["revisions"]).objectStore("revisions").get(key))) ?? null;
  }

  async deleteRevision(key) {
    const tx = this.#tx(["revisions"], "readwrite");
    tx.objectStore("revisions").delete(key);
    await transactionDone(tx);
  }

  // Assets ----------------------------------------------------------------------------------

  async putAsset(record, blob) {
    const tx = this.#tx(["assets"], "readwrite");
    const store = tx.objectStore("assets");
    const existing = await requestToPromise(store.get(record.id));
    if (!existing) store.put({ ...record, blob });
    try {
      await transactionDone(tx);
    } catch (error) {
      throw wrapStorageError(error);
    }
  }

  async getAssetBlob(id) {
    const rec = await requestToPromise(this.#tx(["assets"]).objectStore("assets").get(id));
    return rec?.blob ?? null;
  }

  async getAsset(id) {
    return (await requestToPromise(this.#tx(["assets"]).objectStore("assets").get(id))) ?? null;
  }

  /**
   * Deletes asset blobs no longer referenced by any board document, revision or library item.
   * Conservative: anything referenced anywhere is kept.
   */
  async collectAssets() {
    const tx = this.#tx(["docs", "revisions", "library", "assets"], "readwrite");
    const used = new Set();
    const scan = (elements) => {
      for (const el of elements ?? []) if (el.type === "image" && el.data?.assetId) used.add(el.data.assetId);
    };
    for (const d of await requestToPromise(tx.objectStore("docs").getAll())) scan(d.elements);
    for (const r of await requestToPromise(tx.objectStore("revisions").getAll())) scan(r.doc?.elements);
    for (const l of await requestToPromise(tx.objectStore("library").getAll())) scan(l.elements);
    const keys = await requestToPromise(tx.objectStore("assets").getAllKeys());
    let removed = 0;
    for (const k of keys) {
      if (!used.has(k)) {
        tx.objectStore("assets").delete(k);
        removed++;
      }
    }
    await transactionDone(tx);
    return removed;
  }

  // Library -----------------------------------------------------------------------------------

  async listLibrary() {
    const all = await requestToPromise(this.#tx(["library"]).objectStore("library").getAll());
    return all.sort((a, b) => a.name.localeCompare(b.name));
  }

  async putLibraryItem(item) {
    const tx = this.#tx(["library"], "readwrite");
    tx.objectStore("library").put(item);
    try {
      await transactionDone(tx);
    } catch (error) {
      throw wrapStorageError(error);
    }
  }

  async deleteLibraryItem(id) {
    const tx = this.#tx(["library"], "readwrite");
    tx.objectStore("library").delete(id);
    await transactionDone(tx);
  }

  // Preferences -------------------------------------------------------------------------------

  async getPref(key, fallback = null) {
    const rec = await requestToPromise(this.#tx(["prefs"]).objectStore("prefs").get(key));
    return rec ? rec.value : fallback;
  }

  async setPref(key, value) {
    const tx = this.#tx(["prefs"], "readwrite");
    tx.objectStore("prefs").put({ key, value });
    await transactionDone(tx).catch(() => {});
  }

  /** Storage usage estimate where supported. */
  static async estimate() {
    if (!navigator.storage?.estimate) return null;
    try {
      const { usage, quota } = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      return { usage, quota, persisted };
    } catch {
      return null;
    }
  }
}

/**
 * Asset source for the editor's image cache, reading blobs from the repository and writing new
 * ones. Falls back to memory when no repository is available (temporary mode).
 */
export class RepositoryAssetSource {
  constructor(repo) {
    this.repo = repo;
    this.memory = new Map();
  }
  async get(id) {
    if (this.memory.has(id)) return this.memory.get(id);
    return this.repo ? this.repo.getAssetBlob(id) : null;
  }
  async put(id, blob, record) {
    this.memory.set(id, blob);
    if (this.repo) await this.repo.putAsset(record, blob);
  }
}
