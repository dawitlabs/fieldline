import { expand, intersects } from "../geometry/bounds.js";
import { gridStep, viewportBounds } from "../scene/camera.js";
import { LOD_BLOCK_PX, paintElement } from "./painter.js";

/**
 * Owns the scene and overlay canvases of one editor and a single requestAnimationFrame scheduler.
 * Nothing is drawn while idle: work is scheduled only by invalidate().
 */
export class Renderer {
  /**
   * @param {HTMLElement} host
   * @param {object} deps {store, scene, registry, measurer, images, getCamera, drawOverlay, getPreview, getTheme, getPrefs}
   */
  constructor(host, deps) {
    this.host = host;
    this.deps = deps;
    this.sceneCanvas = document.createElement("canvas");
    this.overlayCanvas = document.createElement("canvas");
    this.sceneCanvas.className = "fl-canvas fl-canvas-scene";
    this.overlayCanvas.className = "fl-canvas fl-canvas-overlay";
    this.sceneCanvas.setAttribute("aria-hidden", "true");
    this.overlayCanvas.setAttribute("aria-hidden", "true");
    host.append(this.sceneCanvas, this.overlayCanvas);
    this.sceneCtx = this.sceneCanvas.getContext("2d", { alpha: false });
    this.overlayCtx = this.overlayCanvas.getContext("2d");
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.dirtyScene = true;
    this.dirtyOverlay = true;
    this.raf = 0;
    this.disposed = false;
    this.stats = { frames: 0, lastSceneMs: 0, lastOverlayMs: 0, visible: 0, visited: 0, total: 0, queryMs: 0 };
    this.frameListeners = new Set();
    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(host);
    this.#watchDpr();
    this.measure();
  }

