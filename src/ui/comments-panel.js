import { api, ApiError, errorText } from "../app/api.js";
import { canComment } from "../app/cloud.js";
import { formatRelativeTime, h, iconButton } from "./dom.js";
import { confirmDialog, toast } from "./overlays.js";

/**
 * Comments on a cloud board: a panel with board and per-element threads, and a marker drawn through
 * editor.overlayLayers on every element that has open comments.
 */

const MAX_CHARS = 5000;

export async function loadComments(cloud) {
  try {
    const res = await api(`boards/${cloud.id}/comments`);
    cloud.comments = Array.isArray(res?.comments) ? res.comments : [];
    cloud.commentsError = null;
  } catch (error) {
    cloud.commentsError = error;
  }
  cloud.editor?.renderer?.invalidate("overlay");
  cloud.panels.comments?.render();
}

export function mountCommentMarkers(cloud) {
  const editor = cloud.editor;
  const draw = (ctx) => {
    const counts = new Map();
    for (const c of cloud.comments ?? []) if (c.elementId && !c.resolvedAt) counts.set(c.elementId, (counts.get(c.elementId) ?? 0) + 1);
    if (!counts.size) return;
    ctx.save();
    ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [id, n] of counts) {
      if (!editor.shown(id)) continue;
      const b = editor.selectionBounds([id]);
      if (!Number.isFinite(b.maxX)) continue;
      const p = editor.worldToScreen({ x: b.maxX, y: b.minY });
      const x = Math.round(p.x) + 4;
      const y = Math.round(p.y) - 4;
      ctx.fillStyle = "#1971c2";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.moveTo(x - 6, y + 5);
      ctx.lineTo(x - 9, y + 11);
      ctx.lineTo(x - 1, y + 8);
      ctx.stroke();
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(n > 9 ? "9+" : String(n), x, y + 0.5);
    }
    ctx.restore();
  };
  editor.overlayLayers.add(draw);
  loadComments(cloud);
  return {
    dispose() {
      editor.overlayLayers?.delete(draw);
    },
  };
}

function elementLabel(editor, id) {
  const el = editor.store.get(id);
  if (!el) return "a removed shape";
  const text = (el.name || el.text || "").trim().split("\n")[0].slice(0, 40);
  return text || editor.registry.get(el.type)?.label || el.type;
}

export function toggleComments(cloud, force) {
  const open = force ?? !cloud.panels.comments;
  if (!open) {
    cloud.panels.comments?.dispose();
    delete cloud.panels.comments;
    return;
  }
  if (cloud.panels.comments) {
    cloud.panels.comments.focus();
    return;
  }
  cloud.panels.comments = mountPanel(cloud);
  loadComments(cloud);
}

