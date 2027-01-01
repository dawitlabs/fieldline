import { center, height, isEmpty, width } from "../geometry/bounds.js";

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 32;
/** Tested coordinate range; beyond this, float precision at high zoom degrades visibly. */
export const MAX_COORD = 1e7;

/**
 * Camera maps world units to local CSS pixels of the viewport:
 *   screen = world * zoom + (tx, ty)
 *   world  = (screen - (tx, ty)) / zoom
 * The camera is a plain value; operations return new cameras so gesture code can keep the
 * start camera and derive the current one without drift.
 * @typedef {{x:number, y:number, zoom:number}} Camera  x,y are the translation in CSS px.
 */

export const createCamera = (x = 0, y = 0, zoom = 1) => sanitize({ x, y, zoom });

export const clampZoom = (z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export function sanitize(cam) {
  const zoom = Number.isFinite(cam?.zoom) && cam.zoom > 0 ? clampZoom(cam.zoom) : 1;
  const x = Number.isFinite(cam?.x) ? cam.x : 0;
  const y = Number.isFinite(cam?.y) ? cam.y : 0;
  return { x, y, zoom };
}

export const screenToWorld = (cam, p) => ({ x: (p.x - cam.x) / cam.zoom, y: (p.y - cam.y) / cam.zoom });
export const worldToScreen = (cam, p) => ({ x: p.x * cam.zoom + cam.x, y: p.y * cam.zoom + cam.y });

/** Visible world bounds for a viewport of the given CSS size. */
export function viewportBounds(cam, viewWidth, viewHeight) {
  const a = screenToWorld(cam, { x: 0, y: 0 });
  const b = screenToWorld(cam, { x: viewWidth, y: viewHeight });
  return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
}

export const panBy = (cam, dx, dy) => sanitize({ x: cam.x + dx, y: cam.y + dy, zoom: cam.zoom });

/** Zooms so the world point under screenAnchor stays under it. */
export function zoomAt(cam, newZoom, screenAnchor) {
  const zoom = clampZoom(newZoom);
  if (!Number.isFinite(zoom)) return cam;
  const world = screenToWorld(cam, screenAnchor);
  return sanitize({ x: screenAnchor.x - world.x * zoom, y: screenAnchor.y - world.y * zoom, zoom });
}

/**
 * Two-finger gesture: the world point under the start midpoint follows the current midpoint while
 * zoom scales by the finger distance ratio. Derived from the gesture-start camera every sample.
 */
export function pinch(startCam, startMid, startDist, curMid, curDist) {
  const ratio = startDist > 0 && curDist > 0 ? curDist / startDist : 1;
  const zoom = clampZoom(startCam.zoom * ratio);
  const world = screenToWorld(startCam, startMid);
  return sanitize({ x: curMid.x - world.x * zoom, y: curMid.y - world.y * zoom, zoom });
}

/**
 * Camera that fits world bounds into the viewport rectangle `view` (CSS px, may exclude panels).
 * Zero-area bounds get padding so a single point or line still frames sensibly.
 */
/** `minZoom` wins over fitting: the bounds' centre is shown at that zoom even if the rest is cut off. */
export function fitBounds(b, view, { padding = 48, maxZoom = 1, minZoom = 0 } = {}) {
  if (isEmpty(b)) return createCamera(view.x + view.w / 2, view.y + view.h / 2, 1);
  const w = Math.max(width(b), 1);
  const h = Math.max(height(b), 1);
  const availW = Math.max(view.w - padding * 2, 16);
  const availH = Math.max(view.h - padding * 2, 16);
  const zoom = clampZoom(Math.min(maxZoom, Math.max(minZoom, Math.min(availW / w, availH / h))));
  const c = center(b);
  return sanitize({ x: view.x + view.w / 2 - c.x * zoom, y: view.y + view.h / 2 - c.y * zoom, zoom });
}

/** Grid spacing in world units that keeps lines at least minScreen px apart, in powers of `base`. */
export function gridStep(zoom, baseStep = 20, minScreen = 12, base = 5) {
  let step = baseStep;
  while (step * zoom < minScreen) step *= base;
  while (step * zoom > minScreen * base * 2 && step / base >= baseStep / 625) step /= base;
  return step;
}

export function camerasEqual(a, b) {
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/**
 * Camera at time fraction t of a smooth programmatic move (ease-out cubic). Zoom interpolates in
 * log space and the world point at viewport center moves linearly, so the motion does not swing
 * sideways while zoom changes.
 */
export function interpolateCamera(from, to, t, viewWidth, viewHeight) {
  const k = 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;
  const zoom = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * k);
  const c = { x: viewWidth / 2, y: viewHeight / 2 };
  const wa = screenToWorld(from, c);
  const wb = screenToWorld(to, c);
  const w = { x: wa.x + (wb.x - wa.x) * k, y: wa.y + (wb.y - wa.y) * k };
  return sanitize({ x: c.x - w.x * zoom, y: c.y - w.y * zoom, zoom });
}
