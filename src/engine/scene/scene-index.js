import { empty, expand, fromPoints, isEmpty, union } from "../geometry/bounds.js";
import { computeRoute, routePolyline } from "../graph/routing.js";
import { segmentIntersectsRect } from "../geometry/path.js";
import { boxWorldBounds } from "./geometry.js";
import { SpatialIndex } from "./spatial-index.js";

const ARROW_PAD = 14;
/** Above this many connectors, the first routing pass ignores obstacles and refines in idle chunks. */
export const DEFER_ROUTING_ABOVE = 1500;

/**
 * Derived, rebuildable caches over a DocumentStore: world bounds, connector routes and the spatial
 * index. Never persisted. Kept in sync from store commit events before any other listener reads it
 * (the editor subscribes it first).
 */
export class SceneIndex {
  constructor(store, { deferAbove = DEFER_ROUTING_ABOVE } = {}) {
    this.store = store;
    this.registry = store.registry;
    this.spatial = new SpatialIndex();
    this.deferAbove = deferAbove;
    this.#bounds = new Map();
    this.#routes = new Map();
    this.pendingRefine = new Set();
    this.rebuild();
  }

  #bounds;
  #routes;

  rebuild() {
    this.spatial.clear();
    this.#bounds.clear();
    this.#routes.clear();
    const get = (id) => this.store.get(id);
    const conns = [];
    const groups = [];
    for (const el of this.store.elements.values()) {
      if (el.type === "connector") conns.push(el);
      else if (this.registry.get(el.type)?.derivedBounds) groups.push(el);
      else this.#setBounds(el.id, boxWorldBounds(el, this.registry));
    }
    this.pendingRefine.clear();
    const defer = conns.length > this.deferAbove;
    for (const c of conns) {
      this.#updateConnector(c, get, !defer);
      if (defer && c.data.route === "orthogonal" && !c.data.waypoints.length) this.pendingRefine.add(c.id);
    }
    for (const g of groups) this.#updateGroup(g.id);
  }

  /**
   * Refines deferred obstacle-aware routes for up to budgetMs. Returns true while work remains.
   * The editor calls this from idle time and repaints after each chunk.
   */
  refineSome(budgetMs = 8) {
    const t0 = performance.now();
    const get = (id) => this.store.get(id);
    for (const id of this.pendingRefine) {
      this.pendingRefine.delete(id);
      const c = this.store.get(id);
      if (c) {
        this.#updateConnector(c, get, true);
        for (let p = c.parentId; p !== null; ) {
          const parent = this.store.get(p);
          if (!parent) break;
          if (this.registry.get(parent.type)?.derivedBounds) this.#updateGroup(p);
          p = parent.parentId;
        }
      }
      if (performance.now() - t0 > budgetMs) break;
    }
    return this.pendingRefine.size > 0;
  }

