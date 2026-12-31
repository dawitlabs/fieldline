import { fromPoints } from "../engine/geometry/bounds.js";
import { apply, identity, multiply, rotation, scaling, translation } from "../engine/geometry/matrix.js";
import { cubicAt, quadAt, simplify } from "../engine/geometry/path.js";
import { LIMITS } from "../engine/state/schema.js";

/**
 * Restricted SVG import. The text is tokenized by this module (no DOM, no network, no script);
 * only a whitelist of static vector elements and presentation attributes is read. DTDs and entity
 * declarations are rejected outright. Everything else is reported in `dropped`.
 *
 * Supported: svg, g, rect, circle, ellipse, line, polyline, polygon, path (M L H V C S Q T A Z),
 * transform (matrix, translate, scale, rotate), fill, stroke, stroke-width, stroke-dasharray,
 * opacity, and the same keys inside a style attribute. Curves are flattened into polylines.
 */

const MAX_ELEMENTS = 5000;
const MAX_TEXT = 5 * 1024 * 1024;
const SHAPES = new Set(["rect", "circle", "ellipse", "line", "polyline", "polygon", "path"]);
const CONTAINERS = new Set(["svg", "g"]);
const IGNORED = new Set(["title", "desc", "metadata", "defs"]);
const ATTRS = new Set(["x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "x1", "y1", "x2", "y2", "points", "d", "transform", "fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "fill-opacity", "stroke-opacity", "viewBox", "style", "id", "class", "xmlns", "version", "fill-rule", "stroke-linecap", "stroke-linejoin", "preserveAspectRatio"]);

export class SvgImportError extends Error {}

/** Minimal XML tokenizer: yields {type:"open"|"close"|"self", name, attrs} and skips text/comments. */
function* tokenize(text) {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) return;
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) throw new SvgImportError("Unterminated comment");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      if (end < 0) throw new SvgImportError("Unterminated CDATA");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<!", lt)) throw new SvgImportError("SVG files with a DOCTYPE or entity declarations are not accepted");
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt);
      if (end < 0) throw new SvgImportError("Unterminated processing instruction");
      i = end + 2;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < n) {
      const c = text[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      j++;
    }
    if (j >= n) throw new SvgImportError("Unterminated tag");
    const raw = text.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith("/")) {
      yield { type: "close", name: raw.slice(1).trim().toLowerCase() };
      continue;
    }
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const m = /^([A-Za-z_][\w:.-]*)/.exec(body);
    if (!m) throw new SvgImportError("Malformed tag");
    const attrs = new Map();
    const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let a;
    const rest = body.slice(m[1].length);
    while ((a = re.exec(rest))) attrs.set(a[1].toLowerCase(), decodeEntities(a[3] ?? a[4] ?? ""));
    yield { type: selfClosing ? "self" : "open", name: m[1].toLowerCase(), attrs };
  }
}

function decodeEntities(s) {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (_, e) => {
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "amp") return "&";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e[1] === "x" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
  });
}

const num = (v, fallback = 0) => {
  const x = Number.parseFloat(v);
  return Number.isFinite(x) && Math.abs(x) <= LIMITS.coord ? x : fallback;
};

