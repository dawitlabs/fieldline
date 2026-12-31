import { insertAtCenter } from "../engine/builtin-commands.js";
import { createId } from "../engine/state/ids.js";
import { collectForCopy, insertClones, selectionRoots, txView } from "../engine/state/operations.js";
import { parseClipboard } from "../engine/clipboard.js";
import { SCHEMA_VERSION } from "../engine/state/schema.js";
import { download, h, icon, iconButton, pickFiles } from "./dom.js";
import { confirmDialog, promptDialog, toast } from "./overlays.js";

const BUILTIN_GROUPS = [
  ["Architecture", [["service", "service"], ["database", "database"], ["cache", "cache"], ["queue", "queue"], ["gateway", "gateway"], ["client", "client"], ["mobile", "mobile"], ["external", "external"], ["storage", "storage"], ["actor", "actor"], ["boundary", "boundary"], ["lifeline", "lifeline"]]],
  ["Flowchart", [["pill", "pill"], ["rect", "rect"], ["diamond", "diamond"], ["parallelogram", "parallelogram"], ["document", "document"], ["ellipse", "ellipse"]]],
  ["Wireframe", [["wire-window", "wire"], ["wire-button", "wire"], ["wire-input", "wire"], ["wire-image", "image"]]],
];
const DRAG_TYPE = "application/x-fieldline-component";
const LIB_FORMAT = "fieldline-library";

/**
 * Components panel: built-in diagram symbols and the user's own reusable components. Items insert
 * at the view center on click, or at the drop point when dragged onto the canvas. Library items
 * insert as independent copies with fresh ids (no live links).
 */
