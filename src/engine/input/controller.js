import { panBy, pinch, screenToWorld, zoomAt } from "../scene/camera.js";
import { isTypingTarget } from "./keymap.js";

const DRAG_THRESHOLD_PX = 3;
const TOUCH_DRAG_THRESHOLD_PX = 8;
const DOUBLE_CLICK_MS = 400;
const LONG_PRESS_MS = 550;

/**
 * Interprets pointer, wheel and keyboard events on one editor into tool calls and camera moves.
 *
 * States: idle → pressed(tool) → tool gesture → idle
 *         idle → panning (space, middle button, hand tool) → idle
 *         touch: one pointer → tool; a second pointer cancels the tool gesture and starts pinch;
 *         the pinch ends only when all touches lift, so lifting one finger never jumps.
 * Every exit path (pointerup, pointercancel, lostpointercapture, blur, Escape, tool switch,
 * dispose) returns to idle and clears transient overlays.
 */
export class InputController {
  constructor(editor) {
    this.editor = editor;
    this.root = editor.root;
    this.instances = new Map();
    this.tool = null;
    this.mode = "idle";
    this.pointers = new Map();
    this.primaryId = null;
    this.spaceHeld = false;
    this.pan = null;
    this.pinchState = null;
    this.lastClick = { time: 0, x: 0, y: 0 };
    this.longPress = 0;
    this.downAt = null;
    this.#bind();
    this.switchTool(editor.toolId);
  }

  #handlers = [];

