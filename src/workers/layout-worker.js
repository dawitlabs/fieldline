import { gridLayout, layeredLayout, treeLayout } from "../engine/graph/layout.js";

const LAYOUTS = {
  "layout.layered-tb": (n, e) => layeredLayout(n, e, { direction: "TB" }),
  "layout.layered-lr": (n, e) => layeredLayout(n, e, { direction: "LR" }),
  "layout.tree": (n, e) => treeLayout(n, e, { direction: "TB" }),
  "layout.mindmap": (n, e) => treeLayout(n, e, { mode: "mindmap", undirected: true }),
  "layout.grid": (n) => gridLayout(n),
};

/** Messages are validated: only known layout kinds and plain numeric node data are accepted. */
self.onmessage = (event) => {
  try {
    const { kind, nodes, edges } = event.data ?? {};
    const fn = LAYOUTS[kind];
    if (!fn || !Array.isArray(nodes) || !Array.isArray(edges)) throw new Error("Invalid layout request");
    const clean = nodes
      .filter((n) => n && typeof n.id === "string" && [n.w, n.h].every(Number.isFinite))
      .map((n) => ({ id: n.id, w: n.w, h: n.h, x: Number.isFinite(n.x) ? n.x : 0, y: Number.isFinite(n.y) ? n.y : 0 }));
    const cleanEdges = edges.filter((e) => e && typeof e.source === "string" && typeof e.target === "string");
    self.postMessage({ positions: [...fn(clean, cleanEdges)] });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
