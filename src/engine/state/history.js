import { invertChangeSet, mergeChangeSets, sameElement } from "./store.js";

/** Rough byte estimate of a change set: element JSON sizes are a stable proxy for retained memory. */
function estimateBytes(cs) {
  let n = 64;
  for (const [, [b, a]] of cs.elements) {
    if (b) n += 200 + (b.data?.points?.length ?? 0) * 8 + (b.text?.length ?? 0) * 2;
    if (a) n += 200 + (a.data?.points?.length ?? 0) * 8 + (a.text?.length ?? 0) * 2;
  }
  return n;
}

const NESTED = new Set(["style", "meta", "data"]);
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * `cur` with every field that differs between `from` and `to` set to its `to` value. Style, meta
 * and data are compared one level deep, like Transaction.update merges them.
 */
function patchFields(cur, from, to) {
  const out = { ...cur };
  for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (same(from[k], to[k])) continue;
    const f = from[k];
    const t = to[k];
    if (NESTED.has(k) && f && t && typeof f === "object" && typeof t === "object" && cur[k] && typeof cur[k] === "object") {
      const nested = { ...cur[k] };
      for (const n of new Set([...Object.keys(f), ...Object.keys(t)])) if (!same(f[n], t[n])) nested[n] = t[n];
      out[k] = nested;
    } else out[k] = t;
  }
  return out;
}

/**
 * Session undo/redo over store change sets. Bounded by entry count and estimated bytes; the oldest
 * entries are dropped first. Selection is restored alongside but is not document state.
 */
export class History {
  constructor(store, { maxEntries = 300, maxBytes = 64 * 1024 * 1024, coalesceMs = 800 } = {}) {
    this.store = store;
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.coalesceMs = coalesceMs;
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.listeners = new Set();
  }

  /**
   * Records a committed change set. Entries with the same coalesce key inside the time window merge
   * into one (keyboard nudges, typing bursts, slider drags).
   */
  record(changes, { label = "Edit", coalesceKey = null, selectionBefore = [], selectionAfter = [], now = Date.now() } = {}) {
    const top = this.undoStack[this.undoStack.length - 1];
    if (coalesceKey && top && top.coalesceKey === coalesceKey && now - top.time <= this.coalesceMs) {
      this.bytes -= top.bytes;
      top.changes = mergeChangeSets(top.changes, changes);
      top.bytes = estimateBytes(top.changes);
      top.time = now;
      top.selectionAfter = selectionAfter;
      this.bytes += top.bytes;
    } else {
      const entry = { label, changes, coalesceKey, selectionBefore, selectionAfter, time: now, bytes: estimateBytes(changes) };
      this.undoStack.push(entry);
      this.bytes += entry.bytes;
    }
    this.redoStack = [];
    this.#trim();
    this.#emit();
  }

  #trim() {
    while (this.undoStack.length > this.maxEntries || (this.bytes > this.maxBytes && this.undoStack.length > 1)) {
      const dropped = this.undoStack.shift();
      this.bytes -= dropped.bytes;
    }
  }

  /** Merges the last `count` entries into one (e.g. duplicate + the drag that followed it). */
  mergeLast(count, label) {
    if (this.undoStack.length < count) return;
    const entries = this.undoStack.splice(this.undoStack.length - count, count);
    let changes = entries[0].changes;
    for (const e of entries.slice(1)) changes = mergeChangeSets(changes, e.changes);
    for (const e of entries) this.bytes -= e.bytes;
    const merged = { ...entries[0], label: label ?? entries[0].label, changes, selectionAfter: entries.at(-1).selectionAfter, coalesceKey: null, bytes: estimateBytes(changes) };
    this.undoStack.push(merged);
    this.bytes += merged.bytes;
    this.#emit();
  }

  /** Breaks coalescing so the next record starts a new entry. */
  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.coalesceKey = null;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  /** @returns {object|null} the entry undone, or null. Failure leaves both stacks unchanged. */
  undo() {
    const entry = this.undoStack[this.undoStack.length - 1];
    if (!entry) return null;
    this.store.commit(invertChangeSet(entry.changes), { source: "undo", label: entry.label });
    this.undoStack.pop();
    this.bytes -= entry.bytes;
    this.redoStack.push(entry);
    this.#emit();
    return entry;
  }

  redo() {
    const entry = this.redoStack[this.redoStack.length - 1];
    if (!entry) return null;
    this.store.commit(entry.changes, { source: "redo", label: entry.label });
    this.redoStack.pop();
    this.undoStack.push(entry);
    this.bytes += entry.bytes;
    this.#emit();
    return entry;
  }

  /**
   * Re-bases both stacks onto a change that did not come from this session (a collaborator's edit),
   * so undo and redo keep working and revert only the fields this session changed. An element the
   * other change deleted is dropped from every entry; entries left empty are removed.
   */
  rebase(changes) {
    const maps = [
      ["elements", changes.elements],
      ["assets", changes.assets ?? new Map()],
    ];
    const touches = (entry) => (changes.meta && entry.changes.meta) || maps.some(([k, m]) => [...m.keys()].some((id) => entry.changes[k].has(id)));
    if (!this.undoStack.some(touches) && !this.redoStack.some(touches)) return;
    this.#rebaseStack(this.undoStack, maps, changes.meta, true);
    this.#rebaseStack(this.redoStack, maps, changes.meta, false);
    this.#emit();
  }

  /** Walks a stack from its top; `undo` stacks end at the current value, redo stacks start from it. */
  #rebaseStack(stack, maps, metaChange, undo) {
    const orient = (pair) => (undo ? [pair[1], pair[0]] : pair);
    const place = (cur, other) => (undo ? [other, cur] : [cur, other]);
    for (const [kind, m] of maps) {
      for (const [id, [, current]] of m) {
        let cur = current;
        for (let i = stack.length - 1; i >= 0; i--) {
          const map = stack[i].changes[kind];
          const pair = map.get(id);
          if (!pair) continue;
          const [from, to] = orient(pair);
          if (cur === null || from === null) {
            map.delete(id);
            continue;
          }
          const other = to === null ? null : patchFields(cur, from, to);
          if (other !== null && sameElement(other, cur)) map.delete(id);
          else map.set(id, place(cur, other));
          cur = other;
        }
      }
    }
    if (metaChange) {
      let cur = metaChange[1];
      for (let i = stack.length - 1; i >= 0; i--) {
        const pair = stack[i].changes.meta;
        if (!pair) continue;
        const [from, to] = orient(pair);
        const other = patchFields(cur, from, to);
        stack[i].changes.meta = sameElement(other, cur) ? null : place(cur, other);
        cur = other;
      }
    }
    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i];
      const bytes = estimateBytes(entry.changes);
      if (undo) this.bytes += bytes - entry.bytes;
      entry.bytes = bytes;
      const c = entry.changes;
      if (c.elements.size === 0 && c.assets.size === 0 && c.meta === null) {
        if (undo) this.bytes -= entry.bytes;
        stack.splice(i, 1);
      }
    }
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.bytes = 0;
    this.#emit();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #emit() {
    for (const fn of [...this.listeners]) fn(this);
  }
}
