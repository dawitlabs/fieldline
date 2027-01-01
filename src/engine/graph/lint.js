import { buildGraph, cycles } from "./analysis.js";

/**
 * Architecture lint: pure rules over a board's elements. Each rule returns findings of the form
 * {message, ids}; ids are the elements to select when the finding is clicked. Rules describe the
 * drawing, not the running system.
 */

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const labelOf = (el) => clean(el?.text || el?.name).slice(0, 60);

/** Shared inputs of every rule, built once per run. */
export function lintContext(elements, defOf) {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const graph = buildGraph(elements, defOf);
  const name = (id) => {
    const el = byId.get(id);
    return labelOf(el) || defOf(el?.type)?.label || "Unnamed";
  };
  return { elements, byId, graph, defOf, name };
}

export function unconnectedNodes(ctx) {
  const { graph, name } = ctx;
  const out = [];
  for (const id of graph.nodes.keys()) {
    if (graph.out.get(id).length || graph.inc.get(id).length) continue;
    out.push({ message: `"${name(id)}" has no connections.`, ids: [id] });
  }
  return out;
}

export function dependencyCycles(ctx) {
  const { graph, name } = ctx;
  return cycles(graph).map((comp) => {
    const members = new Set(comp);
    const edges = graph.edges.filter((e) => members.has(e.source) && members.has(e.target)).map((e) => e.id);
    const names = comp.map(name);
    const text = comp.length === 1 ? `"${names[0]}" connects to itself.` : `Cycle between ${names.map((n) => `"${n}"`).join(", ")}.`;
    return { message: text, ids: [...comp, ...edges] };
  });
}

export function freeEnds(ctx) {
  const { graph, byId, name } = ctx;
  return graph.dangling.map((c) => {
    const s = byId.has(c.data.start.targetId) ? c.data.start.targetId : null;
    const t = byId.has(c.data.end.targetId) ? c.data.end.targetId : null;
    const label = labelOf(c);
    const what = label ? `Connector "${label}"` : "A connector";
    const message = s || t ? `${what} from "${name(s ?? t)}" has a free end.` : `${what} is not attached at either end.`;
    return { message, ids: [c.id] };
  });
}

const OWNED = /^(?:database|db)\s+owned\s+by\s+(.+)$/i;
const roleOf = (el) => clean(el.meta?.kind).toLowerCase() || el.type;
const isService = (el) => roleOf(el) === "service";
const isDatabase = (el) => /^(?:database|db)\b/.test(roleOf(el));

/**
 * A database declares its owner in its kind, "database owned by Orders service". Any other service
 * connected to it, in either direction, is reported. Without that declaration the rule is silent.
 */
export function foreignDatabaseAccess(ctx) {
  const { graph, name } = ctx;
  const out = [];
  for (const e of graph.edges) {
    for (const [dbId, svcId] of [
      [e.target, e.source],
      [e.source, e.target],
    ]) {
      const db = graph.nodes.get(dbId);
      const svc = graph.nodes.get(svcId);
      if (!db || !svc || !isDatabase(db) || !isService(svc)) continue;
      const owner = clean(db.meta?.kind).match(OWNED)?.[1];
      if (!owner || owner.toLowerCase() === name(svcId).toLowerCase()) continue;
      out.push({ message: `"${name(svcId)}" uses "${name(dbId)}", which belongs to "${owner}".`, ids: [svcId, dbId, e.id] });
    }
  }
  return out;
}

export function duplicateNames(ctx) {
  const { graph, name } = ctx;
  const groups = new Map();
  for (const [id, el] of graph.nodes) {
    const key = labelOf(el).toLowerCase();
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  return [...groups.values()].filter((ids) => ids.length > 1).map((ids) => ({ message: `${ids.length} nodes are named "${name(ids[0])}".`, ids }));
}

export const LINT_RULES = [
  { id: "unconnected", title: "Every node is connected", check: unconnectedNodes },
  { id: "cycles", title: "No dependency cycles", check: dependencyCycles },
  { id: "free-ends", title: "Every connector is attached at both ends", check: freeEnds },
  { id: "foreign-database", title: "Services use only their own databases", check: foreignDatabaseAccess },
  { id: "duplicate-names", title: "Node names are unique", check: duplicateNames },
];

/** Runs every rule. @returns {{id, title, findings: {message: string, ids: string[]}[]}[]} */
export function lintBoard(elements, defOf) {
  const ctx = lintContext(elements, defOf);
  return LINT_RULES.map((r) => ({ id: r.id, title: r.title, findings: r.check(ctx) }));
}
