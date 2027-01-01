import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { intersects } from "../../src/engine/geometry/bounds.js";
import { computeRoute, orthogonalSearch, routePolyline } from "../../src/engine/graph/routing.js";
import { anchorPoint, boxWorldBounds, hitTestBox, worldCorners } from "../../src/engine/scene/geometry.js";
import { SpatialIndex } from "../../src/engine/scene/spatial-index.js";
import { resizeElement, rotateElement, scaleElement } from "../../src/engine/scene/transform.js";
import { moveElements } from "../../src/engine/state/operations.js";
import { close, rng, setup } from "./helpers.js";

describe("spatial index", () => {
  it("never misses a candidate compared with brute force under random mutations", () => {
    for (const seed of [11, 12, 13]) {
      const r = rng(seed);
      const idx = new SpatialIndex(256, 32);
      const truth = new Map();
      const randBounds = () => {
        const giant = r() < 0.03;
        const far = r() < 0.05;
        const cx = (r() - 0.5) * (far ? 2e6 : 1e4);
        const cy = (r() - 0.5) * (far ? 2e6 : 1e4);
        const w = giant ? 2e4 * r() : r() * 400;
        const h = giant ? 2e4 * r() : r() * 400;
        return { minX: cx, minY: cy, maxX: cx + w, maxY: cy + h };
      };
      for (let step = 0; step < 3000; step++) {
        const op = r();
        const id = `e${Math.floor(r() * 600)}`;
        if (op < 0.6) {
          const b = randBounds();
          idx.insert(id, b);
          truth.set(id, b);
        } else if (op < 0.75) {
          idx.remove(id);
          truth.delete(id);
        } else {
          const q = randBounds();
          const got = idx.query(q);
          for (const [tid, b] of truth) if (intersects(b, q)) assert.ok(got.has(tid), `seed ${seed} step ${step} missed ${tid}`);
          for (const gid of got) assert.ok(intersects(truth.get(gid), q), "query returns only true intersections");
        }
      }
    }
  });
});

describe("element geometry", () => {
  it("hit tests rotated shapes in local space", () => {
    const { add, registry } = setup();
    const el = add("rect", { x: 0, y: 0, w: 200, h: 20, rotation: Math.PI / 2, style: { fill: "#ffffff" } });
    // Rotated 90° about its center (100, 10): now spans x 90..110, y -90..110.
    assert.equal(hitTestBox(el, { x: 100, y: 100 }, 1, registry), "fill");
    assert.equal(hitTestBox(el, { x: 180, y: 10 }, 1, registry), null);
    const b = boxWorldBounds(el, registry);
    assert.ok(b.minX < 91 && b.maxX > 109 && b.minY < -89 && b.maxY > 109);
  });

  it("hits strokes of unfilled shapes and only near the outline when fill is ignored", () => {
    const { add, registry } = setup();
    const el = add("ellipse", { x: 0, y: 0, w: 100, h: 100 });
    assert.equal(hitTestBox(el, { x: 0.5, y: 50 }, 2, registry), "stroke");
    assert.equal(hitTestBox(el, { x: 50, y: 50 }, 2, registry, { fillHitsEmpty: false }), null);
  });

  it("floating anchors land on the outline facing the other point", () => {
    const { add, registry } = setup();
    const el = add("ellipse", { x: 0, y: 0, w: 100, h: 50 });
    const p = anchorPoint(el, null, { x: 500, y: 25 }, registry);
    assert.ok(close(p.x, 100, 1e-2) && close(p.y, 25, 1e-2));
    const fixed = anchorPoint(el, { nx: 0.5, ny: 0 }, null, registry);
    assert.deepEqual(fixed, { x: 50, y: 0 });
  });
});

