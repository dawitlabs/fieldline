import { createEditor } from "../engine/editor.js";
import { createDocumentMeta } from "../engine/state/store.js";
import { registerExporters } from "../formats/exporters.js";
import { BoardRepository, RepositoryAssetSource } from "../storage/repository.js";
import { SaveQueue } from "../storage/save-queue.js";
import { TabCoordinator } from "../storage/tabs.js";
import { buildEditorView } from "../ui/editor-view.js";
import { download, pickFiles } from "../ui/dom.js";
import { toast } from "../ui/overlays.js";
import { registerAppCommands } from "./app-commands.js";
import { loadPreferences, savePreferences } from "./preferences.js";
import { APP_VERSION } from "./version.js";

const LIGHT_BOARD = "#ffffff";
const DARK_BOARD = "#1b1c20";
const THUMB_DELAY_MS = 4000;
const AUTO_CHECKPOINT_MS = 10 * 60 * 1000;
const UPDATE_CHECK_MS = 60 * 60 * 1000;
// Renders the default 16 px label at 10 px: the smallest size that stays legible on a phone.
const READABLE_ZOOM = 0.625;
const ACCOUNT_ROUTES = new Set(["signin", "signup", "recover", "account"]);

/**
 * Application shell: owns storage, routing between the board library and the editor, autosave,
 * multi-tab safety and app-level commands. The engine itself knows nothing about these.
 */
export class App {
  constructor(root) {
    this.root = root;
    this.repo = null;
    this.storageError = null;
    this.tabs = new TabCoordinator();
    this.editor = null;
    this.view = null;
    this.board = null;
    this.saveSeq = 0;
    this.saveQueue = null;
    this.readOnlyReason = null;
    this.prefs = loadPreferences();
    this.boardSwitchToken = 0;
  }