export function parseTransform(value) {
  let m = identity();
  if (!value) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t;
  while ((t = re.exec(value))) {
    const args = t[2].split(/[\s,]+/).filter(Boolean).map((x) => num(x));
    let next = null;
    if (t[1] === "matrix" && args.length === 6) next = args;
    else if (t[1] === "translate") next = translation(args[0] ?? 0, args[1] ?? 0);
    else if (t[1] === "scale") next = scaling(args[0] ?? 1, args[1] ?? args[0] ?? 1);
    else if (t[1] === "rotate") {
      const r = rotation(((args[0] ?? 0) * Math.PI) / 180);
      next = args.length === 3 ? multiply(multiply(translation(args[1], args[2]), r), translation(-args[1], -args[2])) : r;
    } else if (t[1] === "skewX") next = [1, 0, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
    else if (t[1] === "skewY") next = [1, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    if (next) m = multiply(m, next);
  }
  return m;
}

const COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const NAMED = { black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", gray: "#808080", grey: "#808080", orange: "#ffa500", yellow: "#ffff00", purple: "#800080", none: "transparent", transparent: "transparent" };

function color(v) {
  if (!v) return null;
  const s = v.trim().toLowerCase();
  if (NAMED[s]) return NAMED[s];
  if (COLOR.test(s)) return s.length === 4 ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}` : s;
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(s);
  if (rgb) return `#${[rgb[1], rgb[2], rgb[3]].map((x) => Math.min(255, Number(x)).toString(16).padStart(2, "0")).join("")}`;
  return null;
}

/** Tokenizes path data into absolute commands and flattens it into subpaths of points. */
export function flattenPathData(d) {
  const tokens = String(d).match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  if (tokens.length > 200_000) throw new SvgImportError("Path data is too long");
  const subpaths = [];
  let cur = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrl = null;
  let lastCmd = "";
  let i = 0;
  const next = () => num(tokens[i++]);
  const isNum = () => i < tokens.length && !/^[A-Za-z]$/.test(tokens[i]);
  const push = (p) => {
    if (!cur) {
      cur = { points: [{ x, y }], closed: false };
      subpaths.push(cur);
    }
    cur.points.push(p);
  };
  while (i < tokens.length) {
    let cmd = tokens[i];
    if (/^[A-Za-z]$/.test(cmd)) i++;
    else if (lastCmd) cmd = lastCmd === "M" ? "L" : lastCmd === "m" ? "l" : lastCmd;
    else throw new SvgImportError("Path data must start with a command");
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === "Z") {
      if (cur) cur.closed = true;
      x = sx;
      y = sy;
      cur = null;
      lastCmd = cmd;
      lastCtrl = null;
      continue;
    }
    do {
      if (C === "M") {
        x = (rel ? x : 0) + next();
        y = (rel ? y : 0) + next();
        sx = x;
        sy = y;
        cur = { points: [{ x, y }], closed: false };
        subpaths.push(cur);
        lastCtrl = null;
      } else if (C === "L") {
        x = (rel ? x : 0) + next();
        y = (rel ? y : 0) + next();
        push({ x, y });
        lastCtrl = null;
      } else if (C === "H") {
        x = (rel ? x : 0) + next();
        push({ x, y });
        lastCtrl = null;
      } else if (C === "V") {
        y = (rel ? y : 0) + next();
        push({ x, y });
        lastCtrl = null;
      } else if (C === "C" || C === "S") {
        const p0 = { x, y };
        let c1;
        if (C === "C") c1 = { x: (rel ? x : 0) + next(), y: (rel ? y : 0) + next() };
        else c1 = lastCtrl && "CcSs".includes(lastCmd) ? { x: 2 * x - lastCtrl.x, y: 2 * y - lastCtrl.y } : { x, y };
        const c2 = { x: (rel ? x : 0) + next(), y: (rel ? y : 0) + next() };
        x = (rel ? x : 0) + next();
        y = (rel ? y : 0) + next();
        for (let k = 1; k <= 16; k++) push(cubicAt(p0, c1, c2, { x, y }, k / 16));
        lastCtrl = c2;
      } else if (C === "Q" || C === "T") {
        const p0 = { x, y };
        let c;
        if (C === "Q") c = { x: (rel ? x : 0) + next(), y: (rel ? y : 0) + next() };
        else c = lastCtrl && "QqTt".includes(lastCmd) ? { x: 2 * x - lastCtrl.x, y: 2 * y - lastCtrl.y } : { x, y };
        x = (rel ? x : 0) + next();
        y = (rel ? y : 0) + next();
        for (let k = 1; k <= 12; k++) push(quadAt(p0, c, { x, y }, k / 12));
        lastCtrl = c;
      } else if (C === "A") {
        const rx = Math.abs(next());
        const ry = Math.abs(next());
        const phi = (next() * Math.PI) / 180;
        const large = next() !== 0;
        const sweep = next() !== 0;
        const x2 = (rel ? x : 0) + next();
        const y2 = (rel ? y : 0) + next();
        for (const p of arcPoints(x, y, rx, ry, phi, large, sweep, x2, y2)) push(p);
        x = x2;
        y = y2;
        lastCtrl = null;
      }
      lastCmd = cmd;
    } while (isNum());
  }
  return subpaths;
}

/** Endpoint-parameterized elliptical arc to points (SVG implementation notes F.6). */
function arcPoints(x1, y1, rx, ry, phi, large, sweep, x2, y2) {
  if (rx === 0 || ry === 0) return [{ x: x2, y: y2 }];
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const sign = large === sweep ? -1 : 1;
  const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = sign * Math.sqrt(Math.max(0, num2 / den));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dt > 0) dt -= Math.PI * 2;
  if (sweep && dt < 0) dt += Math.PI * 2;
  const steps = Math.max(4, Math.ceil((Math.abs(dt) / (Math.PI / 2)) * 8));
  const out = [];
  for (let k = 1; k <= steps; k++) {
    const t = t1 + (dt * k) / steps;
    out.push({ x: cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, y: cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos });
  }
  return out;
}

