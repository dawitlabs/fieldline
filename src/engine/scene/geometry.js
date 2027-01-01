import { empty, expand, extendPoint, fromRect, isEmpty, transformBounds, union } from "../geometry/bounds.js";
import { flatten } from "../geometry/commands.js";
import { apply, compose, invert, rotation, scaling, translation } from "../geometry/matrix.js";
import { distanceToPolyline, pointInPolygon, segmentIntersection } from "../geometry/path.js";

/**
 * Element transform: local box space (0..w, 0..h) to world.
 *   world = T(x + w/2, y + h/2) · R(rotation) · S(flip) · T(-w/2, -h/2) · local
 * Rotation and flips pivot on the box center, so rotating never moves the visual center.
 */
export function elementMatrix(el) {
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  return compose(
    translation(cx, cy),
    rotation(el.rotation),
    scaling(el.flipX ? -1 : 1, el.flipY ? -1 : 1),
    translation(-el.w / 2, -el.h / 2),
  );
}

export const elementCenter = (el) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 });

export function toLocal(el, worldPoint) {
  const inv = invert(elementMatrix(el));
  return inv ? apply(inv, worldPoint) : { x: NaN, y: NaN };
}

export const toWorld = (el, localPoint) => apply(elementMatrix(el), localPoint);

const geometryCache = new WeakMap();
const flatCache = new WeakMap();

/** Definition geometry for an element, cached per immutable element object. */
export function localGeometry(el, registry) {
  let g = geometryCache.get(el);
  if (g === undefined) {
    g = registry.get(el.type)?.geometry?.(el) ?? null;
    geometryCache.set(el, g);
  }
  return g;
}

/** Flattened polylines of the element's outline, stroke and decorations in local space. */
export function flatGeometry(el, registry) {
  let f = flatCache.get(el);
  if (f === undefined) {
    const g = localGeometry(el, registry);
    if (!g) f = null;
    else {
      const outline = g.outline ? flatten(g.outline) : [];
      const stroke = g.stroke ? (g.stroke === g.outline ? outline : flatten(g.stroke)) : [];
      const extra = (g.extra ?? []).flatMap((x) => flatten(x.commands));
      const b = empty();
      for (const sp of [...outline, ...stroke, ...extra]) for (const p of sp.points) extendPoint(b, p);
      if (g.text && el.text) {
        extendPoint(b, { x: g.text.x, y: g.text.y });
        extendPoint(b, { x: g.text.x + g.text.w, y: g.text.y + g.text.h });
      }
      f = { outline, stroke, extra, bounds: b, filled: Boolean(g.fill) && el.style.fill !== "transparent", open: Boolean(g.open) };
    }
    flatCache.set(el, f);
  }
  return f;
}

/** Local-space bounds including stroke half-width and decorations. */
export function localBounds(el, registry) {
  const f = flatGeometry(el, registry);
  let b = f && !isEmpty(f.bounds) ? f.bounds : fromRect(0, 0, el.w, el.h);
  b = union(b, fromRect(0, 0, el.w, el.h));
  const sw = el.style.strokeWidth || 0;
  const freehandPad = el.type === "freehand" ? sw * (el.data.highlighter ? 4 : 1.5) : 0;
  return expand(b, sw / 2 + freehandPad + 1);
}

/** World AABB of a box-type element (not connectors or groups; see SceneIndex.bounds). */
export function boxWorldBounds(el, registry) {
  return transformBounds(localBounds(el, registry), elementMatrix(el));
}

/** Rotated box corners in world space, for selection outlines and fit. */
export function worldCorners(el) {
  const m = elementMatrix(el);
  return [
    apply(m, { x: 0, y: 0 }),
    apply(m, { x: el.w, y: 0 }),
    apply(m, { x: el.w, y: el.h }),
    apply(m, { x: 0, y: el.h }),
  ];
}

/**
 * Narrow-phase hit test of a box-type element.
 * @param {number} tolerance  world units of slop around strokes
 * @returns {"fill"|"stroke"|"text"|null}
 */
