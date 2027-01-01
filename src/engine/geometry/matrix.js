/**
 * 2D affine matrices in canvas order [a, b, c, d, e, f]:
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 * @typedef {[number, number, number, number, number, number]} Matrix
 */

/** @returns {Matrix} */
export const identity = () => [1, 0, 0, 1, 0, 0];
export const translation = (tx, ty) => [1, 0, 0, 1, tx, ty];
export const scaling = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];
export function rotation(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [c, s, -s, c, 0, 0];
}

/** Returns m1 · m2 (apply m2 first, then m1). */
export function multiply(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Composes matrices so the last argument is applied first, like a canvas transform stack. */
export function compose(...ms) {
  return ms.reduce((acc, m) => multiply(acc, m), identity());
}

export const determinant = (m) => m[0] * m[3] - m[1] * m[2];

/**
 * @returns {Matrix | null} null when the matrix is singular or non-finite; callers must handle it
 * instead of producing NaN geometry.
 */
export function invert(m) {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const [a, b, c, d, e, f] = m;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply(m, p) {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Applies only the linear part, for direction vectors. */
export function applyVector(m, v) {
  return { x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y };
}

export const isFiniteMatrix = (m) => Array.isArray(m) && m.length === 6 && m.every(Number.isFinite);