function mountPanel(cloud) {
  const editor = cloud.editor;
  let showResolved = false;
  const list = h("ul", { class: "cloud-comment-list", "aria-live": "polite" });
  const status = h("p", { class: "small muted cloud-comment-status", role: "status" }, "Loading comments…");
  const tabs = h(
    "div",
    { class: "tabs cloud-comment-tabs", role: "tablist", "aria-label": "Comment filter" },
    ...[["open", "Open"], ["resolved", "Resolved"]].map(([id, label]) =>
      h("button", { type: "button", role: "tab", "data-tab": id, "aria-selected": String(id === "open"), onclick: () => {
        showResolved = id === "resolved";
        for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === id));
        panel.render();
      } }, label),
    ),
  );
  const target = h("p", { class: "small muted" });
  const input = h("textarea", { class: "input cloud-comment-input", rows: 3, maxlength: MAX_CHARS, "aria-label": "New comment", placeholder: "Write a comment" });
  const send = h("button", { class: "btn btn-primary btn-s", type: "submit" }, "Comment");
  const composer = canComment(cloud.role)
    ? h("form", { class: "cloud-composer", onsubmit: (e) => {
      e.preventDefault();
      submit();
    } }, target, input, send)
    : h("p", { class: "small muted cloud-composer" }, "Viewers can read comments. Ask the owner for the commenter role to add your own.");
  const el = h(
    "aside",
    { class: "panel cloud-comments", "aria-labelledby": "cloud-comments-title" },
    h(
      "div",
      { class: "panel-head" },
      h("h2", { id: "cloud-comments-title" }, "Comments"),
      iconButton("history", "Refresh comments", { cls: "btn-s", onclick: () => loadComments(cloud) }),
      iconButton("close", "Close comments", { cls: "btn-s", onclick: () => toggleComments(cloud, false) }),
    ),
    tabs,
    status,
    h("div", { class: "panel-body" }, list),
    composer,
  );
  cloud.app.view.el.append(el);
  const offSelection = editor.subscribe("selection", () => updateTarget());
  updateTarget();

  function selectedId() {
    const ids = editor.getSelection();
    return ids.length === 1 ? ids[0] : null;
  }

  function updateTarget() {
    const id = selectedId();
    target.textContent = id ? `On ${elementLabel(editor, id)}` : "On the board. Select one shape to comment on it.";
  }

  async function submit() {
    const body = input.value.trim();
    if (!body) {
      input.focus();
      return;
    }
    send.disabled = true;
    try {
      const elementId = selectedId();
      await api(`boards/${cloud.id}/comments`, { method: "POST", body: elementId ? { body, elementId } : { body } });
      input.value = "";
      await loadComments(cloud);
    } catch (error) {
      toast(errorText(error, { 403: "Your role on this board does not allow comments." }), { tone: "danger" });
    } finally {
      send.disabled = false;
    }
  }

  async function act(run, fallback) {
    try {
      await run();
    } catch (error) {
      toast(errorText(error, fallback), { tone: "danger" });
    }
    await loadComments(cloud);
  }

  function item(c) {
    const actions = [];
    if (canComment(cloud.role)) {
      actions.push(h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => act(() => api(`comments/${c.id}`, { method: "PATCH", body: { resolved: !c.resolvedAt } })) }, c.resolvedAt ? "Reopen" : "Resolve"));
    }
    if (c.mine && canComment(cloud.role)) actions.push(h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => edit(li, c) }, "Edit"));
    if (c.mine || cloud.role === "owner") {
      actions.push(h("button", { class: "btn btn-s btn-outline", type: "button", onclick: async () => {
        if (!(await confirmDialog({ title: "Delete this comment?", message: "It is removed for everyone on this board.", confirm: "Delete", danger: true }))) return;
        act(() => api(`comments/${c.id}`, { method: "DELETE" }));
      } }, "Delete"));
    }
    const where = c.elementId
      ? h("button", { class: "link-button", type: "button", onclick: () => {
        if (!editor.store.get(c.elementId)) return toast("That shape is no longer on the board.");
        editor.setSelection([c.elementId]);
        editor.fit([c.elementId], { maxZoom: 1.5 });
      } }, `on ${elementLabel(editor, c.elementId)}`)
      : h("span", {}, "on the board");
    const li = h(
      "li",
      { class: "cloud-comment", "data-resolved": String(Boolean(c.resolvedAt)) },
      h("p", { class: "small cloud-comment-meta" }, h("strong", {}, c.author), " ", where, " · ", formatRelativeTime(Date.parse(c.createdAt)), c.editedAt ? " · edited" : ""),
      h("p", { class: "cloud-comment-body" }, c.body),
      actions.length ? h("div", { class: "cloud-comment-actions" }, actions) : null,
    );
    return li;
  }

  function edit(li, c) {
    const area = h("textarea", { class: "input cloud-comment-input", rows: 3, maxlength: MAX_CHARS, "aria-label": "Edit comment", value: c.body });
    li.replaceChildren(
      area,
      h(
        "div",
        { class: "cloud-comment-actions" },
        h("button", { class: "btn btn-s btn-primary", type: "button", onclick: () => act(() => api(`comments/${c.id}`, { method: "PATCH", body: { body: area.value } }), { 403: "Only the author can edit a comment." }) }, "Save"),
        h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => panel.render() }, "Cancel"),
      ),
    );
    area.focus();
  }

  const panel = {
    el,
    render() {
      if (cloud.commentsError) {
        const signedOut = cloud.commentsError instanceof ApiError && cloud.commentsError.status === 401;
        status.textContent = signedOut ? "You are signed out. Sign in again to see comments." : errorText(cloud.commentsError);
        list.replaceChildren();
        return;
      }
      const all = cloud.comments ?? [];
      const shown = all.filter((c) => Boolean(c.resolvedAt) === showResolved);
      status.textContent = cloud.comments === undefined ? "Loading comments…" : shown.length ? "" : showResolved ? "No resolved comments." : "No open comments yet.";
      list.replaceChildren(...shown.map(item));
      updateTarget();
    },
    focus() {
      (canComment(cloud.role) ? input : el.querySelector("button"))?.focus();
    },
    dispose() {
      offSelection?.();
      el.remove();
    },
  };
  queueMicrotask(() => panel.focus());
  return panel;
}
