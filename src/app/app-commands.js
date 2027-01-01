import { movingSet, selectionRoots, txView } from "../engine/state/operations.js";
import { promptDialog, toast } from "../ui/overlays.js";
import { pickFiles } from "../ui/dom.js";

const dialogs = () => import("../ui/dialogs.js");
const actions = () => import("./app-actions.js");
const graphViews = () => import("../ui/graph-views.js");
const diffView = () => import("../ui/diff-view.js");

/** App-level commands: dialogs, panels, navigation, graph tools and layouts. */
export function registerAppCommands(app) {
  const editor = app.editor;
  const c = (cmd) => editor.commands.register(cmd);
  const view = () => app.view;

  c({ id: "app.palette", label: "Command palette", category: "App", keys: ["Mod+K", "Mod+Shift+P"], palette: false, run: async () => (await import("../ui/palette.js")).openPalette(app) });
  c({ id: "app.export", label: "Export…", category: "File", aliases: ["png", "svg", "mermaid", "download", "image"], keys: ["Mod+Shift+E"], run: async (e, args) => (await dialogs()).openExportDialog(app, args ?? {}) });
  c({ id: "app.share", label: "Share…", category: "File", aliases: ["link", "share link", "publish"], run: async () => (await import("../ui/share-dialog.js")).openShareDialog(app) });
  c({ id: "app.download", label: "Download board file", category: "File", aliases: ["backup", "save as"], run: () => app.downloadBoard() });
  c({ id: "app.backup-all", label: "Back up all boards", category: "File", aliases: ["backup", "export all", "download all"], run: async () => (await actions()).backupAllBoards(app) });
  c({
    id: "app.save",
    label: "Save now",
    category: "File",
    keys: ["Mod+S"],
    run: async () => {
      if (!app.saveQueue) return;
      await app.saveQueue.flush();
      toast(app.saveQueue.state === "saved" ? `Saved${app.board?.cloud ? " to the cloud" : ""}. Fieldline also saves automatically as you work.` : "Not saved. See the message at the top.");
    },
  });
  c({ id: "app.import", label: "Import file…", category: "File", aliases: ["open", "svg", "mermaid", "json"], keys: ["Mod+O"], run: async () => {
    const files = await pickFiles({ accept: ".json,.svg,.mmd,.mermaid,application/json,image/svg+xml,image/png,image/jpeg,image/webp,image/gif", multiple: true });
    const images = files.filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type));
    if (images.length) editor.importImages(images);
    const rest = files.filter((f) => !images.includes(f));
    if (rest.length) app.importFiles(rest);
  } });
  c({ id: "app.import-mermaid", label: "Paste Mermaid flowchart…", category: "File", mutates: true, run: async () => (await actions()).importMermaidDialog(app) });
  c({ id: "app.import-graph", label: "Import graph JSON…", category: "File", mutates: true, run: async () => (await actions()).importGraphFile(app) });
  c({ id: "app.import-architecture", label: "Import architecture text…", category: "File", aliases: ["architecture as code", "text", "dsl"], run: async () => (await import("../ui/architecture-view.js")).openArchitectureImport(app) });
  c({ id: "app.compare-file", label: "Compare with a board file…", category: "File", aliases: ["diff", "changes"], run: async () => (await diffView()).compareWithFile(app) });
  c({ id: "view.clear-diff", label: "Clear change highlights", category: "View", aliases: ["diff"], when: () => (app.showingDiff ? true : "No changes are highlighted"), run: async () => (await diffView()).clearDiff(app) });
  c({ id: "app.present", label: "Present frames", category: "View", aliases: ["slides", "presentation"], keys: ["Mod+Alt+P"], run: () => view().startPresentation() });
  c({ id: "app.print", label: "Print…", category: "File", aliases: ["pdf", "paper"], keys: ["Mod+P"], run: async (e, args) => (await actions()).printBoard(app, args) });
  c({ id: "app.settings", label: "Settings", category: "App", aliases: ["preferences", "theme"], keys: ["Mod+,"], run: async () => (await dialogs()).openSettings(app) });
  c({ id: "app.shortcuts", label: "Keyboard shortcuts", category: "Help", aliases: ["help", "keys"], keys: ["?"], run: async () => (await dialogs()).openShortcuts(app) });
  c({ id: "app.templates", label: "New board from template…", category: "File", run: async () => (await dialogs()).openTemplates(app) });
  c({ id: "app.new-board", label: "New board", category: "File", run: () => app.createBoard() });
  c({ id: "app.library", label: "All boards", category: "File", aliases: ["library", "home"], run: () => (location.hash = "#/library") });
  const localHistory = () => !app.board?.cloud || "Cloud boards keep their own version history";
  c({ id: "app.history", label: "Version history…", category: "File", aliases: ["revisions", "checkpoints", "restore"], when: localHistory, run: async () => (await dialogs()).openHistory(app) });
  c({ id: "app.checkpoint", label: "Save checkpoint…", category: "File", when: localHistory, run: async () => (await dialogs()).saveCheckpoint(app) });
  c({ id: "app.duplicate-board", label: "Duplicate board", category: "File", run: () => app.duplicateCurrent() });
  c({ id: "app.theme", label: "Toggle dark theme", category: "View", run: () => app.setPref("theme", app.effectiveTheme() === "dark" ? "light" : "dark") });

  c({ id: "view.bookmark-add", label: "Bookmark this view…", category: "View", aliases: ["save view", "named view"], run: async () => (await actions()).addBookmark(app) });
  c({ id: "view.bookmarks", label: "Go to bookmark or frame…", category: "View", aliases: ["bookmarks", "views", "jump", "navigate"], run: async () => (await actions()).showBookmarks(app) });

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
  c({ id: "graph.impact", label: "Impact analysis", category: "Diagram", aliases: ["dependents", "dependencies", "blast radius"], when: needsNode, run: async () => (await graphViews()).openImpact(app) });
  c({ id: "graph.lint", label: "Check architecture", category: "Diagram", aliases: ["lint", "rules", "problems", "validate"], run: async () => (await graphViews()).openLint(app) });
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
    c({ id, label, category: "Layout", aliases: ["arrange", "organize", "tidy"], mutates: true, run: async () => (await actions()).runLayout(app, label, compute, id) });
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