export function hitTestBox(el, worldPoint, tolerance, registry, { fillHitsEmpty = true } = {}) {
  const local = toLocal(el, worldPoint);
  if (!Number.isFinite(local.x)) return null;
  const f = flatGeometry(el, registry);
  const sw = (el.style.strokeWidth || 0) / 2;
  if (!f) {
    return local.x >= -tolerance && local.y >= -tolerance && local.x <= el.w + tolerance && local.y <= el.h + tolerance ? "fill" : null;
  }
  const strokeTol = tolerance + sw + (el.type === "freehand" ? sw * (el.data.highlighter ? 4 : 1) : 0);
  for (const sp of [...f.stroke, ...f.extra]) {
    if (distanceToPolyline(local, sp.points, sp.closed) <= strokeTol) return "stroke";
  }
  if (!f.open) {
    for (const sp of f.outline) {
      if (sp.closed && pointInPolygon(local, sp.points)) {
        if (f.filled || fillHitsEmpty || el.text) return "fill";
      }
    }
  }
  const g = localGeometry(el, registry);
  if (g?.text && el.text) {
    const t = g.text;
    if (local.x >= t.x && local.x <= t.x + t.w && local.y >= t.y && local.y <= t.y + t.h) return "text";
  }
  if (el.type === "text" || el.type === "image") {
    if (local.x >= 0 && local.y >= 0 && local.x <= el.w && local.y <= el.h) return "fill";
  }
  return null;
}

/** True when the element's actual geometry touches world rectangle r (for intersect marquee). */
export function boxIntersectsRect(el, r, registry) {
  const corners = [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ];
  const m = elementMatrix(el);
  const f = flatGeometry(el, registry);
  const polys = f ? [...f.outline, ...f.stroke] : [];
  for (const sp of polys) {
    const pts = sp.points.map((p) => apply(m, p));
    for (const p of pts) if (p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY) return true;
    const n = sp.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      for (let k = 0; k < 4; k++) if (segmentIntersection(a, b, corners[k], corners[(k + 1) % 4])) return true;
    }
    if (sp.closed && !f.open && pointInPolygon(corners[0], pts)) return true;
  }
  return false;
}

/**
 * World point on target's outline for a connector endpoint.
 * anchor {nx, ny}: fixed point in the target's local box.
 * anchor null: floating, where the ray from the target center toward `toward` leaves the outline.
 */
export function anchorPoint(target, anchor, toward, registry) {
  if (anchor) return toWorld(target, { x: anchor.nx * target.w, y: anchor.ny * target.h });
  const c = elementCenter(target);
  if (!toward || (Math.abs(toward.x - c.x) < 1e-9 && Math.abs(toward.y - c.y) < 1e-9)) return c;
  const localC = { x: target.w / 2, y: target.h / 2 };
  const localT = toLocal(target, toward);
  const f = flatGeometry(target, registry);
  const far = { x: localC.x + (localT.x - localC.x) * 1e4, y: localC.y + (localT.y - localC.y) * 1e4 };
  let best = null;
  for (const sp of f?.outline ?? []) {
    const n = sp.closed ? sp.points.length : sp.points.length - 1;
    for (let i = 0; i < n; i++) {
      const hit = segmentIntersection(localC, far, sp.points[i], sp.points[(i + 1) % sp.points.length]);
      if (hit && (!best || hit.t > best.t)) best = hit;
    }
  }
  if (!best) return c;
  return toWorld(target, { x: best.x, y: best.y });
}

/** Outward unit normal of a local anchor, used to choose the exit direction of orthogonal routes. */
export function anchorDirection(target, worldPoint) {
  const local = toLocal(target, worldPoint);
  const dx = local.x / Math.max(target.w, 1e-9) - 0.5;
  const dy = local.y / Math.max(target.h, 1e-9) - 0.5;
  let d;
  if (Math.abs(dx) >= Math.abs(dy)) d = { x: Math.sign(dx) || 1, y: 0 };
  else d = { x: 0, y: Math.sign(dy) || 1 };
  const m = elementMatrix(target);
  const o = apply(m, { x: 0, y: 0 });
  const t = apply(m, d);
  const v = { x: t.x - o.x, y: t.y - o.y };
  const len = Math.hypot(v.x, v.y) || 1;
  const nx = v.x / len;
  const ny = v.y / len;
  return Math.abs(nx) >= Math.abs(ny) ? { x: Math.sign(nx), y: 0 } : { x: 0, y: Math.sign(ny) };
}
