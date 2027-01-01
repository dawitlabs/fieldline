import { isEmpty, unionAll } from "../engine/geometry/bounds.js";
import { movingSet, txView } from "../engine/state/operations.js";

/**
 * Resolves an export scope to the element ids to draw and their world bounds.
 * scope: "all" | "selection" | {frameId}
 * Hidden elements (and descendants of hidden ones) are excluded.
 */
export function resolveScope(editor, scope = "all") {
  const store = editor.store;
  let ids;
  if (scope === "selection") ids = movingSet(txView(store), editor.selection);
  else if (scope && typeof scope === "object" && scope.frameId) {
    ids = movingSet(txView(store), [scope.frameId]);
  } else ids = new Set(store.elements.keys());
  for (const id of [...ids]) {
    const el = store.get(id);
    if (!el || editor.isEffectivelyHidden(el)) ids.delete(id);
  }
  // Connectors between included shapes come along with a selection.
  if (scope === "selection") {
    for (const id of [...ids]) {
      for (const cid of store.bindingsOf(id)) {
        const c = store.get(cid);
        if (c && !c.hidden && (!c.data.start.targetId || ids.has(c.data.start.targetId)) && (!c.data.end.targetId || ids.has(c.data.end.targetId))) ids.add(cid);
      }
    }
  }
  const order = store.paintOrder().filter((id) => ids.has(id));
  let bounds;
  if (scope && typeof scope === "object" && scope.frameId) {
    const f = store.get(scope.frameId);
    bounds = { minX: f.x, minY: f.y, maxX: f.x + f.w, maxY: f.y + f.h };
  } else bounds = unionAll(order.map((id) => editor.scene.bounds(id)).filter((b) => !isEmpty(b)));
  return { ids, order, bounds };
}

/** Frames that clip el, outermost first. */
export function clipFramesOf(store, el) {
  const out = [];
  let p = el.parentId;
  let guard = 0;
  while (p !== null && guard++ < 64) {
    const parent = store.get(p);
    if (!parent) break;
    if (parent.type === "frame" && parent.data.clip) out.unshift(parent);
    p = parent.parentId;
  }
  return out;
}
