import { elementErrors, LIMITS } from "../state/schema.js";
import { sameElement } from "../state/store.js";
import { Z_STEP } from "../state/order.js";

/**
 * Turns the winning element registers into a document the engine accepts. Every rule is a pure
 * function of the register map, evaluated in sorted id order, so every replica that holds the same
 * registers derives the same document. Nothing is dropped that can be kept:
 * - an element whose own fields are invalid is left out (the server never accepts one);
 * - a parent that vanished, is not a container or refuses the child is cleared (the element moves
 *   to the root), a parent cycle loses the link of its smallest id, nesting deeper than the limit
 *   is cut;
 * - a group with no remaining children is left out;
 * - a connector end bound to a missing or unbindable element becomes a free end at its stored point;
 * - siblings that share a z key are spread inside the gap above it, keeping the id tie-break order.
 */

export const compareStamps = (a, b) => {
  if (a.clock !== b.clock) return a.clock < b.clock ? -1 : 1;
  if (a.client !== b.client) return a.client < b.client ? -1 : 1;
  const av = JSON.stringify(a.value);
  const bv = JSON.stringify(b.value);
  return av === bv ? 0 : av < bv ? -1 : 1;
};

export class RepairContext {
  constructor(registry) {
    this.registry = registry;
    this.valid = new WeakMap();
    this.shown = new WeakMap();
  }

  isValid(el) {
    let ok = this.valid.get(el);
    if (ok === undefined) {
      ok = elementErrors(el, this.registry).length === 0;
      this.valid.set(el, ok);
    }
    return ok;
  }

  /** Returns a previous repaired object when it is structurally equal, so unchanged elements keep identity. */
  remember(raw, repaired) {
    if (repaired === raw) return raw;
    const prev = this.shown.get(raw);
    if (prev && sameElement(prev, repaired)) return prev;
    this.shown.set(raw, repaired);
    return repaired;
  }
}

const freeEnd = (ep) => ({ x: ep.x, y: ep.y, targetId: null, anchor: null });

/**
 * @param {Map<string, {value: object, clock: number, client: string}>} elementRegisters  id -> live register
 * @param {RepairContext} ctx
 * @returns {Map<string, object>} id -> element as the engine should hold it
 */
