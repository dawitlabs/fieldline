/**
 * Sibling order uses numeric z keys (see docs/decisions/0003-order-keys.md). Inserting between two
 * keys takes the midpoint; when the gap falls below MIN_GAP the siblings are renumbered in the same
 * transaction, so precision never silently collapses two keys into one.
 */
export const Z_STEP = 1024;
export const MIN_GAP = 1e-6;

export function sortedSiblings(tx, parentId) {
  return tx.children(parentId).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
}

export function zTop(tx, parentId) {
  const sibs = sortedSiblings(tx, parentId);
  return sibs.length ? sibs[sibs.length - 1].z + Z_STEP : 0;
}

export function zBottom(tx, parentId) {
  const sibs = sortedSiblings(tx, parentId);
  return sibs.length ? sibs[0].z - Z_STEP : 0;
}

/** Renumbers siblings of parentId with even spacing, preserving order. */
export function renumber(tx, parentId) {
  sortedSiblings(tx, parentId).forEach((el, i) => {
    if (el.z !== i * Z_STEP) tx.update(el.id, { z: i * Z_STEP });
  });
}

/** z key that places an element directly above `below` (or at bottom when below is null). */
export function zAbove(tx, parentId, belowId, excludeIds = new Set()) {
  const sibs = sortedSiblings(tx, parentId).filter((s) => !excludeIds.has(s.id));
  const i = belowId === null ? -1 : sibs.findIndex((s) => s.id === belowId);
  const lo = i >= 0 ? sibs[i].z : (sibs[0]?.z ?? 0) - Z_STEP * 2;
  const hi = sibs[i + 1]?.z ?? lo + Z_STEP * 2;
  if (hi - lo < MIN_GAP * 4) {
    renumber(tx, parentId);
    return zAbove(tx, parentId, belowId, excludeIds);
  }
  return (lo + hi) / 2;
}

/**
 * Reorders selected siblings. mode: front | back | forward | backward.
 * Selection keeps its relative order. Works per parent.
 */
export function reorder(tx, ids, mode) {
  const byParent = new Map();
  for (const id of ids) {
    const el = tx.get(id);
    if (!el) continue;
    if (!byParent.has(el.parentId)) byParent.set(el.parentId, []);
    byParent.get(el.parentId).push(el.id);
  }
  for (const [parentId, list] of byParent) {
    const selected = new Set(list);
    const sibs = sortedSiblings(tx, parentId);
    let order = sibs.map((s) => s.id);
    if (mode === "front") order = [...order.filter((id) => !selected.has(id)), ...order.filter((id) => selected.has(id))];
    else if (mode === "back") order = [...order.filter((id) => selected.has(id)), ...order.filter((id) => !selected.has(id))];
    else if (mode === "forward") {
      for (let i = order.length - 2; i >= 0; i--) {
        if (selected.has(order[i]) && !selected.has(order[i + 1])) [order[i], order[i + 1]] = [order[i + 1], order[i]];
      }
    } else if (mode === "backward") {
      for (let i = 1; i < order.length; i++) {
        if (selected.has(order[i]) && !selected.has(order[i - 1])) [order[i], order[i - 1]] = [order[i - 1], order[i]];
      }
    }
    order.forEach((id, i) => {
      const z = i * Z_STEP;
      if (tx.get(id).z !== z) tx.update(id, { z });
    });
  }
}

/** Moves `id` in its sibling list to sit immediately above `belowId` (null = bottom). Used by outline drag. */
export function placeAbove(tx, id, belowId) {
  const el = tx.get(id);
  const z = zAbove(tx, el.parentId, belowId, new Set([id]));
  tx.update(id, { z });
}
