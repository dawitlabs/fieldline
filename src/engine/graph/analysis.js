/**
 * Graph view of a document: nodes are bindable elements, edges are connectors whose both ends are
 * bound. Pure functions over plain snapshots so they run in tests and workers.
 */

export const EXCLUDED_NODE_TYPES = new Set(["frame", "boundary", "text"]);

/**
 * @param {object[]} elements  document elements
 * @param {(type: string) => object} defOf  registry lookup
 * @returns {{nodes: Map<string, object>, edges: object[], out: Map<string, object[]>, inc: Map<string, object[]>, dangling: object[]}}
 */
export function buildGraph(elements, defOf) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const nodes = new Map();
  const edges = [];
  const dangling = [];
  for (const el of elements) {
    if (el.type !== "connector") continue;
    const s = el.data.start.targetId;
    const t = el.data.end.targetId;
    if (!s || !t || !byId.has(s) || !byId.has(t)) {
      dangling.push(el);
      continue;
    }
    edges.push({
      id: el.id,
      source: s,
      target: t,
      label: el.text,
      kind: el.data.edgeKind,
      bidirectional: el.data.arrowStart !== "none" && el.data.arrowEnd !== "none",
      undirected: el.data.arrowStart === "none" && el.data.arrowEnd === "none",
    });
    nodes.set(s, byId.get(s));
    nodes.set(t, byId.get(t));
  }
  for (const el of elements) {
    const def = defOf(el.type);
    if (def?.graphNode && !nodes.has(el.id)) nodes.set(el.id, el);
  }
  const out = new Map();
  const inc = new Map();
  for (const id of nodes.keys()) {
    out.set(id, []);
    inc.set(id, []);
  }
  for (const e of edges) {
    out.get(e.source).push(e);
    inc.get(e.target).push(e);
  }
  return { nodes, edges, out, inc, dangling };
}

/** Nodes reachable from start following edges in a direction (out | in | both), bounded. */
export function reachable(graph, start, direction = "out", maxNodes = 100_000) {
  const seen = new Set([start]);
  const queue = [start];
  const edgeIds = new Set();
  while (queue.length && seen.size < maxNodes) {
    const id = queue.shift();
    const next = [];
    if (direction !== "in") for (const e of graph.out.get(id) ?? []) next.push([e, e.target]);
    if (direction !== "out") for (const e of graph.inc.get(id) ?? []) next.push([e, e.source]);
    for (const [e, n] of next) {
      edgeIds.add(e.id);
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  seen.delete(start);
  return { nodes: seen, edges: edgeIds };
}

/** Immediate neighbourhood of a node. */
export function neighbours(graph, id) {
  const outgoing = graph.out.get(id) ?? [];
  const incoming = graph.inc.get(id) ?? [];
  return { outgoing, incoming };
}

/**
 * Shortest path (fewest edges) from a to b following edge direction; undirected edges are
 * traversable both ways. Returns node ids and edge ids, or null.
 */
export function shortestPath(graph, a, b) {
  if (a === b) return { nodes: [a], edges: [] };
  const prev = new Map([[a, null]]);
  const queue = [a];
  while (queue.length) {
    const id = queue.shift();
    const steps = [...(graph.out.get(id) ?? []).map((e) => [e, e.target]), ...(graph.inc.get(id) ?? []).filter((e) => e.undirected || e.bidirectional).map((e) => [e, e.source])];
    for (const [e, n] of steps) {
      if (prev.has(n)) continue;
      prev.set(n, { from: id, edge: e.id });
      if (n === b) {
        const nodes = [b];
        const edges = [];
        let cur = b;
        while (prev.get(cur)) {
          edges.unshift(prev.get(cur).edge);
          cur = prev.get(cur).from;
          nodes.unshift(cur);
        }
        return { nodes, edges };
      }
      queue.push(n);
    }
  }
  return null;
}

/**
 * Strongly connected components (iterative Tarjan, no recursion depth limits).
 * @returns {string[][]} components in reverse topological order
 */
export function stronglyConnected(graph) {
  let index = 0;
  const idx = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const result = [];
  for (const root of graph.nodes.keys()) {
    if (idx.has(root)) continue;
    const work = [{ id: root, i: 0 }];
    idx.set(root, index);
    low.set(root, index);
    index++;
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      const edges = graph.out.get(frame.id) ?? [];
      if (frame.i < edges.length) {
        const w = edges[frame.i++].target;
        if (!idx.has(w)) {
          idx.set(w, index);
          low.set(w, index);
          index++;
          stack.push(w);
          onStack.add(w);
          work.push({ id: w, i: 0 });
        } else if (onStack.has(w)) low.set(frame.id, Math.min(low.get(frame.id), idx.get(w)));
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1].id;
          low.set(parent, Math.min(low.get(parent), low.get(frame.id)));
        }
        if (low.get(frame.id) === idx.get(frame.id)) {
          const comp = [];
          let w;
          do {
            w = stack.pop();
            onStack.delete(w);
            comp.push(w);
          } while (w !== frame.id);
          result.push(comp);
        }
      }
    }
  }
  return result;
}

/** Cycles reported as SCCs with more than one node, plus self-loops. Cycles are facts, not errors. */
export function cycles(graph) {
  const out = stronglyConnected(graph).filter((c) => c.length > 1);
  for (const e of graph.edges) if (e.source === e.target) out.push([e.source]);
  return out;
}

/** Weakly connected components (ignoring direction). */
export function components(graph) {
  const seen = new Set();
  const out = [];
  for (const id of graph.nodes.keys()) {
    if (seen.has(id)) continue;
    const comp = [];
    const queue = [id];
    seen.add(id);
    while (queue.length) {
      const cur = queue.shift();
      comp.push(cur);
      for (const e of [...(graph.out.get(cur) ?? []), ...(graph.inc.get(cur) ?? [])]) {
        const n = e.source === cur ? e.target : e.source;
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

/** Summary used by the graph inspector panel. */
export function summarize(graph) {
  const isolated = [...graph.nodes.keys()].filter((id) => !(graph.out.get(id)?.length || graph.inc.get(id)?.length));
  return {
    nodeCount: graph.nodes.size,
    edgeCount: graph.edges.length,
    danglingCount: graph.dangling.length,
    isolated,
    cycles: cycles(graph),
    components: components(graph).length,
  };
}
