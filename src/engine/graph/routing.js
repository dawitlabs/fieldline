import { anchorDirection, anchorPoint, elementCenter, toWorld } from "../scene/geometry.js";

export const ROUTE_STUB = 24;
export const OBSTACLE_PAD = 16;
const BEND_PENALTY = 40;
const MAX_AXIS_CANDIDATES = 48;
const MAX_EXPANSIONS = 6000;

/**
 * @typedef {{x:number,y:number}} Pt
 * @typedef {{points: Pt[], curve: null | Array<{c1:Pt,c2:Pt,to:Pt}>, start: Pt, end: Pt, fallback?: boolean}} Route
 */

const SIDES = [
  { nx: 0.5, ny: 0 },
  { nx: 1, ny: 0.5 },
  { nx: 0.5, ny: 1 },
  { nx: 0, ny: 0.5 },
];

function refPoint(ep, get, registry) {
  if (!ep.targetId) return { x: ep.x, y: ep.y };
  const t = get(ep.targetId);
  if (!t) return { x: ep.x, y: ep.y };
  return ep.anchor ? anchorPoint(t, ep.anchor, null, registry) : elementCenter(t);
}

/** Side midpoint of target that faces `toward` best, for orthogonal floating attachments. */
function facingSide(target, toward) {
  let best = SIDES[0];
  let bestScore = -Infinity;
  const c = elementCenter(target);
  for (const s of SIDES) {
    const p = toWorld(target, { x: s.nx * target.w, y: s.ny * target.h });
    const v = { x: p.x - c.x, y: p.y - c.y };
    const d = { x: toward.x - c.x, y: toward.y - c.y };
    const lv = Math.hypot(v.x, v.y) || 1;
    const ld = Math.hypot(d.x, d.y) || 1;
    const score = (v.x * d.x + v.y * d.y) / (lv * ld);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

/**
 * When two unrotated shapes face each other on opposite sides and their extents overlap, slide
 * both floating attachments to the middle of the overlap so the connector is one straight
 * segment instead of a tiny elbow.
 */
function alignFacingSides(a, b, sa, sb) {
  const MIN_OVERLAP = 8;
  const horizontal = sa.ny === 0.5 && sb.ny === 0.5 && sa.nx !== sb.nx;
  const vertical = sa.nx === 0.5 && sb.nx === 0.5 && sa.ny !== sb.ny;
  if (horizontal) {
    const lo = Math.max(a.y, b.y);
    const hi = Math.min(a.y + a.h, b.y + b.h);
    if (hi - lo < MIN_OVERLAP) return null;
    const y = (lo + hi) / 2;
    return [{ x: a.x + sa.nx * a.w, y }, { x: b.x + sb.nx * b.w, y }];
  }
  if (vertical) {
    const lo = Math.max(a.x, b.x);
    const hi = Math.min(a.x + a.w, b.x + b.w);
    if (hi - lo < MIN_OVERLAP) return null;
    const x = (lo + hi) / 2;
    return [{ x, y: a.y + sa.ny * a.h }, { x, y: b.y + sb.ny * b.h }];
  }
  return null;
}

/**
 * Resolves both endpoints in world space.
 * @returns {{start: Pt, end: Pt, startTarget: object|null, endTarget: object|null, startDir: Pt|null, endDir: Pt|null}}
 */
export function resolveEndpoints(conn, get, registry) {
  const d = conn.data;
  const st = d.start.targetId ? get(d.start.targetId) : null;
  const et = d.end.targetId ? get(d.end.targetId) : null;
  const firstWp = d.waypoints[0];
  const lastWp = d.waypoints[d.waypoints.length - 1];
  const towardStart = firstWp ?? refPoint(d.end, get, registry);
  const towardEnd = lastWp ?? refPoint(d.start, get, registry);
  const ortho = d.route === "orthogonal";
  let startAnchor = d.start.anchor;
  let endAnchor = d.end.anchor;
  if (ortho && st && !startAnchor) startAnchor = facingSide(st, towardStart);
  if (ortho && et && !endAnchor) endAnchor = facingSide(et, towardEnd);
  let start = st ? anchorPoint(st, startAnchor, towardStart, registry) : { x: d.start.x, y: d.start.y };
  let end = et ? anchorPoint(et, endAnchor, towardEnd, registry) : { x: d.end.x, y: d.end.y };
  if (ortho && st && et && st !== et && !d.start.anchor && !d.end.anchor && !d.waypoints.length && st.rotation === 0 && et.rotation === 0 && !st.flipX && !st.flipY && !et.flipX && !et.flipY) {
    const aligned = alignFacingSides(st, et, startAnchor, endAnchor);
    if (aligned) [start, end] = aligned;
  }
  return {
    start,
    end,
    startTarget: st,
    endTarget: et,
    startDir: st ? anchorDirection(st, start) : null,
    endDir: et ? anchorDirection(et, end) : null,
  };
}

function dedupePoints(points) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - p.x) > 1e-6 || Math.abs(last.y - p.y) > 1e-6) out.push(p);
  }
  const res = [];
  for (const p of out) {
    if (res.length >= 2) {
      const a = res[res.length - 2];
      const b = res[res.length - 1];
      const collinear = (Math.abs(a.x - b.x) < 1e-6 && Math.abs(b.x - p.x) < 1e-6) || (Math.abs(a.y - b.y) < 1e-6 && Math.abs(b.y - p.y) < 1e-6);
      if (collinear) {
        res[res.length - 1] = p;
        continue;
      }
    }
    res.push(p);
  }
  return res;
}

