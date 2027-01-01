import { layoutImported } from "../formats/graph.js";
import { parseMermaid } from "../formats/mermaid.js";
import { parseSvg } from "../formats/svg-import.js";
import { createElement, selectionRoots, txView } from "../engine/state/operations.js";
import { confirmDialog, toast } from "./overlays.js";

/** Builds nodes and connectors from an imported graph (Mermaid or graph JSON) at the view center. */
export function insertGraph(app, { nodes, edges }, { direction = "LR", label = "Import graph" } = {}) {
  const editor = app.editor;
  const r = editor.visibleRect();
  const center = editor.screenToWorld({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const props = layoutImported({ nodes, edges }, editor.registry, { direction, origin: { x: 0, y: 0 } });
  const all = [...props.values()];
  const w = Math.max(...all.map((p) => p.x + p.w), 0);
  const h = Math.max(...all.map((p) => p.y + p.h), 0);
  const ox = center.x - w / 2;
  const oy = center.y - h / 2;
  const result = editor.transaction(
    label,
    (tx, env) => {
      const idMap = new Map();
      const created = [];
      for (const n of nodes) {
        const p = props.get(n.id);
        const el = createElement(tx, env, p.type, { ...p, x: p.x + ox, y: p.y + oy, style: editor.defaultStyleFor(p.type) });
        idMap.set(n.id, el.id);
        created.push(el);
      }
      for (const e of edges) {
        const conn = editor.createConnectorProps(idMap.get(e.source), idMap.get(e.target), {
          edgeKind: e.kind ?? "generic",
          arrowStart: e.direction === "both" ? "arrow" : "none",
          arrowEnd: e.direction === "none" ? "none" : "arrow",
        });
        created.push(tx.create({ ...conn, id: tx.newId(), text: e.label ?? "" }));
      }
      return created;
    },
    { select: (created) => selectionRoots(txView(editor.store), created.map((c) => c.id)) },
  );
  return result;
}

export async function importMermaidText(app, text) {
  try {
    const parsed = parseMermaid(text);
    if (!parsed.nodes.length) throw new Error("No nodes were found");
    if (parsed.skipped.length && !(await confirmDialog({ title: "Some lines are not supported", message: `${parsed.skipped.length} line${parsed.skipped.length === 1 ? "" : "s"} will be skipped (for example: "${parsed.skipped[0]}"). Subgraphs, styles and click handlers are not imported. Continue?`, confirm: "Import the rest" }))) return;
    insertGraph(app, parsed, { direction: parsed.direction === "TB" || parsed.direction === "BT" ? "TB" : "LR", label: "Import Mermaid" });
    toast(`Imported ${parsed.nodes.length} nodes and ${parsed.edges.length} connections.`);
  } catch (error) {
    toast(`Mermaid import failed: ${error.message}`, { tone: "danger" });
  }
}

/** Imports a restricted static SVG as editable lines and shapes, after showing what is dropped. */
export async function importSvgFile(app, file) {
  const editor = app.editor;
  if (editor.readOnly) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("SVG files are limited to 5 MB");
    const result = parseSvg(await file.text());
    if (!result.shapes.length) throw new Error(result.dropped.length ? `Nothing supported was found. Dropped: ${result.dropped.slice(0, 4).join(", ")}` : "The SVG is empty");
    if (result.dropped.length && !(await confirmDialog({ title: "Part of this SVG cannot be imported", message: `These parts will be dropped: ${result.dropped.slice(0, 8).join(", ")}${result.dropped.length > 8 ? "…" : ""}. Continue with the supported shapes?`, confirm: "Import supported shapes" }))) return;
    const r = editor.visibleRect();
    const center = editor.screenToWorld({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    const b = result.bounds;
    const dx = center.x - (b.minX + b.maxX) / 2;
    const dy = center.y - (b.minY + b.maxY) / 2;
    editor.transaction(
      "Import SVG",
      (tx, env) => result.shapes.map((s) => createElement(tx, env, s.type, { ...s.props, x: s.props.x + dx, y: s.props.y + dy })),
      { select: (created) => created.map((c) => c.id) },
    );
    toast(`Imported ${result.shapes.length} shape${result.shapes.length === 1 ? "" : "s"} from ${file.name}.`);
  } catch (error) {
    toast(`SVG import failed: ${error.message}`, { tone: "danger" });
  }
}
