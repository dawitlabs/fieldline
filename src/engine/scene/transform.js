import { normalizeAngle, rotate } from "../geometry/vec.js";
import { elementMatrix, toLocal } from "./geometry.js";
import { apply } from "../geometry/matrix.js";

/**
 * Pure element transforms. Every gesture derives its result from the gesture-start elements and
 * the current pointer, never from the previous frame, so repeated samples cannot accumulate drift.
 */

const MIN_SIZE = 1;

function moveEndpoint(ep, dx, dy, moved) {
  if (ep.targetId && !moved?.has?.(ep.targetId)) return ep;
  return { ...ep, x: ep.x + dx, y: ep.y + dy };
}

/** Translates one element. Connector endpoints bound to elements outside `movedIds` stay bound and unchanged. */
export function translateElement(el, dx, dy, movedIds = null) {
  if (el.type === "connector") {
    const d = el.data;
    const startFree = !d.start.targetId || movedIds?.has(d.start.targetId);
    const endFree = !d.end.targetId || movedIds?.has(d.end.targetId);
    return {
      ...el,
      data: {
        ...d,
        start: moveEndpoint(d.start, dx, dy, movedIds),
        end: moveEndpoint(d.end, dx, dy, movedIds),
        waypoints: startFree || endFree ? d.waypoints.map((p) => ({ x: p.x + dx, y: p.y + dy })) : d.waypoints,
      },
    };
  }
  if (el.type === "group") return el;
  return { ...el, x: el.x + dx, y: el.y + dy };
}

/** Rotates an element by `angle` around world `pivot`. */
export function rotateElement(el, angle, pivot) {
  if (el.type === "connector") {
    const d = el.data;
    const r = (ep) => (ep.targetId ? ep : { ...ep, ...rotate(ep, angle, pivot) });
    return { ...el, data: { ...d, start: r(d.start), end: r(d.end), waypoints: d.waypoints.map((p) => rotate(p, angle, pivot)) } };
  }
  if (el.type === "group" || el.type === "frame") return el;
  const c = rotate({ x: el.x + el.w / 2, y: el.y + el.h / 2 }, angle, pivot);
  return { ...el, x: c.x - el.w / 2, y: c.y - el.h / 2, rotation: normalizeAngle(el.rotation + angle) };
}

function scalePoints(points, stride, sx, sy) {
  const out = points.slice();
  for (let i = 0; i < out.length; i += stride) {
    out[i] *= sx;
    out[i + 1] *= sy;
  }
  return out;
}

/** Returns el with a new local size, scaling path/freehand points and anchoring at its local top-left. */
function withSize(el, w, h) {
  const sx = el.w > 1e-9 ? w / el.w : 1;
  const sy = el.h > 1e-9 ? h / el.h : 1;
  const next = { ...el, w, h };
  if (el.type === "path") next.data = { ...el.data, points: scalePoints(el.data.points, 2, sx, sy) };
  else if (el.type === "freehand") next.data = { ...el.data, points: scalePoints(el.data.points, 3, sx, sy) };
  return next;
}

export const HANDLES = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

/**
 * Resizes a single element by dragging `handle` to world point `pointer`.
 * Works in the element's own rotated frame; the opposite handle stays fixed in world space
 * (or the center, with fromCenter). Crossing the anchor flips the element.
 */
