import { fromPoints } from "../../geometry/bounds.js";
import { simplify } from "../../geometry/path.js";
import { LIMITS } from "../../state/schema.js";
import { deleteElements } from "../../state/operations.js";
import { normalizeElement } from "../../state/schema.js";
import { snapPoint } from "../snapping.js";

function finish(editor) {
  if (!editor.prefs.keepToolActive && !editor.toolLocked) editor.setTool("select");
}

/** Builds a path element from world points (axis-aligned box fitted to the points). */
export function pathFromPoints(editor, worldPts, { closed = false, curved = false } = {}) {
  const b = fromPoints(worldPts);
  const points = [];
  for (const p of worldPts) points.push(p.x - b.minX, p.y - b.minY);
  return {
    x: b.minX,
    y: b.minY,
    w: b.maxX - b.minX,
    h: b.maxY - b.minY,
    style: { ...editor.lineStyle() },
    data: { points, closed, curved },
  };
}

/**
 * Line tool. Drag draws a straight segment. Click places vertices of a polyline; double-click,
 * Enter or clicking the first point (closes) finishes; Escape cancels; Backspace removes the last.
 * Shift constrains segments to 15° steps.
 */
export const lineTool = {
  id: "line",
  label: "Line",
  key: "l",
  create(editor, controller) {
    let pts = [];
    let down = null;
    let dragging = false;
    let cursorPt = null;

    const constrain = (from, p, shift) => {
      if (!shift || !from) return p;
      const a = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 12)) * (Math.PI / 12);
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      return { x: from.x + Math.cos(a) * d, y: from.y + Math.sin(a) * d };
    };

    const show = () => {
      editor.overlayState = { linePoints: cursorPt ? [...pts, cursorPt] : pts };
      editor.renderer.invalidate("overlay");
    };

    const commit = (closed = false) => {
      const points = pts;
      pts = [];
      cursorPt = null;
      editor.overlayState = {};
      editor.renderer.invalidate("overlay");
      if (points.length < 2) return;
      editor.createElement("path", pathFromPoints(editor, points, { closed: closed && points.length >= 3 }), { label: "Add line" });
      finish(editor);
    };

    return {
      cursor: "crosshair",
      onHover(e) {
        if (!pts.length) return;
        cursorPt = constrain(pts[pts.length - 1], snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift);
        show();
      },
      onDown(e) {
        down = e;
        dragging = false;
        const p = constrain(pts[pts.length - 1], snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift);
        if (pts.length >= 3) {
          const first = editor.worldToScreen(pts[0]);
          if (Math.hypot(first.x - e.screen.x, first.y - e.screen.y) < 10) {
            commit(true);
            down = null;
            return;
          }
        }
        if (!pts.length) pts = [p];
      },
      onMove(e) {
        if (!down) return;
        if (!dragging && Math.hypot(e.screen.x - down.screen.x, e.screen.y - down.screen.y) > controller.dragThreshold(e)) dragging = true;
        if (!dragging) return;
        const anchor = pts.length ? pts[pts.length - 1] : null;
        cursorPt = constrain(pts.length > 1 ? pts[pts.length - 2] : anchor, snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift);
        if (pts.length === 1) cursorPt = constrain(pts[0], snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift);
        show();
      },
      onUp(e) {
        if (!down) return;
        const p = constrain(pts.length > 1 || dragging ? pts[pts.length - 1] : null, snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift);
        down = null;
        if (dragging && pts.length === 1) {
          pts.push(constrain(pts[0], snapPoint(editor, e.world, new Set(), { disabled: e.mod }).p, e.shift));
          commit(false);
          return;
        }
        const last = pts[pts.length - 1];
        if (pts.length >= 1 && (Math.abs(last.x - p.x) > 1e-9 || Math.abs(last.y - p.y) > 1e-9)) pts.push(p);
        show();
      },
      onDoubleClick() {
        commit(false);
      },
      onKeyDown(e) {
        if (!pts.length) return false;
        if (e.key === "Enter") {
          commit(false);
          return true;
        }
        if (e.key === "Escape") {
          pts = [];
          cursorPt = null;
          editor.overlayState = {};
          editor.renderer.invalidate("overlay");
          return true;
        }
        if (e.key === "Backspace") {
          pts.pop();
          show();
          return true;
        }
        return false;
      },
      onCancel(reason) {
        if (reason === "tool-switch" || reason === "dispose" || reason === "escape" || reason === "blur") {
          pts = [];
          cursorPt = null;
        }
        down = null;
      },
    };
  },
};

