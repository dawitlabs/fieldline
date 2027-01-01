import { createId } from "./ids.js";
import { elementErrors, graphErrors, LIMITS, SCHEMA_VERSION } from "./schema.js";

/**
 * @typedef {object} ChangeSet
 * @property {Map<string, [object|null, object|null]>} elements  id -> [before, after]
 * @property {[object, object] | null} meta  [before, after] document meta change
 * @property {Map<string, [object|null, object|null]>} assets  asset metadata changes
 */

export class TransactionError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = "TransactionError";
    this.details = details;
  }
}

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

export const emptyChangeSet = () => ({ elements: new Map(), meta: null, assets: new Map() });
export const isEmptyChangeSet = (cs) => cs.elements.size === 0 && cs.meta === null && cs.assets.size === 0;

export function invertChangeSet(cs) {
  const elements = new Map();
  for (const [id, [b, a]] of cs.elements) elements.set(id, [a, b]);
  const assets = new Map();
  for (const [id, [b, a]] of cs.assets) assets.set(id, [a, b]);
  return { elements, meta: cs.meta ? [cs.meta[1], cs.meta[0]] : null, assets };
}

/** Merges b into a: earliest "before", latest "after". Entries that end unchanged are dropped. */
export function mergeChangeSets(a, b) {
  const merge = (ma, mb) => {
    const out = new Map(ma);
    for (const [id, [before, after]] of mb) {
      const prev = out.get(id);
      out.set(id, prev ? [prev[0], after] : [before, after]);
    }
    for (const [id, [before, after]] of out) if (before === after) out.delete(id);
    return out;
  };
  return {
    elements: merge(a.elements, b.elements),
    assets: merge(a.assets, b.assets),
    meta: a.meta && b.meta ? [a.meta[0], b.meta[1]] : (b.meta ?? a.meta),
  };
}

export function createDocumentMeta(overrides = {}) {
  const now = Date.now();
  return {
    schemaVersion: SCHEMA_VERSION,
    id: createId("b_"),
    title: "Untitled board",
    background: "#ffffff",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/**
 * Pending view over the store during a transaction. Reads see pending writes; nothing touches the
 * store until commit, so a thrown error leaves the committed document untouched.
 */
export class Transaction {
  constructor(store) {
    this.store = store;
    this.changes = emptyChangeSet();
    this.pendingMeta = null;
  }

  get(id) {
    const c = this.changes.elements.get(id);
    return c ? c[1] : this.store.elements.get(id) ?? null;
  }

  has(id) {
    return this.get(id) !== null;
  }

  /** Children of parentId including pending changes. */
  children(parentId) {
    const ids = new Set(this.store.childrenOf(parentId));
    for (const [id, [b, a]] of this.changes.elements) {
      if (a && a.parentId === parentId) ids.add(id);
      else if (b && b.parentId === parentId && (!a || a.parentId !== parentId)) ids.delete(id);
    }
    return [...ids].map((id) => this.get(id)).filter(Boolean);
  }

  /** Connectors bound to targetId including pending changes. */
  bindingsTo(targetId) {
    const ids = new Set(this.store.bindingsOf(targetId));
    for (const [id, [, a]] of this.changes.elements) {
      if (!a) ids.delete(id);
      else {
        const refs = this.store.registry.get(a.type)?.references?.(a) ?? [];
        if (refs.includes(targetId)) ids.add(id);
        else ids.delete(id);
      }
    }
    return [...ids].map((id) => this.get(id)).filter(Boolean);
  }

  #record(id, after) {
    const prev = this.changes.elements.get(id);
    const before = prev ? prev[0] : this.store.elements.get(id) ?? null;
    this.changes.elements.set(id, [before, after]);
  }

  create(el) {
    if (this.get(el.id)) throw new TransactionError(`Element ${el.id} already exists`);
    const copy = structuredClone(el);
    this.#record(el.id, copy);
    return copy;
  }

  /** Shallow patch; style, meta and data patches merge one level deep. */
  update(id, patch) {
    const cur = this.get(id);
    if (!cur) throw new TransactionError(`Element ${id} does not exist`);
    const next = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if ((k === "style" || k === "meta" || k === "data") && v && typeof v === "object" && !Array.isArray(v)) {
        next[k] = { ...cur[k], ...structuredClone(v) };
      } else if (k === "id" || k === "type") {
        if (v !== cur[k]) throw new TransactionError(`${k} cannot change`);
      } else {
        next[k] = v !== null && typeof v === "object" ? structuredClone(v) : v;
      }
    }
    this.#record(id, next);
    return next;
  }

  /** Replaces the element wholesale (used by undo-safe gesture commits). */
  replace(el) {
    const cur = this.get(el.id);
    if (!cur) throw new TransactionError(`Element ${el.id} does not exist`);
    if (cur.type !== el.type) throw new TransactionError("type cannot change");
    const copy = structuredClone(el);
    this.#record(el.id, copy);
    return copy;
  }

  remove(id) {
    if (!this.get(id)) throw new TransactionError(`Element ${id} does not exist`);
    this.#record(id, null);
  }

  getMeta() {
    return this.pendingMeta ?? this.store.meta;
  }

  setMeta(patch) {
    this.pendingMeta = { ...this.getMeta(), ...patch };
  }

  getAsset(id) {
    const c = this.changes.assets.get(id);
    return c ? c[1] : this.store.assets.get(id) ?? null;
  }

  putAsset(record) {
    const prev = this.changes.assets.get(record.id);
    const before = prev ? prev[0] : this.store.assets.get(record.id) ?? null;
    this.changes.assets.set(record.id, [before, { ...record }]);
  }

  removeAsset(id) {
    const prev = this.changes.assets.get(id);
    const before = prev ? prev[0] : this.store.assets.get(id) ?? null;
    this.changes.assets.set(id, [before, null]);
  }

  newId(prefix = "e_") {
    let id;
    do id = createId(prefix);
    while (this.get(id));
    return id;
  }
}

