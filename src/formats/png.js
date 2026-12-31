import { isEmpty } from "../engine/geometry/bounds.js";
import { paintElement } from "../engine/render/painter.js";
import { clipFramesOf, resolveScope } from "./scope.js";

export const MAX_EXPORT_SIDE = 16_384;
export const MAX_EXPORT_PIXELS = 64_000_000;

export class ExportError extends Error {}

/**
 * Computes output size for a PNG export without allocating anything, so the UI can show the size
 * and reject oversized requests before trying.
 */
export function planPng(editor, { scope = "all", scale = 2, padding = 32, maxWidth = null, maxHeight = null } = {}) {
  const { order, bounds } = resolveScope(editor, scope);
  if (!order.length || isEmpty(bounds)) return { empty: true };
  const bw = bounds.maxX - bounds.minX + padding * 2;
  const bh = bounds.maxY - bounds.minY + padding * 2;
  let s = scale;
  if (maxWidth) s = Math.min(s, maxWidth / bw);
  if (maxHeight) s = Math.min(s, maxHeight / bh);
  const width = Math.max(1, Math.round(bw * s));
  const height = Math.max(1, Math.round(bh * s));
  const tooLarge = width > MAX_EXPORT_SIDE || height > MAX_EXPORT_SIDE || width * height > MAX_EXPORT_PIXELS;
  return { empty: false, width, height, scale: s, bounds, order, padding, tooLarge };
}

/**
 * Renders a PNG offscreen with the same painter as the canvas. Never touches the editor camera,
 * selection or history.
 * @returns {Promise<Blob>}
 */
export async function exportPng(editor, opts = {}) {
  const plan = planPng(editor, opts);
  if (plan.empty) throw new ExportError("There is nothing to export in this scope.");
  if (plan.tooLarge) throw new ExportError(`The image would be ${plan.width}×${plan.height} px, above the ${MAX_EXPORT_SIDE}px / ${MAX_EXPORT_PIXELS / 1e6} megapixel limit. Choose a smaller scale or export a frame.`);
  const { width, height, scale, bounds, order, padding } = plan;
  const store = editor.store;
  for (const id of order) {
    const el = store.get(id);
    if (el.type === "image") await editor.images.ready(el.data.assetId);
  }
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ExportError("This browser could not create an export canvas of that size.");
  if (opts.background !== false) {
    ctx.fillStyle = store.meta.background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.setTransform(scale, 0, 0, scale, (padding - bounds.minX) * scale, (padding - bounds.minY) * scale);
  const env = {
    registry: editor.registry,
    scene: editor.scene,
    measurer: editor.measurer,
    images: editor.images,
    zoom: Math.max(scale, 1),
    routes: null,
    background: store.meta.background,
    frameTitleColor: editor.theme.frameTitle,
    editingId: null,
    exporting: true,
  };
  for (const id of order) {
    const el = store.get(id);
    const clips = clipFramesOf(store, el);
    if (clips.length) {
      ctx.save();
      for (const f of clips) {
        ctx.beginPath();
        ctx.rect(f.x, f.y, f.w, f.h);
        ctx.clip();
      }
    }
    paintElement(ctx, el, env);
    if (clips.length) ctx.restore();
  }
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: "image/png" });
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new ExportError("PNG encoding failed"))), "image/png"));
}
