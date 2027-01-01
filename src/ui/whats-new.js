import { APP_VERSION } from "../app/version.js";
import { h } from "./dom.js";
import { createDialog } from "./overlays.js";

const CHANGES = [
  "Share a view-only link straight from the Share button, or a hosted link you can update, set to expire or revoke.",
  "Optional accounts: a username and a password, no email. Your local boards are never touched by signing in or out.",
  "Cloud boards: invite people by username as viewers, commenters or editors, comment on shapes and edit together live.",
  "Updates arrive on their own: Fieldline checks every hour and when you come back to the tab, and asks before it reloads.",
  "Phones: the welcome screen, the examples and the templates open at a size you can read.",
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
