import { APP_VERSION } from "../app/version.js";
import { h } from "./dom.js";
import { createDialog } from "./overlays.js";

const CHANGES = [
  "On phones and tablets, the first tap on a tool after drawing now always switches tools, so the eraser and other tools respond right away.",
  "Tap Draw or Shapes again while it is selected to pick a pen or shape type. Press and hold still works too.",
  "Password eye on every password field: show or hide what you typed.",
  "Updates now apply automatically on the next visit. Pages already open keep working on the version they started with.",
  "The build number is shown in Settings, so you can always tell which version you run.",
];

/** Shown once after the app reloads into a new version. */
export function openWhatsNew() {
  const d = createDialog(`What's new in Fieldline ${APP_VERSION}`, { cls: "whats-new" });
  d.body.append(
    h("ul", { class: "whats-new-list", style: { display: "grid", gap: "8px", margin: "0 0 16px", paddingLeft: "20px", listStyle: "disc" } }, ...CHANGES.map((text) => h("li", {}, text))),
    h("p", { class: "small muted" }, h("a", { href: "changelog", target: "_blank", rel: "noopener" }, "Read the full changelog"), " for every change in this version."),
  );
  d.foot.append(h("button", { class: "btn btn-primary", type: "button", autofocus: true, onclick: () => d.close() }, "Got it"));
  return d;
}
