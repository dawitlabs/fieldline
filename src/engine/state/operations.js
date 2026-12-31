import { center, unionAll } from "../geometry/bounds.js";
import { normalizeElement } from "./schema.js";
import { TransactionError } from "./store.js";
import { sortedSiblings, zAbove, zTop } from "./order.js";
import { translateElement } from "../scene/transform.js";

/**
 * Structural document operations. Each takes a Transaction plus an `env`
 * ({registry, scene}) and performs a complete, invariant-preserving change, so commands, the
 * public API and plugins share one implementation.
 */

/** Creates an element of `type` with definition defaults merged with props; returns the element. */
export function createElement(tx, env, type, props = {}) {
  const def = env.registry.get(type);
  if (!def) throw new TransactionError(`Unknown element type "${type}"`);
  const defaults = def.defaults();
  const parentId = props.parentId ?? null;
  const raw = {
    ...defaults,
    ...props,
    type,
    id: props.id ?? tx.newId(),
    parentId,
    z: props.z ?? zTop(tx, parentId),
    style: { ...(defaults.style ?? {}), ...(props.style ?? {}) },
    meta: { ...(defaults.meta ?? {}), ...(props.meta ?? {}) },
    data: { ...(defaults.data ?? {}), ...(props.data ?? {}) },
  };
  const el = normalizeElement(raw, env.registry);
  return tx.create(el);
}

/** Copy of a preview element without identity and stacking, ready for createElement(). */
export function creationProps(el) {
  const props = { ...el };
  delete props.id;
  delete props.z;
  delete props.parentId;
  return props;
}

/** Read-only Transaction-like view over the committed store, for helpers that take a tx. */
export function txView(store) {
  return {
    get: (id) => store.get(id),
    children: (pid) => [...store.childrenOf(pid)].map((id) => store.get(id)),
    bindingsTo: (id) => [...store.bindingsOf(id)].map((cid) => store.get(cid)),
  };
}

/** All descendants of id (depth-first), using pending transaction state. */
export function descendants(tx, id, out = []) {
  for (const child of tx.children(id)) {
    out.push(child);
    descendants(tx, child.id, out);
  }
  return out;
}

/** Ancestor chain from parent to root. */
export function ancestors(tx, id) {
  const out = [];
  let el = tx.get(id);
  const seen = new Set();
  while (el && el.parentId !== null && !seen.has(el.parentId)) {
    seen.add(el.parentId);
    el = tx.get(el.parentId);
    if (el) out.push(el);
  }
  return out;
}

/** Reduces a selection to its top-most members: drops ids whose ancestor is also selected. */
export function selectionRoots(tx, ids) {
  const set = new Set(ids);
  return ids.filter((id) => tx.get(id) && !ancestors(tx, id).some((a) => set.has(a.id)));
}

/**
 * Deletes elements with their descendants. Connectors bound to deleted elements are kept and their
 * endpoint becomes a free point at its last resolved position. Groups left with fewer than one child
 * are removed too.
 */
export function deleteElements(tx, env, ids) {
  const doomed = new Set();
  for (const id of ids) {
    if (!tx.get(id)) continue;
    doomed.add(id);
    for (const d of descendants(tx, id)) doomed.add(d.id);
  }
  for (const id of doomed) {
    for (const conn of tx.bindingsTo(id)) {
      if (doomed.has(conn.id)) continue;
      const route = env.scene?.route(conn.id);
      const d = conn.data;
      const patch = {};
      if (d.start.targetId === id) {
        const p = route?.start ?? { x: d.start.x, y: d.start.y };
        patch.start = { x: p.x, y: p.y, targetId: null, anchor: null };
      }
      if (d.end.targetId === id) {
        const p = route?.end ?? { x: d.end.x, y: d.end.y };
        patch.end = { x: p.x, y: p.y, targetId: null, anchor: null };
      }
      tx.update(conn.id, { data: patch });
    }
  }
  const parents = new Set();
  for (const id of doomed) {
    const el = tx.get(id);
    if (el?.parentId && !doomed.has(el.parentId)) parents.add(el.parentId);
  }
  for (const id of doomed) if (tx.get(id)) tx.remove(id);
  for (const pid of parents) pruneGroup(tx, env, pid);
  return [...doomed];
}

function pruneGroup(tx, env, id) {
  const g = tx.get(id);
  if (!g || g.type !== "group") return;
  const kids = tx.children(id);
  if (kids.length === 0) {
    const parent = g.parentId;
    tx.remove(id);
    if (parent) pruneGroup(tx, env, parent);
  }
}

