import { registerBuiltins } from "../engine/entities/builtins.js";
import { Registry } from "../engine/entities/registry.js";
import { validateBoard } from "../formats/native.js";
import { ConflictError } from "../storage/repository.js";
import { SaveQueue } from "../storage/save-queue.js";
import { h, icon, iconButton } from "../ui/dom.js";
import { toast } from "../ui/overlays.js";
import { api, ApiError, errorText } from "./api.js";
import { storedLimitProblem } from "./board-limits.js";
import { connectCollab, REALTIME_ORIGIN } from "./collab.js";

/**
 * Cloud boards (docs/product-plan.md, section D). A cloud board lives on the server, never in the
 * local library: it opens at "#/c/<id>", saves back with the version it loaded (a stale version is a
 * conflict the user resolves), and joins the live room when the realtime service answers. Local
 * boards are only read, and only when the user picks "Save to cloud" for one of them.
 */

export const ROLE_LABELS = { owner: "Owner", editor: "Editor", commenter: "Commenter", viewer: "Viewer" };
export const canEdit = (role) => role === "owner" || role === "editor";
export const canComment = (role) => role !== "viewer";
const SAVE_DELAY_MS = 1500;
const SAVE_MAX_WAIT_MS = 5000;

let stylesLoaded = false;
/** Cloud screens are lazy, so their stylesheet is too. */
export function ensureCloudStyles() {
  if (stylesLoaded) return;
  stylesLoaded = true;
  document.head.append(h("link", { rel: "stylesheet", href: new URL("styles/cloud.css", document.baseURI).href }));
}

const registry = () => registerBuiltins(new Registry());
const loadCommentsLater = (cloud) => import("../ui/comments-panel.js").then((m) => m.loadComments(cloud));

/** Uploads one local board as a new cloud board, on an explicit user action. The local board is not changed. */
export async function saveToCloud(app, snapshot) {
  if (!app.prefs.account) {
    location.hash = "#/signin?next=library";
    return null;
  }
  const problem = storedLimitProblem(snapshot, "a cloud board");
  if (problem) {
    toast(`${problem} Remove some elements or images, then try again.`, { tone: "danger" });
    return null;
  }
  try {
    const created = await api("boards", { method: "POST", body: { title: snapshot.meta.title, document: snapshot } });
    toast(`Saved "${created.title}" to the cloud. The board on this device is unchanged.`, { action: { label: "Open", run: () => (location.hash = `#/c/${created.id}`) } });
    return created;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) app.setPref("account", null);
    toast(errorText(error, { 401: "Your session has ended. Sign in again to save to the cloud." }), { tone: "danger" });
    return null;
  }
}

export async function openCloudBoard(app, id) {
  const token = app.boardSwitchToken;
  await app.closeBoard();
  ensureCloudStyles();
  app.root.dataset.view = "loading";
  app.root.replaceChildren(h("div", { class: "boot", role: "status" }, icon("mark", "icon-l"), h("span", {}, "Opening the cloud board…")));
  document.title = "Cloud board · Fieldline";
  let board;
  let doc;
  try {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(404, "not_found", "");
    board = await api(`boards/${id}`);
    doc = validateBoard(board.document, registry()).doc;
  } catch (error) {
    if (token === app.boardSwitchToken) showProblem(app, id, error);
    return;
  }
  if (token !== app.boardSwitchToken) return;
  const editor = app.ensureEditor();
  app.root.dataset.view = "editor";
  try {
    const camera = app.prefs.cameras?.[`cloud:${id}`] ?? null;
    editor.load({ meta: { ...doc.meta, title: board.title }, elements: doc.elements, assets: doc.assets }, { camera });
    if (!camera) app.readableFit();
  } catch (error) {
    await app.closeBoard();
    showProblem(app, id, error);
    return;
  }
  const cloud = new CloudBoard(app, board);
  app.board = { id: `cloud:${id}`, title: board.title, temporary: true, cloud };
  app.saveQueue = new SaveQueue({
    save: () => cloud.save(),
    getRevision: () => editor.store.revision,
    onState: (state, error) => cloud.onSaveState(state, error),
    delay: SAVE_DELAY_MS,
    maxWait: SAVE_MAX_WAIT_MS,
  });
  app.setReadOnlyReason(canEdit(board.role) ? null : "cloud-role");
  app.view.onBoardOpened(app.board);
  cloud.mount();
  document.title = `${board.title} · Cloud · Fieldline`;
  editor.focus();
  cloud.connectLive();
}

