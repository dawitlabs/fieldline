import { api, ApiError, errorText } from "../app/api.js";
import { ensureCloudStyles, ROLE_LABELS, saveToCloud } from "../app/cloud.js";
import { formatRelativeTime, h, icon, iconButton } from "./dom.js";
import { invitationList } from "./cloud-inbox.js";
import { confirmDialog, showMenu, toast } from "./overlays.js";

/**
 * The library's Cloud tab: boards the user owns or was invited to, plus open invitations. Nothing
 * here reads or writes the boards stored on this device.
 */
export async function renderCloudTab(app, { grid, status, query }) {
  ensureCloudStyles();
  const invitations = invitationList(app, { onChange: () => renderCloudTab(app, { grid, status, query }) });
  const invitationsBox = h("section", { class: "cloud-invite-box", "aria-label": "Invitations", hidden: true }, h("h2", {}, "Invitations"), invitations.el);
  status.textContent = "Loading cloud boards…";
  grid.replaceChildren();
  let res;
  try {
    res = await api("boards");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      app.setPref("account", null);
      status.textContent = "";
      grid.replaceChildren(h("div", { class: "empty", style: { gridColumn: "1 / -1" } }, h("strong", {}, "You are signed out"), h("a", { class: "btn btn-primary", href: "#/signin?next=library" }, "Sign in")));
      return;
    }
    status.textContent = "";
    grid.replaceChildren(h("div", { class: "empty", style: { gridColumn: "1 / -1" } }, h("strong", {}, "Could not load your cloud boards"), h("span", {}, errorText(error)), h("button", { class: "btn btn-outline", type: "button", onclick: () => renderCloudTab(app, { grid, status, query }) }, "Try again")));
    return;
  }
  const boards = (Array.isArray(res?.boards) ? res.boards : []).filter((b) => !query || b.title.toLowerCase().includes(query));
  status.textContent = query ? `${boards.length} cloud board${boards.length === 1 ? "" : "s"} found` : "";
  grid.replaceChildren(invitationsBox);
  invitations.ready.then(() => (invitationsBox.hidden = invitations.count() === 0));
  if (!boards.length) {
    grid.append(
      h(
        "div",
        { class: "empty", style: { gridColumn: "1 / -1" } },
        h("strong", {}, query ? "No cloud boards match that search" : "No cloud boards yet"),
        h("span", {}, "Open a board's menu in the Boards tab and choose \"Save to cloud\" to share it with people by username. Boards on this device stay where they are."),
      ),
    );
    return;
  }
  for (const b of boards) grid.append(card(app, b, () => renderCloudTab(app, { grid, status, query })));
}

function card(app, b, refresh) {
  const meta = `${ROLE_LABELS[b.role] ?? b.role}${b.role === "owner" ? "" : ` · ${b.owner}'s`} · edited ${formatRelativeTime(Date.parse(b.updatedAt))} · ${b.elementCount} element${b.elementCount === 1 ? "" : "s"}`;
  return h(
    "article",
    { class: "board-card cloud-card", role: "listitem" },
    h(
      "a",
      { class: "board-open", href: `#/c/${encodeURIComponent(b.id)}`, "aria-label": `Open ${b.title}` },
      h("div", { class: "board-thumb" }, icon("boards")),
      h("div", { class: "board-meta" }, h("strong", {}, b.title), h("span", {}, meta)),
    ),
    iconButton("more", `Actions for ${b.title}`, { cls: "board-more btn-s", onclick: (e) => menu(app, b, e.currentTarget, refresh) }),
  );
}

function menu(app, b, anchor, refresh) {
  showMenu(
    [
      { label: "Open", icon: "chevron", run: () => (location.hash = `#/c/${encodeURIComponent(b.id)}`) },
      { label: "Members…", icon: "user", run: async () => (await import("./members-dialog.js")).openMembersDialog(app, b) },
      "-",
      b.role === "owner"
        ? { label: "Delete from the cloud…", icon: "trash", danger: true, run: () => remove(app, b, refresh) }
        : { label: "Leave board…", icon: "trash", danger: true, run: async () => (await import("./members-dialog.js")).openMembersDialog(app, b) },
    ],
    { anchor, label: "Cloud board actions" },
  );
}

async function remove(app, b, refresh) {
  const ok = await confirmDialog({ title: "Delete this cloud board?", message: `"${b.title}", its comments and its cloud history are deleted for everyone on it. Boards on this device are not affected. This cannot be undone.`, confirm: "Delete for everyone", danger: true });
  if (!ok) return;
  try {
    await api(`boards/${encodeURIComponent(b.id)}`, { method: "DELETE" });
    toast(`Deleted "${b.title}" from the cloud.`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) app.setPref("account", null);
    toast(errorText(error), { tone: "danger" });
  }
  refresh();
}

/** "Save to cloud" from the Boards tab: reads the local board and uploads a copy. */
export async function uploadLocalBoard(app, boardId) {
  const loaded = await app.repo.loadBoard(boardId);
  if (!loaded) return;
  await saveToCloud(app, { meta: loaded.doc.meta, elements: loaded.doc.elements, assets: loaded.doc.assets });
}
