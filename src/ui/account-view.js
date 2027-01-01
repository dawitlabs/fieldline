import { api, ApiError, currentUser, errorText } from "../app/api.js";
import { count } from "../app/count.js";
import { buildLabel } from "../app/version.js";
import { download, formatRelativeTime, h, icon } from "./dom.js";
import { confirmDialog, toast } from "./overlays.js";

const USERNAME = { pattern: "[a-z0-9_\\-]{3,32}", minlength: 3, maxlength: 32, title: "3 to 32 characters: lowercase letters, numbers, _ and -" };
const PASSWORD_HINT = "15 to 128 characters. A few unrelated words make a strong password.";

/** Where to go after signing in. Only in-app routes on a fixed list; anything else goes home. */
function destination(params) {
  const next = params.get("next") ?? "";
  if (/^share\/[A-Za-z0-9_-]{1,64}$/.test(next)) return { hash: `#/b/${next.slice(6)}`, share: next.slice(6) };
  if (/^b\/[A-Za-z0-9_-]{1,64}$/.test(next)) return { hash: `#/${next}` };
  if (/^c\/[0-9a-f-]{36}$/.test(next)) return { hash: `#/${next}` };
  if (next === "account" || next === "library") return { hash: `#/${next}` };
  return { hash: "#/" };
}

function go(app, params) {
  const target = destination(params);
  if (target.share) app.pendingShare = target.share;
  location.hash = target.hash;
}

function field({ label, hint, ...attrs }) {
  const id = `f-${Math.random().toString(36).slice(2, 8)}`;
  const input = h("input", { class: "input", id, "aria-describedby": hint ? `${id}-hint` : undefined, ...attrs });
  return {
    input,
    el: h("div", { class: "auth-field" }, h("label", { for: id }, label), input, hint ? h("p", { class: "small muted", id: `${id}-hint` }, hint) : null),
  };
}

const usernameField = (extra = {}) =>
  field({ label: "Username", name: "username", autocomplete: "username", autocapitalize: "none", spellcheck: "false", required: true, ...USERNAME, oninput: (e) => (e.target.value = e.target.value.toLowerCase()), ...extra });

function passwordField(label, autocomplete, hint) {
  const f = field({ label, type: "password", name: autocomplete === "new-password" ? "new-password" : "password", autocomplete, required: true, minlength: autocomplete === "new-password" ? 15 : 1, maxlength: 128, hint });
  const toggle = h("button", { class: "password-toggle", type: "button", "aria-label": "Show password", "aria-pressed": "false", "aria-controls": f.input.id }, icon("eye"));
  toggle.addEventListener("click", () => {
    const show = f.input.type === "password";
    const { selectionStart, selectionEnd } = f.input;
    f.input.type = show ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(show));
    toggle.setAttribute("aria-label", show ? "Hide password" : "Show password");
    toggle.replaceChildren(icon(show ? "eye-off" : "eye"));
    f.input.focus();
    const end = f.input.value.length;
    f.input.setSelectionRange(selectionStart ?? end, selectionEnd ?? end);
  });
  const wrap = h("div", { class: "password-wrap" });
  f.input.replaceWith(wrap);
  wrap.append(f.input, toggle);
  return f;
}

/**
 * A native form: the browser validates before submit, so the handler only runs with valid input.
 * Shows a loading label on the submit button and one error region.
 */
function form({ submitLabel, busyLabel, fields, onSubmit, extra = [] }) {
  const error = h("p", { class: "auth-error", role: "alert", hidden: true });
  const submit = h("button", { class: "btn btn-primary auth-submit", type: "submit" }, submitLabel);
  const el = h("form", { class: "auth-form", novalidate: false, onsubmit: async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    error.hidden = true;
    submit.disabled = true;
    submit.textContent = busyLabel;
    el.setAttribute("aria-busy", "true");
    try {
      await onSubmit({ showError });
    } finally {
      submit.disabled = false;
      submit.textContent = submitLabel;
      el.removeAttribute("aria-busy");
    }
  } }, error, ...fields.map((f) => f.el ?? f), submit, ...extra);
  function showError(text) {
    error.textContent = text;
    error.hidden = false;
    error.focus?.();
  }
  error.tabIndex = -1;
  return el;
}

