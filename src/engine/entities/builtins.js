import { ellipseCommands, polygonCommands, rectCommands } from "../geometry/commands.js";
import { regularPolygon } from "../geometry/path.js";
import { isValidId } from "../state/ids.js";
import { ARROWHEADS, EDGE_KINDS, LIMITS, ROUTES } from "../state/schema.js";

const own = (o, k) => o != null && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
const num = (v, lo, hi, fallback) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : fallback);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);

const PAD = 8;
const inset = (el, p = PAD) => ({ x: p, y: p, w: Math.max(0, el.w - p * 2), h: Math.max(0, el.h - p * 2) });

/** Standard filled + stroked closed outline with a label box. */
function closedShape(outline, textBox = inset, extra = () => []) {
  return (el) => {
    const o = outline(el);
    return { fill: o, stroke: o, outline: o, extra: extra(el), text: textBox(el) };
  };
}

const boxDefaults = (w, h, style = {}, more = {}) => () => ({ w, h, style, ...more });

const basic = [
  {
    type: "rect",
    label: "Rectangle",
    category: "basic",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(160, 96),
    geometry: closedShape((el) => rectCommands(0, 0, el.w, el.h, el.style.radius)),
  },
  {
    type: "ellipse",
    label: "Ellipse",
    category: "basic",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(140, 100),
    geometry: closedShape(
      (el) => ellipseCommands(el.w / 2, el.h / 2, el.w / 2, el.h / 2),
      (el) => ({ x: el.w * 0.15, y: el.h * 0.15, w: el.w * 0.7, h: el.h * 0.7 }),
    ),
  },
  {
    type: "diamond",
    label: "Diamond",
    category: "basic",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(140, 110),
    geometry: closedShape(
      (el) => polygonCommands([{ x: el.w / 2, y: 0 }, { x: el.w, y: el.h / 2 }, { x: el.w / 2, y: el.h }, { x: 0, y: el.h / 2 }]),
      (el) => ({ x: el.w * 0.25, y: el.h * 0.25, w: el.w * 0.5, h: el.h * 0.5 }),
    ),
  },
  {
    type: "triangle",
    label: "Triangle",
    category: "basic",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(130, 110),
    geometry: closedShape(
      (el) => polygonCommands([{ x: el.w / 2, y: 0 }, { x: el.w, y: el.h }, { x: 0, y: el.h }]),
      (el) => ({ x: el.w * 0.25, y: el.h * 0.5, w: el.w * 0.5, h: el.h * 0.45 }),
    ),
  },
  {
    type: "polygon",
    label: "Polygon",
    category: "basic",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(130, 120, {}, { data: { sides: 6 } }),
    normalizeData: (raw) => ({ sides: Math.round(num(raw?.sides, 3, LIMITS.polygonSides, 6)) }),
    validateData: (d) =>
      Number.isInteger(d.sides) && d.sides >= 3 && d.sides <= LIMITS.polygonSides && Object.keys(d).length === 1
        ? []
        : [`data.sides must be an integer 3..${LIMITS.polygonSides}`],
    geometry: closedShape(
      (el) => polygonCommands(regularPolygon(el.w / 2, el.h / 2, el.w / 2, el.h / 2, el.data.sides)),
      (el) => ({ x: el.w * 0.2, y: el.h * 0.2, w: el.w * 0.6, h: el.h * 0.6 }),
    ),
  },
  {
    type: "pill",
    label: "Terminal",
    category: "flow",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(150, 56, {}, { meta: { kind: "terminal" } }),
    geometry: closedShape((el) => rectCommands(0, 0, el.w, el.h, Math.min(el.w, el.h) / 2)),
  },
  {
    type: "parallelogram",
    label: "Input / output",
    category: "flow",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(160, 80),
    geometry: closedShape(
      (el) => {
        const s = Math.min(el.w * 0.25, el.h * 0.5);
        return polygonCommands([{ x: s, y: 0 }, { x: el.w, y: 0 }, { x: el.w - s, y: el.h }, { x: 0, y: el.h }]);
      },
      (el) => inset(el, Math.min(el.w * 0.25, el.h * 0.5)),
    ),
  },
  {
    type: "document",
    label: "Document",
    category: "flow",
    bindable: true,
    editableText: true,
    defaults: boxDefaults(150, 100),
    geometry: closedShape(
      (el) => {
        const wv = el.h * 0.12;
        return [
          ["M", 0, 0],
          ["L", el.w, 0],
          ["L", el.w, el.h - wv],
          ["C", el.w * 0.75, el.h - wv * 2.6, el.w * 0.5, el.h + wv * 0.4, el.w * 0.25, el.h - wv * 0.2],
          ["Q", el.w * 0.1, el.h - wv * 0.8, 0, el.h - wv * 0.5],
          ["Z"],
        ];
      },
      (el) => ({ x: PAD, y: PAD, w: el.w - PAD * 2, h: el.h * 0.8 - PAD }),
    ),
  },
];