  #setBounds(id, b) {
    this.#bounds.set(id, b);
    if (isEmpty(b)) this.spatial.remove(id);
    else this.spatial.insert(id, b);
  }

  #updateConnector(c, get, avoidObstacles = true) {
    const route = computeRoute(
      c,
      get,
      this.registry,
      avoidObstacles ? (region) => this.obstaclesIn(region, get) : null,
      avoidObstacles ? (el) => this.boundsOf(el, get) : null,
    );
    this.#routes.set(c.id, { route, el: c });
    this.#setBounds(c.id, connectorBounds(c, route));
  }

  #updateGroup(id) {
    const b = this.#groupBounds(id, (x) => this.store.get(x), new Set());
    this.#setBounds(id, b);
  }

  #groupBounds(id, get, seen) {
    if (seen.has(id)) return empty();
    seen.add(id);
    let b = empty();
    for (const cid of this.store.childrenOf(id)) {
      const child = get(cid);
      if (!child || child.hidden) continue;
      const def = this.registry.get(child.type);
      const cb = def?.derivedBounds && child.type !== "connector" ? this.#groupBounds(cid, get, seen) : this.#bounds.get(cid) ?? empty();
      if (!isEmpty(cb)) b = union(b, cb);
    }
    return b;
  }

  /** Bindable, visible, non-container-group elements whose bounds touch region (routing obstacles). */
  obstaclesIn(region, get = (id) => this.store.get(id)) {
    const out = [];
    for (const id of this.spatial.query(region)) {
      const el = get(id);
      if (!el || el.hidden || el.type === "connector" || el.type === "frame" || el.type === "boundary") continue;
      if (!this.registry.get(el.type)?.bindable) continue;
      out.push(el);
    }
    out.sort((a, b) => (a.id < b.id ? -1 : 1));
    return out;
  }

  boundsOf(el, get = (id) => this.store.get(id)) {
    if (el.type === "connector") return this.#bounds.get(el.id) ?? empty();
    if (this.registry.get(el.type)?.derivedBounds) {
      if (get === undefined || get(el.id) === this.store.get(el.id)) return this.#bounds.get(el.id) ?? empty();
      return this.#groupBounds(el.id, get, new Set());
    }
    if (this.store.get(el.id) === el) return this.#bounds.get(el.id) ?? boxWorldBounds(el, this.registry);
    return boxWorldBounds(el, this.registry);
  }

  /** World AABB of a committed element. */
  bounds(id) {
    return this.#bounds.get(id) ?? empty();
  }

  route(id) {
    const r = this.#routes.get(id);
    return r ? r.route : null;
  }

  query(b) {
    return this.spatial.query(b);
  }

  /** Applies a store change event incrementally. */
  apply(event) {
    if (event.reset) {
      this.rebuild();
      return;
    }
    const get = (id) => this.store.get(id);
    const changed = event.changes.elements;
    const conns = new Set();
    const groups = new Set();
    const regions = [];
    for (const [id, [before, after]] of changed) {
      const old = this.#bounds.get(id);
      if (old && !isEmpty(old)) regions.push(old);
      if (!after) {
        this.spatial.remove(id);
        this.#bounds.delete(id);
        this.#routes.delete(id);
      } else if (after.type === "connector") conns.add(id);
      else if (this.registry.get(after.type)?.derivedBounds) groups.add(id);
      else {
        const b = boxWorldBounds(after, this.registry);
        this.#setBounds(id, b);
        regions.push(b);
      }
      for (const cid of this.store.bindingsOf(id)) conns.add(cid);
      for (const el of [before, after]) {
        let p = el?.parentId ?? null;
        while (p !== null) {
          const parent = this.store.get(p);
          if (!parent) break;
          if (this.registry.get(parent.type)?.derivedBounds) groups.add(p);
          p = parent.parentId;
        }
      }
    }
    // Orthogonal routes whose segments pass through a changed area may now be blocked (or have a
    // shorter path); reroute those. Bounding boxes alone would pull in every long connector.
    const nearby = new Set();
    for (const r of regions) {
      const area = expand(r, 24);
      for (const id of this.spatial.query(area)) {
        if (conns.has(id) || nearby.has(id)) continue;
        const el = this.store.get(id);
        if (el?.type !== "connector" || el.data.route !== "orthogonal" || el.data.waypoints.length) continue;
        const pts = this.#routes.get(id)?.route.points ?? [];
        for (let i = 1; i < pts.length; i++) {
          if (segmentIntersectsRect(pts[i - 1], pts[i], area)) {
            nearby.add(id);
            break;
          }
        }
      }
    }
    for (const id of conns) {
      const c = this.store.get(id);
      if (c) this.#updateConnector(c, get);
      this.pendingRefine.delete(id);
    }
    // Connectors that only pass near the change keep their current route until idle refinement,
    // so a move commits in time proportional to what is attached to it, not to board density.
    if (nearby.size <= 8) {
      for (const id of nearby) {
        const c = this.store.get(id);
        if (c) this.#updateConnector(c, get);
      }
    } else for (const id of nearby) this.pendingRefine.add(id);
    const ordered = [...groups].filter((id) => this.store.get(id)).sort((a, b) => depthOf(this.store, b) - depthOf(this.store, a));
    for (const id of ordered) this.#updateGroup(id);
  }

  /**
   * Bounds and routes for a temporary preview where some elements are replaced (drag, resize).
   * Returns a getter overlay and connector routes for connectors touching the preview set,
   * without mutating the persistent caches.
   */
  previewRoutes(overrides) {
    const get = (id) => (overrides.has(id) ? overrides.get(id) : this.store.get(id));
    const routes = new Map();
    const touched = new Set();
    for (const id of overrides.keys()) {
      const el = get(id);
      if (el?.type === "connector") touched.add(id);
      for (const cid of this.store.bindingsOf(id)) touched.add(cid);
    }
    for (const id of touched) {
      const c = get(id);
      if (!c) continue;
      const route = computeRoute(
        c,
        get,
        this.registry,
        (region) => this.obstaclesIn(region, get).map((o) => get(o.id) ?? o),
        (el) => (overrides.has(el.id) ? boxWorldBounds(el, this.registry) : this.boundsOf(el)),
      );
      routes.set(id, route);
    }
    return { get, routes };
  }
}

function depthOf(store, id) {
  let d = 0;
  let el = store.get(id);
  while (el && el.parentId !== null && d < 64) {
    el = store.get(el.parentId);
    d++;
  }
  return d;
}

export function connectorBounds(conn, route) {
  const pts = routePolyline(route);
  if (pts.length === 0) return empty();
  let b = fromPoints(pts);
  b = expand(b, ARROW_PAD + (conn.style.strokeWidth || 0));
  if (conn.text) {
    const label = pointOnRoute(route, conn.data.labelPos);
    const w = Math.min(conn.text.length * conn.style.fontSize * 0.6, 400) / 2 + 8;
    const h = conn.style.fontSize * 1.6;
    b = union(b, { minX: label.x - w, minY: label.y - h, maxX: label.x + w, maxY: label.y + h });
  }
  return b;
}

export function pointOnRoute(route, t) {
  const pts = routePolyline(route);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let target = total * t;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (target <= seg || i === pts.length - 1) {
      const k = seg > 0 ? Math.min(1, target / seg) : 0;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k };
    }
    target -= seg;
  }
  return pts[0] ?? { x: 0, y: 0 };
}