/** Elbow between a and b; horizontalFirst picks which axis moves first. */
function elbow(a, b, horizontalFirst) {
  return horizontalFirst ? [a, { x: b.x, y: a.y }, b] : [a, { x: a.x, y: b.y }, b];
}

function rectContainsStrict(r, p) {
  return p.x > r.minX + 1e-6 && p.x < r.maxX - 1e-6 && p.y > r.minY + 1e-6 && p.y < r.maxY - 1e-6;
}

function segmentBlocked(a, b, rects) {
  for (const r of rects) {
    if (Math.abs(a.y - b.y) < 1e-9) {
      const y = a.y;
      if (y <= r.minY + 1e-6 || y >= r.maxY - 1e-6) continue;
      const lo = Math.min(a.x, b.x);
      const hi = Math.max(a.x, b.x);
      if (hi > r.minX + 1e-6 && lo < r.maxX - 1e-6) return true;
    } else {
      const x = a.x;
      if (x <= r.minX + 1e-6 || x >= r.maxX - 1e-6) continue;
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      if (hi > r.minY + 1e-6 && lo < r.maxY - 1e-6) return true;
    }
  }
  return false;
}

/** Binary min-heap ordered by f, ties broken by insertion order for deterministic routes. */
class Heap {
  items = [];
  static #less(x, y) {
    return x.f < y.f || (x.f === y.f && x.seq < y.seq);
  }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!Heap.#less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && Heap.#less(a[l], a[m])) m = l;
        if (r < a.length && Heap.#less(a[r], a[m])) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

const uniqSorted = (vals) => [...new Set(vals.map((v) => Math.round(v * 1000) / 1000))].sort((a, b) => a - b);

/**
 * Orthogonal path from a to b avoiding padded obstacle rectangles: A* over a sparse grid built from
 * obstacle edges and endpoint coordinates, cost = length + bend penalty. Bounded by
 * MAX_EXPANSIONS; returns null when no path is found within the budget.
 */
export function orthogonalSearch(a, b, rects, startDir = null, endDir = null) {
  const xs = uniqSorted([a.x, b.x, (a.x + b.x) / 2, ...rects.flatMap((r) => [r.minX, r.maxX])]);
  const ys = uniqSorted([a.y, b.y, (a.y + b.y) / 2, ...rects.flatMap((r) => [r.minY, r.maxY])]);
  if (xs.length > MAX_AXIS_CANDIDATES || ys.length > MAX_AXIS_CANDIDATES) return null;
  const W = xs.length;
  const H = ys.length;
  const inside = (x, y) => rects.some((r) => rectContainsStrict(r, { x, y }));
  // The grid contains every obstacle edge, so a segment between neighbouring grid points is
  // blocked exactly when its midpoint is inside an obstacle: precompute it once per search.
  const freeNode = new Uint8Array(W * H);
  const freeRight = new Uint8Array(W * H);
  const freeDown = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      freeNode[k] = inside(xs[i], ys[j]) ? 0 : 1;
      if (i + 1 < W) freeRight[k] = inside((xs[i] + xs[i + 1]) / 2, ys[j]) ? 0 : 1;
      if (j + 1 < H) freeDown[k] = inside(xs[i], (ys[j] + ys[j + 1]) / 2) ? 0 : 1;
    }
  }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const sx = xs.indexOf(r3(a.x));
  const sy = ys.indexOf(r3(a.y));
  const tx = xs.indexOf(r3(b.x));
  const ty = ys.indexOf(r3(b.y));
  if (sx < 0 || sy < 0 || tx < 0 || ty < 0) return null;
  const DX = [1, -1, 0, 0];
  const DY = [0, 0, 1, -1];
  const dirIndex = (d) => (!d ? 4 : d.x > 0 ? 0 : d.x < 0 ? 1 : d.y > 0 ? 2 : 3);
  const startD = dirIndex(startDir);
  const endD = endDir ? dirIndex({ x: -endDir.x, y: -endDir.y }) : 4;
  const states = W * H * 5;
  const best = new Float64Array(states).fill(Infinity);
  const prev = new Int32Array(states).fill(-1);
  const h = (ix, iy) => Math.abs(xs[ix] - b.x) + Math.abs(ys[iy] - b.y);
  const heap = new Heap();
  let seq = 0;
  const startKey = (sy * W + sx) * 5 + startD;
  best[startKey] = 0;
  heap.push({ f: h(sx, sy), g: 0, k: startKey, seq: seq++ });
  let expansions = 0;
  while (heap.size) {
    const cur = heap.pop();
    if (cur.g > best[cur.k]) continue;
    const dir = cur.k % 5;
    const cell = (cur.k - dir) / 5;
    const ix = cell % W;
    const iy = (cell - ix) / W;
    if (ix === tx && iy === ty) {
      const pts = [];
      for (let k = cur.k; k >= 0; k = prev[k]) {
        const c = (k - (k % 5)) / 5;
        pts.push({ x: xs[c % W], y: ys[(c - (c % W)) / W] });
      }
      return pts.reverse();
    }
    if (++expansions > MAX_EXPANSIONS) return null;
    for (let d = 0; d < 4; d++) {
      if (dir !== 4 && (dir ^ 1) === d) continue;
      const nx = ix + DX[d];
      const ny = iy + DY[d];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nk = ny * W + nx;
      if (!freeNode[nk]) continue;
      const edgeFree = d === 0 ? freeRight[cell] : d === 1 ? freeRight[nk] : d === 2 ? freeDown[cell] : freeDown[nk];
      if (!edgeFree) continue;
      let g = cur.g + Math.abs(xs[nx] - xs[ix]) + Math.abs(ys[ny] - ys[iy]);
      if (dir !== 4 && dir !== d) g += BEND_PENALTY;
      if (nx === tx && ny === ty && endD !== 4 && d !== endD) g += BEND_PENALTY * 2;
      const k = nk * 5 + d;
      if (g < best[k]) {
        best[k] = g;
        prev[k] = cur.k;
        heap.push({ f: g + h(nx, ny), g, k, seq: seq++ });
      }
    }
  }
  return null;
}