function showProblem(app, id, error) {
  if (error instanceof ApiError && error.status === 401) {
    app.setPref("account", null);
    location.replace(`#/signin?next=${encodeURIComponent(`c/${id}`)}`);
    return;
  }
  const missing = error instanceof ApiError && error.status === 404;
  const heading = missing ? "This cloud board is not available" : "The cloud board could not load";
  const text = missing
    ? "It was deleted, or you are not a member of it. Ask its owner to invite you by your username."
    : error instanceof ApiError
      ? errorText(error)
      : `${error?.message ?? "The board failed validation"}. Nothing was changed.`;
  app.root.dataset.view = "account";
  app.root.replaceChildren(
    h(
      "main",
      { class: "auth-view" },
      h(
        "div",
        { class: "auth-card", role: "alert" },
        h("a", { class: "auth-brand", href: "#/" }, icon("mark", "icon-l"), "Fieldline", h("span", { class: "beta-tag" }, "Beta")),
        h("h1", {}, heading),
        h("p", { class: "muted" }, text),
        h(
          "div",
          { class: "auth-actions" },
          missing ? null : h("button", { class: "btn btn-primary", type: "button", onclick: () => openCloudBoard(app, id) }, "Try again"),
          h("a", { class: `btn ${missing ? "btn-primary" : "btn-outline"}`, href: "#/library" }, "Your boards"),
        ),
      ),
    ),
  );
  document.title = `${heading} · Fieldline`;
}

const LIVE = {
  off: ["Cloud", "Live editing is not connected. Your edits save to the cloud."],
  online: ["Live", "Changes from everyone on this board appear as they happen."],
  reconnecting: ["Reconnecting…", "Offline. Your edits are kept in this browser and sync when the connection returns."],
  ended: ["Live editing ended", "Reopen the board to join again."],
};

/** One open cloud board: saving with baseVersion, conflict resolution, the live session and its status bar. */
export class CloudBoard {
  constructor(app, board) {
    this.app = app;
    this.id = board.id;
    this.role = board.role;
    this.owner = board.owner;
    this.version = board.version;
    this.realtimeClock = board.realtimeClock ?? 0;
    this.session = null;
    this.wasLive = false;
    this.liveStatus = "idle";
    this.peers = [];
    this.panels = {};
    this.el = null;
    this.closed = false;
    this.onViolation = (e) => {
      if (String(e.blockedURI ?? "").startsWith(REALTIME_ORIGIN)) this.stopLive("closed");
    };
  }

  get editor() {
    return this.app.editor;
  }

  /** While the room is (or was) connected it is the only writer; before that, saves go straight to the API. */
  async save() {
    if (this.wasLive || this.closed) return;
    const snapshot = this.editor.getSnapshot();
    const problem = storedLimitProblem(snapshot, "a cloud board");
    if (problem) throw new Error(`${problem} Undo the last changes or remove some elements to save again.`);
    try {
      const res = await api(`boards/${this.id}`, { method: "PUT", body: { document: snapshot, baseVersion: this.version } });
      this.version = res.version;
    } catch (error) {
      if (error instanceof ApiError && error.code === "version_conflict") throw new ConflictError("This cloud board changed on the server.");
      if (error instanceof ApiError && error.status === 401) this.app.setPref("account", null);
      throw new Error(errorText(error, { 401: "You are signed out. Sign in again, then retry.", 403: "Your role on this board no longer allows editing.", 404: "This board was deleted or you were removed from it." }));
    }
  }