/**
 * The full set of elements that move when `ids` move: each id, all descendants. Connector free
 * endpoints move with them; bound endpoints follow their targets automatically.
 */
export function movingSet(tx, ids) {
  const out = new Set();
  for (const id of selectionRoots(tx, ids)) {
    out.add(id);
    for (const d of descendants(tx, id)) out.add(d.id);
  }
  return out;
}

export function moveElements(tx, ids, dx, dy) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
  const moving = movingSet(tx, ids);
  for (const id of moving) {
    const el = tx.get(id);
    if (!el || el.locked) continue;
    const next = translateElement(el, dx, dy, moving);
    if (next !== el) tx.replace(next);
  }
}

/** Applies precomputed element replacements (gesture commit). Skips unchanged and missing ones. */
export function replaceElements(tx, elements) {
  for (const el of elements) if (tx.get(el.id)) tx.replace(el);
}

/** Groups ids (must share a parent) into a new group placed at the top-most member's position. */
export function groupElements(tx, env, ids) {
  const roots = selectionRoots(tx, ids).map((id) => tx.get(id)).filter((el) => el && el.type !== "frame");
  if (roots.length < 2) throw new TransactionError("Select at least two elements to group");
  const parentId = roots[0].parentId;
  if (!roots.every((el) => el.parentId === parentId)) throw new TransactionError("Grouped elements must share the same parent");
  const top = roots.reduce((a, b) => (b.z > a.z ? b : a));
  const group = createElement(tx, env, "group", { parentId, z: top.z });
  const sorted = [...roots].sort((a, b) => a.z - b.z);
  sorted.forEach((el, i) => tx.update(el.id, { parentId: group.id, z: i * 1024 }));
  return group;
}

/** Dissolves groups, moving their children to the group's parent at the group's stacking position. */
export function ungroupElements(tx, env, ids) {
  const released = [];
  for (const id of ids) {
    const g = tx.get(id);
    if (!g || g.type !== "group") continue;
    const kids = sortedSiblings(tx, id);
    let below = sortedSiblings(tx, g.parentId).filter((s) => s.z < g.z).pop()?.id ?? null;
    for (const k of kids) {
      tx.update(k.id, { parentId: g.parentId, z: zAbove(tx, g.parentId, below, new Set([g.id, k.id])) });
      below = k.id;
      released.push(k.id);
    }
    tx.remove(id);
  }
  return released;
}

/**
 * Moves elements into a frame (or to the root with frameId null), keeping world position (all
 * geometry is world-space, so only parentId and z change).
 */
export function setParent(tx, env, ids, parentId) {
  if (parentId !== null) {
    const p = tx.get(parentId);
    if (!p || !env.registry.get(p.type)?.container) throw new TransactionError("Target is not a container");
  }
  for (const id of selectionRoots(tx, ids)) {
    const el = tx.get(id);
    if (!el || el.parentId === parentId || id === parentId) continue;
    if (parentId !== null && ancestors(tx, parentId).some((a) => a.id === id)) throw new TransactionError("An element cannot contain its own ancestor");
    tx.update(id, { parentId, z: zTop(tx, parentId) });
  }
}

export function setLocked(tx, ids, locked) {
  for (const id of ids) if (tx.get(id) && tx.get(id).locked !== locked) tx.update(id, { locked });
}

export function setHidden(tx, ids, hidden) {
  for (const id of ids) if (tx.get(id) && tx.get(id).hidden !== hidden) tx.update(id, { hidden });
}

export function setStyle(tx, ids, style) {
  for (const id of ids) {
    const el = tx.get(id);
    if (!el) continue;
    tx.update(id, { style });
  }
}

/**
 * Aligns or distributes elements by their world bounds.
 * mode: left | hcenter | right | top | vcenter | bottom | distribute-h | distribute-v
 * Locked elements are anchors: they define bounds but do not move.
 */
