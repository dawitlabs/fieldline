import { normalizeAngle } from "../engine/geometry/vec.js";
import { isSafeUrl, LIMITS, EDGE_KINDS } from "../engine/state/schema.js";
import { buildGraph, neighbours, reachable } from "../engine/graph/analysis.js";
import { h, icon, iconButton, pickFiles } from "./dom.js";

export const STROKES = ["#1f2328", "#868e96", "#e03131", "#e8590c", "#f08c00", "#2f9e44", "#0c8599", "#1971c2", "#6741d9", "#c2255c"];
export const FILLS = ["transparent", "#ffffff", "#f1f3f5", "#ffe3e3", "#ffe8cc", "#fff3bf", "#d3f9d8", "#c3fae8", "#d0ebff", "#e5dbff"];
const BOARD_BACKGROUNDS = [
  ["#ffffff", "White"],
  ["#f8f6f1", "Paper"],
  ["#f1f5f9", "Mist"],
  ["#1b1c20", "Graphite"],
  ["#0f1b2d", "Navy"],
];
const COLOR_NAMES = {
  transparent: "None", "#1f2328": "Ink", "#868e96": "Grey", "#e03131": "Red", "#e8590c": "Orange", "#f08c00": "Amber", "#2f9e44": "Green", "#0c8599": "Teal", "#1971c2": "Blue",
  "#6741d9": "Violet", "#c2255c": "Pink", "#ffffff": "White", "#f1f3f5": "Light grey", "#ffe3e3": "Light red", "#ffe8cc": "Light orange", "#fff3bf": "Light yellow", "#d3f9d8": "Light green",
  "#c3fae8": "Light teal", "#d0ebff": "Light blue", "#e5dbff": "Light violet",
};

const TEXT_TYPES = (def, el) => Boolean(def?.editableText) || el.type === "connector";
const MIXED = Symbol("mixed");

function common(list, get) {
  if (!list.length) return undefined;
  const first = get(list[0]);
  for (const el of list) if (get(el) !== first) return MIXED;
  return first;
}

/**
 * Property inspector. Shows board settings with nothing selected, exact properties for one
 * element and common (or mixed) properties for many. Every edit is one transaction; slider and
 * typing bursts coalesce into one undo step.
 */
const CLOSED_BY_DEFAULT = new Set(["Details", "Position and size", "Arrange", "Grid", "Background"]);

