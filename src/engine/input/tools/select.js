import { center } from "../../geometry/bounds.js";
import { apply } from "../../geometry/matrix.js";
import { snapAngle } from "../../geometry/vec.js";
import { handleAt, resizeCursor, ANCHOR_PORTS } from "../../render/overlay.js";
import { elementCenter, elementMatrix, toLocal, toWorld } from "../../scene/geometry.js";
import { resizeElement, rotateElement, scaleElement, translateElement, HANDLES } from "../../scene/transform.js";
import { collectForCopy, insertClones, movingSet, replaceElements, selectionRoots, setParent, txView } from "../../state/operations.js";
import { snapMove, snapPoint } from "../snapping.js";

const ROTATE_SNAP = Math.PI / 12;

/** Finds a bindable connector target under a world point and the nearest anchor port, if close. */
export function findBindTarget(editor, world, excludeIds = new Set(), coarse = false) {
  const hit = editor.hitTest(world, {
    tolerancePx: coarse ? 14 : 8,
    filter: (el) => !excludeIds.has(el.id) && Boolean(editor.registry.get(el.type)?.bindable) && el.type !== "connector",
    fillHitsEmpty: true,
    frameBody: false,
  });
  if (!hit) return null;
  const el = hit.el;
  let anchor = null;
  const portRadius = (coarse ? 18 : 12) / editor.camera.zoom;
  for (const port of ANCHOR_PORTS) {
    const p = toWorld(el, { x: port.nx * el.w, y: port.ny * el.h });
    if (Math.hypot(p.x - world.x, p.y - world.y) <= portRadius) anchor = port;
  }
  return { el, anchor };
}

/** Top-most frame containing a world point, excluding ids (and their descendants) being moved. */
function frameAt(editor, world, exclude) {
  let best = null;
  for (const id of editor.scene.query({ minX: world.x, minY: world.y, maxX: world.x, maxY: world.y })) {
    const el = editor.store.get(id);
    if (!el || el.type !== "frame" || exclude.has(id) || editor.isEffectivelyHidden(el)) continue;
    if (world.x < el.x || world.y < el.y || world.x > el.x + el.w || world.y > el.y + el.h) continue;
    if (!best || editor.store.rank(id) > editor.store.rank(best.id)) best = el;
  }
  return best;
}

