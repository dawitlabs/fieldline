/**
 * Deterministic automatic layouts. Input is plain data so this module runs in a worker:
 *   nodes: [{id, w, h, x?, y?}] in a stable order, edges: [{source, target}]
 * Output: Map id -> {x, y} (top-left positions). Same input always gives the same output.
 * Complexity notes are in docs/decisions/0005-routing-and-layout.md.
 */

const DEFAULTS = { direction: "TB", rankGap: 80, nodeGap: 48, componentGap: 120, sweeps: 12 };

function adjacency(nodes, edges) {
  const ids = new Set(nodes.map((n) => n.id));
  const out = new Map(nodes.map((n) => [n.id, []]));
  const inc = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
    out.get(e.source).push(e.target);
    inc.get(e.target).push(e.source);
  }
  return { out, inc };
}

function weakComponents(nodes, adj) {
  const seen = new Set();
  const comps = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const comp = [];
    const queue = [n.id];
    seen.add(n.id);
    while (queue.length) {
      const id = queue.shift();
      comp.push(id);
      for (const m of [...adj.out.get(id), ...adj.inc.get(id)]) {
        if (!seen.has(m)) {
          seen.add(m);
          queue.push(m);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}

/** Reverses back edges found by iterative DFS so the remaining graph is acyclic. */
function acyclicEdges(ids, adj) {
  const state = new Map();
  const edges = [];
  for (const root of ids) {
    if (state.has(root)) continue;
    const stack = [{ id: root, i: 0 }];
    state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const outs = adj.out.get(top.id);
      if (top.i < outs.length) {
        const m = outs[top.i++];
        const s = state.get(m);
        if (s === 1) edges.push([m, top.id]);
        else {
          edges.push([top.id, m]);
          if (!s) {
            state.set(m, 1);
            stack.push({ id: m, i: 0 });
          }
        }
      } else {
        state.set(top.id, 2);
        stack.pop();
      }
    }
  }
  const unique = new Map();
  for (const [a, b] of edges) unique.set(`${a}\u0000${b}`, [a, b]);
  return [...unique.values()];
}

/** Longest-path ranking from sources. */
function assignRanks(ids, edges) {
  const indeg = new Map(ids.map((id) => [id, 0]));
  const out = new Map(ids.map((id) => [id, []]));
  for (const [a, b] of edges) {
    out.get(a).push(b);
    indeg.set(b, indeg.get(b) + 1);
  }
  const rank = new Map(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => indeg.get(id) === 0);
  while (queue.length) {
    const id = queue.shift();
    for (const m of out.get(id)) {
      rank.set(m, Math.max(rank.get(m), rank.get(id) + 1));
      indeg.set(m, indeg.get(m) - 1);
      if (indeg.get(m) === 0) queue.push(m);
    }
  }
  // Pull sources down next to their first child so short chains do not hug the top rank.
  for (const id of ids) {
    const kids = out.get(id);
    if (kids.length && edges.every(([, b]) => b !== id)) rank.set(id, Math.max(rank.get(id), Math.min(...kids.map((k) => rank.get(k))) - 1));
  }
  return rank;
}

function countCrossings(layers, down) {
  let total = 0;
  for (let r = 0; r < layers.length - 1; r++) {
    const pos = new Map(layers[r + 1].map((id, i) => [id, i]));
    const pairs = [];
    layers[r].forEach((id, i) => {
      for (const m of down.get(id) ?? []) if (pos.has(m)) pairs.push([i, pos.get(m)]);
    });
    pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) if (pairs[j][1] < pairs[i][1]) total++;
  }
  return total;
}

/**
 * Layered (Sugiyama-style) layout: cycle breaking, longest-path ranks, virtual nodes for long
 * edges, barycenter crossing reduction, median-based coordinate assignment.
 */
export function layeredLayout(nodes, edges, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const horizontal = o.direction === "LR" || o.direction === "RL";
  const size = new Map(nodes.map((n) => [n.id, horizontal ? { along: n.h, across: n.w } : { along: n.w, across: n.h }]));
  const adj = adjacency(nodes, edges);
  const result = new Map();
  let offset = 0;
  for (const comp of weakComponents(nodes, adj)) {
    const dag = acyclicEdges(comp, adj);
    const rank = assignRanks(comp, dag);
    const down = new Map();
    const up = new Map();
    const link = (a, b) => {
      if (!down.has(a)) down.set(a, []);
      if (!up.has(b)) up.set(b, []);
      down.get(a).push(b);
      up.get(b).push(a);
    };
    let virtual = 0;
    for (const [a, b] of dag) {
      let prev = a;
      for (let r = rank.get(a) + 1; r < rank.get(b); r++) {
        const v = `\u0000v${virtual++}`;
        rank.set(v, r);
        size.set(v, { along: 0, across: 0 });
        link(prev, v);
        prev = v;
      }
      link(prev, b);
    }
    const maxRank = Math.max(0, ...rank.values());
    let layers = Array.from({ length: maxRank + 1 }, () => []);
    const seenOrder = new Set();
    const bfs = comp.filter((id) => !(up.get(id)?.length));
    const queue = [...bfs];
    while (queue.length) {
      const id = queue.shift();
      if (seenOrder.has(id)) continue;
      seenOrder.add(id);
      layers[rank.get(id)].push(id);
      for (const m of down.get(id) ?? []) queue.push(m);
    }
    for (const [id, r] of rank) if (!seenOrder.has(id)) layers[r].push(id);

    let best = layers.map((l) => [...l]);
    let bestCross = countCrossings(best, down);
    for (let s = 0; s < o.sweeps && bestCross > 0; s++) {
      const downward = s % 2 === 0;
      const range = downward ? [...Array(layers.length).keys()].slice(1) : [...Array(layers.length).keys()].slice(0, -1).reverse();
      for (const r of range) {
        const ref = layers[downward ? r - 1 : r + 1];
        const pos = new Map(ref.map((id, i) => [id, i]));
        const bary = new Map();
        layers[r].forEach((id, i) => {
          const ns = (downward ? up.get(id) : down.get(id)) ?? [];
          const ps = ns.map((m) => pos.get(m)).filter((p) => p !== undefined);
          bary.set(id, ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : i);
        });
        layers[r] = [...layers[r]].sort((a, b) => bary.get(a) - bary.get(b) || layers[r].indexOf(a) - layers[r].indexOf(b));
      }
      const c = countCrossings(layers, down);
      if (c < bestCross) {
        bestCross = c;
        best = layers.map((l) => [...l]);
      }
    }
    layers = best;

    const center = new Map();
    for (const layer of layers) {
      let cursor = 0;
      for (const id of layer) {
        const w = size.get(id).along;
        center.set(id, cursor + w / 2);
        cursor += w + (w > 0 ? o.nodeGap : o.nodeGap / 3);
      }
    }
    const gapOf = (a, b) => size.get(a).along / 2 + size.get(b).along / 2 + (size.get(a).along > 0 && size.get(b).along > 0 ? o.nodeGap : o.nodeGap / 3);
    for (let iter = 0; iter < 8; iter++) {
      const downward = iter % 2 === 0;
      const order = downward ? layers.keys() : [...layers.keys()].reverse();
      for (const r of order) {
        const layer = layers[r];
        const want = layer.map((id) => {
          const ns = [...(up.get(id) ?? []), ...(down.get(id) ?? [])];
          if (!ns.length) return center.get(id);
          const cs = ns.map((m) => center.get(m)).sort((a, b) => a - b);
          const mid = cs.length >> 1;
          return cs.length % 2 ? cs[mid] : (cs[mid - 1] + cs[mid]) / 2;
        });
        for (let i = 0; i < layer.length; i++) center.set(layer[i], want[i]);
        for (let i = 1; i < layer.length; i++) {
          const min = center.get(layer[i - 1]) + gapOf(layer[i - 1], layer[i]);
          if (center.get(layer[i]) < min) center.set(layer[i], min);
        }
        for (let i = layer.length - 2; i >= 0; i--) {
          const max = center.get(layer[i + 1]) - gapOf(layer[i], layer[i + 1]);
          if (center.get(layer[i]) > max) center.set(layer[i], max);
        }
      }
    }
    let minAlong = Infinity;
    let maxAlong = -Infinity;
    for (const id of comp) {
      minAlong = Math.min(minAlong, center.get(id) - size.get(id).along / 2);
      maxAlong = Math.max(maxAlong, center.get(id) + size.get(id).along / 2);
    }
    const rankPos = [];
    let acc = 0;
    for (const layer of layers) {
      rankPos.push(acc);
      acc += Math.max(0, ...layer.map((id) => size.get(id).across)) + o.rankGap;
    }
    for (const id of comp) {
      const s = size.get(id);
      const along = offset + center.get(id) - minAlong - s.along / 2;
      const layerDepth = Math.max(0, ...layers[rank.get(id)].map((m) => size.get(m).across));
      const across = rankPos[rank.get(id)] + (layerDepth - s.across) / 2;
      result.set(id, horizontal ? { x: across, y: along } : { x: along, y: across });
    }
    offset += maxAlong - minAlong + o.componentGap;
  }
  if (o.direction === "RL" || o.direction === "BT") {
    const maxV = Math.max(...[...result].map(([id, p]) => (horizontal ? p.x + nodes.find((n) => n.id === id).w : p.y + nodes.find((n) => n.id === id).h)));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const [id, p] of result) {
      const n = byId.get(id);
      if (horizontal) p.x = maxV - p.x - n.w;
      else p.y = maxV - p.y - n.h;
    }
  }
  return result;
}

