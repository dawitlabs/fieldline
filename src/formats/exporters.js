import { Editor } from "../engine/editor.js";
import { exportGraph, graphToText } from "./graph.js";
import { exportMermaid } from "./mermaid.js";
import { serializeBoard } from "./native.js";
import { exportPng } from "./png.js";
import { exportSvg } from "./svg.js";

/**
 * Registers the format implementations behind editor.export(format, options):
 *   png -> Blob, svg -> string, native -> string, graph -> object, graph-text -> string, mermaid -> {text, lost}
 */
export function registerExporters() {
  Editor.exporters.set("png", (editor, opts) => exportPng(editor, opts));
  Editor.exporters.set("svg", (editor, opts) => exportSvg(editor, opts));
  Editor.exporters.set("native", (editor, opts) => serializeBoard(editor.getSnapshot(), { includeAssets: opts.includeAssets ?? true, getBlob: (id) => editor.assetSource.get(id) }));
  Editor.exporters.set("graph", async (editor) => exportGraph(editor.getSnapshot(), editor.registry));
  Editor.exporters.set("graph-text", async (editor) => graphToText(exportGraph(editor.getSnapshot(), editor.registry)));
  Editor.exporters.set("mermaid", async (editor, opts) => exportMermaid(exportGraph(editor.getSnapshot(), editor.registry), opts));
}