function page(app, root, { title, lede, body, wide = false }) {
  const main = h(
    "main",
    { class: "auth-view" },
    h(
      "div",
      { class: `auth-card${wide ? " auth-card-wide" : ""}` },
      h("a", { class: "auth-brand", href: "#/" }, icon("mark", "icon-l"), "Fieldline", h("span", { class: "beta-tag" }, "Beta")),
      h("h1", {}, title),
      lede ? h("p", { class: "muted auth-lede" }, lede) : null,
      body,
    ),
    h("p", { class: "small muted auth-build", style: { textAlign: "center", margin: "16px 0 0" } }, buildLabel()),
  );
  root.replaceChildren(main);
  document.title = `${title} · Fieldline`;
  return main;
}

function codesPanel(codes, username) {
  const text = `Fieldline recovery codes for ${username}\nEach code works once. Keep them somewhere safe.\n\n${codes.join("\n")}\n`;
  return h(
    "div",
    { class: "codes" },
    h("ol", { class: "codes-list", "aria-label": "Recovery codes" }, codes.map((c) => h("li", {}, h("code", {}, c)))),
    h(
      "div",
      { class: "auth-actions" },
      h("button", { class: "btn btn-outline", type: "button", onclick: () => download(new Blob([text], { type: "text/plain" }), `fieldline-recovery-codes-${username}.txt`) }, icon("import", "icon-s"), "Download as a text file"),
      h("button", { class: "btn btn-outline", type: "button", onclick: async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast("Recovery codes copied.");
        } catch {
          toast("Could not copy automatically. Download the codes instead.", { tone: "danger" });
        }
      } }, icon("copy", "icon-s"), "Copy codes"),
    ),
  );
}

export function renderAccount(app, root, section, params) {
  if (section === "signup") return renderSignUp(app, root, params);
  if (section === "signin") return renderSignIn(app, root, params);
  if (section === "recover") return renderRecover(app, root, params);
  return renderAccountPage(app, root);
}

const keepNext = (params) => (params.get("next") ? `?next=${encodeURIComponent(params.get("next"))}` : "");

function renderSignUp(app, root, params) {
  const user = usernameField({ hint: "3 to 32 characters: lowercase letters, numbers, _ and -." });
  const pass = passwordField("Password", "new-password", PASSWORD_HINT);
  page(app, root, {
    title: "Create a free account",
    lede: "An account adds hosted share links. It needs no email address, and your boards stay on this device.",
    body: h(
      "div",
      {},
      form({
        submitLabel: "Create account",
        busyLabel: "Creating account…",
        fields: [user, pass],
        onSubmit: async ({ showError }) => {
          try {
            const res = await api("auth/signup", { method: "POST", body: { username: user.input.value, password: pass.input.value } });
            count("signup");
            const username = typeof res?.username === "string" ? res.username : user.input.value;
            app.setPref("account", username);
            showCodes(app, root, params, username, Array.isArray(res?.recoveryCodes) ? res.recoveryCodes.map(String) : []);
          } catch (error) {
            showError(errorText(error, { 503: "New accounts cannot be created right now. Try again later. You can keep drawing without one." }));
          }
        },
      }),
      h("p", { class: "small auth-alt" }, "Already have an account? ", h("a", { href: `#/signin${keepNext(params)}` }, "Sign in")),
      h("p", { class: "small auth-alt" }, h("a", { href: "#/" }, "Keep drawing without an account")),
    ),
  });
  user.input.focus();
}

function showCodes(app, root, params, username, codes) {
  const check = h("input", { type: "checkbox", required: true, id: "codes-saved" });
  const done = h("button", { class: "btn btn-primary auth-submit", type: "submit" }, "Continue");
  const main = page(app, root, {
    title: "Save your recovery codes",
    lede: "Fieldline has no email address for you, so these codes are the only way back in if you forget your password. Each works once. They are shown only now.",
    wide: true,
    body: h(
      "div",
      {},
      codesPanel(codes, username),
      h("form", { class: "auth-form", onsubmit: (e) => {
        e.preventDefault();
        toast(`Account created. Signed in as ${username}.`);
        go(app, params);
      } }, h("label", { class: "check codes-check", for: "codes-saved" }, check, "I saved my recovery codes"), done),
    ),
  });
  main.querySelector(".codes-list").tabIndex = -1;
  main.querySelector("h1").tabIndex = -1;
  main.querySelector("h1").focus();
}