/**
 * Canonical in-memory document. All mutation goes through transact()/applyChangeSet(), which
 * validate the resulting state and then apply atomically, updating derived indexes before any
 * listener runs.
 */
export class DocumentStore {
  /** @param {import('../entities/registry.js').Registry} registry */
  constructor(registry, meta = createDocumentMeta()) {
    this.registry = registry;
    this.meta = deepFreeze({ ...meta });
    /** @type {Map<string, object>} */
    this.elements = new Map();
    this.assets = new Map();
    this.revision = 0;
    this.#children = new Map();
    this.#bindings = new Map();
    this.#paintOrder = null;
    this.#listeners = new Set();
  }

  #children;
  #bindings;
  #paintOrder;
  #rank = null;
  #listeners;

  get(id) {
    return this.elements.get(id) ?? null;
  }

  childrenOf(parentId) {
    return this.#children.get(parentId) ?? EMPTY_SET;
  }

  bindingsOf(targetId) {
    return this.#bindings.get(targetId) ?? EMPTY_SET;
  }

  /** Flat ids in paint order: depth-first, siblings by ascending z, ties by id for determinism. */
  paintOrder() {
    if (!this.#paintOrder) {
      const out = [];
      const visit = (parentId) => {
        const kids = [...this.childrenOf(parentId)].map((id) => this.elements.get(id));
        kids.sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
        for (const k of kids) {
          out.push(k.id);
          if (this.registry.get(k.type)?.container) visit(k.id);
        }
      };
      visit(null);
      this.#paintOrder = out;
      this.#rank = new Map(out.map((id, i) => [id, i]));
    }
    return this.#paintOrder;
  }

