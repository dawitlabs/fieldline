import { center } from "./geometry/bounds.js";
import { normalizeAngle } from "./geometry/vec.js";
import { ClipboardController } from "./clipboard.js";
import { flipElement, rotateElement } from "./scene/transform.js";
import {
  alignElements,
  collectForCopy,
  deleteElements,
  groupElements,
  insertClones,
  moveElements,
  movingSet,
  replaceElements,
  selectionRoots,
  setHidden,
  setLocked,
  txView,
  ungroupElements,
} from "./state/operations.js";
import { reorder } from "./state/order.js";
import { normalizeElement } from "./state/schema.js";

const hasSelection = (e) => (e.selection.length ? true : "Select something first");
const hasMulti = (n) => (e) => (e.selection.length >= n ? true : `Select at least ${n} elements`);

/** Registers the editor's built-in commands. UI-level commands (export, dialogs) live in the app. */
export function registerBuiltinCommands(editor) {
  const clipboard = new ClipboardController(editor);
  editor.clipboard = clipboard;
  const c = (cmd) => editor.commands.register(cmd);
  const sel = () => editor.getSelection();
  const roots = () => selectionRoots(txView(editor.store), sel());

  c({ id: "edit.undo", label: "Undo", category: "Edit", keys: ["Mod+Z"], mutates: true, when: (e) => e.history.canUndo() || "Nothing to undo", run: (e) => e.undo() });
  c({ id: "edit.redo", label: "Redo", category: "Edit", keys: ["Mod+Shift+Z", "Mod+Y"], mutates: true, when: (e) => e.history.canRedo() || "Nothing to redo", run: (e) => e.redo() });
  c({
    id: "edit.delete",
    label: "Delete",
    category: "Edit",
    aliases: ["remove"],
    keys: ["Delete", "Backspace"],
    mutates: true,
    when: hasSelection,
    run: (e) => e.transaction("Delete", (tx, env) => deleteElements(tx, env, roots()), { select: [] }),
  });
  c({
    id: "edit.duplicate",
    label: "Duplicate",
    category: "Edit",
    keys: ["Mod+D"],
    mutates: true,
    when: hasSelection,
    run: (e) => {
      const copied = collectForCopy(txView(e.store), sel());
      return e.transaction("Duplicate", (tx, env) => insertClones(tx, env, copied, { dx: 16, dy: 16 }), {
        select: (created) => selectionRoots(txView(e.store), created.map((x) => x.id)),
      });
    },
  });
  c({
    id: "edit.select-all",
    label: "Select all",
    category: "Edit",
    keys: ["Mod+A"],
    run: (e) => {
      const scope = e.focusGroupId;
      const ids = [...e.store.childrenOf(scope)].filter((id) => {
        const el = e.store.get(id);
        return el && !e.isEffectivelyHidden(el) && !e.isEffectivelyLocked(el);
      });
      e.setSelection(ids);
    },
  });
  c({ id: "edit.select-none", label: "Deselect", category: "Edit", run: (e) => e.setSelection([]) });
  c({
    id: "edit.select-inverse",
    label: "Invert selection",
    category: "Edit",
    run: (e) => {
      const current = new Set(e.selection);
      e.setSelection([...e.store.childrenOf(e.focusGroupId)].filter((id) => !current.has(id) && !e.store.get(id).locked && !e.store.get(id).hidden));
    },
  });
  c({
    id: "edit.select-same-type",
    label: "Select same type",
    category: "Edit",
    when: hasSelection,
    run: (e) => {
      const types = new Set(e.getSelectedElements().map((el) => el.type));
      e.setSelection([...e.store.elements.values()].filter((el) => types.has(el.type) && !el.hidden && !el.locked).map((el) => el.id));
    },
  });
  c({
    id: "edit.select-same-style",
    label: "Select same style",
    category: "Edit",
    when: hasSelection,
    run: (e) => {
      const ref = e.getSelectedElements()[0].style;
      const same = (s) => s.stroke === ref.stroke && s.fill === ref.fill && s.strokeWidth === ref.strokeWidth && s.strokeStyle === ref.strokeStyle;
      e.setSelection([...e.store.elements.values()].filter((el) => same(el.style) && !el.hidden && !el.locked).map((el) => el.id));
    },
  });
  c({ id: "edit.copy", label: "Copy", category: "Edit", when: hasSelection, run: () => clipboard.copyToSystem(false) });
  c({ id: "edit.cut", label: "Cut", category: "Edit", mutates: true, when: hasSelection, run: () => clipboard.copyToSystem(true) });
  c({
    id: "edit.paste",
    label: "Paste",
    category: "Edit",
    mutates: true,
    run: async () => {
      let text = null;
      try {
        text = await navigator.clipboard.readText();
      } catch {
        text = null;
      }
      if (!clipboard.paste(text ?? clipboard.memory) && text && !text.includes("fieldline/clipboard")) pastePlainText(editor, text);
    },
  });
  c({ id: "edit.copy-style", label: "Copy style", category: "Edit", keys: ["Mod+Alt+C"], when: hasSelection, run: () => clipboard.copyStyle() });
  c({ id: "edit.paste-style", label: "Paste style", category: "Edit", keys: ["Mod+Alt+V"], mutates: true, when: (e) => (clipboard.style ? hasSelection(e) : "Copy a style first"), run: () => clipboard.pasteStyle() });
  c({
    id: "edit.text",
    label: "Edit text",
    category: "Edit",
    keys: ["Enter"],
    mutates: true,
    when: (e) => (e.selection.length === 1 ? true : "Select one element"),
    run: (e) => {
      const el = e.getSelectedElements()[0];
      if (el.type === "group") {
        e.focusGroupId = el.id;
        const first = [...e.store.childrenOf(el.id)][0];
        if (first) e.setSelection([first]);
        return;
      }
      e.editText(el.id, { selectAll: true });
    },
  });

  c({ id: "arrange.group", label: "Group", category: "Arrange", keys: ["Mod+G"], mutates: true, when: hasMulti(2), run: (e) => e.transaction("Group", (tx, env) => groupElements(tx, env, roots()), { select: (g) => [g.id] }) });
  c({
    id: "arrange.ungroup",
    label: "Ungroup",
    category: "Arrange",
    keys: ["Mod+Shift+G"],
    mutates: true,
    when: (e) => (e.getSelectedElements().some((el) => el.type === "group") ? true : "Select a group"),
    run: (e) => e.transaction("Ungroup", (tx, env) => ungroupElements(tx, env, sel()), { select: (ids) => ids }),
  });
  for (const [mode, label, key] of [
    ["front", "Bring to front", "Mod+Shift+]"],
    ["forward", "Bring forward", "Mod+]"],
    ["backward", "Send backward", "Mod+["],
    ["back", "Send to back", "Mod+Shift+["],
  ]) {
    c({ id: `arrange.${mode}`, label, category: "Arrange", keys: [key], mutates: true, when: hasSelection, run: (e) => e.transaction(label, (tx) => reorder(tx, sel(), mode)) });
  }
  c({
    id: "arrange.lock",
    label: "Lock or unlock",
    category: "Arrange",
    aliases: ["unlock"],
    keys: ["Mod+Shift+L"],
    mutates: true,
    when: hasSelection,
    run: (e) => {
      const lock = !e.getSelectedElements().every((el) => el.locked);
      e.transaction(lock ? "Lock" : "Unlock", (tx) => setLocked(tx, sel(), lock));
      e.renderer.invalidate("overlay");
    },
  });
  c({
    id: "arrange.hide",
    label: "Hide",
    category: "Arrange",
    keys: ["Mod+Shift+H"],
    mutates: true,
    when: hasSelection,
    run: (e) => e.transaction("Hide", (tx) => setHidden(tx, sel(), true), { select: [] }),
  });
  c({
    id: "arrange.show-all",
    label: "Show all hidden",
    category: "Arrange",
    mutates: true,
    run: (e) => e.transaction("Show all", (tx) => setHidden(tx, [...e.store.elements.values()].filter((el) => el.hidden).map((el) => el.id), false)),
  });
  for (const [mode, label, key] of [
    ["left", "Align left", "Alt+A"],
    ["hcenter", "Align horizontal centers", "Alt+H"],
    ["right", "Align right", "Alt+D"],
    ["top", "Align top", "Alt+W"],
    ["vcenter", "Align vertical centers", "Alt+V"],
    ["bottom", "Align bottom", "Alt+S"],
    ["distribute-h", "Distribute horizontally", "Alt+Shift+H"],
    ["distribute-v", "Distribute vertically", "Alt+Shift+V"],
  ]) {
    c({
      id: `align.${mode}`,
      label,
      category: "Align",
      keys: [key],
      mutates: true,
      when: hasMulti(mode.startsWith("distribute") ? 3 : 2),
      run: (e) => e.transaction(label, (tx, env) => alignElements(tx, env, sel(), mode, (el) => e.scene.bounds(el.id))),
    });
  }
  c({
    id: "align.tidy",
    label: "Tidy into grid",
    category: "Align",
    mutates: true,
    when: hasMulti(2),
    run: (e) => e.dispatch("layout.grid"),
  });
  c({
    id: "arrange.match-width",
    label: "Match width",
    category: "Align",
    mutates: true,
    when: hasMulti(2),
    run: (e) => {
      const [first, ...rest] = e.getSelectedElements().filter((el) => !e.registry.get(el.type)?.derivedBounds);
      if (!first) return;
      e.transaction("Match width", (tx) => rest.forEach((el) => !el.locked && tx.update(el.id, { w: first.w })));
    },
  });
  c({
    id: "arrange.match-height",
    label: "Match height",
    category: "Align",
    mutates: true,
    when: hasMulti(2),
    run: (e) => {
      const [first, ...rest] = e.getSelectedElements().filter((el) => !e.registry.get(el.type)?.derivedBounds);
      if (!first) return;
      e.transaction("Match height", (tx) => rest.forEach((el) => !el.locked && tx.update(el.id, { h: first.h })));
    },
  });

  const transformSelection = (label, fn) => (e) => {
    const ids = movingSet(txView(e.store), sel());
    const pivot = center(e.selectionBounds());
    const next = [...ids].map((id) => e.store.get(id)).filter((el) => el && !el.locked).map((el) => fn(el, pivot));
    e.transaction(label, (tx) => replaceElements(tx, next));
  };
  c({ id: "arrange.flip-h", label: "Flip horizontal", category: "Arrange", keys: ["Shift+H"], mutates: true, when: hasSelection, run: transformSelection("Flip horizontal", (el, p) => flipElement(el, "x", p)) });
  c({ id: "arrange.flip-v", label: "Flip vertical", category: "Arrange", keys: ["Shift+V"], mutates: true, when: hasSelection, run: transformSelection("Flip vertical", (el, p) => flipElement(el, "y", p)) });
  c({ id: "arrange.rotate-cw", label: "Rotate 90° clockwise", category: "Arrange", keys: ["Shift+R"], mutates: true, when: hasSelection, run: transformSelection("Rotate", (el, p) => rotateElement(el, Math.PI / 2, p)) });
  c({ id: "arrange.rotate-ccw", label: "Rotate 90° counter-clockwise", category: "Arrange", keys: ["Alt+Shift+R"], mutates: true, when: hasSelection, run: transformSelection("Rotate", (el, p) => rotateElement(el, -Math.PI / 2, p)) });
  c({
    id: "arrange.reset-rotation",
    label: "Reset rotation",
    category: "Arrange",
    mutates: true,
    when: hasSelection,
    run: (e) => e.transaction("Reset rotation", (tx) => sel().forEach((id) => tx.get(id)?.rotation && tx.update(id, { rotation: normalizeAngle(0) }))),
  });

  for (const [dir, dx, dy] of [
    ["left", -1, 0],
    ["right", 1, 0],
    ["up", 0, -1],
    ["down", 0, 1],
  ]) {
    const key = { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown" }[dir];
    c({
      id: `arrange.nudge-${dir}`,
      label: `Nudge ${dir}`,
      category: "Arrange",
      keys: [key],
      palette: false,
      mutates: true,
      when: hasSelection,
      run: (e) => e.transaction("Nudge", (tx) => moveElements(tx, roots(), dx, dy), { coalesceKey: "nudge" }),
    });
    c({
      id: `arrange.nudge-${dir}-large`,
      label: `Nudge ${dir} by 10`,
      category: "Arrange",
      keys: [`Shift+${key}`],
      palette: false,
      mutates: true,
      when: hasSelection,
      run: (e) => e.transaction("Nudge", (tx) => moveElements(tx, roots(), dx * 10, dy * 10), { coalesceKey: "nudge" }),
    });
    c({
      id: `arrange.resize-${dir}`,
      label: `Resize ${dir === "left" || dir === "up" ? "smaller" : "larger"} (${dx ? "width" : "height"})`,
      category: "Arrange",
      keys: [`Alt+${key}`],
      palette: false,
      mutates: true,
      when: hasSelection,
      run: (e) =>
        e.transaction(
          "Resize",
          (tx) => {
            for (const el of e.getSelectedElements()) {
              if (el.locked || e.registry.get(el.type)?.derivedBounds || e.registry.get(el.type)?.resizable === false) continue;
              tx.update(el.id, { w: Math.max(1, el.w + dx * 10), h: Math.max(1, el.h + dy * 10) });
            }
          },
          { coalesceKey: "resize-key" },
        ),
    });
  }

  c({ id: "view.zoom-in", label: "Zoom in", category: "View", keys: ["Mod+=", "Mod++", "="], run: (e) => e.zoomBy(1.25) });
  c({ id: "view.zoom-out", label: "Zoom out", category: "View", keys: ["Mod+-", "-"], run: (e) => e.zoomBy(0.8) });
  c({ id: "view.zoom-reset", label: "Zoom to 100%", category: "View", keys: ["Mod+0"], run: (e) => e.zoomBy(1 / e.camera.zoom) });
  c({ id: "view.fit-all", label: "Zoom to fit all", category: "View", keys: ["Shift+1"], run: (e) => e.fit("all") });
  c({ id: "view.fit-selection", label: "Zoom to selection", category: "View", keys: ["Shift+2"], when: hasSelection, run: (e) => e.fit("selection") });
  c({
    id: "view.toggle-grid",
    label: "Toggle grid",
    category: "View",
    keys: ["Mod+'"],
    run: (e) => {
      e.prefs = { ...e.prefs, grid: e.prefs.grid === "none" ? "dots" : "none" };
      e.renderer.invalidate("scene");
      e.emit("prefs", e.prefs);
    },
  });
  c({
    id: "view.toggle-snap",
    label: "Toggle snapping to objects",
    category: "View",
    run: (e) => {
      e.prefs = { ...e.prefs, snapToObjects: !e.prefs.snapToObjects };
      e.emit("prefs", e.prefs);
    },
  });
  c({
    id: "view.toggle-grid-snap",
    label: "Toggle snapping to grid",
    category: "View",
    run: (e) => {
      e.prefs = { ...e.prefs, snapToGrid: !e.prefs.snapToGrid };
      e.emit("prefs", e.prefs);
    },
  });

  c({
    id: "select.next",
    label: "Select next element",
    category: "Selection",
    keys: ["n"],
    run: (e) => cycle(e, 1),
  });
  c({
    id: "select.previous",
    label: "Select previous element",
    category: "Selection",
    keys: ["Shift+N"],
    run: (e) => cycle(e, -1),
  });
  c({
    id: "select.parent",
    label: "Select parent group or frame",
    category: "Selection",
    when: (e) => (e.getSelectedElements()[0]?.parentId ? true : "The selection has no parent"),
    run: (e) => {
      const parent = e.getSelectedElements()[0].parentId;
      if (e.focusGroupId === parent) e.focusGroupId = null;
      e.setSelection([parent]);
    },
  });

  c({
    id: "connect.selected",
    label: "Connect selected elements",
    category: "Diagram",
    aliases: ["link", "arrow between"],
    keys: ["Alt+C"],
    mutates: true,
    when: (e) => {
      const els = e.getSelectedElements().filter((el) => e.registry.get(el.type)?.bindable);
      return els.length >= 2 ? true : "Select two or more shapes";
    },
    run: (e) => {
      const els = e.selection.map((id) => e.store.get(id)).filter((el) => el && e.registry.get(el.type)?.bindable);
      const created = [];
      const r = e.transaction("Connect", (tx, env) => {
        for (let i = 0; i < els.length - 1; i++) {
          const el = env.editor.createConnectorProps(els[i].id, els[i + 1].id);
          created.push(tx.create(el));
        }
        return created;
      });
      if (r.ok) e.setSelection(created.map((x) => x.id));
    },
  });

  c({
    id: "path.toggle-curve",
    label: "Toggle smooth curve",
    category: "Diagram",
    mutates: true,
    when: (e) => (e.getSelectedElements().some((el) => el.type === "path") ? true : "Select a line"),
    run: (e) => e.transaction("Toggle curve", (tx) => e.getSelectedElements().forEach((el) => el.type === "path" && tx.update(el.id, { data: { curved: !el.data.curved } }))),
  });
  c({
    id: "path.toggle-closed",
    label: "Toggle closed shape",
    category: "Diagram",
    mutates: true,
    when: (e) => (e.getSelectedElements().some((el) => el.type === "path" && el.data.points.length >= 6) ? true : "Select a line with three or more points"),
    run: (e) => e.transaction("Toggle closed", (tx) => e.getSelectedElements().forEach((el) => el.type === "path" && el.data.points.length >= 6 && tx.update(el.id, { data: { closed: !el.data.closed } }))),
  });

  const insertables = ["rect", "ellipse", "diamond", "pill", "sticky", "text", "frame", "service", "database", "cache", "queue", "gateway", "client", "mobile", "external", "storage", "actor", "boundary", "lifeline"];
  for (const type of insertables) {
    const def = editor.registry.get(type);
    c({
      id: `insert.${type}`,
      label: `Insert ${def.label.toLowerCase()}`,
      category: "Insert",
      aliases: [type, def.category],
      mutates: true,
      run: (e) => insertAtCenter(e, type),
    });
  }

  for (const tool of ["select", "hand", "rect", "ellipse", "diamond", "connector", "arrow", "line", "pen", "highlighter", "eraser", "text", "sticky", "frame"]) {
    const t = editor.tools.get(tool) ?? null;
    const key = { select: "v", hand: "h", rect: "r", ellipse: "o", diamond: "d", connector: "c", arrow: "a", line: "l", pen: "p", highlighter: "m", eraser: "e", text: "t", sticky: "s", frame: "f" }[tool];
    c({
      id: `tool.${tool}`,
      label: `${t?.label ?? tool[0].toUpperCase() + tool.slice(1)} tool`,
      category: "Tools",
      keys: [key],
      mutates: !["select", "hand"].includes(tool),
      run: (e) => e.setTool(tool),
    });
  }
}

function cycle(e, dir) {
  const order = e.store.paintOrder().filter((id) => {
    const el = e.store.get(id);
    return el && el.parentId === (e.focusGroupId ?? null) && !el.hidden && !el.locked;
  });
  if (!order.length) return;
  const cur = e.selection.length ? order.indexOf(e.selection[e.selection.length - 1]) : -1;
  const next = order[(cur + dir + order.length) % order.length];
  e.setSelection([next]);
  const b = e.scene.bounds(next);
  const vb = e.viewportWorldBounds();
  if (b.minX < vb.minX || b.maxX > vb.maxX || b.minY < vb.minY || b.maxY > vb.maxY) e.centerOn(center(b));
}

/** Inserts an element of `type` at the center of the visible canvas (keyboard-only creation). */
export function insertAtCenter(e, type, props = {}, { edit = true } = {}) {
  const r = e.visibleRect();
  const c = e.screenToWorld({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const d = e.registry.get(type).defaults();
  const w = props.w ?? d.w ?? 120;
  const h = props.h ?? d.h ?? 80;
  const offset = (e.store.elements.size % 6) * 12;
  const result = e.createElement(type, { x: c.x - w / 2 + offset, y: c.y - h / 2 + offset, w, h, ...props });
  if (edit && result.ok && (type === "text" || type === "sticky")) e.editText(result.value.id);
  return result;
}

export function pastePlainText(editor, text) {
  const t = text.slice(0, 50_000);
  if (!t.trim()) return;
  const base = normalizeElement({ type: "text", id: "x", text: t, style: editor.defaultStyleFor("text") }, editor.registry);
  insertAtCenter(editor, "text", { text: t, ...editor.sizeForText(base, t) }, { edit: false });
}