const offset = (p, d, len) => (d ? { x: p.x + d.x * len, y: p.y + d.y * len } : p);

/**
 * Cheap candidates first: one-bend and two-bend elbows between the stub points. Most diagram
 * connectors have a clear simple route, so the A* search only runs when every candidate is
 * blocked. Candidates are tried in a fixed order and scored like the search (length + bends).
 */
export function simpleOrthogonal(a, b, rects, startDir, endDir) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const candidates = [
    [a, { x: b.x, y: a.y }, b],
    [a, { x: a.x, y: b.y }, b],
    [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b],
    [a, { x: a.x, y: my }, { x: b.x, y: my }, b],
  ];
  let best = null;
  let bestCost = Infinity;
  for (const c of candidates) {
    const pts = dedupePoints(c);
    let ok = true;
    let cost = 0;
    for (let i = 1; i < pts.length; i++) {
      if (segmentBlocked(pts[i - 1], pts[i], rects)) {
        ok = false;
        break;
      }
      cost += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
    }
    if (!ok) continue;
    cost += (pts.length - 2) * BEND_PENALTY;
    // Leaving against the exit direction or entering against the entry direction doubles back
    // along the stub; penalize it like the search does.
    if (startDir && pts.length > 1) {
      const d = { x: Math.sign(pts[1].x - pts[0].x), y: Math.sign(pts[1].y - pts[0].y) };
      if (d.x === -startDir.x && d.y === -startDir.y) cost += BEND_PENALTY * 4;
      else if (d.x !== startDir.x || d.y !== startDir.y) cost += BEND_PENALTY;
    }
    if (endDir && pts.length > 1) {
      const n = pts.length;
      const d = { x: Math.sign(pts[n - 1].x - pts[n - 2].x), y: Math.sign(pts[n - 1].y - pts[n - 2].y) };
      if (d.x === endDir.x && d.y === endDir.y) cost += BEND_PENALTY * 4;
      else if (d.x !== -endDir.x || d.y !== -endDir.y) cost += BEND_PENALTY;
    }
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = pts;
    }
  }
  return best;
}