function renderSignIn(app, root, params) {
  const user = usernameField();
  const pass = passwordField("Password", "current-password");
  page(app, root, {
    title: "Sign in",
    lede: "Accounts are optional. Drawing, saving and exporting work without one.",
    body: h(
      "div",
      {},
      form({
        submitLabel: "Sign in",
        busyLabel: "Signing in…",
        fields: [user, pass],
        onSubmit: async ({ showError }) => {
          try {
            const res = await api("auth/signin", { method: "POST", body: { username: user.input.value, password: pass.input.value } });
            const username = typeof res?.username === "string" ? res.username : user.input.value;
            app.setPref("account", username);
            toast(`Signed in as ${username}.`);
            go(app, params);
          } catch (error) {
            showError(errorText(error, { 401: "That username and password do not match.", invalid_credentials: "That username and password do not match." }));
          }
        },
      }),
      h("p", { class: "small auth-alt" }, "Forgot your password? ", h("a", { href: `#/recover${keepNext(params)}` }, "Use a recovery code")),
      h("p", { class: "small auth-alt" }, "No account yet? ", h("a", { href: `#/signup${keepNext(params)}` }, "Create a free account")),
      h("p", { class: "small auth-alt" }, h("a", { href: "#/" }, "Keep drawing without an account")),
    ),
  });
  user.input.focus();
}

function renderRecover(app, root, params) {
  const user = usernameField();
  const code = field({ label: "Recovery code", name: "recovery-code", autocomplete: "one-time-code", autocapitalize: "none", spellcheck: "false", required: true, maxlength: 64, hint: "One of the ten codes you saved when you created the account." });
  const pass = passwordField("New password", "new-password", PASSWORD_HINT);
  page(app, root, {
    title: "Recover your account",
    lede: "Set a new password with your username and one recovery code. Every session is signed out, and the code stops working.",
    body: h(
      "div",
      {},
      form({
        submitLabel: "Set new password",
        busyLabel: "Checking…",
        fields: [user, code, pass],
        onSubmit: async ({ showError }) => {
          try {
            const res = await api("auth/recover", { method: "POST", body: { username: user.input.value, recoveryCode: code.input.value.trim(), newPassword: pass.input.value } });
            const username = typeof res?.username === "string" ? res.username : user.input.value;
            app.setPref("account", username);
            const left = Number.isInteger(res?.recoveryCodesRemaining) ? ` You have ${res.recoveryCodesRemaining} recovery code${res.recoveryCodesRemaining === 1 ? "" : "s"} left; get new ones from your account.` : "";
            toast(`Password changed. Signed in as ${username}.${left}`, { timeout: 8000 });
            go(app, params);
          } catch (error) {
            showError(errorText(error, { 401: "That username and recovery code do not match, or the code was already used.", invalid_recovery: "That username and recovery code do not match, or the code was already used." }));
          }
        },
      }),
      h("p", { class: "small auth-alt" }, "Remembered it? ", h("a", { href: `#/signin${keepNext(params)}` }, "Sign in")),
      h("p", { class: "small auth-alt" }, h("a", { href: "#/" }, "Keep drawing without an account")),
    ),
  });
  user.input.focus();
}

