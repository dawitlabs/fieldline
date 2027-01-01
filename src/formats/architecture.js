import { registerBuiltins } from "../engine/entities/builtins.js";
import { Registry } from "../engine/entities/registry.js";
import { layeredLayout } from "../engine/graph/layout.js";
import { boxWorldBounds } from "../engine/scene/geometry.js";
import { SceneIndex } from "../engine/scene/scene-index.js";
import { createElement } from "../engine/state/operations.js";
import { EDGE_KINDS } from "../engine/state/schema.js";
import { createDocumentMeta, DocumentStore } from "../engine/state/store.js";

/**
 * Architecture as code: a small line-based text format for nodes, containers and connections
 * (documented in docs/format.md). It describes structure only; positions come from the layered
 * layout on import, and styles are not kept.
 *
 * Model: {title, direction, nodes: [{id, type, label, kind, tech, parent}], edges: [{source, target, label, kind, direction}]}
 */

export const ARCHITECTURE_HEADER = "fieldline-architecture 1";
export const ARCHITECTURE_EXTENSION = ".arch.txt";
export const ARCHITECTURE_LIMITS = Object.freeze({ bytes: 2_000_000, nodes: 5_000, edges: 20_000 });

const CONTAINERS = new Set(["frame", "group", "boundary"]);
const NOT_REPRESENTED = new Set(["connector", "path", "freehand", "image", "unknown"]);
const ARROWS = { "->": "forward", "<-": "back", "<->": "both", "--": "none" };
const ARROW_OF = Object.fromEntries(Object.entries(ARROWS).map(([a, d]) => [d, a]));
const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
// Ids the editor generates (createId): a letter, "_", 16 base-36 characters. Those are exported as
// slugs of the label; any other valid id came from architecture text and is kept.
const GENERATED_ID = /^[a-z]_[0-9a-z]{16}$/;
const PAD = { frame: [40, 40], boundary: [40, 56], group: [0, 0] };

export class ArchitectureError extends Error {
  constructor(message, line = 0) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = "ArchitectureError";
    this.line = line;
  }
}

const labelField = (type) => (type === "frame" || type === "group" ? "name" : "text");
const defaultKind = (registry, type) => registry.get(type)?.defaults().meta?.kind ?? "";

function slug(text, fallback) {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return /^[a-z_]/.test(s) ? s : s ? `n_${s}` : fallback.replace(/[^A-Za-z0-9_]/g, "_");
}

/**
 * Reads the architecture of a board. Frames and groups contain their children; a boundary
 * contains the elements of the same parent whose center lies inside it (boundaries are drawn
 * around things rather than owning them).
 * @returns {{model: object, skipped: {id: string, type: string, reason: string}[]}}
 */
export function architectureFromDocument(doc, registry) {
  const byId = new Map(doc.elements.map((e) => [e.id, e]));
  const skipped = [];
  const kept = [];
  for (const el of doc.elements) {
    if (el.type === "connector") continue;
    if (NOT_REPRESENTED.has(el.type) || !registry.get(el.type)) skipped.push({ id: el.id, type: el.type, reason: "drawings and images have no place in the architecture" });
    else kept.push(el);
  }
  const keptIds = new Set(kept.map((e) => e.id));
  const structural = (el) => {
    for (let p = el.parentId; p !== null; p = byId.get(p)?.parentId ?? null) if (keptIds.has(p) && (byId.get(p).type === "frame" || byId.get(p).type === "group")) return p;
    return null;
  };
  const boxes = new Map();
  const boxOf = (el) => {
    if (boxes.has(el.id)) return boxes.get(el.id);
    let b;
    if (el.type === "group") {
      b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const c of doc.elements) {
        if (c.parentId !== el.id || c.type === "connector") continue;
        const cb = boxOf(c);
        b = { minX: Math.min(b.minX, cb.minX), minY: Math.min(b.minY, cb.minY), maxX: Math.max(b.maxX, cb.maxX), maxY: Math.max(b.maxY, cb.maxY) };
      }
    } else b = boxWorldBounds(el, registry);
    boxes.set(el.id, b);
    return b;
  };
  const area = (b) => Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
  const parentOf = new Map();
  const boundaries = kept.filter((e) => e.type === "boundary");
  for (const el of kept) {
    let parent = structural(el);
    const b = boxOf(el);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    let best = null;
    for (const bd of boundaries) {
      if (bd === el || structural(bd) !== parent) continue;
      const bb = boxOf(bd);
      if (cx < bb.minX || cx > bb.maxX || cy < bb.minY || cy > bb.maxY || area(bb) <= area(b)) continue;
      if (!best || area(bb) < area(boxOf(best))) best = bd;
    }
    if (best) parent = best.id;
    parentOf.set(el.id, parent);
  }

  const ids = new Map();
  const used = new Set();
  for (const el of kept) {
    if (!ID.test(el.id) || GENERATED_ID.test(el.id)) continue;
    ids.set(el.id, el.id);
    used.add(el.id);
  }
  for (const el of kept) {
    if (ids.has(el.id)) continue;
    const base = slug(String(el[labelField(el.type)] ?? ""), el.type);
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
    used.add(id);
    ids.set(el.id, id);
  }
  const children = new Map();
  for (const el of kept) {
    const p = parentOf.get(el.id);
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(el);
  }
  const nodes = [];
  const walk = (parent) => {
    for (const el of children.get(parent) ?? []) {
      const kind = el.meta.kind && el.meta.kind !== defaultKind(registry, el.type) ? el.meta.kind : "";
      nodes.push({ id: ids.get(el.id), type: el.type, label: String(el[labelField(el.type)] ?? ""), kind, tech: el.meta.tech ?? "", parent: parent === null ? null : ids.get(parent) });
      if (CONTAINERS.has(el.type)) walk(el.id);
    }
  };
  walk(null);

  const edges = [];
  for (const c of doc.elements) {
    if (c.type !== "connector") continue;
    const s = ids.get(c.data.start.targetId);
    const t = ids.get(c.data.end.targetId);
    if (!s || !t) {
      skipped.push({ id: c.id, type: c.type, reason: "connector not attached at both ends" });
      continue;
    }
    const start = c.data.arrowStart !== "none";
    const end = c.data.arrowEnd !== "none";
    edges.push({ source: s, target: t, label: c.text ?? "", kind: c.data.edgeKind === "generic" ? "" : c.data.edgeKind, direction: start && end ? "both" : end ? "forward" : start ? "back" : "none" });
  }
  return { model: { title: doc.meta?.title ?? null, direction: null, nodes, edges }, skipped };
}

