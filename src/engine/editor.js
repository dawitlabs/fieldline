import { AssetCache, MemoryAssetSource, prepareImage } from "./assets.js";
import { CommandRegistry } from "./commands.js";
import { pastePlainText, registerBuiltinCommands } from "./builtin-commands.js";
import { registerBuiltins } from "./entities/builtins.js";
import { API_VERSION, Registry } from "./entities/registry.js";
import { contains, fromPoints, intersects, isEmpty, unionAll } from "./geometry/bounds.js";
import { distanceToPolyline } from "./geometry/path.js";
import { routePolyline } from "./graph/routing.js";
import { InputController } from "./input/controller.js";
import { ToolRegistry, registerBuiltinTools } from "./input/tools/index.js";
import { drawOverlay } from "./render/overlay.js";
import { connectorLabelBox } from "./render/painter.js";
import { Renderer } from "./render/renderer.js";
import { measureTextElement, TextMeasurer } from "./render/text-layout.js";
import {
  camerasEqual,
  createCamera,
  fitBounds,
  interpolateCamera,
  sanitize,
  screenToWorld,
  viewportBounds,
  worldToScreen,
  zoomAt,
} from "./scene/camera.js";
import { boxIntersectsRect, hitTestBox } from "./scene/geometry.js";
import { SceneIndex } from "./scene/scene-index.js";
import { History } from "./state/history.js";
import { ancestors, createElement, selectionRoots, txView } from "./state/operations.js";

export { txView };
import { createId } from "./state/ids.js";
import { normalizeElement } from "./state/schema.js";
import { createDocumentMeta, DocumentStore } from "./state/store.js";
import { TextEditor } from "./text-editor.js";

export const DEFAULT_PREFS = Object.freeze({
  grid: "dots",
  gridSize: 20,
  snapToGrid: false,
  snapToObjects: true,
  wheelZooms: false,
  keepToolActive: false,
  reducedMotion: false,
});

const LIGHT_THEME = {
  selection: "#e8590c",
  selectionFill: "rgba(232, 89, 12, 0.08)",
  hover: "rgba(232, 89, 12, 0.55)",
  handleFill: "#ffffff",
  guide: "#d6336c",
  grid: "#e3e5e8",
  gridMajor: "#cfd3d8",
  frameTitle: "#5c6370",
  marquee: "rgba(232, 89, 12, 0.08)",
  bindTarget: "#1c7ed6",
};

/**
 * Creates an editor inside `container`.
 * @param {HTMLElement} container
 * @param {object} [options]
 * @param {object} [options.document]  {meta, elements, assets} to load
 * @param {boolean} [options.readOnly]
 * @param {object} [options.assetSource]  {get(id): Promise<Blob|null>}
 * @param {object} [options.prefs]  device preferences (grid, snapping, wheel policy)
 * @param {Array} [options.extensions]  trusted extensions to install
 * @param {() => {top:number,right:number,bottom:number,left:number}} [options.getInsets]
 *   screen areas covered by UI, so fit and centering use the visible canvas
 * @param {object} [options.theme]  overlay colors
 * @param {string} [options.label]  accessible name of the canvas
 * @returns {Editor}
 */
export function createEditor(container, options = {}) {
  return new Editor(container, options);
}

export class Editor {
  static API_VERSION = API_VERSION;

