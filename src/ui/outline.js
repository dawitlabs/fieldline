import { describeElement } from "../engine/editor.js";
import { placeAbove } from "../engine/state/order.js";
import { setHidden, setLocked, setParent } from "../engine/state/operations.js";
import { h, icon, iconButton } from "./dom.js";

const MAX_ROWS = 1500;
const TYPE_ICONS = {
  rect: "rect", ellipse: "ellipse", diamond: "diamond", triangle: "triangle", polygon: "polygon", pill: "pill", parallelogram: "parallelogram", document: "document",
  connector: "connector", path: "line", freehand: "pen", text: "text", sticky: "sticky", frame: "frame", group: "group", image: "image",
  service: "service", database: "database", cache: "cache", queue: "queue", gateway: "gateway", client: "client", mobile: "mobile", external: "external",
  storage: "storage", actor: "actor", boundary: "boundary", lifeline: "lifeline", "wire-window": "wire", "wire-button": "wire", "wire-input": "wire", "wire-image": "image",
};

/**
 * Outline: the document as an accessible tree (top of the stack first). It is the keyboard and
 * screen-reader way to explore, select, rename, reorder, nest, hide and lock elements.
 */
export function mountOutline(app, view) {
  const editor = view.editor;
  const collapsed = new Set();
  let filter = "";
  const tree = h("div", { class: "outline-tree", role: "tree", "aria-label": "Board outline", "aria-multiselectable": "true" });
  const search = h("input", { class: "input", type: "search", placeholder: "Find in board", "aria-label": "Find in board", oninput: () => {
    filter = search.value.trim().toLowerCase();
    render();
  } });
  const status = h("p", { class: "small muted", style: { padding: "4px 12px" }, "aria-live": "polite" });
  const el = h(
    "aside",
    { class: "panel outline", "aria-labelledby": "outline-title", hidden: true },
    h("div", { class: "panel-head" }, h("h2", { id: "outline-title" }, "Outline"), iconButton("close", "Close outline", { cls: "btn-s", onclick: () => view.togglePanel("outline", false) })),
    h("div", { style: { padding: "8px 8px 0" } }, search),
    status,
    h("div", { class: "panel-body" }, tree),
  );

  const short = (e) => (e ? (e.name || e.text || editor.registry.get(e.type)?.label || e.type).trim().split("\n")[0].slice(0, 30) : "free end");
  const label = (e) => {
    const own = (e.name || e.text || "").trim().split("\n")[0].slice(0, 80);
    if (own) return own;
    if (e.type === "connector") return `${short(editor.store.get(e.data.start.targetId))} → ${short(editor.store.get(e.data.end.targetId))}`;
    return describeElement(e, editor.registry);
  };
  const matches = (e) => !filter || `${e.name} ${e.text} ${e.meta.tech} ${e.meta.kind} ${e.meta.tags.join(" ")}`.toLowerCase().includes(filter);

  function rowsFor() {
    const rows = [];
    const store = editor.store;
    const visit = (parentId, level) => {
      const kids = [...store.childrenOf(parentId)].map((id) => store.get(id)).sort((a, b) => b.z - a.z || (a.id < b.id ? 1 : -1));
      for (const e of kids) {
        if (rows.length >= MAX_ROWS) return;
        const isContainer = editor.registry.get(e.type)?.container;
        const childMatch = filter && isContainer && [...descendants(store, e.id)].some((d) => matches(store.get(d)));
        if (!filter || matches(e) || childMatch) rows.push({ el: e, level, isContainer });
        if (isContainer && (filter || !collapsed.has(e.id))) visit(e.id, level + 1);
      }
    };
    visit(null, 1);
    return rows;
  }

  function render() {
    if (el.hidden) return;
    const focusedId = document.activeElement?.closest?.(".outline-item")?.dataset.id;
    const rows = rowsFor();
    const sel = new Set(editor.selection);
    tree.replaceChildren();
    if (!rows.length) {
      tree.append(h("div", { class: "empty" }, filter ? h("span", {}, "Nothing matches that search.") : [h("strong", {}, "The board is empty"), h("span", {}, "Shapes you add appear here, top of the stack first.")]));
    }
    rows.forEach((row, index) => {
      const e = row.el;
      const item = h(
        "div",
        {
          class: `outline-item${e.hidden ? " is-hidden" : ""}`,
          role: "treeitem",
          "aria-level": row.level,
          "aria-selected": String(sel.has(e.id)),
          "aria-expanded": row.isContainer ? String(!collapsed.has(e.id)) : undefined,
          "aria-label": `${label(e)}${e.hidden ? ", hidden" : ""}${e.locked ? ", locked" : ""}`,
          tabindex: (focusedId ? focusedId === e.id : index === 0) ? "0" : "-1",
          "data-id": e.id,
          style: { paddingLeft: `${(row.level - 1) * 14 + 4}px` },
          draggable: editor.readOnly ? undefined : "true",
        },
        row.isContainer
          ? h("button", { class: "twisty", type: "button", tabindex: "-1", "aria-hidden": "true", "aria-expanded": String(!collapsed.has(e.id)), onclick: (ev) => {
              ev.stopPropagation();
              toggle(e.id);
            } }, icon("chevron", "icon-s"))
          : h("span", { style: { width: "16px", flex: "none" } }),
        icon(TYPE_ICONS[e.type] ?? "rect", "icon-s type-icon"),
        h("span", { class: "name" }, label(e)),
        h(
          "span",
          { class: "ol-actions" },
          h("button", { class: `btn btn-icon${e.hidden ? " on" : ""}`, type: "button", tabindex: "-1", "aria-label": e.hidden ? "Show" : "Hide", onclick: (ev) => {
            ev.stopPropagation();
            editor.transaction(e.hidden ? "Show" : "Hide", (tx) => setHidden(tx, [e.id], !e.hidden));
          } }, icon(e.hidden ? "eye-off" : "eye", "icon-s")),
          h("button", { class: `btn btn-icon${e.locked ? " on" : ""}`, type: "button", tabindex: "-1", "aria-label": e.locked ? "Unlock" : "Lock", onclick: (ev) => {
            ev.stopPropagation();
            editor.transaction(e.locked ? "Unlock" : "Lock", (tx) => setLocked(tx, [e.id], !e.locked));
          } }, icon(e.locked ? "lock" : "unlock", "icon-s")),
        ),
      );
      tree.append(item);
    });
    const total = editor.store.elements.size;
    status.textContent = rows.length >= MAX_ROWS ? `Showing the first ${MAX_ROWS} of ${total} elements. Search to narrow the list.` : filter ? `${rows.length} match${rows.length === 1 ? "" : "es"}` : "";
    if (focusedId) tree.querySelector(`[data-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  }

  function toggle(id) {
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
    render();
  }

  function selectFromRow(item, additive) {
    const id = item.dataset.id;
    if (additive) {
      const cur = editor.getSelection();
      editor.setSelection(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
    } else editor.setSelection([id]);
    const b = editor.scene.bounds(id);
    const vb = editor.viewportWorldBounds();
    if (Number.isFinite(b.minX) && (b.maxX < vb.minX || b.minX > vb.maxX || b.maxY < vb.minY || b.minY > vb.maxY)) editor.fit([id], { maxZoom: Math.max(editor.camera.zoom, 0.5) });
  }

  tree.addEventListener("click", (e) => {
    const item = e.target.closest(".outline-item");
    if (!item || e.target.closest(".ol-actions")) return;
    selectFromRow(item, e.shiftKey || e.metaKey || e.ctrlKey);
    item.focus();
  });
  tree.addEventListener("dblclick", (e) => {
    const item = e.target.closest(".outline-item");
    if (item) rename(item);
  });

  function rename(item) {
    if (editor.readOnly) return;
    const id = item.dataset.id;
    const cur = editor.store.get(id);
    const nameEl = item.querySelector(".name");
    const input = h("input", { class: "input", value: cur.name, "aria-label": "Name", maxlength: 200 });
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    const done = (save) => {
      if (save && input.value !== cur.name) editor.transaction("Rename", (tx) => tx.update(id, { name: input.value.slice(0, 200) }));
      render();
    };
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") done(true);
      if (ev.key === "Escape") done(false);
    });
    input.addEventListener("blur", () => done(true), { once: true });
  }

  tree.addEventListener("keydown", (e) => {
    const item = e.target.closest(".outline-item");
    if (!item || e.target.tagName === "INPUT") return;
    const items = [...tree.querySelectorAll(".outline-item")];
    const i = items.indexOf(item);
    const move = (j) => {
      const next = items[Math.max(0, Math.min(items.length - 1, j))];
      if (!next) return;
      items.forEach((x) => (x.tabIndex = -1));
      next.tabIndex = 0;
      next.focus();
    };
    const id = item.dataset.id;
    switch (e.key) {
      case "ArrowDown":
        move(i + 1);
        break;
      case "ArrowUp":
        move(i - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(items.length - 1);
        break;
      case "ArrowRight":
        if (item.getAttribute("aria-expanded") === "false") toggle(id);
        else move(i + 1);
        break;
      case "ArrowLeft":
        if (item.getAttribute("aria-expanded") === "true") toggle(id);
        else {
          const parent = editor.store.get(id)?.parentId;
          if (parent) tree.querySelector(`[data-id="${CSS.escape(parent)}"]`)?.focus();
        }
        break;
      case " ":
      case "Enter":
        selectFromRow(item, e.shiftKey || e.metaKey || e.ctrlKey);
        if (e.key === "Enter" && !e.shiftKey) editor.focus();
        break;
      case "F2":
        rename(item);
        break;
      case "Delete":
      case "Backspace":
        editor.setSelection([id]);
        editor.dispatch("edit.delete");
        break;
      case "Escape":
        editor.focus();
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  let dragId = null;
  tree.addEventListener("dragstart", (e) => {
    const item = e.target.closest(".outline-item");
    if (!item) return;
    dragId = item.dataset.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragId);
  });
  const clearDrop = () => tree.querySelectorAll(".drop-above,.drop-below,.drop-into").forEach((x) => x.classList.remove("drop-above", "drop-below", "drop-into"));
  tree.addEventListener("dragover", (e) => {
    const item = e.target.closest(".outline-item");
    if (!dragId || !item || item.dataset.id === dragId) return;
    e.preventDefault();
    clearDrop();
    const r = item.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    const container = editor.registry.get(editor.store.get(item.dataset.id)?.type)?.container;
    item.classList.add(container && y > 0.3 && y < 0.7 ? "drop-into" : y < 0.5 ? "drop-above" : "drop-below");
  });
  tree.addEventListener("dragleave", (e) => {
    if (!tree.contains(e.relatedTarget)) clearDrop();
  });
  tree.addEventListener("drop", (e) => {
    const item = e.target.closest(".outline-item");
    const mode = item?.classList.contains("drop-into") ? "into" : item?.classList.contains("drop-above") ? "above" : "below";
    clearDrop();
    if (!dragId || !item) return;
    e.preventDefault();
    const targetId = item.dataset.id;
    const moved = dragId;
    dragId = null;
    const target = editor.store.get(targetId);
    editor.transaction("Reorder", (tx, env) => {
      if (mode === "into") {
        setParent(tx, env, [moved], targetId);
        return;
      }
      if (tx.get(moved).parentId !== target.parentId) setParent(tx, env, [moved], target.parentId);
      // The outline lists the top of the stack first, so "above" in the list means a higher z.
      if (mode === "above") placeAbove(tx, moved, targetId);
      else {
        const sibs = tx.children(target.parentId).filter((s) => s.id !== moved).sort((a, b) => a.z - b.z);
        const idx = sibs.findIndex((s) => s.id === targetId);
        placeAbove(tx, moved, idx > 0 ? sibs[idx - 1].id : null);
      }
    });
  });
  tree.addEventListener("dragend", () => {
    dragId = null;
    clearDrop();
  });

  let raf = 0;
  const schedule = () => {
    if (el.hidden || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  };
  const offs = [editor.on("change", schedule), editor.on("selection", schedule)];

  return {
    el,
    refresh: render,
    focus() {
      (tree.querySelector('[tabindex="0"]') ?? search).focus();
    },
    dispose() {
      offs.forEach((off) => off());
      cancelAnimationFrame(raf);
    },
  };
}

function* descendants(store, id) {
  for (const c of store.childrenOf(id)) {
    yield c;
    yield* descendants(store, c);
  }
}
