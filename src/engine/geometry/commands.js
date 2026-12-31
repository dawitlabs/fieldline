import { cubicAt, quadAt } from "./path.js";

/**
 * Shape outlines are described once as path command lists in an element's local box space and
 * consumed by the canvas painter, the SVG exporter and hit testing, so screen, export and picking
 * cannot drift apart.
 *
 * Commands: ["M",x,y] ["L",x,y] ["C",x1,y1,x2,y2,x,y] ["Q",x1,y1,x,y] ["Z"] ["E",cx,cy,rx,ry]
 * "E" is a closed full ellipse subpath.
 * @typedef {Array<Array<string|number>>} Commands
 */

export function rectCommands(x, y, w, h, r = 0) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rr <= 0) return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
  const k = rr * 0.5523;
  return [
    ["M", x + rr, y],
    ["L", x + w - rr, y],
    ["C", x + w - rr + k, y, x + w, y + rr - k, x + w, y + rr],
    ["L", x + w, y + h - rr],
    ["C", x + w, y + h - rr + k, x + w - rr + k, y + h, x + w - rr, y + h],
    ["L", x + rr, y + h],
    ["C", x + rr - k, y + h, x, y + h - rr + k, x, y + h - rr],
    ["L", x, y + rr],
    ["C", x, y + rr - k, x + rr - k, y, x + rr, y],
    ["Z"],
  ];
}

export function polygonCommands(points, closed = true) {
  if (points.length === 0) return [];
  const out = [["M", points[0].x, points[0].y]];
  for (let i = 1; i < points.length; i++) out.push(["L", points[i].x, points[i].y]);
  if (closed) out.push(["Z"]);
  return out;
}

export const ellipseCommands = (cx, cy, rx, ry) => [["E", cx, cy, Math.max(rx, 0), Math.max(ry, 0)]];

/**
 * Flattens commands into subpaths of points.
 * @returns {Array<{points: Array<{x:number,y:number}>, closed: boolean}>}
 */
export function flatten(commands, tolerance = 0.5) {
  const subpaths = [];
  let cur = null;
  let start = null;
  let last = { x: 0, y: 0 };
  const steps = (len) => Math.max(2, Math.min(96, Math.ceil(Math.sqrt(len / Math.max(tolerance, 0.05)) * 1.5)));
  for (const c of commands) {
    switch (c[0]) {
      case "M":
        cur = { points: [{ x: c[1], y: c[2] }], closed: false };
        subpaths.push(cur);
        start = last = { x: c[1], y: c[2] };
        break;
      case "L":
        if (!cur) {
          cur = { points: [last], closed: false };
          subpaths.push(cur);
        }
        last = { x: c[1], y: c[2] };
        cur.points.push(last);
        break;
      case "C": {
        const p1 = { x: c[1], y: c[2] };
        const p2 = { x: c[3], y: c[4] };
        const p3 = { x: c[5], y: c[6] };
        const n = steps(Math.hypot(p1.x - last.x, p1.y - last.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y));
        const p0 = last;
        for (let i = 1; i <= n; i++) cur.points.push(cubicAt(p0, p1, p2, p3, i / n));
        last = p3;
        break;
      }
      case "Q": {
        const p1 = { x: c[1], y: c[2] };
        const p2 = { x: c[3], y: c[4] };
        const n = steps(Math.hypot(p1.x - last.x, p1.y - last.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const p0 = last;
        for (let i = 1; i <= n; i++) cur.points.push(quadAt(p0, p1, p2, i / n));
        last = p2;
        break;
      }
      case "Z":
        if (cur) cur.closed = true;
        last = start ?? last;
        cur = null;
        break;
      case "E": {
        const [, cx, cy, rx, ry] = c;
        const n = Math.max(16, Math.min(128, Math.ceil(Math.sqrt(Math.max(rx, ry) / Math.max(tolerance, 0.05)) * 4)));
        const pts = [];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        subpaths.push({ points: pts, closed: true });
        cur = null;
        break;
      }
      default:
        break;
    }
  }
  return subpaths;
}

const fmt = (n) => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};

/** SVG path data for commands. */
export function toSvgPathData(commands) {
  const parts = [];
  for (const c of commands) {
    if (c[0] === "E") {
      const [, cx, cy, rx, ry] = c;
      parts.push(
        `M${fmt(cx - rx)} ${fmt(cy)}A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(cx + rx)} ${fmt(cy)}A${fmt(rx)} ${fmt(ry)} 0 1 0 ${fmt(cx - rx)} ${fmt(cy)}Z`,
      );
    } else if (c[0] === "Z") parts.push("Z");
    else parts.push(c[0] + c.slice(1).map(fmt).join(" "));
  }
  return parts.join("");
}

/** Appends commands to a CanvasRenderingContext2D or Path2D. */
export function tracePath(target, commands) {
  for (const c of commands) {
    switch (c[0]) {
      case "M":
        target.moveTo(c[1], c[2]);
        break;
      case "L":
        target.lineTo(c[1], c[2]);
        break;
      case "C":
        target.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
        break;
      case "Q":
        target.quadraticCurveTo(c[1], c[2], c[3], c[4]);
        break;
      case "Z":
        target.closePath();
        break;
      case "E":
        target.moveTo(c[1] + c[3], c[2]);
        target.ellipse(c[1], c[2], c[3], c[4], 0, 0, Math.PI * 2);
        target.closePath();
        break;
      default:
        break;
    }
  }
}

/** Applies a point mapping to every coordinate pair in commands (for flips, scaling, sketch jitter). */
export function mapCommands(commands, fn) {
  return commands.map((c) => {
    if (c[0] === "Z") return c;
    if (c[0] === "E") {
      const p = fn({ x: c[1], y: c[2] });
      return ["E", p.x, p.y, c[3], c[4]];
    }
    const out = [c[0]];
    for (let i = 1; i < c.length; i += 2) {
      const p = fn({ x: c[i], y: c[i + 1] });
      out.push(p.x, p.y);
    }
    return out;
  });
}