  constructor(container, options = {}) {
    if (!(container instanceof HTMLElement)) throw new TypeError("createEditor needs a container element");
    this.options = options;
    this.container = container;
    this.registry = registerBuiltins(new Registry());
    this.commands = new CommandRegistry();
    this.tools = new ToolRegistry();
    this.store = new DocumentStore(this.registry, createDocumentMeta());
    this.scene = new SceneIndex(this.store);
    this.history = new History(this.store);
    this.measurer = TextMeasurer.forBrowser();
    this.assetSource = options.assetSource ?? new MemoryAssetSource();
    this.images = new AssetCache(this.assetSource, { onReady: () => this.renderer?.invalidate("scene") });
    this.prefs = { ...DEFAULT_PREFS, ...(options.prefs ?? {}) };
    this.theme = { ...LIGHT_THEME, ...(options.theme ?? {}) };
    this.readOnly = Boolean(options.readOnly);
    this.camera = createCamera();
    this.selection = [];
    this.focusGroupId = null;
    this.hoverId = null;
    this.editingId = null;
    this.toolId = "select";
    this.preview = null;
    this.overlayState = {};
    /** @type {Set<(ctx: CanvasRenderingContext2D, editor: Editor, helpers: {outline: Function}) => void>} screen-space layers drawn under the local overlay (presence, comment markers, diff highlights); they survive gestures */
    this.overlayLayers = new Set();
    this.defaultStyle = { ...(options.defaultStyle ?? {}) };
    this.disposed = false;
    this.#listeners = new Map();
    this.#cameraAnim = 0;

    this.root = document.createElement("div");
    this.root.className = "fl-editor";
    this.root.tabIndex = 0;
    this.root.setAttribute("role", "application");
    this.root.setAttribute("aria-roledescription", "diagram canvas");
    this.root.setAttribute("aria-label", options.label ?? "Board canvas");
    this.live = document.createElement("div");
    this.live.className = "fl-sr-only";
    this.live.setAttribute("aria-live", "polite");
    this.root.append(this.live);
    container.append(this.root);

    this.#unsubStore = this.store.subscribe((event) => this.#onCommit(event));
    this.#unsubHistory = this.history.subscribe(() => this.emit("history", { canUndo: this.canUndo(), canRedo: this.canRedo() }));

    this.renderer = new Renderer(this.root, {
      store: this.store,
      scene: this.scene,
      registry: this.registry,
      measurer: this.measurer,
      images: this.images,
      getCamera: () => this.camera,
      getPreview: () => this.preview,
      getTheme: () => this.theme,
      getPrefs: () => this.prefs,
      getEditingId: () => this.editingId,
      drawOverlay: (ctx) => drawOverlay(ctx, this),
      onResize: (w, h) => this.emit("resize", { width: w, height: h }),
    });
    this.textEditor = new TextEditor(this);
    registerBuiltinCommands(this);
    registerBuiltinTools(this.tools);
    for (const ext of options.extensions ?? []) this.installExtension(ext);
    this.input = new InputController(this);
    if (options.document) this.load(options.document);
  }

  #listeners;
  #unsubStore;
  #unsubHistory;
  #cameraAnim;

  // Events ----------------------------------------------------------------------------------

