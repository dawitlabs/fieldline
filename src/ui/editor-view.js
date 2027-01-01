import { isDark, overlayTheme } from "../app/app.js";
import { h, icon, iconButton, installTooltips } from "./dom.js";
import { mountInspector } from "./inspector.js";
import { mountNavigator } from "./navigator.js";
import { mountToolbar } from "./toolbar.js";
import { contextMenuItems } from "./context-menu.js";
import { closeMenu, showMenu, toast } from "./overlays.js";
import { isTypingTarget } from "../engine/input/keymap.js";

const SAVE_LABELS = {
  saved: "Saved",
  pending: "Unsaved changes",
  saving: "Saving…",
  error: "Not saved",
  conflict: "Changed in another tab",
  temporary: "Not saving",
  readonly: "Read-only",
};

/** Panels that start closed, loaded on first open to keep startup within the size budget. */
const LAZY_PANELS = {
  outline: async () => (await import("./outline.js")).mountOutline,
  components: async () => (await import("./components.js")).mountComponents,
};

/**
 * Builds the editor screen: floating document bar, actions, tool rail, panels and navigation.
 * Chrome is plain DOM; everything it does goes through editor commands.
 */
export function buildEditorView(app) {
  const canvasHost = h("div", { class: "canvas-host" });
  const title = h("input", {
    class: "doc-title",
    "aria-label": "Board title",
    maxlength: 200,
    spellcheck: "false",
    onkeydown: (e) => {
      if (e.key === "Enter") title.blur();
      if (e.key === "Escape") {
        title.value = view.editor?.store.meta.title ?? "";
        title.blur();
      }
    },
    onchange: () => {
      const value = title.value.trim().slice(0, 200) || "Untitled board";
      title.value = value;
      if (view.editor && value !== view.editor.store.meta.title) view.editor.transaction("Rename board", (tx) => tx.setMeta({ title: value }));
    },
  });
  const saveState = h("button", { class: "save-state", type: "button", "data-state": "saved", onclick: () => onSaveStateClick() }, SAVE_LABELS.saved);

  const docbar = h(
    "header",
    { class: "float docbar", "aria-label": "Board" },
    h("a", { class: "mark", href: "#/library", "aria-label": "All boards", "data-tip": "All boards" }, icon("mark")),
    h("span", { class: "beta-tag", title: "Fieldline is in beta. Features may change; keep a backup of boards that matter." }, "Beta"),
    title,
    saveState,
    h("span", { class: "sep hide-mobile" }),
    iconButton("layers", "Outline", { cls: "hide-mobile", keys: ["Mod+Shift+O"], onclick: () => view.editor?.dispatch("view.toggle-outline") }),
    iconButton("components", "Components", { cls: "hide-mobile", onclick: () => view.editor?.dispatch("view.toggle-components") }),
    iconButton("menu", "Board menu", { onclick: (e) => openBoardMenu(e.currentTarget) }),
  );

  const undoBtn = iconButton("undo", "Undo", { keys: ["Mod+Z"], onclick: () => view.editor?.dispatch("edit.undo") });
  const redoBtn = iconButton("redo", "Redo", { keys: ["Mod+Shift+Z"], onclick: () => view.editor?.dispatch("edit.redo") });
  const inspectorBtn = iconButton("inspector", "Properties", { cls: "hide-mobile", pressed: app.prefs.showInspector, onclick: () => view.editor?.dispatch("view.toggle-inspector") });
  const actionbar = h(
    "div",
    { class: "float actionbar", role: "toolbar", "aria-label": "Actions" },
    undoBtn,
    redoBtn,
    h("span", { class: "sep" }),
    iconButton("command", "Command palette", { keys: ["Mod+K"], onclick: () => view.editor?.dispatch("app.palette") }),
    iconButton("share", "Share", { cls: "hide-narrow", onclick: () => view.editor?.dispatch("app.share") }),
    iconButton("export", "Export", { cls: "hide-mobile hide-compact", keys: ["Mod+Shift+E"], onclick: () => view.editor?.dispatch("app.export") }),
    iconButton("graph", "Graph insights", { cls: "hide-mobile hide-compact", onclick: () => view.editor?.dispatch("graph.inspect") }),
    iconButton("present", "Present", { cls: "hide-mobile hide-compact", keys: ["Mod+Alt+P"], onclick: () => view.editor?.dispatch("app.present") }),
    inspectorBtn,
  );

  const bannerHost = h("div");
  const el = h("div", { class: "editor-view", "data-mode": "edit" }, canvasHost, docbar, actionbar, bannerHost);
  installTooltips(el);
  import("./touch-taps.js").then((m) => m.installTouchTaps()).catch(() => {});

  const view = {
    el,
    canvasHost,
    editor: null,
    presenting: false,
    panels: {},
    /**
     * The canvas the chrome leaves free, measured from the bars actually shown, because the layout
     * (rail or tray, zoom bar at the bottom or on the right edge) depends on width, height and pointer.
     * Bottom sheets are left out: revealSelection keeps the selection clear of them.
     */
    insets() {
      const r = el.getBoundingClientRect();
      const out = { top: 0, left: 0, right: 0, bottom: 0 };
      const bars = [docbar, actionbar, view.panels.toolbar?.el, ...(view.panels.toolbar?.extra ?? []), view.panels.navigator?.el];
      for (const bar of bars) {
        if (!bar?.getClientRects().length || getComputedStyle(bar).visibility === "hidden") continue;
        const b = bar.getBoundingClientRect();
        if (b.width >= b.height) {
          if (b.top - r.top < r.height / 2) out.top = Math.max(out.top, b.bottom - r.top + 4);
          else out.bottom = Math.max(out.bottom, r.bottom - b.top + 4);
        } else if (b.left - r.left < r.width / 2) out.left = Math.max(out.left, b.right - r.left + 4);
        else out.right = Math.max(out.right, r.right - b.left + 4);
      }
      const inspector = view.panels.inspector?.el;
      const side = inspector && !inspector.hidden ? inspector.getBoundingClientRect() : null;
      if (side && side.width < r.width / 2) out.right = Math.max(out.right, r.right - side.left + 10);
      return out;
    },
    attach(editor) {
      view.editor = editor;
      view.panels.toolbar = mountToolbar(app, view);
      view.panels.inspector = mountInspector(app, view);
      view.panels.navigator = mountNavigator(app, view);
      for (const p of Object.values(view.panels)) if (p?.el) el.append(p.el);
      for (const p of view.panels.toolbar.extra ?? []) el.append(p);
      view.panels.navigator.mount(el);
      inspectorBtn.setAttribute("aria-pressed", String(!view.panels.inspector.el.hidden));
      editor.on("selection", () => view.revealSelection());
      editor.on("history", ({ canUndo, canRedo }) => {
        undoBtn.disabled = !canUndo;
        redoBtn.disabled = !canRedo;
      });
      undoBtn.disabled = true;
      redoBtn.disabled = true;
      editor.on("change", (e) => {
        if (e.changes.meta || e.reset) {
          if (document.activeElement !== title) title.value = editor.store.meta.title;
          editor.theme = { ...editor.theme, ...overlayTheme(app.effectiveTheme(), editor.store.meta.background) };
        }
      });
      editor.on("contextmenu", (payload) => {
        showMenu(contextMenuItems(app, payload), { x: payload.client.x, y: payload.client.y, touch: payload.touch, label: "Canvas menu", restoreFocus: editor.root });
      });
      editor.on("readonly", () => {
        el.dataset.readonly = String(editor.readOnly);
        title.readOnly = editor.readOnly;
      });
      // Shortcuts with a modifier (and "?") also work while focus is in a panel or toolbar; plain
      // keys stay with the focused control so outline and form navigation keep their meaning.
      view.onGlobalKey = (e) => {
        if (e.defaultPrevented || isTypingTarget(e.target) || editor.root.contains(e.target) || e.target.closest?.("dialog, .menu")) return;
        if (!el.contains(e.target) && e.target !== document.body) return;
        if (!(e.metaKey || e.ctrlKey || e.altKey || e.key === "?")) return;
        const command = editor.commands.match(e, editor);
        if (command) {
          e.preventDefault();
          editor.dispatch(command.id);
        }
      };
      document.addEventListener("keydown", view.onGlobalKey);
    },
    onBoardOpened() {
      title.value = view.editor.store.meta.title;
      const dark = isDark(view.editor.store.meta.background);
      view.editor.defaultStyle = {
        ...(dark ? { stroke: "#d9dbdf", textColor: "#eceef1" } : {}),
        ...app.prefs.defaultStyle,
      };
      view.editor.theme = { ...view.editor.theme, ...overlayTheme(app.effectiveTheme(), view.editor.store.meta.background) };
      for (const p of Object.values(view.panels)) p?.refresh?.();
    },
    setSaveState(state, error) {
      const effective = app.readOnlyReason && state !== "conflict" ? "readonly" : state;
      saveState.dataset.state = effective;
      saveState.textContent = effective === "saved" && app.board?.cloud ? "Saved to the cloud" : (SAVE_LABELS[effective] ?? effective);
      saveState.title = error?.message ?? "";
      if (state === "conflict") {
        view.showBanner({
          tone: "danger",
          text: "This board was saved from another tab after you opened it. Your changes are kept here but not saved.",
          actions: [
            { label: "Save mine as a copy", run: () => app.duplicateCurrent() },
            { label: "Load their version", run: () => app.reloadDiscarding() },
          ],
        });
      } else if (state === "error") {
        view.showBanner({
          tone: "danger",
          text: `Saving failed: ${error?.message ?? "unknown error"}. Your work is still here.`,
          actions: [
            { label: "Retry", run: () => app.saveQueue?.retry() },
            { label: "Download", run: () => app.downloadBoard() },
          ],
        });
      } else if (state === "saved" && view.banner?.dataset.kind === "save") view.hideBanner();
    },
    showBanner({ tone = "info", text, actions = [], kind = "save", dismissible = true }) {
      view.hideBanner();
      const banner = h(
        "div",
        { class: "banner", role: tone === "danger" ? "alert" : "status", "data-tone": tone, "data-kind": kind },
        tone === "danger" ? icon("warning") : null,
        h("span", { class: "grow" }, text),
        ...actions.map((a) => h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => a.run() }, a.label)),
        dismissible ? iconButton("close", "Dismiss", { cls: "btn-s", onclick: () => view.hideBanner() }) : null,
      );
      view.banner = banner;
      bannerHost.append(banner);
    },
    hideBanner() {
      view.banner?.remove();
      view.banner = null;
    },
    setReadOnlyBanner(reason) {
      if (reason === "other-tab") {
        view.showBanner({
          text: "This board is open for editing in another tab. This tab is read-only.",
          kind: "readonly",
          dismissible: false,
          actions: [
            { label: "Edit here instead", run: () => app.takeOver() },
            { label: "Duplicate", run: () => app.duplicateCurrent() },
          ],
        });
      } else if (view.banner?.dataset.kind === "readonly") view.hideBanner();
    },
    async startPresentation() {
      if (!view.presentation) view.presentation = (await import("./presentation.js")).createPresentation(app, view);
      view.presentation.start();
    },
    stopPresentation(restore = true) {
      view.presentation?.stop(restore);
    },
    async togglePanel(name, force) {
      if (LAZY_PANELS[name] && !view.panels[name]) {
        if (force === false) return;
        const mount = await LAZY_PANELS[name]();
        if (!view.editor || view.panels[name]) return;
        view.panels[name] = mount(app, view);
        el.append(view.panels[name].el);
      }
      const panel = view.panels[name];
      if (!panel) return;
      const open = force ?? panel.el.hidden;
      // Outline and Components share a place; on phones every panel does, so only one is open.
      const phone = matchMedia("(max-width: 760px), (max-height: 500px)").matches;
      if (open && (phone || name !== "inspector")) {
        for (const other of phone ? ["inspector", "outline", "components"] : ["outline", "components"]) {
          if (other !== name && view.panels[other] && !view.panels[other].el.hidden) view.togglePanel(other, false);
        }
      }
      panel.el.hidden = !open;
      if (open) panel.refresh?.();
      if (open) requestAnimationFrame(() => view.revealSelection());
      if (name === "inspector") {
        inspectorBtn.setAttribute("aria-pressed", String(open));
        app.setPref("showInspector", open);
      }
      if (open && name !== "inspector") panel.focus?.();
    },
    /** On phones a sheet covers the lower board; pan so the selection sits in the part still visible. */
    revealSelection() {
      const sheet = ["inspector", "outline", "components"].map((n) => view.panels[n]?.el).find((p) => p && !p.hidden && isSheet(p));
      const editor = view.editor;
      if (!sheet || !editor?.selection.length) return;
      const b = editor.selectionBounds();
      if (!Number.isFinite(b.minX)) return;
      // Offsets, not client rects: the sheet may still be sliding in.
      const top = docbar.offsetTop + docbar.offsetHeight + 8;
      const bottom = sheet.offsetTop - 8;
      const a = editor.worldToScreen({ x: b.minX, y: b.minY });
      const z = editor.worldToScreen({ x: b.maxX, y: b.maxY });
      let dy = 0;
      if (z.y - a.y > bottom - top || a.y < top) dy = top - a.y;
      else if (z.y > bottom) dy = bottom - z.y;
      if (dy) editor.setCamera({ ...editor.camera, y: editor.camera.y + dy }, { animate: true });
    },
    importSvgFile: async (file) => (await import("./importers.js")).importSvgFile(app, file),
    importMermaidText: async (text) => (await import("./importers.js")).importMermaidText(app, text),
    dispose() {
      document.removeEventListener("keydown", view.onGlobalKey);
      closeMenu();
      view.presentation?.stop(false);
      for (const p of Object.values(view.panels)) p?.dispose?.();
      el.remove();
    },
  };

  // Sheets span the screen width; side panels (desktop, tablet, phone landscape) do not.
  const isSheet = (panel) => panel.getBoundingClientRect().width > el.getBoundingClientRect().width * 0.8;

  function onSaveStateClick() {
    const q = app.saveQueue;
    if (!q) return;
    if (q.state === "error") q.retry();
    else if (q.state === "temporary") app.downloadBoard();
    else if (app.readOnlyReason === "other-tab") app.takeOver();
    else toast(q.state === "saved" ? `All changes are saved ${app.board?.cloud ? "to the cloud" : "on this device"}.` : "Saving shortly.");
  }

  function openBoardMenu(anchor) {
    const e = view.editor;
    showMenu(
      [
        { label: "All boards", icon: "boards", run: () => (location.hash = "#/library") },
        { label: "New board", icon: "plus", run: () => app.createBoard() },
        { label: "New from template…", icon: "layout", run: () => e.dispatch("app.templates") },
        "-",
        { label: "Duplicate board", icon: "copy", run: () => app.duplicateCurrent() },
        ...(app.board?.cloud
          ? []
          : [
              { label: "Version history…", icon: "history", run: () => e.dispatch("app.history") },
              { label: "Save checkpoint…", icon: "bookmark", run: () => e.dispatch("app.checkpoint") },
            ]),
        "-",
        { label: "Import file…", icon: "import", run: () => e.dispatch("app.import") },
        { label: "Download board file", icon: "export", run: () => app.downloadBoard() },
        { label: "Back up all boards", icon: "export", run: () => e.dispatch("app.backup-all") },
        { label: "Export image or graph…", icon: "export", run: () => e.dispatch("app.export") },
        { label: "Share…", icon: "share", run: () => e.dispatch("app.share") },
        ...(app.board?.cloud ? app.board.cloud.menuItems() : app.prefs.account && !app.board?.temporary ? [{ label: "Save to cloud", icon: "share", run: async () => (await import("../app/cloud.js")).saveToCloud(app, e.getSnapshot()) }] : []),
        "-",
        { label: "Bookmarks and frames…", icon: "bookmark", run: () => e.dispatch("view.bookmarks") },
        { label: "Present frames", icon: "present", run: () => e.dispatch("app.present") },
        { label: "Print…", icon: "export", keys: ["Mod+P"], run: () => e.dispatch("app.print") },
        { label: "Graph insights", icon: "graph", run: () => e.dispatch("graph.inspect") },
        { label: "Settings", icon: "settings", run: () => e.dispatch("app.settings") },
        { label: "Keyboard shortcuts", icon: "help", keys: ["?"], run: () => e.dispatch("app.shortcuts") },
        "-",
        app.prefs.account ? { label: `Account: ${app.prefs.account}`, icon: "user", run: () => (location.hash = "#/account") } : { label: "Sign in", icon: "user", run: () => (location.hash = "#/signin") },
      ],
      { anchor, label: "Board menu" },
    );
  }

  return view;
}
