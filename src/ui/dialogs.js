import { formatBinding } from "../engine/input/keymap.js";
import { buildGraph, summarize } from "../engine/graph/analysis.js";
import { planPng } from "../formats/png.js";
import { safeFileName, FILE_EXTENSION } from "../formats/native.js";
import { BoardRepository } from "../storage/repository.js";
import { download, formatBytes, formatRelativeTime, h, icon } from "./dom.js";
import { confirmDialog, createDialog, promptDialog, toast } from "./overlays.js";
import { TEMPLATES } from "../app/templates.js";
import { APP_VERSION } from "../app/version.js";

function seg(label, options, current, onPick) {
  const group = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
  const buttons = options.map(([value, text]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(current === value), "aria-pressed": String(current === value), onclick: () => {
      for (const b of buttons) {
        b.setAttribute("aria-pressed", String(b === btnFor(value)));
        b.setAttribute("aria-checked", String(b === btnFor(value)));
      }
      onPick(value);
    } }, text),
  );
  const btnFor = (v) => buttons[options.findIndex(([x]) => x === v)];
  group.append(...buttons);
  return group;
}

/** Export dialog: image, vector, native file and developer formats, with size estimate and preview. */
export function openExportDialog(app, { frameId = null } = {}) {
  const editor = app.editor;
  const state = {
    format: "png",
    scope: frameId ? { frameId } : editor.selection.length ? "selection" : "all",
    scale: 2,
    background: true,
    embedImages: true,
  };
  const d = createDialog("Export", { wide: true });
  const preview = h("div", { class: "export-preview", "aria-live": "polite" });
  const info = h("p", { class: "small muted" });
  const options = h("div", { class: "grid-2" });
  let previewUrl = null;
  const title = editor.store.meta.title;

  const scopeOptions = [["all", "Whole board"], ["selection", "Selection"]];
  const frames = [...editor.store.elements.values()].filter((e) => e.type === "frame");

  function renderOptions() {
    options.replaceChildren();
    const scopeSel = h(
      "select",
      { class: "select", "aria-label": "What to export", onchange: (e) => {
        const v = e.target.value;
        state.scope = v.startsWith("frame:") ? { frameId: v.slice(6) } : v;
        update();
      } },
      scopeOptions.map(([v, t]) => h("option", { value: v, selected: state.scope === v, disabled: v === "selection" && !editor.selection.length }, t)),
      frames.map((f) => h("option", { value: `frame:${f.id}`, selected: state.scope?.frameId === f.id }, `Frame: ${f.name || "Frame"}`)),
    );
    const visual = state.format === "png" || state.format === "svg";
    options.append(h("label", { class: "field" }, h("span", {}, "Content"), visual ? scopeSel : h("span", { class: "small muted" }, "Whole board")));
    if (state.format === "png") {
      options.append(h("div", { class: "field" }, h("span", { class: "label" }, "Scale"), seg("Scale", [[1, "1×"], [2, "2×"], [3, "3×"], [4, "4×"]], state.scale, (v) => { state.scale = v; update(); })));
    }
    if (visual) {
      options.append(h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.background, onchange: (e) => { state.background = e.target.checked; update(); } }), "Include background"));
    }
    if (state.format === "svg" || state.format === "native") {
      options.append(h("label", { class: "check" }, h("input", { type: "checkbox", checked: state.embedImages, onchange: (e) => { state.embedImages = e.target.checked; update(); } }), "Embed images"));
    }
  }

  async function update() {
    renderOptions();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    preview.replaceChildren();
    info.textContent = "";
    const visual = state.format === "png" || state.format === "svg";
    if (visual) {
      const plan = planPng(editor, { scope: state.scope, scale: state.format === "png" ? state.scale : 1 });
      if (plan.empty) {
        preview.append(h("span", { class: "muted" }, "Nothing to export in this scope."));
        downloadBtn.disabled = true;
        copyBtn.disabled = true;
        return;
      }
      info.textContent = state.format === "png" ? `${plan.width} × ${plan.height} px${plan.tooLarge ? ". Too large: lower the scale or export a frame." : ""}` : `${Math.round(plan.width)} × ${Math.round(plan.height)} units, vector`;
      downloadBtn.disabled = Boolean(plan.tooLarge);
      copyBtn.disabled = Boolean(plan.tooLarge);
      try {
        const blob = await editor.export("png", { scope: state.scope, maxWidth: 800, maxHeight: 400, scale: 2, background: state.background });
        previewUrl = URL.createObjectURL(blob);
        preview.replaceChildren(h("img", { src: previewUrl, alt: "Export preview" }));
      } catch (error) {
        preview.replaceChildren(h("span", { class: "muted" }, error.message));
      }
    } else {
      downloadBtn.disabled = false;
      copyBtn.disabled = state.format === "native";
      const descriptions = {
        native: "A complete Fieldline board file. Use it as a backup or to move the board to another browser. It is the only format that keeps everything.",
        graph: "Nodes and connections with their metadata as JSON. Geometry and styles are not included.",
        mermaid: "A Mermaid flowchart of the diagram's nodes and connections.",
        architecture: "Architecture text: nodes, containers and connections as editable lines. Import it to get an auto-laid-out board back.",
        text: "A plain-text summary of every node and what it connects to.",
      };
      preview.replaceChildren(h("p", { class: "muted", style: { padding: "16px", maxWidth: "52ch", textAlign: "center" } }, descriptions[state.format]));
      if (state.format === "mermaid") {
        const m = await editor.export("mermaid");
        info.textContent = `Not included: ${m.lost.join(", ")}.${m.warnings.length ? ` ${m.warnings.join(" ")}` : ""}`;
      }
      if (state.format === "architecture") {
        const a = await editor.export("architecture");
        info.textContent = a.skipped.length ? `Not included: ${a.skipped.length} element${a.skipped.length === 1 ? "" : "s"} (drawings, images and connectors not attached at both ends), plus positions and styles.` : "Positions and styles are not included.";
      }
      if (state.format === "graph") {
        const g = await editor.export("graph");
        info.textContent = `${g.nodes.length} nodes, ${g.edges.length} connections.${g.warnings.length ? ` ${g.warnings.join(" ")}` : ""}`;
      }
    }
  }

  async function produce() {
    const f = state.format;
    const scopeName = state.scope === "selection" ? "selection" : state.scope?.frameId ? editor.store.get(state.scope.frameId)?.name || "frame" : title;
    if (f === "png") return { blob: await editor.export("png", { scope: state.scope, scale: state.scale, background: state.background }), name: safeFileName(scopeName, ".png") };
    if (f === "svg") {
      const svg = await editor.export("svg", { scope: state.scope, background: state.background, embedImages: state.embedImages });
      return { blob: new Blob([svg], { type: "image/svg+xml" }), name: safeFileName(scopeName, ".svg"), text: svg };
    }
    if (f === "native") return { blob: new Blob([await editor.export("native", { includeAssets: state.embedImages })], { type: "application/json" }), name: safeFileName(title, FILE_EXTENSION) };
    if (f === "graph") {
      const text = JSON.stringify(await editor.export("graph"), null, 2);
      return { blob: new Blob([text], { type: "application/json" }), name: safeFileName(title, ".graph.json"), text };
    }
    if (f === "mermaid") {
      const { text } = await editor.export("mermaid");
      return { blob: new Blob([text], { type: "text/plain" }), name: safeFileName(title, ".mmd"), text };
    }
    if (f === "architecture") {
      const { text } = await editor.export("architecture");
      return { blob: new Blob([text], { type: "text/plain" }), name: safeFileName(title, ".arch.txt"), text };
    }
    const text = await editor.export("graph-text");
    return { blob: new Blob([text], { type: "text/plain" }), name: safeFileName(title, ".txt"), text };
  }

  const downloadBtn = h("button", { class: "btn btn-primary", type: "button", onclick: async () => {
    try {
      const out = await produce();
      download(out.blob, out.name);
      toast(`Downloaded ${out.name} (${formatBytes(out.blob.size)}).`);
    } catch (error) {
      toast(error.message, { tone: "danger" });
    }
  } }, icon("export", "icon-s"), "Download");
  const copyBtn = h("button", { class: "btn btn-outline", type: "button", onclick: async () => {
    try {
      const out = await produce();
      if (state.format === "png") await navigator.clipboard.write([new ClipboardItem({ "image/png": out.blob })]);
      else await navigator.clipboard.writeText(out.text);
      toast("Copied to the clipboard.");
    } catch {
      toast("The browser did not allow copying. Use Download instead.", { tone: "danger" });
    }
  } }, icon("copy", "icon-s"), "Copy");

  const formatSeg = seg(
    "Format",
    [["png", "PNG"], ["svg", "SVG"], ["native", "Board file"], ["graph", "Graph JSON"], ["mermaid", "Mermaid"], ["architecture", "Architecture"], ["text", "Text"]],
    state.format,
    (v) => {
      state.format = v;
      update();
    },
  );
  d.body.append(h("div", { class: "field" }, h("span", { class: "label" }, "Format"), formatSeg), options, preview, info);
  d.foot.append(copyBtn, downloadBtn);
  d.dialog.addEventListener("close", () => previewUrl && URL.revokeObjectURL(previewUrl));
  update();
}

