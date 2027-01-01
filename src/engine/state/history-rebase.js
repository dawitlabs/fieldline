import { estimateBytes } from "./history.js";
import { sameElement } from "./store.js";

/**
 * Re-bases a History onto a change that did not come from this session (a collaborator's edit), so
 * undo and redo keep working and revert only the fields this session changed. An element the other
 * change deleted is dropped from every entry; entries left empty are removed. Kept out of
 * history.js so only the lazily loaded collaboration code pays for it.
 */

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

/** Walks a stack from its top; undo stacks end at the current value, redo stacks start from it. */
function rebaseStack(history, stack, maps, metaChange, undo) {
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
    if (undo) history.bytes += bytes - entry.bytes;
    entry.bytes = bytes;
    const c = entry.changes;
    if (c.elements.size === 0 && c.assets.size === 0 && c.meta === null) {
      if (undo) history.bytes -= entry.bytes;
      stack.splice(i, 1);
    }
  }
}

/**
 * @param {import('./history.js').History} history
 * @param {{elements: Map, assets?: Map, meta: [object, object] | null}} changes  a committed change set
 */
export function rebaseHistory(history, changes) {
  const maps = [
    ["elements", changes.elements],
    ["assets", changes.assets ?? new Map()],
  ];
  const touches = (entry) => (changes.meta && entry.changes.meta) || maps.some(([k, m]) => [...m.keys()].some((id) => entry.changes[k].has(id)));
  if (!history.undoStack.some(touches) && !history.redoStack.some(touches)) return;
  rebaseStack(history, history.undoStack, maps, changes.meta, true);
  rebaseStack(history, history.redoStack, maps, changes.meta, false);
  history.notify();
}
