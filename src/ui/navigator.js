import { isEmpty, union } from "../engine/geometry/bounds.js";
import { h, iconButton } from "./dom.js";

/**
 * Zoom controls and a minimap. The minimap draws simplified element bounds, throttled to one
 * redraw per animation frame, and supports click and drag to navigate.
 */
export function mountNavigator(app, view) {
  const editor = view.editor;
  const zoomLabel = h("button", { class: "btn btn-s zoom-label", type: "button", "aria-label": "Zoom level, activate to reset to 100%", onclick: () => editor.dispatch("view.zoom-reset") }, "100%");
  // Touch screens start without the minimap; it costs them too much of the board. The button still shows it.
  const showMap = app.prefs.showMinimap && !matchMedia("(pointer: coarse)").matches;
  const mapBtn = iconButton("map", "Minimap", { cls: "hide-mobile", pressed: showMap, onclick: () => toggleMap() });
  const bar = h(
    "div",
    { class: "float navbar", role: "toolbar", "aria-label": "Zoom" },
    iconButton("minus", "Zoom out", { cls: "zoom-step", keys: ["Mod+-"], onclick: () => editor.dispatch("view.zoom-out") }),
    zoomLabel,
    iconButton("plus", "Zoom in", { cls: "zoom-step", keys: ["Mod+="], onclick: () => editor.dispatch("view.zoom-in") }),
    iconButton("fit", "Zoom to fit", { keys: ["Shift+1"], onclick: () => editor.dispatch("view.fit-all") }),
    h("span", { class: "sep hide-mobile" }),
    mapBtn,
  );
  const canvas = h("canvas", { "aria-hidden": "true" });
  const map = h("div", { class: "minimap", role: "img", "aria-label": "Minimap of the board. Click to move the view there.", hidden: !showMap }, canvas);
  const ctx = canvas.getContext("2d");
  let raf = 0;
  let mapping = null;
  const layer = document.createElement("canvas");
  let layerKey = "";
  let contentKey = "";
  let content = null;

  function toggleMap() {
    map.hidden = !map.hidden;
    mapBtn.setAttribute("aria-pressed", String(!map.hidden));
    app.setPref("showMinimap", !map.hidden);
    draw();
  }

  function draw() {
    raf = 0;
    zoomLabel.textContent = `${Math.round(editor.camera.zoom * 100)}%`;
    if (map.hidden) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const W = map.clientWidth;
    const H = map.clientHeight;
    // CSS hides the minimap on small screens and while presenting; a 0-size layer cannot be drawn.
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    if (contentKey !== `${editor.store.meta.id}:${editor.store.revision}`) {
      contentKey = `${editor.store.meta.id}:${editor.store.revision}`;
      content = editor.contentBounds();
    }
    const vb = editor.viewportWorldBounds();
    const all = isEmpty(content) ? vb : union(content, vb);
    const pad = 8;
    const s = Math.min((W - pad * 2) / Math.max(all.maxX - all.minX, 1), (H - pad * 2) / Math.max(all.maxY - all.minY, 1));
    const ox = pad + (W - pad * 2 - (all.maxX - all.minX) * s) / 2 - all.minX * s;
    const oy = pad + (H - pad * 2 - (all.maxY - all.minY) * s) / 2 - all.minY * s;
    mapping = { s, ox, oy };
    const dark = getComputedStyle(document.documentElement).colorScheme === "dark";
    // Panning only moves the viewport rectangle, so the element layer is reused until the document,
    // size, theme or scale changes. Redrawing 7,000 rectangles per frame cost a 10k board its 60 fps.
    const key = [contentKey, W, H, dpr, s, ox, oy, dark, editor.store.meta.background].join("|");
    if (key !== layerKey) {
      layerKey = key;
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      const lctx = layer.getContext("2d");
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lctx.fillStyle = editor.store.meta.background;
      lctx.fillRect(0, 0, W, H);
      lctx.fillStyle = dark ? "rgba(200,205,215,0.55)" : "rgba(60,64,72,0.35)";
      let n = 0;
      for (const id of editor.store.paintOrder()) {
        if (++n > 20_000) break;
        const el = editor.store.get(id);
        if (el.hidden || el.type === "group" || el.type === "connector") continue;
        const b = editor.scene.bounds(id);
        if (isEmpty(b)) continue;
        lctx.fillRect(b.minX * s + ox, b.minY * s + oy, Math.max(1, (b.maxX - b.minX) * s), Math.max(1, (b.maxY - b.minY) * s));
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = editor.theme.selection;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vb.minX * s + ox, vb.minY * s + oy, (vb.maxX - vb.minX) * s, (vb.maxY - vb.minY) * s);
  }

  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };

  const navigateTo = (e) => {
    if (!mapping) return;
    const r = canvas.getBoundingClientRect();
    const wx = (e.clientX - r.left - mapping.ox) / mapping.s;
    const wy = (e.clientY - r.top - mapping.oy) / mapping.s;
    editor.centerOn({ x: wx, y: wy }, { animate: false });
  };
  let dragging = false;
  map.addEventListener("pointerdown", (e) => {
    dragging = true;
    map.setPointerCapture(e.pointerId);
    navigateTo(e);
  });
  map.addEventListener("pointermove", (e) => dragging && navigateTo(e));
  map.addEventListener("pointerup", () => (dragging = false));
  map.addEventListener("pointercancel", () => (dragging = false));

  const offs = [editor.on("camera", schedule), editor.on("change", schedule), editor.on("resize", schedule)];
  schedule();
  return {
    el: bar,
    extra: null,
    map,
    refresh: schedule,
    dispose() {
      offs.forEach((o) => o());
      cancelAnimationFrame(raf);
      map.remove();
    },
    mount(parent) {
      parent.append(map);
    },
  };
}
