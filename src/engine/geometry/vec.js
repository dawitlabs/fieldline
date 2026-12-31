/** @typedef {{x:number, y:number}} Vec */

export const EPSILON = 1e-9;

/** @returns {Vec} */
export const vec = (x = 0, y = 0) => ({ x, y });
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a, s) => ({ x: a.x * s, y: a.y * s });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const cross = (a, b) => a.x * b.y - a.y * b.x;
export const len = (a) => Math.hypot(a.x, a.y);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const angleOf = (a) => Math.atan2(a.y, a.x);

export function normalize(a) {
  const l = len(a);
  return l < EPSILON ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function rotate(p, angle, origin = { x: 0, y: 0 }) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { x: origin.x + dx * c - dy * s, y: origin.y + dx * s + dy * c };
}

export const isFiniteVec = (p) => p != null && Number.isFinite(p.x) && Number.isFinite(p.y);

/** Wraps an angle into [0, 2π). */
export function normalizeAngle(a) {
  const t = Math.PI * 2;
  const r = a % t;
  return r < 0 ? r + t : r;
}

export function snapAngle(a, step) {
  return Math.round(a / step) * step;
}

/** Relative-tolerance comparison: absolute epsilon breaks down at large world coordinates. */
export function nearlyEqual(a, b, tolerance = 1e-9) {
  return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
}
