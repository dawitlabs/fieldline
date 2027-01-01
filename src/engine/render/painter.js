import { flatten, tracePath } from "../geometry/commands.js";
import { routeEndAngles } from "../graph/routing.js";
import { elementMatrix, localGeometry } from "../scene/geometry.js";
import { pointOnRoute } from "../scene/scene-index.js";
import { fontString } from "./text-layout.js";

/**
 * Canvas painter shared by the live renderer and PNG export. Elements paint in their local box
 * space; the caller sets the world-to-screen transform once per frame.
 *
 * env: { registry, scene, measurer, images, zoom, routes?: Map, background, previewGet? }
 */

export function dashFor(style) {
  const w = Math.max(style.strokeWidth, 1);
  if (style.strokeStyle === "dashed") return [w * 4, w * 3];
  if (style.strokeStyle === "dotted") return [0.01, w * 2.2];
  return [];
}

/** Deterministic 32-bit hash of an id, the seed for sketch jitter (stable across frames and export). */
export function seedOf(id) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

function prng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sketch treatment: each flattened subpath is redrawn with low-frequency seeded offsets. */
export function sketchSubpaths(commands, seed, amount) {
  const rand = prng(seed);
  return flatten(commands, 2).map((sp) => {
    const step = Math.max(1, Math.floor(sp.points.length / 24));
    const pts = [];
    for (let i = 0; i < sp.points.length; i += step) {
      const p = sp.points[i];
      pts.push({ x: p.x + (rand() - 0.5) * amount, y: p.y + (rand() - 0.5) * amount });
    }
    if (sp.closed && pts.length) pts.push({ x: pts[0].x + (rand() - 0.5) * amount * 0.5, y: pts[0].y + (rand() - 0.5) * amount * 0.5 });
    else if (sp.points.length) pts.push(sp.points[sp.points.length - 1]);
    return pts;
  });
}

