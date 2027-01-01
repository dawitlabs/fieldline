import { isEmpty } from "../engine/geometry/bounds.js";
import { toSvgPathData } from "../engine/geometry/commands.js";
import { routeEndAngles } from "../engine/graph/routing.js";
import { arrowheadCommands, arrowInset, arrowSize, connectorLabelBox, dashFor, freehandOutline, seedOf, sketchSubpaths, trimPolyline } from "../engine/render/painter.js";
import { FONT_STACKS } from "../engine/render/text-layout.js";
import { elementMatrix, localGeometry } from "../engine/scene/geometry.js";
import { resolveScope } from "./scope.js";

const XML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
/** Escapes text and attribute values; also strips characters XML 1.0 does not allow. */
export function escapeXml(value) {
  return String(value)
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

const n = (v) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};

const SAFE_COLOR = /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|transparent)$/;
const color = (c) => (SAFE_COLOR.test(c) ? (c === "transparent" ? "none" : c.slice(0, 7)) : "none");
const alpha = (c) => (/^#[0-9a-fA-F]{8}$/.test(c) ? parseInt(c.slice(7, 9), 16) / 255 : 1);

function strokeAttrs(style) {
  if (!(style.strokeWidth > 0) || style.stroke === "transparent") return 'stroke="none"';
  const dash = dashFor(style);
  const a = alpha(style.stroke);
  return `stroke="${color(style.stroke)}"${a < 1 ? ` stroke-opacity="${n(a)}"` : ""} stroke-width="${n(style.strokeWidth)}" stroke-linejoin="round" stroke-linecap="round"${dash.length ? ` stroke-dasharray="${dash.map(n).join(" ")}"` : ""}`;
}

function fillAttrs(fill) {
  const a = alpha(fill);
  return `fill="${color(fill)}"${a < 1 ? ` fill-opacity="${n(a)}"` : ""}`;
}

function textBlock(el, box, measurer, style = el.style, align = style.textAlign, autoWidth = false) {
  if (!el.text) return "";
  const layout = measurer.layout(el.text, style, autoWidth ? Infinity : Math.max(box.w, 1));
  let y = box.y;
  if (style.verticalAlign === "middle") y = box.y + (box.h - layout.height) / 2;
  else if (style.verticalAlign === "bottom") y = box.y + box.h - layout.height;
  const anchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
  const x = align === "left" ? box.x : align === "right" ? box.x + box.w : box.x + box.w / 2;
  const fontFamily = escapeXml(FONT_STACKS[style.fontFamily] ?? FONT_STACKS.sans);
  const lines = layout.lines
    .map((line, i) => `<tspan x="${n(x)}" y="${n(y + layout.lineHeight * (i + 0.5))}">${escapeXml(line.text) || " "}</tspan>`)
    .join("");
  return `<text font-family="${fontFamily}" font-size="${n(style.fontSize)}" font-weight="${style.fontWeight}"${style.fontStyle === "italic" ? ' font-style="italic"' : ""} fill="${color(style.textColor)}" text-anchor="${anchor}" dominant-baseline="central" xml:space="preserve">${lines}</text>`;
}

function shapeSvg(el, env) {
  const g = localGeometry(el, env.registry);
  if (!g) return "";
  const parts = [];
  if (g.fill && el.style.fill !== "transparent") {
    if (el.style.fillStyle === "hatch") {
      const pid = `hatch-${el.id}`;
      env.defs.push(
        `<pattern id="${pid}" patternUnits="userSpaceOnUse" width="${n(8 + el.style.strokeWidth * 2)}" height="${n(8 + el.style.strokeWidth * 2)}" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${n(8 + el.style.strokeWidth * 2)}" stroke="${color(el.style.fill)}" stroke-width="${n(Math.max(1, el.style.strokeWidth * 0.6))}"/></pattern>`,
      );
      parts.push(`<path d="${toSvgPathData(g.fill)}" fill="url(#${pid})" stroke="none"/>`);
    } else parts.push(`<path d="${toSvgPathData(g.fill)}" ${fillAttrs(el.style.fill)} stroke="none"/>`);
  }
  if (g.stroke && el.style.strokeWidth > 0) {
    if (el.style.sketch) {
      for (const pass of [0, 1]) {
        for (const pts of sketchSubpaths(g.stroke, seedOf(el.id) + pass * 7919, Math.max(1.5, el.style.strokeWidth * 1.2))) {
          if (pts.length > 1) parts.push(`<path d="M${pts.map((p) => `${n(p.x)} ${n(p.y)}`).join("L")}" fill="none" ${strokeAttrs(el.style)}/>`);
        }
      }
    } else parts.push(`<path d="${toSvgPathData(g.stroke)}" fill="none" ${strokeAttrs(el.style)}/>`);
  }
  for (const x of g.extra ?? []) {
    if (x.fill) parts.push(`<path d="${toSvgPathData(x.commands)}" fill="${color(el.style.stroke)}" stroke="none"/>`);
    if (x.stroke && el.style.strokeWidth > 0) parts.push(`<path d="${toSvgPathData(x.commands)}" fill="none" ${strokeAttrs(x.dash ? { ...el.style, strokeStyle: "dashed" } : el.style)}/>`);
  }
  if (g.frame) {
    parts.push(`<text x="0" y="-6" font-family="${escapeXml(FONT_STACKS.sans)}" font-size="12" font-weight="500" fill="#5c6370">${escapeXml(el.name || "Frame")}</text>`);
  }
  if (g.text && el.text) {
    let box = g.text;
    let flip = "";
    if (el.flipX || el.flipY) {
      flip = ` transform="translate(${el.flipX ? n(el.w) : 0} ${el.flipY ? n(el.h) : 0}) scale(${el.flipX ? -1 : 1} ${el.flipY ? -1 : 1})"`;
      box = { ...box, x: el.flipX ? el.w - box.x - box.w : box.x, y: el.flipY ? el.h - box.y - box.h : box.y };
    }
    const t = textBlock(el, box, env.measurer, el.style, el.style.textAlign, el.type === "text" && el.data.autoWidth);
    parts.push(flip ? `<g${flip}>${t}</g>` : t);
  }
  return parts.join("");
}

function freehandSvg(el) {
  const pts = el.data.points;
  if (el.data.highlighter) {
    const d = [];
    for (let i = 0; i < pts.length; i += 3) d.push(`${i ? "L" : "M"}${n(pts[i])} ${n(pts[i + 1])}`);
    return `<path d="${d.join("")}" fill="none" stroke="${color(el.style.stroke)}" stroke-opacity="0.35" stroke-width="${n(el.style.strokeWidth * 4)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (pts.length <= 6) return `<circle cx="${n(pts[0])}" cy="${n(pts[1])}" r="${n(el.style.strokeWidth * 0.6)}" fill="${color(el.style.stroke)}"/>`;
  const o = freehandOutline(pts, el.style.strokeWidth);
  let d = `M${n(o[0].x)} ${n(o[0].y)}`;
  for (let i = 1; i < o.length - 1; i++) d += `Q${n(o[i].x)} ${n(o[i].y)} ${n((o[i].x + o[i + 1].x) / 2)} ${n((o[i].y + o[i + 1].y) / 2)}`;
  return `<path d="${d}Z" fill="${color(el.style.stroke)}"/>`;
}

function connectorSvg(el, env) {
  const route = env.scene.route(el.id);
  if (!route) return "";
  const style = el.style;
  const size = arrowSize(style);
  let d;
  if (route.curve) {
    d = `M${n(route.start.x)} ${n(route.start.y)}${route.curve.map((s) => `C${n(s.c1.x)} ${n(s.c1.y)} ${n(s.c2.x)} ${n(s.c2.y)} ${n(s.to.x)} ${n(s.to.y)}`).join("")}`;
  } else {
    const pts = trimPolyline(route.points, arrowInset(el.data.arrowStart, size), arrowInset(el.data.arrowEnd, size));
    d = `M${pts.map((p) => `${n(p.x)} ${n(p.y)}`).join("L")}`;
  }
  const parts = [`<path d="${d}" fill="none" ${strokeAttrs(style)}/>`];
  const angles = routeEndAngles(route);
  for (const [kind, p, a] of [
    [el.data.arrowEnd, route.end, angles.end],
    [el.data.arrowStart, route.start, angles.start],
  ]) {
    const head = arrowheadCommands(kind, p, a, size);
    if (!head) continue;
    parts.push(head.fill ? `<path d="${toSvgPathData(head.commands)}" fill="${color(style.stroke)}"/>` : `<path d="${toSvgPathData(head.commands)}" fill="none" ${strokeAttrs({ ...style, strokeStyle: "solid" })}/>`);
  }
  if (el.text) {
    const box = connectorLabelBox(el, route, env.measurer);
    parts.push(`<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" rx="4" fill="${color(env.background)}"/>`);
    parts.push(textBlock(el, { x: box.x, y: box.y + 3, w: box.w, h: box.h - 6 }, env.measurer, { ...style, verticalAlign: "middle" }, "center"));
  }
  const op = style.opacity < 1 ? ` opacity="${n(style.opacity)}"` : "";
  return `<g${op}>${parts.join("")}</g>`;
}

async function imageSvg(el, env) {
  const rec = env.assets.get(el.data.assetId);
  const c = el.data.crop;
  let href = null;
  if (env.embedImages && env.getBlob) {
    const blob = await env.getBlob(el.data.assetId);
    if (blob && /^image\/(png|jpeg|webp|gif)$/.test(blob.type)) href = await blobToDataUrl(blob);
  }
  if (!href || !rec) {
    return `<rect width="${n(el.w)}" height="${n(el.h)}" fill="#f1f3f5" stroke="#adb5bd" stroke-dasharray="4 4"/>`;
  }
  const iw = el.w / c.w;
  const ih = el.h / c.h;
  const clipId = `clip-img-${el.id}`;
  env.defs.push(`<clipPath id="${clipId}"><rect width="${n(el.w)}" height="${n(el.h)}" rx="${n(el.style.radius)}"/></clipPath>`);
  return `<g clip-path="url(#${clipId})"><image href="${escapeXml(href)}" x="${n(-c.x * iw)}" y="${n(-c.y * ih)}" width="${n(iw)}" height="${n(ih)}" preserveAspectRatio="none"/></g>${el.style.strokeWidth > 0 ? `<rect width="${n(el.w)}" height="${n(el.h)}" rx="${n(el.style.radius)}" fill="none" ${strokeAttrs(el.style)}/>` : ""}`;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function elementSvg(el, env) {
  if (el.type === "connector") return connectorSvg(el, env);
  if (el.type === "group") return "";
  const m = elementMatrix(el);
  const body = el.type === "freehand" ? freehandSvg(el) : el.type === "image" ? await imageSvg(el, env) : shapeSvg(el, env);
  if (!body) return "";
  const op = el.style.opacity < 1 ? ` opacity="${n(el.style.opacity)}"` : "";
  return `<g transform="matrix(${m.map(n).join(" ")})"${op} data-id="${escapeXml(el.id)}">${body}</g>`;
}

/**
 * Exports static SVG markup: no scripts, event handlers, external references or foreignObject.
 * Text is escaped; only validated colors reach attributes. Images are embedded as data URLs when
 * embedImages is true, otherwise drawn as placeholders.
 * @returns {Promise<string>}
 */
export async function exportSvg(editor, { scope = "all", padding = 32, background = true, embedImages = true, getBlob = null } = {}) {
  const { ids, bounds } = resolveScope(editor, scope);
  if (!ids.size || isEmpty(bounds)) throw new Error("There is nothing to export in this scope.");
  const store = editor.store;
  const env = {
    registry: editor.registry,
    scene: editor.scene,
    measurer: editor.measurer,
    assets: store.assets,
    background: store.meta.background,
    defs: [],
    embedImages,
    getBlob: getBlob ?? ((id) => editor.assetSource.get(id)),
  };
  const emit = async (parentId) => {
    const kids = [...store.childrenOf(parentId)].map((id) => store.get(id)).filter((el) => el && ids.has(el.id) || (el && [...descendantIds(store, el.id)].some((d) => ids.has(d))));
    kids.sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
    let out = "";
    for (const el of kids) {
      if (ids.has(el.id)) out += await elementSvg(el, env);
      if (store.childrenOf(el.id).size) {
        const inner = await emit(el.id);
        if (!inner) continue;
        if (el.type === "frame" && el.data.clip) {
          const cid = `clip-frame-${el.id}`;
          env.defs.push(`<clipPath id="${cid}"><rect x="${n(el.x)}" y="${n(el.y)}" width="${n(el.w)}" height="${n(el.h)}"/></clipPath>`);
          out += `<g clip-path="url(#${cid})">${inner}</g>`;
        } else out += `<g data-group="${escapeXml(el.id)}">${inner}</g>`;
      }
    }
    return out;
  };
  const content = await emit(null);
  const x = bounds.minX - padding;
  const y = bounds.minY - padding;
  const w = bounds.maxX - bounds.minX + padding * 2;
  const h = bounds.maxY - bounds.minY + padding * 2;
  const title = escapeXml(store.meta.title);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(x)} ${n(y)} ${n(w)} ${n(h)}" width="${n(w)}" height="${n(h)}" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    env.defs.length ? `<defs>${env.defs.join("")}</defs>` : "",
    background ? `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${color(store.meta.background)}"/>` : "",
    content,
    "</svg>",
  ].join("");
}

function* descendantIds(store, id) {
  for (const c of store.childrenOf(id)) {
    yield c;
    yield* descendantIds(store, c);
  }
}