function section(title, ...children) {
  const id = `s-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return h("section", { class: "account-section", "aria-labelledby": id }, h("h2", { id }, title), ...children);
}

async function renderAccountPage(app, root) {
  page(app, root, { title: "Account", body: h("p", { class: "muted", role: "status" }, "Loading your account…"), wide: true });
  let profile;
  try {
    profile = await currentUser();
  } catch (error) {
    page(app, root, {
      title: "Account",
      wide: true,
      body: h("div", {}, h("p", { class: "auth-error", role: "alert" }, errorText(error)), h("div", { class: "auth-actions" }, h("button", { class: "btn btn-primary", type: "button", onclick: () => renderAccountPage(app, root) }, "Try again"), h("a", { class: "btn btn-outline", href: "#/" }, "Back to your boards"))),
    });
    return;
  }
  if (!location.hash.startsWith("#/account")) return;
  if (!profile) {
    app.setPref("account", null);
    location.replace("#/signin?next=account");
    return;
  }
  const username = typeof profile.username === "string" ? profile.username : app.prefs.account;
  app.setPref("account", username);

  const onSignedOut = (error) => {
    if (error instanceof ApiError && error.status === 401) {
      app.setPref("account", null);
      location.replace("#/signin?next=account");
      return true;
    }
    return false;
  };

  const sessionsList = h("ul", { class: "list-plain account-list" });
  const sessionsStatus = h("p", { class: "small muted", role: "status" }, "Loading sessions…");
  const sharesList = h("ul", { class: "list-plain account-list" });
  const inboxHost = h("div", {}, h("p", { class: "small muted", role: "status" }, "Loading invitations…"));
  const sharesStatus = h("p", { class: "small muted", role: "status" }, "Loading hosted links…");

  const signOut = h("button", { class: "btn btn-outline", type: "button", onclick: async () => {
    signOut.disabled = true;
    try {
      await api("auth/signout", { method: "POST" });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        signOut.disabled = false;
        toast(errorText(error), { tone: "danger" });
        return;
      }
    }
    app.setPref("account", null);
    toast("Signed out. Your boards are still on this device.");
    location.hash = "#/";
  } }, "Sign out");

  const current = passwordField("Current password", "current-password");
  const next = passwordField("New password", "new-password", PASSWORD_HINT);
  const passwordForm = form({
    submitLabel: "Change password",
    busyLabel: "Changing…",
    fields: [current, next],
    onSubmit: async ({ showError }) => {
      try {
        await api("auth/password", { method: "POST", body: { currentPassword: current.input.value, newPassword: next.input.value } });
        current.input.value = "";
        next.input.value = "";
        toast("Password changed. Your other sessions were signed out.");
        loadSessions();
      } catch (error) {
        if (!onSignedOut(error)) showError(errorText(error, { 403: "Your current password is not correct.", wrong_password: "Your current password is not correct." }));
      }
    },
  });

  const codesHost = h("div");
  const codesPass = passwordField("Password", "current-password");
  const codesForm = form({
    submitLabel: "Get new recovery codes",
    busyLabel: "Creating codes…",
    fields: [codesPass],
    onSubmit: async ({ showError }) => {
      try {
        const res = await api("auth/recovery-codes", { method: "POST", body: { password: codesPass.input.value } });
        codesPass.input.value = "";
        codesHost.replaceChildren(h("p", { class: "small", role: "status" }, "Your old codes no longer work. Save these now; they are shown only once."), codesPanel(Array.isArray(res?.recoveryCodes) ? res.recoveryCodes.map(String) : [], username));
      } catch (error) {
        if (!onSignedOut(error)) showError(errorText(error, { 403: "That password is not correct.", wrong_password: "That password is not correct." }));
      }
    },
  });

  const deletePass = passwordField("Password", "current-password");
  const deleteForm = form({
    submitLabel: "Delete account",
    busyLabel: "Deleting…",
    fields: [deletePass],
    onSubmit: async ({ showError }) => {
      const ok = await confirmDialog({ title: "Delete your account?", message: "This deletes your account, its sessions, every hosted link, your cloud boards (for everyone on them), your comments and memberships, and cannot be undone. Boards on this device are not touched.", confirm: "Delete account", danger: true });
      if (!ok) return;
      try {
        await api("auth/account", { method: "DELETE", body: { password: deletePass.input.value } });
      } catch (error) {
        if (!onSignedOut(error)) showError(errorText(error, { 403: "That password is not correct.", wrong_password: "That password is not correct." }));
        return;
      }
      app.setPref("account", null);
      await forgetHostedLinks(app);
      page(app, root, {
        title: "Account deleted",
        lede: "Your account, sessions and hosted links are gone. Your boards on this device were not touched.",
        body: h("div", { class: "auth-actions" }, h("a", { class: "btn btn-primary", href: "#/" }, "Back to your boards")),
      });
    },
  });
  deleteForm.querySelector(".auth-submit").className = "btn btn-accent auth-submit";

  page(app, root, {
    title: "Account",
    wide: true,
    body: h(
      "div",
      { class: "account" },
      h(
        "div",
        { class: "account-head" },
        h("div", {}, h("p", { class: "account-name" }, icon("user", "icon-s"), username), profile?.createdAt ? h("p", { class: "small muted" }, `Account created ${formatRelativeTime(Date.parse(profile.createdAt))}`) : null),
        h("div", { class: "auth-actions" }, h("a", { class: "btn btn-outline", href: "#/" }, "Back to your boards"), signOut),
      ),
      section("Invitations and notifications", inboxHost),
      section("Hosted links", sharesStatus, sharesList),
      section("Sessions", h("p", { class: "small muted" }, "Browsers where you are signed in."), sessionsStatus, sessionsList, h("div", { class: "auth-actions" }, h("button", { class: "btn btn-outline", type: "button", onclick: (e) => revokeOthers(e.currentTarget) }, "Sign out everywhere else"))),
      section("Password", passwordForm),
      section("Recovery codes", h("p", { class: "small muted" }, "New codes replace all of your old ones."), codesForm, codesHost),
      section("Delete account", h("p", { class: "small muted" }, "Deletes the account, its sessions, hosted links and cloud boards. Your boards on this device stay."), deleteForm),
    ),
  });

  async function loadSessions() {
    try {
      const res = await api("auth/sessions");
      const sessions = Array.isArray(res?.sessions) ? res.sessions : [];
      sessionsStatus.textContent = "";
      sessionsList.replaceChildren(
        ...sessions.map((s) =>
          h(
            "li",
            {},
            h("span", { class: "grow" }, h("strong", {}, String(s.userAgent || "Unknown browser")), s.current ? h("span", { class: "tag" }, "This browser") : null, h("span", { class: "small muted account-meta" }, `Signed in ${formatRelativeTime(Date.parse(s.createdAt))}, last used ${formatRelativeTime(Date.parse(s.lastSeenAt))}`)),
            s.current
              ? null
              : h("button", { class: "btn btn-s btn-outline", type: "button", "aria-label": `End session on ${String(s.userAgent || "unknown browser")}`, onclick: async (e) => {
                e.currentTarget.disabled = true;
                try {
                  await api(`auth/sessions/${encodeURIComponent(s.id)}`, { method: "DELETE" });
                  toast("That session was signed out.");
                } catch (error) {
                  if (!onSignedOut(error)) toast(errorText(error), { tone: "danger" });
                }
                loadSessions();
              } }, "End session"),
          ),
        ),
      );
    } catch (error) {
      if (!onSignedOut(error)) sessionsStatus.textContent = errorText(error);
    }
  }

  async function revokeOthers(button) {
    button.disabled = true;
    try {
      await api("auth/sessions/revoke-others", { method: "POST" });
      toast("Signed out everywhere else.");
    } catch (error) {
      if (!onSignedOut(error)) toast(errorText(error), { tone: "danger" });
    }
    button.disabled = false;
    loadSessions();
  }

  async function loadShares() {
    let res;
    let boards = [];
    try {
      res = await api("shares");
      boards = app.repo ? await app.repo.listBoards({ includeDeleted: true }) : [];
    } catch (error) {
      if (!onSignedOut(error)) sharesStatus.textContent = errorText(error);
      return;
    }
    const local = new Map(boards.filter((b) => b.share?.id).map((b) => [b.share.id, b]));
    const shares = Array.isArray(res?.shares) ? res.shares : [];
    const active = shares.filter((s) => !s.revoked);
    sharesStatus.textContent = active.length ? `${active.length} active link${active.length === 1 ? "" : "s"}.` : "No hosted links yet. Create one from Share in any board.";
    sharesList.replaceChildren(
      ...active.map((s) => {
        const board = local.get(s.id);
        const expired = s.expiresAt && Date.parse(s.expiresAt) < Date.now();
        return h(
          "li",
          {},
          h(
            "span",
            { class: "grow" },
            h("strong", {}, String(s.title)),
            expired ? h("span", { class: "tag" }, "Expired") : null,
            h("span", { class: "small muted account-meta" }, `${Number(s.elementCount) || 0} elements, updated ${formatRelativeTime(Date.parse(s.updatedAt))}${s.expiresAt && !expired ? `, expires ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(s.expiresAt))}` : ""}`),
          ),
          board?.share?.url
            ? h("button", { class: "btn btn-s btn-outline", type: "button", onclick: async () => {
              try {
                await navigator.clipboard.writeText(board.share.url);
                toast("Link copied.");
              } catch {
                toast("Could not copy automatically. Open the board and copy it from Share.");
              }
            } }, "Copy link")
            : null,
          h("button", { class: "btn btn-s btn-danger", type: "button", onclick: async () => {
            const ok = await confirmDialog({ title: "Revoke this link?", message: `Anyone who opens the link to "${s.title}" will see that it no longer works.`, confirm: "Revoke link", danger: true });
            if (!ok) return;
            try {
              await api(`shares/${encodeURIComponent(s.id)}`, { method: "DELETE" });
              if (board) await app.repo.setShareLink(board.id, null);
              toast("Link revoked.");
            } catch (error) {
              if (!onSignedOut(error)) toast(errorText(error), { tone: "danger" });
            }
            loadShares();
          } }, "Revoke"),
        );
      }),
    );
  }

  loadSessions();
  loadShares();
  import("./cloud-inbox.js").then((m) => m.renderInbox(app, inboxHost));
}

async function forgetHostedLinks(app) {
  if (!app.repo) return;
  const boards = await app.repo.listBoards({ includeDeleted: true });
  for (const b of boards) if (b.share) await app.repo.setShareLink(b.id, null);
}