const archDefaults = (kind, w, h, style = {}) => () => ({
  w,
  h,
  text: "",
  style: { fill: "#ffffff", radius: 6, ...style },
  meta: { kind },
});

const architecture = [
  {
    type: "service",
    label: "Service",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("service", 168, 84, { radius: 8 }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: 18, y: PAD, w: Math.max(0, el.w - 26), h: el.h - PAD * 2 }),
      (el) => [{ commands: [["M", 9, el.h * 0.22], ["L", 9, el.h * 0.78]], stroke: true }],
    ),
  },
  {
    type: "database",
    label: "Database",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("database", 120, 110),
    geometry: (el) => {
      const ry = Math.min(el.h * 0.14, el.w * 0.2);
      const k = 0.5523;
      const rx = el.w / 2;
      const body = [
        ["M", 0, ry],
        ["C", 0, ry - ry * k, rx - rx * k, 0, rx, 0],
        ["C", rx + rx * k, 0, el.w, ry - ry * k, el.w, ry],
        ["L", el.w, el.h - ry],
        ["C", el.w, el.h - ry + ry * k, rx + rx * k, el.h, rx, el.h],
        ["C", rx - rx * k, el.h, 0, el.h - ry + ry * k, 0, el.h - ry],
        ["Z"],
      ];
      const lip = [
        ["M", 0, ry],
        ["C", 0, ry + ry * k, rx - rx * k, ry * 2, rx, ry * 2],
        ["C", rx + rx * k, ry * 2, el.w, ry + ry * k, el.w, ry],
      ];
      return {
        fill: body,
        stroke: body,
        outline: body,
        extra: [{ commands: lip, stroke: true }],
        text: { x: PAD, y: ry * 2 + 4, w: el.w - PAD * 2, h: Math.max(0, el.h - ry * 3 - 4) },
      };
    },
  },
  {
    type: "cache",
    label: "Cache",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("cache", 140, 80, { radius: 4 }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => inset(el, 12),
      (el) => {
        const pins = [];
        const n = Math.max(2, Math.min(6, Math.floor(el.w / 32)));
        for (let i = 1; i <= n; i++) {
          const x = (el.w * i) / (n + 1);
          pins.push(["M", x, -6], ["L", x, 0], ["M", x, el.h], ["L", x, el.h + 6]);
        }
        return [{ commands: pins, stroke: true }];
      },
    ),
  },
  {
    type: "queue",
    label: "Queue / topic",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("queue", 200, 64),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.h / 2),
      (el) => ({ x: el.h * 0.3, y: 4, w: Math.max(0, el.w - el.h * 0.3 - el.h / 2 - 30), h: el.h - 8 }),
      (el) => {
        const r = el.h / 2;
        const lines = [];
        for (let i = 0; i < 3; i++) {
          const x = el.w - r - 6 - i * 10;
          if (x > r) lines.push(["M", x, el.h * 0.25], ["L", x, el.h * 0.75]);
        }
        return [{ commands: lines, stroke: true }];
      },
    ),
  },
  {
    type: "gateway",
    label: "Gateway / load balancer",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("gateway", 170, 76),
    geometry: closedShape(
      (el) => {
        const s = Math.min(el.h / 2, el.w * 0.2);
        return polygonCommands([
          { x: s, y: 0 },
          { x: el.w - s, y: 0 },
          { x: el.w, y: el.h / 2 },
          { x: el.w - s, y: el.h },
          { x: s, y: el.h },
          { x: 0, y: el.h / 2 },
        ]);
      },
      (el) => inset(el, Math.min(el.h / 2, el.w * 0.2)),
    ),
  },
  {
    type: "client",
    label: "Web client",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("client", 170, 110),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: PAD, y: 26, w: el.w - PAD * 2, h: Math.max(0, el.h - 34) }),
      (el) => [
        { commands: [["M", 0, 18], ["L", el.w, 18]], stroke: true },
        { commands: [...ellipseCommands(10, 9, 2.5, 2.5), ...ellipseCommands(19, 9, 2.5, 2.5), ...ellipseCommands(28, 9, 2.5, 2.5)], fill: true },
      ],
    ),
  },
  {
    type: "mobile",
    label: "Mobile client",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("mobile", 76, 132, { radius: 12 }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: 6, y: 16, w: el.w - 12, h: Math.max(0, el.h - 34) }),
      (el) => [{ commands: [["M", el.w * 0.38, el.h - 9], ["L", el.w * 0.62, el.h - 9]], stroke: true }],
    ),
  },
  {
    type: "external",
    label: "External system",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("external", 170, 104),
    geometry: closedShape(
      (el) => {
        const w = el.w;
        const h = el.h;
        return [
          ["M", w * 0.22, h * 0.86],
          ["C", w * 0.02, h * 0.86, w * 0.0, h * 0.5, w * 0.18, h * 0.46],
          ["C", w * 0.14, h * 0.18, w * 0.42, h * 0.04, w * 0.55, h * 0.22],
          ["C", w * 0.66, h * 0.02, w * 0.92, h * 0.12, w * 0.86, h * 0.42],
          ["C", w * 1.02, h * 0.48, w * 1.0, h * 0.86, w * 0.8, h * 0.86],
          ["Z"],
        ];
      },
      (el) => ({ x: el.w * 0.2, y: el.h * 0.38, w: el.w * 0.6, h: el.h * 0.42 }),
    ),
  },
  {
    type: "storage",
    label: "Object storage",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: archDefaults("storage", 130, 104),
    geometry: closedShape(
      (el) => {
        const t = el.w * 0.12;
        return polygonCommands([{ x: 0, y: 0 }, { x: el.w, y: 0 }, { x: el.w - t, y: el.h }, { x: t, y: el.h }]);
      },
      (el) => inset(el, el.w * 0.14),
      (el) => [{ commands: [["M", el.w * 0.04, el.h * 0.18], ["L", el.w * 0.96, el.h * 0.18]], stroke: true }],
    ),
  },
  {
    type: "actor",
    label: "User / actor",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: () => ({ w: 64, h: 110, style: { fill: "transparent" }, meta: { kind: "actor" }, text: "" }),
    geometry: (el) => {
      const w = el.w;
      const fig = el.h * 0.72;
      const hr = Math.min(w * 0.22, fig * 0.14);
      const outline = rectCommands(0, 0, w, el.h, 0);
      const body = [
        ...ellipseCommands(w / 2, hr + 1, hr, hr),
        ["M", w / 2, hr * 2 + 1],
        ["L", w / 2, fig * 0.68],
        ["M", w * 0.12, fig * 0.36],
        ["L", w * 0.88, fig * 0.36],
        ["M", w / 2, fig * 0.68],
        ["L", w * 0.18, fig],
        ["M", w / 2, fig * 0.68],
        ["L", w * 0.82, fig],
      ];
      return { fill: null, stroke: body, outline, extra: [], text: { x: -20, y: fig + 4, w: w + 40, h: el.h - fig - 4 } };
    },
  },
  {
    type: "boundary",
    label: "Network boundary",
    category: "architecture",
    bindable: true,
    editableText: true,
    defaults: () => ({
      w: 420,
      h: 280,
      text: "",
      style: { strokeStyle: "dashed", radius: 14, fill: "transparent", textAlign: "left", verticalAlign: "top", fontSize: 14 },
      meta: { kind: "boundary" },
    }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: 14, y: 10, w: Math.max(0, el.w - 28), h: 24 }),
    ),
  },
  {
    type: "lifeline",
    label: "Sequence lifeline",
    category: "architecture",
    bindable: true,
    graphNode: true,
    editableText: true,
    defaults: () => ({ w: 140, h: 360, style: { fill: "#ffffff", radius: 4 }, meta: { kind: "participant" }, text: "" }),
    geometry: (el) => {
      const hh = Math.min(48, el.h);
      const head = rectCommands(0, 0, el.w, hh, el.style.radius);
      return {
        fill: head,
        stroke: head,
        outline: rectCommands(0, 0, el.w, el.h, 0),
        extra: [{ commands: [["M", el.w / 2, hh], ["L", el.w / 2, el.h]], stroke: true, dash: true }],
        text: { x: PAD, y: 4, w: el.w - PAD * 2, h: hh - 8 },
      };
    },
  },
];

