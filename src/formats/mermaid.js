/**
 * Mermaid flowchart subset. Export writes deterministic node ids (n1, n2, ...) and escaped labels;
 * geometry, styles and manual routes are not representable and are reported as lost.
 * Import parses a small, documented subset with plain string parsing (no eval, no rendering).
 */

const SHAPES = {
  rect: ["[", "]"],
  service: ["[", "]"],
  ellipse: ["((", "))"],
  diamond: ["{", "}"],
  pill: ["([", "])"],
  database: ["[(", ")]"],
  parallelogram: ["[/", "/]"],
  gateway: ["{{", "}}"],
  document: ["[", "]"],
  queue: ["[", "]"],
  cache: ["[", "]"],
};

/** Escapes a label for use inside Mermaid double quotes. */
export function escapeMermaidLabel(text) {
  return String(text)
    .replace(/\r?\n/g, " ")
    .replace(/"/g, "#quot;")
    .replace(/[<>]/g, (c) => (c === "<" ? "#lt;" : "#gt;"))
    .trim();
}

export function exportMermaid(graph, { direction = "LR" } = {}) {
  const ids = new Map();
  graph.nodes.forEach((n, i) => ids.set(n.id, `n${i + 1}`));
  const lines = [`flowchart ${direction}`];
  for (const n of graph.nodes) {
    const [open, close] = SHAPES[n.type] ?? ["[", "]"];
    lines.push(`  ${ids.get(n.id)}${open}"${escapeMermaidLabel(n.label || n.kind || "node")}"${close}`);
  }
  for (const e of graph.edges) {
    const arrow = e.direction === "none" ? (e.kind === "event" ? "-.-" : "---") : e.direction === "both" ? (e.kind === "event" ? "<-.->" : "<-->") : e.kind === "event" ? "-.->" : "-->";
    const label = e.label ? `|"${escapeMermaidLabel(e.label)}"|` : "";
    lines.push(`  ${ids.get(e.source)} ${arrow}${label} ${ids.get(e.target)}`);
  }
  const lost = ["positions", "sizes", "colors and styles", "manual connector routes", "frames and groups", "freehand drawings, images and free text"];
  return { text: `${lines.join("\n")}\n`, lost, warnings: graph.warnings };
}

const NODE_PATTERNS = [
  [/^\(\((.*)\)\)$/s, "ellipse"],
  [/^\(\[(.*)\]\)$/s, "pill"],
  [/^\[\((.*)\)\]$/s, "database"],
  [/^\{\{(.*)\}\}$/s, "gateway"],
  [/^\[\/(.*)\/\]$/s, "parallelogram"],
  [/^\[(.*)\]$/s, "rect"],
  [/^\((.*)\)$/s, "pill"],
  [/^\{(.*)\}$/s, "diamond"],
];

const ID = /^[A-Za-z_][\w-]{0,63}/;
const ARROWS = ["<-.->", "<-->", "<==>", "-.->", "-.-", "==>", "-->", "---", "--o", "--x"];

function unquote(label) {
  let l = label.trim();
  if (l.length >= 2 && l.startsWith('"') && l.endsWith('"')) l = l.slice(1, -1);
  return l.replace(/#quot;/g, '"').replace(/#lt;/g, "<").replace(/#gt;/g, ">").replace(/<br\s*\/?>/gi, "\n").slice(0, 500);
}

/** Reads "id", "id[label]", "id((label))" etc. at the start of s. */
function readNode(s) {
  const m = ID.exec(s);
  if (!m) return null;
  const id = m[0];
  let rest = s.slice(id.length);
  let shape = null;
  let label = null;
  const openers = ["((", "([", "[(", "{{", "[/", "[", "(", "{"];
  const closers = { "((": "))", "([": "])", "[(": ")]", "{{": "}}", "[/": "/]", "[": "]", "(": ")", "{": "}" };
  for (const op of openers) {
    if (!rest.startsWith(op)) continue;
    const close = closers[op];
    const end = rest.indexOf(close, op.length);
    if (end < 0) return null;
    const token = rest.slice(0, end + close.length);
    for (const [re, type] of NODE_PATTERNS) {
      const mm = re.exec(token);
      if (mm) {
        shape = type;
        label = unquote(mm[1]);
        break;
      }
    }
    rest = rest.slice(token.length);
    break;
  }
  return { id, shape, label, rest };
}

/** Splits a line on ";" statement separators that are not inside double quotes. */
function splitStatements(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Parses a flowchart subset:
 *   flowchart|graph TD|TB|LR|RL|BT
 *   node shapes: [x] (x) ((x)) ([x]) [(x)] {x} {{x}} [/x/]
 *   edges: --> --- -.-> -.- ==> <--> with optional |label| or -- label -->, chains A --> B --> C
 * subgraph, style, classDef, click and other statements are skipped and reported.
 * @returns {{direction: string, nodes: Array, edges: Array, skipped: string[]}}
 */
export function parseMermaid(text, { maxNodes = 2000 } = {}) {
  if (typeof text !== "string" || text.length > 1_000_000) throw new Error("The Mermaid text is too long");
  const lines = text.split(/\r?\n/).map((l) => l.replace(/%%.*$/, "").trim()).filter(Boolean);
  if (!lines.length) throw new Error("The Mermaid text is empty");
  const head = /^(flowchart|graph)\s*(TD|TB|LR|RL|BT)?\s*;?$/i.exec(lines[0]);
  if (!head) throw new Error("Only Mermaid flowcharts (starting with 'flowchart' or 'graph') can be imported");
  const direction = (head[2] ?? "TB").toUpperCase().replace("TD", "TB");
  const nodes = new Map();
  const edges = [];
  const skipped = [];
  const touch = (n) => {
    const existing = nodes.get(n.id);
    if (!existing) {
      if (nodes.size >= maxNodes) throw new Error(`More than ${maxNodes} nodes`);
      nodes.set(n.id, { id: n.id, type: n.shape ?? "rect", label: n.label ?? n.id });
    } else if (n.shape) {
      existing.type = n.shape;
      existing.label = n.label ?? existing.label;
    }
  };
  for (const raw of lines.slice(1)) {
    for (const line of splitStatements(raw)) {
      if (/^(subgraph|end|style|classDef|class|click|linkStyle|direction)\b/i.test(line)) {
        skipped.push(line.slice(0, 60));
        continue;
      }
      let cur = readNode(line);
      if (!cur) {
        skipped.push(line.slice(0, 60));
        continue;
      }
      touch(cur);
      let rest = cur.rest.trim();
      let ok = true;
      while (rest) {
        let label = "";
        let arrow = null;
        const inline = /^--\s*([^-|>][^>]*?)\s*(-->|---)/.exec(rest) ?? /^-\.\s*([^.]+?)\s*(\.->|\.-)/.exec(rest);
        if (inline) {
          label = unquote(inline[1]);
          arrow = inline[2].startsWith(".") ? `-${inline[2]}` : inline[2];
          rest = rest.slice(inline[0].length).trim();
        } else {
          arrow = ARROWS.find((a) => rest.startsWith(a));
          if (!arrow) {
            ok = false;
            break;
          }
          rest = rest.slice(arrow.length).trim();
          const pipe = /^\|([^|]*)\|/.exec(rest);
          if (pipe) {
            label = unquote(pipe[1]);
            rest = rest.slice(pipe[0].length).trim();
          }
        }
        const next = readNode(rest);
        if (!next) {
          ok = false;
          break;
        }
        touch(next);
        edges.push({
          source: cur.id,
          target: next.id,
          label,
          kind: arrow.includes(".") ? "event" : "generic",
          direction: arrow.startsWith("<") ? "both" : arrow.endsWith(">") ? "forward" : "none",
        });
        cur = next;
        rest = next.rest.trim();
      }
      if (!ok) skipped.push(line.slice(0, 60));
    }
  }
  return { direction, nodes: [...nodes.values()], edges, skipped: skipped.slice(0, 20) };
}