export function alignElements(tx, env, ids, mode, boundsOf) {
  const roots = selectionRoots(tx, ids).map((id) => tx.get(id)).filter(Boolean);
  if (roots.length < 2) return;
  const items = roots.map((el) => ({ el, b: boundsOf(el) }));
  const all = unionAll(items.map((i) => i.b));
  const c = center(all);
  if (mode === "distribute-h" || mode === "distribute-v") {
    if (items.length < 3) return;
    const horizontal = mode === "distribute-h";
    items.sort((a, b) => (horizontal ? a.b.minX - b.b.minX : a.b.minY - b.b.minY));
    const span = horizontal ? all.maxX - all.minX : all.maxY - all.minY;
    const used = items.reduce((s, i) => s + (horizontal ? i.b.maxX - i.b.minX : i.b.maxY - i.b.minY), 0);
    const gap = (span - used) / (items.length - 1);
    let cursor = horizontal ? all.minX : all.minY;
    for (const { el, b } of items) {
      const delta = cursor - (horizontal ? b.minX : b.minY);
      if (!el.locked && Math.abs(delta) > 1e-9) moveElements(tx, [el.id], horizontal ? delta : 0, horizontal ? 0 : delta);
      cursor += (horizontal ? b.maxX - b.minX : b.maxY - b.minY) + gap;
    }
    return;
  }
  for (const { el, b } of items) {
    if (el.locked) continue;
    let dx = 0;
    let dy = 0;
    if (mode === "left") dx = all.minX - b.minX;
    else if (mode === "right") dx = all.maxX - b.maxX;
    else if (mode === "hcenter") dx = c.x - (b.minX + b.maxX) / 2;
    else if (mode === "top") dy = all.minY - b.minY;
    else if (mode === "bottom") dy = all.maxY - b.maxY;
    else if (mode === "vcenter") dy = c.y - (b.minY + b.maxY) / 2;
    moveElements(tx, [el.id], dx, dy);
  }
}

/**
 * Clones elements (with descendants and connectors between them) with fresh ids, remapping parent
 * and binding references. Connectors bound to elements outside the copied set become free.
 * @param {object[]} source  plain elements (e.g. from clipboard), any order
 * @returns {object[]} created elements
 */
export function insertClones(tx, env, source, { dx = 0, dy = 0, parentId = null } = {}) {
  const idMap = new Map();
  for (const el of source) idMap.set(el.id, tx.newId());
  const created = [];
  const topZ = zTop(tx, parentId);
  const roots = source.filter((el) => !idMap.has(el.parentId));
  roots.sort((a, b) => a.z - b.z);
  const rootZ = new Map(roots.map((el, i) => [el.id, topZ + i * 1024]));
  const byParentFirst = orderParentsFirst(source);
  for (const el of byParentFirst) {
    const moved = translateElement(el, dx, dy, new Set(source.map((s) => s.id)));
    const clone = structuredClone(moved);
    clone.id = idMap.get(el.id);
    clone.parentId = idMap.has(el.parentId) ? idMap.get(el.parentId) : parentId;
    if (rootZ.has(el.id)) clone.z = rootZ.get(el.id);
    if (clone.type === "connector") {
      for (const end of ["start", "end"]) {
        const ep = clone.data[end];
        if (ep.targetId) {
          if (idMap.has(ep.targetId)) ep.targetId = idMap.get(ep.targetId);
          else {
            const route = env.scene?.route(el.id);
            const p = route ? route[end] : ep;
            clone.data[end] = { x: p.x + dx, y: p.y + dy, targetId: null, anchor: null };
          }
        }
      }
    }
    const normalized = normalizeElement(clone, env.registry);
    created.push(tx.create(normalized));
  }
  return created;
}

function orderParentsFirst(list) {
  const ids = new Set(list.map((e) => e.id));
  const out = [];
  const done = new Set();
  const byId = new Map(list.map((e) => [e.id, e]));
  const visit = (el, depth = 0) => {
    if (done.has(el.id) || depth > 64) return;
    if (el.parentId && ids.has(el.parentId)) visit(byId.get(el.parentId), depth + 1);
    done.add(el.id);
    out.push(el);
  };
  for (const el of list) visit(el);
  return out;
}

/** Collects elements for copy: roots, descendants, and connectors whose both ends are in the set. */
export function collectForCopy(tx, ids) {
  const set = movingSet(tx, ids);
  const out = new Map();
  for (const id of set) out.set(id, tx.get(id));
  for (const id of set) {
    for (const conn of tx.bindingsTo(id)) {
      if (out.has(conn.id)) continue;
      const s = conn.data.start.targetId;
      const e = conn.data.end.targetId;
      if ((!s || set.has(s)) && (!e || set.has(e)) && conn.parentId === null) out.set(conn.id, conn);
    }
  }
  return [...out.values()].filter(Boolean).map((el) => structuredClone(el));
}