const wireframe = [
  {
    type: "wire-window",
    label: "Window",
    category: "wireframe",
    bindable: true,
    editableText: true,
    defaults: () => ({ w: 360, h: 240, style: { fill: "#ffffff", radius: 6, textAlign: "left", verticalAlign: "top", fontSize: 13 } }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: 10, y: 4, w: Math.max(0, el.w - 20), h: 20 }),
      (el) => [{ commands: [["M", 0, 28], ["L", el.w, 28]], stroke: true }],
    ),
  },
  {
    type: "wire-button",
    label: "Button",
    category: "wireframe",
    bindable: true,
    editableText: true,
    defaults: () => ({ w: 120, h: 40, text: "Button", style: { fill: "#e9ecef", radius: 8, fontSize: 14 } }),
    geometry: closedShape((el) => rectCommands(0, 0, el.w, el.h, el.style.radius), (el) => inset(el, 4)),
  },
  {
    type: "wire-input",
    label: "Text field",
    category: "wireframe",
    bindable: true,
    editableText: true,
    defaults: () => ({ w: 220, h: 40, text: "Label", style: { fill: "#ffffff", radius: 4, fontSize: 14, textAlign: "left" } }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => ({ x: 12, y: 4, w: Math.max(0, el.w - 24), h: el.h - 8 }),
    ),
  },
  {
    type: "wire-image",
    label: "Image placeholder",
    category: "wireframe",
    bindable: true,
    editableText: true,
    defaults: () => ({ w: 160, h: 110, style: { fill: "#f1f3f5" } }),
    geometry: closedShape(
      (el) => rectCommands(0, 0, el.w, el.h, el.style.radius),
      (el) => inset(el),
      (el) => [{ commands: [["M", 0, 0], ["L", el.w, el.h], ["M", el.w, 0], ["L", 0, el.h]], stroke: true }],
    ),
  },
];

