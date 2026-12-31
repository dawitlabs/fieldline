import { dist, dist2, EPSILON } from "./vec.js";

export function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPSILON) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function closestPointOnSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPSILON) return { point: { x: a.x, y: a.y }, t: 0 };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return { point: { x: a.x + t * dx, y: a.y + t * dy }, t };
}

export function distanceToPolyline(p, points, closed = false) {
  if (points.length === 0) return Infinity;
  if (points.length === 1) return dist(p, points[0]);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const d = distanceToSegment(p, points[i - 1], points[i]);
    if (d < best) best = d;
  }
  if (closed) best = Math.min(best, distanceToSegment(p, points[points.length - 1], points[0]));
  return best;
}

/** Even-odd ray casting. */
export function pointInPolygon(p, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** @returns {{x:number,y:number,t:number,u:number} | null} */
export function segmentIntersection(a, b, c, d) {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const denom = r.x * s.y - r.y * s.x;
  if (Math.abs(denom) < EPSILON) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / denom;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + t * r.x, y: a.y + t * r.y, t, u };
}

export function segmentIntersectsRect(a, b, r) {
  const inside = (p) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
  if (inside(a) || inside(b)) return true;
  const c = [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ];
  for (let i = 0; i < 4; i++) if (segmentIntersection(a, b, c[i], c[(i + 1) % 4])) return true;
  return false;
}

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i]);
  return total;
}

/** Point and tangent angle at fraction t (0..1) of the polyline's length. */
export function pointAlongPolyline(points, t) {
  if (points.length === 0) return { x: 0, y: 0, angle: 0 };
  if (points.length === 1) return { ...points[0], angle: 0 };
  const total = polylineLength(points);
  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = dist(a, b);
    if (target <= seg || i === points.length - 1) {
      const k = seg < EPSILON ? 0 : Math.min(1, target / seg);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, angle: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    target -= seg;
  }
  return { ...points[points.length - 1], angle: 0 };
}

export function cubicAt(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

export function quadAt(p0, p1, p2, t) {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

/**
 * Flattens a cubic into a polyline with a segment count chosen from the control polygon length,
 * so hit testing has bounded cost and bounded error (no recursion).
 */
export function flattenCubic(p0, p1, p2, p3, tolerance = 0.5) {
  const hull = dist(p0, p1) + dist(p1, p2) + dist(p2, p3);
  const steps = Math.max(2, Math.min(256, Math.ceil(Math.sqrt(hull / Math.max(tolerance, 0.01)) * 2)));
  const out = [];
  for (let i = 0; i <= steps; i++) out.push(cubicAt(p0, p1, p2, p3, i / steps));
  return out;
}

/** Ramer–Douglas–Peucker, iterative to avoid stack overflow on very long strokes. */
export function simplify(points, tolerance) {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxD = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(points[i], points[first], points[last]);
      if (d > maxD) {
        maxD = d;
        index = i;
      }
    }
    if (index !== -1 && maxD > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/**
 * Converts a point list into cubic segments with a centripetal-like Catmull-Rom spline.
 * Returns [{c1, c2, to}] starting from points[0].
 */
export function smoothCurve(points, tension = 0.5) {
  const segs = [];
  if (points.length < 2) return segs;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const k = tension / 3;
    segs.push({
      c1: { x: p1.x + (p2.x - p0.x) * k, y: p1.y + (p2.y - p0.y) * k },
      c2: { x: p2.x - (p3.x - p1.x) * k, y: p2.y - (p3.y - p1.y) * k },
      to: { x: p2.x, y: p2.y },
    });
  }
  return segs;
}

/** Drops consecutive points closer than minDistance; always keeps the last point. */
export function dedupe(points, minDistance) {
  if (points.length < 2) return points.slice();
  const out = [points[0]];
  const md2 = minDistance * minDistance;
  for (let i = 1; i < points.length - 1; i++) if (dist2(points[i], out[out.length - 1]) >= md2) out.push(points[i]);
  out.push(points[points.length - 1]);
  return out;
}

export function regularPolygon(cx, cy, rx, ry, sides, startAngle = -Math.PI / 2) {
  const out = [];
  for (let i = 0; i < sides; i++) {
    const a = startAngle + (i * Math.PI * 2) / sides;
    out.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return out;
}

/**
 * Radial distance from p to an axis-aligned ellipse outline. It overestimates the true normal
 * distance on very flat ellipses, which only makes stroke hit slop slightly stricter there.
 */
export function ellipseOutlineDistance(p, cx, cy, rx, ry) {
  if (rx < EPSILON || ry < EPSILON) return distanceToSegment(p, { x: cx - rx, y: cy - ry }, { x: cx + rx, y: cy + ry });
  return dist(p, ellipseRayHit(cx, cy, rx, ry, p));
}

export function pointInEllipse(p, cx, cy, rx, ry) {
  if (rx < EPSILON || ry < EPSILON) return false;
  return ((p.x - cx) / rx) ** 2 + ((p.y - cy) / ry) ** 2 <= 1;
}

/** Point where a ray from the ellipse center towards `toward` meets the ellipse outline. */
export function ellipseRayHit(cx, cy, rx, ry, toward) {
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) return { x: cx + rx, y: cy };
  const t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
  return { x: cx + dx * t, y: cy + dy * t };
}

/** Point where a ray from the polygon interior point `from` towards `toward` exits the polygon. */
export function polygonRayHit(points, from, toward) {
  const far = { x: from.x + (toward.x - from.x) * 1e6, y: from.y + (toward.y - from.y) * 1e6 };
  let best = null;
  for (let i = 0; i < points.length; i++) {
    const hit = segmentIntersection(from, far, points[i], points[(i + 1) % points.length]);
    if (hit && (!best || hit.t < best.t)) best = hit;
  }
  return best ? { x: best.x, y: best.y } : { x: from.x, y: from.y };
}