/**
 * Computes the route of a connector.
 * @param {(id:string)=>object|null} get
 * @param {(bounds)=>object[]} [queryObstacles] returns candidate obstacle elements near a region
 * @param {(el)=>{minX,minY,maxX,maxY}} [boundsOf]
 * @returns {Route}
 */
export function computeRoute(conn, get, registry, queryObstacles = null, boundsOf = null) {
  const d = conn.data;
  const ends = resolveEndpoints(conn, get, registry);
  const { start, end, startTarget, endTarget } = ends;
  if (d.route === "straight") {
    return { points: dedupePoints([start, ...d.waypoints, end]), curve: null, start, end };
  }
  if (d.route === "curved") {
    const pts = [start, ...d.waypoints, end];
    if (startTarget && endTarget && startTarget === endTarget && d.waypoints.length === 0) return selfLoop(start, end, startTarget, true);
    const curve = [];
    if (pts.length === 2) {
      const len = Math.hypot(end.x - start.x, end.y - start.y);
      const k = Math.min(len * 0.4, 160);
      const sd = ends.startDir ?? normalizeVec({ x: end.x - start.x, y: 0 }) ?? { x: 1, y: 0 };
      const ed = ends.endDir ?? normalizeVec({ x: start.x - end.x, y: 0 }) ?? { x: -1, y: 0 };
      curve.push({ c1: offset(start, sd, k), c2: offset(end, ed, k), to: end });
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i - 1] ?? pts[i];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[i + 2] ?? p2;
        curve.push({
          c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
          c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
          to: p2,
        });
      }
    }
    return { points: pts, curve, start, end };
  }
  if (startTarget && endTarget && startTarget === endTarget && d.waypoints.length === 0) return selfLoop(start, end, startTarget, false);
  if (d.waypoints.length) {
    const pts = [start];
    const chain = [...d.waypoints, end];
    let horizontal = ends.startDir ? ends.startDir.x !== 0 : Math.abs(chain[0].x - start.x) >= Math.abs(chain[0].y - start.y);
    for (const p of chain) {
      const a = pts[pts.length - 1];
      pts.push(...elbow(a, p, horizontal).slice(1));
      horizontal = !horizontal;
    }
    return { points: dedupePoints(pts), curve: null, start, end };
  }
  const s1 = offset(start, ends.startDir, ROUTE_STUB);
  const e1 = offset(end, ends.endDir, ROUTE_STUB);
  let rects = [];
  if (queryObstacles && boundsOf) {
    const region = {
      minX: Math.min(s1.x, e1.x) - 200,
      minY: Math.min(s1.y, e1.y) - 200,
      maxX: Math.max(s1.x, e1.x) + 200,
      maxY: Math.max(s1.y, e1.y) + 200,
    };
    rects = queryObstacles(region)
      .filter((el) => el.id !== conn.id)
      .map((el) => {
        const b = boundsOf(el);
        return { minX: b.minX - OBSTACLE_PAD, minY: b.minY - OBSTACLE_PAD, maxX: b.maxX + OBSTACLE_PAD, maxY: b.maxY + OBSTACLE_PAD, id: el.id };
      })
      .filter((r) => !rectContainsStrict(r, s1) && !rectContainsStrict(r, e1))
      .slice(0, 20);
  }
  const mid = simpleOrthogonal(s1, e1, rects, ends.startDir, ends.endDir) ?? orthogonalSearch(s1, e1, rects, ends.startDir, ends.endDir);
  if (mid) return { points: dedupePoints([start, ...mid, end]), curve: null, start, end };
  const horizontalFirst = ends.startDir ? ends.startDir.x !== 0 : Math.abs(e1.x - s1.x) >= Math.abs(e1.y - s1.y);
  const fallback = dedupePoints([start, s1, ...elbow(s1, e1, horizontalFirst).slice(1, -1), e1, end]);
  return { points: fallback, curve: null, start, end, fallback: rects.length > 0 };
}