/** Device settings: theme, input, storage. */
export async function openSettings(app) {
  const d = createDialog("Settings");
  const p = app.prefs;
  const check = (key, label, hint) =>
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: Boolean(p[key]), onchange: (e) => app.setPref(key, e.target.checked) }), h("span", {}, label, hint ? h("span", { class: "small muted", style: { display: "block" } }, hint) : null));
  const storage = h("p", { class: "small muted" }, "Checking storage…");
  d.body.append(
    h("section", { class: "field" }, h("span", { class: "label" }, "Theme"), seg("Theme", [["system", "System"], ["light", "Light"], ["dark", "Dark"]], p.theme, (v) => app.setPref("theme", v))),
    h(
      "section",
      { class: "field" },
      h("span", { class: "label" }, "Canvas"),
      seg("Grid", [["dots", "Dots"], ["lines", "Lines"], ["none", "No grid"]], p.grid, (v) => app.setPref("grid", v)),
      check("snapToGrid", "Snap to grid"),
      check("snapToObjects", "Snap to edges and centres of other objects"),
      check("wheelZooms", "Mouse wheel zooms", "Off: the wheel pans and Ctrl or Cmd + wheel zooms (best for trackpads)."),
      check("keepToolActive", "Keep drawing tools active after use"),
      check("reducedMotion", "Reduce motion", "Camera moves jump instead of animating. The system setting is always respected."),
    ),
    h("section", { class: "field" }, h("span", { class: "label" }, "Storage on this device"), storage, h("p", { class: "small muted" }, "Boards are kept in this browser's storage for this site. Clearing site data, private windows or a different browser start empty. Download board files or a backup from the board library to keep copies.")),
    h("section", { class: "field" }, h("span", { class: "label" }, "About"), h("p", { class: "small muted" }, `Fieldline ${APP_VERSION}, beta. No account needed, and your boards stay on this device. Only anonymous daily totals and redacted error reports are sent, and nothing under Do Not Track or Global Privacy Control.`)),
  );
  const est = await BoardRepository.estimate();
  storage.textContent = app.repo
    ? est
      ? `Using ${formatBytes(est.usage)} of about ${formatBytes(est.quota)} available.${est.persisted ? " The browser has marked this storage as persistent." : ""}`
      : "Storage is available. This browser does not report usage."
    : `Storage is unavailable: ${app.storageError?.message ?? "unknown reason"}. Nothing is saved.`;
  if (app.repo && navigator.storage?.persist && est && !est.persisted) {
    d.body.querySelector("section:nth-of-type(3)").append(
      h("button", { class: "btn btn-outline btn-s", type: "button", onclick: async () => {
        const ok = await navigator.storage.persist();
        toast(ok ? "The browser will keep Fieldline's storage unless you clear it yourself." : "The browser declined. Keep downloading backups.");
      } }, "Ask the browser to keep storage"),
    );
  }
}

