import { isValidId } from "./ids.js";

export const SCHEMA_VERSION = 1;

/** Hard limits, enforced on import and on every committed transaction. See docs/security.md. */
export const LIMITS = Object.freeze({
  elements: 200_000,
  coord: 1e7,
  size: 1e7,
  textLength: 50_000,
  nameLength: 200,
  pathPoints: 2_000,
  freehandPoints: 20_000,
  waypoints: 64,
  depth: 12,
  tags: 32,
  tagLength: 48,
  metaLength: 2_000,
  urlLength: 2_048,
  extensionBytes: 64_000,
  polygonSides: 24,
});

export const COLOR_PATTERN = /^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|transparent)$/;
export const FONT_FAMILIES = ["sans", "serif", "mono"];
export const STROKE_STYLES = ["solid", "dashed", "dotted"];
export const TEXT_ALIGN = ["left", "center", "right"];
export const VERTICAL_ALIGN = ["top", "middle", "bottom"];
export const ARROWHEADS = ["none", "arrow", "triangle", "dot", "bar", "diamond"];
export const ROUTES = ["straight", "orthogonal", "curved"];
export const EDGE_KINDS = ["generic", "request", "event", "replication", "dependency"];
export const FILL_STYLES = ["none", "solid", "hatch"];

export const DEFAULT_STYLE = Object.freeze({
  stroke: "#1f2328",
  fill: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  opacity: 1,
  radius: 0,
  sketch: false,
  fontFamily: "sans",
  fontSize: 16,
  fontWeight: 400,
  fontStyle: "normal",
  textAlign: "center",
  verticalAlign: "middle",
  lineHeight: 1.3,
  textColor: "#1f2328",
});

const STYLE_RULES = {
  stroke: (v) => typeof v === "string" && COLOR_PATTERN.test(v),
  fill: (v) => typeof v === "string" && COLOR_PATTERN.test(v),
  fillStyle: (v) => FILL_STYLES.includes(v),
  strokeWidth: (v) => Number.isFinite(v) && v >= 0 && v <= 64,
  strokeStyle: (v) => STROKE_STYLES.includes(v),
  opacity: (v) => Number.isFinite(v) && v >= 0 && v <= 1,
  radius: (v) => Number.isFinite(v) && v >= 0 && v <= 10_000,
  sketch: (v) => typeof v === "boolean",
  fontFamily: (v) => FONT_FAMILIES.includes(v),
  fontSize: (v) => Number.isFinite(v) && v >= 4 && v <= 512,
  fontWeight: (v) => v === 400 || v === 500 || v === 600 || v === 700,
  fontStyle: (v) => v === "normal" || v === "italic",
  textAlign: (v) => TEXT_ALIGN.includes(v),
  verticalAlign: (v) => VERTICAL_ALIGN.includes(v),
  lineHeight: (v) => Number.isFinite(v) && v >= 0.8 && v <= 4,
  textColor: (v) => typeof v === "string" && COLOR_PATTERN.test(v),
};

export const STYLE_KEYS = Object.keys(STYLE_RULES);

const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const finiteIn = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const str = (v, max) => typeof v === "string" && v.length <= max;

/** Copies only known style keys with valid values; anything else is dropped or replaced by the default. */
export function sanitizeStyle(raw, defaults = DEFAULT_STYLE) {
  const out = {};
  for (const key of STYLE_KEYS) {
    const v = own(raw, key) ? raw[key] : undefined;
    out[key] = v !== undefined && STYLE_RULES[key](v) ? v : defaults[key];
  }
  return out;
}

export function styleErrors(style) {
  const errors = [];
  if (!isPlainObject(style)) return ["style must be an object"];
  for (const key of STYLE_KEYS) if (!STYLE_RULES[key](style[key])) errors.push(`style.${key} invalid`);
  for (const key of Object.keys(style)) if (!own(STYLE_RULES, key)) errors.push(`style.${key} unknown`);
  return errors;
}

export function isSafeUrl(url) {
  if (typeof url !== "string" || url.length === 0 || url.length > LIMITS.urlLength) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:";
  } catch {
    return false;
  }
}

export function sanitizeMeta(raw) {
  const meta = { kind: "", tech: "", notes: "", url: "", tags: [] };
  if (!isPlainObject(raw)) return meta;
  if (str(raw.kind, 64)) meta.kind = raw.kind;
  if (str(raw.tech, 200)) meta.tech = raw.tech;
  if (str(raw.notes, LIMITS.metaLength)) meta.notes = raw.notes;
  if (raw.url === "" || isSafeUrl(raw.url)) meta.url = raw.url ?? "";
  if (Array.isArray(raw.tags)) {
    meta.tags = raw.tags.filter((t) => str(t, LIMITS.tagLength) && t.length > 0).slice(0, LIMITS.tags);
  }
  return meta;
}

function metaErrors(meta) {
  if (!isPlainObject(meta)) return ["meta must be an object"];
  const e = [];
  if (!str(meta.kind, 64)) e.push("meta.kind invalid");
  if (!str(meta.tech, 200)) e.push("meta.tech invalid");
  if (!str(meta.notes, LIMITS.metaLength)) e.push("meta.notes invalid");
  if (!(meta.url === "" || isSafeUrl(meta.url))) e.push("meta.url must be empty or an http(s)/mailto URL");
  if (!Array.isArray(meta.tags) || meta.tags.length > LIMITS.tags || !meta.tags.every((t) => str(t, LIMITS.tagLength)))
    e.push("meta.tags invalid");
  return e;
}

