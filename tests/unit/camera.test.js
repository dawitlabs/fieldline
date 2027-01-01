import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createCamera,
  fitBounds,
  gridStep,
  interpolateCamera,
  MAX_ZOOM,
  MIN_ZOOM,
  pinch,
  sanitize,
  screenToWorld,
  viewportBounds,
  worldToScreen,
  zoomAt,
} from "../../src/engine/scene/camera.js";
import { close, rng } from "./helpers.js";

describe("camera", () => {
  it("round-trips screen and world coordinates, including far and negative points", () => {
    const r = rng(7);
    for (let i = 0; i < 500; i++) {
      const cam = createCamera(r() * 2e4 - 1e4, r() * 2e4 - 1e4, MIN_ZOOM + r() * 10);
      const p = { x: (r() - 0.5) * 2e7, y: (r() - 0.5) * 2e7 };
      const back = screenToWorld(cam, worldToScreen(cam, p));
      assert.ok(close(back.x, p.x, 1e-9) && close(back.y, p.y, 1e-9));
    }
  });

  it("keeps the world point under the cursor fixed when zooming", () => {
    let cam = createCamera(120, -40, 1);
    const anchor = { x: 431, y: 287 };
    const before = screenToWorld(cam, anchor);
    for (const z of [2, 0.5, 8, 0.03, 31, 1]) {
      cam = zoomAt(cam, z, anchor);
      const after = screenToWorld(cam, anchor);
      assert.ok(close(after.x, before.x, 1e-9) && close(after.y, before.y, 1e-9), `zoom ${z}`);
    }
  });

  it("clamps zoom and rejects NaN or Infinity", () => {
    assert.equal(zoomAt(createCamera(), 1e9, { x: 0, y: 0 }).zoom, MAX_ZOOM);
    assert.equal(zoomAt(createCamera(), 0, { x: 0, y: 0 }).zoom, MIN_ZOOM);
    assert.deepEqual(sanitize({ x: NaN, y: Infinity, zoom: -1 }), { x: 0, y: 0, zoom: 1 });
  });

  it("pinch keeps the start midpoint's world point under the current midpoint", () => {
    const start = createCamera(30, 60, 1.5);
    const startMid = { x: 200, y: 300 };
    const world = screenToWorld(start, startMid);
    const cur = pinch(start, startMid, 100, { x: 260, y: 280 }, 180);
    assert.ok(close(cur.zoom, 2.7));
    const p = screenToWorld(cur, { x: 260, y: 280 });
    assert.ok(close(p.x, world.x) && close(p.y, world.y));
  });

  it("fits bounds, including zero-area bounds, inside the available viewport", () => {
    const view = { x: 0, y: 0, w: 1000, h: 600 };
    const cam = fitBounds({ minX: -500, minY: -100, maxX: 1500, maxY: 900 }, view, { padding: 50, maxZoom: 4 });
    const vb = viewportBounds(cam, 1000, 600);
    assert.ok(vb.minX <= -500 && vb.maxX >= 1500 && vb.minY <= -100 && vb.maxY >= 900);
    const point = fitBounds({ minX: 10, minY: 10, maxX: 10, maxY: 10 }, view, { maxZoom: 1 });
    assert.equal(point.zoom, 1);
    const c = worldToScreen(point, { x: 10, y: 10 });
    assert.ok(close(c.x, 500) && close(c.y, 300));
  });

  it("a minimum zoom keeps the bounds' centre in view at that zoom instead of fitting everything", () => {
    const view = { x: 0, y: 0, w: 390, h: 700 };
    const b = { minX: 0, minY: 0, maxX: 2000, maxY: 1000 };
    assert.ok(fitBounds(b, view, { padding: 24 }).zoom < 0.2);
    const cam = fitBounds(b, view, { padding: 24, minZoom: 0.62 });
    assert.equal(cam.zoom, 0.62);
    const c = worldToScreen(cam, { x: 1000, y: 500 });
    assert.ok(close(c.x, 195) && close(c.y, 350));
    assert.equal(fitBounds(b, view, { minZoom: 2, maxZoom: 1 }).zoom, 1, "maxZoom still caps");
  });

  it("chooses a grid step that never draws lines closer than the minimum spacing", () => {
    for (const z of [0.02, 0.1, 0.5, 1, 3, 16, 32]) {
      const step = gridStep(z);
      assert.ok(step * z >= 12, `zoom ${z} step ${step}`);
    }
  });

  it("interpolates programmatic navigation ending exactly at the target", () => {
    const a = createCamera(0, 0, 1);
    const b = createCamera(-400, 200, 4);
    const end = interpolateCamera(a, b, 1, 800, 600);
    assert.ok(close(end.x, b.x) && close(end.y, b.y) && close(end.zoom, b.zoom));
  });
});