const sticky = {
  type: "sticky",
  label: "Sticky note",
  category: "content",
  bindable: true,
  editableText: true,
  defaults: () => ({
    w: 180,
    h: 180,
    text: "",
    style: { fill: "#ffe8a3", stroke: "#e0c060", strokeWidth: 1, textAlign: "left", verticalAlign: "top", fontSize: 18 },
  }),
  geometry: (el) => {
    const f = Math.min(22, el.w * 0.14, el.h * 0.14);
    const body = polygonCommands([
      { x: 0, y: 0 },
      { x: el.w, y: 0 },
      { x: el.w, y: el.h - f },
      { x: el.w - f, y: el.h },
      { x: 0, y: el.h },
    ]);
    return {
      fill: body,
      stroke: body,
      outline: body,
      extra: [{ commands: [["M", el.w, el.h - f], ["L", el.w - f, el.h - f], ["L", el.w - f, el.h]], stroke: true }],
      text: inset(el, 14),
    };
  },
};

const text = {
  type: "text",
  label: "Text",
  category: "content",
  bindable: true,
  editableText: true,
  defaults: () => ({
    w: 200,
    h: 30,
    text: "",
    style: { fill: "transparent", strokeWidth: 0, textAlign: "left", verticalAlign: "top", fontSize: 20 },
    data: { autoWidth: true },
  }),
  normalizeData: (raw) => ({ autoWidth: bool(raw?.autoWidth, true) }),
  validateData: (d) => (typeof d.autoWidth === "boolean" && Object.keys(d).length === 1 ? [] : ["data.autoWidth must be boolean"]),
  geometry: (el) => ({ fill: null, stroke: null, outline: rectCommands(0, 0, el.w, el.h), extra: [], text: { x: 0, y: 0, w: el.w, h: el.h } }),
};