  async start() {
    this.applyTheme();
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.applyTheme());
    registerExporters();
    try {
      this.repo = await BoardRepository.open({ onVersionChange: () => toast("Fieldline was updated in another tab. Reload this tab to continue.", { tone: "danger" }) });
    } catch (error) {
      this.storageError = error;
    }
    this.tabs.on((msg) => this.#onTabMessage(msg));
    import("../ui/keyboard.js").then((m) => m.trackKeyboard(() => this.editor));
    window.addEventListener("hashchange", () => this.route());
    window.addEventListener("beforeunload", (e) => this.#beforeUnload(e));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.saveQueue?.flush();
    });
    this.registerServiceWorker();
    await this.route();
    this.#showWhatsNew();
    this.prefetchLazyModules();
  }

  /** Once per version, after a returning user reloads into it; a first visit only records it. */
  #showWhatsNew() {
    const seen = this.prefs.lastSeenVersion;
    if (seen === APP_VERSION) return;
    this.setPref("lastSeenVersion", APP_VERSION);
    if (seen || this.prefs.lastBoardId) import("../ui/whats-new.js").then((m) => m.openWhatsNew()).catch(() => {});
  }

  /**
   * Loads on-demand UI modules once the browser is idle, so the first Ctrl+K or export opens
   * instantly while startup stays within the size budget.
   */
  prefetchLazyModules() {
    const load = () => {
      for (const m of ["../ui/palette.js", "../ui/dialogs.js", "../ui/outline.js", "../ui/components.js", "../ui/presentation.js", "../formats/png.js"]) import(m).catch(() => {});
    };
    if ("requestIdleCallback" in window) requestIdleCallback(load, { timeout: 3000 });
    else setTimeout(load, 1500);
  }

  // Theme -----------------------------------------------------------------------------------

  effectiveTheme() {
    if (this.prefs.theme === "light" || this.prefs.theme === "dark") return this.prefs.theme;
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  applyTheme() {
    const theme = this.effectiveTheme();
    document.documentElement.dataset.theme = theme;
    if (this.editor) {
      this.editor.theme = { ...this.editor.theme, ...overlayTheme(theme, this.editor.store.meta.background) };
      this.editor.renderer.invalidate("all");
    }
  }

  setPref(key, value) {
    this.prefs = { ...this.prefs, [key]: value };
    savePreferences(this.prefs);
    if (key === "theme") this.applyTheme();
    if (this.editor && key in this.editor.prefs) {
      this.editor.prefs = { ...this.editor.prefs, [key]: value };
      this.editor.renderer.invalidate("all");
      this.editor.emit("prefs", this.editor.prefs);
    }
  }

  // Routing -----------------------------------------------------------------------------------

  async route() {
    const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
    const [section, id, extra] = path.split("/");
    if (section === "s" || section === "v") {
      ++this.boardSwitchToken;
      await (await import("./shared-board.js")).openSharedBoard(this, section, id ?? "");
      return;
    }
    if (ACCOUNT_ROUTES.has(section)) {
      ++this.boardSwitchToken;
      await this.closeBoard();
      this.root.dataset.view = "account";
      (await import("../ui/account-view.js")).renderAccount(this, this.root, section, new URLSearchParams(query));
      return;
    }
    if (section === "c" && id) {
      ++this.boardSwitchToken;
      await (await import("./cloud.js")).openCloudBoard(this, decodeURIComponent(id));
      return;
    }
    if (section === "b" && id) {
      await this.openBoard(decodeURIComponent(id), { present: extra === "present" });
      return;
    }
    if (section === "new") {
      const template = id && (await import("./templates.js")).TEMPLATES.find((t) => t.id === id);
      await this.createBoard(template ? { doc: template.build(this), title: template.title, replace: true } : {});
      return;
    }
    if (section === "library" || !this.repo) {
      if (!this.repo) await this.openTemporaryBoard();
      else await this.showLibrary();
      return;
    }
    const last = this.prefs.lastBoardId;
    const exists = last && (await this.repo.getBoard(last));
    if (exists && !exists.deletedAt) location.replace(`#/b/${encodeURIComponent(last)}`);
    else {
      const boards = await this.repo.listBoards();
      if (boards.length) await this.showLibrary();
      else if (!this.prefs.seenWelcome) await this.showWelcome();
      else await this.createBoard({ replace: true, welcome: true });
    }
  }

  async showWelcome() {
    await this.closeBoard();
    this.root.dataset.view = "welcome";
    const { renderWelcome } = await import("../ui/welcome-view.js");
    renderWelcome(this, this.root);
    document.title = "Welcome · Fieldline";
  }

  async showLibrary() {
    await this.closeBoard();
    this.root.dataset.view = "library";
    const { renderLibrary } = await import("../ui/library-view.js");
    this.root.replaceChildren();
    renderLibrary(this, this.root);
    document.title = "Boards · Fieldline";
  }

  // Editor --------------------------------------------------------------------------------------

  ensureEditor() {
    if (this.editor) return this.editor;
    this.root.replaceChildren();
    const view = buildEditorView(this);
    this.view = view;
    this.root.append(view.el);
    this.assetSource = new RepositoryAssetSource(this.repo);
    const editor = createEditor(view.canvasHost, {
      assetSource: this.assetSource,
      prefs: {
        grid: this.prefs.grid,
        gridSize: this.prefs.gridSize,
        snapToGrid: this.prefs.snapToGrid,
        snapToObjects: this.prefs.snapToObjects,
        wheelZooms: this.prefs.wheelZooms,
        keepToolActive: this.prefs.keepToolActive,
        reducedMotion: this.prefs.reducedMotion,
      },
      defaultStyle: this.prefs.defaultStyle,
      getInsets: () => view.insets(),
      label: "Board canvas. Use the outline panel to explore elements with the keyboard.",
    });
    editor.connectorDefaults = { route: this.prefs.connectorRoute, arrowEnd: "arrow" };
    this.editor = editor;
    registerAppCommands(this);
    view.attach(editor);
    editor.on("change", (e) => this.#onDocumentChange(e));
    editor.on("error", ({ message }) => toast(message, { tone: "danger", timeout: 6000 }));
    editor.on("notice", ({ message }) => toast(message));
    editor.on("file-drop", ({ files }) => this.importFiles(files));
    this.applyTheme();
    return editor;
  }

  async openBoard(id, { present = false } = {}) {
    if (!this.repo) {
      await this.openTemporaryBoard();
      return;
    }
    const token = ++this.boardSwitchToken;
    if (this.board?.id === id && this.editor) {
      if (present) this.view.startPresentation();
      return;
    }
    await this.closeBoard();
    if (token !== this.boardSwitchToken) return;
    let loaded;
    try {
      loaded = await this.repo.loadBoard(id);
    } catch (error) {
      toast(`Could not open the board: ${error.message}`, { tone: "danger" });
      return;
    }
    if (token !== this.boardSwitchToken) return;
    if (!loaded || loaded.board.deletedAt) {
      toast(loaded ? "That board is in the trash. Restore it from the board library." : "That board does not exist on this device.", { tone: "danger" });
      location.replace("#/library");
      return;
    }
    const editor = this.ensureEditor();
    this.root.dataset.view = "editor";
    try {
      const camera = this.prefs.cameras?.[id] ?? null;
      editor.load({ meta: loaded.doc.meta, elements: loaded.doc.elements, assets: loaded.doc.assets }, { camera });
      if (!camera) this.readableFit();
    } catch (error) {
      this.#showCorruptBoard(loaded, error);
      return;
    }
    this.board = loaded.board;
    this.saveSeq = loaded.doc.saveSeq;
    this.lastCheckpoint = Date.now();
    this.saveQueue = new SaveQueue({
      save: () => this.#save(),
      getRevision: () => editor.store.revision,
      onState: (state, error) => this.view.setSaveState(state, error),
    });
    this.saveQueue.reset();
    const owns = await this.tabs.acquire(id);
    if (token !== this.boardSwitchToken) {
      this.tabs.release(id);
      return;
    }
    this.setReadOnlyReason(owns ? null : "other-tab");
    this.tabs.post({ type: "opened", boardId: id });
    this.setPref("lastBoardId", id);
    this.applyTheme();
    this.view.onBoardOpened(loaded.board);
    document.title = `${loaded.doc.meta.title} · Fieldline`;
    if (present) this.view.startPresentation();
    editor.focus();
    if (this.pendingShare === id) {
      this.pendingShare = null;
      editor.dispatch("app.share");
    }
    if (this.pendingTip?.boardId === id) {
      this.pendingTip = null;
      this.view.showBanner({
        kind: "tip",
        text: "This is a live example. Drag a service and its connectors reroute. Select a shape to trace what it depends on.",
        actions: [
          { label: "Trace Orders service", run: () => {
            const orders = [...editor.store.elements.values()].find((x) => x.text === "Orders service");
            if (!orders) return;
            editor.setSelection([orders.id]);
            editor.dispatch("graph.highlight-downstream");
          } },
          { label: "Graph insights", run: () => editor.dispatch("graph.inspect") },
        ],
      });
    }
  }

  async #showCorruptBoard(loaded, error) {
    const { safeFileName } = await import("../formats/native.js");
    toast(`This board failed validation and was opened read-only: ${error.message}. Download it to keep a copy.`, { tone: "danger" });
    this.board = loaded.board;
    this.setReadOnlyReason("invalid");
    this.view.showBanner({
      tone: "danger",
      text: "This board could not be validated, so editing is disabled to protect it.",
      actions: [{ label: "Download raw data", run: () => download(new Blob([JSON.stringify(loaded.doc)], { type: "application/json" }), safeFileName(loaded.board.title, ".raw.json")) }],
    });
  }

  /**
   * First view of a board on a small screen: fitting everything would draw labels a few pixels
   * tall, so show the middle of the diagram at a legible zoom. Zoom to fit shows the rest.
   */
  readableFit() {
    if (Math.min(innerWidth, innerHeight) >= 600) return;
    this.editor.fit("all", { animate: false, maxZoom: 1, minZoom: READABLE_ZOOM, padding: 24 });
  }

  setReadOnlyReason(reason) {
    this.readOnlyReason = reason;
    this.editor.setReadOnly(Boolean(reason) || this.view?.presenting === true);
    this.view.setReadOnlyBanner(reason);
    if (reason) this.view.setSaveState("readonly");
    else this.view.setSaveState(this.saveQueue?.state ?? "saved");
  }

  async createBoard({ replace = false, welcome = false, doc = null, title } = {}) {
    if (!this.repo) {
      await this.openTemporaryBoard();
      return null;
    }
    const meta = createDocumentMeta({ title: title ?? (welcome ? "My first board" : "Untitled board"), background: this.effectiveTheme() === "dark" ? DARK_BOARD : LIGHT_BOARD });
    const snapshot = doc ? { ...doc, meta: { ...doc.meta, id: meta.id, title: title ?? doc.meta.title } } : { meta, elements: [], assets: [] };
    try {
      await this.repo.createBoard(snapshot);
    } catch (error) {
      toast(`Could not create a board: ${error.message}`, { tone: "danger" });
      return null;
    }
    const hash = `#/b/${encodeURIComponent(snapshot.meta.id)}`;
    if (replace) location.replace(hash);
    else location.hash = hash;
    return snapshot.meta.id;
  }

  /** Storage unavailable: a working editor that is clearly marked as not saving. */
  async openTemporaryBoard() {
    const editor = this.ensureEditor();
    this.root.dataset.view = "editor";
    if (!this.board) {
      editor.load({ meta: createDocumentMeta({ title: "Temporary board", background: this.effectiveTheme() === "dark" ? DARK_BOARD : LIGHT_BOARD }), elements: [] });
      this.board = { id: editor.store.meta.id, title: "Temporary board", temporary: true };
      this.saveQueue = new SaveQueue({ save: async () => {}, getRevision: () => editor.store.revision, onState: (s, e) => this.view.setSaveState(s, e) });
      this.saveQueue.setTemporary(this.storageError);
      this.view.onBoardOpened(this.board);
      this.view.showBanner({
        tone: "danger",
        text: `Browser storage is unavailable (${this.storageError?.message ?? "unknown reason"}). Changes are not saved; download the board to keep it.`,
        actions: [{ label: "Download", run: () => this.downloadBoard() }],
      });
    }
  }

  async closeBoard() {
    if (!this.board || !this.editor) return;
    const id = this.board.id;
    this.editor.cancelInteraction();
    if (this.saveQueue) {
      await this.saveQueue.flush();
      this.saveQueue.stop();
    }
    if (!this.board.shared) this.#rememberCamera(id);
    if (this.thumbTimer) clearTimeout(this.thumbTimer);
    if (this.saveQueue?.state === "saved" && !this.board.temporary && !this.readOnlyReason) await this.#writeThumbnail(id);
    await this.board.cloud?.close();
    this.tabs.release(id);
    this.view?.stopPresentation(false);
    this.board = null;
    this.saveQueue = null;
    this.readOnlyReason = null;
    this.editor.dispose();
    this.editor = null;
    this.view?.dispose();
    this.view = null;
  }

  #rememberCamera(id) {
    if (!this.editor) return;
    const cameras = { ...(this.prefs.cameras ?? {}), [id]: this.editor.getCamera() };
    const keys = Object.keys(cameras);
    if (keys.length > 50) delete cameras[keys[0]];
    this.setPref("cameras", cameras);
  }

  #onDocumentChange(event) {
    if (event.reset) return;
    this.saveQueue?.notify();
    if (event.changes.meta) document.title = `${this.editor.store.meta.title} · Fieldline`;
    if (this.thumbTimer) clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => {
      if (this.board && !this.board.temporary && !this.readOnlyReason) this.#writeThumbnail(this.board.id);
    }, THUMB_DELAY_MS);
  }

  async #save() {
    const editor = this.editor;
    const id = this.board.id;
    const snapshot = editor.getPersistenceSnapshot();
    const seq = await this.repo.saveBoard(id, snapshot, this.saveSeq);
    if (this.board?.id !== id) return;
    this.saveSeq = seq;
    this.tabs.post({ type: "saved", boardId: id, saveSeq: seq });
    if (Date.now() - this.lastCheckpoint > AUTO_CHECKPOINT_MS) {
      this.lastCheckpoint = Date.now();
      this.repo.addRevision(id, snapshot, { auto: true, name: "" }).catch(() => {});
    }
  }

  async #writeThumbnail(id) {
    try {
      if (!this.editor || this.editor.store.elements.size === 0) {
        await this.repo.setThumbnail(id, null);
        return;
      }
      const blob = await this.editor.export("png", { scope: "all", maxWidth: 480, maxHeight: 300, padding: 24, background: true });
      await this.repo.setThumbnail(id, blob);
    } catch {
      // Thumbnails are a convenience; a failure never blocks editing or saving.
    }
  }

  #beforeUnload(e) {
    if (!this.saveQueue) return;
    if (this.board && this.editor) this.#rememberCamera(this.board.id);
    if (this.saveQueue.dirty || this.saveQueue.state === "saving" || this.saveQueue.state === "error" || this.saveQueue.state === "conflict") {
      this.saveQueue.flush();
      e.preventDefault();
      e.returnValue = "";
    }
  }

  // Multi-tab ---------------------------------------------------------------------------------

  #onTabMessage(msg) {
    if (!this.board || msg.boardId !== this.board.id) {
      if (msg.type === "boards-changed" && this.root.dataset.view === "library") this.showLibrary();
      return;
    }
    if (msg.type === "saved" && this.readOnlyReason === "other-tab") this.#reloadFromStorage();
    if (msg.type === "release-request" && !this.readOnlyReason) this.#yieldToOtherTab();
    if (msg.type === "released" && this.readOnlyReason === "other-tab" && this.pendingTakeover) this.#completeTakeover();
  }

  async #reloadFromStorage() {
    const loaded = await this.repo.loadBoard(this.board.id);
    if (!loaded || !this.editor) return;
    const camera = this.editor.getCamera();
    const selection = this.editor.getSelection();
    try {
      this.editor.load({ meta: loaded.doc.meta, elements: loaded.doc.elements, assets: loaded.doc.assets }, { camera });
      this.editor.setSelection(selection);
      this.saveSeq = loaded.doc.saveSeq;
      this.saveQueue.reset();
    } catch (error) {
      toast(`Could not refresh from the other tab: ${error.message}`, { tone: "danger" });
    }
  }

  async #yieldToOtherTab() {
    await this.saveQueue.flush();
    this.tabs.release(this.board.id);
    this.setReadOnlyReason("other-tab");
    this.tabs.post({ type: "released", boardId: this.board.id });
    toast("Editing moved to another tab. This tab is now read-only.");
  }

  /** Asks the tab that holds the board to hand over editing. */
  async takeOver() {
    if (!this.board) return;
    this.pendingTakeover = true;
    this.tabs.post({ type: "release-request", boardId: this.board.id });
    const ok = await this.tabs.acquireWait(this.board.id, 4000);
    this.pendingTakeover = false;
    if (ok) await this.#completeTakeover();
    else toast("The other tab did not respond. Close it, or duplicate this board to keep editing.", { tone: "danger" });
  }

  async #completeTakeover() {
    this.pendingTakeover = false;
    await this.#reloadFromStorage();
    this.setReadOnlyReason(null);
    toast("You are editing in this tab now.");
  }

  /** Copies the current document into a new board (resolves conflicts without overwriting). */
  async duplicateCurrent(title) {
    if (!this.editor) return;
    const snapshot = this.editor.getSnapshot();
    const meta = createDocumentMeta({ title: title ?? `${snapshot.meta.title} (copy)`, background: snapshot.meta.background });
    await this.createBoard({ doc: { ...snapshot, meta }, title: meta.title });
  }

  /** Conflict resolution: discard local edits and load what the other tab saved. */
  async reloadDiscarding() {
    await this.#reloadFromStorage();
    toast("Loaded the latest saved version.");
  }

  // Import / export ---------------------------------------------------------------------------

  async downloadBoard() {
    if (!this.editor) return;
    const { serializeBoard, safeFileName, FILE_EXTENSION } = await import("../formats/native.js");
    const snapshot = this.editor.getSnapshot();
    const text = await serializeBoard(snapshot, { includeAssets: true, getBlob: (id) => this.assetSource.get(id) });
    download(new Blob([text], { type: "application/json" }), safeFileName(snapshot.meta.title, FILE_EXTENSION));
  }

  async importFiles(files) {
    for (const file of files) {
      if (/\.svg$/i.test(file.name) || file.type === "image/svg+xml") {
        await this.view?.importSvgFile(file);
        continue;
      }
      if (/\.(mmd|mermaid)$/i.test(file.name)) {
        await this.view?.importMermaidText(await file.text());
        continue;
      }
      await this.importBoardFile(file);
    }
  }

  async importBoardFromPicker() {
    const files = await pickFiles({ accept: ".json,.fieldline.json,application/json" });
    if (files.length) await this.importBoardFile(files[0]);
  }

  /** Imports a native board file into a new board. A malformed file never touches existing boards. */
  async importBoardFile(file) {
    if (!this.repo) {
      toast("Importing needs browser storage, which is unavailable.", { tone: "danger" });
      return;
    }
    const { ImportError, parseBoardFile } = await import("../formats/native.js");
    let parsed;
    try {
      const text = await file.text();
      const registry = this.editor?.registry ?? (await import("../engine/entities/builtins.js")).registerBuiltins(new (await import("../engine/entities/registry.js")).Registry());
      parsed = parseBoardFile(text, registry);
    } catch (error) {
      const detail = error instanceof ImportError && error.details?.length ? ` First problem: ${error.details[0]}` : "";
      toast(`${file.name}: ${error.message}${detail}`, { tone: "danger" });
      return;
    }
    for (const [id, blob] of parsed.blobs) {
      const rec = parsed.doc.assets.find((a) => a.id === id);
      if (rec) await this.repo.putAsset(rec, blob);
    }
    const meta = createDocumentMeta({ title: parsed.doc.meta.title, background: parsed.doc.meta.background });
    await this.createBoard({ doc: { ...parsed.doc, meta }, title: meta.title });
    for (const w of parsed.warnings) toast(w);
    toast(`Imported "${meta.title}" as a new board.`);
  }

  registerServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
    const sw = navigator.serviceWorker;
    let offered = null;
    const offer = (worker, reg) => {
      if (offered === worker) return;
      offered = worker;
      toast("A new version of Fieldline is ready.", {
        timeout: 0,
        action: {
          label: "Reload",
          run: async () => {
            await this.saveQueue?.flush();
            this.updateAccepted = true;
            // Already active (another tab accepted it, or it replaced a worker from before 0.2.0).
            if (reg?.waiting) reg.waiting.postMessage({ type: "skip-waiting" });
            else location.reload();
          },
        },
      });
    };
    let hadController = Boolean(sw.controller);
    let reloading = false;
    // The first install also fires controllerchange (clients.claim); only an update the user
    // accepted may reload the page, otherwise a fresh visit would lose its first edits.
    sw.addEventListener("controllerchange", () => {
      if (this.updateAccepted && !reloading) {
        reloading = true;
        location.reload();
      } else if (hadController && sw.controller) offer(sw.controller, null);
      hadController = Boolean(sw.controller);
    });
    sw.register("sw.js", { scope: "./" })
      .then((reg) => {
        if (reg.waiting && sw.controller) offer(reg.waiting, reg);
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          worker?.addEventListener("statechange", () => {
            if (worker.state === "installed" && sw.controller) offer(worker, reg);
          });
        });
        const check = () => reg.update().catch(() => {});
        setInterval(check, UPDATE_CHECK_MS);
        document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && check());
      })
      .catch(() => {});
  }
}

/** Overlay colors (selection, grid) that read well on the board background and UI theme. */
export function overlayTheme(theme, background) {
  const dark = isDark(background);
  return {
    grid: dark ? "#2c2e34" : "#e6e4df",
    gridMajor: dark ? "#3a3d44" : "#d4d1ca",
    frameTitle: dark ? "#a7abb3" : "#5c6370",
    handleFill: dark ? "#1b1c20" : "#ffffff",
    selection: theme === "dark" || dark ? "#ff8a4c" : "#e8590c",
    hover: dark ? "rgba(255, 138, 76, 0.6)" : "rgba(232, 89, 12, 0.55)",
    marquee: dark ? "rgba(255, 138, 76, 0.1)" : "rgba(232, 89, 12, 0.08)",
  };
}

export function isDark(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex ?? "");
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}