export const BASE_KEYS = [
  "id",
  "type",
  "parentId",
  "z",
  "x",
  "y",
  "w",
  "h",
  "rotation",
  "flipX",
  "flipY",
  "locked",
  "hidden",
  "name",
  "text",
  "style",
  "meta",
  "data",
];

/**
 * Structural validation of one element in isolation. Type-specific data validation is delegated
 * to the registered definition; references (parent, bindings) are checked by validateGraph.
 * @returns {string[]} errors, empty when valid
 */
export function elementErrors(el, registry) {
  if (!isPlainObject(el)) return ["element must be an object"];
  const e = [];
  if (!isValidId(el.id)) e.push("id invalid");
  const def = registry.get(el.type);
  if (!def) e.push(`type "${String(el.type).slice(0, 40)}" is not registered`);
  if (!(el.parentId === null || isValidId(el.parentId))) e.push("parentId invalid");
  if (el.parentId === el.id) e.push("element cannot be its own parent");
  if (!finiteIn(el.z, -1e15, 1e15)) e.push("z invalid");
  for (const k of ["x", "y"]) if (!finiteIn(el[k], -LIMITS.coord, LIMITS.coord)) e.push(`${k} out of range`);
  for (const k of ["w", "h"]) if (!finiteIn(el[k], 0, LIMITS.size)) e.push(`${k} out of range`);
  if (!finiteIn(el.rotation, 0, Math.PI * 2)) e.push("rotation must be within [0, 2π]");
  for (const k of ["flipX", "flipY", "locked", "hidden"]) if (typeof el[k] !== "boolean") e.push(`${k} must be boolean`);
  if (!str(el.name, LIMITS.nameLength)) e.push("name invalid");
  if (!str(el.text, LIMITS.textLength)) e.push("text too long or not a string");
  e.push(...styleErrors(el.style));
  e.push(...metaErrors(el.meta));
  if (!isPlainObject(el.data)) e.push("data must be an object");
  for (const key of Object.keys(el)) if (!BASE_KEYS.includes(key)) e.push(`unknown field "${key.slice(0, 40)}"`);
  if (def && isPlainObject(el.data)) e.push(...(def.validateData?.(el.data, el) ?? []));
  return e;
}

/**
 * Builds a canonical element from untrusted input: unknown keys dropped, defaults applied.
 * Does not guarantee validity; run elementErrors on the result.
 */
export function normalizeElement(raw, registry) {
  const def = registry.get(raw?.type);
  const defaults = def?.defaults?.() ?? {};
  const pick = (k, fallback) => (own(raw, k) ? raw[k] : own(defaults, k) ? defaults[k] : fallback);
  const el = {
    id: pick("id", ""),
    type: pick("type", ""),
    parentId: pick("parentId", null),
    z: pick("z", 0),
    x: pick("x", 0),
    y: pick("y", 0),
    w: pick("w", 0),
    h: pick("h", 0),
    rotation: pick("rotation", 0),
    flipX: pick("flipX", false),
    flipY: pick("flipY", false),
    locked: pick("locked", false),
    hidden: pick("hidden", false),
    name: pick("name", ""),
    text: pick("text", ""),
    style: sanitizeStyle(own(raw, "style") ? raw.style : {}, { ...DEFAULT_STYLE, ...(defaults.style ?? {}) }),
    meta: sanitizeMeta(own(raw, "meta") ? raw.meta : defaults.meta),
    data: def?.normalizeData ? def.normalizeData(own(raw, "data") ? raw.data : {}, defaults.data) : {},
  };
  return el;
}

/**
 * Cross-element invariants over the full element map: parents exist and are containers, no cycles,
 * depth bounded, connector bindings target existing non-connector elements.
 * @param {Map<string, object>} elements
 * @param {Iterable<string>} [ids] restrict checks to these ids (plus their ancestry)
 */
export function graphErrors(elements, registry, ids = elements.keys()) {
  const e = [];
  for (const id of ids) {
    const el = elements.get(id);
    if (!el) continue;
    if (el.parentId !== null) {
      const parent = elements.get(el.parentId);
      if (!parent) e.push(`${id}: parent ${el.parentId} missing`);
      else {
        const pdef = registry.get(parent.type);
        if (!pdef?.container) e.push(`${id}: parent ${el.parentId} is not a container`);
        const cdef = registry.get(el.type);
        if (pdef?.acceptsChild && !pdef.acceptsChild(el, cdef)) e.push(`${id}: ${parent.type} cannot contain ${el.type}`);
      }
      let depth = 0;
      let cur = el;
      const seen = new Set([id]);
      while (cur && cur.parentId !== null) {
        if (seen.has(cur.parentId)) {
          e.push(`${id}: parent cycle`);
          break;
        }
        seen.add(cur.parentId);
        cur = elements.get(cur.parentId);
        if (++depth > LIMITS.depth) {
          e.push(`${id}: nesting deeper than ${LIMITS.depth}`);
          break;
        }
      }
    }
    const def = registry.get(el.type);
    if (def?.references) {
      for (const ref of def.references(el)) {
        const target = elements.get(ref);
        if (!target) e.push(`${id}: references missing element ${ref}`);
        else if (!registry.get(target.type)?.bindable) e.push(`${id}: cannot bind to ${target.type}`);
      }
    }
  }
  return e;
}