  /** Paint rank used to sort hit-test candidates without re-sorting the scene. */
  rank(id) {
    if (!this.#rank) this.paintOrder();
    return this.#rank.get(id) ?? -1;
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Runs fn inside a transaction. fn receives a Transaction and may return a value.
   * @returns {{ok: true, changes: ChangeSet, value: any} | {ok: false, error: TransactionError}}
   */
  transact(fn, info = {}) {
    const tx = new Transaction(this);
    let value;
    try {
      value = fn(tx);
      if (tx.pendingMeta) tx.changes.meta = [this.meta, tx.pendingMeta];
      this.#dropNoops(tx.changes);
      if (isEmptyChangeSet(tx.changes)) return { ok: true, changes: tx.changes, value, noop: true };
      this.commit(tx.changes, info);
      return { ok: true, changes: tx.changes, value };
    } catch (error) {
      if (error instanceof TransactionError) return { ok: false, error };
      return { ok: false, error: new TransactionError(error?.message ?? String(error)) };
    }
  }

  #dropNoops(cs) {
    for (const [id, [b, a]] of cs.elements) if (b === a || (b && a && sameElement(b, a))) cs.elements.delete(id);
    for (const [id, [b, a]] of cs.assets) if (b === a) cs.assets.delete(id);
  }

  /** Validates and applies a change set (from a transaction, undo or redo). Throws on failure. */
  commit(cs, info = {}) {
    for (const [id, [before]] of cs.elements) {
      const cur = this.elements.get(id) ?? null;
      if (cur !== before && !(cur && before && sameElement(cur, before)))
        throw new TransactionError(`Element ${id} changed underneath this change set`);
    }
    const next = new Map(this.elements);
    const added = [];
    for (const [id, [, after]] of cs.elements) {
      if (after) {
        const errors = elementErrors(after, this.registry);
        if (errors.length) throw new TransactionError(`Invalid element ${id}: ${errors[0]}`, errors);
        if (after.id !== id) throw new TransactionError("Element id mismatch");
        if (!next.has(id)) added.push(id);
        next.set(id, after);
      } else next.delete(id);
    }
    if (next.size > LIMITS.elements) throw new TransactionError(`Board limit of ${LIMITS.elements} elements reached`);

    const check = new Set();
    for (const [id, [before, after]] of cs.elements) {
      if (after) check.add(id);
      if (!after || (before && after && before.parentId !== after.parentId)) {
        for (const c of this.childrenOf(id)) if (next.has(c)) check.add(c);
      }
      if (!after) for (const c of this.bindingsOf(id)) if (next.has(c)) check.add(c);
    }
    const gErrors = graphErrors(next, this.registry, check);
    if (gErrors.length) throw new TransactionError(`Invalid structure: ${gErrors[0]}`, gErrors);
    if (cs.meta) {
      const m = cs.meta[1];
      if (typeof m.title !== "string" || m.title.length > 200) throw new TransactionError("Invalid title");
    }

    for (const [id, [before, after]] of cs.elements) {
      if (before) this.#unindex(before);
      if (after) {
        deepFreeze(after);
        this.#index(after);
      }
      if (after) this.elements.set(id, after);
      else this.elements.delete(id);
    }
    for (const [id, [, after]] of cs.assets) {
      if (after) this.assets.set(id, deepFreeze(after));
      else this.assets.delete(id);
    }
    if (cs.meta) this.meta = deepFreeze({ ...cs.meta[1] });
    if (this.#structureChanged(cs)) {
      this.#paintOrder = null;
      this.#rank = null;
    }
    this.revision++;
    const event = { changes: cs, revision: this.revision, ...info };
    for (const l of [...this.#listeners]) l(event);
    return event;
  }

  #structureChanged(cs) {
    for (const [, [b, a]] of cs.elements) if (!b || !a || b.z !== a.z || b.parentId !== a.parentId) return true;
    return false;
  }

  #index(el) {
    let set = this.#children.get(el.parentId);
    if (!set) this.#children.set(el.parentId, (set = new Set()));
    set.add(el.id);
    for (const ref of this.registry.get(el.type)?.references?.(el) ?? []) {
      let b = this.#bindings.get(ref);
      if (!b) this.#bindings.set(ref, (b = new Set()));
      b.add(el.id);
    }
  }

  #unindex(el) {
    this.#children.get(el.parentId)?.delete(el.id);
    for (const ref of this.registry.get(el.type)?.references?.(el) ?? []) this.#bindings.get(ref)?.delete(el.id);
  }

  /**
   * Replaces the whole document after validating it. The current state is untouched on failure.
   * Listeners receive {reset: true}.
   */
  load({ meta, elements, assets = [] }) {
    const map = new Map();
    for (const el of elements) {
      if (map.has(el.id)) throw new TransactionError(`Duplicate element id ${el.id}`);
      const errors = elementErrors(el, this.registry);
      if (errors.length) throw new TransactionError(`Invalid element ${el.id}: ${errors[0]}`, errors);
      map.set(el.id, el);
    }
    if (map.size > LIMITS.elements) throw new TransactionError(`Board limit of ${LIMITS.elements} elements reached`);
    const g = graphErrors(map, this.registry);
    if (g.length) throw new TransactionError(`Invalid structure: ${g[0]}`, g);
    this.elements = new Map();
    this.#children = new Map();
    this.#bindings = new Map();
    for (const el of map.values()) {
      const frozen = deepFreeze(structuredClone(el));
      this.elements.set(el.id, frozen);
      this.#index(frozen);
    }
    this.assets = new Map(assets.map((a) => [a.id, deepFreeze({ ...a })]));
    this.meta = deepFreeze({ ...createDocumentMeta(), ...meta });
    this.#paintOrder = null;
    this.#rank = null;
    this.revision++;
    for (const l of [...this.#listeners]) l({ reset: true, revision: this.revision, changes: emptyChangeSet() });
  }

  /** Frozen elements by reference, in paint order. Safe only for immediate serialization. */
  persistenceSnapshot() {
    return {
      meta: this.meta,
      elements: this.paintOrder().map((id) => this.elements.get(id)),
      assets: [...this.assets.values()],
    };
  }

  /** Detached plain snapshot, safe to hand to exporters, workers and integrators. */
  snapshot() {
    return {
      meta: { ...this.meta },
      elements: this.paintOrder().map((id) => structuredClone(this.elements.get(id))),
      assets: [...this.assets.values()].map((a) => ({ ...a })),
    };
  }
}

const EMPTY_SET = Object.freeze(new Set());

/** Structural equality for elements; elements are small JSON-like trees. */
export function sameElement(a, b) {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}