/** Freehand pen / highlighter. Samples coalesced pointer events, previews on the overlay, simplifies on release. */
export function penTool({ id = "pen", label = "Pen", key = "p", highlighter = false } = {}) {
  return {
    id,
    label,
    key,
    create(editor, controller) {
      let samples = null;
      const style = () => {
        const s = editor.lineStyle();
        return highlighter ? { ...s, stroke: editor.defaultStyle.highlight ?? "#ffd43b", strokeWidth: Math.max(4, s.strokeWidth ?? 4) } : { ...s, strokeWidth: s.strokeWidth ?? 3 };
      };
      return {
        cursor: "crosshair",
        onDown(e) {
          samples = [{ x: e.world.x, y: e.world.y, p: e.pressure }];
          const s = style();
          editor.overlayState = { stroke: [e.world], strokeColor: s.stroke, strokeWidth: (s.strokeWidth ?? 3) * (highlighter ? 4 : 1), strokeAlpha: highlighter ? 0.35 : 1 };
        },
        onMove(e, native) {
          if (!samples) return;
          const minD = 0.75 / editor.camera.zoom;
          for (const c of controller.coalesced(native)) {
            const last = samples[samples.length - 1];
            if (Math.hypot(c.world.x - last.x, c.world.y - last.y) >= minD) samples.push({ x: c.world.x, y: c.world.y, p: c.pressure });
          }
          editor.overlayState.stroke = samples;
          editor.renderer.invalidate("overlay");
        },
        onUp() {
          if (!samples) return;
          let pts = samples;
          samples = null;
          editor.overlayState = {};
          const tol = 0.35 / editor.camera.zoom;
          pts = simplifyKeepPressure(pts, tol);
          while (pts.length > LIMITS.freehandPoints) pts = simplifyKeepPressure(pts, tol * 4);
          const b = fromPoints(pts);
          const points = [];
          for (const p of pts) points.push(p.x - b.minX, p.y - b.minY, Math.round(p.p * 100) / 100);
          editor.createElement(
            "freehand",
            { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY, style: style(), data: { points, highlighter } },
            { label: highlighter ? "Highlight" : "Draw", select: false },
          );
          editor.renderer.invalidate("overlay");
        },
        onCancel() {
          samples = null;
          editor.overlayState = {};
        },
      };
    },
  };
}

/**
 * Inserts points along a stroke so no two consecutive samples are farther apart than `step`.
 * The eraser cuts at samples, so a long straight segment (two samples after simplification) must be
 * densified first or erasing across its middle would miss it.
 */
function densify(points, step) {
  const out = [];
  for (let i = 0; i < points.length; i += 3) {
    if (i > 0) {
      const dx = points[i] - points[i - 3];
      const dy = points[i + 1] - points[i - 2];
      const n = Math.min(500, Math.floor(Math.hypot(dx, dy) / step));
      for (let k = 1; k < n; k++) {
        const t = k / n;
        out.push(points[i - 3] + dx * t, points[i - 2] + dy * t, points[i - 1] + (points[i + 2] - points[i - 1]) * t);
      }
    }
    out.push(points[i], points[i + 1], points[i + 2]);
  }
  return out;
}

function simplifyKeepPressure(pts, tol) {
  if (pts.length <= 2) return pts;
  const kept = new Set(simplify(pts.map((p, i) => ({ x: p.x, y: p.y, i })), tol).map((p) => p.i));
  return pts.filter((_, i) => kept.has(i));
}