  /**
   * Subscribes to an event: change, selection, camera, tool, history, readonly, error, edit-text,
   * resize, load, hover. Listeners run after the change is fully applied.
   * @returns {() => void} unsubscribe
   */
  subscribe(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  on(event, listener) {
    return this.subscribe(event, listener);
  }

  emit(event, payload) {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload, this);
      } catch (error) {
        console.error(`Fieldline ${event} listener failed`, error);
      }
    }
  }

  announce(message) {
    this.live.textContent = "";
    requestAnimationFrame(() => {
      if (!this.disposed) this.live.textContent = message;
    });
  }

  // Document ----------------------------------------------------------------------------------

  /** Refines deferred connector routes in small chunks so large boards stay responsive. */
  #scheduleRefine() {
    if (this.#refineTimer || !this.scene.pendingRefine.size) return;
    // Idle callbacks run only after frames are painted, so refinement never steals frame time.
    const idle = typeof requestIdleCallback === "function";
    const schedule = (fn) => (idle ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 16));
    const step = (deadline) => {
      this.#refineTimer = 0;
      if (this.disposed) return;
      // Interaction first: wait while the camera moves or a gesture is running.
      if (performance.now() - this.#lastViewChange < 250 || (this.input && this.input.mode !== "idle")) {
        this.#refineTimer = setTimeout(() => (this.#refineTimer = schedule(step)), 150);
        return;
      }
      const budget = deadline?.timeRemaining ? Math.max(2, Math.min(12, deadline.timeRemaining() - 1)) : 6;
      const more = this.scene.refineSome(budget);
      this.renderer.invalidate("scene");
      if (more) this.#refineTimer = schedule(step);
    };
    this.#refineTimer = schedule(step);
  }

  #refineTimer = 0;
  #lastViewChange = 0;

  #onCommit(event) {
    this.scene.apply(event);
    this.#scheduleRefine();
    if (!event.reset) {
      const removed = [];
      for (const [id, [, after]] of event.changes.elements) if (!after) removed.push(id);
      if (removed.length && this.selection.some((id) => removed.includes(id))) {
        this.selection = this.selection.filter((id) => this.store.get(id));
        this.emit("selection", this.getSelection());
      }
      if (this.focusGroupId && !this.store.get(this.focusGroupId)) this.focusGroupId = null;
    }
    this.renderer?.invalidate("all");
    this.emit("change", { revision: event.revision, changes: event.changes, reset: Boolean(event.reset), source: event.source ?? "edit" });
  }

  /**
   * Replaces the document atomically after validation. Clears history and selection.
   * @throws {Error} when the document is invalid; the current document is kept
   */
  load(doc, { camera = null, fit = true } = {}) {
    this.cancelInteraction();
    this.store.load({ meta: doc.meta ?? {}, elements: doc.elements ?? [], assets: doc.assets ?? [] });
    this.history.clear();
    this.selection = [];
    this.focusGroupId = null;
    this.emit("selection", []);
    if (camera) this.setCamera(camera);
    else if (fit) this.fit("all", { animate: false, maxZoom: 1 });
    this.emit("load", { id: this.store.meta.id });
  }

  /**
   * Snapshot for persistence: frozen element objects by reference (no copy). Only for consumers
   * that serialize immediately, such as IndexedDB, which structured-clones on write.
   */
  getPersistenceSnapshot() {
    return this.store.persistenceSnapshot();
  }

  /** Detached, plain JSON-safe snapshot of the document. Mutating it does not affect the editor. */
  getSnapshot() {
    return this.store.snapshot();
  }

  get documentMeta() {
    return this.store.meta;
  }

  /**
   * Runs a document change as one transaction and one undo step.
   * @param {string} label  history label
   * @param {(tx, env) => any} fn
   * @param {{coalesceKey?: string, select?: string[] | ((value) => string[]), record?: boolean}} [opts]
   * @returns {{ok: boolean, value?: any, error?: Error}}
   */
  transaction(label, fn, opts = {}) {
    if (this.readOnly && !opts.allowReadOnly) return { ok: false, error: new Error("The board is read-only") };
    const before = this.getSelection();
    const env = this.env();
    const result = this.store.transact((tx) => fn(tx, env), { label, source: opts.source ?? "edit" });
    if (!result.ok) {
      this.emit("error", { message: result.error.message, error: result.error, label });
      return result;
    }
    let after = before;
    if (opts.select) {
      after = typeof opts.select === "function" ? opts.select(result.value) : opts.select;
      this.setSelection(after, { silent: result.noop });
    }
    if (!result.noop && opts.record !== false) {
      this.history.record(result.changes, { label, coalesceKey: opts.coalesceKey ?? null, selectionBefore: before, selectionAfter: this.getSelection() });
    }
    return result;
  }

  env() {
    return { registry: this.registry, scene: this.scene, editor: this };
  }

  /** Runs a registered command by id. Returns its result, or {ok:false, error} when unavailable. */
  dispatch(id, args) {
    const command = this.commands.get(id);
    if (!command) return { ok: false, error: new Error(`Unknown command ${id}`) };
    const available = this.commands.availability(this, id, args);
    if (available !== true) return { ok: false, error: new Error(available) };
    try {
      const value = command.run(this, args);
      this.emit("command", { id });
      return value ?? { ok: true };
    } catch (error) {
      this.emit("error", { message: error.message, error, label: command.label });
      return { ok: false, error };
    }
  }

  undo() {
    if (this.readOnly || !this.history.canUndo()) return false;
    this.cancelInteraction();
    try {
      const entry = this.history.undo();
      if (entry) {
        this.setSelection(entry.selectionBefore.filter((id) => this.store.get(id)));
        this.announce(`Undid ${entry.label}`);
      }
      return Boolean(entry);
    } catch (error) {
      this.emit("error", { message: `Undo failed: ${error.message}`, error });
      return false;
    }
  }

  redo() {
    if (this.readOnly || !this.history.canRedo()) return false;
    this.cancelInteraction();
    try {
      const entry = this.history.redo();
      if (entry) {
        this.setSelection(entry.selectionAfter.filter((id) => this.store.get(id)));
        this.announce(`Redid ${entry.label}`);
      }
      return Boolean(entry);
    } catch (error) {
      this.emit("error", { message: `Redo failed: ${error.message}`, error });
      return false;
    }
  }

  canUndo() {
    return !this.readOnly && this.history.canUndo();
  }

  canRedo() {
    return !this.readOnly && this.history.canRedo();
  }

  /** Creates an element (one undo step) and selects it. */
  createElement(type, props = {}, { select = true, label } = {}) {
    const styled = this.registry.get(type)?.category === "line" || type === "image" || type === "frame" ? props : { ...props, style: { ...this.defaultStyleFor(type), ...(props.style ?? {}) } };
    return this.transaction(label ?? `Add ${this.registry.get(type)?.label ?? type}`, (tx, env) => createElement(tx, env, type, styled), {
      select: select ? (el) => [el.id] : undefined,
    });
  }

  /** Stroke settings for new lines and connectors from the remembered defaults. */
  lineStyle() {
    const out = {};
    for (const k of ["stroke", "strokeWidth", "strokeStyle", "sketch", "opacity"]) if (k in this.defaultStyle) out[k] = this.defaultStyle[k];
    return out;
  }

  /** Default style for new elements of a type: the user's remembered defaults minus type-specific fields. */
  defaultStyleFor(type) {
    const s = { ...this.defaultStyle };
    if (type === "sticky" || type === "text" || type === "frame") {
      delete s.fill;
      delete s.strokeWidth;
    }
    if (type === "text") delete s.stroke;
    return s;
  }

  /** Pastes plain text as a text element at the view center. */
  pastePlainText(text) {
    pastePlainText(this, text);
  }

  /** A normalized connector element (not yet committed) joining two elements with floating ends. */
  createConnectorProps(fromId, toId, data = {}) {
    const d = this.registry.get("connector").defaults();
    return normalizeElement(
      {
        ...d,
        type: "connector",
        id: createId("e_"),
        z: Date.now() % 1e9,
        style: { ...d.style, ...this.lineStyle() },
        data: {
          ...d.data,
          route: this.connectorDefaults?.route ?? d.data.route,
          arrowEnd: this.connectorDefaults?.arrowEnd ?? d.data.arrowEnd,
          ...data,
          start: { x: 0, y: 0, targetId: fromId, anchor: null },
          end: { x: 0, y: 0, targetId: toId, anchor: null },
        },
      },
      this.registry,
    );
  }

  // Assets ----------------------------------------------------------------------------------

  async addAssetBlob(record, blob) {
    if (this.assetSource.put) await this.assetSource.put(record.id, blob, record);
  }

  /**
   * Validates, stores and places image files. Images are centered at `at` (world) or the view
   * center, scaled down to at most 60% of the visible canvas. One undo step for the batch.
   * @returns {Promise<string[]>} created element ids
   */
  async importImages(files, at = null) {
    if (this.readOnly) return [];
    const prepared = [];
    for (const file of files) {
      try {
        prepared.push(await prepareImage(file));
      } catch (error) {
        this.emit("error", { message: `${file.name || "Image"}: ${error.message}`, error });
      }
    }
    if (!prepared.length) return [];
    for (const { record, blob } of prepared) await this.addAssetBlob(record, blob);
    const r = this.visibleRect();
    const centerWorld = at ?? this.screenToWorld({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    const maxW = (r.w * 0.6) / this.camera.zoom;
    const maxH = (r.h * 0.6) / this.camera.zoom;
    const result = this.transaction(
      prepared.length > 1 ? "Add images" : "Add image",
      (tx, env) => {
        const created = [];
        prepared.forEach(({ record }, i) => {
          if (!tx.getAsset(record.id)) tx.putAsset(record);
          const k = Math.min(1, maxW / record.width, maxH / record.height);
          const w = Math.max(1, record.width * k);
          const h = Math.max(1, record.height * k);
          created.push(createElement(tx, env, "image", { x: centerWorld.x - w / 2 + i * 24, y: centerWorld.y - h / 2 + i * 24, w, h, name: record.name, data: { assetId: record.id } }));
        });
        return created;
      },
      { select: (created) => created.map((el) => el.id) },
    );
    return result.ok ? result.value.map((el) => el.id) : [];
  }

  /** Replaces the bitmap of an image element, keeping position, size and crop. */
  async replaceImage(id, file) {
    const el = this.store.get(id);
    if (!el || el.type !== "image" || this.readOnly) return false;
    let prepared;
    try {
      prepared = await prepareImage(file);
    } catch (error) {
      this.emit("error", { message: error.message, error });
      return false;
    }
    await this.addAssetBlob(prepared.record, prepared.blob);
    const ratio = prepared.record.height / prepared.record.width;
    return this.transaction("Replace image", (tx) => {
      if (!tx.getAsset(prepared.record.id)) tx.putAsset(prepared.record);
      tx.update(id, { h: el.w * ratio, data: { assetId: prepared.record.id, crop: { x: 0, y: 0, w: 1, h: 1 } } });
    }).ok;
  }

  // Selection -----------------------------------------------------------------------------------

  getSelection() {
    return [...this.selection];
  }

  getSelectedElements() {
    return this.selection.map((id) => this.store.get(id)).filter(Boolean);
  }

  setSelection(ids, { silent = false } = {}) {
    const unique = [];
    const seen = new Set();
    for (const id of ids ?? []) {
      if (!seen.has(id) && this.store.get(id)) {
        seen.add(id);
        unique.push(id);
      }
    }
    const changed = unique.length !== this.selection.length || unique.some((id, i) => id !== this.selection[i]);
    this.selection = unique;
    if (this.focusGroupId && unique.length && !unique.every((id) => ancestors(txView(this.store), id).some((a) => a.id === this.focusGroupId))) {
      this.focusGroupId = null;
    }
    this.renderer.invalidate("overlay");
    if (changed && !silent) {
      this.emit("selection", this.getSelection());
      if (unique.length === 1) {
        const el = this.store.get(unique[0]);
        this.announce(`Selected ${describeElement(el, this.registry, (id) => this.store.get(id))}`);
      } else if (unique.length > 1) this.announce(`${unique.length} elements selected`);
    }
  }

  /** World bounds of the current selection (union of element bounds). */
  selectionBounds(ids = this.selection) {
    return unionAll(ids.map((id) => this.scene.bounds(id)).filter((b) => !isEmpty(b)));
  }

  // Tools ---------------------------------------------------------------------------------------

  setTool(id, options = {}) {
    if (!this.tools.get(id)) return false;
    if (this.readOnly && this.tools.get(id).mutates !== false) return false;
    if (this.toolId === id && !options.force) return true;
    this.input?.switchTool(id);
    this.toolId = id;
    this.emit("tool", { id, locked: Boolean(options.locked) });
    this.renderer.invalidate("overlay");
    return true;
  }

  getTool() {
    return this.toolId;
  }

  // Read-only -----------------------------------------------------------------------------------

  setReadOnly(readOnly) {
    this.readOnly = Boolean(readOnly);
    if (this.readOnly) {
      this.cancelInteraction();
      if (this.tools.get(this.toolId)?.mutates !== false) this.setTool("select", { force: true });
    }
    this.root.setAttribute("aria-readonly", String(this.readOnly));
    this.emit("readonly", this.readOnly);
    this.emit("history", { canUndo: this.canUndo(), canRedo: this.canRedo() });
  }

  // Camera --------------------------------------------------------------------------------------

  getCamera() {
    return { ...this.camera };
  }

  setCamera(cam, { animate = false } = {}) {
    const next = sanitize(cam);
    this.#stopCameraAnimation();
    if (animate && !this.prefs.reducedMotion && !matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      this.#animateCamera(next);
      return;
    }
    if (camerasEqual(next, this.camera)) return;
    this.camera = next;
    this.#lastViewChange = performance.now();
    this.renderer.invalidate("view");
    this.textEditor.reposition();
    this.emit("camera", this.getCamera());
  }

  #stopCameraAnimation() {
    if (this.#cameraAnim) cancelAnimationFrame(this.#cameraAnim);
    this.#cameraAnim = 0;
  }

  /** Programmatic navigation; any user input stops it immediately (InputController calls stop). */
  #animateCamera(target) {
    const from = { ...this.camera };
    const start = performance.now();
    const duration = 220;
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      this.camera = interpolateCamera(from, target, t, this.renderer.width, this.renderer.height);
      this.renderer.invalidate("view");
      this.textEditor.reposition();
      this.emit("camera", this.getCamera());
      this.#cameraAnim = t < 1 ? requestAnimationFrame(step) : 0;
    };
    this.#cameraAnim = requestAnimationFrame(step);
  }

  stopCameraAnimation() {
    this.#stopCameraAnimation();
  }

  /** Visible canvas rectangle in CSS px, excluding areas covered by UI panels. */
  visibleRect() {
    const insets = this.options.getInsets?.() ?? { top: 0, right: 0, bottom: 0, left: 0 };
    return {
      x: insets.left,
      y: insets.top,
      w: Math.max(80, this.renderer.width - insets.left - insets.right),
      h: Math.max(80, this.renderer.height - insets.top - insets.bottom),
    };
  }

  /** Fits "all", "selection", an element id list or world bounds into view. */
  fit(target = "all", { animate = true, maxZoom = 2, minZoom = 0, padding = 64 } = {}) {
    let b;
    if (target === "all") b = this.contentBounds();
    else if (target === "selection") b = this.selectionBounds();
    else if (Array.isArray(target)) b = this.selectionBounds(target);
    else b = target;
    if (isEmpty(b)) {
      const r = this.visibleRect();
      this.setCamera(createCamera(r.x + r.w / 2, r.y + r.h / 2, 1), { animate });
      return;
    }
    this.setCamera(fitBounds(b, this.visibleRect(), { padding, maxZoom, minZoom }), { animate });
  }

  contentBounds() {
    const list = [];
    for (const el of this.store.elements.values()) if (!el.hidden && el.parentId === null) list.push(this.scene.bounds(el.id));
    return unionAll(list.filter((b) => !isEmpty(b)));
  }

  zoomBy(factor, screenAnchor = null, { animate = true } = {}) {
    const r = this.visibleRect();
    const anchor = screenAnchor ?? { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    this.setCamera(zoomAt(this.camera, this.camera.zoom * factor, anchor), { animate });
  }

  /** Centers a world point in the visible rect without changing zoom. */
  centerOn(world, { animate = true, zoom = this.camera.zoom } = {}) {
    const r = this.visibleRect();
    this.setCamera({ x: r.x + r.w / 2 - world.x * zoom, y: r.y + r.h / 2 - world.y * zoom, zoom }, { animate });
  }

  screenToWorld(p) {
    return screenToWorld(this.camera, p);
  }

  worldToScreen(p) {
    return worldToScreen(this.camera, p);
  }

  viewportWorldBounds() {
    return viewportBounds(this.camera, this.renderer.width, this.renderer.height);
  }

  // Queries & hit testing -------------------------------------------------------------------------

  /** Element ids whose bounds intersect world bounds b (broad phase only). */
  query(b) {
    return [...this.scene.query(b)];
  }

  isEffectivelyHidden(el) {
    if (el.hidden) return true;
    let p = el.parentId;
    let guard = 0;
    while (p !== null && guard++ < 64) {
      const parent = this.store.get(p);
      if (!parent) break;
      if (parent.hidden) return true;
      p = parent.parentId;
    }
    return false;
  }

  isEffectivelyLocked(el) {
    if (el.locked) return true;
    let p = el.parentId;
    let guard = 0;
    while (p !== null && guard++ < 64) {
      const parent = this.store.get(p);
      if (!parent) break;
      if (parent.locked && parent.type === "group") return true;
      p = parent.parentId;
    }
    return false;
  }

  /** True if world point is outside a clipping frame ancestor of el. */
  #clippedOut(el, world) {
    let p = el.parentId;
    let guard = 0;
    while (p !== null && guard++ < 64) {
      const parent = this.store.get(p);
      if (!parent) break;
      if (parent.type === "frame" && parent.data.clip) {
        if (world.x < parent.x || world.y < parent.y || world.x > parent.x + parent.w || world.y > parent.y + parent.h) return true;
      }
      p = parent.parentId;
    }
    return false;
  }

  /**
   * Top-most hit element at a world point.
   * @param {{tolerancePx?: number, includeLocked?: boolean, filter?: (el) => boolean, get?: Function}} [opts]
   * @returns {{el: object, part: string} | null}
   */
  hitTest(world, opts = {}) {
    const tol = (opts.tolerancePx ?? 6) / this.camera.zoom;
    const get = opts.get ?? ((id) => this.store.get(id));
    const candidates = [...this.scene.query({ minX: world.x - tol, minY: world.y - tol, maxX: world.x + tol, maxY: world.y + tol })];
    candidates.sort((a, b) => this.store.rank(b) - this.store.rank(a));
    for (const id of candidates) {
      const el = get(id);
      if (!el || el.type === "group" || this.isEffectivelyHidden(el)) continue;
      if (!opts.includeLocked && this.isEffectivelyLocked(el)) continue;
      if (opts.filter && !opts.filter(el)) continue;
      if (this.#clippedOut(el, world)) continue;
      const part = this.hitElement(el, world, tol, opts);
      if (part) return { el, part };
    }
    return null;
  }

  /** Narrow-phase hit for one element; returns the part hit or null. */
  hitElement(el, world, tol, opts = {}) {
    if (el.type === "connector") {
      const route = opts.routes?.get(el.id) ?? this.scene.route(el.id);
      if (!route) return null;
      if (el.text) {
        const box = connectorLabelBox(el, route, this.measurer);
        if (world.x >= box.x && world.x <= box.x + box.w && world.y >= box.y && world.y <= box.y + box.h) return "label";
      }
      return distanceToPolyline(world, routePolyline(route)) <= tol + el.style.strokeWidth / 2 ? "stroke" : null;
    }
    if (el.type === "frame") {
      const titleH = 22 / this.camera.zoom;
      if (world.x >= el.x && world.x <= el.x + Math.max(el.w * 0.6, 60 / this.camera.zoom) && world.y >= el.y - titleH && world.y <= el.y) return "title";
      const edge = tol + 2 / this.camera.zoom;
      const insideOuter = world.x >= el.x - edge && world.x <= el.x + el.w + edge && world.y >= el.y - edge && world.y <= el.y + el.h + edge;
      const insideInner = world.x > el.x + edge && world.x < el.x + el.w - edge && world.y > el.y + edge && world.y < el.y + el.h - edge;
      if (insideOuter && !insideInner) return "stroke";
      if (opts.frameBody && insideOuter) return "fill";
      return null;
    }
    return hitTestBox(el, world, tol, this.registry, { fillHitsEmpty: opts.fillHitsEmpty ?? (this.selection.includes(el.id) || el.type === "image") });
  }

  /** Maps a hit element to what a click selects: the outermost group not "entered". */
  selectableFor(el) {
    let target = el;
    let p = el.parentId;
    let guard = 0;
    while (p !== null && guard++ < 64) {
      const parent = this.store.get(p);
      if (!parent) break;
      if (parent.id === this.focusGroupId) break;
      if (parent.type === "group") target = parent;
      p = parent.parentId;
    }
    return target;
  }

  /**
   * Elements selected by a marquee. contain: fully inside; otherwise intersecting.
   * Respects entered group scope; excludes hidden and locked elements.
   */
  elementsInRect(r, { contain = true } = {}) {
    const out = new Set();
    for (const id of this.scene.query(r)) {
      const el = this.store.get(id);
      if (!el || el.type === "group" || this.isEffectivelyHidden(el) || this.isEffectivelyLocked(el)) continue;
      const b = this.scene.bounds(id);
      let hit;
      if (contain) hit = contains(r, b);
      else if (el.type === "connector") {
        const pl = routePolyline(this.scene.route(id));
        hit = pl.some((p) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY) || intersects(fromPoints(pl), r);
      } else if (el.type === "frame") hit = intersects(b, r);
      else hit = boxIntersectsRect(el, r, this.registry) || contains(r, b);
      if (!hit) continue;
      const sel = this.selectableFor(el);
      if (sel.type === "group" && contain && !contains(r, this.scene.bounds(sel.id))) continue;
      out.add(sel.id);
    }
    return selectionRoots(txView(this.store), [...out]);
  }

  // Preview (transient gesture state, never in history) -------------------------------------

  /**
   * Shows temporary element replacements while a gesture runs.
   * @param {Map<string, object>} overrides
   * @param {{hide?: Set<string>, extra?: object[]}} [opts]
   */
  setPreview(overrides, opts = {}) {
    const { routes } = this.scene.previewRoutes(overrides);
    this.preview = { overrides, routes, hide: opts.hide ?? null };
    this.renderer.invalidate("all");
  }

  clearPreview() {
    if (!this.preview) return;
    this.preview = null;
    this.renderer.invalidate("all");
  }

  /** Element as currently shown (preview override or committed). */
  shown(id) {
    return this.preview?.overrides.get(id) ?? this.store.get(id);
  }

  /** Cancels any gesture, text editing and preview, leaving the document unchanged. */
  cancelInteraction() {
    this.input?.cancel("cancel");
    this.textEditor?.commit();
    this.clearPreview();
    this.overlayState = {};
    this.renderer?.invalidate("overlay");
  }

  // Text ----------------------------------------------------------------------------------------

  /** Opens the in-place text editor for an element (text, sticky, shape label, connector label). */
  editText(id, { selectAll = false } = {}) {
    if (this.readOnly) return false;
    const el = this.store.get(id);
    if (!el) return false;
    const def = this.registry.get(el.type);
    if (!def?.editableText && el.type !== "connector") return false;
    this.setSelection([id]);
    this.textEditor.open(el, { selectAll });
    this.emit("edit-text", { id });
    return true;
  }

  /** Size an element should get for new text: grows text elements, keeps shapes fixed. */
  sizeForText(el, text) {
    if (el.type !== "text") return {};
    const size = measureTextElement(this.measurer, { ...el, text });
    return { w: size.w, h: size.h };
  }

  // Extensions ------------------------------------------------------------------------------------

  installExtension(ext) {
    return this.registry.installExtension(ext, { tools: this.tools, commands: this.commands });
  }

  /** Removes an extension. Refused while the document still contains elements of its types. */
  uninstallExtension(id) {
    const prefix = `${id}:`;
    const inUse = [...this.store.elements.values()].filter((el) => el.type.startsWith(prefix)).length;
    if (inUse) throw new Error(`The board still has ${inUse} element${inUse === 1 ? "" : "s"} from extension "${id}". Delete or convert them first.`);
    if (this.toolId.startsWith(prefix)) this.setTool("select", { force: true });
    return this.registry.uninstallExtension(id, { tools: this.tools, commands: this.commands });
  }

  // Export hook (formats module registers implementations) --------------------------------------

  /** @type {Map<string, (editor, options) => Promise<any>>} */
  static exporters = new Map();

  async export(format, options = {}) {
    const fn = Editor.exporters.get(format);
    if (!fn) throw new Error(`No exporter for "${format}"`);
    return fn(this, options);
  }

  // Lifecycle -----------------------------------------------------------------------------------

  focus() {
    this.root.focus({ preventScroll: true });
  }

  /** Releases listeners, observers, animation frames, caches and DOM. Safe to call twice. */
  dispose() {
    if (this.disposed) return;
    if (typeof cancelIdleCallback === "function") cancelIdleCallback(this.#refineTimer);
    clearTimeout(this.#refineTimer);
    this.#stopCameraAnimation();
    this.input?.dispose();
    this.textEditor?.dispose();
    this.renderer.dispose();
    this.images.dispose();
    this.#unsubStore();
    this.#unsubHistory();
    this.#listeners.clear();
    this.overlayLayers.clear();
    this.root.remove();
    this.disposed = true;
  }
}

export function describeElement(el, registry, get = null) {
  const label = registry.get(el.type)?.label ?? el.type;
  const text = (el.name || el.text || "").trim().split("\n")[0].slice(0, 60);
  const own = text ? `${label} "${text}"` : label;
  if (el.type !== "connector" || !get) return own;
  const end = (p) => {
    const target = p.targetId ? get(p.targetId) : null;
    return target ? (target.name || target.text || registry.get(target.type)?.label || target.type).trim().split("\n")[0].slice(0, 40) : "a free end";
  };
  return `${own} from ${end(el.data.start)} to ${end(el.data.end)}`;
}