function strokeSketch(ctx, commands, el) {
  const amount = Math.max(1.5, el.style.strokeWidth * 1.2);
  for (const pass of [0, 1]) {
    for (const pts of sketchSubpaths(commands, seedOf(el.id) + pass * 7919, amount)) {
      if (pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.stroke();
    }
  }
}

function hatchFill(ctx, commands, el) {
  ctx.save();
  ctx.beginPath();
  tracePath(ctx, commands);
  ctx.clip();
  ctx.strokeStyle = el.style.fill;
  ctx.lineWidth = Math.max(1, el.style.strokeWidth * 0.6);
  ctx.setLineDash([]);
  ctx.beginPath();
  const gap = 8 + el.style.strokeWidth * 2;
  const size = el.w + el.h;
  for (let d = -el.h; d < size; d += gap) {
    ctx.moveTo(d, 0);
    ctx.lineTo(d - el.h, el.h);
  }
  ctx.stroke();
  ctx.restore();
}

const pathCache = new WeakMap();

/**
 * Path2D for a command list, cached by the (immutable, itself cached) commands array, so a shape
 * that did not change is never re-traced. Falls back to tracing on contexts without Path2D.
 */
function pathOf(commands) {
  if (typeof Path2D === "undefined") return null;
  let p = pathCache.get(commands);
  if (!p) {
    p = new Path2D();
    tracePath(p, commands);
    pathCache.set(commands, p);
  }
  return p;
}

function fillCommands(ctx, commands) {
  const p = pathOf(commands);
  if (p) ctx.fill(p);
  else {
    ctx.beginPath();
    tracePath(ctx, commands);
    ctx.fill();
  }
}

function strokeCommands(ctx, commands) {
  const p = pathOf(commands);
  if (p) ctx.stroke(p);
  else {
    ctx.beginPath();
    tracePath(ctx, commands);
    ctx.stroke();
  }
}

/** Screen size (px) below which shapes draw as a plain block: details are invisible there anyway. */
export const LOD_BLOCK_PX = 6;

function applyStroke(ctx, style) {
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = style.strokeWidth;
  ctx.setLineDash(dashFor(style));
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
}

/** Paints one element. The caller has applied the camera; this applies the element transform. */
export function paintElement(ctx, el, env) {
  if (el.type === "connector") {
    paintConnector(ctx, el, env);
    return;
  }
  const def = env.registry.get(el.type);
  if (!def) return;
  ctx.save();
  ctx.globalAlpha *= el.style.opacity;
  const m = elementMatrix(el);
  ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
  if (def.paint) def.paint(ctx, el, env);
  else if (el.type === "freehand") paintFreehand(ctx, el, env);
  else if (el.type === "image") paintImage(ctx, el, env);
  else paintGeometry(ctx, el, env, def);
  ctx.restore();
}

function paintGeometry(ctx, el, env, def) {
  const g = localGeometry(el, env.registry);
  if (!g) return;
  if (env.zoom * Math.max(el.w, el.h) < LOD_BLOCK_PX && !env.exporting) {
    ctx.fillStyle = el.style.fill !== "transparent" ? el.style.fill : el.style.stroke;
    ctx.globalAlpha *= el.style.fill !== "transparent" ? 1 : 0.5;
    ctx.fillRect(0, 0, Math.max(el.w, 1 / env.zoom), Math.max(el.h, 1 / env.zoom));
    return;
  }
  if (g.fill && el.style.fill !== "transparent") {
    if (el.style.fillStyle === "hatch") hatchFill(ctx, g.fill, el);
    else {
      ctx.fillStyle = el.style.fill;
      fillCommands(ctx, g.fill);
    }
  }
  if (el.style.strokeWidth > 0 && el.style.stroke !== "transparent") {
    applyStroke(ctx, el.style);
    if (g.stroke) {
      if (el.style.sketch) strokeSketch(ctx, g.stroke, el);
      else strokeCommands(ctx, g.stroke);
    }
    for (const x of g.extra ?? []) {
      if (x.fill) {
        ctx.fillStyle = el.style.stroke;
        fillCommands(ctx, x.commands);
      }
      if (x.stroke) {
        ctx.setLineDash(x.dash ? [6, 5] : dashFor(el.style));
        strokeCommands(ctx, x.commands);
      }
    }
  }
  if (g.frame) paintFrameTitle(ctx, el, env);
  if (g.text) paintLabel(ctx, el, g.text, env, def);
}

function paintFrameTitle(ctx, el, env) {
  const size = 12 / env.zoom;
  if (size > 400) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = fontString({ ...el.style, fontWeight: 500, fontFamily: "sans", fontStyle: "normal" }, size);
  ctx.fillStyle = env.frameTitleColor ?? "#5c6370";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  const name = el.name || "Frame";
  ctx.fillText(name.length > 80 ? `${name.slice(0, 79)}…` : name, 0, -4 / env.zoom);
  ctx.restore();
}

/** Draws wrapped text inside box (local coordinates), honoring alignment and flips. */
export function paintLabel(ctx, el, box, env, def) {
  const tech = def?.graphNode && el.meta.tech && env.zoom * el.style.fontSize >= 9 ? el.meta.tech : "";
  if (!el.text && !tech) return;
  if (env.editingId === el.id) return;
  const style = el.style;
  const screenSize = style.fontSize * env.zoom;
  ctx.save();
  if (el.flipX || el.flipY) {
    ctx.translate(el.flipX ? el.w : 0, el.flipY ? el.h : 0);
    ctx.scale(el.flipX ? -1 : 1, el.flipY ? -1 : 1);
    box = { ...box, x: el.flipX ? el.w - box.x - box.w : box.x, y: el.flipY ? el.h - box.y - box.h : box.y };
  }
  ctx.setLineDash([]);
  const wrapWidth = el.type === "text" && el.data.autoWidth ? Infinity : Math.max(box.w, 1);
  const layout = el.text ? env.measurer.layout(el.text, style, wrapWidth) : { lines: [], height: 0, lineHeight: style.fontSize * style.lineHeight };
  const techSize = style.fontSize * 0.72;
  const techH = tech ? techSize * 1.4 : 0;
  const total = layout.height + techH;
  let y = box.y;
  if (style.verticalAlign === "middle") y = box.y + (box.h - total) / 2;
  else if (style.verticalAlign === "bottom") y = box.y + box.h - total;
  const xFor = (w) => (style.textAlign === "left" ? box.x : style.textAlign === "right" ? box.x + box.w - w : box.x + (box.w - w) / 2);
  if (screenSize < 3.5) {
    // Level of detail: unreadable text becomes faint bars, which is cheaper and less noisy.
    ctx.fillStyle = style.textColor;
    ctx.globalAlpha *= 0.25;
    for (const line of layout.lines) {
      ctx.fillRect(xFor(line.width), y + layout.lineHeight * 0.3, line.width, layout.lineHeight * 0.4);
      y += layout.lineHeight;
    }
    ctx.restore();
    return;
  }
  ctx.font = fontString(style);
  ctx.fillStyle = style.textColor;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (const line of layout.lines) {
    ctx.fillText(line.text, xFor(line.width), y + layout.lineHeight / 2);
    y += layout.lineHeight;
  }
  if (tech) {
    const techStyle = { ...style, fontSize: techSize, fontWeight: 400, fontFamily: "mono" };
    ctx.font = fontString(techStyle);
    ctx.globalAlpha *= 0.7;
    const w = env.measurer.width(tech, ctx.font);
    ctx.fillText(tech, xFor(Math.min(w, box.w)), y + techH / 2, box.w);
  }
  ctx.restore();
}

/** Variable-width outline from pressure samples, filled as one polygon. */
export function freehandOutline(points, size) {
  const n = points.length / 3;
  if (n === 0) return [];
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const pressure = points[i * 3 + 2];
    const px = points[Math.max(0, i - 1) * 3];
    const py = points[Math.max(0, i - 1) * 3 + 1];
    const nx = points[Math.min(n - 1, i + 1) * 3];
    const ny = points[Math.min(n - 1, i + 1) * 3 + 1];
    let dx = nx - px;
    let dy = ny - py;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const taper = Math.min(1, (i + 1) / 4, (n - i) / 4);
    const r = (size / 2) * (0.45 + pressure * 0.75) * (0.6 + 0.4 * taper);
    left.push({ x: x - dy * r, y: y + dx * r });
    right.push({ x: x + dy * r, y: y - dx * r });
  }
  return [...left, ...right.reverse()];
}

