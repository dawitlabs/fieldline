import { createDocumentMeta } from "../src/engine/state/store.js";

/** Deterministic PRNG so every run builds the same document. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOX_TYPES = ["rect", "ellipse", "diamond", "service", "database", "queue", "cache", "sticky", "pill"];

function base(id, type, x, y, w, h, extra = {}) {
  return {
    id,
    type,
    parentId: null,
    z: 0,
    x,
    y,
    w,
    h,
    rotation: 0,
    flipX: false,
    flipY: false,
    locked: false,
    hidden: false,
    name: "",
    text: "",
    style: {},
    meta: {},
    data: {},
    ...extra,
  };
}

/**
 * Builds a fixture document. Elements are raw (normalized by the editor on load through the same
 * validation as imports).
 * @param {object} spec {seed, shapes, connectors, distribution: uniform|clustered|spread, text, frames, groups, strokes, strokePoints, simple}
 */
export function buildFixture(spec) {
  const r = mulberry32(spec.seed ?? 1);
  const elements = [];
  const n = spec.shapes ?? 0;
  const side = Math.sqrt(n) * (spec.distribution === "spread" ? 900 : 260);
  const clusters = Array.from({ length: 12 }, () => ({ x: (r() - 0.5) * side * 2, y: (r() - 0.5) * side * 2 }));
  const ids = [];
  for (let i = 0; i < n; i++) {
    let x;
    let y;
    if (spec.distribution === "clustered") {
      const c = clusters[i % clusters.length];
      x = c.x + (r() - 0.5) * side * 0.25;
      y = c.y + (r() - 0.5) * side * 0.25;
    } else {
      x = (r() - 0.5) * side * 2;
      y = (r() - 0.5) * side * 2;
    }
    const type = spec.simple ? "rect" : BOX_TYPES[i % BOX_TYPES.length];
    const id = `s${i}`;
    ids.push(id);
    elements.push(
      base(id, type, Math.round(x), Math.round(y), 120 + Math.round(r() * 60), 60 + Math.round(r() * 40), {
        z: i,
        text: spec.text === false ? "" : `Node ${i}`,
        rotation: spec.rotated && i % 7 === 0 ? 0.4 : 0,
      }),
    );
  }
  const conns = Math.min(spec.connectors ?? 0, Math.max(0, n * 4));
  for (let i = 0; i < conns; i++) {
    const a = ids[Math.floor(r() * ids.length)];
    let b = ids[Math.floor(r() * ids.length)];
    if (a === b) b = ids[(ids.indexOf(a) + 1) % ids.length];
    elements.push(
      base(`c${i}`, "connector", 0, 0, 0, 0, {
        z: n + i,
        text: i % 5 === 0 ? `call ${i}` : "",
        data: { start: { x: 0, y: 0, targetId: a, anchor: null }, end: { x: 0, y: 0, targetId: b, anchor: null }, route: spec.route ?? (i % 3 === 0 ? "straight" : "orthogonal") },
      }),
    );
  }
  for (let f = 0; f < (spec.frames ?? 0); f++) {
    elements.push(base(`f${f}`, "frame", -side + f * 900, -side - 800, 800, 600, { z: -100 + f, name: `Frame ${f}` }));
  }
  for (let s = 0; s < (spec.strokes ?? 0); s++) {
    const pts = [];
    const count = spec.strokePoints ?? 400;
    let x = 0;
    let y = 0;
    for (let k = 0; k < count; k++) {
      x += (r() - 0.3) * 6;
      y += (r() - 0.5) * 6;
      pts.push(x, y, 0.5);
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < pts.length; k += 3) {
      minX = Math.min(minX, pts[k]);
      minY = Math.min(minY, pts[k + 1]);
      maxX = Math.max(maxX, pts[k]);
      maxY = Math.max(maxY, pts[k + 1]);
    }
    for (let k = 0; k < pts.length; k += 3) {
      pts[k] -= minX;
      pts[k + 1] -= minY;
    }
    elements.push(base(`p${s}`, "freehand", (r() - 0.5) * side, (r() - 0.5) * side, maxX - minX, maxY - minY, { z: 1e6 + s, data: { points: pts, highlighter: false }, style: { strokeWidth: 3 } }));
  }
  return { meta: createDocumentMeta({ title: spec.name ?? "Benchmark", id: `b_bench${spec.seed ?? 1}` }), elements, assets: [] };
}

export const SCENARIOS = {
  S0: { name: "S0 small (30 shapes, 20 connectors)", seed: 10, shapes: 30, connectors: 20 },
  S1: { name: "S1 typical architecture (200 shapes, 150 connectors, 4 frames)", seed: 11, shapes: 200, connectors: 150, frames: 4, rotated: true },
  "S2-1k": { name: "S2 1,000 elements, uniform", seed: 12, shapes: 700, connectors: 300 },
  "S2-10k": { name: "S2 10,000 elements, clustered", seed: 13, shapes: 7000, connectors: 3000, distribution: "clustered" },
  "S2-10k-spread": { name: "S2 10,000 elements, far spread", seed: 14, shapes: 7000, connectors: 3000, distribution: "spread", route: "straight" },
  S3: { name: "S3 100,000 simple rectangles", seed: 15, shapes: 100_000, connectors: 0, simple: true, text: false },
  S4: { name: "S4 heavy strokes (200 strokes x 2,000 points)", seed: 16, shapes: 50, connectors: 20, strokes: 200, strokePoints: 2000 },
};
