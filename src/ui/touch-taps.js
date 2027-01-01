/**
 * Touch taps on buttons act when the finger lifts on the same button. Browsers can drop the click
 * that should follow a touch: Chromium did so for the first tap after a pen stroke, and iOS Safari
 * treats a first tap as hover when it changes anything on screen. The native click that may still
 * follow is swallowed so the action runs once.
 */
let touchTapsInstalled = false;
export function installTouchTaps(root = document) {
  if (touchTapsInstalled) return;
  touchTapsInstalled = true;
  let down = null;
  // performance.now() starts at page load, so 0 would swallow every click in the first 700 ms.
  let tappedAt = -Infinity;
  root.addEventListener("pointerdown", (e) => {
    const b = e.pointerType === "touch" ? e.target.closest?.("button:not([disabled])") : null;
    down = b ? { b, id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  }, true);
  root.addEventListener("pointercancel", () => (down = null), true);
  root.addEventListener("pointerup", (e) => {
    if (!down || e.pointerId !== down.id) return;
    const { b, x, y } = down;
    down = null;
    if (Math.hypot(e.clientX - x, e.clientY - y) > 10 || !b.isConnected || b.disabled) return;
    if (b.dataset.holdOpened) {
      delete b.dataset.holdOpened;
      tappedAt = performance.now();
      return;
    }
    tappedAt = performance.now();
    b.click();
  }, true);
  root.addEventListener("click", (e) => {
    if (!e.isTrusted || performance.now() - tappedAt > 700) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
