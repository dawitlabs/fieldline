import { diffDocuments, DIFF_KINDS } from "../engine/diff.js";
import { strokeElementOutline } from "../engine/render/overlay.js";
import { worldToScreen } from "../engine/scene/camera.js";
import { elementCenter, worldCorners } from "../engine/scene/geometry.js";
import { h, icon, pickFiles } from "./dom.js";
import { createDialog, toast } from "./overlays.js";

/**
 * Diagram diff: compares the board with a saved version or another board file, lists the changes
 * and highlights them on the canvas through an overlay layer. The document is never changed.
 */

const TITLES = { added: "Added", removed: "Removed", moved: "Moved or resized", restyled: "Restyled", relabelled: "Relabelled", reconnected: "Reconnected", changed: "Other changes" };
// Theme tokens where the app has a matching status color; fixed hues where it has none, chosen to
// stay apart from the orange accent and selection color.
const TOKENS = { added: ["--success", "#2f9e44"], removed: ["--danger", "#e03131"], moved: [null, "#1c7ed6"], restyled: ["--warning", "#f08c00"], relabelled: [null, "#7048e8"], reconnected: [null, "#0c8599"], changed: ["--ink-muted", "#868e96"] };
const SHOWN_PER_KIND = 200;

let active = null;

function colorOf(kind) {
  const [token, fallback] = TOKENS[kind];
  return (token && getComputedStyle(document.documentElement).getPropertyValue(token).trim()) || fallback;
}

const labelOf = (el, registry) => String(el?.text || el?.name || registry.get(el?.type)?.label || el?.type || "Element").split("\n")[0].slice(0, 60);

/** Removes the canvas highlight and its legend. */
export function clearDiff(app) {
  if (!active || (app && active.app !== app)) return;
  const { editor, layer, bar, offs } = active;
  editor.overlayLayers.delete(layer);
  bar.remove();
  offs.forEach((off) => off());
  active.app.showingDiff = false;
  active = null;
  editor.renderer.invalidate("overlay");
}

function highlight(app, result, title) {
  clearDiff();
  const editor = app.editor;
  const colors = Object.fromEntries(DIFF_KINDS.map((k) => [k, colorOf(k)]));
  const beforeById = new Map(result.entries.filter((e) => e.before).map((e) => [e.before.id, e.before]));
  const tags = result.entries.length <= 150;
  const layer = (ctx) => {
    const S = (p) => worldToScreen(editor.camera, p);
    const ghost = (el, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (el.type === "connector") {
        const a = beforeById.get(el.data.start.targetId) ?? editor.store.get(el.data.start.targetId);
        const b = beforeById.get(el.data.end.targetId) ?? editor.store.get(el.data.end.targetId);
        if (!a || !b || a.type === "group" || b.type === "group") return ctx.setLineDash([]);
        const p = S(elementCenter(a));
        const q = S(elementCenter(b));
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
      } else if (el.type !== "group") worldCorners(el).map(S).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    };
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (const e of result.entries) {
      const kind = e.kinds[0];
      const color = colors[kind];
      let anchor = null;
      if (kind === "removed") {
        ghost(e.before, color);
        if (e.before.type !== "connector" && e.before.type !== "group") anchor = S({ x: e.before.x, y: e.before.y });
      } else {
        const el = editor.store.get(e.id);
        if (!el) continue;
        if (e.kinds.includes("moved") && e.before && el.type !== "connector") ghost(e.before, colors.moved);
        strokeElementOutline(ctx, editor, el, color, 2.5);
        const b = editor.scene.bounds(el.id);
        if (Number.isFinite(b.minX)) anchor = S({ x: b.minX, y: b.minY });
      }
      if (!tags || !anchor) continue;
      // Words next to each change, so the highlight does not rely on color alone.
      const text = e.kinds.join(", ");
      const w = ctx.measureText(text).width + 10;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(anchor.x, anchor.y - 20, w, 16, 4);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(text, anchor.x + 5, anchor.y - 12);
    }
  };
  editor.overlayLayers.add(layer);
  editor.renderer.invalidate("overlay");
  const total = result.entries.length;
  const bar = h(
    "div",
    {
      class: "diff-legend",
      role: "status",
      style: {
        position: "fixed",
        left: "50%",
        top: "64px",
        transform: "translateX(-50%)",
        zIndex: "20",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "var(--space-2)",
        maxWidth: "calc(100vw - 24px)",
        padding: "6px var(--space-2) 6px var(--space-3)",
        background: "var(--surface-1)",
        border: "1px solid var(--line)",
        borderRadius: "var(--radius-l)",
        boxShadow: "var(--shadow-float)",
        fontSize: "var(--text-s)",
      },
    },
    h("strong", {}, `${total} change${total === 1 ? "" : "s"} since ${title}`),
    DIFF_KINDS.filter((k) => result.counts[k]).map((k) =>
      h("span", { class: "row", style: { gap: "4px" } }, h("span", { "aria-hidden": "true", style: { width: "10px", height: "10px", borderRadius: "3px", background: colors[k], flex: "none" } }), `${result.counts[k]} ${TITLES[k].toLowerCase()}`),
    ),
    h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => clearDiff(app) }, icon("close", "icon-s"), "Clear"),
  );
  document.body.append(bar);
  const offs = [editor.on("load", () => clearDiff(app))];
  active = { app, editor, layer, bar, offs };
  app.showingDiff = true;
}