const image = {
  type: "image",
  label: "Image",
  category: "content",
  bindable: true,
  defaults: () => ({ w: 320, h: 200, style: { strokeWidth: 0 }, data: { assetId: "", crop: { x: 0, y: 0, w: 1, h: 1 } } }),
  normalizeData: (raw) => {
    const c = own(raw, "crop") ? raw.crop : {};
    const crop = { x: num(c?.x, 0, 1, 0), y: num(c?.y, 0, 1, 0), w: num(c?.w, 0.001, 1, 1), h: num(c?.h, 0.001, 1, 1) };
    crop.w = Math.min(crop.w, 1 - crop.x);
    crop.h = Math.min(crop.h, 1 - crop.y);
    return { assetId: typeof raw?.assetId === "string" ? raw.assetId : "", crop };
  },
  validateData: (d) => {
    const e = [];
    if (!isValidId(d.assetId)) e.push("data.assetId invalid");
    const c = d.crop;
    if (!c || ![c.x, c.y, c.w, c.h].every(Number.isFinite) || c.x < 0 || c.y < 0 || c.w <= 0 || c.h <= 0 || c.x + c.w > 1.000001 || c.y + c.h > 1.000001)
      e.push("data.crop must be a normalized rectangle inside the image");
    if (Object.keys(d).length !== 2) e.push("data has unknown fields");
    return e;
  },
  geometry: (el) => {
    const o = rectCommands(0, 0, el.w, el.h, el.style.radius);
    return { fill: null, stroke: el.style.strokeWidth > 0 ? o : null, outline: o, extra: [], text: null, image: true };
  },
};

const frame = {
  type: "frame",
  label: "Frame",
  category: "content",
  container: true,
  rotatable: false,
  bindable: true,
  defaults: () => ({
    w: 640,
    h: 420,
    name: "Frame",
    style: { fill: "#ffffff", stroke: "#adb5bd", strokeWidth: 1, radius: 0 },
    data: { clip: true },
  }),
  normalizeData: (raw) => ({ clip: bool(raw?.clip, true) }),
  validateData: (d) => (typeof d.clip === "boolean" && Object.keys(d).length === 1 ? [] : ["data.clip must be boolean"]),
  geometry: (el) => {
    const o = rectCommands(0, 0, el.w, el.h, el.style.radius);
    return { fill: o, stroke: o, outline: o, extra: [], text: null, frame: true };
  },
};

const group = {
  type: "group",
  label: "Group",
  category: "content",
  container: true,
  derivedBounds: true,
  rotatable: true,
  acceptsChild: (child) => child.type !== "frame",
  defaults: () => ({ w: 0, h: 0, style: { strokeWidth: 0 } }),
};

function flatPoints(raw, stride, max) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const n = Math.min(raw.length - (raw.length % stride), max * stride);
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    out.push(typeof v === "number" && Number.isFinite(v) ? Math.max(-LIMITS.size, Math.min(LIMITS.size, v)) : 0);
  }
  return out;
}

const path = {
  type: "path",
  label: "Line",
  category: "line",
  editableText: false,
  defaults: () => ({ w: 0, h: 0, style: { fill: "transparent" }, data: { points: [0, 0, 100, 0], closed: false, curved: false } }),
  normalizeData: (raw) => ({
    points: flatPoints(raw?.points, 2, LIMITS.pathPoints),
    closed: bool(raw?.closed, false),
    curved: bool(raw?.curved, false),
  }),
  validateData: (d) => {
    const e = [];
    if (!Array.isArray(d.points) || d.points.length < 4 || d.points.length % 2 || d.points.length > LIMITS.pathPoints * 2 || !d.points.every(Number.isFinite))
      e.push(`data.points must hold 2..${LIMITS.pathPoints} finite x,y pairs`);
    if (typeof d.closed !== "boolean" || typeof d.curved !== "boolean") e.push("data.closed/curved must be boolean");
    if (Object.keys(d).length !== 3) e.push("data has unknown fields");
    return e;
  },
  geometry: (el) => {
    const pts = [];
    for (let i = 0; i < el.data.points.length; i += 2) pts.push({ x: el.data.points[i], y: el.data.points[i + 1] });
    const cmds = el.data.curved ? curvedCommands(pts, el.data.closed) : polygonCommands(pts, el.data.closed);
    return { fill: el.data.closed ? cmds : null, stroke: cmds, outline: cmds, extra: [], text: null, open: !el.data.closed };
  },
};

