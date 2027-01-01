import { api, ApiError, errorText } from "../app/api.js";
import { ensureCloudStyles, ROLE_LABELS } from "../app/cloud.js";
import { formatRelativeTime, h } from "./dom.js";
import { confirmDialog, createDialog, toast } from "./overlays.js";

const ROLES = ["viewer", "commenter", "editor"];
const ROLE_HINTS = { viewer: "can view", commenter: "can view and comment", editor: "can view, comment and edit" };

const roleSelect = (value, label, onchange) =>
  h(
    "select",
    { class: "select cloud-role-select", "aria-label": label, onchange },
    ROLES.map((r) => h("option", { value: r, selected: r === value }, `${ROLE_LABELS[r]}, ${ROLE_HINTS[r]}`)),
  );

/**
 * Members of one cloud board. Everyone sees who is on it; the owner invites by username (the answer
 * is the same whether or not the name exists), changes roles and removes people; others can leave.
 */
export function openMembersDialog(app, board) {
  ensureCloudStyles();
  const d = createDialog(`People on "${board.title}"`, { cls: "members-dialog", wide: true });
  const status = h("p", { class: "small muted", role: "status" }, "Loading members…");
  const list = h("ul", { class: "list-plain cloud-member-list", "aria-label": "Members" });
  const pendingList = h("ul", { class: "list-plain cloud-member-list", "aria-label": "Pending invitations" });
  const pendingSection = h("section", { class: "cloud-section", hidden: true }, h("h3", {}, "Pending invitations"), pendingList);
  const inviteNote = h("p", { class: "small", role: "status", "aria-live": "polite" });
  const username = h("input", { class: "input", name: "username", autocomplete: "off", autocapitalize: "none", spellcheck: "false", required: true, maxlength: 32, pattern: "[a-z0-9_\\-]{3,32}", "aria-label": "Username to invite", placeholder: "username" });
  const inviteRole = roleSelect("editor", "Role for the invited person");
  const inviteButton = h("button", { class: "btn btn-primary", type: "submit" }, "Invite");
  const inviteForm = h(
    "form",
    { class: "cloud-invite", onsubmit: (e) => {
      e.preventDefault();
      sendInvite();
    } },
    username,
    inviteRole,
    inviteButton,
  );
  const inviteSection = h(
    "section",
    { class: "cloud-section", hidden: board.role !== "owner" },
    h("h3", {}, "Invite by username"),
    h("p", { class: "small muted" }, "They see the invitation in Fieldline next time they open it. No email is sent."),
    inviteForm,
    inviteNote,
  );
  d.body.append(inviteSection, h("section", { class: "cloud-section" }, h("h3", {}, "Members"), status, list), pendingSection);
  d.foot.append(h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close() }, "Done"));
  load();

  function failed(error) {
    if (error instanceof ApiError && error.status === 401) {
      app.setPref("account", null);
      toast("You are signed out. Sign in again to manage members.", { tone: "danger" });
      d.close();
      return true;
    }
    if (error instanceof ApiError && error.status === 404) {
      toast("This board is no longer available to you.", { tone: "danger" });
      d.close();
      return true;
    }
    return false;
  }

  async function load() {
    let res;
    try {
      res = await api(`boards/${board.id}/members`);
    } catch (error) {
      if (!failed(error)) status.textContent = errorText(error);
      return;
    }
    const owner = res.role === "owner";
    inviteSection.hidden = !owner;
    status.textContent = res.members.length ? "" : owner ? "Nobody else is on this board yet." : "";
    list.replaceChildren(
      h("li", {}, h("span", { class: "grow" }, h("strong", {}, res.owner?.username ?? "Owner")), h("span", { class: "tag" }, "Owner")),
      ...res.members.map((m) => memberRow(m, owner)),
    );
    pendingSection.hidden = !owner || !res.invitations.length;
    pendingList.replaceChildren(
      ...res.invitations.map((i) =>
        h(
          "li",
          {},
          h("span", { class: "grow" }, h("strong", {}, i.username), h("span", { class: "small muted account-meta" }, `${ROLE_LABELS[i.role]}, invited ${formatRelativeTime(Date.parse(i.createdAt))}`)),
          h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => change(() => api(`boards/${board.id}/invitations/${i.id}`, { method: "DELETE" }), "Invitation cancelled.") }, "Cancel invitation"),
        ),
      ),
    );
  }

  function memberRow(m, owner) {
    const self = m.username === app.prefs.account;
    const controls = owner
      ? [
        roleSelect(m.role, `Role for ${m.username}`, (e) => change(() => api(`boards/${board.id}/members/${m.userId}`, { method: "PATCH", body: { role: e.target.value } }), `${m.username} is now ${ROLE_LABELS[e.target.value].toLowerCase()}.`)),
        h("button", { class: "btn btn-s btn-outline", type: "button", onclick: async () => {
          if (!(await confirmDialog({ title: `Remove ${m.username}?`, message: "They lose access to this board at once.", confirm: "Remove", danger: true }))) return;
          change(() => api(`boards/${board.id}/members/${m.userId}`, { method: "DELETE" }), `${m.username} was removed.`);
        } }, "Remove"),
      ]
      : [
        h("span", { class: "tag" }, ROLE_LABELS[m.role] ?? m.role),
        self
          ? h("button", { class: "btn btn-s btn-outline", type: "button", onclick: async () => {
            if (!(await confirmDialog({ title: "Leave this board?", message: "You lose access until the owner invites you again.", confirm: "Leave", danger: true }))) return;
            try {
              await api(`boards/${board.id}/members/${m.userId}`, { method: "DELETE" });
            } catch (error) {
              if (!failed(error)) toast(errorText(error), { tone: "danger" });
              return;
            }
            d.close();
            toast("You left the board.");
            location.hash = "#/library";
          } }, "Leave")
          : null,
      ];
    return h("li", {}, h("span", { class: "grow" }, h("strong", {}, m.username), self ? h("span", { class: "tag" }, "You") : null), ...controls);
  }

  async function change(run, done) {
    try {
      await run();
      toast(done);
    } catch (error) {
      if (failed(error)) return;
      toast(errorText(error), { tone: "danger" });
    }
    load();
  }

  async function sendInvite() {
    const name = username.value.trim().toLowerCase();
    if (!name || !username.checkValidity()) {
      inviteNote.textContent = "Usernames are 3 to 32 characters: lowercase letters, numbers, _ and -.";
      username.focus();
      return;
    }
    inviteButton.disabled = true;
    try {
      await api(`boards/${board.id}/invitations`, { method: "POST", body: { username: name, role: inviteRole.value } });
      inviteNote.textContent = `If "${name}" is a Fieldline username, they now have an invitation as ${ROLE_LABELS[inviteRole.value].toLowerCase()}.`;
      username.value = "";
      load();
    } catch (error) {
      if (!failed(error)) inviteNote.textContent = errorText(error);
    } finally {
      inviteButton.disabled = false;
    }
  }

  queueMicrotask(() => (board.role === "owner" ? username : d.foot.querySelector("button"))?.focus());
}