const freehandCache = new WeakMap();

function paintFreehand(ctx, el, env) {
  const pts = el.data.points;
  const size = el.style.strokeWidth;
  if (env && env.zoom * Math.max(el.w, el.h) < LOD_BLOCK_PX && !env.exporting) {
    ctx.fillStyle = el.style.stroke;
    ctx.globalAlpha *= 0.5;
    ctx.fillRect(0, 0, Math.max(el.w, 1 / env.zoom), Math.max(el.h, 1 / env.zoom));
    return;
  }
  ctx.fillStyle = el.style.stroke;
  ctx.strokeStyle = el.style.stroke;
  if (el.data.highlighter) {
    ctx.globalAlpha *= 0.35;
    ctx.lineWidth = size * 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 3; i < pts.length; i += 3) ctx.lineTo(pts[i], pts[i + 1]);
    if (pts.length === 3) ctx.lineTo(pts[0] + 0.01, pts[1]);
    ctx.stroke();
    return;
  }
  if (pts.length <= 6) {
    ctx.beginPath();
    ctx.arc(pts[0], pts[1], size * 0.6, 0, Math.PI * 2);
    ctx.fill();
    if (pts.length === 6) {
      ctx.lineWidth = size;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      ctx.lineTo(pts[3], pts[4]);
      ctx.stroke();
    }
    return;
  }
  let path = freehandCache.get(el);
  if (!path) {
    const outline = freehandOutline(pts, size);
    path = typeof Path2D !== "undefined" ? new Path2D() : null;
    const target = path ?? ctx;
    if (!path) ctx.beginPath();
    target.moveTo(outline[0].x, outline[0].y);
    for (let i = 1; i < outline.length - 1; i++) {
      const mx = (outline[i].x + outline[i + 1].x) / 2;
      const my = (outline[i].y + outline[i + 1].y) / 2;
      target.quadraticCurveTo(outline[i].x, outline[i].y, mx, my);
    }
    target.closePath();
    if (!path) {
      ctx.fill();
      return;
    }
    freehandCache.set(el, path);
  }
  ctx.fill(path);
}

