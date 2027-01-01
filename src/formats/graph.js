import { buildGraph } from "../engine/graph/analysis.js";
import { layeredLayout } from "../engine/graph/layout.js";
import { EDGE_KINDS } from "../engine/state/schema.js";

export const GRAPH_FORMAT = "fieldline-graph";

const labelOf = (el) => (el.text || el.name || "").trim();

/**
 * Semantic graph export: nodes, edges and metadata only (no geometry or style). Not a backup:
 * use the native format for that.
 */
export function exportGraph(snapshot, registry) {
  const g = buildGraph(snapshot.elements, (t) => registry.get(t));
  const warnings = [];
  if (g.dangling.length) warnings.push(`${g.dangling.length} connector${g.dangling.length === 1 ? " is" : "s are"} not attached at both ends and ${g.dangling.length === 1 ? "is" : "are"} left out.`);
  const nodes = [...g.nodes.values()].map((el) => ({
    id: el.id,
    type: el.type,
    label: labelOf(el),
    kind: el.meta.kind || el.type,
    technology: el.meta.tech || undefined,
    tags: el.meta.tags.length ? el.meta.tags : undefined,
    notes: el.meta.notes || undefined,
    url: el.meta.url || undefined,
    parent: el.parentId ?? undefined,
  }));
  const edges = g.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    label: e.label || undefined,
    kind: e.kind,
    direction: e.undirected ? "none" : e.bidirectional ? "both" : "forward",
  }));
  return { format: GRAPH_FORMAT, version: 1, title: snapshot.meta.title, directed: true, nodes, edges, warnings };
}

/** Plain-text summary of nodes and their connections, for pasting into docs or tickets. */
export function graphToText(graph) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const name = (id) => byId.get(id)?.label || byId.get(id)?.kind || id;
  const lines = [`# ${graph.title}`, "", `${graph.nodes.length} nodes, ${graph.edges.length} connections`, ""];
  for (const n of graph.nodes) {
    lines.push(`- ${n.label || "(unnamed)"} [${n.kind}${n.technology ? `, ${n.technology}` : ""}]`);
    for (const e of graph.edges.filter((x) => x.source === n.id)) lines.push(`  -> ${name(e.target)}${e.label ? ` (${e.label})` : ""}${e.kind !== "generic" ? ` {${e.kind}}` : ""}`);
  }
  if (graph.warnings.length) lines.push("", ...graph.warnings.map((w) => `Note: ${w}`));
  return lines.join("\n");
}

const TYPE_FOR_KIND = {
  service: "service",
  database: "database",
  db: "database",
  cache: "cache",
  queue: "queue",
  topic: "queue",
  gateway: "gateway",
  client: "client",
  web: "client",
  mobile: "mobile",
  external: "external",
  storage: "storage",
  actor: "actor",
  user: "actor",
  decision: "diamond",
  terminal: "pill",
};

/**
 * Imports a graph JSON (Fieldline graph format or a minimal {nodes:[{id,label}], edges:[{source,target}]})
 * into new board elements with a layered layout. Validated and bounded; unknown fields are ignored.
 * @returns {{elements: object[], warnings: string[]}} plain element props for createElement
 */
export function graphToElements(raw, { maxNodes = 2000 } = {}) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.nodes)) throw new Error("The graph needs a nodes array");
  if (raw.nodes.length > maxNodes) throw new Error(`The graph has ${raw.nodes.length} nodes; the import limit is ${maxNodes}`);
  const warnings = [];
  const nodes = [];
  const ids = new Set();
  for (const n of raw.nodes) {
    if (!n || (typeof n.id !== "string" && typeof n.id !== "number")) continue;
    const id = String(n.id).slice(0, 64);
    if (ids.has(id)) continue;
    ids.add(id);
    const kind = typeof n.kind === "string" ? n.kind.toLowerCase().slice(0, 40) : "";
    const type = TYPE_FOR_KIND[kind] ?? TYPE_FOR_KIND[String(n.type ?? "").toLowerCase()] ?? "service";
    nodes.push({ id, type, label: typeof n.label === "string" ? n.label.slice(0, 500) : id, kind, tech: typeof n.technology === "string" ? n.technology.slice(0, 200) : "" });
  }
  const edges = [];
  for (const e of Array.isArray(raw.edges) ? raw.edges.slice(0, maxNodes * 4) : []) {
    const s = String(e?.source ?? "");
    const t = String(e?.target ?? "");
    if (!ids.has(s) || !ids.has(t)) {
      warnings.push(`Connection ${s} → ${t} refers to a missing node and was skipped.`);
      continue;
    }
    edges.push({ source: s, target: t, label: typeof e.label === "string" ? e.label.slice(0, 200) : "", kind: EDGE_KINDS.includes(e.kind) ? e.kind : "generic", direction: e.direction });
  }
  return { nodes, edges, warnings: warnings.slice(0, 10) };
}

/** Lays out imported graph nodes and returns element props keyed by imported id. */
export function layoutImported({ nodes, edges }, registry, { direction = "LR", origin = { x: 0, y: 0 } } = {}) {
  const sized = nodes.map((n) => {
    const d = registry.get(n.type).defaults();
    return { id: n.id, w: d.w ?? 160, h: d.h ?? 80 };
  });
  const pos = layeredLayout(sized, edges, { direction });
  const elementProps = new Map();
  for (const n of nodes) {
    const s = sized.find((x) => x.id === n.id);
    const p = pos.get(n.id) ?? { x: 0, y: 0 };
    elementProps.set(n.id, { type: n.type, x: origin.x + p.x, y: origin.y + p.y, w: s.w, h: s.h, text: n.label, meta: { kind: n.kind || n.type, tech: n.tech } });
  }
  return elementProps;
}