/** Keyboard shortcut reference generated from the command registry. */
export function openShortcuts(app) {
  const editor = app.editor;
  const d = createDialog("Keyboard shortcuts", { wide: true });
  const byCat = new Map();
  for (const c of editor.commands.list()) {
    if (!c.keys?.length) continue;
    if (!byCat.has(c.category)) byCat.set(c.category, []);
    byCat.get(c.category).push(c);
  }
  const extras = [
    ["Pan", "Space + drag, middle mouse button, or two fingers"],
    ["Zoom", "Ctrl/Cmd + wheel, or pinch"],
    ["Constrain while drawing or moving", "Shift"],
    ["Resize or create from the centre", "Alt"],
    ["Duplicate while dragging", "Alt + drag"],
    ["Turn snapping off temporarily", "Ctrl/Cmd while dragging"],
    ["Detach a connector end", "Alt while dragging the end"],
    ["Edit text", "Double-click, or Enter"],
    ["Enter a group", "Double-click it; Escape to leave"],
  ];
  const table = h("table", { class: "shortcut-table" });
  const tbody = h("tbody");
  table.append(tbody);
  tbody.append(h("tr", {}, h("th", { colspan: 2 }, "Gestures")));
  for (const [what, how] of extras) tbody.append(h("tr", {}, h("td", {}, what), h("td", { class: "muted small" }, how)));
  for (const [cat, list] of byCat) {
    tbody.append(h("tr", {}, h("th", { colspan: 2 }, cat)));
    for (const c of list) tbody.append(h("tr", {}, h("td", {}, c.label), h("td", {}, c.keys.map((k) => h("kbd", { style: { marginLeft: "4px" } }, formatBinding(k))))));
  }
  d.body.append(table, h("p", { class: "small muted" }, `Fieldline ${APP_VERSION}`));
}

