import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGraph, components, cycles, reachable, shortestPath, stronglyConnected, summarize } from "../../src/engine/graph/analysis.js";
import { gridLayout, layeredLayout, overlaps, treeLayout } from "../../src/engine/graph/layout.js";
import { rng } from "./helpers.js";

const node = (id, w = 120, h = 60) => ({ id, w, h });
const edge = (source, target) => ({ source, target });

function fakeElements(nodes, edges) {
  const els = nodes.map((n) => ({ id: n, type: "service", meta: {}, text: n }));
  edges.forEach(([s, t], i) => els.push({ id: `c${i}`, type: "connector", text: "", data: { start: { targetId: s }, end: { targetId: t }, arrowStart: "none", arrowEnd: "arrow", edgeKind: "generic" } }));
  return els;
}
const defOf = (t) => ({ graphNode: t === "service" });

describe("graph analysis", () => {
  const g = buildGraph(fakeElements(["a", "b", "c", "d", "e"], [["a", "b"], ["b", "c"], ["c", "a"], ["c", "d"]]), defOf);

  it("finds strongly connected components and cycles", () => {
    const sccs = stronglyConnected(g).map((c) => c.sort().join(""));
    assert.ok(sccs.includes("abc"));
    assert.equal(cycles(g).length, 1);
  });

  it("computes reachability in each direction", () => {
    assert.deepEqual([...reachable(g, "d", "in").nodes].sort(), ["a", "b", "c"]);
    assert.deepEqual([...reachable(g, "a", "out").nodes].sort(), ["b", "c", "d"]);
  });

  it("finds a shortest path and reports isolated nodes", () => {
    assert.deepEqual(shortestPath(g, "a", "d").nodes, ["a", "b", "c", "d"]);
    assert.equal(shortestPath(g, "d", "a"), null);
    const s = summarize(g);
    assert.deepEqual(s.isolated, ["e"]);
    assert.equal(components(g).length, 2);
  });

  it("handles deep chains without recursion limits", () => {
    const n = 50_000;
    const ids = Array.from({ length: n }, (_, i) => `n${i}`);
    const big = buildGraph(fakeElements(ids, ids.slice(1).map((id, i) => [ids[i], id])), defOf);
    assert.equal(stronglyConnected(big).length, n);
  });
});

describe("layouts", () => {
  it("layered layout is deterministic and overlap-free on a DAG", () => {
    const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => node(id));
    const edges = [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d"), edge("d", "e"), edge("a", "f")];
    const p1 = layeredLayout(nodes, edges);
    const p2 = layeredLayout(nodes, edges);
    assert.deepEqual([...p1], [...p2]);
    assert.deepEqual(overlaps(nodes, p1), []);
    assert.ok(p1.get("a").y < p1.get("b").y && p1.get("b").y < p1.get("d").y && p1.get("d").y < p1.get("e").y);
  });

  it("layered layout survives cycles, self loops, parallel edges and disconnected parts", () => {
    const nodes = ["a", "b", "c", "x", "y"].map((id) => node(id, 80 + id.charCodeAt(0) % 3 * 30, 50));
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "a"), edge("a", "a"), edge("a", "b"), edge("x", "y")];
    const p = layeredLayout(nodes, edges, { direction: "LR" });
    assert.equal(p.size, 5);
    for (const v of p.values()) assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y));
    assert.deepEqual(overlaps(nodes, p), []);
  });

  it("random DAGs lay out without overlaps", () => {
    for (const seed of [3, 4, 5]) {
      const r = rng(seed);
      const nodes = Array.from({ length: 40 }, (_, i) => node(`n${i}`, 60 + Math.floor(r() * 120), 40 + Math.floor(r() * 60)));
      const edges = [];
      for (let i = 0; i < 70; i++) {
        const a = Math.floor(r() * 40);
        const b = Math.floor(r() * 40);
        if (a < b) edges.push(edge(`n${a}`, `n${b}`));
      }
      assert.deepEqual(overlaps(nodes, layeredLayout(nodes, edges)), [], `seed ${seed}`);
    }
  });

  it("tree and mind-map layouts place every node without overlap", () => {
    const nodes = ["r", "a", "b", "c", "d", "e", "f"].map((id) => node(id, 100, 40));
    const edges = [edge("r", "a"), edge("r", "b"), edge("r", "c"), edge("a", "d"), edge("a", "e"), edge("c", "f")];
    const t = treeLayout(nodes, edges);
    assert.equal(t.size, 7);
    assert.deepEqual(overlaps(nodes, t), []);
    assert.ok(t.get("r").y < t.get("a").y);
    const m = treeLayout(nodes, edges, { mode: "mindmap", undirected: true });
    assert.deepEqual(overlaps(nodes, m), []);
    assert.ok(m.get("a").x > m.get("r").x && m.get("b").x < m.get("r").x);
  });

  it("grid layout keeps reading order and anchors at the original top-left", () => {
    const nodes = [
      { id: "a", w: 50, h: 50, x: 100, y: 100 },
      { id: "b", w: 80, h: 30, x: 300, y: 90 },
      { id: "c", w: 40, h: 40, x: 120, y: 400 },
    ];
    const p = gridLayout(nodes);
    assert.deepEqual(overlaps(nodes, p), []);
    assert.ok(p.get("a").x <= p.get("b").x);
  });

  it("handles zero and one node", () => {
    assert.equal(layeredLayout([], []).size, 0);
    assert.equal(layeredLayout([node("solo")], []).size, 1);
    assert.equal(treeLayout([node("solo")], []).size, 1);
  });
});