/**
 * Eraser. Whole elements touched by the eraser path are removed; freehand strokes are cut at the
 * erased samples and the remaining pieces become new strokes. One undo step per gesture.
 */
export const eraserTool = {
  id: "eraser",
  label: "Eraser",
  key: "e",
  create(editor) {
    let trail = null;
    let doomed = null;
    let cuts = null;

    const sample = (world) => {
      const r = 8 / editor.camera.zoom;
      trail.push(world);
      for (const id of editor.scene.query({ minX: world.x - r, minY: world.y - r, maxX: world.x + r, maxY: world.y + r })) {
        const el = editor.store.get(id);
        if (!el || doomed.has(id) || editor.isEffectivelyLocked(el) || editor.isEffectivelyHidden(el) || el.type === "group") continue;
        if (el.type === "freehand") {
          if (el.rotation !== 0 || el.flipX || el.flipY) {
            if (editor.hitElement(el, world, r)) doomed.add(id);
            continue;
          }
          let cut = cuts.get(id);
          if (!cut) cuts.set(id, (cut = { dense: densify(el.data.points, Math.max(1, r / 2)), erased: new Set() }));
          const local = { x: world.x - el.x, y: world.y - el.y };
          const reach = r + el.style.strokeWidth / 2;
          for (let i = 0; i < cut.dense.length; i += 3) {
            if (Math.hypot(cut.dense[i] - local.x, cut.dense[i + 1] - local.y) <= reach) cut.erased.add(i / 3);
          }
          if (!cut.erased.size) cuts.delete(id);
          continue;
        }
        if (editor.hitElement(el, world, r, { fillHitsEmpty: false })) doomed.add(id);
      }
      editor.setPreview(new Map(), { hide: new Set([...doomed, ...cuts.keys()]) });
      editor.overlayState = { eraser: trail.slice(-24) };
      editor.renderer.invalidate("overlay");
    };

    return {
      cursor: "cell",
      onDown(e) {
        trail = [];
        doomed = new Set();
        cuts = new Map();
        sample(e.world);
      },
      onMove(e) {
        if (trail) sample(e.world);
      },
      onUp() {
        if (!trail) return;
        const toDelete = [...doomed];
        const toCut = new Map([...cuts].filter(([id]) => !doomed.has(id)));
        trail = null;
        doomed = null;
        cuts = null;
        editor.clearPreview();
        editor.overlayState = {};
        if (!toDelete.length && !toCut.size) return;
        editor.transaction("Erase", (tx, env) => {
          for (const [id, { dense, erased }] of toCut) {
            const el = tx.get(id);
            if (!el) continue;
            const pieces = [];
            let cur = [];
            for (let i = 0; i < dense.length / 3; i++) {
              if (erased.has(i)) {
                if (cur.length) pieces.push(cur);
                cur = [];
              } else cur.push(i);
            }
            if (cur.length) pieces.push(cur);
            tx.remove(id);
            for (const piece of pieces) {
              if (piece.length < 2) continue;
              const world = simplifyKeepPressure(
                piece.map((i) => ({ x: el.x + dense[i * 3], y: el.y + dense[i * 3 + 1], p: dense[i * 3 + 2] })),
                0.35 / editor.camera.zoom,
              );
              const b = fromPoints(world);
              const points = [];
              for (const p of world) points.push(p.x - b.minX, p.y - b.minY, p.p);
              tx.create(normalizeElement({ ...el, id: tx.newId(), x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY, data: { ...el.data, points } }, env.registry));
            }
          }
          deleteElements(tx, env, toDelete.filter((id) => tx.get(id)));
        });
      },
      onCancel() {
        trail = null;
        doomed = null;
        cuts = null;
        editor.clearPreview();
      },
    };
  },
};

export const handTool = {
  id: "hand",
  label: "Hand",
  key: "h",
  mutates: false,
  create() {
    return { cursor: "grab", pans: true };
  },
};
