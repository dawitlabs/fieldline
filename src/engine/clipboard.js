import { collectForCopy, insertClones, selectionRoots, txView, deleteElements } from "./state/operations.js";
import { elementErrors, LIMITS, normalizeElement } from "./state/schema.js";

export const CLIPBOARD_MIME = "web application/x-fieldline+json";
const MARKER = "fieldline/clipboard";
const MAX_CLIPBOARD_CHARS = 20 * 1024 * 1024;

/**
 * Clipboard payloads are plain JSON text so they survive the system clipboard. Pasted payloads
 * are untrusted: every element is normalized and validated, and the whole paste is rejected if
 * references cannot be made consistent.
 */
export function serializeSelection(editor, ids = editor.selection) {
  const elements = collectForCopy(txView(editor.store), ids);
  const assetIds = new Set(elements.filter((e) => e.type === "image").map((e) => e.data.assetId));
  const assets = [...assetIds].map((id) => editor.store.assets.get(id)).filter(Boolean);
  return JSON.stringify({ type: MARKER, version: 1, elements, assets });
}

/** @returns {{elements: object[], assets: object[]} | null} null when text is not a Fieldline payload */
export function parseClipboard(text, registry) {
  if (typeof text !== "string" || text.length > MAX_CLIPBOARD_CHARS || !text.includes(MARKER)) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || raw.type !== MARKER || !Array.isArray(raw.elements)) return null;
  if (raw.elements.length > LIMITS.elements) throw new Error("Clipboard holds too many elements");
  const elements = [];
  const ids = new Set();
  for (const r of raw.elements) {
    if (!registry.has(r?.type)) continue;
    const el = normalizeElement(r, registry);
    if (ids.has(el.id) || elementErrors(el, registry).length) continue;
    ids.add(el.id);
    elements.push(el);
  }
  for (const el of elements) {
    if (el.parentId && !ids.has(el.parentId)) el.parentId = null;
  }
  const assets = Array.isArray(raw.assets)
    ? raw.assets.filter((a) => a && typeof a.id === "string" && /^a_[0-9a-f]{8,64}$/.test(a.id) && typeof a.mime === "string").map((a) => ({
        id: a.id,
        mime: a.mime,
        width: Number(a.width) || 0,
        height: Number(a.height) || 0,
        bytes: Number(a.bytes) || 0,
        name: String(a.name ?? "").slice(0, 120),
      }))
    : [];
  return { elements, assets };
}

/**
 * Editor clipboard state: keeps an in-memory copy so copy/paste works even when the system
 * clipboard is unavailable or permission is denied.
 */
export class ClipboardController {
  constructor(editor) {
    this.editor = editor;
    this.memory = null;
    this.pasteCount = 0;
    this.lastSource = null;
  }

  copy(cut = false) {
    const editor = this.editor;
    if (!editor.selection.length) return null;
    const text = serializeSelection(editor);
    this.memory = text;
    this.pasteCount = 0;
    if (cut && !editor.readOnly) {
      editor.transaction("Cut", (tx, env) => deleteElements(tx, env, selectionRoots(tx, editor.selection)), { select: [] });
    }
    return text;
  }

  /** Writes to the system clipboard when allowed; always keeps the in-memory copy. */
  async copyToSystem(cut = false) {
    const text = this.copy(cut);
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      this.editor.emit("notice", { message: "Copied inside Fieldline. The system clipboard was not available." });
      return false;
    }
  }

  /**
   * Pastes a payload (or the in-memory copy). Repeated pastes of the same payload step diagonally;
   * when `at` (world point) is given, the pasted content is centered there.
   */
  paste(text = this.memory, { at = null } = {}) {
    const editor = this.editor;
    if (editor.readOnly || !text) return false;
    const parsed = parseClipboard(text, editor.registry);
    if (!parsed || !parsed.elements.length) return false;
    if (text === this.lastSource) this.pasteCount++;
    else {
      this.pasteCount = 1;
      this.lastSource = text;
    }
    let dx = 16 * this.pasteCount;
    let dy = 16 * this.pasteCount;
    if (at) {
      const roots = parsed.elements.filter((e) => !e.parentId && e.type !== "connector" && e.type !== "group");
      if (roots.length) {
        const minX = Math.min(...roots.map((e) => e.x));
        const minY = Math.min(...roots.map((e) => e.y));
        const maxX = Math.max(...roots.map((e) => e.x + e.w));
        const maxY = Math.max(...roots.map((e) => e.y + e.h));
        dx = at.x - (minX + maxX) / 2;
        dy = at.y - (minY + maxY) / 2;
      }
    }
    const result = editor.transaction(
      "Paste",
      (tx, env) => {
        for (const a of parsed.assets) if (!tx.getAsset(a.id)) tx.putAsset(a);
        return insertClones(tx, env, parsed.elements, { dx, dy });
      },
      { select: (created) => selectionRoots(txView(editor.store), created.map((c) => c.id)) },
    );
    return result.ok;
  }

  /** Copies only the style of the first selected element. */
  copyStyle() {
    const el = this.editor.getSelectedElements()[0];
    if (!el) return false;
    this.style = { ...el.style };
    return true;
  }

  pasteStyle() {
    const editor = this.editor;
    if (!this.style || !editor.selection.length) return false;
    const style = this.style;
    editor.transaction("Paste style", (tx) => {
      for (const id of editor.selection) if (tx.get(id)) tx.update(id, { style });
    });
    return true;
  }
}