export function mountInspector(app, view) {
  const editor = view.editor;
  const body = h("div", { class: "panel-body" });
  const titleEl = h("h2", { id: "inspector-title" }, "Board");
  const el = h(
    "aside",
    { class: "panel inspector", "aria-labelledby": "inspector-title", hidden: !app.prefs.showInspector || matchMedia("(max-width: 760px), (max-height: 500px), (pointer: coarse)").matches },
    h("div", { class: "panel-head" }, titleEl, iconButton("close", "Close properties", { cls: "btn-s", onclick: () => view.togglePanel("inspector", false) })),
    body,
  );
  let dirty = false;
  let lastKey = "";

  const els = () => editor.getSelectedElements();
  const apply = (label, patchFor, opts = {}) => {
    const list = els();
    if (!list.length) return;
    editor.transaction(label, (tx) => {
      for (const item of list) {
        const cur = tx.get(item.id);
        if (!cur) continue;
        const patch = patchFor(cur);
        if (patch) tx.update(item.id, patch);
      }
    }, opts);
  };
  const setStyle = (key, value, opts) => {
    apply(`Change ${key}`, (cur) => (cur.style[key] === value ? null : { style: { [key]: value } }), opts);
    if (opts?.remember !== false) rememberDefault(key, value);
  };
  const rememberDefault = (key, value) => {
    if (!["stroke", "fill", "strokeWidth", "strokeStyle", "sketch", "fontFamily", "opacity", "fillStyle"].includes(key)) return;
    editor.defaultStyle = { ...editor.defaultStyle, [key]: value };
    app.setPref("defaultStyle", { ...app.prefs.defaultStyle, [key]: value });
  };

  // Sections are native <details>, so they open and close with the keyboard and say so to screen
  // readers. Which ones are open is remembered per device; rarely used ones start closed.
  function section(title, ...children) {
    if (!title) return h("section", { class: "section" }, ...children);
    const saved = app.prefs.inspectorSections?.[title];
    const details = h(
      "details",
      { class: "section", "data-section": title, open: saved ?? !CLOSED_BY_DEFAULT.has(title) },
      h("summary", { class: "section-title" }, h("span", {}, title), icon("chevron-down", "icon-s section-chevron")),
      h("div", { class: "section-body" }, ...children),
    );
    details.addEventListener("toggle", () => app.setPref("inspectorSections", { ...app.prefs.inspectorSections, [title]: details.open }));
    return details;
  }

  function swatches(label, colors, current, onPick) {
    const group = h("div", { class: "swatches", role: "group", "aria-label": label });
    for (const c of colors) {
      group.append(
        h("button", {
          class: `swatch${c === "transparent" ? " none" : ""}`,
          type: "button",
          style: c === "transparent" ? {} : { background: c },
          "aria-label": COLOR_NAMES[c] ?? c,
          "data-tip": COLOR_NAMES[c] ?? c,
          "aria-pressed": String(current === c),
          onclick: () => onPick(c),
        }),
      );
    }
    const custom = h("input", {
      type: "color",
      "aria-label": `Custom ${label.toLowerCase()}`,
      value: typeof current === "string" && /^#[0-9a-f]{6}$/i.test(current) ? current : "#888888",
      onchange: (e) => onPick(e.target.value),
    });
    group.append(h("label", { class: "swatch custom", "data-tip": "Custom colour" }, custom));
    return group;
  }

  function seg(label, options, current, onPick) {
    return h(
      "div",
      { class: "seg", role: "group", "aria-label": label },
      options.map(([value, text, ic]) =>
        h("button", { type: "button", "aria-pressed": String(current === value), "aria-label": text, "data-tip": text, onclick: () => onPick(value) }, ic ? icon(ic, "icon-s") : text),
      ),
    );
  }

  function numField(label, short, value, onCommit, { step = 1, min = -LIMITS.coord, max = LIMITS.coord, suffix = "" } = {}) {
    const input = h("input", {
      type: "text",
      inputmode: "decimal",
      value: value === MIXED ? "" : value === undefined ? "" : String(Math.round(value * 100) / 100),
      placeholder: value === MIXED ? "Mixed" : "",
      "aria-label": label,
      onkeydown: (e) => {
        if (e.key === "Enter") {
          commit();
          input.select();
        } else if (e.key === "Escape") {
          input.value = value === MIXED ? "" : String(Math.round(value * 100) / 100);
          input.removeAttribute("aria-invalid");
          editor.focus();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const v = Number.parseFloat(input.value);
          if (!Number.isFinite(v)) return;
          input.value = String(v + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
          commit();
        }
      },
      onchange: () => commit(),
    });
    function commit() {
      const raw = input.value.trim().replace(suffix, "");
      if (raw === "") return;
      const v = Number.parseFloat(raw);
      if (!Number.isFinite(v) || v < min || v > max) {
        input.setAttribute("aria-invalid", "true");
        input.title = `Enter a number between ${min} and ${max}`;
        return;
      }
      input.removeAttribute("aria-invalid");
      onCommit(v);
    }
    return h("label", { class: "num-field" }, h("span", { "aria-hidden": "true" }, short), input);
  }

  function render() {
    const list = els();
    body.replaceChildren();
    if (!list.length) {
      titleEl.textContent = "Board";
      renderBoard();
      return;
    }
    const defs = list.map((x) => editor.registry.get(x.type));
    titleEl.textContent = list.length === 1 ? defs[0]?.label ?? list[0].type : `${list.length} selected`;
    const single = list.length === 1 ? list[0] : null;
    const locked = list.every((x) => x.locked);
    if (locked) body.append(section(null, h("p", { class: "small muted" }, "Locked. Unlock to edit."), h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("arrange.lock") }, icon("unlock", "icon-s"), "Unlock")));
    if (single) renderIdentity(single);
    const connections = document.createDocumentFragment();
    const details = document.createDocumentFragment();
    if (single && editor.registry.get(single.type)?.bindable && single.type !== "frame") renderDiagram(single, connections, details);
    body.append(connections);
    renderStyle(list);
    if (list.some((x, i) => TEXT_TYPES(defs[i], x))) renderText(list.filter((x, i) => TEXT_TYPES(defs[i], x)));
    const conns = list.filter((x) => x.type === "connector");
    if (conns.length) renderConnector(conns);
    if (single?.type === "path") renderPath(single);
    if (single?.type === "polygon") body.append(section("Polygon", numField("Number of sides", "N", single.data.sides, (v) => apply("Change sides", () => ({ data: { sides: Math.round(v) } })), { min: 3, max: LIMITS.polygonSides })));
    if (single?.type === "image") renderImage(single);
    if (single?.type === "frame") renderFrame(single);
    body.append(details);
    if (single && !defs[0]?.derivedBounds) renderGeometry(single, defs[0]);
    renderArrange(list);
  }

  function renderBoard() {
    const meta = editor.store.meta;
    body.append(
      section(
        "Board",
        h("p", { class: "small muted" }, `${editor.store.elements.size} element${editor.store.elements.size === 1 ? "" : "s"}`),
        h("div", { class: "row" },
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.fit("all") }, icon("fit", "icon-s"), "Fit all"),
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("graph.inspect") }, icon("graph", "icon-s"), "Graph insights"),
        ),
      ),
      section(
        "Background",
        h(
          "div",
          { class: "swatches", role: "group", "aria-label": "Board background" },
          BOARD_BACKGROUNDS.map(([c, name]) =>
            h("button", {
              class: "swatch",
              type: "button",
              style: { background: c },
              "aria-label": name,
              "data-tip": name,
              "aria-pressed": String(meta.background === c),
              onclick: () => editor.transaction("Change background", (tx) => tx.setMeta({ background: c })),
            }),
          ),
          h(
            "label",
            { class: "swatch custom", "data-tip": "Custom colour" },
            h("input", { type: "color", "aria-label": "Custom background", value: meta.background, onchange: (e) => editor.transaction("Change background", (tx) => tx.setMeta({ background: e.target.value })) }),
          ),
        ),
        h("p", { class: "small muted" }, "The background belongs to this board and is used in exports. The app theme never changes it."),
      ),
      section(
        "Grid",
        seg("Grid style", [["dots", "Dots"], ["lines", "Lines"], ["none", "None"]], editor.prefs.grid, (v) => app.setPref("grid", v)),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: editor.prefs.snapToGrid, onchange: (e) => app.setPref("snapToGrid", e.target.checked) }), "Snap to grid"),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: editor.prefs.snapToObjects, onchange: (e) => app.setPref("snapToObjects", e.target.checked) }), "Snap to other objects"),
      ),
    );
  }

  function renderIdentity(single) {
    const input = h("input", {
      class: "input",
      value: single.name,
      placeholder: single.type === "frame" ? "Frame name" : "Optional name",
      maxlength: LIMITS.nameLength,
      "aria-label": "Name",
      onchange: (e) => apply("Rename", () => ({ name: e.target.value.slice(0, LIMITS.nameLength) })),
      onkeydown: (e) => {
        if (e.key === "Enter") e.target.blur();
      },
    });
    body.append(section(null, h("label", { class: "field" }, h("span", {}, "Name"), input)));
  }

  function renderGeometry(single, def) {
    const rot = Math.round(((normalizeAngle(single.rotation) * 180) / Math.PI) * 10) / 10;
    const setGeom = (key) => (v) => {
      if ((key === "w" || key === "h") && v < 0) return;
      apply("Change geometry", (cur) => {
        if (key === "w" || key === "h") {
          const sx = key === "w" && cur.w > 0 ? v / cur.w : 1;
          const sy = key === "h" && cur.h > 0 ? v / cur.h : 1;
          const patch = { [key]: v };
          if (cur.type === "path") patch.data = { points: cur.data.points.map((p, i) => (i % 2 ? p * sy : p * sx)) };
          if (cur.type === "freehand") patch.data = { points: cur.data.points.map((p, i) => (i % 3 === 0 ? p * sx : i % 3 === 1 ? p * sy : p)) };
          return patch;
        }
        return { [key]: v };
      });
    };
    body.append(
      section(
        "Position and size",
        h(
          "div",
          { class: "grid-2" },
          numField("X position", "X", single.x, setGeom("x")),
          numField("Y position", "Y", single.y, setGeom("y")),
          numField("Width", "W", single.w, setGeom("w"), { min: 0, max: LIMITS.size }),
          numField("Height", "H", single.h, setGeom("h"), { min: 0, max: LIMITS.size }),
          def?.rotatable !== false ? numField("Rotation in degrees", "°", rot, (v) => apply("Rotate", () => ({ rotation: normalizeAngle((v * Math.PI) / 180) })), { min: -3600, max: 3600 }) : null,
        ),
      ),
    );
  }

  function renderStyle(list) {
    const shapes = list.filter((x) => x.type !== "group");
    if (!shapes.length) return;
    const NO_FILL = new Set(["connector", "path", "freehand", "text", "image", "group", "actor"]);
    const hasFill = shapes.some((x) => !NO_FILL.has(x.type) || (x.type === "path" && x.data.closed));
    const hasStroke = shapes.some((x) => x.type !== "text");
    const stroke = common(shapes, (x) => x.style.stroke);
    const fill = common(shapes, (x) => x.style.fill);
    const width = common(shapes, (x) => x.style.strokeWidth);
    const dash = common(shapes, (x) => x.style.strokeStyle);
    const opacity = common(shapes, (x) => x.style.opacity);
    const sketch = common(shapes, (x) => x.style.sketch);
    const radiusCapable = shapes.filter((x) => ["rect", "service", "cache", "client", "mobile", "boundary", "image", "frame", "wire-window", "wire-button", "wire-input", "wire-image", "lifeline"].includes(x.type));
    const radius = common(radiusCapable, (x) => x.style.radius);
    const parts = [];
    if (hasStroke) parts.push(h("div", { class: "field" }, h("span", { class: "label" }, "Stroke"), swatches("Stroke colour", STROKES, stroke, (c) => setStyle("stroke", c))));
    if (hasFill) {
      parts.push(h("div", { class: "field" }, h("span", { class: "label" }, "Fill"), swatches("Fill colour", FILLS, fill, (c) => setStyle("fill", c))));
      const fs = common(shapes, (x) => x.style.fillStyle);
      parts.push(h("div", { class: "row" }, h("span", { class: "label grow" }, "Fill style"), seg("Fill style", [["solid", "Solid"], ["hatch", "Hatch"]], fs, (v) => setStyle("fillStyle", v))));
    }
    if (hasStroke) {
      parts.push(
        h("div", { class: "row" }, h("span", { class: "label grow" }, "Width"), seg("Stroke width", [[1, "1"], [2, "2"], [4, "4"], [8, "8"]], width, (v) => setStyle("strokeWidth", v)),
          h("div", { style: { width: "56px" } }, numField("Stroke width in pixels", "px", width, (v) => setStyle("strokeWidth", v), { min: 0, max: 64 }))),
        h("div", { class: "row" }, h("span", { class: "label grow" }, "Line"), seg("Stroke style", [["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]], dash, (v) => setStyle("strokeStyle", v))),
      );
    }
    if (radiusCapable.length) parts.push(h("div", { class: "row" }, h("span", { class: "label grow" }, "Corner radius"), h("div", { style: { width: "84px" } }, numField("Corner radius", "r", radius, (v) => setStyle("radius", v), { min: 0, max: 10_000 }))));
    const range = h("input", {
      class: "range",
      type: "range",
      min: 0,
      max: 100,
      step: 5,
      value: opacity === MIXED ? 100 : Math.round((opacity ?? 1) * 100),
      "aria-label": "Opacity",
      oninput: (e) => setStyle("opacity", Number(e.target.value) / 100, { coalesceKey: `opacity:${editor.selection.join()}`, remember: false }),
      onchange: (e) => {
        editor.history.seal();
        rememberDefault("opacity", Number(e.target.value) / 100);
      },
    });
    parts.push(h("div", { class: "field" }, h("span", { class: "label" }, `Opacity${opacity === MIXED ? " (mixed)" : ""}`), range));
    parts.push(h("label", { class: "check" }, h("input", { type: "checkbox", checked: sketch === true, onchange: (e) => setStyle("sketch", e.target.checked) }), "Sketch style lines"));
    body.append(section("Style", ...parts));
  }

  function renderText(list) {
    const fam = common(list, (x) => x.style.fontFamily);
    const size = common(list, (x) => x.style.fontSize);
    const weight = common(list, (x) => x.style.fontWeight);
    const italic = common(list, (x) => x.style.fontStyle);
    const align = common(list, (x) => x.style.textAlign);
    const valign = common(list, (x) => x.style.verticalAlign);
    const color = common(list, (x) => x.style.textColor);
    const applyText = (key, value) =>
      editor.transaction(`Change ${key}`, (tx) => {
        for (const item of list) {
          const cur = tx.get(item.id);
          if (!cur || cur.style[key] === value) continue;
          const next = { ...cur, style: { ...cur.style, [key]: value } };
          tx.update(item.id, { style: { [key]: value }, ...editor.sizeForText(next, next.text) });
        }
      });
    body.append(
      section(
        "Text",
        seg("Font", [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"]], fam, (v) => {
          applyText("fontFamily", v);
          rememberDefault("fontFamily", v);
        }),
        h(
          "div",
          { class: "row" },
          seg("Font size", [[14, "S"], [20, "M"], [28, "L"], [40, "XL"]], size, (v) => applyText("fontSize", v)),
          h("div", { class: "grow" }, numField("Font size", "pt", size, (v) => applyText("fontSize", v), { min: 4, max: 512 })),
        ),
        h(
          "div",
          { class: "row" },
          seg("Emphasis", [[700, "Bold"]], weight, () => applyText("fontWeight", weight === 700 ? 400 : 700)),
          seg("Italic", [["italic", "Italic"]], italic, () => applyText("fontStyle", italic === "italic" ? "normal" : "italic")),
        ),
        h(
          "div",
          { class: "row" },
          seg("Horizontal alignment", [["left", "Align left", "align-left"], ["center", "Align centre", "align-hcenter"], ["right", "Align right", "align-right"]], align, (v) => applyText("textAlign", v)),
          seg("Vertical alignment", [["top", "Top", "align-top"], ["middle", "Middle", "align-vcenter"], ["bottom", "Bottom", "align-bottom"]], valign, (v) => applyText("verticalAlign", v)),
        ),
        h("div", { class: "field" }, h("span", { class: "label" }, "Text colour"), swatches("Text colour", STROKES, color, (c) => applyText("textColor", c))),
      ),
    );
  }

  function renderConnector(conns) {
    const route = common(conns, (x) => x.data.route);
    const start = common(conns, (x) => x.data.arrowStart);
    const end = common(conns, (x) => x.data.arrowEnd);
    const kind = common(conns, (x) => x.data.edgeKind);
    const setData = (label, patch) =>
      editor.transaction(label, (tx) => {
        for (const c of conns) if (tx.get(c.id)) tx.update(c.id, { data: patch });
      });
    const heads = [["none", "None"], ["arrow", "Arrow"], ["triangle", "Triangle"], ["dot", "Dot"], ["bar", "Bar"], ["diamond", "Diamond"]];
    const select = (label, value, onPick, options) =>
      h(
        "label",
        { class: "field" },
        h("span", {}, label),
        h("select", { class: "select", onchange: (e) => onPick(e.target.value) }, value === MIXED ? h("option", { value: "", selected: true, disabled: true }, "Mixed") : null, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))),
      );
    body.append(
      section(
        "Connector",
        seg("Route", [["straight", "Straight"], ["orthogonal", "Elbow"], ["curved", "Curved"]], route, (v) => {
          setData("Change route", { route: v });
          editor.connectorDefaults = { ...editor.connectorDefaults, route: v };
          app.setPref("connectorRoute", v);
        }),
        h("div", { class: "grid-2" }, select("Start", start, (v) => setData("Change arrowhead", { arrowStart: v }), heads), select("End", end, (v) => setData("Change arrowhead", { arrowEnd: v }), heads)),
        select("Relationship", kind, (v) => setData("Change relationship", { edgeKind: v }), EDGE_KINDS.map((k) => [k, { generic: "Generic", request: "Request (sync)", event: "Event (async)", replication: "Replication / import", dependency: "Dependency" }[k]])),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => setData("Reset route", { waypoints: [] }), disabled: conns.every((c) => !c.data.waypoints.length) }, "Reset bends"),
          h("button", {
            class: "btn btn-outline btn-s",
            type: "button",
            onclick: () => editor.transaction("Reverse", (tx) => conns.forEach((c) => tx.update(c.id, { data: { start: c.data.end, end: c.data.start, arrowStart: c.data.arrowEnd, arrowEnd: c.data.arrowStart, waypoints: [...c.data.waypoints].reverse() } }))),
          }, "Reverse"),
          conns.length === 1 ? h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.editText(conns[0].id) }, "Label") : null,
        ),
      ),
    );
  }

  function renderPath(single) {
    body.append(
      section(
        "Line",
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: single.data.curved, onchange: () => editor.dispatch("path.toggle-curve") }), "Smooth curve"),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: single.data.closed, disabled: single.data.points.length < 6, onchange: () => editor.dispatch("path.toggle-closed") }), "Closed shape"),
        h("p", { class: "small muted" }, "Drag points to move them. Drag the small dots to add a point; Alt-click a point to remove it."),
      ),
    );
  }

  function renderImage(single) {
    const c = single.data.crop;
    const asset = editor.store.assets.get(single.data.assetId);
    const setCrop = (key) => (pct) => {
      const v = Math.max(0, Math.min(100, pct)) / 100;
      const crop = { ...c, [key]: v };
      if (key === "w" || key === "h") crop[key] = Math.max(0.01, Math.min(1 - crop[key === "w" ? "x" : "y"], v));
      else {
        crop.w = Math.min(crop.w, 1 - crop.x);
        crop.h = Math.min(crop.h, 1 - crop.y);
      }
      const ratio = asset ? (asset.height * crop.h) / (asset.width * crop.w) : single.h / single.w;
      apply("Crop image", () => ({ data: { crop }, h: single.w * ratio }));
    };
    body.append(
      section(
        "Image",
        asset ? h("p", { class: "small muted" }, `${asset.name} · ${asset.width}×${asset.height}px`) : h("p", { class: "small" }, "Image data is missing on this device."),
        h("div", { class: "grid-2" },
          numField("Crop left in percent", "L", c.x * 100, setCrop("x"), { min: 0, max: 99 }),
          numField("Crop top in percent", "T", c.y * 100, setCrop("y"), { min: 0, max: 99 }),
          numField("Visible width in percent", "W", c.w * 100, setCrop("w"), { min: 1, max: 100 }),
          numField("Visible height in percent", "H", c.h * 100, setCrop("h"), { min: 1, max: 100 }),
        ),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => apply("Reset crop", () => ({ data: { crop: { x: 0, y: 0, w: 1, h: 1 } }, h: asset ? single.w * (asset.height / asset.width) : single.h })) }, "Reset crop"),
          h("button", {
            class: "btn btn-outline btn-s",
            type: "button",
            onclick: async () => {
              const files = await pickFiles({ accept: "image/png,image/jpeg,image/webp,image/gif" });
              if (files[0]) editor.replaceImage(single.id, files[0]);
            },
          }, "Replace…"),
        ),
      ),
    );
  }

  function renderFrame(single) {
    body.append(
      section(
        "Frame",
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: single.data.clip, onchange: (e) => apply("Toggle clipping", () => ({ data: { clip: e.target.checked } })) }), "Clip content to frame"),
        h("p", { class: "small muted" }, `${editor.store.childrenOf(single.id).size} item${editor.store.childrenOf(single.id).size === 1 ? "" : "s"} inside. Frames are slides in presentation mode.`),
        h("div", { class: "row" },
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("app.export", { frameId: single.id }) }, icon("export", "icon-s"), "Export frame"),
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("frame.fit-content") }, "Fit to content"),
        ),
      ),
    );
  }

  function renderDiagram(single, connections, details) {
    const m = single.meta;
    const field = (label, key, attrs = {}) =>
      h(
        "label",
        { class: "field" },
        h("span", {}, label),
        h(attrs.multiline ? "textarea" : "input", {
          class: attrs.multiline ? "textarea" : "input",
          value: key === "tags" ? m.tags.join(", ") : m[key],
          placeholder: attrs.placeholder ?? "",
          maxlength: attrs.max ?? 200,
          rows: attrs.multiline ? 3 : undefined,
          onchange: (e) => {
            let v = e.target.value;
            if (key === "tags") v = v.split(",").map((t) => t.trim()).filter(Boolean).slice(0, LIMITS.tags).map((t) => t.slice(0, LIMITS.tagLength));
            if (key === "url" && v && !isSafeUrl(v)) {
              e.target.setAttribute("aria-invalid", "true");
              e.target.title = "Use an http, https or mailto link";
              return;
            }
            e.target.removeAttribute("aria-invalid");
            apply("Edit metadata", () => ({ meta: { [key]: v } }));
          },
        }),
      );
    const graph = buildGraph([...editor.store.elements.values()], (t) => editor.registry.get(t));
    const nb = graph.nodes.has(single.id) ? neighbours(graph, single.id) : { incoming: [], outgoing: [] };
    const highlight = (dir) => {
      const r = reachable(graph, single.id, dir);
      editor.setSelection([single.id, ...r.nodes, ...r.edges]);
      editor.announce(`${r.nodes.size} connected element${r.nodes.size === 1 ? "" : "s"} ${dir === "out" ? "downstream" : dir === "in" ? "upstream" : "in total"}`);
    };
    connections.append(
      section(
        "Connections",
        h("p", { class: "small muted" }, `${nb.incoming.length} incoming · ${nb.outgoing.length} outgoing`),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => highlight("in"), disabled: !nb.incoming.length }, "Upstream"),
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => highlight("out"), disabled: !nb.outgoing.length }, "Downstream"),
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => highlight("both"), disabled: !nb.outgoing.length && !nb.incoming.length }, "All"),
          h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("graph.impact"), disabled: !nb.outgoing.length && !nb.incoming.length }, "Impact"),
        ),
        h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("graph.inspect") }, icon("graph", "icon-s"), "Graph insights"),
      ),
    );
    details.append(
      section(
        "Details",
        field("Kind", "kind", { placeholder: "service, database, queue…", max: 64 }),
        field("Technology", "tech", { placeholder: "e.g. PostgreSQL 16" }),
        field("Tags", "tags", { placeholder: "comma separated" }),
        field("Link", "url", { placeholder: "https://", max: LIMITS.urlLength }),
        m.url && isSafeUrl(m.url) ? h("a", { href: m.url, target: "_blank", rel: "noopener noreferrer", class: "small" }, "Open link in a new tab") : null,
        field("Notes", "notes", { multiline: true, max: LIMITS.metaLength }),
      ),
    );
  }

  function renderArrange(list) {
    const cmd = (id, ic, label) => {
      const c = editor.commands.get(id);
      const ok = editor.commands.availability(editor, id) === true;
      return h("button", { class: "btn btn-icon btn-s", type: "button", "aria-label": label ?? c.label, "data-keys": c.keys?.[0], disabled: !ok, onclick: () => editor.dispatch(id) }, icon(ic, "icon-s"));
    };
    const rows = [];
    if (list.length > 1) {
      rows.push(
        h("div", { class: "row", role: "group", "aria-label": "Align" }, cmd("align.left", "align-left"), cmd("align.hcenter", "align-hcenter"), cmd("align.right", "align-right"), cmd("align.top", "align-top"), cmd("align.vcenter", "align-vcenter"), cmd("align.bottom", "align-bottom")),
        h("div", { class: "row", role: "group", "aria-label": "Distribute" }, cmd("align.distribute-h", "distribute-h"), cmd("align.distribute-v", "distribute-v"), cmd("align.tidy", "layout", "Tidy into grid")),
      );
    }
    rows.push(
      h(
        "div",
        { class: "row", role: "group", "aria-label": "Arrange" },
        cmd("arrange.front", "front"),
        cmd("arrange.back", "back"),
        cmd("arrange.flip-h", "flip-h"),
        list.length > 1 ? cmd("arrange.group", "group") : list[0].type === "group" ? cmd("arrange.ungroup", "group", "Ungroup") : null,
        cmd("arrange.lock", list.every((x) => x.locked) ? "unlock" : "lock", list.every((x) => x.locked) ? "Unlock" : "Lock"),
        cmd("edit.duplicate", "copy"),
        cmd("edit.delete", "trash"),
      ),
    );
    if (list.length > 1 && list.filter((x) => editor.registry.get(x.type)?.bindable).length >= 2) rows.push(h("button", { class: "btn btn-outline btn-s", type: "button", onclick: () => editor.dispatch("connect.selected") }, icon("connector", "icon-s"), "Connect in order"));
    body.append(section("Arrange", ...rows));
  }

  const schedule = () => {
    if (el.hidden) return;
    if (el.contains(document.activeElement) && document.activeElement !== el) {
      dirty = true;
      return;
    }
    render();
  };
  el.addEventListener("focusout", () => {
    setTimeout(() => {
      if (dirty && !el.contains(document.activeElement)) {
        dirty = false;
        render();
      }
    }, 0);
  });
  const offSel = editor.on("selection", () => {
    lastKey = editor.selection.join();
    dirty = false;
    if (!el.hidden) render();
  });
  const offChange = editor.on("change", (e) => {
    if (e.reset || e.changes.meta || editor.selection.some((id) => e.changes.elements.has(id)) || (!editor.selection.length && e.changes.elements.size)) schedule();
  });
  const offPrefs = editor.on("prefs", () => {
    if (!editor.selection.length) schedule();
  });
  const offRo = editor.on("readonly", () => schedule());
  render();

  return {
    el,
    refresh: render,
    dispose() {
      offSel();
      offChange();
      offPrefs();
      offRo();
    },
    get key() {
      return lastKey;
    },
  };
}

