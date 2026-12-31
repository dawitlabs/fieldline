import { creationProps } from "../../state/operations.js";
import { normalizeElement } from "../../state/schema.js";
import { snapPoint } from "../snapping.js";
import { findBindTarget } from "./select.js";

const PREVIEW_ID = "fl-preview";

/** Endpoint spec for a world point: bound to a shape under it (port anchor if near one) or free. */
function endpointAt(editor, e, exclude = new Set()) {
  const target = e.alt ? null : findBindTarget(editor, e.world, exclude, e.coarse);
  if (target) return { ep: { x: e.world.x, y: e.world.y, targetId: target.el.id, anchor: target.anchor }, target };
  const s = snapPoint(editor, e.world, new Set(), { disabled: e.mod });
  return { ep: { x: s.p.x, y: s.p.y, targetId: null, anchor: null }, target: null, guides: s.guides };
}

/**
 * Connector tool: press on a shape (or empty canvas) and drag to another. Ends attach to shapes
 * under the pointer: near a side port they pin to it, elsewhere they float along the outline.
 * Alt detaches; Mod disables snapping.
 */
export function connectorTool({ id = "connector", label = "Connector", key = "c", route = null, arrowEnd = "arrow" } = {}) {
  return {
    id,
    label,
    key,
    create(editor, controller) {
      let g = null;
      const build = (start, end) => {
        const d = editor.registry.get("connector").defaults();
        const r = route ?? editor.connectorDefaults?.route ?? "orthogonal";
        return normalizeElement(
          {
            ...d,
            type: "connector",
            id: PREVIEW_ID,
            style: { ...d.style, ...editor.lineStyle() },
            data: { ...d.data, start, end, route: r, arrowEnd: editor.connectorDefaults?.arrowEnd ?? arrowEnd },
          },
          editor.registry,
        );
      };
      return {
        cursor: "crosshair",
        onHover(e) {
          const target = e.alt ? null : findBindTarget(editor, e.world, new Set(), e.coarse);
          editor.overlayState = { bindTarget: target?.el.id ?? null, bindAnchor: target?.anchor ?? null };
          editor.renderer.invalidate("overlay");
        },
        onDown(e) {
          const start = endpointAt(editor, e);
          g = { down: e, start: start.ep, dragging: false };
        },
        onMove(e) {
          if (!g) return;
          if (!g.dragging && Math.hypot(e.screen.x - g.down.screen.x, e.screen.y - g.down.screen.y) <= controller.dragThreshold(e)) return;
          g.dragging = true;
          const end = endpointAt(editor, e, new Set());
          g.end = end.ep;
          editor.setPreview(new Map([[PREVIEW_ID, build(g.start, end.ep)]]));
          editor.overlayState = { bindTarget: end.target?.el.id ?? null, bindAnchor: end.target?.anchor ?? null, guides: end.guides ?? [], highlight: g.start.targetId ? [g.start.targetId] : [] };
          editor.renderer.invalidate("overlay");
        },
        onUp() {
          if (!g) return;
          const gesture = g;
          g = null;
          editor.clearPreview();
          editor.overlayState = {};
          if (!gesture.dragging || !gesture.end) return;
          const sameFree = !gesture.start.targetId && !gesture.end.targetId && Math.hypot(gesture.end.x - gesture.start.x, gesture.end.y - gesture.start.y) < 4 / editor.camera.zoom;
          if (sameFree) return;
          editor.createElement("connector", creationProps(build(gesture.start, gesture.end)), { label: "Add connector" });
          if (!editor.prefs.keepToolActive && !editor.toolLocked) editor.setTool("select");
        },
        onCancel() {
          g = null;
          editor.clearPreview();
        },
      };
    },
  };
}