export function mountComponents(app, view) {
  const editor = view.editor;
  let tab = "shapes";
  let items = [];
  const thumbUrls = new Set();
  const body = h("div", { class: "panel-body" });
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Component sources", style: { padding: "0 8px" } });
  const el = h(
    "aside",
    { class: "panel components", "aria-labelledby": "components-title", hidden: true },
    h("div", { class: "panel-head" }, h("h2", { id: "components-title" }, "Components"), iconButton("close", "Close components", { cls: "btn-s", onclick: () => view.togglePanel("components", false) })),
    tabs,
    body,
  );

  for (const [id, label] of [["shapes", "Shapes"], ["library", "My components"]]) {
    tabs.append(h("button", { type: "button", role: "tab", "aria-selected": String(tab === id), "data-tab": id, onclick: () => setTab(id) }, label));
  }

  function setTab(id) {
    tab = id;
    for (const b of tabs.querySelectorAll("[role=tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === id));
    render();
  }

  function render() {
    for (const u of thumbUrls) URL.revokeObjectURL(u);
    thumbUrls.clear();
    body.replaceChildren();
    if (tab === "shapes") {
      for (const [group, list] of BUILTIN_GROUPS) {
        body.append(
          h(
            "section",
            { class: "section" },
            h("h3", { class: "section-title" }, group),
            h(
              "div",
              { class: "component-grid" },
              list.map(([type, ic]) => {
                const def = editor.registry.get(type);
                return h(
                  "button",
                  {
                    class: "component",
                    type: "button",
                    draggable: "true",
                    disabled: editor.readOnly,
                    ondragstart: (e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: "type", type })),
                    onclick: () => {
                      insertAtCenter(editor, type);
                      editor.focus();
                    },
                  },
                  icon(ic),
                  def.label,
                );
              }),
            ),
          ),
        );
      }
      return;
    }
    renderLibrary();
  }

  async function renderLibrary() {
    if (!app.repo) {
      body.append(h("div", { class: "empty" }, h("strong", {}, "Unavailable"), h("span", {}, "Your component library needs browser storage, which is not available.")));
      return;
    }
    const actions = h(
      "div",
      { class: "section" },
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn btn-outline btn-s", type: "button", disabled: !editor.selection.length || editor.readOnly, onclick: () => saveSelection() }, icon("plus", "icon-s"), "Save selection"),
        iconButton("import", "Import library file", { cls: "btn-s", onclick: () => importLibrary() }),
        iconButton("export", "Export library file", { cls: "btn-s", onclick: () => exportLibrary() }),
      ),
    );
    body.append(actions);
    try {
      items = await app.repo.listLibrary();
    } catch (error) {
      body.append(h("div", { class: "empty" }, h("strong", {}, "Could not load your components"), h("span", {}, error.message)));
      return;
    }
    if (tab !== "library") return;
    if (!items.length) {
      body.append(h("div", { class: "empty" }, h("strong", {}, "No saved components yet"), h("span", {}, "Select shapes on the board and choose Save selection to reuse them on any board.")));
      return;
    }
    const byCat = new Map();
    for (const it of items) {
      const cat = it.category || "General";
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(it);
    }
    for (const [cat, list] of [...byCat].sort((a, b) => a[0].localeCompare(b[0]))) {
      body.append(
        h(
          "section",
          { class: "section" },
          h("h3", { class: "section-title" }, cat),
          h(
            "div",
            { class: "component-grid" },
            list.map((it) => {
              let thumb = icon("components");
              if (it.thumbnail instanceof Blob) {
                const url = URL.createObjectURL(it.thumbnail);
                thumbUrls.add(url);
                thumb = h("img", { src: url, alt: "" });
              }
              return h(
                "button",
                {
                  class: "component",
                  type: "button",
                  draggable: "true",
                  title: it.name,
                  disabled: editor.readOnly,
                  ondragstart: (e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: "library", id: it.id })),
                  onclick: () => insertLibraryItem(it),
                  oncontextmenu: (e) => {
                    e.preventDefault();
                    itemMenu(it, e);
                  },
                },
                thumb,
                it.name,
              );
            }),
          ),
        ),
      );
    }
    body.append(h("p", { class: "small muted", style: { padding: "0 12px 12px" } }, "Right-click a component to rename or delete it."));
  }

  async function itemMenu(it, e) {
    const { showMenu } = await import("./overlays.js");
    showMenu(
      [
        { label: "Insert", icon: "plus", run: () => insertLibraryItem(it) },
        { label: "Rename…", run: async () => {
          const name = await promptDialog({ title: "Rename component", label: "Name", value: it.name, maxLength: 80 });
          if (name) {
            await app.repo.putLibraryItem({ ...it, name, updatedAt: Date.now() });
            render();
          }
        } },
        { label: "Change category…", run: async () => {
          const category = await promptDialog({ title: "Category", label: "Category", value: it.category, maxLength: 40 });
          if (category !== null) {
            await app.repo.putLibraryItem({ ...it, category: category || "General", updatedAt: Date.now() });
            render();
          }
        } },
        "-",
        { label: "Delete", icon: "trash", danger: true, run: async () => {
          if (await confirmDialog({ title: "Delete component?", message: `"${it.name}" will be removed from your library. Boards that use it keep their copies.`, confirm: "Delete", danger: true })) {
            await app.repo.deleteLibraryItem(it.id);
            await app.repo.collectAssets();
            render();
          }
        } },
      ],
      { x: e.clientX, y: e.clientY, label: "Component" },
    );
  }

  async function saveSelection() {
    const name = await promptDialog({ title: "Save as component", label: "Name", value: editor.getSelectedElements()[0]?.text?.split("\n")[0]?.slice(0, 60) || "Component", maxLength: 80 });
    if (!name) return;
    const elements = collectForCopy(txView(editor.store), editor.selection);
    const assetIds = new Set(elements.filter((e) => e.type === "image").map((e) => e.data.assetId));
    let thumbnail = null;
    try {
      thumbnail = await editor.export("png", { scope: "selection", maxWidth: 160, maxHeight: 96, padding: 8, background: false });
    } catch {
      thumbnail = null;
    }
    const now = Date.now();
    await app.repo.putLibraryItem({ id: createId("l_"), name, category: "General", tags: [], createdAt: now, updatedAt: now, elements, assets: [...assetIds].map((id) => editor.store.assets.get(id)).filter(Boolean), thumbnail });
    toast(`Saved "${name}" to your components.`);
    render();
  }

  function insertLibraryItem(it, at = null) {
    if (editor.readOnly) return;
    const payload = JSON.stringify({ type: "fieldline/clipboard", version: 1, elements: it.elements, assets: it.assets ?? [] });
    const parsed = parseClipboard(payload, editor.registry);
    if (!parsed?.elements.length) {
      toast("This component could not be read.", { tone: "danger" });
      return;
    }
    const r = editor.visibleRect();
    const target = at ?? editor.screenToWorld({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    const roots = parsed.elements.filter((e) => !e.parentId && e.type !== "connector" && e.type !== "group");
    const minX = Math.min(...roots.map((e) => e.x));
    const minY = Math.min(...roots.map((e) => e.y));
    const maxX = Math.max(...roots.map((e) => e.x + e.w));
    const maxY = Math.max(...roots.map((e) => e.y + e.h));
    const dx = roots.length ? target.x - (minX + maxX) / 2 : 0;
    const dy = roots.length ? target.y - (minY + maxY) / 2 : 0;
    editor.transaction(
      `Insert ${it.name}`,
      (tx, env) => {
        for (const a of parsed.assets) if (!tx.getAsset(a.id)) tx.putAsset(a);
        return insertClones(tx, env, parsed.elements, { dx, dy });
      },
      { select: (created) => selectionRoots(txView(editor.store), created.map((c) => c.id)) },
    );
    editor.focus();
  }

  async function exportLibrary() {
    const list = await app.repo.listLibrary();
    if (!list.length) {
      toast("Your library is empty.");
      return;
    }
    const assetData = {};
    for (const it of list) {
      for (const a of it.assets ?? []) {
        const blob = await app.repo.getAssetBlob(a.id);
        if (blob) assetData[a.id] = await new Promise((res) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.readAsDataURL(blob);
        });
      }
    }
    const items = list.map(({ thumbnail, ...rest }) => rest);
    download(new Blob([JSON.stringify({ format: LIB_FORMAT, version: SCHEMA_VERSION, items, assetData })], { type: "application/json" }), "fieldline-components.fieldline-library.json");
  }

  async function importLibrary() {
    const files = await pickFiles({ accept: ".json,application/json" });
    if (!files[0]) return;
    try {
      const raw = JSON.parse(await files[0].text());
      if (raw?.format !== LIB_FORMAT || !Array.isArray(raw.items)) throw new Error("This is not a Fieldline component library file");
      if (raw.items.length > 2000) throw new Error("The library has too many components");
      const { decodeAssetData } = await import("../formats/native.js");
      let imported = 0;
      for (const it of raw.items) {
        const parsed = parseClipboard(JSON.stringify({ type: "fieldline/clipboard", version: 1, elements: it.elements ?? [], assets: it.assets ?? [] }), editor.registry);
        if (!parsed?.elements.length) continue;
        const warnings = [];
        const blobs = decodeAssetData(raw.assetData ?? {}, parsed.assets, warnings);
        for (const [id, blob] of blobs) await app.repo.putAsset(parsed.assets.find((a) => a.id === id), blob);
        await app.repo.putLibraryItem({
          id: createId("l_"),
          name: String(it.name ?? "Component").slice(0, 80),
          category: String(it.category ?? "Imported").slice(0, 40),
          tags: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          elements: parsed.elements,
          assets: parsed.assets,
          thumbnail: null,
        });
        imported++;
      }
      toast(`Imported ${imported} component${imported === 1 ? "" : "s"}.`);
      setTab("library");
    } catch (error) {
      toast(error.message, { tone: "danger" });
    }
  }

  const host = view.canvasHost;
  const onDragOver = (e) => {
    if ([...e.dataTransfer.types].includes(DRAG_TYPE)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };
  const onDrop = async (e) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    e.stopPropagation();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const rect = host.getBoundingClientRect();
    const world = editor.screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    if (data.kind === "type" && editor.registry.has(data.type)) {
      const d = editor.registry.get(data.type).defaults();
      editor.createElement(data.type, { x: world.x - (d.w ?? 120) / 2, y: world.y - (d.h ?? 80) / 2 });
    } else if (data.kind === "library") {
      const it = (await app.repo.listLibrary()).find((x) => x.id === data.id);
      if (it) insertLibraryItem(it, world);
    }
    editor.focus();
  };
  host.addEventListener("dragover", onDragOver, true);
  host.addEventListener("drop", onDrop, true);
  const offSel = editor.on("selection", () => {
    if (!el.hidden && tab === "library") render();
  });

  return {
    el,
    refresh: render,
    focus() {
      tabs.querySelector('[aria-selected="true"]')?.focus();
    },
    dispose() {
      host.removeEventListener("dragover", onDragOver, true);
      host.removeEventListener("drop", onDrop, true);
      offSel();
      for (const u of thumbUrls) URL.revokeObjectURL(u);
    },
  };
}
