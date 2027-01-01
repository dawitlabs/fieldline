import { isEmpty } from "../geometry/bounds.js";
import { routePolyline } from "../graph/routing.js";
import { worldToScreen } from "../scene/camera.js";
import { elementCenter, toWorld, worldCorners } from "../scene/geometry.js";
import { HANDLES } from "../scene/transform.js";

const HANDLE = 8;
const ROTATE_OFFSET = 24;

const ANCHOR_PORTS = [
  { nx: 0.5, ny: 0 },
  { nx: 1, ny: 0.5 },
  { nx: 0.5, ny: 1 },
  { nx: 0, ny: 0.5 },
];
export { ANCHOR_PORTS };

/**
 * Screen-space handle layout for the current selection. Drawing and hit testing both use this,
 * so what you see is exactly what you can grab.
 * @returns {{frame: Array<{x,y}>|null, handles: Array<object>, kind: string}}
 */
export function handleLayout(editor) {
  const sel = editor.getSelectedElements().map((el) => editor.shown(el.id));
  const cam = editor.camera;
  const S = (p) => worldToScreen(cam, p);
  const out = { frame: null, handles: [], kind: "none", rotatable: false };
  if (sel.length === 0 || editor.editingId) return out;
  const readOnly = editor.readOnly;
  if (sel.length === 1 && sel[0].type === "connector") {
    const el = sel[0];
    const route = editor.preview?.routes?.get(el.id) ?? editor.scene.route(el.id);
    if (!route) return out;
    out.kind = "connector";
    out.path = routePolyline(route).map(S);
    if (readOnly) return out;
    out.handles.push({ kind: "endpoint", end: "start", p: S(route.start), bound: Boolean(el.data.start.targetId) });
    out.handles.push({ kind: "endpoint", end: "end", p: S(route.end), bound: Boolean(el.data.end.targetId) });
    el.data.waypoints.forEach((w, i) => out.handles.push({ kind: "waypoint", index: i, p: S(w) }));
    const anchors = [route.start, ...el.data.waypoints, route.end];
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = S(anchors[i]);
      const b = S(anchors[i + 1]);
      if (Math.hypot(b.x - a.x, b.y - a.y) > 36) out.handles.push({ kind: "midpoint", index: i, p: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
    }
    return out;
  }
  const single = sel.length === 1 && sel[0].type !== "group" ? sel[0] : null;
  if (single) {
    const def = editor.registry.get(single.type);
    out.kind = "box";
    out.frame = worldCorners(single).map(S);
    out.element = single;
    if (single.type === "path" && !readOnly && !editor.isEffectivelyLocked(single)) {
      const pts = single.data.points;
      for (let i = 0; i < pts.length; i += 2) out.handles.push({ kind: "vertex", index: i / 2, p: S(toWorld(single, { x: pts[i], y: pts[i + 1] })) });
      const n = pts.length / 2;
      const segs = single.data.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = out.handles[i].p;
        const b = out.handles[(i + 1) % n].p;
        if (Math.hypot(b.x - a.x, b.y - a.y) > 30) out.handles.push({ kind: "segment", index: i, p: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } });
      }
    }
    if (readOnly || editor.isEffectivelyLocked(single)) return out;
    if (def?.resizable !== false) {
      const flat = single.w === 0 || single.h === 0;
      for (const [name, [hx, hy]] of Object.entries(HANDLES)) {
        if (flat && single.type === "path" && (hx === 0 || hy === 0)) continue;
        const local = { x: ((hx + 1) / 2) * single.w, y: ((hy + 1) / 2) * single.h };
        out.handles.push({ kind: "resize", handle: name, p: S(toWorld(single, local)), angle: single.rotation });
      }
    }
    if (def?.rotatable !== false) {
      out.rotatable = true;
      const top = S(toWorld(single, { x: single.w / 2, y: 0 }));
      const c = S(elementCenter(single));
      const dx = top.x - c.x;
      const dy = top.y - c.y;
      const len = Math.hypot(dx, dy) || 1;
      const flip = single.flipY ? -1 : 1;
      out.handles.push({ kind: "rotate", p: { x: top.x + (dx / len) * ROTATE_OFFSET * flip, y: top.y + (dy / len) * ROTATE_OFFSET * flip }, from: top });
    }
    return out;
  }
  const b = editor.selectionBounds(sel.map((e) => e.id));
  if (isEmpty(b)) return out;
  out.kind = "multi";
  const a = S({ x: b.minX, y: b.minY });
  const z = S({ x: b.maxX, y: b.maxY });
  out.frame = [a, { x: z.x, y: a.y }, z, { x: a.x, y: z.y }];
  if (readOnly || sel.every((el) => editor.isEffectivelyLocked(el))) return out;
  for (const [name, [hx, hy]] of Object.entries(HANDLES)) {
    out.handles.push({ kind: "resize", handle: name, p: { x: a.x + ((hx + 1) / 2) * (z.x - a.x), y: a.y + ((hy + 1) / 2) * (z.y - a.y) }, angle: 0 });
  }
  if (!sel.some((el) => el.type === "frame")) {
    out.rotatable = true;
    out.handles.push({ kind: "rotate", p: { x: (a.x + z.x) / 2, y: a.y - ROTATE_OFFSET }, from: { x: (a.x + z.x) / 2, y: a.y } });
  }
  return out;
}