function normalizeVec(v) {
  const l = Math.hypot(v.x, v.y);
  return l < 1e-9 ? null : { x: v.x / l, y: v.y / l };
}

function selfLoop(start, end, target, curved) {
  const c = elementCenter(target);
  const size = Math.max(40, Math.min(target.w, target.h) * 0.6);
  const s = start.x === c.x && start.y === c.y ? toWorld(target, { x: target.w, y: target.h * 0.35 }) : start;
  const e = end.x === c.x && end.y === c.y ? toWorld(target, { x: target.w * 0.65, y: 0 }) : end;
  const right = Math.max(s.x, e.x) + size;
  const top = Math.min(s.y, e.y) - size;
  const pts = [s, { x: right, y: s.y }, { x: right, y: top }, { x: e.x, y: top }, e];
  if (!curved) return { points: dedupePoints(pts), curve: null, start: s, end: e };
  return {
    points: pts,
    curve: [{ c1: { x: right + size * 0.3, y: s.y }, c2: { x: e.x, y: top - size * 0.3 }, to: e }],
    start: s,
    end: e,
  };
}

/** Polyline approximation of a route (curves flattened), for hit testing and bounds. */
export function routePolyline(route, steps = 24) {
  if (!route.curve) return route.points;
  const out = [route.start];
  let from = route.start;
  for (const seg of route.curve) {
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      out.push({
        x: mt * mt * mt * from.x + 3 * mt * mt * t * seg.c1.x + 3 * mt * t * t * seg.c2.x + t * t * t * seg.to.x,
        y: mt * mt * mt * from.y + 3 * mt * mt * t * seg.c1.y + 3 * mt * t * t * seg.c2.y + t * t * t * seg.to.y,
      });
    }
    from = seg.to;
  }
  return out;
}

/** Direction (radians) the line arrives with at the end, and leaves with at the start. */
export function routeEndAngles(route) {
  const pl = routePolyline(route);
  const angle = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
  let i = pl.length - 2;
  while (i > 0 && Math.hypot(pl[i].x - pl[pl.length - 1].x, pl[i].y - pl[pl.length - 1].y) < 1e-6) i--;
  let j = 1;
  while (j < pl.length - 1 && Math.hypot(pl[j].x - pl[0].x, pl[j].y - pl[0].y) < 1e-6) j++;
  return {
    end: pl.length >= 2 ? angle(pl[Math.max(0, i)], pl[pl.length - 1]) : 0,
    start: pl.length >= 2 ? angle(pl[Math.min(pl.length - 1, j)], pl[0]) : Math.PI,
  };
}