export function resizeElement(start, handle, pointer, { keepAspect = false, fromCenter = false, allowFlip = true } = {}) {
  const [hx, hy] = HANDLES[handle];
  const p = toLocal(start, pointer);
  if (!Number.isFinite(p.x)) return start;
  const { w, h } = start;
  const ax = fromCenter || !hx ? w / 2 : hx < 0 ? w : 0;
  const ay = fromCenter || !hy ? h / 2 : hy < 0 ? h : 0;
  const dx = p.x - ax;
  const dy = p.y - ay;
  const k = fromCenter ? 2 : 1;
  let ex = hx ? Math.abs(dx) * k : w;
  let ey = hy ? Math.abs(dy) * k : h;
  if (keepAspect && w > 1e-9 && h > 1e-9) {
    if (hx && hy) {
      const s = Math.max(ex / w, ey / h);
      ex = w * s;
      ey = h * s;
    } else if (hx) ey = (h * ex) / w;
    else ex = (w * ey) / h;
  }
  ex = Math.max(ex, w === 0 ? 0 : MIN_SIZE);
  ey = Math.max(ey, h === 0 ? 0 : MIN_SIZE);
  const flipX = hx !== 0 && !fromCenter && dx !== 0 && Math.sign(dx) !== hx;
  const flipY = hy !== 0 && !fromCenter && dy !== 0 && Math.sign(dy) !== hy;
  const minX = fromCenter || !hx ? ax - ex / 2 : dx >= 0 ? ax : ax - ex;
  const minY = fromCenter || !hy ? ay - ey / 2 : dy >= 0 ? ay : ay - ey;
  const worldCenter = apply(elementMatrix(start), { x: minX + ex / 2, y: minY + ey / 2 });
  const next = withSize(start, ex, ey);
  next.x = worldCenter.x - ex / 2;
  next.y = worldCenter.y - ey / 2;
  if (allowFlip) {
    if (flipX) next.flipX = !start.flipX;
    if (flipY) next.flipY = !start.flipY;
  }
  if (start.type === "text" && hx !== 0 && hy === 0) next.data = { ...next.data, autoWidth: false };
  if (start.type === "text" && hx !== 0 && hy !== 0 && start.h > 0) {
    next.style = { ...start.style, fontSize: Math.max(4, Math.min(512, Math.round(start.style.fontSize * (ey / start.h) * 10) / 10)) };
  }
  return next;
}

/**
 * Scales an element relative to a world anchor by (sx, sy): used for multi-selection resize.
 * Rotated elements keep their rotation; their local size scales by the axis factors when roughly
 * axis aligned, otherwise uniformly by sqrt(sx*sy) to avoid shearing.
 */
export function scaleElement(el, anchor, sx, sy) {
  const map = (p) => ({ x: anchor.x + (p.x - anchor.x) * sx, y: anchor.y + (p.y - anchor.y) * sy });
  if (el.type === "connector") {
    const d = el.data;
    const m = (ep) => (ep.targetId ? ep : { ...ep, ...map(ep) });
    return { ...el, data: { ...d, start: m(d.start), end: m(d.end), waypoints: d.waypoints.map(map) } };
  }
  if (el.type === "group") return el;
  const c = map({ x: el.x + el.w / 2, y: el.y + el.h / 2 });
  const quarter = Math.abs(Math.sin(el.rotation * 2)) < 1e-6;
  const swapped = quarter && Math.abs(Math.sin(el.rotation)) > 0.5;
  let fx = Math.abs(sx);
  let fy = Math.abs(sy);
  if (!quarter) fx = fy = Math.sqrt(fx * fy);
  else if (swapped) [fx, fy] = [fy, fx];
  const next = withSize(el, Math.max(el.w * fx, el.w === 0 ? 0 : MIN_SIZE), Math.max(el.h * fy, el.h === 0 ? 0 : MIN_SIZE));
  next.x = c.x - next.w / 2;
  next.y = c.y - next.h / 2;
  if (sx < 0) next.flipX = !el.flipX;
  if (sy < 0) next.flipY = !el.flipY;
  if ((el.type === "text" || el.type === "sticky") && fx === fy) {
    next.style = { ...el.style, fontSize: Math.max(4, Math.min(512, Math.round(el.style.fontSize * fx * 10) / 10)) };
  }
  return next;
}

/** Mirrors an element across a vertical (axis "x") or horizontal line through `pivot`. */
export function flipElement(el, axis, pivot) {
  if (el.type === "connector") {
    const d = el.data;
    const m = (p) => (axis === "x" ? { x: 2 * pivot.x - p.x, y: p.y } : { x: p.x, y: 2 * pivot.y - p.y });
    const ep = (e) => (e.targetId ? e : { ...e, ...m(e) });
    return { ...el, data: { ...d, start: ep(d.start), end: ep(d.end), waypoints: d.waypoints.map(m) } };
  }
  if (el.type === "group" || el.type === "frame") return el;
  const c = { x: el.x + el.w / 2, y: el.y + el.h / 2 };
  const nc = axis === "x" ? { x: 2 * pivot.x - c.x, y: c.y } : { x: c.x, y: 2 * pivot.y - c.y };
  return {
    ...el,
    x: nc.x - el.w / 2,
    y: nc.y - el.h / 2,
    rotation: normalizeAngle(-el.rotation),
    flipX: axis === "x" ? !el.flipX : el.flipX,
    flipY: axis === "y" ? !el.flipY : el.flipY,
  };
}
