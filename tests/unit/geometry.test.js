import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fromRect, intersects, transformBounds, union } from "../../src/engine/geometry/bounds.js";
import { flatten, rectCommands, toSvgPathData } from "../../src/engine/geometry/commands.js";
import { apply, compose, invert, multiply, rotation, scaling, translation } from "../../src/engine/geometry/matrix.js";
import {
  distanceToPolyline,
  distanceToSegment,
  pointInPolygon,
  segmentIntersection,
  simplify,
} from "../../src/engine/geometry/path.js";
import { normalizeAngle, rotate } from "../../src/engine/geometry/vec.js";
import { close, rng } from "./helpers.js";

describe("matrix", () => {
  it("inverts composed transforms within tolerance", () => {
    const r = rng(1);
    for (let i = 0; i < 200; i++) {
      const m = compose(translation(r() * 1e4 - 5e3, r() * 1e4 - 5e3), rotation(r() * 7), scaling(0.1 + r() * 5, 0.1 + r() * 5));
      const inv = invert(m);
      assert.ok(inv);
      const p = { x: r() * 1000 - 500, y: r() * 1000 - 500 };
      const back = apply(inv, apply(m, p));
      assert.ok(close(back.x, p.x, 1e-9) && close(back.y, p.y, 1e-9), `roundtrip ${i}`);
    }
  });

  it("returns null for singular and non-finite matrices", () => {
    assert.equal(invert([0, 0, 0, 0, 1, 1]), null);
    assert.equal(invert([1, 2, 2, 4, 0, 0]), null);
    assert.equal(invert([NaN, 0, 0, 1, 0, 0]), null);
  });

  it("composes in canvas order (last applied first)", () => {
    const m = multiply(translation(10, 0), scaling(2));
    assert.deepEqual(apply(m, { x: 1, y: 1 }), { x: 12, y: 2 });
  });
});

describe("bounds", () => {
  it("normalizes negative sizes and unions", () => {
    const a = fromRect(10, 10, -20, -5);
    assert.deepEqual(a, { minX: -10, minY: 5, maxX: 10, maxY: 10 });
    assert.deepEqual(union(a, fromRect(0, 0, 1, 1)), { minX: -10, minY: 0, maxX: 10, maxY: 10 });
  });

  it("transformed bounds conservatively contain rotated corners", () => {
    const b = fromRect(0, 0, 100, 50);
    const t = transformBounds(b, rotation(Math.PI / 4));
    for (const c of [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]) {
      const p = apply(rotation(Math.PI / 4), c);
      assert.ok(p.x >= t.minX - 1e-9 && p.x <= t.maxX + 1e-9 && p.y >= t.minY - 1e-9 && p.y <= t.maxY + 1e-9);
    }
    assert.ok(intersects(t, fromRect(0, 0, 1, 1)));
  });
});

describe("path", () => {
  it("measures distances to segments, including degenerate ones", () => {
    assert.equal(distanceToSegment({ x: 0, y: 5 }, { x: -10, y: 0 }, { x: 10, y: 0 }), 5);
    assert.equal(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5);
    assert.equal(distanceToPolyline({ x: 0, y: 0 }, []), Infinity);
  });

  it("detects points in polygons and segment intersections", () => {
    const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    assert.ok(pointInPolygon({ x: 5, y: 5 }, sq));
    assert.ok(!pointInPolygon({ x: 15, y: 5 }, sq));
    const hit = segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 });
    assert.ok(close(hit.x, 5) && close(hit.y, 5));
    assert.equal(segmentIntersection({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }), null);
  });

  it("simplifies long strokes iteratively without losing endpoints", () => {
    const pts = [];
    for (let i = 0; i <= 50_000; i++) pts.push({ x: i, y: Math.sin(i / 1000) * 0.01 });
    const s = simplify(pts, 0.5);
    assert.deepEqual(s[0], pts[0]);
    assert.deepEqual(s[s.length - 1], pts[pts.length - 1]);
    assert.ok(s.length < 10);
  });

  it("normalizes angles and rotates about an origin", () => {
    assert.ok(close(normalizeAngle(-Math.PI / 2), (3 * Math.PI) / 2));
    const p = rotate({ x: 2, y: 1 }, Math.PI / 2, { x: 1, y: 1 });
    assert.ok(close(p.x, 1) && close(p.y, 2));
  });
});

describe("path commands", () => {
  it("flattens rounded rectangles into one closed subpath", () => {
    const sub = flatten(rectCommands(0, 0, 100, 60, 12));
    assert.equal(sub.length, 1);
    assert.ok(sub[0].closed);
    for (const p of sub[0].points) assert.ok(p.x >= -1e-9 && p.x <= 100 + 1e-9 && p.y >= -1e-9 && p.y <= 60 + 1e-9);
  });

  it("emits compact SVG path data with ellipses as arcs", () => {
    assert.equal(toSvgPathData([["M", 0, 0], ["L", 1.005, -0.0001], ["Z"]]), "M0 0L1 0Z");
    assert.match(toSvgPathData([["E", 10, 10, 5, 3]]), /^M5 10A5 3 0 1 0 15 10A5 3 0 1 0 5 10Z$/);
  });
});

describe("text layout", () => {
  it("wraps at spaces, then hyphens, then characters, and keeps explicit newlines", async () => {
    const { TextMeasurer } = await import("../../src/engine/render/text-layout.js");
    const m = new TextMeasurer();
    const style = { fontFamily: "sans", fontSize: 16, fontWeight: 400, fontStyle: "normal", lineHeight: 1.3 };
    assert.deepEqual(m.layout("order-events", style, 70).lines.map((l) => l.text), ["order-", "events"]);
    assert.deepEqual(m.layout("a b\nc", style, 1000).lines.map((l) => l.text), ["a b", "c"]);
    for (const line of m.layout("supercalifragilistic expialidocious", style, 60).lines) assert.ok(line.width <= 60 + 1e-9);
    const auto = m.layout("one two three", style, Infinity);
    assert.equal(auto.lines.length, 1);
    assert.equal(auto.height, 16 * 1.3);
  });
});