const quote = (s) => JSON.stringify(s);

/** Writes a model as architecture text. Deterministic: the same model always gives the same text. */
export function serializeArchitecture(model) {
  const lines = [ARCHITECTURE_HEADER];
  if (model.title) lines.push(`title ${quote(model.title)}`);
  if (model.direction) lines.push(`direction ${model.direction}`);
  lines.push("");
  const children = new Map();
  for (const n of model.nodes) {
    if (!children.has(n.parent)) children.set(n.parent, []);
    children.get(n.parent).push(n);
  }
  const write = (parent, depth) => {
    const pad = "  ".repeat(depth);
    for (const n of children.get(parent) ?? []) {
      let line = `${pad}${n.type} ${n.id} ${quote(n.label)}`;
      if (n.kind) line += ` kind ${quote(n.kind)}`;
      if (n.tech) line += ` tech ${quote(n.tech)}`;
      if (CONTAINERS.has(n.type)) {
        lines.push(`${line} {`);
        write(n.id, depth + 1);
        lines.push(`${pad}}`);
      } else lines.push(line);
    }
  };
  write(null, 0);
  if (model.edges.length) lines.push("");
  for (const e of model.edges) {
    let line = `${e.source} ${ARROW_OF[e.direction]} ${e.target}`;
    if (e.label) line += ` ${quote(e.label)}`;
    if (e.kind) line += ` ${e.kind}`;
    lines.push(line);
  }
  return `${lines.join("\n")}\n`;
}

function tokenize(line, no) {
  const tokens = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length) throw new ArchitectureError("a quoted text is not closed", no);
      let value;
      try {
        value = JSON.parse(line.slice(i, j + 1));
      } catch {
        throw new ArchitectureError("a quoted text has an invalid escape", no);
      }
      tokens.push({ text: value, quoted: true });
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] !== " " && line[j] !== "\t" && line[j] !== '"') j++;
    tokens.push({ text: line.slice(i, j), quoted: false });
    i = j;
  }
  return tokens;
}

/**
 * Parses architecture text into a model, validating every line.
 * @param {string} text
 * @param {{types: Set<string>}} options  element types the editor knows
 * @throws {ArchitectureError} with the line number of the first problem
 */
