import { contains, fromRect } from "../../geometry/bounds.js";
import { normalizeElement } from "../../state/schema.js";
import { snapPoint } from "../snapping.js";

const PREVIEW_ID = "fl-preview";

/** Rectangle from two corners with Shift (square) and Alt (from center) modifiers. */
export function dragRect(a, b, { square = false, fromCenter = false } = {}) {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const s = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * s;
    dy = Math.sign(dy || 1) * s;
  }
  if (fromCenter) return { x: a.x - Math.abs(dx), y: a.y - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 };
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
}

function finish(editor) {
  if (!editor.prefs.keepToolActive && !editor.toolLocked) editor.setTool("select");
}

/**
 * Drag-to-size creation tool for a box shape type. A click without drag places the type's
 * default size centered on the pointer.
 */
export function boxTool(type, { id = type, label, key, icon } = {}) {
  return {
    id,
    label,
    key,
    icon,
    shapeType: type,
    create(editor, controller) {
      let g = null;
      const tool = {
        cursor: "crosshair",
        onHover(e) {
          const s = snapPoint(editor, e.world, new Set(), { disabled: e.mod });
          editor.overlayState = { guides: s.guides };
          editor.renderer.invalidate("overlay");
        },
        onDown(e) {
          g = { start: snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, down: e, dragging: false };
        },
        onMove(e) {
          if (!g) return;
          if (!g.dragging && Math.hypot(e.screen.x - g.down.screen.x, e.screen.y - g.down.screen.y) <= controller.dragThreshold(e)) return;
          g.dragging = true;
          const s = snapPoint(editor, e.world, new Set(), { disabled: e.mod });
          const r = dragRect(g.start, s.p, { square: e.shift, fromCenter: e.alt });
          g.rect = r;
          const def = editor.registry.get(type);
          const d = def.defaults();
          const preview = normalizeElement(
            { ...d, type, id: PREVIEW_ID, x: r.x, y: r.y, w: r.w, h: r.h, style: { ...(d.style ?? {}), ...editor.defaultStyleFor(type) } },
            editor.registry,
          );
          editor.setPreview(new Map([[PREVIEW_ID, preview]]));
          editor.overlayState = { guides: s.guides, measure: { at: { x: r.x + r.w / 2, y: r.y + r.h }, text: `${Math.round(r.w)} × ${Math.round(r.h)}` } };
          editor.renderer.invalidate("overlay");
        },
        onUp() {
          if (!g) return;
          const gesture = g;
          g = null;
          editor.clearPreview();
          editor.overlayState = {};
          const def = editor.registry.get(type);
          const d = def.defaults();
          let rect = gesture.rect;
          if (!gesture.dragging || !rect || rect.w < 2 || rect.h < 2) {
            const w = d.w ?? 120;
            const h = d.h ?? 80;
            rect = { x: gesture.start.x - w / 2, y: gesture.start.y - h / 2, w, h };
          }
          const result = editor.createElement(type, rect);
          if (result.ok && type === "frame") adoptIntoFrame(editor, result.value);
          if (result.ok && def.editableText && !gesture.dragging && (type === "sticky" || type === "text")) {
            editor.textEditor.open(editor.store.get(result.value.id), { createdEntry: editor.history.undoStack.at(-1) });
          }
          finish(editor);
        },
        onCancel() {
          g = null;
          editor.clearPreview();
        },
      };
      return tool;
    },
  };
}

/** After creating a frame, elements at the root fully inside it become its children (same undo step). */
function adoptIntoFrame(editor, frame) {
  const fb = fromRect(frame.x, frame.y, frame.w, frame.h);
  const inside = [];
  for (const id of editor.scene.query(fb)) {
    const el = editor.store.get(id);
    if (!el || el.id === frame.id || el.parentId !== null || el.type === "connector") continue;
    if (contains(fb, editor.scene.bounds(id))) inside.push(el);
  }
  if (!inside.length) return;
  editor.transaction("Add frame", (tx) => {
    inside.sort((a, b) => a.z - b.z).forEach((el, i) => tx.update(el.id, { parentId: frame.id, z: i * 1024 }));
  });
  editor.history.mergeLast(2, "Add frame");
}

/** Click-to-place tool for text: creates an empty text element and opens the editor. */
export const textTool = {
  id: "text",
  label: "Text",
  key: "t",
  create(editor) {
    return {
      cursor: "text",
      onDown(e) {
        const hit = editor.hitTest(e.world, { tolerancePx: 6, filter: (el) => Boolean(editor.registry.get(el.type)?.editableText) });
        if (hit) {
          editor.editText(hit.el.id);
          finish(editor);
          return;
        }
        const style = editor.defaultStyleFor("text");
        const fontSize = editor.registry.get("text").defaults().style.fontSize;
        const r = editor.createElement("text", { x: e.world.x, y: e.world.y - fontSize * 0.65, text: "", style });
        if (r.ok) editor.textEditor.open(editor.store.get(r.value.id), { createdEntry: editor.history.undoStack.at(-1) });
        finish(editor);
      },
    };
  },
};

