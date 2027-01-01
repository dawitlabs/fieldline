import { formatBinding } from "../engine/input/keymap.js";
import { h, icon } from "./dom.js";

// Toasts ----------------------------------------------------------------------------------------

let toastHost = null;

/** Shows a short message. Errors stay until dismissed; info disappears after a few seconds. */
export function toast(message, { tone = "info", action = null, timeout = tone === "danger" ? 0 : 4000 } = {}) {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(toastHost);
  }
  const close = () => el.remove();
  const el = h(
    "div",
    { class: "toast", "data-tone": tone, role: tone === "danger" ? "alert" : undefined },
    h("span", { class: "grow" }, message),
    action ? h("button", { class: "btn btn-s", type: "button", onclick: () => { action.run(); close(); } }, action.label) : null,
    h("button", { class: "btn btn-s btn-icon", type: "button", "aria-label": "Dismiss", onclick: close }, icon("close", "icon-s")),
  );
  toastHost.append(el);
  while (toastHost.children.length > 3) toastHost.firstChild.remove();
  if (timeout) setTimeout(close, timeout);
  return close;
}

// Menus -----------------------------------------------------------------------------------------

let openMenu = null;

export function closeMenu() {
  if (!openMenu) return;
  const { el, restore, onKey, onDown } = openMenu;
  openMenu = null;
  el.remove();
  document.removeEventListener("keydown", onKey, true);
  document.removeEventListener("pointerdown", onDown, true);
  restore?.focus?.({ preventScroll: true });
}

/**
 * Opens a menu at a point or under an anchor.
 * items: {label, icon?, keys?, run, disabled?: string|boolean, danger?} | "-" | {heading}
 */
export function showMenu(items, { x, y, anchor = null, touch = false, label = "Menu", restoreFocus = document.activeElement } = {}) {
  closeMenu();
  const el = h("div", { class: "menu", role: "menu", "aria-label": label });
  const buttons = [];
  for (const item of items) {
    if (!item) continue;
    if (item === "-") {
      el.append(h("div", { role: "separator" }));
      continue;
    }
    if (item.heading) {
      el.append(h("div", { class: "menu-label", role: "presentation" }, item.heading));
      continue;
    }
    const disabled = item.disabled === true || typeof item.disabled === "string";
    const b = h(
      "button",
      {
        role: "menuitem",
        type: "button",
        tabindex: "-1",
        class: item.danger ? "danger" : "",
        "aria-disabled": disabled ? "true" : undefined,
        title: typeof item.disabled === "string" ? item.disabled : undefined,
        onclick: () => {
          if (disabled) return;
          closeMenu();
          item.run();
        },
      },
      item.icon ? icon(item.icon, "icon-s") : h("span", { style: { width: "16px", flex: "none" } }),
      h("span", { class: "grow" }, item.label),
      item.keys?.length ? h("kbd", {}, formatBinding(item.keys[0])) : null,
    );
    buttons.push(b);
    el.append(b);
  }
  document.body.append(el);
  const rect = el.getBoundingClientRect();
  let px = x;
  let py = y;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    px = r.left;
    py = r.bottom + 4;
    if (py + rect.height > innerHeight - 8) py = r.top - rect.height - 4;
    if (px + rect.width > innerWidth - 8) px = r.right - rect.width;
  } else if (touch) {
    // Keep the menu clear of the finger that opened it: above the touch point when it fits,
    // otherwise on the roomier side, scrolling if it is taller than that side.
    const finger = 28;
    const above = y - finger - 8;
    const below = innerHeight - 8 - y - finger;
    const height = Math.min(rect.height, Math.max(above, below));
    if (height < rect.height) el.style.maxHeight = `${height}px`;
    px = x - rect.width / 2;
    py = rect.height <= above || above >= below ? y - finger - height : y + finger;
    rect.height = height;
  }
  px = Math.max(8, Math.min(innerWidth - rect.width - 8, px));
  py = Math.max(8, Math.min(innerHeight - rect.height - 8, py));
  el.style.left = `${px}px`;
  el.style.top = `${py}px`;
  const focusAt = (i) => buttons[(i + buttons.length) % buttons.length]?.focus();
  const onKey = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusAt(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusAt(i < 0 ? -1 : i - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusAt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusAt(-1);
    } else if (e.key === "Tab") closeMenu();
  };
  const onDown = (e) => {
    if (!el.contains(e.target)) closeMenu();
  };
  document.addEventListener("keydown", onKey, true);
  setTimeout(() => document.addEventListener("pointerdown", onDown, true), 0);
  openMenu = { el, restore: restoreFocus, onKey, onDown };
  focusAt(0);
  return el;
}

// Dialogs ---------------------------------------------------------------------------------------

/**
 * Creates a modal <dialog> with header, body and optional footer. Uses the native dialog for
 * focus trapping, Escape and inert background. Returns {dialog, body, foot, close}.
 */
export function createDialog(title, { wide = false, onClose, cls = "" } = {}) {
  const restore = document.activeElement;
  const titleId = `dlg-${Math.random().toString(36).slice(2, 8)}`;
  const body = h("div", { class: "dialog-body" });
  const foot = h("div", { class: "dialog-foot" });
  const dialog = h(
    "dialog",
    { class: `dialog ${wide ? "dialog-wide" : ""} ${cls}`.trim(), "aria-labelledby": titleId },
    h("div", { class: "dialog-head" }, h("h2", { id: titleId }, title), h("button", { class: "btn btn-icon", type: "button", "aria-label": "Close", onclick: () => close() }, icon("close"))),
    body,
    foot,
  );
  let closed = false;
  const close = (value) => {
    if (closed) return;
    closed = true;
    dialog.close();
    dialog.remove();
    onClose?.(value);
    restore?.focus?.({ preventScroll: true });
  };
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  document.body.append(dialog);
  queueMicrotask(() => {
    if (!foot.children.length) foot.remove();
    dialog.showModal();
  });
  return { dialog, body, foot, close };
}

export function confirmDialog({ title, message, confirm = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const d = createDialog(title, { onClose: (v) => resolve(Boolean(v)) });
    d.body.append(h("p", {}, message));
    d.foot.append(
      h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close(false) }, "Cancel"),
      h("button", { class: `btn ${danger ? "btn-accent" : "btn-primary"}`, type: "button", onclick: () => d.close(true), autofocus: true }, confirm),
    );
  });
}

export function promptDialog({ title, label, value = "", confirm = "Save", maxLength = 200 }) {
  return new Promise((resolve) => {
    const d = createDialog(title, { onClose: (v) => resolve(typeof v === "string" ? v : null) });
    const input = h("input", { class: "input", value, maxlength: maxLength, autofocus: true });
    const form = h(
      "form",
      { class: "field", onsubmit: (e) => { e.preventDefault(); d.close(input.value.trim()); } },
      h("label", { class: "field" }, h("span", {}, label), input),
    );
    d.body.append(form);
    d.foot.append(
      h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close(null) }, "Cancel"),
      h("button", { class: "btn btn-primary", type: "button", onclick: () => d.close(input.value.trim()) }, confirm),
    );
    queueMicrotask(() => input.select());
  });
}
