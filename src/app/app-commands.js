import { moveElements, movingSet, selectionRoots, txView } from "../engine/state/operations.js";
import { translateElement } from "../engine/scene/transform.js";
import { createDialog, promptDialog, toast } from "../ui/overlays.js";
import { h, pickFiles } from "../ui/dom.js";

const WORKER_THRESHOLD = 1200;
const dialogs = () => import("../ui/dialogs.js");
const importers = () => import("../ui/importers.js");

/** App-level commands: dialogs, panels, navigation, graph tools and layouts. */
export function registerAppCommands(app) {
  const editor = app.editor;
  const c = (cmd) => editor.commands.register(cmd);
  const view = () => app.view;

  c({ id: "app.palette", label: "Command palette", category: "App", keys: ["Mod+K", "Mod+Shift+P"], palette: false, run: async () => (await import("../ui/palette.js")).openPalette(app) });
  c({ id: "app.export", label: "Export…", category: "File", aliases: ["png", "svg", "mermaid", "download", "image"], keys: ["Mod+Shift+E"], run: async (e, args) => (await dialogs()).openExportDialog(app, args ?? {}) });
  c({ id: "app.download", label: "Download board file", category: "File", aliases: ["backup", "save as"], run: () => app.downloadBoard() });
  c({
    id: "app.save",
    label: "Save now",
    category: "File",
    keys: ["Mod+S"],
    run: async () => {
      if (!app.saveQueue) return;
      await app.saveQueue.flush();
      toast(app.saveQueue.state === "saved" ? "Saved. Fieldline also saves automatically as you work." : "Not saved. See the message at the top.");
    },
  });
  c({ id: "app.import", label: "Import file…", category: "File", aliases: ["open", "svg", "mermaid", "json"], keys: ["Mod+O"], run: async () => {
    const files = await pickFiles({ accept: ".json,.svg,.mmd,.mermaid,application/json,image/svg+xml,image/png,image/jpeg,image/webp,image/gif", multiple: true });
    const images = files.filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type));
    if (images.length) editor.importImages(images);
    const rest = files.filter((f) => !images.includes(f));
    if (rest.length) app.importFiles(rest);
  } });
  c({ id: "app.import-mermaid", label: "Paste Mermaid flowchart…", category: "File", mutates: true, run: () => {
    const d = createDialog("Import Mermaid flowchart");
    const ta = h("textarea", { class: "textarea", rows: 10, placeholder: "flowchart LR\n  A[Client] --> B[API]\n  B --> C[(Database)]", "aria-label": "Mermaid text", style: { fontFamily: "var(--font-mono)" } });
    d.body.append(h("p", { class: "small muted" }, "Supported: flowchart/graph with node shapes and arrows. Subgraphs and styles are skipped."), ta);
    d.foot.append(h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close() }, "Cancel"), h("button", { class: "btn btn-primary", type: "button", onclick: () => {
      const text = ta.value;
      d.close();
      importers().then((m) => m.importMermaidText(app, text));
    } }, "Import"));
  } });
  c({ id: "app.import-graph", label: "Import graph JSON…", category: "File", mutates: true, run: async () => {
    const files = await pickFiles({ accept: ".json,application/json" });
    if (!files[0]) return;
    try {
      const { graphToElements } = await import("../formats/graph.js");
      const parsed = graphToElements(JSON.parse(await files[0].text()));
      (await importers()).insertGraph(app, parsed, { label: "Import graph" });
      for (const w of parsed.warnings) toast(w);
    } catch (error) {
      toast(`Graph import failed: ${error.message}`, { tone: "danger" });
    }
  } });
  c({ id: "app.present", label: "Present frames", category: "View", aliases: ["slides", "presentation"], keys: ["Mod+Alt+P"], run: () => view().startPresentation() });
  c({
    id: "app.print",
    label: "Print…",
    category: "File",
    aliases: ["pdf", "paper"],
    keys: ["Mod+P"],
    run: async (e, args) => {
      const scope = args?.frameId ? { frameId: args.frameId } : e.selection.length ? "selection" : "all";
      let blob;
      try {
        blob = await e.export("png", { scope, scale: 2, maxWidth: 4000, maxHeight: 4000, background: true });
      } catch (error) {
        toast(error.message, { tone: "danger" });
        return;
      }
      const url = URL.createObjectURL(blob);
      const title = scope.frameId ? e.store.get(scope.frameId)?.name || "Frame" : e.store.meta.title;
      const view = h("div", { class: "print-view" }, h("h1", {}, title), h("img", { src: url, alt: title }));
      document.body.append(view);
      await view.querySelector("img").decode().catch(() => {});
      const cleanup = () => {
        view.remove();
        URL.revokeObjectURL(url);
        window.removeEventListener("afterprint", cleanup);
      };
      window.addEventListener("afterprint", cleanup);
      window.print();
      // Some browsers return from print() before the dialog closes and never fire afterprint.
      setTimeout(() => document.body.contains(view) && cleanup(), 60_000);
    },
  });
  c({ id: "app.settings", label: "Settings", category: "App", aliases: ["preferences", "theme"], keys: ["Mod+,"], run: async () => (await dialogs()).openSettings(app) });
  c({ id: "app.shortcuts", label: "Keyboard shortcuts", category: "Help", aliases: ["help", "keys"], keys: ["?"], run: async () => (await dialogs()).openShortcuts(app) });
  c({ id: "app.templates", label: "New board from template…", category: "File", run: async () => (await dialogs()).openTemplates(app) });
  c({ id: "app.new-board", label: "New board", category: "File", run: () => app.createBoard() });
  c({ id: "app.library", label: "All boards", category: "File", aliases: ["library", "home"], run: () => (location.hash = "#/library") });
  c({ id: "app.history", label: "Version history…", category: "File", aliases: ["revisions", "checkpoints", "restore"], run: async () => (await dialogs()).openHistory(app) });
  c({ id: "app.checkpoint", label: "Save checkpoint…", category: "File", run: async () => (await dialogs()).saveCheckpoint(app) });
  c({ id: "app.duplicate-board", label: "Duplicate board", category: "File", run: () => app.duplicateCurrent() });
  c({ id: "app.theme", label: "Toggle dark theme", category: "View", run: () => app.setPref("theme", app.effectiveTheme() === "dark" ? "light" : "dark") });

  c({ id: "view.toggle-outline", label: "Toggle outline", category: "View", aliases: ["layers"], keys: ["Mod+Shift+O"], run: () => view().togglePanel("outline") });
  c({ id: "view.toggle-components", label: "Toggle components", category: "View", aliases: ["library", "symbols"], run: () => view().togglePanel("components") });
  c({ id: "view.toggle-inspector", label: "Toggle properties panel", category: "View", aliases: ["inspector"], keys: ["Mod+Alt+I"], run: () => view().togglePanel("inspector") });

  c({ id: "graph.inspect", label: "Graph insights", category: "Diagram", aliases: ["cycles", "orphans", "analysis"], run: async () => (await dialogs()).openGraphInsights(app) });
  const highlight = (dir) => async (e) => {
    const sel = e.getSelectedElements().filter((x) => e.registry.get(x.type)?.bindable);
    if (!sel.length) return;
    const { buildGraph, reachable } = await import("../engine/graph/analysis.js");
    const graph = buildGraph([...e.store.elements.values()], (t) => e.registry.get(t));
    const ids = new Set(sel.map((x) => x.id));
    for (const s of sel) {
      if (!graph.nodes.has(s.id)) continue;
      const r = reachable(graph, s.id, dir);
      for (const n of r.nodes) ids.add(n);
      for (const x of r.edges) ids.add(x);
    }
    e.setSelection([...ids]);
    e.announce(`${ids.size - sel.length} connected elements selected`);
  };
  const needsNode = (e) => (e.getSelectedElements().some((x) => e.registry.get(x.type)?.bindable) ? true : "Select a shape first");
  c({ id: "graph.highlight-downstream", label: "Select downstream", category: "Diagram", aliases: ["dependents"], when: needsNode, run: highlight("out") });
  c({ id: "graph.highlight-upstream", label: "Select upstream", category: "Diagram", aliases: ["dependencies"], when: needsNode, run: highlight("in") });
  c({ id: "graph.copy-mermaid", label: "Copy as Mermaid", category: "Diagram", run: async (e) => {
    const m = await e.export("mermaid");
    try {
      await navigator.clipboard.writeText(m.text);
      toast("Mermaid flowchart copied. Positions and styles are not included.");
    } catch {
      toast("The browser did not allow copying. Use Export instead.", { tone: "danger" });
    }
  } });
  c({ id: "graph.copy-text", label: "Copy graph as text", category: "Diagram", run: async (e) => {
    try {
      await navigator.clipboard.writeText(await e.export("graph-text"));
      toast("Graph summary copied.");
    } catch {
      toast("The browser did not allow copying. Use Export instead.", { tone: "danger" });
    }
  } });

  for (const [id, label, compute] of [
    ["layout.layered-tb", "Auto layout: top to bottom", (L, n, e) => L.layeredLayout(n, e, { direction: "TB" })],
    ["layout.layered-lr", "Auto layout: left to right", (L, n, e) => L.layeredLayout(n, e, { direction: "LR" })],
    ["layout.tree", "Auto layout: tree", (L, n, e) => L.treeLayout(n, e, { direction: "TB" })],
    ["layout.mindmap", "Auto layout: mind map", (L, n, e) => L.treeLayout(n, e, { mode: "mindmap", undirected: true })],
    ["layout.grid", "Arrange in a grid", (L, n) => L.gridLayout(n)],
  ]) {
    c({ id, label, category: "Layout", aliases: ["arrange", "organize", "tidy"], mutates: true, run: () => runLayout(app, label, compute, id) });
  }

  c({
    id: "frame.fit-content",
    label: "Fit frame to content",
    category: "Diagram",
    mutates: true,
    when: (e) => (e.getSelectedElements().some((x) => x.type === "frame" && e.store.childrenOf(x.id).size) ? true : "Select a frame with content"),
    run: (e) =>
      e.transaction("Fit frame", (tx) => {
        for (const f of e.getSelectedElements().filter((x) => x.type === "frame")) {
          const ids = [...movingSet(txView(e.store), [f.id])].filter((id) => id !== f.id);
          const b = e.selectionBounds(ids);
          if (!Number.isFinite(b.minX)) continue;
          const pad = 32;
          tx.update(f.id, { x: b.minX - pad, y: b.minY - pad, w: b.maxX - b.minX + pad * 2, h: b.maxY - b.minY + pad * 2 });
        }
      }),
  });
  c({
    id: "frame.rename",
    label: "Rename frame",
    category: "Diagram",
    mutates: true,
    when: (e) => (e.getSelectedElements().length === 1 && e.getSelectedElements()[0].type === "frame" ? true : "Select one frame"),
    run: async (e) => {
      const f = e.getSelectedElements()[0];
      const name = await promptDialog({ title: "Rename frame", label: "Name", value: f.name });
      if (name !== null) e.transaction("Rename frame", (tx) => tx.update(f.id, { name: name || "Frame" }));
    },
  });
  c({
    id: "frame.wrap",
    label: "Wrap selection in a frame",
    category: "Diagram",
    mutates: true,
    when: (e) => (e.selection.length ? true : "Select something first"),
    run: (e) => {
      const roots = selectionRoots(txView(e.store), e.selection).filter((id) => e.store.get(id).parentId === null);
      const b = e.selectionBounds(roots);
      if (!Number.isFinite(b.minX)) return;
      const pad = 40;
      const r = e.createElement("frame", { x: b.minX - pad, y: b.minY - pad, w: b.maxX - b.minX + pad * 2, h: b.maxY - b.minY + pad * 2, name: "Frame" }, { label: "Wrap in frame" });
      if (!r.ok) return;
      e.transaction("Wrap in frame", (tx) => roots.forEach((id, i) => tx.update(id, { parentId: r.value.id, z: i * 1024 })));
      e.history.mergeLast(2, "Wrap in frame");
      e.setSelection([r.value.id]);
    },
  });
  c({
    id: "library.save-selection",
    label: "Save selection as component",
    category: "Diagram",
    when: (e) => (e.selection.length ? true : "Select something first"),
    run: async () => {
      await view().togglePanel("components", true);
      view().panels.components.el.querySelector('[data-tab="library"]')?.click();
    },
  });
}

