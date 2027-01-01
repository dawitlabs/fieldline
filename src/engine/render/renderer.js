import { expand, intersects } from "../geometry/bounds.js";
import { gridStep } from "../scene/camera.js";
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
    this.dirtyView = false;
    this.dirtyOverlay = true;
    this.raf = 0;
    this.painted = null;
    this.disposed = false;
    this.stats = { frames: 0, lastSceneMs: 0, lastOverlayMs: 0, visible: 0, visited: 0, total: 0, queryMs: 0, scrolls: 0 };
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

  /**
   * Schedules a frame. "view" means only the camera changed: the scene may then be scrolled
   * instead of repainted. "scene", "overlay" and "all" repaint those layers fully.
   */
  invalidate(what = "all") {
    if (this.disposed) return;
    if (what === "all" || what === "scene") this.dirtyScene = true;
    if (what === "view") this.dirtyView = true;
    if (what === "all" || what === "overlay" || what === "view") this.dirtyOverlay = true;
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  frame(time) {
    this.raf = 0;
    if (this.disposed) return;
    if (this.dirtyScene || this.dirtyView) {
      const t0 = performance.now();
      if (this.dirtyScene || !this.scrollScene()) this.drawScene();
      this.stats.lastSceneMs = performance.now() - t0;
      this.dirtyScene = false;
      this.dirtyView = false;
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

  /**
   * The scene's world-to-device transform. The translation is rounded to whole device pixels so a
   * pure pan moves every pixel by an integer amount and scrolling can reuse the last frame exactly.
   */
  view() {
    const cam = this.deps.getCamera();
    const s = this.backingScale;
    return { cam, s, zoom: cam.zoom, tx: Math.round(s * cam.x), ty: Math.round(s * cam.y) };
  }

  drawScene() {
    const ctx = this.sceneCtx;
    const v = this.view();
    const w = this.sceneCanvas.width;
    const h = this.sceneCanvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.deps.store.meta.background;
    ctx.fillRect(0, 0, w, h);
    this.#paintRegion(ctx, v, [[0, 0, w, h]]);
    this.painted = { zoom: v.zoom, s: v.s, tx: v.tx, ty: v.ty, w, h };
  }

  /**
   * Pan without repainting: shifts the last frame by the camera's whole-pixel delta and paints only
   * the strips that scrolled into view. Rasterizing every visible stroke again is what made large
   * boards miss frames while panning (docs/performance.md). Returns false when a full paint is
   * needed instead.
   */
  scrollScene() {
    const p = this.painted;
    if (!p || this.deps.getPreview?.()) return false;
    const v = this.view();
    const w = this.sceneCanvas.width;
    const h = this.sceneCanvas.height;
    if (v.zoom !== p.zoom || v.s !== p.s || w !== p.w || h !== p.h) return false;
    const dx = v.tx - p.tx;
    const dy = v.ty - p.ty;
    if (Math.abs(dx) * 2 > w || Math.abs(dy) * 2 > h) return false;
    if (dx === 0 && dy === 0) return true;
    const ctx = this.sceneCtx;
    // Drawing a canvas onto itself forces Chromium to snapshot it first (measured 4.4 ms at
    // 1366x768); two copies through a second buffer cost about 1 ms.
    if (!this.backCanvas || this.backCanvas.width !== w || this.backCanvas.height !== h) {
      this.backCanvas = document.createElement("canvas");
      this.backCanvas.width = w;
      this.backCanvas.height = h;
      this.backCtx = this.backCanvas.getContext("2d", { alpha: false });
    }
    this.backCtx.drawImage(this.sceneCanvas, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.backCanvas, dx, dy);
    const rects = [];
    if (dx > 0) rects.push([0, 0, dx, h]);
    else if (dx < 0) rects.push([w + dx, 0, -dx, h]);
    if (dy > 0) rects.push([0, 0, w, dy]);
    else if (dy < 0) rects.push([0, h + dy, w, -dy]);
    ctx.fillStyle = this.deps.store.meta.background;
    for (const r of rects) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(r[0], r[1], r[2], r[3]);
      ctx.clip();
      ctx.fillRect(r[0], r[1], r[2], r[3]);
      this.#paintRegion(ctx, v, [r]);
      ctx.restore();
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.painted = { ...p, tx: v.tx, ty: v.ty };
    this.stats.scrolls++;
    return true;
  }

  /** Paints grid and elements for the given device-pixel rectangles; the caller has filled them. */
  #paintRegion(ctx, v, rects) {
    const { store, scene, registry, getPreview, getTheme, getPrefs } = this.deps;
    const theme = getTheme();
    const prefs = getPrefs();
    const k = v.s * v.zoom;
    const areas = rects.map(([x, y, w, h]) => ({ minX: (x - v.tx) / k, minY: (y - v.ty) / k, maxX: (x + w - v.tx) / k, maxY: (y + h - v.ty) / k }));
    if (prefs.grid !== "none") for (let i = 0; i < rects.length; i++) this.#drawGrid(ctx, v, prefs, theme, areas[i], rects[i]);
    ctx.setTransform(k, 0, 0, k, v.tx, v.ty);
    const zoom = v.zoom;
    const preview = getPreview?.() ?? null;
    const env = this.paintEnv(zoom, preview, theme);
    const margin = 32 / zoom;
    env.cull = areas.map((a) => expand(a, margin));
    const q0 = performance.now();
    const visible = scene.query(env.cull[0]);
    for (let i = 1; i < env.cull.length; i++) for (const id of scene.query(env.cull[i])) visible.add(id);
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
      if (el.rotation === 0 && el.type !== "connector" && el.type !== "frame" && el.type !== "image" && zoom * Math.max(el.w, el.h) < LOD_BLOCK_PX && !registry.get(el.type)?.derivedBounds) {
        const filled = el.style.fill !== "transparent";
        ctx.globalAlpha = el.style.opacity * (filled ? 1 : 0.5);
        ctx.fillStyle = filled ? el.style.fill : el.style.stroke;
        ctx.fillRect(el.x, el.y, Math.max(el.w, 1 / zoom), Math.max(el.h, 1 / zoom));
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

  /** Grid for one device rectangle, positioned in device pixels so scrolled and repainted strips agree. */
  #drawGrid(ctx, v, prefs, theme, area, rect) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const step = gridStep(v.zoom, prefs.gridSize ?? 20);
    const major = step * 5;
    const k = v.s * v.zoom;
    const x0 = Math.floor(area.minX / step) * step;
    const y0 = Math.floor(area.minY / step) * step;
    const sx = (x) => Math.round(x * k) + v.tx;
    const sy = (y) => Math.round(y * k) + v.ty;
    const isMajor = (n) => Math.abs(Math.round(n / major) * major - n) < step * 1e-6;
    if (prefs.grid === "dots") {
      const r = v.s;
      for (let x = x0; x <= area.maxX; x += step) {
        const mx = isMajor(x);
        const px = sx(x) - r / 2;
        for (let y = y0; y <= area.maxY; y += step) {
          const big = mx && isMajor(y);
          ctx.fillStyle = big ? theme.gridMajor : theme.grid;
          const d = big ? r + v.s : r;
          ctx.fillRect(px, sy(y) - r / 2, d, d);
        }
      }
      return;
    }
    ctx.lineWidth = v.s;
    const half = v.s / 2;
    const [rx, ry, rw, rh] = rect;
    for (const majorPass of [false, true]) {
      ctx.strokeStyle = majorPass ? theme.gridMajor : theme.grid;
      ctx.beginPath();
      for (let x = x0; x <= area.maxX; x += step) {
        if (isMajor(x) !== majorPass) continue;
        const px = sx(x) + half;
        ctx.moveTo(px, ry);
        ctx.lineTo(px, ry + rh);
      }
      for (let y = y0; y <= area.maxY; y += step) {
        if (isMajor(y) !== majorPass) continue;
        const py = sy(y) + half;
        ctx.moveTo(rx, py);
        ctx.lineTo(rx + rw, py);
      }
      ctx.stroke();
    }
  }

  drawOverlay() {
    const ctx = this.overlayCtx;
    const s = this.backingScale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);
    // Same whole-pixel translation as the scene, so outlines sit exactly on the shapes.
    const v = this.view();
    ctx.setTransform(s, 0, 0, s, v.tx - s * v.cam.x, v.ty - s * v.cam.y);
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
    this.backCanvas = null;
    this.backCtx = null;
  }
}