function insideQuad(q, p) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (cross === 0) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Handle under a screen point, preferring small precise handles over large ones. */
export function handleAt(editor, screen, coarse = false) {
  const layout = handleLayout(editor);
  // A finger gets a 44 px target outside the selection; inside it the radius stays smaller so a
  // small shape can still be dragged by its middle.
  const r = coarse ? (layout.frame && insideQuad(layout.frame, screen) ? 16 : 22) : 9;
  let best = null;
  let bestD = Infinity;
  const priority = { endpoint: 0, vertex: 0, waypoint: 1, rotate: 2, resize: 3, midpoint: 4, segment: 4 };
  for (const h of layout.handles) {
    const d = Math.hypot(h.p.x - screen.x, h.p.y - screen.y);
    if (d > r) continue;
    const score = d + priority[h.kind] * 0.5;
    if (score < bestD) {
      bestD = score;
      best = h;
    }
  }
  if (best) return best;
  // Edges of a single box are resize targets along their whole length, not only at the handle.
  if (!best && layout.kind === "box" && layout.frame && layout.handles.some((h) => h.kind === "resize")) {
    const names = ["n", "e", "s", "w"];
    for (let i = 0; i < 4; i++) {
      const p = layout.frame[i];
      const q = layout.frame[(i + 1) % 4];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 24) continue;
      const t = ((screen.x - p.x) * (q.x - p.x) + (screen.y - p.y) * (q.y - p.y)) / (len * len);
      if (t < 0.15 || t > 0.85) continue;
      const px = p.x + (q.x - p.x) * t;
      const py = p.y + (q.y - p.y) * t;
      if (Math.hypot(screen.x - px, screen.y - py) <= (coarse ? 8 : 4)) {
        const handle = layout.handles.find((h) => h.kind === "resize" && h.handle === names[i]);
        if (handle) return handle;
      }
    }
  }
  return best;
}

/** CSS cursor for a resize handle, rotated with the element. */
export function resizeCursor(handle, angle) {
  const base = { n: 90, ne: 45, e: 0, se: 135, s: 90, sw: 45, w: 0, nw: 135 }[handle];
  const deg = ((base - (angle * 180) / Math.PI) % 180 + 180) % 180;
  const steps = ["ew-resize", "nesw-resize", "ns-resize", "nwse-resize"];
  return steps[Math.round(deg / 45) % 4];
}