  onSaveState(state, error) {
    const view = this.app.view;
    if (!view) return;
    view.setSaveState(state, error);
    if (state !== "conflict") return;
    view.showBanner({
      tone: "danger",
      kind: "save",
      dismissible: false,
      text: "Someone else saved this cloud board after you opened it. Your changes are still here but not saved.",
      actions: [
        { label: "Save mine as a copy", run: () => this.saveMineAsCopy() },
        { label: "Load theirs", run: () => this.loadTheirs() },
      ],
    });
  }

  async saveMineAsCopy() {
    const snapshot = this.editor.getSnapshot();
    const title = `${snapshot.meta.title} (my copy)`.slice(0, 200);
    const problem = storedLimitProblem(snapshot, "a cloud board");
    if (problem) {
      toast(`${problem} Download the board to keep your version.`, { tone: "danger" });
      return;
    }
    try {
      const created = await api("boards", { method: "POST", body: { title, document: { ...snapshot, meta: { ...snapshot.meta, title } } } });
      this.app.saveQueue?.reset();
      toast(`Saved your version as "${created.title}".`);
      location.hash = `#/c/${created.id}`;
    } catch (error) {
      toast(errorText(error), { tone: "danger" });
    }
  }

  async loadTheirs() {
    let board;
    let doc;
    try {
      board = await api(`boards/${this.id}`);
      doc = validateBoard(board.document, this.editor.registry).doc;
    } catch (error) {
      toast(errorText(error), { tone: "danger" });
      return;
    }
    const camera = this.editor.getCamera();
    this.editor.load({ meta: { ...doc.meta, title: board.title }, elements: doc.elements, assets: doc.assets }, { camera });
    this.version = board.version;
    this.role = board.role;
    this.app.saveQueue?.reset();
    this.app.view?.hideBanner();
    this.app.view?.setSaveState("saved");
    loadCommentsLater(this);
    toast("Loaded the latest version from the cloud.");
    if (this.session) {
      // A fresh session starts from the loaded document instead of sending it to the room as edits.
      await this.stopLive("idle");
      this.connectLive();
    }
  }

  mount() {
    const view = this.app.view;
    this.statusEl = h("span", { class: "cloud-live", role: "status", "aria-live": "polite" });
    this.setLive("idle");
    this.peersEl = h("ul", { class: "cloud-peers", "aria-label": "People on this board now" });
    this.el = h(
      "div",
      { class: "float cloud-bar", role: "toolbar", "aria-label": "Cloud board" },
      h("span", { class: "tag cloud-role", title: `Owned by ${this.owner}` }, ROLE_LABELS[this.role] ?? this.role),
      this.statusEl,
      this.peersEl,
      iconButton("sticky", "Comments", { onclick: () => this.toggleComments() }),
      iconButton("user", "Members", { onclick: () => this.openMembers() }),
      iconButton("history", "Cloud version history", { onclick: () => this.openHistory() }),
    );
    view.el.append(this.el);
    if (!canEdit(this.role)) {
      view.showBanner({
        kind: "readonly",
        dismissible: false,
        text: this.role === "commenter" ? "You can comment on this board. Only editors change it." : "You can view this board. Only editors change it.",
        actions: canComment(this.role) ? [{ label: "Comments", run: () => this.toggleComments(true) }] : [],
      });
    }
    import("../ui/comments-panel.js").then(({ mountCommentMarkers }) => {
      if (!this.closed) this.panels.markers = mountCommentMarkers(this);
    });
  }

  /** Until the room has answered once, every other status means "saving through the API". */
  setLive(status) {
    this.liveStatus = status;
    if (!this.statusEl) return;
    const state = status === "online" ? "online" : !this.wasLive ? "off" : status === "closed" ? "ended" : "reconnecting";
    this.statusEl.dataset.state = state;
    this.statusEl.textContent = LIVE[state][0];
    this.statusEl.title = LIVE[state][1];
  }