function styleOf(attrs, inherited) {
  const s = { ...inherited };
  const read = (k, v) => {
    if (k === "fill") s.fill = color(v) ?? s.fill;
    else if (k === "stroke") s.stroke = color(v) ?? s.stroke;
    else if (k === "stroke-width") s.strokeWidth = Math.max(0, Math.min(64, num(v, s.strokeWidth)));
    else if (k === "stroke-dasharray") s.dashed = v && v !== "none";
    else if (k === "opacity") s.opacity = Math.max(0, Math.min(1, num(v, 1))) * (inherited.opacity ?? 1);
  };
  for (const k of ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity"]) if (attrs.has(k)) read(k, attrs.get(k));
  if (attrs.has("style")) {
    for (const decl of attrs.get("style").split(";")) {
      const [k, v] = decl.split(":").map((x) => x?.trim());
      if (k && v !== undefined && !/url\s*\(|expression|@import/i.test(v)) read(k.toLowerCase(), v);
    }
  }
  return s;
}

/**
 * @returns {{shapes: Array<{type, props}>, dropped: string[], bounds}}
 */
export function parseSvg(text) {
  if (typeof text !== "string" || text.length > MAX_TEXT) throw new SvgImportError("The SVG is too large");
  const dropped = new Set();
  const shapes = [];
  const stack = [{ name: "#root", matrix: identity(), style: { fill: "#000000", stroke: "transparent", strokeWidth: 1, opacity: 1 }, skip: false }];
  let seenSvg = false;
  let count = 0;
  for (const tok of tokenize(text)) {
    if (tok.type === "close") {
      if (stack.length > 1 && stack[stack.length - 1].name === tok.name) stack.pop();
      continue;
    }
    if (++count > MAX_ELEMENTS) throw new SvgImportError(`More than ${MAX_ELEMENTS} elements`);
    const parent = stack[stack.length - 1];
    const name = tok.name.includes(":") ? tok.name.split(":").pop() : tok.name;
    for (const k of tok.attrs.keys()) {
      if (k.startsWith("on")) dropped.add(`event handler ${k}`);
      else if (k === "href" || k === "xlink:href") dropped.add("links and references");
      else if (!ATTRS.has(k) && !k.startsWith("xmlns") && !k.startsWith("data-") && !k.startsWith("aria-")) dropped.add(`attribute ${k}`);
    }
    if (name === "svg") seenSvg = true;
    const skip = parent.skip || IGNORED.has(name) || (!CONTAINERS.has(name) && !SHAPES.has(name));
    if (!CONTAINERS.has(name) && !SHAPES.has(name) && !IGNORED.has(name) && !parent.skip) dropped.add(`<${name}>`);
    const matrix = multiply(parent.matrix, parseTransform(tok.attrs.get("transform")));
    const style = styleOf(tok.attrs, parent.style);
    if (!skip && SHAPES.has(name)) {
      shapes.push(...convertShape(name, tok.attrs, matrix, style));
    }
    if (tok.type === "open") stack.push({ name: tok.name, matrix, style, skip });
  }
  if (!seenSvg) throw new SvgImportError("The file is not an SVG");
  const allPts = shapes.flatMap((s) => [{ x: s.props.x, y: s.props.y }, { x: s.props.x + s.props.w, y: s.props.y + s.props.h }]);
  return { shapes, dropped: [...dropped], bounds: allPts.length ? fromPoints(allPts) : { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
}

function convertShape(name, a, m, style) {
  let subpaths;
  const g = (k) => num(a.get(k));
  if (name === "rect") {
    const x = g("x");
    const y = g("y");
    const w = g("width");
    const h = g("height");
    if (w <= 0 || h <= 0) return [];
    subpaths = [{ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], closed: true }];
  } else if (name === "circle" || name === "ellipse") {
    const cx = g("cx");
    const cy = g("cy");
    const rx = name === "circle" ? g("r") : g("rx");
    const ry = name === "circle" ? g("r") : g("ry");
    if (rx <= 0 || ry <= 0) return [];
    const pts = [];
    for (let k = 0; k < 48; k++) pts.push({ x: cx + Math.cos((k / 48) * Math.PI * 2) * rx, y: cy + Math.sin((k / 48) * Math.PI * 2) * ry });
    subpaths = [{ points: pts, closed: true }];
  } else if (name === "line") subpaths = [{ points: [{ x: g("x1"), y: g("y1") }, { x: g("x2"), y: g("y2") }], closed: false }];
  else if (name === "polyline" || name === "polygon") {
    const nums = (a.get("points") ?? "").split(/[\s,]+/).filter(Boolean).map((x) => num(x));
    const pts = [];
    for (let k = 0; k + 1 < nums.length; k += 2) pts.push({ x: nums[k], y: nums[k + 1] });
    if (pts.length < 2) return [];
    subpaths = [{ points: pts, closed: name === "polygon" }];
  } else if (name === "path") {
    subpaths = flattenPathData(a.get("d") ?? "").filter((s) => s.points.length >= 2);
  }
  if (!subpaths?.length) return [];
  return subpaths.slice(0, 200).map((sp) => {
    let world = sp.points.map((p) => apply(m, p));
    if (world.length > LIMITS.pathPoints) world = simplify(world, 0.5).slice(0, LIMITS.pathPoints);
    const b = fromPoints(world);
    const points = [];
    for (const p of world) points.push(p.x - b.minX, p.y - b.minY);
    const filled = sp.closed && style.fill && style.fill !== "transparent";
    const stroked = style.stroke && style.stroke !== "transparent";
    return {
      type: "path",
      props: {
        x: b.minX,
        y: b.minY,
        w: b.maxX - b.minX,
        h: b.maxY - b.minY,
        style: {
          stroke: stroked ? style.stroke : filled ? style.fill : "#1f2328",
          fill: filled ? style.fill : "transparent",
          strokeWidth: stroked ? style.strokeWidth : filled ? 0 : 1,
          strokeStyle: style.dashed ? "dashed" : "solid",
          opacity: style.opacity ?? 1,
        },
        data: { points, closed: sp.closed && world.length >= 3, curved: false },
      },
    };
  });
}