  #dprQuery = null;
  #onDpr = () => {
    this.measure();
    this.#watchDpr();
  };

  #watchDpr() {
    this.#dprQuery?.removeEventListener("change", this.#onDpr);
    if (typeof matchMedia !== "function") return;
    this.#dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.#dprQuery.addEventListener("change", this.#onDpr, { once: true });
  }

  /** Re-reads viewport size and device pixel ratio; reallocates backing stores only on change. */
  measure() {
    const rect = this.host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (w === this.width && h === this.height && dpr === this.dpr) return;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    const maxPixels = 16_777_216;
    const scale = Math.min(dpr, Math.sqrt(maxPixels / (w * h)));
    this.backingScale = scale;
    for (const c of [this.sceneCanvas, this.overlayCanvas]) {
      c.width = Math.round(w * scale);
      c.height = Math.round(h * scale);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    this.invalidate("all");
    this.deps.onResize?.(w, h);
  }

  invalidate(what = "all") {
    if (this.disposed) return;
    if (what === "all" || what === "scene") this.dirtyScene = true;
    if (what === "all" || what === "overlay") this.dirtyOverlay = true;
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  frame(time) {
    this.raf = 0;
    if (this.disposed) return;
    if (this.dirtyScene) {
      const t0 = performance.now();
      this.drawScene();
      this.stats.lastSceneMs = performance.now() - t0;
      this.dirtyScene = false;
    }
    if (this.dirtyOverlay) {
      const t0 = performance.now();
      this.drawOverlay();
      this.stats.lastOverlayMs = performance.now() - t0;
      this.dirtyOverlay = false;
    }
    this.stats.frames++;
    for (const fn of this.frameListeners) fn(time, this.stats);
  }

  drawScene() {
    const { store, scene, registry, getCamera, getPreview, getTheme, getPrefs } = this.deps;
    const ctx = this.sceneCtx;
    const cam = getCamera();
    const theme = getTheme();
    const prefs = getPrefs();
    const s = this.backingScale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = store.meta.background;
    ctx.fillRect(0, 0, this.sceneCanvas.width, this.sceneCanvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (prefs.grid !== "none") this.#drawGrid(ctx, cam, prefs, theme);
    ctx.setTransform(s * cam.zoom, 0, 0, s * cam.zoom, s * cam.x, s * cam.y);
    const vb = viewportBounds(cam, this.width, this.height);
    const preview = getPreview?.() ?? null;
    const env = this.paintEnv(cam.zoom, preview, theme);
    const q0 = performance.now();
    const visible = scene.query(expand(vb, 32 / cam.zoom));
    this.stats.queryMs = performance.now() - q0;
    this.stats.visited = scene.spatial.lastVisited;
    if (preview) for (const id of preview.overrides.keys()) visible.add(id);
    if (preview?.routes) for (const id of preview.routes.keys()) visible.add(id);
    const order = store.paintOrder();
    let ids;
    // Preview-only elements (a shape being drawn) are not in the store yet and paint on top.
    const rank = (id) => {
      const r = store.rank(id);
      return r < 0 ? Number.MAX_SAFE_INTEGER : r;
    };
    if (visible.size * 8 < order.length) ids = [...visible].sort((a, b) => rank(a) - rank(b));
    else {
      ids = order.filter((id) => visible.has(id));
      for (const id of visible) if (store.rank(id) < 0) ids.push(id);
    }
    const get = (id) => (preview?.overrides.has(id) ? preview.overrides.get(id) : store.get(id));
    const hiddenCache = new Map();
    const clipCache = new Map();
    let currentClip = null;
    let drawn = 0;
    for (const id of ids) {
      const el = get(id);
      if (!el || this.#effectivelyHidden(el, get, hiddenCache)) continue;
      if (preview?.hide?.has(id)) continue;
      const clip = this.#clipChain(el, get, clipCache);
      if (clip !== currentClip) {
        if (currentClip) ctx.restore();
        currentClip = clip;
        if (clip) {
          ctx.save();
          for (const f of clip.frames) {
            ctx.beginPath();
            ctx.rect(f.x, f.y, f.w, f.h);
            ctx.clip();
          }
        }
      }
      if (clip && !clip.frames.every((f) => intersects(scene.bounds(el.id), { minX: f.x, minY: f.y, maxX: f.x + f.w, maxY: f.y + f.h })) && !preview?.overrides.has(id)) continue;
      drawn++;
      // Fast path for shapes only a few pixels big: one world-space rectangle, no save/transform.
      if (el.rotation === 0 && el.type !== "connector" && el.type !== "frame" && el.type !== "image" && cam.zoom * Math.max(el.w, el.h) < LOD_BLOCK_PX && !registry.get(el.type)?.derivedBounds) {
        const filled = el.style.fill !== "transparent";
        ctx.globalAlpha = el.style.opacity * (filled ? 1 : 0.5);
        ctx.fillStyle = filled ? el.style.fill : el.style.stroke;
        ctx.fillRect(el.x, el.y, Math.max(el.w, 1 / cam.zoom), Math.max(el.h, 1 / cam.zoom));
        ctx.globalAlpha = 1;
        continue;
      }
      paintElement(ctx, el, env);
    }
    if (currentClip) ctx.restore();
    this.stats.visible = drawn;
    this.stats.total = order.length;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  paintEnv(zoom, preview, theme) {
    const { store, scene, registry, measurer, images, getEditingId } = this.deps;
    return {
      registry,
      scene,
      measurer,
      images,
      zoom,
      routes: preview?.routes ?? null,
      background: store.meta.background,
      frameTitleColor: theme.frameTitle,
      editingId: getEditingId?.() ?? null,
    };
  }

  #effectivelyHidden(el, get, cache) {
    if (el.hidden) return true;
    let p = el.parentId;
    const chain = [];
    let result = false;
    while (p !== null) {
      if (cache.has(p)) {
        result = cache.get(p);
        break;
      }
      const parent = get(p);
      if (!parent) break;
      chain.push(p);
      if (parent.hidden) {
        result = true;
        break;
      }
      p = parent.parentId;
    }
    for (const id of chain) cache.set(id, result);
    return result;
  }

  /** Nearest clipping frame ancestors, cached per parent so consecutive siblings share one clip. */
  #clipChain(el, get, cache) {
    const pid = el.parentId;
    if (pid === null) return null;
    if (cache.has(pid)) return cache.get(pid);
    const frames = [];
    let p = pid;
    while (p !== null) {
      const parent = get(p);
      if (!parent) break;
      if (parent.type === "frame" && parent.data.clip) frames.push(parent);
      p = parent.parentId;
    }
    const value = frames.length ? { key: pid, frames } : null;
    cache.set(pid, value);
    return value;
  }

  #drawGrid(ctx, cam, prefs, theme) {
    const step = gridStep(cam.zoom, prefs.gridSize ?? 20);
    const major = step * 5;
    const vb = viewportBounds(cam, this.width, this.height);
    const x0 = Math.floor(vb.minX / step) * step;
    const y0 = Math.floor(vb.minY / step) * step;
    const sx = (x) => x * cam.zoom + cam.x;
    const sy = (y) => y * cam.zoom + cam.y;
    const isMajor = (v) => Math.abs(Math.round(v / major) * major - v) < step * 1e-6;
    if (prefs.grid === "dots") {
      const r = 1;
      for (let x = x0; x <= vb.maxX; x += step) {
        for (let y = y0; y <= vb.maxY; y += step) {
          ctx.fillStyle = isMajor(x) && isMajor(y) ? theme.gridMajor : theme.grid;
          ctx.fillRect(Math.round(sx(x)) - r / 2, Math.round(sy(y)) - r / 2, r + (isMajor(x) && isMajor(y) ? 1 : 0), r + (isMajor(x) && isMajor(y) ? 1 : 0));
        }
      }
      return;
    }
    ctx.lineWidth = 1;
    for (const majorPass of [false, true]) {
      ctx.strokeStyle = majorPass ? theme.gridMajor : theme.grid;
      ctx.beginPath();
      for (let x = x0; x <= vb.maxX; x += step) {
        if (isMajor(x) !== majorPass) continue;
        const px = Math.round(sx(x)) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, this.height);
      }
      for (let y = y0; y <= vb.maxY; y += step) {
        if (isMajor(y) !== majorPass) continue;
        const py = Math.round(sy(y)) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(this.width, py);
      }
      ctx.stroke();
    }
  }

  drawOverlay() {
    const ctx = this.overlayCtx;
    const s = this.backingScale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    this.deps.drawOverlay?.(ctx, this);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver.disconnect();
    this.#dprQuery?.removeEventListener("change", this.#onDpr);
    this.frameListeners.clear();
    this.sceneCanvas.remove();
    this.overlayCanvas.remove();
  }
}