/**
 * Computes a layout for the selection (or the whole graph), previews it, and applies it as one
 * undo step when confirmed. Large graphs compute in a worker so the editor stays responsive.
 */
async function runLayout(app, label, compute, id) {
  const editor = app.editor;
  const [L, { buildGraph }] = await Promise.all([import("../engine/graph/layout.js"), import("../engine/graph/analysis.js")]);
  const all = [...editor.store.elements.values()];
  const graph = buildGraph(all, (t) => editor.registry.get(t));
  const selected = editor.getSelectedElements().filter((x) => editor.registry.get(x.type)?.bindable && x.type !== "frame");
  const isGrid = id === "layout.grid";
  let nodes = selected.length >= 2 ? selected : isGrid ? editor.getSelectedElements() : [...graph.nodes.values()];
  nodes = nodes.filter((n) => n.type !== "connector" && n.type !== "group" && !editor.registry.get(n.type)?.derivedBounds);
  const locked = nodes.filter((n) => n.locked);
  nodes = nodes.filter((n) => !n.locked);
  if (nodes.length < 2) {
    toast(isGrid ? "Select two or more elements to arrange." : "Connect at least two shapes, or select them, to lay out a diagram.");
    return;
  }
  const ids = new Set(nodes.map((n) => n.id));
  const plain = nodes.map((n) => ({ id: n.id, w: n.w, h: n.h, x: n.x, y: n.y }));
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => ({ source: e.source, target: e.target }));
  let positions;
  try {
    positions = nodes.length > WORKER_THRESHOLD ? await layoutInWorker(id, plain, edges) : compute(L, plain, edges);
  } catch (error) {
    toast(`Layout failed: ${error.message}`, { tone: "danger" });
    return;
  }
  positions = L.anchorToOriginal(plain, positions);
  const revision = editor.store.revision;
  const tx = txView(editor.store);
  const overrides = new Map();
  for (const n of nodes) {
    const p = positions.get(n.id);
    const dx = p.x - n.x;
    const dy = p.y - n.y;
    for (const mid of movingSet(tx, [n.id])) overrides.set(mid, translateElement(editor.store.get(mid), dx, dy, ids));
  }
  editor.setPreview(overrides);
  const overlapCount = L.overlaps(plain, positions).length;
  const notes = [];
  if (locked.length) notes.push(`${locked.length} locked element${locked.length === 1 ? " stays" : "s stay"} in place.`);
  if (overlapCount) notes.push(`${overlapCount} overlap${overlapCount === 1 ? "" : "s"} remain.`);
  app.view.showBanner({
    kind: "layout",
    text: `Preview: ${label.replace("Auto layout: ", "")} for ${nodes.length} elements. ${notes.join(" ")}`,
    actions: [
      {
        label: "Apply",
        run: () => {
          app.view.hideBanner();
          editor.clearPreview();
          if (editor.store.revision !== revision) {
            toast("The board changed during the preview. Run the layout again.");
            return;
          }
          editor.transaction(label, (t) => {
            for (const n of nodes) {
              const p = positions.get(n.id);
              moveElements(t, [n.id], p.x - n.x, p.y - n.y);
            }
            for (const e of graph.edges) {
              if (!ids.has(e.source) && !ids.has(e.target)) continue;
              const conn = t.get(e.id);
              if (conn?.data.waypoints.length) t.update(e.id, { data: { waypoints: [] } });
            }
          });
          editor.fit("all", { maxZoom: editor.camera.zoom });
        },
      },
      { label: "Cancel", run: () => {
        app.view.hideBanner();
        editor.clearPreview();
      } },
    ],
  });
}

function layoutInWorker(kind, nodes, edges) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL("../workers/layout-worker.js", import.meta.url), { type: "module" });
    } catch (error) {
      reject(error);
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error("Layout took longer than 20 seconds and was cancelled"));
    }, 20_000);
    worker.onmessage = (e) => {
      clearTimeout(timer);
      worker.terminate();
      if (e.data?.error) reject(new Error(e.data.error));
      else resolve(new Map(e.data.positions));
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(e.message || "Layout worker failed"));
    };
    worker.postMessage({ kind, nodes, edges });
  });
}
