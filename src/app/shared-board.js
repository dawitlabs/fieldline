import { registerBuiltins } from "../engine/entities/builtins.js";
import { Registry } from "../engine/entities/registry.js";
import { validateBoard } from "../formats/native.js";
import { h, icon } from "../ui/dom.js";
import { toast } from "../ui/overlays.js";
import { api, ApiError, errorText } from "./api.js";
import { decodeBoard } from "./share-link.js";

/**
 * Opens a shared board read-only: "#/v/<data>" carries the board in the link, "#/s/<token>" asks
 * the server for a hosted one. Shared content is validated like an import, and nothing is written
 * to this device's library unless the visitor chooses "Save a copy".
 */
export async function openSharedBoard(app, kind, value) {
  const token = app.boardSwitchToken;
  await app.closeBoard();
  app.root.dataset.view = "loading";
  app.root.replaceChildren(h("div", { class: "boot", role: "status" }, icon("mark", "icon-l"), h("span", {}, "Opening the shared board…")));
  document.title = "Shared board · Fieldline";
  const registry = registerBuiltins(new Registry());
  let doc;
  let title;
  try {
    if (kind === "v") {
      doc = (await decodeBoard(value, registry)).doc;
      title = doc.meta.title;
    } else {
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(value)) throw new ApiError(404, "not_found", "");
      const shared = await api("shares/view", { method: "POST", body: { token: value } });
      doc = validateBoard(shared?.document, registry).doc;
      title = typeof shared.title === "string" && shared.title.trim() ? shared.title.slice(0, 200) : doc.meta.title;
    }
  } catch (error) {
    if (token === app.boardSwitchToken) showProblem(app, kind, error);
    return;
  }
  if (token !== app.boardSwitchToken) return;

  const editor = app.ensureEditor();
  app.root.dataset.view = "editor";
  app.board = { id: "shared", title, temporary: true, shared: true };
  try {
    editor.load({ meta: { ...doc.meta, title }, elements: doc.elements, assets: doc.assets });
    app.readableFit();
  } catch (error) {
    await app.closeBoard();
    showProblem(app, kind, error);
    return;
  }
  app.setReadOnlyReason("shared");
  app.view.el.dataset.shared = "true";
  app.view.onBoardOpened(app.board);
  app.view.showBanner({
    kind: "readonly",
    text: "Shared board, view only",
    dismissible: false,
    actions: [
      { label: "Save a copy", run: () => saveCopy(app, title) },
      { label: "Open Fieldline", run: () => (location.hash = "#/") },
    ],
  });
  document.title = `${title} · Shared · Fieldline`;
  editor.focus();
}

async function saveCopy(app, title) {
  if (!app.repo) {
    toast("Saving a copy needs browser storage, which is unavailable here. Download the board instead.", { tone: "danger" });
    return;
  }
  const snapshot = app.editor.getSnapshot();
  const id = await app.createBoard({ doc: snapshot, title });
  if (id) toast(`Saved "${title}" to your boards.`);
}

function showProblem(app, kind, error) {
  app.root.dataset.view = "account";
  const notFound = error instanceof ApiError && error.status === 404;
  const heading = notFound ? "This link does not open a board" : kind === "v" || !(error instanceof ApiError) ? "This link could not be opened" : "The shared board could not load";
  const text = notFound
    ? "It may have been revoked or expired, or the address is incomplete. Ask the person who shared it for a new link."
    : error instanceof ApiError
      ? errorText(error)
      : `${error?.message ?? "The board failed validation"}. Nothing was saved on this device.`;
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
        h("div", { class: "auth-actions" }, h("a", { class: "btn btn-primary", href: "#/" }, "Open Fieldline")),
      ),
    ),
  );
  document.title = `${heading} · Fieldline`;
}