export const selectTool = {
  id: "select",
  label: "Select",
  key: "v",
  mutates: false,
  create(editor, controller) {
    let g = null;

    const startElements = (ids) => {
      const map = new Map();
      for (const id of ids) {
        const el = editor.store.get(id);
        if (el) map.set(id, el);
      }
      return map;
    };

    const tool = {
      cursor: "default",

      onHover(e) {
        const h = editor.readOnly ? null : handleAt(editor, e.screen, e.coarse);
        let cursor = "default";
        if (h?.kind === "resize") cursor = resizeCursor(h.handle, h.angle);
        else if (h?.kind === "rotate") cursor = "grab";
        else if (h) cursor = "pointer";
        const hit = h ? null : editor.hitTest(e.world, { tolerancePx: 6 });
        const hoverId = hit ? editor.selectableFor(hit.el).id : null;
        if (hoverId !== editor.hoverId) {
          editor.hoverId = hoverId;
          editor.renderer.invalidate("overlay");
          editor.emit("hover", hoverId);
        }
        if (hit && !h) cursor = editor.readOnly ? "default" : "move";
        tool.cursor = cursor;
        controller.setCursor(cursor);
      },

      onDown(e) {
        editor.hoverId = null;
        const h = editor.readOnly ? null : handleAt(editor, e.screen, e.coarse);
        if (h) {
          beginHandle(h, e);
          return;
        }
        // On touch, the inside of a closed unfilled shape counts as a hit, but only when nothing
        // drawn or filled is under the finger, so small shapes inside a hollow one stay reachable.
        const hit = editor.hitTest(e.world, { tolerancePx: e.coarse ? 12 : 6 }) ?? (e.coarse ? editor.hitTest(e.world, { tolerancePx: 12, fillHitsEmpty: true, frameBody: false }) : null);
        if (hit) {
          const target = editor.selectableFor(hit.el);
          const wasSelected = editor.selection.includes(target.id);
          if (e.shift) {
            if (wasSelected) editor.setSelection(editor.selection.filter((id) => id !== target.id));
            else editor.setSelection([...editor.selection, target.id]);
          } else if (!wasSelected) editor.setSelection([target.id]);
          g = { type: "pending-move", down: e, targetId: target.id, wasSelected, part: hit.part };
          return;
        }
        if (!e.shift) editor.setSelection([]);
        g = { type: "pending-marquee", down: e, base: e.shift ? editor.getSelection() : [] };
      },

      onMove(e) {
        if (!g) return;
        const dist = Math.hypot(e.screen.x - g.down.screen.x, e.screen.y - g.down.screen.y);
        if (g.type === "pending-move" && dist > controller.dragThreshold(e)) {
          if (editor.readOnly || !editor.selection.includes(g.targetId)) {
            g = { type: "pending-marquee", down: g.down, base: [] };
          } else beginMove(e);
        }
        if (g.type === "pending-marquee" && dist > controller.dragThreshold(e)) g.type = "marquee";
        if (g.type === "move") updateMove(e);
        else if (g.type === "marquee") updateMarquee(e);
        else if (g.type === "resize") updateResize(e);
        else if (g.type === "rotate") updateRotate(e);
        else if (g.type === "endpoint") updateEndpoint(e);
        else if (g.type === "waypoint") updateWaypoint(e);
        else if (g.type === "vertex") updateVertex(e);
      },

      onUp() {
        if (!g) return;
        const gesture = g;
        g = null;
        if (gesture.type === "pending-move") {
          if (!gesture.down.shift && gesture.wasSelected && editor.selection.length > 1) editor.setSelection([gesture.targetId]);
        } else if (gesture.type === "move") commitMove(gesture);
        else if (gesture.type === "marquee") editor.overlayState = {};
        else if (["resize", "rotate", "endpoint", "waypoint", "vertex"].includes(gesture.type)) commitPreview(gesture);
        editor.overlayState = {};
        editor.renderer.invalidate("overlay");
      },

      onCancel() {
        g = null;
        editor.clearPreview();
        editor.overlayState = {};
      },

      onDoubleClick(e) {
        // Interiors count here even when unfilled: double-clicking inside a hollow shape labels it.
        const hit = editor.hitTest(e.world, { tolerancePx: e.coarse ? 12 : 6, fillHitsEmpty: true });
        if (!hit) {
          if (!editor.readOnly) {
            const r = editor.createElement("text", { x: e.world.x, y: e.world.y - 12, text: "" });
            if (r.ok) editor.textEditor.open(editor.store.get(r.value.id), { createdEntry: editor.history.undoStack.at(-1) });
          }
          return;
        }
        const target = editor.selectableFor(hit.el);
        if (target.type === "group" && target.id !== hit.el.id) {
          let inner = hit.el;
          while (inner.parentId && inner.parentId !== target.id) inner = editor.store.get(inner.parentId);
          editor.focusGroupId = target.id;
          editor.setSelection([inner.id]);
          if (inner.id === hit.el.id && editor.registry.get(hit.el.type)?.editableText) editor.editText(hit.el.id);
          return;
        }
        if (hit.el.type === "path" && !editor.readOnly) {
          editor.dispatch("path.toggle-curve");
          return;
        }
        if (hit.el.type === "frame") {
          editor.dispatch("frame.rename");
          return;
        }
        editor.editText(hit.el.id);
      },
    };

    function beginHandle(h, e) {
      const sel = editor.getSelectedElements();
      if (h.kind === "resize") {
        const single = sel.length === 1 && sel[0].type !== "group" ? sel[0] : null;
        const ids = movingSet(txView(editor.store), editor.selection);
        g = { type: "resize", handle: h.handle, down: e, single, start: startElements(ids), startBounds: editor.selectionBounds() };
      } else if (h.kind === "rotate") {
        const ids = movingSet(txView(editor.store), editor.selection);
        const single = sel.length === 1 && sel[0].type !== "group" ? sel[0] : null;
        const pivot = single ? elementCenter(single) : center(editor.selectionBounds());
        g = { type: "rotate", down: e, single, pivot, start: startElements(ids), startAngle: Math.atan2(e.world.y - pivot.y, e.world.x - pivot.x) };
        controller.setCursor("grabbing");
      } else if (h.kind === "endpoint") {
        g = { type: "endpoint", end: h.end, down: e, start: sel[0] };
      } else if (h.kind === "waypoint") {
        g = { type: "waypoint", index: h.index, down: e, start: sel[0] };
      } else if (h.kind === "midpoint") {
        const conn = sel[0];
        const route = editor.scene.route(conn.id);
        const anchors = [route.start, ...conn.data.waypoints, route.end];
        const a = anchors[h.index];
        const b = anchors[h.index + 1];
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const waypoints = [...conn.data.waypoints];
        waypoints.splice(h.index, 0, mid);
        const start = { ...conn, data: { ...conn.data, waypoints } };
        g = { type: "waypoint", index: h.index, down: e, start, base: conn };
      } else if (h.kind === "vertex") {
        const el = sel[0];
        if (e.alt && el.data.points.length > 4) {
          const points = [...el.data.points];
          points.splice(h.index * 2, 2);
          editor.transaction("Remove point", (tx) => tx.replace(normalizePath({ ...el, data: { ...el.data, points } })));
          g = null;
          return;
        }
        g = { type: "vertex", index: h.index, down: e, start: el };
      } else if (h.kind === "segment") {
        const el = sel[0];
        const n = el.data.points.length / 2;
        const i = h.index;
        const j = (i + 1) % n;
        const pts = el.data.points;
        const mid = [(pts[i * 2] + pts[j * 2]) / 2, (pts[i * 2 + 1] + pts[j * 2 + 1]) / 2];
        const points = [...pts];
        points.splice((i + 1) * 2, 0, mid[0], mid[1]);
        g = { type: "vertex", index: i + 1, down: e, start: { ...el, data: { ...el.data, points } }, base: el };
      }
    }

    function beginMove(e) {
      const tx = txView(editor.store);
      let ids = editor.selection.filter((id) => !editor.isEffectivelyLocked(editor.store.get(id)));
      if (e.alt && ids.length) {
        // Alt-drag duplicates: the copies move, originals stay.
        const copied = collectForCopy(tx, ids);
        const r = editor.transaction("Duplicate", (t, env) => insertClones(t, env, copied, {}), {
          select: (created) => selectionRoots(txView(editor.store), created.map((c) => c.id)),
        });
        if (!r.ok) return;
        g.duplicated = r;
        ids = editor.getSelection();
      }
      const moving = movingSet(tx, ids);
      g = { ...g, type: "move", moving, start: startElements(moving), startBounds: editor.selectionBounds(ids), roots: selectionRoots(tx, ids) };
      controller.setCursor("move");
    }

    function updateMove(e) {
      let dx = e.world.x - g.down.world.x;
      let dy = e.world.y - g.down.world.y;
      if (e.shift) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const snapped = snapMove(editor, g.moving, g.startBounds, dx, dy, { disabled: e.mod });
      if (!e.shift) {
        dx = snapped.dx;
        dy = snapped.dy;
      }
      const overrides = new Map();
      for (const [id, el] of g.start) overrides.set(id, translateElement(el, dx, dy, g.moving));
      editor.setPreview(overrides);
      g.dx = dx;
      g.dy = dy;
      const rootsNoFrames = g.roots.map((id) => editor.store.get(id)).filter((el) => el && el.type !== "frame" && (el.parentId === null || editor.store.get(el.parentId)?.type === "frame"));
      const frame = rootsNoFrames.length ? frameAt(editor, e.world, g.moving) : null;
      g.dropFrame = frame;
      editor.overlayState = {
        guides: e.shift ? [] : snapped.guides,
        highlight: frame ? [frame.id] : [],
        measure: { at: { x: g.startBounds.minX + dx, y: g.startBounds.maxY + dy }, text: `${Math.round(g.startBounds.minX + dx)}, ${Math.round(g.startBounds.minY + dy)}` },
      };
      editor.renderer.invalidate("overlay");
    }

    function commitMove(gesture) {
      const overrides = editor.preview?.overrides;
      editor.clearPreview();
      if (!overrides || (!gesture.dx && !gesture.dy)) return;
      const label = gesture.duplicated ? "Duplicate" : "Move";
      const roots = gesture.roots;
      editor.transaction(label, (tx, env) => {
        replaceElements(tx, [...overrides.values()]);
        for (const id of roots) {
          const el = tx.get(id);
          if (!el || el.type === "frame") continue;
          const parent = el.parentId ? tx.get(el.parentId) : null;
          if (parent && parent.type !== "frame") continue;
          const targetId = gesture.dropFrame?.id ?? null;
          if (targetId !== el.parentId) setParent(tx, env, [id], targetId);
        }
      });
      if (gesture.duplicated) editor.history.mergeLast(2, "Duplicate");
    }

    function updateMarquee(e) {
      const a = g.down.world;
      const b = e.world;
      const r = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
      const contain = b.x >= a.x;
      const ids = editor.elementsInRect(r, { contain });
      editor.setSelection([...new Set([...g.base, ...ids])]);
      editor.overlayState = { marquee: r, marqueeContain: contain };
      editor.renderer.invalidate("overlay");
    }

    function updateResize(e) {
      const overrides = new Map();
      const snap = snapPoint(editor, e.world, g.start.size ? new Set(g.start.keys()) : new Set(), { disabled: e.mod });
      const p = snap.p;
      if (g.single) {
        const def = editor.registry.get(g.single.type);
        const keepAspect = (g.single.type === "image" || def?.category === "architecture" && g.single.type === "actor") !== e.shift;
        const next = resizeElement(g.single, g.handle, p, { keepAspect, fromCenter: e.alt });
        overrides.set(next.id, next);
        editor.overlayState = { guides: snap.guides, measure: { at: apply(elementMatrix(next), { x: next.w / 2, y: next.h }), text: `${Math.round(next.w)} × ${Math.round(next.h)}` } };
      } else {
        const b = g.startBounds;
        const [hx, hy] = HANDLES[g.handle];
        const anchor = { x: e.alt ? (b.minX + b.maxX) / 2 : hx < 0 ? b.maxX : b.minX, y: e.alt ? (b.minY + b.maxY) / 2 : hy < 0 ? b.maxY : b.minY };
        const w = b.maxX - b.minX || 1;
        const h = b.maxY - b.minY || 1;
        const ratio = (pv, av, lo, hi, dir) => (dir > 0 ? (pv - av) / (hi - av || 1) : (av - pv) / (av - lo || 1));
        let sx = hx === 0 ? 1 : ratio(p.x, anchor.x, b.minX, b.maxX, hx);
        let sy = hy === 0 ? 1 : ratio(p.y, anchor.y, b.minY, b.maxY, hy);
        if (!e.shift && hx && hy) {
          const s = Math.max(Math.abs(sx), Math.abs(sy));
          sx = Math.sign(sx || 1) * s;
          sy = Math.sign(sy || 1) * s;
        }
        if (!Number.isFinite(sx) || Math.abs(sx) < 1e-3) sx = 1e-3 * Math.sign(sx || 1);
        if (!Number.isFinite(sy) || Math.abs(sy) < 1e-3) sy = 1e-3 * Math.sign(sy || 1);
        for (const [id, el] of g.start) overrides.set(id, scaleElement(el, anchor, sx, sy));
        editor.overlayState = { guides: snap.guides, measure: { at: { x: (b.minX + b.maxX) / 2, y: b.maxY }, text: `${Math.round(w * Math.abs(sx))} × ${Math.round(h * Math.abs(sy))}` } };
      }
      editor.setPreview(overrides);
      editor.renderer.invalidate("overlay");
    }

    function updateRotate(e) {
      let angle = Math.atan2(e.world.y - g.pivot.y, e.world.x - g.pivot.x) - g.startAngle;
      const overrides = new Map();
      if (g.single) {
        let target = g.single.rotation + angle;
        if (e.shift) target = snapAngle(target, ROTATE_SNAP);
        angle = target - g.single.rotation;
      } else if (e.shift) angle = snapAngle(angle, ROTATE_SNAP);
      for (const [id, el] of g.start) overrides.set(id, rotateElement(el, angle, g.pivot));
      editor.setPreview(overrides);
      const deg = Math.round((((g.single ? g.single.rotation + angle : angle) * 180) / Math.PI + 360) % 360);
      editor.overlayState = { measure: { at: g.pivot, text: `${deg}°` } };
      editor.renderer.invalidate("overlay");
    }

    function updateEndpoint(e) {
      const conn = g.start;
      const otherEnd = g.end === "start" ? "end" : "start";
      const target = e.alt ? null : findBindTarget(editor, e.world, new Set([conn.id]), e.coarse);
      let ep;
      if (target) ep = { x: e.world.x, y: e.world.y, targetId: target.el.id, anchor: target.anchor };
      else {
        const p = snapPoint(editor, e.world, new Set([conn.id]), { disabled: e.mod }).p;
        ep = { x: p.x, y: p.y, targetId: null, anchor: null };
      }
      const next = { ...conn, data: { ...conn.data, [g.end]: ep, [otherEnd]: conn.data[otherEnd] } };
      editor.setPreview(new Map([[conn.id, next]]));
      editor.overlayState = { bindTarget: target?.el.id ?? null, bindAnchor: target?.anchor ?? null };
      editor.renderer.invalidate("overlay");
    }

    function updateWaypoint(e) {
      const conn = g.start;
      const p = snapPoint(editor, e.world, new Set([conn.id]), { disabled: e.mod });
      const waypoints = conn.data.waypoints.map((w, i) => (i === g.index ? p.p : w));
      editor.setPreview(new Map([[conn.id, { ...conn, data: { ...conn.data, waypoints } }]]));
      editor.overlayState = { guides: p.guides };
      editor.renderer.invalidate("overlay");
    }

    function updateVertex(e) {
      const el = g.start;
      const p = snapPoint(editor, e.world, new Set([el.id]), { disabled: e.mod }).p;
      const worldPts = [];
      for (let i = 0; i < el.data.points.length; i += 2) worldPts.push(toWorld(el, { x: el.data.points[i], y: el.data.points[i + 1] }));
      worldPts[g.index] = p;
      editor.setPreview(new Map([[el.id, pathFromWorldPoints(el, worldPts)]]));
      editor.renderer.invalidate("overlay");
    }

    function commitPreview(gesture) {
      const overrides = editor.preview?.overrides;
      editor.clearPreview();
      if (!overrides?.size) return;
      const label = { resize: "Resize", rotate: "Rotate", endpoint: "Reconnect", waypoint: "Edit route", vertex: "Edit points" }[gesture.type];
      editor.transaction(label, (tx) => replaceElements(tx, [...overrides.values()]));
    }

    return tool;
  },
};

/** Rebuilds a path element from world-space points, keeping its rotation (box re-fit in local space). */
export function pathFromWorldPoints(el, worldPts) {
  const local = worldPts.map((p) => toLocal(el, p));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of local) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const centerLocal = { x: minX + w / 2, y: minY + h / 2 };
  const centerWorld = apply(elementMatrix(el), centerLocal);
  const points = [];
  for (const p of local) points.push(p.x - minX, p.y - minY);
  return { ...el, x: centerWorld.x - w / 2, y: centerWorld.y - h / 2, w, h, data: { ...el.data, points } };
}

function normalizePath(el) {
  const worldPts = [];
  for (let i = 0; i < el.data.points.length; i += 2) worldPts.push(toWorld(el, { x: el.data.points[i], y: el.data.points[i + 1] }));
  return pathFromWorldPoints(el, worldPts);
}
