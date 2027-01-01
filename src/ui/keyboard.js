let installed = false;

/**
 * Keeps the app inside the visual viewport, so an on-screen keyboard shrinks it instead of
 * covering it, and keeps the focused field in view. Phones overlay the keyboard on the page (iOS
 * always, Android by default), and `position: fixed` content does not move out of its way.
 * Sets --vv-top and --kb on the root; styles/app.css and styles/base.css use them.
 */
export function trackKeyboard(getEditor) {
  const vv = window.visualViewport;
  if (installed || !vv) return;
  installed = true;
  const root = document.documentElement;
  let frame = 0;

  const update = () => {
    frame = 0;
    // While the user pinch-zooms the page the visual viewport moves for a different reason.
    const zoomed = Math.abs((vv.scale ?? 1) - 1) > 0.01;
    const top = zoomed ? 0 : Math.max(0, vv.offsetTop);
    const kb = zoomed ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty("--vv-top", `${top}px`);
    root.style.setProperty("--kb", `${kb}px`);
    if (kb > 0) root.dataset.keyboard = "open";
    else delete root.dataset.keyboard;
    requestAnimationFrame(reveal);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  const reveal = () => {
    const el = document.activeElement;
    if (!el || !el.matches?.("input, textarea, select, [contenteditable]")) return;
    if (el.classList.contains("fl-text-editor")) revealTextEditor(el, getEditor());
    else el.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  document.addEventListener("focusin", () => root.dataset.keyboard && requestAnimationFrame(reveal));
  document.addEventListener("input", (e) => {
    if (root.dataset.keyboard && e.target.classList?.contains("fl-text-editor")) revealTextEditor(e.target, getEditor());
  }, true);
  update();
}

/** Pans the board so the canvas text editor sits between the top bar and the bottom of the visible area. */
function revealTextEditor(textarea, editor) {
  if (!editor) return;
  const view = editor.root.getBoundingClientRect();
  const bar = document.querySelector(".docbar")?.getBoundingClientRect();
  const top = Math.max(view.top, bar ? bar.bottom : view.top) + 8;
  const bottom = view.bottom - 8;
  const r = textarea.getBoundingClientRect();
  let dy = 0;
  if (r.bottom > bottom) dy = bottom - r.bottom;
  if (r.top + dy < top) dy = top - r.top;
  if (Math.abs(dy) >= 1) editor.setCamera({ ...editor.camera, y: editor.camera.y + dy });
}
