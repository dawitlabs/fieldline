import { h, icon, pickFiles } from "./dom.js";

const SHAPES = [
  ["rect", "rect", "Rectangle", "r"],
  ["ellipse", "ellipse", "Ellipse", "o"],
  ["diamond", "diamond", "Diamond", "d"],
  ["triangle", "triangle", "Triangle"],
  ["polygon", "polygon", "Polygon"],
  ["pill", "pill", "Terminal"],
  ["parallelogram", "parallelogram", "Input / output"],
  ["document", "document", "Document"],
];
const PENS = [
  ["pen", "pen", "Pen", "p"],
  ["highlighter", "highlighter", "Highlighter", "m"],
];

/**
 * Tool rail (desktop) and tool tray (mobile). Grouped tools open a flyout and remember the last
 * choice. Arrow keys move between rail buttons (roving focus inside one toolbar tab stop).
 */
export function mountToolbar(app, view) {
  const editor = view.editor;
  const buttons = new Map();
  let shapeChoice = "rect";
  let penChoice = "pen";
  let flyout = null;

  const closeFlyout = () => {
    flyout?.remove();
    flyout = null;
    document.removeEventListener("pointerdown", onOutside, true);
  };
  const onOutside = (e) => {
    if (flyout && !flyout.contains(e.target) && !e.target.closest?.(".has-flyout")) closeFlyout();
  };

  const toolButton = (toolId, iconName, label, key, { group = null, onclick } = {}) => {
    const b = h(
      "button",
      {
        class: `btn btn-icon tool-btn${group ? " has-flyout" : ""}`,
        type: "button",
        "aria-label": label,
        "aria-pressed": "false",
        "data-tool": toolId,
        "data-keys": key ? key : undefined,
        "data-tip-place": "right",
        "data-shortcut": key ? key.toUpperCase() : undefined,
        "aria-haspopup": group ? "true" : undefined,
        tabindex: "-1",
        onclick: onclick ?? (() => editor.setTool(toolId)),
        oncontextmenu: group
          ? (e) => {
              e.preventDefault();
              openFlyout(b, group);
            }
          : undefined,
        onpointerdown: group
          ? () => {
              b._hold = setTimeout(() => openFlyout(b, group), 380);
            }
          : undefined,
        onpointerup: group ? () => clearTimeout(b._hold) : undefined,
        onpointerleave: group ? () => clearTimeout(b._hold) : undefined,
      },
      icon(iconName),
      group ? h("span", { class: "flyout-hint" }) : null,
    );
    return b;
  };

  function openFlyout(anchor, group) {
    closeFlyout();
    const list = group === "shapes" ? SHAPES : PENS;
    flyout = h(
      "div",
      { class: "flyout", role: "menu", "aria-label": group === "shapes" ? "Shapes" : "Pens" },
      h("div", { class: "flyout-title" }, group === "shapes" ? "Shapes" : "Draw"),
      list.map(([tool, ic, label, key]) =>
        h(
          "button",
          {
            class: `btn btn-icon${editor.toolId === tool ? " is-active" : ""}`,
            type: "button",
            role: "menuitem",
            "aria-label": label,
            "data-keys": key,
            onclick: () => {
              if (group === "shapes") shapeChoice = tool;
              else penChoice = tool;
              editor.setTool(tool);
              closeFlyout();
              editor.focus();
            },
          },
          icon(ic),
        ),
      ),
    );
    view.el.append(flyout);
    const r = anchor.getBoundingClientRect();
    const host = view.el.getBoundingClientRect();
    flyout.style.left = `${r.right - host.left + 8}px`;
    flyout.style.top = `${Math.max(8, r.top - host.top - 8)}px`;
    if (r.right + 8 + 160 > innerWidth) {
      flyout.style.left = `${Math.max(8, r.left - host.left)}px`;
      flyout.style.top = `${r.top - host.top - flyout.offsetHeight - 8}px`;
    }
    flyout.querySelector("button")?.focus();
    flyout.addEventListener("keydown", (e) => {
      const items = [...flyout.querySelectorAll("button")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "Escape") {
        closeFlyout();
        anchor.focus();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        items[(i + 1) % items.length].focus();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i - 1 + items.length) % items.length].focus();
      }
    });
    setTimeout(() => document.addEventListener("pointerdown", onOutside, true), 0);
  }

  const insertImage = async () => {
    const files = await pickFiles({ accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true });
    if (files.length) editor.importImages(files);
  };

  const build = (mobile) => {
    const add = (b) => {
      if (!mobile) buttons.set(b, b.dataset.tool);
      return b;
    };
    const shapeBtn = add(toolButton("shapes", "rect", "Shapes", null, { group: "shapes", onclick: () => editor.setTool(shapeChoice) }));
    const penBtn = add(toolButton("pens", "pen", "Draw", null, { group: "pens", onclick: () => editor.setTool(penChoice) }));
    const els = [
      add(toolButton("select", "select", "Select", "v")),
      add(toolButton("hand", "hand", "Hand", "h")),
      h("span", { class: "sep" }),
      shapeBtn,
      add(toolButton("connector", "connector", "Connector", "c")),
      add(toolButton("arrow", "arrow", "Arrow", "a")),
      add(toolButton("line", "line", "Line", "l")),
      penBtn,
      add(toolButton("eraser", "eraser", "Eraser", "e")),
      h("span", { class: "sep" }),
      add(toolButton("text", "text", "Text", "t")),
      add(toolButton("sticky", "sticky", "Sticky note", "s")),
      add(toolButton("frame", "frame", "Frame", "f")),
      add(toolButton("image", "image", "Insert image", null, { onclick: insertImage })),
      h("span", { class: "sep" }),
      add(toolButton("components", "components", "Components", null, { onclick: () => editor.dispatch("view.toggle-components") })),
    ];
    if (mobile) {
      els.push(
        h(
          "button",
          { class: "btn btn-icon", type: "button", "aria-label": "Outline", onclick: () => editor.dispatch("view.toggle-outline") },
          icon("layers"),
        ),
        h("button", { class: "btn btn-icon", type: "button", "aria-label": "Properties", onclick: () => editor.dispatch("view.toggle-inspector") }, icon("inspector")),
      );
    }
    return { els, shapeBtn, penBtn };
  };

  const railParts = build(false);
  const rail = h("nav", { class: "float rail", role: "toolbar", "aria-label": "Tools", "aria-orientation": "vertical" }, railParts.els);
  const trayParts = build(true);
  const tray = h("nav", { class: "tray", role: "toolbar", "aria-label": "Tools" }, trayParts.els);
  const firstRail = rail.querySelector("button");
  if (firstRail) firstRail.tabIndex = 0;

  rail.addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = [...rail.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    let j = i;
    if (e.key === "ArrowDown") j = (i + 1) % items.length;
    if (e.key === "ArrowUp") j = (i - 1 + items.length) % items.length;
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = items.length - 1;
    e.preventDefault();
    items.forEach((b) => (b.tabIndex = -1));
    items[j].tabIndex = 0;
    items[j].focus();
  });
  for (const b of tray.querySelectorAll("button")) b.tabIndex = 0;

  const sync = ({ id }) => {
    const isShape = SHAPES.some(([t]) => t === id);
    const isPen = PENS.some(([t]) => t === id);
    if (isShape) shapeChoice = id;
    if (isPen) penChoice = id;
    for (const parts of [railParts, trayParts]) {
      parts.shapeBtn.querySelector("use").setAttribute("href", `#i-${SHAPES.find(([t]) => t === shapeChoice)[1]}`);
      parts.penBtn.querySelector("use").setAttribute("href", `#i-${PENS.find(([t]) => t === penChoice)[1]}`);
    }
    for (const container of [rail, tray]) {
      for (const b of container.querySelectorAll("[data-tool]")) {
        const t = b.dataset.tool;
        const active = t === id || (t === "shapes" && isShape) || (t === "pens" && isPen);
        b.setAttribute("aria-pressed", String(active));
      }
    }
  };
  const off = editor.on("tool", sync);
  sync({ id: editor.toolId });

  const syncReadOnly = () => {
    for (const container of [rail, tray]) {
      for (const b of container.querySelectorAll("[data-tool]")) {
        const t = b.dataset.tool;
        b.disabled = editor.readOnly && !["select", "hand", "components"].includes(t);
      }
    }
  };
  const offRo = editor.on("readonly", syncReadOnly);

  return {
    el: rail,
    extra: [tray],
    dispose() {
      off();
      offRo();
      closeFlyout();
    },
  };
}