function paintImage(ctx, el, env) {
  const img = env.images?.get(el.data.assetId);
  const r = el.style.radius;
  ctx.save();
  if (r > 0) {
    ctx.beginPath();
    ctx.roundRect(0, 0, el.w, el.h, r);
    ctx.clip();
  }
  if (img?.status === "ready") {
    const c = el.data.crop;
    const sw = img.width * c.w;
    const sh = img.height * c.h;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.source, img.width * c.x, img.height * c.y, Math.max(sw, 1e-3), Math.max(sh, 1e-3), 0, 0, el.w, el.h);
  } else {
    const failed = img?.status === "error" || img?.status === "missing";
    ctx.fillStyle = failed ? "#fdecea" : "#f1f3f5";
    ctx.fillRect(0, 0, el.w, el.h);
    ctx.strokeStyle = failed ? "#c92a2a" : "#adb5bd";
    ctx.lineWidth = 1 / env.zoom;
    ctx.setLineDash([4 / env.zoom, 4 / env.zoom]);
    ctx.strokeRect(0, 0, el.w, el.h);
    if (failed && env.zoom * 12 > 6) {
      ctx.setLineDash([]);
      ctx.fillStyle = "#c92a2a";
      ctx.font = fontString({ fontStyle: "normal", fontWeight: 500, fontFamily: "sans" }, 12 / env.zoom);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(img.status === "missing" ? "Image file is missing" : "Image could not be decoded", el.w / 2, el.h / 2);
    }
  }
  ctx.restore();
  if (el.style.strokeWidth > 0) {
    applyStroke(ctx, el.style);
    ctx.beginPath();
    if (r > 0) ctx.roundRect(0, 0, el.w, el.h, r);
    else ctx.rect(0, 0, el.w, el.h);
    ctx.stroke();
  }
}

export function arrowSize(style) {
  return 8 + style.strokeWidth * 2.5;
}

/** Arrowhead shape in world space at point p pointing along angle. */
export function arrowheadCommands(kind, p, angle, size) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const pt = (bx, by) => ({ x: p.x + bx * c - by * s, y: p.y + bx * s + by * c });
  switch (kind) {
    case "arrow": {
      const a = pt(-size, -size * 0.55);
      const b = pt(-size, size * 0.55);
      return { commands: [["M", a.x, a.y], ["L", p.x, p.y], ["L", b.x, b.y]], fill: false };
    }
    case "triangle": {
      const a = pt(-size, -size * 0.5);
      const b = pt(-size, size * 0.5);
      return { commands: [["M", p.x, p.y], ["L", a.x, a.y], ["L", b.x, b.y], ["Z"]], fill: true };
    }
    case "diamond": {
      const a = pt(-size * 0.5, -size * 0.4);
      const b = pt(-size, 0);
      const d = pt(-size * 0.5, size * 0.4);
      return { commands: [["M", p.x, p.y], ["L", a.x, a.y], ["L", b.x, b.y], ["L", d.x, d.y], ["Z"]], fill: true };
    }
    case "dot": {
      const cc = pt(-size * 0.35, 0);
      return { commands: [["E", cc.x, cc.y, size * 0.35, size * 0.35]], fill: true };
    }
    case "bar": {
      const a = pt(0, -size * 0.6);
      const b = pt(0, size * 0.6);
      return { commands: [["M", a.x, a.y], ["L", b.x, b.y]], fill: false };
    }
    default:
      return null;
  }
}

/** How far the line should stop short of the tip so filled heads are not overdrawn by the line. */
export function arrowInset(kind, size) {
  return kind === "triangle" || kind === "diamond" ? size * 0.85 : kind === "dot" ? size * 0.35 : 0;
}

export function trimPolyline(points, startTrim, endTrim) {
  const pts = points.map((p) => ({ ...p }));
  const trim = (from, to, amount) => {
    if (amount <= 0 || pts.length < 2) return;
    const a = pts[from];
    const b = pts[to];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-6) return;
    const k = Math.min(amount, len * 0.9) / len;
    pts[from] = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  };
  trim(0, 1, startTrim);
  trim(pts.length - 1, pts.length - 2, endTrim);
  return pts;
}

export function connectorRoute(el, env) {
  return env.routes?.get(el.id) ?? env.scene.route(el.id);
}

const boxNear = (minX, minY, maxX, maxY, rects) => {
  for (const r of rects) if (minX <= r.maxX && maxX >= r.minX && minY <= r.maxY && maxY >= r.minY) return true;
  return false;
};

function polylineNear(pts, pad, rects) {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (boxNear(Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad, rects)) return true;
  }
  return false;
}