/** Smooth curve through the points (uniform Catmull-Rom converted to cubic Béziers). */
export function curvedCommands(pts, closed) {
  if (pts.length < 3) return polygonCommands(pts, closed);
  const out = [["M", pts[0].x, pts[0].y]];
  const n = pts.length;
  const get = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    out.push(["C", p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y]);
  }
  if (closed) out.push(["Z"]);
  return out;
}

const freehand = {
  type: "freehand",
  label: "Pen stroke",
  category: "line",
  defaults: () => ({ w: 0, h: 0, style: { strokeWidth: 3, fill: "transparent" }, data: { points: [0, 0, 0.5], highlighter: false } }),
  normalizeData: (raw) => ({ points: flatPoints(raw?.points, 3, LIMITS.freehandPoints), highlighter: bool(raw?.highlighter, false) }),
  validateData: (d) => {
    const e = [];
    if (!Array.isArray(d.points) || d.points.length < 3 || d.points.length % 3 || d.points.length > LIMITS.freehandPoints * 3 || !d.points.every(Number.isFinite))
      e.push(`data.points must hold 1..${LIMITS.freehandPoints} x,y,pressure triples`);
    if (typeof d.highlighter !== "boolean") e.push("data.highlighter must be boolean");
    if (Object.keys(d).length !== 2) e.push("data has unknown fields");
    return e;
  },
  geometry: (el) => {
    const pts = [];
    for (let i = 0; i < el.data.points.length; i += 3) pts.push({ x: el.data.points[i], y: el.data.points[i + 1] });
    const cmds = polygonCommands(pts, false);
    return { fill: null, stroke: cmds, outline: cmds, extra: [], text: null, open: true, freehand: true };
  },
};

function normalizeEndpoint(raw) {
  const ep = { x: 0, y: 0, targetId: null, anchor: null };
  if (!raw || typeof raw !== "object") return ep;
  ep.x = num(raw.x, -LIMITS.coord, LIMITS.coord, 0);
  ep.y = num(raw.y, -LIMITS.coord, LIMITS.coord, 0);
  if (isValidId(raw.targetId)) ep.targetId = raw.targetId;
  if (raw.anchor && typeof raw.anchor === "object") ep.anchor = { nx: num(raw.anchor.nx, 0, 1, 0.5), ny: num(raw.anchor.ny, 0, 1, 0.5) };
  return ep;
}

function endpointErrors(ep, name) {
  const e = [];
  if (!ep || typeof ep !== "object") return [`data.${name} missing`];
  if (!Number.isFinite(ep.x) || !Number.isFinite(ep.y) || Math.abs(ep.x) > LIMITS.coord || Math.abs(ep.y) > LIMITS.coord) e.push(`data.${name} position invalid`);
  if (!(ep.targetId === null || isValidId(ep.targetId))) e.push(`data.${name}.targetId invalid`);
  if (ep.anchor !== null) {
    if (typeof ep.anchor !== "object" || !(ep.anchor.nx >= 0 && ep.anchor.nx <= 1 && ep.anchor.ny >= 0 && ep.anchor.ny <= 1))
      e.push(`data.${name}.anchor must be null or normalized {nx, ny}`);
  }
  if (Object.keys(ep).length !== 4) e.push(`data.${name} has unknown fields`);
  return e;
}

/**
 * Connector endpoints: when targetId is set the endpoint follows the target. anchor null means a
 * floating attachment (towards the other end, clipped to the target outline); otherwise a fixed
 * normalized point of the target's local box. x/y keep the last free position and are used
 * if the binding is removed.
 */
