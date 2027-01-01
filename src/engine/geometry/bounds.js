/** @typedef {{minX:number, minY:number, maxX:number, maxY:number}} Bounds */

/** @returns {Bounds} */
export const bounds = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });
export const fromRect = (x, y, w, h) => ({
  minX: Math.min(x, x + w),
  minY: Math.min(y, y + h),
  maxX: Math.max(x, x + w),
  maxY: Math.max(y, y + h),
});
export const empty = () => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
export const isEmpty = (b) => !(b.maxX >= b.minX && b.maxY >= b.minY);
export const width = (b) => b.maxX - b.minX;
export const height = (b) => b.maxY - b.minY;
export const center = (b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

export function fromPoints(points) {
  const b = empty();
  for (const p of points) extendPoint(b, p);
  return b;
}

/** Mutates b. Kept mutable because bounds accumulation runs over every point of long strokes. */
export function extendPoint(b, p) {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
  return b;
}

export function union(a, b) {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function unionAll(list) {
  let out = empty();
  for (const b of list) if (!isEmpty(b)) out = union(out, b);
  return out;
}

export const expand = (b, d) => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });

export const intersects = (a, b) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

export const contains = (outer, inner) =>
  inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;

export const containsPoint = (b, p) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

export const corners = (b) => [
  { x: b.minX, y: b.minY },
  { x: b.maxX, y: b.minY },
  { x: b.maxX, y: b.maxY },
  { x: b.minX, y: b.maxY },
];

/** Axis-aligned bounds of b after transforming its corners by matrix m. */
export function transformBounds(b, m) {
  const out = empty();
  for (const c of corners(b)) {
    extendPoint(out, { x: m[0] * c.x + m[2] * c.y + m[4], y: m[1] * c.x + m[3] * c.y + m[5] });
  }
  return out;
}

export const toRect = (b) => ({ x: b.minX, y: b.minY, w: width(b), h: height(b) });