  #on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.#handlers.push(() => target.removeEventListener(type, fn, opts));
  }

  #bind() {
    const r = this.root;
    this.#on(r, "pointerdown", (e) => this.#pointerDown(e));
    this.#on(r, "pointermove", (e) => this.#pointerMove(e));
    this.#on(r, "pointerup", (e) => this.#pointerUp(e));
    this.#on(r, "pointercancel", (e) => this.#pointerCancel(e));
    this.#on(r, "lostpointercapture", (e) => this.#lostCapture(e));
    // A pointer released over something that is not the canvas (a menu that opened under the finger,
    // a panel) never reaches the listeners above; without this it would stay in the map and the
    // next touch would start a pinch.
    const releasedElsewhere = (e) => {
      if (this.pointers.has(e.pointerId) && !this.root.contains(e.target)) this.#pointerCancel(e);
    };
    this.#on(window, "pointerup", releasedElsewhere, true);
    this.#on(window, "pointercancel", releasedElsewhere, true);
    this.#on(r, "pointerleave", () => {
      if (this.mode === "idle" && this.editor.hoverId) {
        this.editor.hoverId = null;
        this.editor.renderer.invalidate("overlay");
      }
    });
    this.#on(r, "wheel", (e) => this.#wheel(e), { passive: false });
    this.#on(r, "contextmenu", (e) => {
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      if (e.pointerType === "touch" || e.button === -1) return;
      this.#contextMenu(e);
    });
    this.#on(r, "keydown", (e) => this.#keyDown(e));
    this.#on(r, "copy", (e) => this.#clipboardEvent(e, false));
    this.#on(r, "cut", (e) => this.#clipboardEvent(e, true));
    this.#on(r, "paste", (e) => this.#pasteEvent(e));
    this.#on(r, "dragover", (e) => {
      if ([...(e.dataTransfer?.types ?? [])].includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = this.editor.readOnly ? "none" : "copy";
      }
    });
    this.#on(r, "drop", (e) => this.#drop(e));
    this.#on(window, "keyup", (e) => this.#keyUp(e));
    this.#on(window, "blur", () => this.#blur());
    this.#on(document, "visibilitychange", () => {
      if (document.hidden) this.#blur();
    });
    // Safari pinch gestures on trackpads arrive as gesture events; translate them to zoom.
    this.#on(r, "gesturestart", (e) => {
      e.preventDefault();
      this.gestureZoom = this.editor.camera.zoom;
    });
    this.#on(r, "gesturechange", (e) => {
      e.preventDefault();
      const rect = this.root.getBoundingClientRect();
      this.editor.setCamera(zoomAt(this.editor.camera, (this.gestureZoom ?? 1) * e.scale, { x: e.clientX - rect.left, y: e.clientY - rect.top }));
    });
  }

  dispose() {
    this.cancel("dispose");
    clearTimeout(this.longPress);
    for (const off of this.#handlers) off();
    this.#handlers = [];
  }

  #toolInstance(id) {
    let inst = this.instances.get(id);
    if (!inst) {
      const def = this.editor.tools.get(id);
      if (!def) return null;
      inst = def.create(this.editor, this);
      this.instances.set(id, inst);
    }
    return inst;
  }

  switchTool(id) {
    this.cancel("tool-switch");
    this.tool?.onDeactivate?.();
    this.tool = this.#toolInstance(id);
    this.tool?.onActivate?.();
    this.setCursor(this.tool?.cursor ?? "default");
  }

  setCursor(cursor) {
    this.root.style.cursor = this.spaceHeld || this.mode === "pan" ? (this.mode === "pan" ? "grabbing" : "grab") : cursor;
  }

  /** Builds the normalized event passed to tools. */
  normalize(e) {
    const rect = this.rect ?? this.root.getBoundingClientRect();
    const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    return {
      screen,
      world: screenToWorld(this.editor.camera, screen),
      pointerId: e.pointerId,
      pointerType: e.pointerType || "mouse",
      button: e.button,
      buttons: e.buttons,
      pressure: e.pointerType === "pen" ? e.pressure || 0.5 : 0.5,
      shift: e.shiftKey,
      alt: e.altKey,
      mod: e.metaKey || e.ctrlKey,
      coarse: e.pointerType === "touch",
      time: e.timeStamp,
      native: e,
    };
  }

  /** Coalesced samples for high-frequency drawing; falls back to the event itself. */
  coalesced(e) {
    const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    return (list.length ? list : [e]).map((c) => this.normalize(c));
  }

  #pointerDown(e) {
    if (isTypingTarget(e.target) && e.target !== this.root) return;
    if (e.target.closest?.(".fl-text-editor")) return;
    this.editor.stopCameraAnimation();
    if (document.activeElement !== this.root && !isTypingTarget(document.activeElement)) this.editor.focus();
    else if (isTypingTarget(document.activeElement)) {
      this.editor.textEditor.commit();
      this.editor.focus();
    }
    // Without this, touch sends compatibility mouse events after pointerup, and that mousedown
    // focuses the canvas and closes a text editor the tool just opened.
    if (e.pointerType === "touch") e.preventDefault();
    this.rect = this.root.getBoundingClientRect();
    const ne = this.normalize(e);
    this.pointers.set(e.pointerId, { start: ne.screen, cur: ne.screen, type: ne.pointerType });

    if (ne.pointerType === "touch" && this.pointers.size === 2) {
      this.#startPinch();
      return;
    }
    if (this.pointers.size > 1 && this.mode !== "idle") return;

    if (e.button === 1 || (e.button === 0 && this.spaceHeld) || (this.tool?.pans && e.button === 0)) {
      e.preventDefault();
      this.#capture(e);
      this.mode = "pan";
      this.pan = { start: ne.screen, camera: this.editor.camera, pointerId: e.pointerId };
      this.setCursor("grabbing");
      return;
    }
    if (e.button === 2) return;
    if (e.button !== 0 && ne.pointerType === "mouse") return;

    const now = performance.now();
    const isDouble = now - this.lastClick.time < DOUBLE_CLICK_MS && Math.hypot(ne.screen.x - this.lastClick.x, ne.screen.y - this.lastClick.y) < (ne.coarse ? 24 : 6);
    this.lastClick = { time: isDouble ? 0 : now, x: ne.screen.x, y: ne.screen.y };
    this.#capture(e);
    this.primaryId = e.pointerId;
    this.downAt = ne;
    this.mode = "tool";
    if (ne.coarse) {
      clearTimeout(this.longPress);
      this.longPress = setTimeout(() => {
        const p = this.pointers.get(e.pointerId);
        if (this.mode === "tool" && p && Math.hypot(p.cur.x - p.start.x, p.cur.y - p.start.y) < TOUCH_DRAG_THRESHOLD_PX) {
          // Keep the pointer captured until the finger lifts, so the release (and its click) lands on
          // the canvas and cannot activate the menu item that opens under it.
          this.tool?.onCancel?.("long-press");
          this.editor.clearPreview();
          this.editor.overlayState = {};
          this.mode = "longpress";
          this.#contextMenu({ clientX: e.clientX, clientY: e.clientY, touch: true });
        }
      }, LONG_PRESS_MS);
    }
    this.pendingDouble = isDouble && Boolean(this.tool?.onDoubleClick);
    this.tool?.onDown?.(ne);
  }

  #capture(e) {
    try {
      this.root.setPointerCapture(e.pointerId);
    } catch {
      // Capture can fail for synthetic or already-released pointers; the gesture still works
      // while the pointer stays over the canvas.
    }
  }

  dragThreshold(ne) {
    return ne.coarse ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;
  }

  #pointerMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (p) {
      const rect = this.rect ?? this.root.getBoundingClientRect();
      p.cur = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    if (this.mode === "pinch") {
      this.#updatePinch();
      return;
    }
    if (this.mode === "pan" && this.pan && e.pointerId === this.pan.pointerId) {
      const ne = this.normalize(e);
      this.editor.setCamera(panBy(this.pan.camera, ne.screen.x - this.pan.start.x, ne.screen.y - this.pan.start.y));
      return;
    }
    if (this.mode === "tool" && e.pointerId === this.primaryId) {
      this.tool?.onMove?.(this.normalize(e), e);
      return;
    }
    if (this.mode === "idle" && this.pointers.size === 0 && e.pointerType !== "touch") {
      this.rect = this.root.getBoundingClientRect();
      const ne = this.normalize(e);
      this.lastPointerWorld = ne.world;
      this.tool?.onHover?.(ne);
    }
  }

  #pointerUp(e) {
    clearTimeout(this.longPress);
    this.pointers.delete(e.pointerId);
    if (this.mode === "longpress") {
      if (e.pointerId === this.primaryId) this.#release(e.pointerId);
      if (this.pointers.size === 0) this.#endGesture();
      return;
    }
    if (this.mode === "pinch") {
      if (this.pointers.size === 0) this.#endGesture();
      return;
    }
    if (this.mode === "pan" && this.pan?.pointerId === e.pointerId) {
      this.#endGesture();
      return;
    }
    if (this.mode === "tool" && e.pointerId === this.primaryId) {
      const ne = this.normalize(e);
      this.mode = "idle";
      this.primaryId = null;
      this.tool?.onUp?.(ne);
      this.#release(e.pointerId);
      const moved = this.downAt && Math.hypot(ne.screen.x - this.downAt.screen.x, ne.screen.y - this.downAt.screen.y) > this.dragThreshold(ne);
      if (this.pendingDouble && !moved) {
        this.pendingDouble = false;
        this.tool?.onDoubleClick?.(ne);
      }
      this.pendingDouble = false;
      this.setCursor(this.tool?.cursor ?? "default");
    }
  }

  #pointerCancel(e) {
    clearTimeout(this.longPress);
    this.pointers.delete(e.pointerId);
    if (this.mode === "tool" && e.pointerId === this.primaryId) this.cancel("pointercancel");
    else if (this.mode === "pinch" && this.pointers.size === 0) this.#endGesture();
    else if (this.mode === "pan" && this.pan?.pointerId === e.pointerId) this.#endGesture();
    else if (this.mode === "longpress" && this.pointers.size === 0) this.#endGesture();
  }

  #lostCapture(e) {
    if (this.mode === "tool" && e.pointerId === this.primaryId && this.pointers.has(e.pointerId)) {
      // Capture lost without pointerup (element removed, OS gesture): cancel deterministically.
      this.pointers.delete(e.pointerId);
      this.cancel("lostpointercapture");
    }
  }

  #release(id) {
    try {
      if (this.root.hasPointerCapture(id)) this.root.releasePointerCapture(id);
    } catch {
      // Already released.
    }
  }

  #endGesture() {
    this.mode = "idle";
    this.pan = null;
    this.pinchState = null;
    this.primaryId = null;
    this.setCursor(this.tool?.cursor ?? "default");
  }

  #startPinch() {
    if (this.mode === "tool") this.tool?.onCancel?.("pinch");
    this.editor.clearPreview();
    const [a, b] = [...this.pointers.values()];
    this.mode = "pinch";
    this.pinchState = {
      camera: this.editor.camera,
      mid: { x: (a.cur.x + b.cur.x) / 2, y: (a.cur.y + b.cur.y) / 2 },
      dist: Math.hypot(a.cur.x - b.cur.x, a.cur.y - b.cur.y),
    };
  }

  #updatePinch() {
    const pts = [...this.pointers.values()];
    if (pts.length < 2 || !this.pinchState) return;
    const [a, b] = pts;
    const mid = { x: (a.cur.x + b.cur.x) / 2, y: (a.cur.y + b.cur.y) / 2 };
    const dist = Math.hypot(a.cur.x - b.cur.x, a.cur.y - b.cur.y);
    this.editor.setCamera(pinch(this.pinchState.camera, this.pinchState.mid, this.pinchState.dist, mid, dist));
  }

  /**
   * Wheel policy: Ctrl/Cmd + wheel and trackpad pinch (which browsers report as ctrl+wheel) zoom
   * at the cursor; plain wheel pans unless the user prefers wheel-zoom; Shift swaps axes.
   */
  #wheel(e) {
    if (isTypingTarget(e.target) && e.target !== this.root) return;
    e.preventDefault();
    this.editor.stopCameraAnimation();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.root.clientHeight : 1;
    let dx = e.deltaX * unit;
    let dy = e.deltaY * unit;
    const rect = this.root.getBoundingClientRect();
    const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const zoomGesture = e.ctrlKey || e.metaKey || (this.editor.prefs.wheelZooms && !e.shiftKey);
    if (zoomGesture) {
      const factor = Math.exp(-dy * (e.ctrlKey && !e.metaKey && Math.abs(dy) < 50 ? 0.01 : 0.0025));
      this.editor.setCamera(zoomAt(this.editor.camera, this.editor.camera.zoom * factor, anchor));
    } else {
      if (e.shiftKey && dx === 0) [dx, dy] = [dy, 0];
      this.editor.setCamera(panBy(this.editor.camera, -dx, -dy));
    }
    if (this.mode === "idle") this.tool?.onHover?.(this.normalize(e));
  }

  #contextMenu(e) {
    const rect = this.root.getBoundingClientRect();
    const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const world = screenToWorld(this.editor.camera, screen);
    const hit = this.editor.hitTest(world, { includeLocked: true }) ?? (e.touch ? this.editor.hitTest(world, { includeLocked: true, fillHitsEmpty: true }) : null);
    if (hit) {
      const target = this.editor.selectableFor(hit.el);
      if (!this.editor.selection.includes(target.id)) this.editor.setSelection([target.id]);
    }
    this.editor.emit("contextmenu", { screen, client: { x: e.clientX, y: e.clientY }, world, targetId: hit ? this.editor.selectableFor(hit.el).id : null, touch: Boolean(e.touch) });
  }

  #clipboardEvent(e, cut) {
    if (isTypingTarget(e.target)) return;
    const editor = this.editor;
    if (!editor.selection.length) return;
    const text = editor.clipboard.copy(cut && !editor.readOnly);
    if (text && e.clipboardData) {
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
    }
  }

  #pasteEvent(e) {
    if (isTypingTarget(e.target)) return;
    const editor = this.editor;
    if (editor.readOnly) return;
    e.preventDefault();
    const data = e.clipboardData;
    const files = [...(data?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) {
      editor.importImages(files, this.lastPointerWorld ?? null);
      return;
    }
    const text = data?.getData("text/plain") ?? "";
    if (!editor.clipboard.paste(text || editor.clipboard.memory) && text) editor.pastePlainText(text);
  }

  #drop(e) {
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    const rect = this.root.getBoundingClientRect();
    const world = screenToWorld(this.editor.camera, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    const images = files.filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    const others = files.filter((f) => !images.includes(f));
    if (images.length) this.editor.importImages(images, world);
    if (others.length) this.editor.emit("file-drop", { files: others, world });
  }

  #keyDown(e) {
    if (isTypingTarget(e.target)) return;
    const editor = this.editor;
    if (e.key === " " && !e.repeat) {
      if (!this.spaceHeld) {
        this.spaceHeld = true;
        this.setCursor("grab");
      }
      e.preventDefault();
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      return;
    }
    if (this.tool?.onKeyDown?.(e) === true) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (this.mode !== "idle") this.cancel("escape");
      else if (editor.toolId !== "select") editor.setTool("select");
      else if (editor.focusGroupId) {
        const g = editor.focusGroupId;
        editor.focusGroupId = null;
        editor.setSelection([g]);
      } else editor.setSelection([]);
      return;
    }
    const command = editor.commands.match(e, editor);
    if (command) {
      e.preventDefault();
      editor.dispatch(command.id);
    }
  }

  #keyUp(e) {
    if (e.key === " " && this.spaceHeld) {
      this.spaceHeld = false;
      if (this.mode === "pan" && this.pan && this.tool?.pans !== true && this.pointers.size === 0) this.#endGesture();
      this.setCursor(this.tool?.cursor ?? "default");
    }
    this.tool?.onKeyUp?.(e);
  }

  #blur() {
    this.spaceHeld = false;
    if (this.mode !== "idle") this.cancel("blur");
    this.pointers.clear();
    this.setCursor(this.tool?.cursor ?? "default");
  }

  /** Cancels any active gesture. The document and history stay as they were before it began. */
  cancel(reason = "cancel") {
    clearTimeout(this.longPress);
    this.tool?.onCancel?.(reason);
    if (this.primaryId !== null) this.#release(this.primaryId);
    this.mode = "idle";
    this.pan = null;
    this.pinchState = null;
    this.primaryId = null;
    this.editor.clearPreview();
    this.editor.overlayState = {};
    this.editor.renderer?.invalidate("overlay");
  }
}