export function materialize(elementRegisters, ctx) {
  const { registry } = ctx;
  const regs = new Map();
  for (const [id, reg] of elementRegisters) if (reg.value && ctx.isValid(reg.value)) regs.set(id, reg);
  const ids = [...regs.keys()].sort();
  const el = (id) => regs.get(id).value;

  const parentOf = new Map();
  for (const id of ids) {
    const child = el(id);
    let p = child.parentId;
    if (p !== null) {
      const parent = regs.get(p);
      const pdef = parent ? registry.get(parent.value.type) : null;
      if (!pdef?.container || (pdef.acceptsChild && !pdef.acceptsChild(child, registry.get(child.type)))) p = null;
    }
    parentOf.set(id, p);
  }

  const state = new Map();
  for (const id of ids) {
    const path = [];
    let cur = id;
    while (cur !== null && !state.has(cur)) {
      state.set(cur, 1);
      path.push(cur);
      cur = parentOf.get(cur);
    }
    if (cur !== null && state.get(cur) === 1) {
      // Structure only, never stamps: a later write to a cycle member must not move the cut, or the
      // single-element fast path (rederive) would disagree with a full materialize.
      const cycle = path.slice(path.indexOf(cur));
      parentOf.set(cycle.reduce((a, b) => (a < b ? a : b)), null);
    }
    for (const p of path) state.set(p, 2);
  }

  const childrenOf = (map) => {
    const out = new Map();
    for (const id of ids) {
      if (!map.has(id)) continue;
      const p = map.get(id);
      let list = out.get(p);
      if (!list) out.set(p, (list = []));
      list.push(id);
    }
    return out;
  };

  let kids = childrenOf(parentOf);
  const queue = (kids.get(null) ?? []).map((id) => [id, 0]);
  for (let i = 0; i < queue.length; i++) {
    const [id, depth] = queue[i];
    let d = depth;
    if (d > LIMITS.depth) {
      parentOf.set(id, null);
      d = 0;
    }
    for (const c of kids.get(id) ?? []) queue.push([c, d + 1]);
  }

  kids = childrenOf(parentOf);
  const live = new Set(ids);
  const order = [];
  const stack = [...(kids.get(null) ?? [])];
  while (stack.length) {
    const id = stack.pop();
    order.push(id);
    for (const c of kids.get(id) ?? []) stack.push(c);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    if (el(id).type !== "group") continue;
    if (!(kids.get(id) ?? []).some((c) => live.has(c))) live.delete(id);
  }
  for (const id of ids) if (!live.has(id)) parentOf.delete(id);

  const zOf = new Map();
  for (const list of childrenOf(parentOf).values()) {
    const sibs = list.filter((id) => live.has(id)).sort((a, b) => el(a).z - el(b).z || (a < b ? -1 : 1));
    for (let i = 0; i < sibs.length; ) {
      const z0 = el(sibs[i]).z;
      let j = i + 1;
      while (j < sibs.length && el(sibs[j]).z === z0) j++;
      if (j - i > 1) {
        const z1 = j < sibs.length ? el(sibs[j]).z : z0 + Z_STEP;
        const step = (z1 - z0) / (j - i);
        if (z0 + step !== z0) for (let k = i + 1; k < j; k++) zOf.set(sibs[k], z0 + step * (k - i));
      }
      i = j;
    }
  }

  const out = new Map();
  for (const id of ids) {
    if (!live.has(id)) continue;
    const raw = el(id);
    let next = raw;
    const parentId = parentOf.get(id);
    const z = zOf.get(id) ?? raw.z;
    if (parentId !== raw.parentId || z !== raw.z) next = { ...next, parentId, z };
    const def = registry.get(raw.type);
    if (def?.references && raw.data?.start && raw.data?.end) {
      const bad = (ep) => ep.targetId !== null && (!live.has(ep.targetId) || !registry.get(el(ep.targetId).type)?.bindable);
      const s = bad(raw.data.start);
      const e = bad(raw.data.end);
      if (s || e) next = { ...next, data: { ...raw.data, start: s ? freeEnd(raw.data.start) : raw.data.start, end: e ? freeEnd(raw.data.end) : raw.data.end } };
    }
    out.set(id, ctx.remember(raw, next));
  }
  return out;
}

/**
 * Re-derives one element after a write that changed none of the fields other elements depend on
 * (type, parent, z, bindings). The repairs decided for its previous version still hold.
 */
export function rederive(prevShown, raw, ctx) {
  let next = raw;
  if (prevShown.parentId !== raw.parentId || prevShown.z !== raw.z) next = { ...next, parentId: prevShown.parentId, z: prevShown.z };
  if (ctx.registry.get(raw.type)?.references && raw.data?.start && raw.data?.end) {
    const s = raw.data.start.targetId !== null && prevShown.data.start.targetId === null;
    const e = raw.data.end.targetId !== null && prevShown.data.end.targetId === null;
    if (s || e) next = { ...next, data: { ...raw.data, start: s ? freeEnd(raw.data.start) : raw.data.start, end: e ? freeEnd(raw.data.end) : raw.data.end } };
  }
  return ctx.remember(raw, next);
}

/** True when replacing `prev` by `next` cannot change how any other element is repaired. */
export function isLocalWrite(prev, next, ctx) {
  if (!prev || !next || prev.type !== next.type || prev.parentId !== next.parentId || prev.z !== next.z) return false;
  if (!ctx.isValid(prev) || !ctx.isValid(next)) return false;
  const refs = ctx.registry.get(next.type)?.references;
  if (!refs) return true;
  const a = refs(prev);
  const b = refs(next);
  return a.length === b.length && a.every((r, i) => r === b[i]) && prev.data.start.targetId === next.data.start.targetId && prev.data.end.targetId === next.data.end.targetId;
}

/** Element changes between two views, in the store's change-set shape: id -> [before, after]. */
export function diffViews(prev, next) {
  const out = new Map();
  for (const [id, a] of prev) {
    const b = next.get(id) ?? null;
    if (a !== b) out.set(id, [a, b]);
  }
  for (const [id, b] of next) if (!prev.has(id)) out.set(id, [null, b]);
  return out;
}
