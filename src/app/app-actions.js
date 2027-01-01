import { moveElements, movingSet, txView } from "../engine/state/operations.js";
import { translateElement } from "../engine/scene/transform.js";
import { createDialog, promptDialog, showMenu, toast } from "../ui/overlays.js";
import { download, formatBytes, h, pickFiles } from "../ui/dom.js";

/** Bodies of rarely used app commands, loaded on first use to keep startup small. */

const WORKER_THRESHOLD = 1200;

/** Downloads every board on this device, with images and saved components, as one restorable file. */
export async function backupAllBoards(app) {
  const repo = app.repo;
  if (!repo) {
    toast("Browser storage is unavailable, so there is nothing to back up. Download this board instead.", { tone: "danger" });
    return;
  }
  await app.saveQueue?.flush();
  const { serializeBackup } = await import("../formats/native.js");
  const boards = await repo.listBoards();
  const docs = [];
  for (const b of boards) {
    const loaded = await repo.loadBoard(b.id);
    if (loaded) docs.push({ meta: loaded.doc.meta, elements: loaded.doc.elements, assets: loaded.doc.assets });
  }
  const library = (await repo.listLibrary()).map(({ thumbnail, ...rest }) => rest);
  const text = await serializeBackup(docs, (id) => repo.getAssetBlob(id), library);
  const date = new Date().toISOString().slice(0, 10);
  download(new Blob([text], { type: "application/json" }), `fieldline-backup-${date}.json`);
  toast(`Backup of ${docs.length} board${docs.length === 1 ? "" : "s"} downloaded (${formatBytes(text.length)}).`);
}
const importers = () => import("../ui/importers.js");

export function importMermaidDialog(app) {
  const d = createDialog("Import Mermaid flowchart");
  const ta = h("textarea", { class: "textarea", rows: 10, placeholder: "flowchart LR\n  A[Client] --> B[API]\n  B --> C[(Database)]", "aria-label": "Mermaid text", style: { fontFamily: "var(--font-mono)" } });
  d.body.append(h("p", { class: "small muted" }, "Supported: flowchart/graph with node shapes and arrows. Subgraphs and styles are skipped."), ta);
  d.foot.append(
    h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close() }, "Cancel"),
    h("button", { class: "btn btn-primary", type: "button", onclick: () => {
      const text = ta.value;
      d.close();
      importers().then((m) => m.importMermaidText(app, text));
    } }, "Import"),
  );
}

export async function importGraphFile(app) {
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
}

/** Renders the board, selection or a frame to an image and opens the browser's print dialog. */
export async function printBoard(app, args) {
  const e = app.editor;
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
}

const bookmarksOf = (app) => (app.board ? app.prefs.bookmarks?.[app.board.id] ?? [] : []);
const saveBookmarks = (app, list) => app.setPref("bookmarks", { ...(app.prefs.bookmarks ?? {}), [app.board.id]: list.slice(0, 50) });

export async function addBookmark(app) {
  const name = await promptDialog({ title: "Bookmark this view", label: "Name", value: `View ${bookmarksOf(app).length + 1}`, maxLength: 80 });
  if (!name) return;
  saveBookmarks(app, [...bookmarksOf(app), { id: `v${Date.now().toString(36)}`, name, camera: app.editor.getCamera(), createdAt: Date.now() }]);
  toast(`Bookmarked "${name}". Open it from Bookmarks in the board menu or the palette.`);
}

/** Bookmarks are device-local named camera positions per board; frames are listed too. */
export function showBookmarks(app) {
  const e = app.editor;
  const marks = bookmarksOf(app);
  const frames = [...e.store.elements.values()].filter((x) => x.type === "frame" && !x.hidden).sort((a, b) => a.y - b.y || a.x - b.x);
  const r = e.root.getBoundingClientRect();
  const at = { x: r.left + r.width / 2 - 120, y: r.top + 80 };
  showMenu(
    [
      { heading: "Bookmarks" },
      ...(marks.length ? marks.map((m) => ({ label: m.name, icon: "bookmark", run: () => e.setCamera(m.camera, { animate: true }) })) : [{ label: "No bookmarks yet", disabled: true, run: () => {} }]),
      { label: "Bookmark this view…", icon: "plus", run: () => addBookmark(app) },
      marks.length
        ? { label: "Delete a bookmark…", icon: "trash", run: () => showMenu(marks.map((m) => ({ label: `Delete "${m.name}"`, icon: "trash", danger: true, run: () => saveBookmarks(app, bookmarksOf(app).filter((x) => x.id !== m.id)) })), { ...at, label: "Delete bookmark" }) }
        : null,
      "-",
      { heading: "Frames" },
      ...(frames.length ? frames.slice(0, 30).map((f) => ({ label: f.name || "Frame", icon: "frame", run: () => e.fit({ minX: f.x, minY: f.y, maxX: f.x + f.w, maxY: f.y + f.h }, { padding: 32, maxZoom: 4 }) })) : [{ label: "No frames", disabled: true, run: () => {} }]),
    ],
    { ...at, label: "Bookmarks and frames", restoreFocus: e.root },
  );
}

/**
 * Computes a layout for the selection (or the whole graph), previews it, and applies it as one
 * undo step when confirmed. Large graphs compute in a worker so the editor stays responsive.
 */
export async function runLayout(app, label, compute, id) {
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
