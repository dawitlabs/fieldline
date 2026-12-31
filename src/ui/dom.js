import { formatBinding } from "../engine/input/keymap.js";

/**
 * Small element factory: h("button", {class: "btn", onclick}, "Label"). Attributes starting with
 * "on" become listeners; text children are inserted as text nodes, never parsed as HTML.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function icon(name, cls = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", `icon ${cls}`.trim());
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

let tooltipEl = null;
let tooltipTimer = 0;

function showTooltip(target) {
  const label = target.dataset.tip ?? target.getAttribute("aria-label");
  if (!label || matchMedia("(pointer: coarse)").matches) return;
  hideTooltip();
  tooltipEl = h("div", { class: "tooltip", role: "presentation" }, label, target.dataset.keys ? target.dataset.keys.split("|").map((k) => h("kbd", {}, formatBinding(k))) : null);
  document.body.append(tooltipEl);
  const r = target.getBoundingClientRect();
  const t = tooltipEl.getBoundingClientRect();
  const place = target.dataset.tipPlace ?? "bottom";
  let x = r.left + r.width / 2 - t.width / 2;
  let y = r.bottom + 6;
  if (place === "right") {
    x = r.right + 8;
    y = r.top + r.height / 2 - t.height / 2;
  } else if (place === "top") y = r.top - t.height - 6;
  x = Math.max(6, Math.min(innerWidth - t.width - 6, x));
  y = Math.max(6, Math.min(innerHeight - t.height - 6, y));
  tooltipEl.style.left = `${x}px`;
  tooltipEl.style.top = `${y}px`;
}

export function hideTooltip() {
  clearTimeout(tooltipTimer);
  tooltipEl?.remove();
  tooltipEl = null;
}

/** Delegated tooltips for any element with aria-label or data-tip inside root. */
export function installTooltips(root) {
  root.addEventListener("pointerover", (e) => {
    const t = e.target.closest?.("[data-tip], .btn[aria-label]");
    if (!t || e.pointerType === "touch") return;
    clearTimeout(tooltipTimer);
    tooltipTimer = setTimeout(() => showTooltip(t), 450);
  });
  root.addEventListener("pointerout", hideTooltip);
  root.addEventListener("pointerdown", hideTooltip);
  root.addEventListener("focusin", (e) => {
    const t = e.target.closest?.("[data-tip], .btn[aria-label]");
    if (t?.matches(":focus-visible")) showTooltip(t);
  });
  root.addEventListener("focusout", hideTooltip);
}

export function iconButton(name, label, { onclick, keys, cls = "", place, pressed, attrs = {} } = {}) {
  return h(
    "button",
    {
      class: `btn btn-icon ${cls}`.trim(),
      type: "button",
      "aria-label": label,
      "data-keys": keys?.length ? keys.join("|") : undefined,
      "data-tip-place": place,
      "aria-pressed": pressed === undefined ? undefined : String(pressed),
      onclick,
      ...attrs,
    },
    icon(name),
  );
}

export function formatRelativeTime(ts, now = Date.now()) {
  const s = Math.round((now - ts) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (Math.abs(s) < 45) return "just now";
  if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (Math.abs(s) < 86_400) return rtf.format(-Math.round(s / 3600), "hour");
  if (Math.abs(s) < 86_400 * 7) return rtf.format(-Math.round(s / 86_400), "day");
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(ts);
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return "unknown";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename, style: { display: "none" } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Opens a native file picker and resolves with the chosen files (empty when cancelled). */
export function pickFiles({ accept = "", multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, multiple, style: { display: "none" } });
    input.addEventListener("change", () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    });
    input.addEventListener("cancel", () => {
      resolve([]);
      input.remove();
    });
    document.body.append(input);
    input.click();
  });
}