/**
 * Summary dialog of the differences between `before` (elements of a saved version or file) and
 * the current board.
 */
export function openDiff(app, { before, title }) {
  const editor = app.editor;
  const result = diffDocuments(before, editor.getSnapshot().elements);
  const d = createDialog(`Changes since ${title}`, { wide: true, cls: "diff-dialog" });
  const close = () => d.close();
  const total = result.entries.length;
  const counts = DIFF_KINDS.filter((k) => result.counts[k]).map((k) => `${result.counts[k]} ${TITLES[k].toLowerCase()}`);
  d.body.append(h("p", { style: { margin: 0 } }, total ? `${total} element${total === 1 ? "" : "s"} changed: ${counts.join(", ")}.` : "No differences. The board matches this version."));
  for (const kind of DIFF_KINDS) {
    const list = result.entries.filter((e) => e.kinds[0] === kind);
    if (!list.length) continue;
    d.body.append(
      h(
        "section",
        { class: "field", "data-kind": kind },
        h("h3", { class: "label", style: { margin: 0 } }, `${TITLES[kind]} (${list.length})`),
        h(
          "ul",
          { class: "list-plain", style: { margin: 0 } },
          list.slice(0, SHOWN_PER_KIND).map((e) => {
            const el = e.after ?? e.before;
            const extra = e.kinds.slice(1).map((k) => TITLES[k].toLowerCase());
            const text = [h("span", { class: "grow" }, labelOf(el, editor.registry)), h("span", { class: "small muted" }, [editor.registry.get(el.type)?.label ?? el.type, ...extra].join(", "))];
            if (kind === "removed") return h("li", { style: { padding: "4px var(--space-2)" } }, ...text);
            return h(
              "li",
              { style: { padding: "2px 0" } },
              h("button", { class: "btn btn-s", type: "button", style: { justifyContent: "flex-start", width: "100%", height: "auto", minHeight: "var(--control-s)", whiteSpace: "normal", textAlign: "left" }, onclick: () => {
                editor.setSelection([e.id]);
                editor.fit([e.id]);
                close();
              } }, ...text),
            );
          }),
          list.length > SHOWN_PER_KIND ? h("li", { class: "small muted" }, `and ${list.length - SHOWN_PER_KIND} more`) : null,
        ),
      ),
    );
  }
  d.foot.append(
    h("button", { class: "btn btn-outline", type: "button", onclick: close }, "Close"),
    h("button", { class: "btn btn-primary", type: "button", disabled: !total, onclick: () => {
      highlight(app, result, title);
      close();
    } }, icon("eye", "icon-s"), "Show on canvas"),
  );
  return { dialog: d, result };
}

/** Compares the board with a board file chosen by the user. */
export async function compareWithFile(app) {
  const [file] = await pickFiles({ accept: ".json,application/json" });
  if (!file) return;
  try {
    const { parseBoardFile } = await import("../formats/native.js");
    const { doc } = parseBoardFile(await file.text(), app.editor.registry);
    openDiff(app, { before: doc.elements, title: `"${file.name}"` });
  } catch (error) {
    toast(`Could not compare: ${error.message}`, { tone: "danger" });
  }
}