/**
 * Tidy tree layout from roots (in-degree 0, or `root`). Extra edges beyond the spanning tree are
 * ignored for placement. mode "mindmap" splits the root's children to both sides.
 */
export function treeLayout(nodes, edges, options = {}) {
  const o = { ...DEFAULTS, rankGap: 64, nodeGap: 24, ...options };
  const adj = adjacency(nodes, edges);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map(nodes.map((n) => [n.id, []]));
  const placed = new Set();
  let roots = options.root && byId.has(options.root) ? [options.root] : nodes.filter((n) => adj.inc.get(n.id).length === 0).map((n) => n.id);
  if (!roots.length && nodes.length) roots = [nodes[0].id];
  const order = [];
  for (const r of roots) {
    if (placed.has(r)) continue;
    placed.add(r);
    const queue = [r];
    while (queue.length) {
      const id = queue.shift();
      order.push(id);
      for (const m of [...adj.out.get(id), ...(options.undirected ? adj.inc.get(id) : [])]) {
        if (!placed.has(m)) {
          placed.add(m);
          children.get(id).push(m);
          queue.push(m);
        }
      }
    }
  }
  for (const n of nodes) {
    if (!placed.has(n.id)) {
      placed.add(n.id);
      roots.push(n.id);
      order.push(n.id);
    }
  }
  const horizontal = o.direction === "LR" || options.mode === "mindmap";
  const along = (id) => (horizontal ? byId.get(id).h : byId.get(id).w);
  const across = (id) => (horizontal ? byId.get(id).w : byId.get(id).h);
  const span = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const kids = children.get(id);
    const kidsSpan = kids.reduce((s, k) => s + span.get(k), 0) + Math.max(0, kids.length - 1) * o.nodeGap;
    span.set(id, Math.max(along(id), kidsSpan));
  }
  const result = new Map();
  const place = (id, start, depth) => {
    const stack = [[id, start, depth]];
    while (stack.length) {
      const [cur, s, d] = stack.pop();
      const c = s + span.get(cur) / 2;
      const a = c - along(cur) / 2;
      result.set(cur, horizontal ? { x: d, y: a } : { x: a, y: d });
      const kids = children.get(cur);
      const kidsSpan = kids.reduce((t, k) => t + span.get(k), 0) + Math.max(0, kids.length - 1) * o.nodeGap;
      let cursor = c - kidsSpan / 2;
      for (const k of kids) {
        stack.push([k, cursor, d + across(cur) + o.rankGap]);
        cursor += span.get(k) + o.nodeGap;
      }
    }
  };
  if (options.mode === "mindmap" && roots.length) {
    const root = roots[0];
    const kids = children.get(root);
    const right = kids.filter((_, i) => i % 2 === 0);
    const left = kids.filter((_, i) => i % 2 === 1);
    const sideSpan = (list) => list.reduce((t, k) => t + span.get(k), 0) + Math.max(0, list.length - 1) * o.nodeGap;
    const rs = sideSpan(right);
    const ls = sideSpan(left);
    const rootNode = byId.get(root);
    result.set(root, { x: -rootNode.w / 2, y: -rootNode.h / 2 });
    let cursor = -rs / 2;
    for (const k of right) {
      place(k, cursor, rootNode.w / 2 + o.rankGap);
      cursor += span.get(k) + o.nodeGap;
    }
    cursor = -ls / 2;
    for (const k of left) {
      placeLeft(k, cursor, -rootNode.w / 2 - o.rankGap);
      cursor += span.get(k) + o.nodeGap;
    }
    function placeLeft(id, start, rightEdge) {
      const stack = [[id, start, rightEdge]];
      while (stack.length) {
        const [cur, s, edge] = stack.pop();
        const c = s + span.get(cur) / 2;
        result.set(cur, { x: edge - byId.get(cur).w, y: c - byId.get(cur).h / 2 });
        const ks = children.get(cur);
        const ksSpan = ks.reduce((t, k) => t + span.get(k), 0) + Math.max(0, ks.length - 1) * o.nodeGap;
        let cur2 = c - ksSpan / 2;
        for (const k of ks) {
          stack.push([k, cur2, edge - byId.get(cur).w - o.rankGap]);
          cur2 += span.get(k) + o.nodeGap;
        }
      }
    }
    return result;
  }
  let cursor = 0;
  for (const r of roots) {
    place(r, cursor, 0);
    cursor += span.get(r) + o.componentGap;
  }
  return result;
}

