import { api, ApiError, errorText } from "../app/api.js";
import { canEdit } from "../app/cloud.js";
import { createEditor } from "../engine/editor.js";
import { validateBoard } from "../formats/native.js";
import { formatRelativeTime, h } from "./dom.js";
import { createDialog, toast } from "./overlays.js";

/**
 * Cloud version history: the newest 50 saved versions, a read-only preview of any of them, and
 * restore, which applies the old content as one ordinary edit so it is saved as a new version (and
 * reaches everyone in a live session) and stays undoable.
 */
export function openCloudHistory(cloud) {
  const d = createDialog("Cloud version history", { cls: "cloud-history", wide: true, onClose: () => preview?.dispose() });
  const list = h("ul", { class: "list-plain cloud-version-list", "aria-label": "Saved versions" });
  const status = h("p", { class: "small muted", role: "status" }, "Loading versions…");
  const stage = h("div", { class: "cloud-preview", role: "img", "aria-label": "Preview of the selected version" });
  const caption = h("p", { class: "small muted" }, "Choose a version to preview it.");
  const restore = h("button", { class: "btn btn-primary", type: "button", disabled: true, hidden: !canEdit(cloud.role), onclick: () => restoreSelected() }, "Restore this version");
  d.body.append(h("div", { class: "cloud-history-grid" }, h("div", {}, status, list), h("div", { class: "cloud-history-preview" }, stage, caption)));
  d.foot.append(restore, h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close() }, "Close"));
  let preview = null;
  let selected = null;
  load();

  async function load() {
    try {
      const res = await api(`boards/${cloud.id}/versions`);
      const versions = Array.isArray(res?.versions) ? res.versions : [];
      status.textContent = versions.length ? `${versions.length} saved version${versions.length === 1 ? "" : "s"}, newest first. Fieldline keeps the newest 50.` : "No saved versions yet.";
      list.replaceChildren(
        ...versions.map((v, i) =>
          h(
            "li",
            {},
            h(
              "button",
              { class: "cloud-version", type: "button", "aria-pressed": "false", "data-version": v.version, onclick: (e) => show(v, e.currentTarget) },
              h("strong", {}, `Version ${v.version}${i === 0 ? " (current)" : ""}`),
              h("span", { class: "small muted" }, `${formatRelativeTime(Date.parse(v.createdAt))} · ${v.createdBy ?? "live session"}`),
            ),
          ),
        ),
      );
    } catch (error) {
      status.textContent = error instanceof ApiError && error.status === 404 ? "This board is no longer available to you." : errorText(error);
    }
  }

  async function show(v, button) {
    for (const b of list.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
    caption.textContent = `Loading version ${v.version}…`;
    restore.disabled = true;
    let doc;
    try {
      const res = await api(`boards/${cloud.id}/versions/${v.id}`);
      doc = validateBoard(res.document, cloud.editor.registry).doc;
    } catch (error) {
      caption.textContent = error instanceof ApiError ? errorText(error) : `This version could not be read: ${error.message}`;
      return;
    }
    if (!preview) preview = createEditor(stage, { readOnly: true, label: "Read-only preview of a saved version" });
    preview.theme = { ...preview.theme, ...cloud.editor.theme };
    preview.load({ meta: doc.meta, elements: doc.elements, assets: doc.assets });
    selected = { version: v.version, doc };
    caption.textContent = `Version ${v.version}, saved ${formatRelativeTime(Date.parse(v.createdAt))} by ${v.createdBy ?? "a live session"}. ${doc.elements.length} element${doc.elements.length === 1 ? "" : "s"}. Read only.`;
    restore.disabled = false;
  }

  function restoreSelected() {
    if (!selected) return;
    const editor = cloud.editor;
    const { doc, version } = selected;
    const next = new Map(doc.elements.map((el) => [el.id, el]));
    const result = editor.transaction(`Restore version ${version}`, (tx) => {
      for (const el of editor.store.elements.values()) if (!next.has(el.id)) tx.remove(el.id);
      for (const el of doc.elements) {
        const cur = tx.get(el.id);
        if (cur && cur.type === el.type) tx.replace(el);
        else {
          if (cur) tx.remove(el.id);
          tx.create(el);
        }
      }
      for (const a of doc.assets) tx.putAsset(a);
      tx.setMeta({ title: doc.meta.title, background: doc.meta.background });
    });
    if (!result.ok) return;
    d.close();
    toast(`Restored version ${version}. It saves as a new version; undo brings back what was there.`);
  }
}
