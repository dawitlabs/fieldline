import { Editor } from "../engine/editor.js";

/**
 * Registers the format implementations behind editor.export(format, options):
 *   png -> Blob, svg -> string, native -> string, graph -> object, graph-text -> string, mermaid -> {text, lost},
 *   architecture -> {text, skipped}
 * Format modules load on first use so they do not count against startup size.
 */
export function registerExporters() {
  Editor.exporters.set("png", async (editor, opts) => (await import("./png.js")).exportPng(editor, opts));
  Editor.exporters.set("svg", async (editor, opts) => (await import("./svg.js")).exportSvg(editor, opts));
  Editor.exporters.set("native", async (editor, opts) =>
    (await import("./native.js")).serializeBoard(editor.getSnapshot(), { includeAssets: opts.includeAssets ?? true, getBlob: (id) => editor.assetSource.get(id) }),
  );
  Editor.exporters.set("graph", async (editor) => (await import("./graph.js")).exportGraph(editor.getSnapshot(), editor.registry));
  Editor.exporters.set("graph-text", async (editor) => {
    const g = await import("./graph.js");
    return g.graphToText(g.exportGraph(editor.getSnapshot(), editor.registry));
  });
  Editor.exporters.set("architecture", async (editor) => {
    const a = await import("./architecture.js");
    const { model, skipped } = a.architectureFromDocument(editor.getSnapshot(), editor.registry);
    return { text: a.serializeArchitecture(model), skipped };
  });
  Editor.exporters.set("mermaid", async (editor, opts) => {
    const [g, m] = await Promise.all([import("./graph.js"), import("./mermaid.js")]);
    return m.exportMermaid(g.exportGraph(editor.getSnapshot(), editor.registry), opts);
  });
}