/** Grid layout in reading order of current positions. */
export function gridLayout(nodes, options = {}) {
  const gap = options.gap ?? 40;
  // Reading order: band nodes into rows (tops within half the median height), then left to right.
  const heights = nodes.map((n) => n.h).sort((a, b) => a - b);
  const band = Math.max(1, (heights[heights.length >> 1] ?? 1) / 2);
  const byY = [...nodes].sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.id < b.id ? -1 : 1));
  const rowOf = new Map();
  let row = -1;
  let rowTop = -Infinity;
  for (const n of byY) {
    if ((n.y ?? 0) - rowTop > band) {
      row++;
      rowTop = n.y ?? 0;
    }
    rowOf.set(n.id, row);
  }
  const sorted = byY.sort((a, b) => rowOf.get(a.id) - rowOf.get(b.id) || (a.x ?? 0) - (b.x ?? 0) || (a.id < b.id ? -1 : 1));
  const cols = Math.max(1, options.columns ?? Math.ceil(Math.sqrt(sorted.length)));
  const colW = [];
  const rowH = [];
  sorted.forEach((n, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    colW[c] = Math.max(colW[c] ?? 0, n.w);
    rowH[r] = Math.max(rowH[r] ?? 0, n.h);
  });
  const ox = Math.min(...nodes.map((n) => n.x ?? 0));
  const oy = Math.min(...nodes.map((n) => n.y ?? 0));
  const result = new Map();
  sorted.forEach((n, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = ox + colW.slice(0, c).reduce((s, w) => s + w + gap, 0) + (colW[c] - n.w) / 2;
    const y = oy + rowH.slice(0, r).reduce((s, h) => s + h + gap, 0) + (rowH[r] - n.h) / 2;
    result.set(n.id, { x, y });
  });
  return result;
}

/** Places positions so the laid-out group keeps the original group's top-left corner. */
export function anchorToOriginal(nodes, positions) {
  if (!nodes.length) return positions;
  const ox = Math.min(...nodes.map((n) => n.x ?? 0));
  const oy = Math.min(...nodes.map((n) => n.y ?? 0));
  const nx = Math.min(...[...positions.values()].map((p) => p.x));
  const ny = Math.min(...[...positions.values()].map((p) => p.y));
  const out = new Map();
  for (const [id, p] of positions) out.set(id, { x: p.x - nx + ox, y: p.y - ny + oy });
  return out;
}

/** Overlap check used by tests and to report layout quality. */
export function overlaps(nodes, positions, tolerance = 0.5) {
  const list = nodes.map((n) => ({ ...positions.get(n.id), w: n.w, h: n.h, id: n.id }));
  const out = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (a.x < b.x + b.w - tolerance && a.x + a.w > b.x + tolerance && a.y < b.y + b.h - tolerance && a.y + a.h > b.y + tolerance) out.push([a.id, b.id]);
    }
  }
  return out;
}