/** Template picker: creates a new board from an original template. */
export function openTemplates(app, { onChosen } = {}) {
  const d = createDialog("New board from a template", { wide: true });
  const grid = h("div", { class: "template-grid" });
  const thumbs = [];
  for (const t of TEMPLATES) {
    const thumb = h("div", { class: "thumb", "aria-hidden": "true" }, icon(t.icon, "icon-l"));
    thumbs.push([t, thumb]);
    grid.append(
      h(
        "button",
        { class: "template", type: "button", onclick: async () => {
          d.close();
          onChosen?.(t);
          await app.createBoard({ doc: t.build(app), title: t.title });
        } },
        thumb,
        h("strong", {}, t.title),
        h("span", {}, t.description),
      ),
    );
  }
  d.body.append(grid);
  import("./template-previews.js").then(async ({ showTemplatePreview }) => {
    for (const [t, thumb] of thumbs) await showTemplatePreview(app, t, thumb);
  });
}

/** Version history: named and automatic checkpoints with diff summary and restore-as-new-revision. */
export async function openHistory(app) {
  const editor = app.editor;
  if (!app.repo || !app.board) return;
  const d = createDialog("Version history", { wide: true });
  const list = h("ul", { class: "list-plain" });
  d.body.append(
    h("p", { class: "small muted" }, "Checkpoints are saved automatically every 10 minutes of editing, and whenever you save one by name. Restoring replaces the board's content in one undoable step; nothing is deleted."),
    h("div", { class: "row" }, h("button", { class: "btn btn-outline btn-s", type: "button", onclick: async () => {
      await saveCheckpoint(app);
      render();
    } }, icon("bookmark", "icon-s"), "Save checkpoint now")),
    list,
  );
  async function render() {
    list.replaceChildren();
    const revs = await app.repo.listRevisions(app.board.id);
    if (!revs.length) {
      list.append(h("li", {}, h("span", { class: "muted" }, "No checkpoints yet.")));
      return;
    }
    for (const r of revs) {
      list.append(
        h(
          "li",
          {},
          icon(r.auto ? "history" : "bookmark", "icon-s"),
          h("span", { class: "grow" }, h("strong", {}, r.name || (r.auto ? "Automatic checkpoint" : "Checkpoint")), " ", h("span", { class: "small muted" }, `${formatRelativeTime(r.createdAt)} · ${r.elementCount} elements`)),
          h("button", { class: "btn btn-s btn-outline", type: "button", onclick: async () => compare(r) }, "Compare"),
          h("button", { class: "btn btn-s btn-outline", type: "button", disabled: editor.readOnly, onclick: async () => restore(r) }, "Restore"),
          h("button", { class: "btn btn-s btn-icon btn-danger", type: "button", "aria-label": "Delete checkpoint", onclick: async () => {
            if (await confirmDialog({ title: "Delete checkpoint?", message: "This checkpoint will be removed. The board is not affected.", confirm: "Delete", danger: true })) {
              await app.repo.deleteRevision(r.key);
              render();
            }
          } }, icon("trash", "icon-s")),
        ),
      );
    }
  }
  async function compare(r) {
    const rev = await app.repo.getRevision(r.key);
    d.close();
    (await import("./diff-view.js")).openDiff(app, { before: rev.doc.elements, title: r.name ? `"${r.name}"` : "this checkpoint" });
  }
  async function restore(r) {
    if (!(await confirmDialog({ title: "Restore this checkpoint?", message: "The board will show the checkpoint's content. You can undo this, and the current version is saved as a checkpoint first.", confirm: "Restore" }))) return;
    const rev = await app.repo.getRevision(r.key);
    await app.repo.addRevision(app.board.id, editor.getSnapshot(), { name: "Before restore", auto: false });
    const { validateBoard } = await import("../formats/native.js");
    let doc;
    try {
      doc = validateBoard(rev.doc, editor.registry).doc;
    } catch (error) {
      toast(`The checkpoint could not be validated: ${error.message}`, { tone: "danger" });
      return;
    }
    editor.transaction("Restore checkpoint", (tx) => {
      for (const id of editor.store.elements.keys()) tx.remove(id);
      for (const el of doc.elements) tx.create(el);
      for (const a of doc.assets) if (!tx.getAsset(a.id)) tx.putAsset(a);
      tx.setMeta({ background: doc.meta.background });
    }, { select: [] });
    d.close();
    toast("Checkpoint restored. Undo brings back what you had.");
  }
  render();
}

