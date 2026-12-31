import { h, icon, iconButton } from "./dom.js";
import { toast } from "./overlays.js";

/**
 * Presentation mode: frames are slides, ordered top-to-bottom then left-to-right (or by the
 * order set in the outline for siblings at the same position). Editing is disabled while
 * presenting; Escape exits and restores the previous camera.
 */
export function createPresentation(app, view) {
  const editor = view.editor;
  let frames = [];
  let index = 0;
  let saved = null;
  let bar = null;
  let label = null;

  function orderedFrames() {
    return [...editor.store.elements.values()]
      .filter((el) => el.type === "frame" && !editor.isEffectivelyHidden(el))
      .sort((a, b) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x || (a.id < b.id ? -1 : 1));
  }

  function show(i) {
    frames = orderedFrames().filter((f) => editor.store.get(f.id));
    if (!frames.length) {
      stop();
      toast("All frames were removed, so the presentation ended.");
      return;
    }
    index = Math.max(0, Math.min(frames.length - 1, i));
    const f = frames[index];
    editor.fit({ minX: f.x, minY: f.y, maxX: f.x + f.w, maxY: f.y + f.h }, { padding: 24, maxZoom: 8, animate: true });
    label.textContent = `${index + 1} / ${frames.length}`;
    editor.announce(`Slide ${index + 1} of ${frames.length}: ${f.name || "Frame"}`);
  }

  const onKey = (e) => {
    if (!view.presenting) return;
    if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) show(index + 1);
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) show(index - 1);
    else if (e.key === "Home") show(0);
    else if (e.key === "End") show(frames.length - 1);
    else if (e.key === "Escape") stop();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onResize = () => view.presenting && show(index);

  function start() {
    if (view.presenting) return;
    frames = orderedFrames();
    if (!frames.length) {
      toast("Add a frame (F) around the content you want to present. Each frame becomes a slide.");
      return;
    }
    saved = { camera: editor.getCamera(), selection: editor.getSelection(), readOnly: editor.readOnly };
    view.presenting = true;
    editor.cancelInteraction();
    editor.setSelection([]);
    editor.setReadOnly(true);
    view.el.dataset.mode = "present";
    label = h("span", { class: "label", "aria-live": "polite" });
    bar = h(
      "div",
      { class: "float present-bar", role: "toolbar", "aria-label": "Presentation" },
      iconButton("play-prev", "Previous slide", { onclick: () => show(index - 1) }),
      label,
      iconButton("play-next", "Next slide", { onclick: () => show(index + 1) }),
      h("span", { class: "sep" }),
      h("button", { class: "btn btn-s", type: "button", onclick: () => stop() }, icon("close", "icon-s"), "Exit"),
    );
    view.el.append(bar);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    const selectedFrame = saved.selection.map((id) => frames.findIndex((f) => f.id === id)).find((i) => i >= 0);
    show(selectedFrame ?? 0);
    editor.focus();
  }

  function stop(restore = true) {
    if (!view.presenting) return;
    view.presenting = false;
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onResize);
    bar?.remove();
    bar = null;
    view.el.dataset.mode = "edit";
    editor.setReadOnly(Boolean(app.readOnlyReason));
    if (restore && saved) {
      editor.setCamera(saved.camera, { animate: true });
      editor.setSelection(saved.selection);
    }
    if (location.hash.endsWith("/present")) history.replaceState(null, "", location.hash.replace(/\/present$/, ""));
  }

  return { start, stop };
}