export function parseArchitecture(text, { types }) {
  if (typeof text !== "string") throw new ArchitectureError("Expected text");
  if (text.length > ARCHITECTURE_LIMITS.bytes) throw new ArchitectureError(`The text is larger than ${ARCHITECTURE_LIMITS.bytes / 1_000_000} MB`);
  const model = { title: null, direction: null, nodes: [], edges: [] };
  const seen = new Set();
  const stack = [];
  const edgeLines = [];
  let headerSeen = false;
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const no = idx + 1;
    const raw = lines[idx].trim();
    if (!raw || raw.startsWith("#")) continue;
    const t = tokenize(raw, no);
    const word = (k) => (t[k] && !t[k].quoted ? t[k].text : null);
    if (!headerSeen) {
      if (t.length !== 2 || word(0) !== "fieldline-architecture" || word(1) !== "1") throw new ArchitectureError(`the text must start with "${ARCHITECTURE_HEADER}"`, no);
      headerSeen = true;
      continue;
    }
    if (word(0) === "}" && t.length === 1) {
      if (!stack.length) throw new ArchitectureError('"}" has no open container', no);
      stack.pop();
      continue;
    }
    if (word(0) === "title" && t.length === 2 && t[1].quoted && !stack.length) {
      model.title = t[1].text.slice(0, 200);
      continue;
    }
    if (word(0) === "direction" && t.length === 2 && !stack.length) {
      if (word(1) !== "LR" && word(1) !== "TB") throw new ArchitectureError("direction must be LR or TB", no);
      model.direction = word(1);
      continue;
    }
    if (t.length >= 3 && word(1) in ARROWS) {
      const [s, , d] = [word(0), null, word(2)];
      if (!s || !d) throw new ArchitectureError("a connection needs two node ids", no);
      let k = 3;
      let label = "";
      if (t[k]?.quoted) label = t[k++].text;
      let kind = "";
      if (t[k] && !t[k].quoted) {
        kind = t[k++].text;
        if (!EDGE_KINDS.includes(kind) || kind === "generic") throw new ArchitectureError(`unknown connection kind "${kind}"; use ${EDGE_KINDS.filter((x) => x !== "generic").join(", ")}`, no);
      }
      if (k !== t.length) throw new ArchitectureError("unexpected text after the connection", no);
      if (label.length > 5_000) throw new ArchitectureError("the label is too long", no);
      if (model.edges.length >= ARCHITECTURE_LIMITS.edges) throw new ArchitectureError(`more than ${ARCHITECTURE_LIMITS.edges} connections`, no);
      model.edges.push({ source: s, target: d, label, kind, direction: ARROWS[word(1)] });
      edgeLines.push(no);
      continue;
    }
    const type = word(0);
    const id = word(1);
    if (!type || !id || !t[2]?.quoted) throw new ArchitectureError('expected a node (type id "label"), a connection (a -> b) or "}"', no);
    if (!types.has(type) || NOT_REPRESENTED.has(type)) throw new ArchitectureError(`unknown node type "${type}"`, no);
    if (!ID.test(id)) throw new ArchitectureError(`"${id}" is not a valid id: use letters, digits, _ and -, starting with a letter`, no);
    if (seen.has(id)) throw new ArchitectureError(`the id "${id}" is used twice`, no);
    const node = { id, type, label: t[2].text.slice(0, 5_000), kind: "", tech: "", parent: stack.length ? stack[stack.length - 1] : null };
    let k = 3;
    while (k < t.length && (word(k) === "kind" || word(k) === "tech")) {
      if (!t[k + 1]?.quoted) throw new ArchitectureError(`${word(k)} needs a quoted value`, no);
      node[word(k)] = t[k + 1].text.slice(0, word(k) === "kind" ? 64 : 200);
      k += 2;
    }
    const opens = word(k) === "{";
    if (opens) k++;
    if (k !== t.length) throw new ArchitectureError("unexpected text after the node", no);
    if (opens && !CONTAINERS.has(type)) throw new ArchitectureError(`a ${type} cannot contain other nodes; use frame, group or boundary`, no);
    if (model.nodes.length >= ARCHITECTURE_LIMITS.nodes) throw new ArchitectureError(`more than ${ARCHITECTURE_LIMITS.nodes} nodes`, no);
    if (stack.length >= 12) throw new ArchitectureError("containers are nested too deeply", no);
    seen.add(id);
    model.nodes.push(node);
    if (opens) stack.push(id);
  }
  if (!headerSeen) throw new ArchitectureError(`the text must start with "${ARCHITECTURE_HEADER}"`);
  if (stack.length) throw new ArchitectureError(`the container "${stack[stack.length - 1]}" is not closed with "}"`);
  model.edges.forEach((e, i) => {
    for (const end of [e.source, e.target]) if (!seen.has(end)) throw new ArchitectureError(`"${end}" is not declared as a node`, edgeLines[i]);
  });
  return model;
}

/**
 * Builds a board from a model, laid out with the layered layout: every container is laid out on
 * its own and then placed as one box in its parent's layout, so containers never overlap.
 * @param {{background?: string, nodeStyle?: object, lineStyle?: object}} [options]  colors for the current theme
 * @returns {{doc: {meta, elements, assets}, warnings: string[]}}
 */