  renderPeers(peers) {
    this.peers = peers;
    const byUser = new Map();
    for (const p of peers) if (!byUser.has(p.userId)) byUser.set(p.userId, p);
    this.peersEl.replaceChildren(
      ...[...byUser.values()].slice(0, 6).map((p) => h("li", { class: "cloud-peer", style: /^#[0-9a-f]{6}$/i.test(p.color) ? `--peer: ${p.color}` : undefined, title: p.name }, h("span", { "aria-hidden": "true" }, (p.name || "?").slice(0, 1).toUpperCase()), h("span", { class: "sr-only" }, p.name))),
    );
  }

  connectLive() {
    if (typeof WebSocket === "undefined" || this.closed) return;
    document.addEventListener("securitypolicyviolation", this.onViolation);
    const session = connectCollab(this.editor, {
      boardId: this.id,
      baseClock: this.realtimeClock,
      getTicket: async () => {
        try {
          return (await api(`boards/${this.id}/ticket`, { method: "POST", body: {} })).ticket;
        } catch (error) {
          if (error instanceof ApiError && error.code === "realtime_unavailable") queueMicrotask(() => this.stopLive("closed"));
          throw error;
        }
      },
    });
    this.session = session;
    session.on("status", (status) => {
      if (status === "online") this.wasLive = true;
      if (status === "online" && this.app.saveQueue?.dirty) this.app.saveQueue.reset();
      this.setLive(status);
    });
    session.on("peers", (peers) => this.renderPeers(peers));
    session.on("error", ({ code }) => {
      if (code === "board_deleted") this.ended("This board was deleted by its owner.");
      else if (code === "revoked" || code === "no_access") this.ended("Your access to this board changed. Reopen it to continue.");
    });
  }

  ended(text) {
    this.app.setReadOnlyReason("cloud-ended");
    this.app.view?.showBanner({ tone: "danger", kind: "readonly", dismissible: false, text, actions: [{ label: "Reopen", run: () => openCloudBoard(this.app, this.id) }, { label: "Your boards", run: () => (location.hash = "#/library") }] });
  }

  async stopLive(status) {
    document.removeEventListener("securitypolicyviolation", this.onViolation);
    const session = this.session;
    this.session = null;
    await session?.dispose();
    if (!this.closed) this.setLive(status);
  }

  async toggleComments(force) {
    const { toggleComments } = await import("../ui/comments-panel.js");
    toggleComments(this, force);
  }

  async openMembers() {
    const { openMembersDialog } = await import("../ui/members-dialog.js");
    openMembersDialog(this.app, { id: this.id, title: this.editor.store.meta.title, role: this.role });
  }

  async openHistory() {
    const { openCloudHistory } = await import("../ui/cloud-history.js");
    openCloudHistory(this);
  }

  menuItems() {
    return [
      { label: "Members…", icon: "user", run: () => this.openMembers() },
      { label: "Comments", icon: "sticky", run: () => this.toggleComments(true) },
      { label: "Cloud version history…", icon: "history", run: () => this.openHistory() },
    ];
  }

  shareSection(dialog) {
    return h(
      "section",
      { class: "share-section", "aria-labelledby": "share-people-title" },
      h("h3", { id: "share-people-title" }, "People on this cloud board"),
      h("p", { class: "small muted" }, this.role === "owner" ? "Invite people by username as viewers, commenters or editors." : `You are ${ROLE_LABELS[this.role].toLowerCase()} on ${this.owner}'s board.`),
      h("div", { class: "share-actions" }, h("button", { class: "btn btn-outline", type: "button", onclick: () => {
        dialog.close();
        this.openMembers();
      } }, icon("user", "icon-s"), this.role === "owner" ? "Manage members" : "See members")),
    );
  }

  /** Called by App.closeBoard after the last save. */
  async close() {
    this.closed = true;
    for (const p of Object.values(this.panels)) p?.dispose?.();
    this.panels = {};
    await this.stopLive("closed");
    this.el?.remove();
  }
}
