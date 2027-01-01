import { api, ApiError, errorText } from "../app/api.js";
import { ensureCloudStyles, ROLE_LABELS } from "../app/cloud.js";
import { formatRelativeTime, h } from "./dom.js";
import { toast } from "./overlays.js";

/**
 * In-app invitations and notifications (no email anywhere): the list on the account page and in the
 * Cloud tab, and the unread badge on the library's account button.
 */

const signedOut = (app, error) => {
  if (!(error instanceof ApiError) || error.status !== 401) return false;
  app.setPref("account", null);
  return true;
};

/** Adds the unread count to an element (the library's account button). Silent on any failure. */
export async function showUnreadBadge(app, target) {
  ensureCloudStyles();
  let res;
  try {
    res = await api("notifications");
  } catch (error) {
    signedOut(app, error);
    return;
  }
  target.querySelector(".cloud-badge")?.remove();
  const unread = Number(res?.unread) || 0;
  if (!unread || !target.isConnected) return;
  const label = `${unread > 99 ? "99+" : unread} unread`;
  target.append(h("span", { class: "cloud-badge", "aria-hidden": "true" }, unread > 99 ? "99+" : String(unread)));
  target.setAttribute("aria-label", `${target.getAttribute("aria-label") ?? target.textContent}, ${label}`);
}

/** Pending invitations with Accept and Decline. Calls onChange after either. */
export function invitationList(app, { onChange = () => {} } = {}) {
  ensureCloudStyles();
  const list = h("ul", { class: "list-plain account-list cloud-invitations", "aria-label": "Invitations" });
  const status = h("p", { class: "small muted", role: "status" }, "Loading invitations…");
  const el = h("div", {}, status, list);

  async function answer(inv, accept, button) {
    button.disabled = true;
    try {
      const res = await api(`invitations/${inv.id}/${accept ? "accept" : "decline"}`, { method: "POST" });
      toast(accept ? `You joined "${inv.boardTitle}".` : "Invitation declined.", accept ? { action: { label: "Open", run: () => (location.hash = `#/c/${res.boardId}`) } } : {});
    } catch (error) {
      if (!signedOut(app, error)) toast(error instanceof ApiError && error.status === 404 ? "That invitation is no longer open." : errorText(error), { tone: "danger" });
    }
    await load();
    onChange();
  }

  async function load() {
    let res;
    try {
      res = await api("invitations");
    } catch (error) {
      status.textContent = signedOut(app, error) ? "You are signed out." : errorText(error);
      return;
    }
    const items = Array.isArray(res?.invitations) ? res.invitations : [];
    status.textContent = items.length ? "" : "No invitations right now.";
    list.replaceChildren(
      ...items.map((inv) => {
        const accept = h("button", { class: "btn btn-s btn-primary", type: "button", onclick: (e) => answer(inv, true, e.currentTarget) }, "Accept");
        const decline = h("button", { class: "btn btn-s btn-outline", type: "button", onclick: (e) => answer(inv, false, e.currentTarget) }, "Decline");
        return h(
          "li",
          {},
          h("span", { class: "grow" }, h("strong", {}, inv.boardTitle), h("span", { class: "small muted account-meta" }, `${inv.invitedBy} invited you as ${(ROLE_LABELS[inv.role] ?? inv.role).toLowerCase()}, ${formatRelativeTime(Date.parse(inv.createdAt))}`)),
          accept,
          decline,
        );
      }),
    );
  }

  return { el, load, ready: load(), count: () => list.children.length };
}

function describe(n) {
  const p = n.payload ?? {};
  if (n.kind === "invitation") return `${p.from} invited you to "${p.boardTitle}" as ${(ROLE_LABELS[p.role] ?? String(p.role)).toLowerCase()}.`;
  if (n.kind === "comment_reply") return `${p.from} replied on "${p.boardTitle}": ${p.excerpt}`;
  return "Something changed on one of your cloud boards.";
}

/** The account page section: invitations first, then recent notifications with "Mark all read". */
export function renderInbox(app, host) {
  const invitations = invitationList(app, { onChange: () => loadNotes() });
  const notes = h("ul", { class: "list-plain account-list cloud-notes", "aria-label": "Notifications" });
  const notesStatus = h("p", { class: "small muted", role: "status" }, "Loading notifications…");
  const markAll = h("button", { class: "btn btn-s btn-outline", type: "button", hidden: true, onclick: () => markRead(unreadIds) }, "Mark all read");
  let unreadIds = [];
  host.replaceChildren(h("h3", {}, "Invitations"), invitations.el, h("div", { class: "cloud-notes-head" }, h("h3", {}, "Notifications"), markAll), notesStatus, notes);

  async function markRead(ids) {
    if (!ids.length) return;
    try {
      await api("notifications/read", { method: "POST", body: { ids: ids.slice(0, 100) } });
    } catch (error) {
      if (!signedOut(app, error)) toast(errorText(error), { tone: "danger" });
    }
    loadNotes();
  }

  async function loadNotes() {
    let res;
    try {
      res = await api("notifications");
    } catch (error) {
      notesStatus.textContent = signedOut(app, error) ? "You are signed out." : errorText(error);
      return;
    }
    const items = Array.isArray(res?.notifications) ? res.notifications : [];
    unreadIds = items.filter((n) => !n.readAt).map((n) => n.id);
    markAll.hidden = !unreadIds.length;
    notesStatus.textContent = items.length ? "" : "Nothing yet. Invitations and replies to your comments appear here.";
    notes.replaceChildren(
      ...items.map((n) =>
        h(
          "li",
          { "data-unread": String(!n.readAt) },
          h("span", { class: "grow" }, !n.readAt ? h("span", { class: "tag" }, "New") : null, " ", describe(n), h("span", { class: "small muted account-meta" }, formatRelativeTime(Date.parse(n.createdAt)))),
          n.kind === "comment_reply" && n.payload?.boardId
            ? h("a", { class: "btn btn-s btn-outline", href: `#/c/${encodeURIComponent(n.payload.boardId)}`, onclick: () => !n.readAt && markRead([n.id]) }, "Open board")
            : null,
        ),
      ),
    );
  }

  loadNotes();
}
