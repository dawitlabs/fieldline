import { compose, rotation, translation } from "./geometry/matrix.js";
import { localGeometry } from "./scene/geometry.js";
import { connectorLabelBox } from "./render/painter.js";
import { FONT_STACKS } from "./render/text-layout.js";

/**
 * In-place text editing with a native <textarea> positioned over the element with a CSS
 * transform derived from the camera and element rotation. The browser handles caret, selection,
 * IME composition, spellcheck and native undo inside the draft; the document receives one
 * transaction when editing ends.
 */
export class TextEditor {
  constructor(editor) {
    this.editor = editor;
    this.el = null;
    this.textarea = null;
    this.original = "";
    this.createdWithEntry = null;
  }

  get active() {
    return this.textarea !== null;
  }

  open(el, { selectAll = false, createdEntry = null } = {}) {
    this.commit();
    const editor = this.editor;
    this.el = el;
    this.original = el.text;
    this.createdWithEntry = createdEntry;
    const ta = document.createElement("textarea");
    ta.className = "fl-text-editor";
    ta.value = el.text;
    ta.spellcheck = true;
    ta.setAttribute("aria-label", el.type === "connector" ? "Connector label" : "Text");
    ta.setAttribute("autocomplete", "off");
    ta.addEventListener("input", () => this.#onInput());
    ta.addEventListener("keydown", (e) => this.#onKeyDown(e));
    ta.addEventListener("blur", () => this.commit());
    ta.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.textarea = ta;
    editor.editingId = el.id;
    editor.root.append(ta);
    this.reposition();
    ta.focus({ preventScroll: true });
    if (selectAll) ta.select();
    else ta.setSelectionRange(ta.value.length, ta.value.length);
    editor.renderer.invalidate("all");
  }

  #onKeyDown(e) {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      this.commit();
      this.editor.focus();
    }
  }

  #draftElement() {
    const text = this.textarea.value;
    return { ...this.el, text, ...this.editor.sizeForText(this.el, text) };
  }

  #onInput() {
    const draft = this.#draftElement();
    if (this.el.type === "text") this.editor.setPreview(new Map([[this.el.id, draft]]));
    this.reposition();
  }

  /** Recomputes the textarea transform (after camera moves or text growth). */
  reposition() {
    const ta = this.textarea;
    if (!ta) return;
    const editor = this.editor;
    const el = this.#draftElement();
    const style = el.style;
    const cam = editor.camera;
    let box;
    let m;
    if (el.type === "connector") {
      const route = editor.scene.route(el.id);
      if (!route) return;
      const lb = connectorLabelBox({ ...el, text: el.text || " " }, route, editor.measurer);
      box = { x: lb.center.x - Math.max(lb.w, 120) / 2, y: lb.center.y - lb.h / 2, w: Math.max(lb.w, 120), h: Math.max(lb.h, style.fontSize * 1.6) };
      m = compose(translation(cam.x, cam.y), [cam.zoom, 0, 0, cam.zoom, 0, 0]);
    } else {
      const g = localGeometry(el, editor.registry);
      box = g?.text ?? { x: 0, y: 0, w: el.w, h: el.h };
      if (el.flipX) box = { ...box, x: el.w - box.x - box.w };
      if (el.flipY) box = { ...box, y: el.h - box.y - box.h };
      m = compose(
        translation(cam.x, cam.y),
        [cam.zoom, 0, 0, cam.zoom, 0, 0],
        translation(el.x + el.w / 2, el.y + el.h / 2),
        rotation(el.rotation),
        translation(-el.w / 2, -el.h / 2),
      );
    }
    const auto = el.type === "text" && el.data.autoWidth;
    const layout = editor.measurer.layout(el.text || " ", style, auto ? Infinity : Math.max(box.w, 1));
    const height = Math.max(layout.height, style.fontSize * style.lineHeight);
    let top = box.y;
    if (style.verticalAlign === "middle" && el.type !== "text") top = box.y + (box.h - height) / 2;
    else if (style.verticalAlign === "bottom" && el.type !== "text") top = box.y + box.h - height;
    const width = auto ? Math.max(layout.width + style.fontSize, 40) : box.w;
    // iOS Safari zooms the page into a focused field whose font is under 16px, so on touch the
    // field is laid out at 16px and scaled down to the element's size instead.
    const k = style.fontSize < 16 && matchMedia("(pointer: coarse)").matches ? style.fontSize / 16 : 1;
    Object.assign(ta.style, {
      left: "0px",
      top: "0px",
      width: `${width / k}px`,
      height: `${(height + 2) / k}px`,
      font: `${style.fontStyle === "italic" ? "italic " : ""}${style.fontWeight} ${style.fontSize / k}px/${style.lineHeight} ${FONT_STACKS[style.fontFamily]}`,
      color: style.textColor,
      textAlign: el.type === "connector" ? "center" : style.textAlign,
      whiteSpace: auto ? "pre" : "pre-wrap",
      transformOrigin: "0 0",
      transform: `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4]}, ${m[5]}) translate(${box.x}px, ${top}px)${k === 1 ? "" : ` scale(${k})`}`,
    });
  }

  /** Ends editing and writes the text as one undoable change (or removes an empty new text element). */
  commit() {
    const ta = this.textarea;
    if (!ta) return;
    const editor = this.editor;
    const el = this.el;
    const text = ta.value.replace(/\r\n?/g, "\n");
    this.textarea = null;
    this.el = null;
    editor.editingId = null;
    ta.remove();
    editor.clearPreview();
    const current = editor.store.get(el.id);
    if (current) {
      if (current.type === "text" && text.trim() === "") {
        const top = editor.history.undoStack[editor.history.undoStack.length - 1];
        if (this.createdWithEntry && top === this.createdWithEntry && current.text === "") {
          editor.history.undo();
          editor.history.redoStack.pop();
          editor.emit("history", { canUndo: editor.canUndo(), canRedo: editor.canRedo() });
        } else {
          editor.transaction("Delete empty text", (tx) => tx.remove(el.id), { select: [] });
        }
      } else if (text !== current.text) {
        editor.transaction("Edit text", (tx) => tx.update(el.id, { text, ...editor.sizeForText(current, text) }));
      }
    }
    this.createdWithEntry = null;
    editor.renderer.invalidate("all");
  }

  dispose() {
    this.textarea?.remove();
    this.textarea = null;
  }
}
