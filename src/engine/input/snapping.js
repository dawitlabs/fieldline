import { expand, isEmpty } from "../geometry/bounds.js";

export const SNAP_PX = 6;

const xsOf = (b) => [b.minX, (b.minX + b.maxX) / 2, b.maxX];
const ysOf = (b) => [b.minY, (b.minY + b.maxY) / 2, b.maxY];

/** Bounds of nearby snap targets: visible, unselected, non-connector elements around region. */
function candidates(editor, region, exclude) {
  const out = [];
  for (const id of editor.scene.query(region)) {
    if (exclude.has(id)) continue;
    const el = editor.store.get(id);
    if (!el || el.type === "connector" || el.type === "group" || editor.isEffectivelyHidden(el)) continue;
    const b = editor.scene.bounds(id);
    if (!isEmpty(b)) out.push({ id, b });
    if (out.length > 400) break;
  }
  out.sort((a, b) => (a.id < b.id ? -1 : 1));
  return out;
}

function bestAxis(moving, targets, threshold) {
  let best = null;
  for (const m of moving) {
    for (const t of targets) {
      const d = t.v - m;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d) - 1e-9)) best = { d, v: t.v, b: t.b };
    }
  }
  return best;
}

/**
 * Snaps a translation of the selection. Returns the adjusted delta and guide segments for display.
 * Grid snapping aligns the selection's top-left; object snapping aligns edges and centers.
 */
export function snapMove(editor, exclude, startBounds, dx, dy, { disabled = false } = {}) {
  if (disabled || isEmpty(startBounds)) return { dx, dy, guides: [] };
  const zoom = editor.camera.zoom;
  const thr = SNAP_PX / zoom;
  const moved = { minX: startBounds.minX + dx, minY: startBounds.minY + dy, maxX: startBounds.maxX + dx, maxY: startBounds.maxY + dy };
  let ndx = dx;
  let ndy = dy;
  const guides = [];
  if (editor.prefs.snapToGrid) {
    const g = editor.prefs.gridSize;
    ndx += Math.round(moved.minX / g) * g - moved.minX;
    ndy += Math.round(moved.minY / g) * g - moved.minY;
  }
  if (editor.prefs.snapToObjects) {
    const region = expand(moved, Math.max(thr * 40, 400 / zoom));
    const cands = candidates(editor, region, exclude);
    const tx = cands.flatMap((c) => xsOf(c.b).map((v) => ({ v, b: c.b })));
    const ty = cands.flatMap((c) => ysOf(c.b).map((v) => ({ v, b: c.b })));
    const cur = { minX: startBounds.minX + ndx, minY: startBounds.minY + ndy, maxX: startBounds.maxX + ndx, maxY: startBounds.maxY + ndy };
    const bx = bestAxis(xsOf(cur), tx, thr);
    const by = bestAxis(ysOf(cur), ty, thr);
    if (bx) ndx += bx.d;
    if (by) ndy += by.d;
    const fin = { minX: startBounds.minX + ndx, minY: startBounds.minY + ndy, maxX: startBounds.maxX + ndx, maxY: startBounds.maxY + ndy };
    if (bx) guides.push({ a: { x: bx.v, y: Math.min(fin.minY, bx.b.minY) }, b: { x: bx.v, y: Math.max(fin.maxY, bx.b.maxY) } });
    if (by) guides.push({ a: { x: Math.min(fin.minX, by.b.minX), y: by.v }, b: { x: Math.max(fin.maxX, by.b.maxX), y: by.v } });
  }
  return { dx: ndx, dy: ndy, guides };
}

/** Snaps a single world point (creation corners, resize handles, line vertices). */
export function snapPoint(editor, p, exclude = new Set(), { disabled = false } = {}) {
  if (disabled) return { p, guides: [] };
  const zoom = editor.camera.zoom;
  const thr = SNAP_PX / zoom;
  let x = p.x;
  let y = p.y;
  const guides = [];
  if (editor.prefs.snapToGrid) {
    const g = editor.prefs.gridSize;
    x = Math.round(x / g) * g;
    y = Math.round(y / g) * g;
  }
  if (editor.prefs.snapToObjects) {
    const region = { minX: x - 400 / zoom, minY: y - 400 / zoom, maxX: x + 400 / zoom, maxY: y + 400 / zoom };
    const cands = candidates(editor, region, exclude);
    const bx = bestAxis([x], cands.flatMap((c) => xsOf(c.b).map((v) => ({ v, b: c.b }))), thr);
    const by = bestAxis([y], cands.flatMap((c) => ysOf(c.b).map((v) => ({ v, b: c.b }))), thr);
    if (bx) {
      x = bx.v;
      guides.push({ a: { x, y: Math.min(y, bx.b.minY) }, b: { x, y: Math.max(y, bx.b.maxY) } });
    }
    if (by) {
      y = by.v;
      guides.push({ a: { x: Math.min(x, by.b.minX), y }, b: { x: Math.max(x, by.b.maxX), y } });
    }
  }
  return { p: { x, y }, guides };
}
