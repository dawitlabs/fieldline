import { api, ApiError, errorText } from "../app/api.js";
import { count } from "../app/count.js";
import { encodeBoard, MAX_LINK_CHARS } from "../app/share-link.js";
import { formatBytes, formatRelativeTime, h, icon } from "./dom.js";
import { confirmDialog, createDialog, toast } from "./overlays.js";

const MAX_HOSTED_BYTES = 4 * 1024 * 1024;
const MAX_HOSTED_ELEMENTS = 20_000;

/** The server's limit for one hosted board, checked here so nothing oversized is ever uploaded. */
function hostedLimitProblem(snapshot) {
  if (snapshot.elements.length > MAX_HOSTED_ELEMENTS) return `This board has ${snapshot.elements.length.toLocaleString("en")} elements, more than the 20,000 a hosted link can hold.`;
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
  if (bytes > MAX_HOSTED_BYTES) return `This board is ${formatBytes(bytes)}, more than the 4 MB a hosted link can hold.`;
  return null;
}

const appUrl = (hash) => new URL(`app#${hash}`, document.baseURI).href;

async function copy(text, input) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copied.");
  } catch {
    input?.select();
    toast("Could not copy automatically. The link is selected; copy it with Ctrl or Cmd and C.");
  }
}

function linkRow(url, label) {
  const input = h("input", { class: "input share-url", readonly: true, value: url, "aria-label": label, onfocus: () => input.select() });
  return h("div", { class: "share-row" }, input, h("button", { class: "btn btn-primary", type: "button", onclick: () => copy(url, input) }, icon("copy", "icon-s"), "Copy link"));
}

/**
 * Share dialog. A view-only link with the board inside it needs nothing; a hosted link needs a
 * free account and uploads this one board only when the user presses "Create hosted link".
 */