export function paintConnector(ctx, el, env) {
  const route = connectorRoute(el, env);
  if (!route) return;
  const style = el.style;
  if (env.zoom < 0.12 && !env.exporting) {
    ctx.save();
    ctx.globalAlpha *= style.opacity * 0.6;
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = 1 / env.zoom;
    ctx.beginPath();
    route.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.restore();
    return;
  }
  // env.cull lists the world rectangles being painted. Long connectors that only cross them skip
  // their off-screen segments, heads and labels: stroke rasterization dominates large boards.
  const cull = env.exporting ? null : (env.cull ?? null);
  const pad = style.strokeWidth + 2 / env.zoom;
  // Dash phase and sketch jitter depend on the whole path, so those always draw in full.
  const segmentCull = cull && !route.curve && !style.sketch && style.strokeStyle !== "dashed" && style.strokeStyle !== "dotted";
  const size = arrowSize(style);
  const reach = size + pad;
  const headNear = (p) => boxNear(p.x - reach, p.y - reach, p.x + reach, p.y + reach, cull);
  if (segmentCull && !el.text && !headNear(route.start) && !headNear(route.end) && !polylineNear(route.points, pad, cull)) return;
  const angles = routeEndAngles(route);
  ctx.save();
  ctx.globalAlpha *= style.opacity;
  applyStroke(ctx, style);
  ctx.beginPath();
  if (route.curve) {
    ctx.moveTo(route.start.x, route.start.y);
    for (const seg of route.curve) ctx.bezierCurveTo(seg.c1.x, seg.c1.y, seg.c2.x, seg.c2.y, seg.to.x, seg.to.y);
  } else {
    const pts = trimPolyline(route.points, arrowInset(el.data.arrowStart, size), arrowInset(el.data.arrowEnd, size));
    const n = pts.length;
    const near = (i) =>
      !segmentCull ||
      boxNear(Math.min(pts[i - 1].x, pts[i].x) - pad, Math.min(pts[i - 1].y, pts[i].y) - pad, Math.max(pts[i - 1].x, pts[i].x) + pad, Math.max(pts[i - 1].y, pts[i].y) + pad, cull);
    // A skipped segment's end points lie outside the painted area, so breaking the path there
    // (a square corner instead of an arc) is never visible.
    let open = false;
    let nextNear = n > 1 && near(1);
    for (let i = 1; i < n; i++) {
      const thisNear = nextNear;
      nextNear = i + 1 < n && near(i + 1);
      if (!thisNear) {
        open = false;
        continue;
      }
      if (!open) {
        ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
        open = true;
      }
      if (i < n - 1 && nextNear) {
        // Corner radius never exceeds half of either adjacent segment, so short jogs stay crisp.
        const a = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        const b = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        ctx.arcTo(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, Math.min(12, size, a / 2, b / 2));
      } else ctx.lineTo(pts[i].x, pts[i].y);
    }
  }
  if (style.sketch && !route.curve) {
    ctx.save();
    ctx.globalAlpha *= 0.5;
    ctx.stroke();
    ctx.restore();
    const cmds = route.points.map((p, i) => [i ? "L" : "M", p.x, p.y]);
    strokeSketch(ctx, cmds, el);
  } else ctx.stroke();
  ctx.setLineDash([]);
  for (const [kind, p, angle] of [
    [el.data.arrowEnd, route.end, angles.end],
    [el.data.arrowStart, route.start, angles.start],
  ]) {
    if (cull && !headNear(p)) continue;
    const head = arrowheadCommands(kind, p, angle, size);
    if (!head) continue;
    ctx.beginPath();
    tracePath(ctx, head.commands);
    if (head.fill) {
      ctx.fillStyle = style.stroke;
      ctx.fill();
    } else ctx.stroke();
  }
  if (el.text && env.editingId !== el.id) paintConnectorLabel(ctx, el, route, env, cull);
  ctx.restore();
}

export function connectorLabelBox(el, route, measurer) {
  const p = pointOnRoute(route, el.data.labelPos);
  const layout = measurer.layout(el.text, el.style, 320);
  const w = layout.width + 12;
  const h = layout.height + 6;
  return { x: p.x - w / 2, y: p.y - h / 2, w, h, layout, center: p };
}

function paintConnectorLabel(ctx, el, route, env, cull) {
  if (el.style.fontSize * env.zoom < 3.5) return;
  const box = connectorLabelBox(el, route, env.measurer);
  if (cull && !boxNear(box.x, box.y, box.x + box.w, box.y + box.h, cull)) return;
  ctx.fillStyle = env.background ?? "#ffffff";
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, 4);
  ctx.fill();
  ctx.font = fontString(el.style);
  ctx.fillStyle = el.style.textColor;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  let y = box.y + 3 + box.layout.lineHeight / 2;
  for (const line of box.layout.lines) {
    ctx.fillText(line.text, box.center.x, y);
    y += box.layout.lineHeight;
  }
}