export async function saveCheckpoint(app) {
  if (!app.repo || !app.board) return;
  const name = await promptDialog({ title: "Save checkpoint", label: "Name", value: `Checkpoint ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(Date.now())}`, maxLength: 120 });
  if (!name) return;
  await app.saveQueue?.flush();
  await app.repo.addRevision(app.board.id, app.editor.getSnapshot(), { name, auto: false });
  toast(`Saved checkpoint "${name}".`);
}

/** Graph insights: counts, cycles, isolated nodes and dangling connectors with select actions. */
export function openGraphInsights(app) {
  const editor = app.editor;
  const graph = buildGraph([...editor.store.elements.values()], (t) => editor.registry.get(t));
  const s = summarize(graph);
  const d = createDialog("Graph insights");
  const label = (id) => {
    const e = editor.store.get(id);
    return (e?.text || e?.name || editor.registry.get(e?.type)?.label || id).split("\n")[0].slice(0, 40);
  };
  const selectBtn = (ids, text) => h("button", { class: "btn btn-s btn-outline", type: "button", disabled: !ids.length, onclick: () => {
    editor.setSelection(ids);
    editor.fit(ids);
    d.close();
  } }, text);
  d.body.append(
    h("p", {}, `${s.nodeCount} nodes, ${s.edgeCount} connections, ${s.components} connected group${s.components === 1 ? "" : "s"}.`),
    h(
      "section",
      { class: "field" },
      h("span", { class: "label" }, `Cycles (${s.cycles.length})`),
      s.cycles.length ? h("ul", { class: "list-plain small" }, s.cycles.slice(0, 10).map((c) => h("li", {}, h("span", { class: "grow" }, c.map(label).join(" → ")), selectBtn(c, "Select")))) : h("p", { class: "small muted" }, "No cycles. Cycles are not errors; they are listed so you can review them."),
    ),
    h("section", { class: "field" }, h("span", { class: "label" }, `Isolated nodes (${s.isolated.length})`), h("div", { class: "row" }, selectBtn(s.isolated, "Select isolated nodes"))),
    h("section", { class: "field" }, h("span", { class: "label" }, `Connectors not attached at both ends (${graph.dangling.length})`), h("div", { class: "row" }, selectBtn(graph.dangling.map((c) => c.id), "Select them"))),
    h("p", { class: "small muted" }, "These are facts about the drawing. Fieldline does not infer runtime behaviour, load or security from a diagram."),
  );
  const more = h("div", { class: "field", style: { gap: "var(--space-4)" } });
  d.body.lastChild.before(more);
  import("./graph-views.js").then((m) => more.append(...m.insightsSections(app, () => d.close())));
}