export function openShareDialog(app) {
  const editor = app.editor;
  if (!editor || !app.board) return;
  if (app.board.shared) {
    toast("This is someone else's shared board. Save a copy to share it yourself.");
    return;
  }
  const d = createDialog("Share board", { cls: "share-dialog" });
  const title = () => editor.store.meta.title;

  const anonBody = h("div", { class: "share-body" });
  const createAnon = h("button", { class: "btn btn-outline", type: "button", onclick: () => makeAnonLink() }, icon("share", "icon-s"), "Create link");
  anonBody.append(createAnon);
  const anon = h(
    "section",
    { class: "share-section", "aria-labelledby": "share-anon-title" },
    h("h3", { id: "share-anon-title" }, "Link with the board inside"),
    h("p", { class: "small muted" }, "Anyone with the link can view the board. It travels inside the link, so it is never uploaded and needs no account. Images are left out."),
    anonBody,
  );

  const hostedBody = h("div", { class: "share-body", "aria-live": "polite" });
  const hosted = h(
    "section",
    { class: "share-section", "aria-labelledby": "share-hosted-title" },
    h("h3", { id: "share-hosted-title" }, "Hosted link"),
    h("p", { class: "small muted" }, "A short link for larger boards, stored on Fieldline's server. You can update it to the latest version or revoke it. Images are left out."),
    hostedBody,
  );
  d.body.append(anon, hosted);
  if (app.board.cloud) d.body.prepend(app.board.cloud.shareSection(d));
  renderHosted();

  async function makeAnonLink() {
    createAnon.disabled = true;
    createAnon.textContent = "Creating link…";
    let encoded;
    try {
      encoded = await encodeBoard(editor.getSnapshot());
    } catch (error) {
      anonBody.replaceChildren(h("p", { class: "share-error", role: "alert" }, `Could not create the link: ${error.message}`), createAnon);
      createAnon.disabled = false;
      createAnon.textContent = "Try again";
      return;
    }
    const url = appUrl(`/v/${encoded.data}`);
    const size = `${formatBytes(encoded.data.length)} of ${formatBytes(MAX_LINK_CHARS)}`;
    if (encoded.data.length > MAX_LINK_CHARS) {
      anonBody.replaceChildren(
        h(
          "p",
          { class: "share-error", role: "alert", "data-kind": "too-large" },
          `This board is too large for a link: ${size}. Use a hosted link below, or download the board file and send that.`,
        ),
      );
      hostedBody.querySelector("button")?.focus();
      return;
    }
    anonBody.replaceChildren(
      linkRow(url, "View-only link"),
      h("p", { class: "small muted" }, `${size}.${encoded.removedImages ? ` ${encoded.removedImages} image${encoded.removedImages === 1 ? " is" : "s are"} shown as a placeholder.` : ""} The link shows the board as it is now; create a new one after you change it.`),
    );
    anonBody.querySelector("input").focus();
  }

  function hostedError(error, retry) {
    if (error instanceof ApiError && error.status === 401) {
      app.setPref("account", null);
      renderSignedOut("Your session has ended. Sign in again to use hosted links.");
      return;
    }
    hostedBody.prepend(h("p", { class: "share-error", role: "alert" }, errorText(error)));
    retry?.();
  }

  function renderSignedOut(reason) {
    const next = encodeURIComponent(`share/${app.board.id}`);
    hostedBody.replaceChildren(
      h(
        "div",
        { class: "share-prompt" },
        reason ? h("p", { class: "share-error", role: "alert" }, reason) : null,
        h("p", {}, h("strong", {}, "Create a free account to get a hosted link."), " Your boards stay on this device."),
        h(
          "div",
          { class: "share-actions" },
          h("a", { class: "btn btn-primary", href: `#/signup?next=${next}`, onclick: () => d.close() }, "Create free account"),
          h("a", { class: "btn btn-outline", href: `#/signin?next=${next}`, onclick: () => d.close() }, "Sign in"),
          h("button", { class: "btn", type: "button", onclick: () => {
            hosted.hidden = true;
            (anonBody.querySelector("input") ?? createAnon).focus();
          } }, "Continue without an account"),
        ),
      ),
    );
  }

  async function renderHosted() {
    if (!app.prefs.account) {
      renderSignedOut();
      return;
    }
    hostedBody.replaceChildren(h("p", { class: "small muted" }, "Checking your account…"));
    try {
      await api("auth/session");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        app.setPref("account", null);
        renderSignedOut();
      } else hostedBody.replaceChildren(h("p", { class: "share-error", role: "alert" }, errorText(error)), h("button", { class: "btn btn-outline", type: "button", onclick: () => renderHosted() }, "Try again"));
      return;
    }
    const link = app.board.share;
    if (!link) renderCreate();
    else renderExisting(link);
  }

  async function renderTooLarge(problem) {
    hostedBody.replaceChildren(h("p", { class: "share-error", role: "alert", "data-kind": "host-too-large" }, problem), h("p", { class: "small muted" }, "Checking whether it fits in a link…"));
    let fits = false;
    try {
      fits = (await encodeBoard(editor.getSnapshot())).data.length <= MAX_LINK_CHARS;
    } catch {
      fits = false;
    }
    if (fits) {
      hostedBody.replaceChildren(hostedBody.firstChild, h("div", { class: "share-actions" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => makeAnonLink() }, "Create the link with the board inside")));
      return;
    }
    anonBody.replaceChildren(h("p", { class: "share-error", "data-kind": "too-large" }, "It is also too large for a link with the board inside."));
    hostedBody.replaceChildren(
      hostedBody.firstChild,
      h("p", { class: "small muted" }, "Send the board file instead. Anyone can open it in Fieldline with Import."),
      h("div", { class: "share-actions" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => app.downloadBoard() }, icon("import", "icon-s"), "Download the board file")),
    );
  }

  function renderCreate() {
    const problem = hostedLimitProblem(editor.getSnapshot());
    if (problem) {
      renderTooLarge(problem);
      return;
    }
    const create = h("button", { class: "btn btn-primary", type: "button", onclick: async () => {
      create.disabled = true;
      create.textContent = "Uploading this board…";
      try {
        const res = await api("shares", { method: "POST", body: { title: title(), document: editor.getSnapshot() } });
        count("share_created");
        const link = { id: res.id, url: appUrl(`/s/${res.token}`), createdAt: Date.now(), updatedAt: Date.now(), expiresAt: res.expiresAt ?? null };
        await remember(link);
        renderExisting(link);
        toast("Hosted link created.");
      } catch (error) {
        renderCreate();
        hostedError(error);
      }
    } }, icon("share", "icon-s"), "Create hosted link");
    hostedBody.replaceChildren(h("p", { class: "small" }, `Signed in as ${app.prefs.account}. Only this board is uploaded, and only when you press the button.`), h("div", { class: "share-actions" }, create));
  }

  function renderExisting(link) {
    const options = [["", "Never expires"], ["7", "Expires in 7 days"], ["30", "Expires in 30 days"]];
    if (link.expiresAt) options.unshift(["current", `Expires ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(link.expiresAt))}`]);
    const expiry = h(
      "select",
      { class: "select", "aria-label": "Link expiry", onchange: async () => {
        if (expiry.value === "current") return;
        const days = Number(expiry.value);
        const expiresAt = days ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
        expiry.disabled = true;
        try {
          await api(`shares/${encodeURIComponent(link.id)}`, { method: "PUT", body: { expiresAt } });
          await remember({ ...link, expiresAt });
          renderExisting({ ...link, expiresAt });
          toast(expiresAt ? "The link now expires." : "The link no longer expires.");
        } catch (error) {
          if (!gone(error)) {
            renderExisting(link);
            hostedError(error);
          }
        }
      } },
      options.map(([value, label]) => h("option", { value, selected: value === (link.expiresAt ? "current" : "") }, label)),
    );
    const update = h("button", { class: "btn btn-outline", type: "button", onclick: async () => {
      const problem = hostedLimitProblem(editor.getSnapshot());
      if (problem) {
        hostedBody.querySelector(".share-error")?.remove();
        hostedBody.prepend(h("p", { class: "share-error", role: "alert", "data-kind": "host-too-large" }, `${problem} The link still shows the last version you uploaded.`));
        return;
      }
      update.disabled = true;
      update.textContent = "Updating…";
      try {
        await api(`shares/${encodeURIComponent(link.id)}`, { method: "PUT", body: { title: title(), document: editor.getSnapshot() } });
        const next = { ...link, updatedAt: Date.now() };
        await remember(next);
        renderExisting(next);
        toast("The hosted link now shows the current version.");
      } catch (error) {
        if (!gone(error)) {
          renderExisting(link);
          hostedError(error);
        }
      }
    } }, "Update to current version");
    const revoke = h("button", { class: "btn btn-danger", type: "button", onclick: async () => {
      const ok = await confirmDialog({ title: "Revoke this link?", message: "Anyone who opens it will see that it no longer works. The board on this device is not affected.", confirm: "Revoke link", danger: true });
      if (!ok) return;
      try {
        await api(`shares/${encodeURIComponent(link.id)}`, { method: "DELETE" });
        await remember(null);
        renderCreate();
        toast("Link revoked.");
      } catch (error) {
        if (!gone(error)) hostedError(error);
      }
    } }, "Revoke link");
    hostedBody.replaceChildren(
      linkRow(link.url, "Hosted link"),
      h("p", { class: "small muted" }, `Created ${formatRelativeTime(link.createdAt)}. Shows the version from ${formatRelativeTime(link.updatedAt)}.`),
      h("div", { class: "share-actions" }, update, expiry, revoke),
    );
  }

  /** A 404 means the link was revoked elsewhere or expired: forget it locally. */
  function gone(error) {
    if (!(error instanceof ApiError) || error.status !== 404) return false;
    remember(null).then(() => {
      renderCreate();
      hostedBody.prepend(h("p", { class: "share-error", role: "alert" }, "That link no longer exists. It was revoked or has expired. You can create a new one."));
    });
    return true;
  }

  async function remember(link) {
    const id = app.board?.id;
    if (!id || !app.repo || app.board.temporary) return;
    await app.repo.setShareLink(id, link);
    if (app.board?.id === id) app.board = { ...app.board, share: link };
  }

  d.foot.append(h("button", { class: "btn btn-outline", type: "button", onclick: () => d.close() }, "Done"));
  queueMicrotask(() => createAnon.focus());
}