describe("transforms", () => {
  it("resizing a rotated shape keeps the opposite corner fixed in world space", () => {
    const { add } = setup();
    const el = add("rect", { x: 100, y: 100, w: 200, h: 100, rotation: 0.6 });
    const nwBefore = worldCorners(el)[0];
    const seBefore = worldCorners(el)[2];
    const next = resizeElement(el, "se", { x: seBefore.x + 40, y: seBefore.y + 30 });
    const nwAfter = worldCorners(next)[0];
    assert.ok(close(nwAfter.x, nwBefore.x, 1e-9) && close(nwAfter.y, nwBefore.y, 1e-9));
    assert.ok(next.w > el.w);
  });

  it("dragging across the anchor flips instead of producing negative sizes", () => {
    const { add } = setup();
    const el = add("rect", { x: 0, y: 0, w: 100, h: 100 });
    const next = resizeElement(el, "e", { x: -50, y: 50 });
    assert.ok(next.w >= 0 && next.flipX);
    assert.ok(close(next.x, -50) && close(next.w, 50));
  });

  it("aspect-locked corner resize preserves the ratio", () => {
    const { add } = setup();
    const el = add("rect", { x: 0, y: 0, w: 200, h: 100 });
    const next = resizeElement(el, "se", { x: 300, y: 120 }, { keepAspect: true });
    assert.ok(close(next.w / next.h, 2));
  });

  it("rotation around a pivot is derived from the start state without drift", () => {
    const { add } = setup();
    const el = add("rect", { x: 0, y: 0, w: 100, h: 50 });
    let cur = el;
    for (let i = 0; i < 360; i++) cur = rotateElement(el, (i * Math.PI) / 180, { x: 300, y: 300 });
    const full = rotateElement(el, Math.PI * 2, { x: 300, y: 300 });
    assert.ok(close(full.x, el.x, 1e-9) && close(full.y, el.y, 1e-9));
    assert.ok(cur.rotation > 6);
  });

  it("scales path points with the box", () => {
    const { add } = setup();
    const el = add("path", { x: 0, y: 0, w: 100, h: 100, data: { points: [0, 0, 100, 100] } });
    const next = scaleElement(el, { x: 0, y: 0 }, 2, 0.5);
    assert.deepEqual(next.data.points, [0, 0, 200, 50]);
  });
});

describe("routing", () => {
  it("finds an orthogonal path around a blocking obstacle", () => {
    const pts = orthogonalSearch({ x: 0, y: 0 }, { x: 400, y: 0 }, [{ minX: 150, minY: -100, maxX: 250, maxY: 100 }]);
    assert.ok(pts);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      assert.ok(a.x === b.x || a.y === b.y, "segments are axis aligned");
      if (a.y === b.y && Math.abs(a.y) < 100) assert.ok(Math.max(a.x, b.x) <= 150 || Math.min(a.x, b.x) >= 250);
    }
  });

  it("is deterministic and avoids shapes between connected nodes", () => {
    const { add, store, scene, registry } = setup();
    const a = add("rect", { x: 0, y: 0, w: 100, h: 60 });
    const b = add("rect", { x: 600, y: 0, w: 100, h: 60 });
    add("rect", { x: 300, y: -100, w: 100, h: 260 });
    const c = add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: b.id, anchor: null }, route: "orthogonal" } });
    const route = scene.route(c.id);
    const again = computeRoute(store.get(c.id), (id) => store.get(id), registry, (r) => scene.obstaclesIn(r), (el) => scene.boundsOf(el));
    assert.deepEqual(route.points, again.points);
    for (let i = 1; i < route.points.length; i++) {
      const p = route.points[i - 1];
      const q = route.points[i];
      const blocked = p.y === q.y && p.y > -100 && p.y < 160 && Math.max(p.x, q.x) > 300 && Math.min(p.x, q.x) < 400;
      assert.ok(!blocked, "route crosses the obstacle");
    }
  });

  it("bound connectors follow their targets after a move", () => {
    const { add, store, scene } = setup();
    const a = add("rect", { x: 0, y: 0 });
    const b = add("rect", { x: 500, y: 0 });
    const c = add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: b.id, anchor: null }, route: "straight" } });
    const before = scene.route(c.id).end;
    store.transact((tx) => moveElements(tx, [b.id], 0, 300));
    const after = scene.route(c.id).end;
    assert.ok(after.y > before.y + 200);
    assert.ok(routePolyline(scene.route(c.id)).length >= 2);
  });
});