export function architectureToDocument(model, registry = registerBuiltins(new Registry()), { background = "#ffffff", nodeStyle = {}, lineStyle = {} } = {}) {
  const warnings = [];
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const members = new Map();
  for (const n of model.nodes) {
    if (!members.has(n.parent)) members.set(n.parent, []);
    members.get(n.parent).push(n);
  }
  const drop = new Set(model.nodes.filter((n) => n.type === "group" && !(members.get(n.id) ?? []).length).map((n) => n.id));
  if (drop.size) warnings.push(`${drop.size} empty group${drop.size === 1 ? " was" : "s were"} left out.`);
  const direction = model.direction ?? "LR";
  const size = new Map();
  const rel = new Map();
  const memberAt = (id, level) => {
    for (let cur = byId.get(id); cur; cur = byId.get(cur.parent)) if (cur.parent === level) return cur.id;
    return null;
  };
  const layout = (level) => {
    const list = (members.get(level) ?? []).filter((n) => !drop.has(n.id));
    for (const n of list) {
      if (CONTAINERS.has(n.type)) layout(n.id);
      else {
        const d = registry.get(n.type).defaults();
        size.set(n.id, { w: d.w ?? 160, h: d.h ?? 80 });
      }
    }
    const inLevel = new Set(list.map((n) => n.id));
    const edges = [];
    const keys = new Set();
    for (const e of model.edges) {
      const a = memberAt(e.source, level);
      const b = memberAt(e.target, level);
      if (!a || !b || a === b || !inLevel.has(a) || !inLevel.has(b) || keys.has(`${a}>${b}`)) continue;
      keys.add(`${a}>${b}`);
      edges.push({ source: a, target: b });
    }
    const pos = list.length ? layeredLayout(list.map((n) => ({ id: n.id, ...size.get(n.id) })), edges, { direction }) : new Map();
    let w = 0;
    let h = 0;
    for (const n of list) {
      const p = pos.get(n.id) ?? { x: 0, y: 0 };
      rel.set(n.id, p);
      w = Math.max(w, p.x + size.get(n.id).w);
      h = Math.max(h, p.y + size.get(n.id).h);
    }
    if (level !== null) {
      const type = byId.get(level).type;
      const [px, top] = PAD[type];
      size.set(level, list.length ? { w: w + px * 2, h: h + top + px } : { w: 240, h: 160 });
    }
  };
  layout(null);

  const store = new DocumentStore(registry, createDocumentMeta({ title: model.title || "Imported architecture", background }));
  const scene = new SceneIndex(store);
  store.subscribe((e) => scene.apply(e));
  const env = { registry, scene };
  const r = store.transact((tx) => {
    const created = new Map();
    const place = (level, ox, oy, parentId) => {
      for (const n of members.get(level) ?? []) {
        if (drop.has(n.id)) continue;
        const p = rel.get(n.id);
        const x = ox + p.x;
        const y = oy + p.y;
        const meta = { tech: n.tech, ...(n.kind ? { kind: n.kind } : {}) };
        // Boundaries and text keep their transparent fill; everything else takes the theme colors.
        const style = n.type === "boundary" || n.type === "text" ? { stroke: nodeStyle.stroke, textColor: nodeStyle.textColor } : nodeStyle;
        const props = { id: n.id, x, y, [labelField(n.type)]: n.label, meta, parentId, style: Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined)) };
        if (n.type !== "group") Object.assign(props, size.get(n.id));
        const el = createElement(tx, env, n.type, props);
        created.set(n.id, el.id);
        if (CONTAINERS.has(n.type)) {
          const [px, top] = PAD[n.type];
          // A boundary is drawn around its members rather than owning them, as on the canvas.
          place(n.id, x + px, y + top, n.type === "boundary" ? parentId : el.id);
        }
      }
    };
    place(null, 0, 0, null);
    for (const e of model.edges) {
      const s = created.get(e.source);
      const t = created.get(e.target);
      if (!s || !t) continue;
      createElement(tx, env, "connector", {
        text: e.label,
        style: lineStyle,
        data: {
          route: "orthogonal",
          edgeKind: e.kind || "generic",
          arrowStart: e.direction === "both" || e.direction === "back" ? "arrow" : "none",
          arrowEnd: e.direction === "both" || e.direction === "forward" ? "arrow" : "none",
          start: { x: 0, y: 0, targetId: s, anchor: null },
          end: { x: 0, y: 0, targetId: t, anchor: null },
        },
      });
    }
  });
  if (!r.ok) throw new ArchitectureError(r.error.message);
  return { doc: store.snapshot(), warnings };
}

/** Editor types that can appear in architecture text. */
export function architectureTypes(registry) {
  return new Set(registry.types().filter((t) => !NOT_REPRESENTED.has(t)));
}