const connector = {
  type: "connector",
  label: "Connector",
  category: "line",
  derivedBounds: true,
  rotatable: false,
  resizable: false,
  defaults: () => ({
    style: { fill: "transparent", fontSize: 14 },
    data: {
      start: { x: 0, y: 0, targetId: null, anchor: null },
      end: { x: 100, y: 0, targetId: null, anchor: null },
      route: "orthogonal",
      waypoints: [],
      arrowStart: "none",
      arrowEnd: "arrow",
      labelPos: 0.5,
      edgeKind: "generic",
    },
  }),
  normalizeData: (raw, defaults) => {
    const d = defaults ?? connector.defaults().data;
    const wps = Array.isArray(raw?.waypoints) ? raw.waypoints.slice(0, LIMITS.waypoints) : [];
    return {
      start: normalizeEndpoint(own(raw, "start") ? raw.start : d.start),
      end: normalizeEndpoint(own(raw, "end") ? raw.end : d.end),
      route: oneOf(raw?.route, ROUTES, d.route),
      waypoints: wps
        .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: num(p.x, -LIMITS.coord, LIMITS.coord, 0), y: num(p.y, -LIMITS.coord, LIMITS.coord, 0) })),
      arrowStart: oneOf(raw?.arrowStart, ARROWHEADS, d.arrowStart),
      arrowEnd: oneOf(raw?.arrowEnd, ARROWHEADS, d.arrowEnd),
      labelPos: num(raw?.labelPos, 0, 1, 0.5),
      edgeKind: oneOf(raw?.edgeKind, EDGE_KINDS, d.edgeKind),
    };
  },
  validateData: (d) => {
    const e = [...endpointErrors(d.start, "start"), ...endpointErrors(d.end, "end")];
    if (!ROUTES.includes(d.route)) e.push("data.route invalid");
    if (!Array.isArray(d.waypoints) || d.waypoints.length > LIMITS.waypoints || !d.waypoints.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Object.keys(p).length === 2))
      e.push("data.waypoints invalid");
    if (!ARROWHEADS.includes(d.arrowStart) || !ARROWHEADS.includes(d.arrowEnd)) e.push("arrowhead invalid");
    if (!(d.labelPos >= 0 && d.labelPos <= 1)) e.push("data.labelPos invalid");
    if (!EDGE_KINDS.includes(d.edgeKind)) e.push("data.edgeKind invalid");
    if (Object.keys(d).length !== 8) e.push("data has unknown fields");
    return e;
  },
  references: (el) => {
    const out = [];
    if (el.data.start.targetId) out.push(el.data.start.targetId);
    if (el.data.end.targetId && el.data.end.targetId !== el.data.start.targetId) out.push(el.data.end.targetId);
    return out;
  },
};

/**
 * Inert placeholder for elements whose type is not registered (for example from an extension that
 * is not installed). Keeps the original type and data so a round trip does not lose them.
 */
const unknown = {
  type: "unknown",
  label: "Unsupported element",
  category: "content",
  rotatable: true,
  defaults: () => ({ w: 160, h: 80, style: { strokeStyle: "dashed", fill: "#f8f9fa" }, data: { originalType: "", payload: "" } }),
  normalizeData: (raw) => ({
    originalType: typeof raw?.originalType === "string" ? raw.originalType.slice(0, 80) : "",
    payload: typeof raw?.payload === "string" ? raw.payload.slice(0, LIMITS.extensionBytes) : "",
  }),
  validateData: (d) =>
    typeof d.originalType === "string" && typeof d.payload === "string" && d.payload.length <= LIMITS.extensionBytes && Object.keys(d).length === 2
      ? []
      : ["unknown element data invalid"],
  geometry: closedShape((el) => rectCommands(0, 0, el.w, el.h, 4)),
};

export const BUILTIN_DEFINITIONS = [...basic, ...architecture, ...wireframe, sticky, text, image, frame, group, path, freehand, connector, unknown];

export function registerBuiltins(registry) {
  for (const def of BUILTIN_DEFINITIONS) registry.register(def);
  return registry;
}