export function drawOverlay(ctx, editor) {
  const t = editor.theme;
  const cam = editor.camera;
  const S = (p) => worldToScreen(cam, p);
  const st = editor.overlayState;

  for (const layer of editor.overlayLayers) layer(ctx, editor, { outline: (el, color, width) => strokeElementOutline(ctx, editor, el, color, width) });

  if (editor.hoverId && !editor.selection.includes(editor.hoverId) && !st.marquee) {
    const el = editor.shown(editor.hoverId);
    if (el) strokeElementOutline(ctx, editor, el, t.hover, 1);
  }

  for (const id of st.highlight ?? []) {
    const el = editor.shown(id);
    if (el) strokeElementOutline(ctx, editor, el, t.bindTarget, 2);
  }

  const layout = handleLayout(editor);
  const sel = editor.getSelectedElements();
  if (sel.length > 1 || layout.kind === "multi") {
    for (const el of sel) strokeElementOutline(ctx, editor, editor.shown(el.id), t.selection, 1, true);
  }
  if (layout.kind === "connector" && layout.path) {
    ctx.strokeStyle = t.selection;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    polyline(ctx, layout.path);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (layout.frame) {
    ctx.strokeStyle = t.selection;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(sel.length === 1 && sel[0].type === "group" ? [5, 4] : []);
    ctx.beginPath();
    layout.frame.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const h of layout.handles) {
    if (h.kind === "rotate") {
      ctx.strokeStyle = t.selection;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(h.from.x, h.from.y);
      ctx.lineTo(h.p.x, h.p.y);
      ctx.stroke();
      ctx.fillStyle = t.handleFill;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(h.p.x, h.p.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (h.kind === "resize") {
      ctx.save();
      ctx.translate(h.p.x, h.p.y);
      ctx.rotate(h.angle);
      ctx.fillStyle = t.handleFill;
      ctx.strokeStyle = t.selection;
      ctx.lineWidth = 1.5;
      ctx.fillRect(-HANDLE / 2, -HANDLE / 2, HANDLE, HANDLE);
      ctx.strokeRect(-HANDLE / 2, -HANDLE / 2, HANDLE, HANDLE);
      ctx.restore();
    } else if (h.kind === "endpoint") {
      ctx.fillStyle = h.bound ? t.selection : t.handleFill;
      ctx.strokeStyle = t.selection;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(h.p.x, h.p.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (h.kind === "waypoint" || h.kind === "vertex") {
      ctx.fillStyle = t.handleFill;
      ctx.strokeStyle = t.selection;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(h.p.x, h.p.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (h.kind === "midpoint" || h.kind === "segment") {
      ctx.fillStyle = t.selection;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(h.p.x, h.p.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  if (st.marquee) {
    const r = st.marquee;
    const a = S({ x: r.minX, y: r.minY });
    const b = S({ x: r.maxX, y: r.maxY });
    ctx.fillStyle = t.marquee;
    ctx.strokeStyle = t.selection;
    ctx.lineWidth = 1;
    ctx.setLineDash(st.marqueeContain ? [] : [4, 3]);
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.strokeRect(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5, Math.round(b.x - a.x), Math.round(b.y - a.y));
    ctx.setLineDash([]);
  }

  if (st.guides?.length) {
    ctx.strokeStyle = t.guide;
    ctx.lineWidth = 1;
    for (const g of st.guides) {
      const a = S(g.a);
      const b = S(g.b);
      ctx.beginPath();
      ctx.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5);
      ctx.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5);
      ctx.stroke();
    }
  }

  if (st.measure) {
    const m = st.measure;
    const p = S(m.at);
    ctx.font = '500 11px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    const w = ctx.measureText(m.text).width + 10;
    ctx.fillStyle = t.selection;
    ctx.beginPath();
    ctx.roundRect(p.x - w / 2, p.y + 10, w, 18, 4);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(m.text, p.x, p.y + 19);
  }

  if (st.bindTarget) {
    const el = editor.shown(st.bindTarget);
    if (el) {
      strokeElementOutline(ctx, editor, el, t.bindTarget, 2);
      for (const port of ANCHOR_PORTS) {
        const p = S(toWorld(el, { x: port.nx * el.w, y: port.ny * el.h }));
        const active = st.bindAnchor && st.bindAnchor.nx === port.nx && st.bindAnchor.ny === port.ny;
        ctx.fillStyle = active ? t.bindTarget : t.handleFill;
        ctx.strokeStyle = t.bindTarget;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, active ? 5 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  if (st.stroke?.length) {
    ctx.strokeStyle = st.strokeColor ?? t.selection;
    ctx.globalAlpha = st.strokeAlpha ?? 1;
    ctx.lineWidth = Math.max(1, (st.strokeWidth ?? 2) * cam.zoom);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    polyline(ctx, st.stroke.map(S));
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  if (st.eraser?.length) {
    ctx.strokeStyle = "rgba(120, 120, 120, 0.35)";
    ctx.lineWidth = 10;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    polyline(ctx, st.eraser.map(S));
    ctx.stroke();
  }

  if (st.linePoints?.length) {
    ctx.strokeStyle = t.selection;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    polyline(ctx, st.linePoints.map(S));
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of st.linePoints.map(S)) {
      ctx.fillStyle = t.handleFill;
      ctx.strokeStyle = t.selection;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

function polyline(ctx, pts) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
}

export function strokeElementOutline(ctx, editor, el, color, width, thin = false) {
  const S = (p) => worldToScreen(editor.camera, p);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(thin ? [3, 3] : []);
  if (el.type === "connector") {
    const route = editor.preview?.routes?.get(el.id) ?? editor.scene.route(el.id);
    if (route) {
      polyline(ctx, routePolyline(route).map(S));
      ctx.stroke();
    }
  } else if (el.type === "group") {
    const b = editor.scene.bounds(el.id);
    if (!isEmpty(b)) {
      const a = S({ x: b.minX, y: b.minY });
      const z = S({ x: b.maxX, y: b.maxY });
      ctx.strokeRect(a.x, a.y, z.x - a.x, z.y - a.y);
    }
  } else {
    const c = worldCorners(el).map(S);
    ctx.beginPath();
    c.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
