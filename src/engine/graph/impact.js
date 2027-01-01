/**
 * Impact analysis over a graph from buildGraph(): everything a node affects (downstream) or
 * depends on (upstream), grouped by the number of hops. Connectors with arrows at both ends or no
 * arrows at all say nothing about direction, so they count both ways.
 */

function steps(graph, id, direction) {
  const out = [];
  for (const e of graph.out.get(id) ?? []) if (direction === "out" || e.bidirectional || e.undirected) out.push([e, e.target]);
  for (const e of graph.inc.get(id) ?? []) if (direction === "in" || e.bidirectional || e.undirected) out.push([e, e.source]);
  return out;
}

/**
 * @param {ReturnType<import("./analysis.js").buildGraph>} graph
 * @param {string} start  node id
 * @param {"out" | "in"} direction  out = downstream, in = upstream
 * @returns {{depth: number, nodes: string[], edges: string[]}[]}  depth 1 = direct neighbours
 */
export function impactLayers(graph, start, direction) {
  const layers = [];
  const seen = new Set([start]);
  const usedEdges = new Set();
  let frontier = [start];
  for (let depth = 1; frontier.length; depth++) {
    const nodes = [];
    const edges = [];
    for (const id of frontier) {
      for (const [e, n] of steps(graph, id, direction)) {
        if (!usedEdges.has(e.id)) {
          usedEdges.add(e.id);
          edges.push(e.id);
        }
        if (seen.has(n)) continue;
        seen.add(n);
        nodes.push(n);
      }
    }
    // Edges that only lead back to known nodes (a cycle closing) belong to the layer they leave.
    if (nodes.length) layers.push({ depth, nodes, edges });
    else if (layers.length) layers[layers.length - 1].edges.push(...edges);
    frontier = nodes;
  }
  return layers;
}

/** Downstream and upstream layers of one node with totals. */
export function impactOf(graph, id) {
  const downstream = impactLayers(graph, id, "out");
  const upstream = impactLayers(graph, id, "in");
  const count = (layers) => layers.reduce((n, l) => n + l.nodes.length, 0);
  return { downstream, upstream, downstreamCount: count(downstream), upstreamCount: count(upstream) };
}

/** Node and connector ids of every layer, for "select all downstream". */
export function impactSelection(layers) {
  const ids = [];
  for (const l of layers) ids.push(...l.nodes, ...l.edges);
  return ids;
}
