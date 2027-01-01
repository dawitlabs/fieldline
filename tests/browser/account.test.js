import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { addUser, createApiState, failNext, stubApi, unexpectedErrors } from "./api-stub.js";
import { APP, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);
const PASSWORD = "correct horse battery staple";

async function route(page, hash) {
  await page.goto("about:blank");
  await page.goto(`${APP}?debug#${hash}`);
  await page.waitForFunction(() => window.fieldline && document.querySelector(".auth-card h1"), null, { timeout: 10_000 });
}

const authError = (page) => page.locator(".auth-error:not([hidden])");
const submit = (page, name) => page.getByRole("button", { name, exact: true }).click();

describe("accounts (stubbed API)", () => {
  it("sign-up validates natively, shows the recovery codes once and needs a confirmation", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    await stubApi(context, state);
    try {
      await route(page, "/signup");
      assert.equal(await page.locator("h1").count(), 1);
      assert.match(await page.textContent(".auth-card"), /15 to 128 characters/);
      assert.equal(await page.locator('input[type="email"]').count(), 0, "no email anywhere");
      await page.getByLabel("Username").fill("Grace");
      assert.equal(await page.getByLabel("Username").inputValue(), "grace", "usernames are lowercase");
      // Typed, not filled: browsers apply minlength only to values the user edited.
      await page.getByLabel("Password", { exact: true }).pressSequentially("fourteen chars");
      await submit(page, "Create account");
      assert.equal(await page.getByLabel("Password", { exact: true }).evaluate((el) => el.validity.tooShort), true);
      await page.getByLabel("Username").fill("g!");
      await submit(page, "Create account");
      assert.equal(await page.getByLabel("Username").evaluate((el) => el.validity.valid), false);
      assert.deepEqual(state.calls, [], "invalid input never reaches the server");

      await page.getByLabel("Username").fill("grace");
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      failNext(state, "POST", "auth/signup", 503, "service_unavailable");
      await submit(page, "Create account");
      await authError(page).filter({ hasText: "New accounts cannot be created right now" }).waitFor();
      addUser(state, "taken", PASSWORD);
      await page.getByLabel("Username").fill("taken");
      await submit(page, "Create account");
      await authError(page).filter({ hasText: "That username is taken" }).waitFor();

      await page.getByLabel("Username").fill("grace");
      await submit(page, "Create account");
      await page.locator("h1", { hasText: "Save your recovery codes" }).waitFor();
      const shown = await page.locator(".codes-list code").allTextContents();
      assert.deepEqual(shown, state.users.get("grace").codes);
      assert.equal(shown.length, 10);
      await page.screenshot({ path: evidencePath("account-recovery-codes.png") });

      const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download as a text file" }).click()]);
      assert.equal(file.suggestedFilename(), "fieldline-recovery-codes-grace.txt");
      const text = await readFile(await file.path(), "utf8");
      for (const c of shown) assert.ok(text.includes(c));

      await submit(page, "Continue");
      assert.ok(await page.locator("h1", { hasText: "Save your recovery codes" }).isVisible(), "continuing needs the checkbox");
      assert.equal(await page.getByLabel("I saved my recovery codes").evaluate((el) => el.validity.valueMissing), true);
      await page.getByLabel("I saved my recovery codes").check();
      await submit(page, "Continue");
      await page.waitForFunction(() => !location.hash.startsWith("#/signup"));
      assert.equal(await ed(page, () => window.fieldline.prefs.account), "grace");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("every password field has an eye that shows and hides the password without submitting", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    const state = createApiState();
    await stubApi(context, state);
    try {
      for (const hash of ["/signup", "/signin", "/recover"]) {
        await route(page, hash);
        const fields = await page.locator('input[autocomplete$="password"]').count();
        assert.equal(await page.locator(".password-toggle").count(), fields, `${hash}: one eye per password field`);
      }
      await route(page, "/signin");
      let signinRequests = 0;
      page.on("request", (r) => r.url().includes("/api/auth/signin") && signinRequests++);
      const input = page.getByLabel("Password", { exact: true });
      const eye = page.getByRole("button", { name: "Show password" });
      await input.fill("correct horse");
      assert.equal(await input.getAttribute("type"), "password");
      const box = await eye.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, `eye is a 44 px touch target (${box.width}x${box.height})`);
      await eye.click();
      assert.equal(await input.getAttribute("type"), "text", "the password is shown");
      assert.equal(await page.getByRole("button", { name: "Hide password" }).getAttribute("aria-pressed"), "true");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("autocomplete")), "current-password", "focus stays in the field");
      assert.equal(await input.inputValue(), "correct horse");
      await page.getByRole("button", { name: "Hide password" }).click();
      assert.equal(await input.getAttribute("type"), "password", "hidden again");
      assert.equal(signinRequests, 0, "the eye never submits the form");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("sign-in gives one generic error, rate limit and network messages", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    addUser(state, "ada", PASSWORD);
    await stubApi(context, state);
    try {
      await route(page, "/signin");
      await page.getByLabel("Username").fill("ada");
      await page.getByLabel("Password", { exact: true }).fill("wrong password");
      await submit(page, "Sign in");
      await authError(page).filter({ hasText: "That username and password do not match." }).waitFor();
      await page.getByLabel("Username").fill("nobody");
      await submit(page, "Sign in");
      await authError(page).filter({ hasText: "That username and password do not match." }).waitFor();
      failNext(state, "POST", "auth/signin", 429, "rate_limited");
      await submit(page, "Sign in");
      await authError(page).filter({ hasText: "Too many attempts" }).waitFor();
      await page.screenshot({ path: evidencePath("account-signin-error.png") });

      await context.unroute(/\/api\//);
      await context.route(/\/api\//, (r) => r.abort("internetdisconnected"));
      await submit(page, "Sign in");
      await authError(page).filter({ hasText: "Could not reach Fieldline" }).waitFor();
      assert.deepEqual(unexpectedErrors(errors).filter((e) => !/ERR_INTERNET_DISCONNECTED/.test(e)), []);
    } finally {
      await browser.close();
    }
  });

  it("recovers with a single-use code and a new password", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    const user = addUser(state, "ada", PASSWORD);
    await stubApi(context, state);
    try {
      await route(page, "/signin");
      await page.getByRole("link", { name: "Use a recovery code" }).click();
      await page.locator("h1", { hasText: "Recover your account" }).waitFor();
      const code = user.codes[0];
      await page.getByLabel("Username").fill("ada");
      await page.getByLabel("Recovery code").fill("nope-0000-code");
      await page.getByLabel("New password").fill("a brand new long password");
      await submit(page, "Set new password");
      await authError(page).filter({ hasText: "do not match, or the code was already used" }).waitFor();
      await page.getByLabel("Recovery code").fill(code);
      await submit(page, "Set new password");
      await page.locator(".toast", { hasText: "Password changed. Signed in as ada. You have 9 recovery codes left" }).waitFor();
      assert.equal(user.password, "a brand new long password");
      assert.equal(await ed(page, () => window.fieldline.prefs.account), "ada");
      await page.waitForFunction(() => ["library", "welcome", "editor"].includes(document.getElementById("app").dataset.view) && (document.querySelector(".fl-editor, .library-view, .welcome")));
      await page.waitForTimeout(300);

      await route(page, "/recover");
      await page.getByLabel("Username").fill("ada");
      await page.getByLabel("Recovery code").fill(code);
      await page.getByLabel("New password").fill("another long password here");
      await submit(page, "Set new password");
      await authError(page).filter({ hasText: "already used" }).waitFor();
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("account page: sessions, hosted links, password, recovery codes, sign out and delete", { timeout: 90_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    const user = addUser(state, "ada", PASSWORD);
    const me = await stubApi(context, state, { signedInAs: "ada" });
    state.shares.set("share-1", { id: "share-1", token: "t".repeat(43), owner: "ada", title: "Payments flow", document: { meta: {}, elements: [{}, {}, {}], assets: [] }, createdAt: "2026-12-30T10:00:00.000Z", updatedAt: "2026-12-31T10:00:00.000Z", expiresAt: null, revoked: false });
    try {
      await route(page, "/account");
      await page.locator(".account-name", { hasText: "ada" }).waitFor();
      await page.locator(".account-list li", { hasText: "This browser" }).waitFor();
      await page.locator(".account-list li", { hasText: "Payments flow" }).waitFor();
      assert.equal(await page.locator("h1").count(), 1);
      await page.screenshot({ path: evidencePath("account-page.png"), fullPage: true });

      await page.locator(".account-list li", { hasText: "Firefox on Android" }).getByRole("button", { name: "End session on Firefox on Android" }).click();
      await page.locator(".toast", { hasText: "That session was signed out." }).waitFor();
      assert.equal(user.sessions.length, 1);
      user.sessions.push({ id: "other", createdAt: "2026-12-29T10:00:00.000Z", lastSeenAt: "2026-12-29T10:00:00.000Z", userAgent: "Safari on macOS" });
      await page.getByRole("button", { name: "Sign out everywhere else" }).click();
      await page.locator(".toast", { hasText: "Signed out everywhere else." }).waitFor();
      assert.deepEqual(user.sessions.map((s) => s.id), [me.sessionId]);

      await page.locator(".account-list li", { hasText: "Payments flow" }).getByRole("button", { name: "Revoke" }).click();
      await page.locator("dialog[open] button", { hasText: "Revoke link" }).click();
      await page.locator(".toast", { hasText: "Link revoked." }).waitFor();
      assert.equal(state.shares.get("share-1").revoked, true);
      await page.getByText("No hosted links yet.").waitFor();

      const password = page.locator(".account-section", { hasText: "Change password" });
      await password.getByLabel("Current password").fill("not my password");
      await password.getByLabel("New password").fill("a new password that is long");
      await password.getByRole("button", { name: "Change password" }).click();
      await password.locator(".auth-error", { hasText: "Your current password is not correct." }).waitFor();
      await password.getByLabel("Current password").fill(PASSWORD);
      await password.getByRole("button", { name: "Change password" }).click();
      await page.locator(".toast", { hasText: "Password changed." }).waitFor();
      assert.equal(user.password, "a new password that is long");

      const codes = page.locator(".account-section", { hasText: "Recovery codes" });
      await codes.getByLabel("Password", { exact: true }).fill("a new password that is long");
      await codes.getByRole("button", { name: "Get new recovery codes" }).click();
      await codes.locator(".codes-list").waitFor();
      assert.deepEqual(await codes.locator(".codes-list code").allTextContents(), user.codes);

      const del = page.locator(".account-section", { hasText: "Delete account" });
      await del.getByLabel("Password", { exact: true }).fill("a new password that is long");
      await del.getByRole("button", { name: "Delete account" }).click();
      await page.locator("dialog[open] button", { hasText: "Delete account" }).click();
      await page.locator("h1", { hasText: "Account deleted" }).waitFor();
      assert.equal(state.users.has("ada"), false);
      assert.equal(await ed(page, () => window.fieldline.prefs.account), null);
      const call = state.calls.find((c) => c.method === "DELETE" && c.path === "auth/account");
      assert.deepEqual(call.body, { password: "a new password that is long" });
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("the long account page scrolls to its last control on phones", { timeout: 60_000 }, async () => {
    const state = createApiState();
    addUser(state, "ada", PASSWORD);
    for (const width of [320, 375, 390]) {
      const { browser, context, page, errors } = await launch({ viewport: { width, height: 640 } });
      await stubApi(context, state, { signedInAs: "ada" });
      try {
        await route(page, "/account");
        await page.locator(".account-list li", { hasText: "This browser" }).waitFor();
        const layout = await page.evaluate(() => {
          const view = document.querySelector(".auth-view");
          const last = [...document.querySelectorAll(".auth-submit")].at(-1);
          view.scrollTop = view.scrollHeight;
          const r = last.getBoundingClientRect();
          return { scrolls: view.scrollHeight > view.clientHeight, overflow: getComputedStyle(view).overflowY, lastVisible: r.bottom <= innerHeight && r.top >= 0, wide: document.documentElement.scrollWidth - innerWidth };
        });
        assert.deepEqual(layout, { scrolls: true, overflow: "auto", lastVisible: true, wide: 0 }, `width ${width}`);
        assert.deepEqual(unexpectedErrors(errors), []);
      } finally {
        await browser.close();
      }
    }
  });

  it("signed out, the account page sends you to sign in and back", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    addUser(state, "ada", PASSWORD);
    await stubApi(context, state);
    try {
      await page.goto(`${APP}?debug#/account`);
      await page.waitForFunction(() => location.hash === "#/signin?next=account");
      assert.deepEqual(state.calls.map((c) => `${c.method} ${c.path}`), ["GET auth/session"]);
      assert.deepEqual(errors, [], "asking whether anyone is signed in is not an error");
      await page.getByLabel("Username").fill("ada");
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await submit(page, "Sign in");
      await page.locator(".account-name", { hasText: "ada" }).waitFor();
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("signing up, in and out and deleting the account never touch local boards", { timeout: 90_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    await stubApi(context, state);
    const boards = () => ed(page, async () => (await window.fieldline.repo.listBoards()).map((b) => `${b.title}:${b.elementCount}`).sort());
    try {
      await page.goto(`${APP}?debug#/new/architecture`);
      await page.waitForFunction(() => window.fieldline?.saveQueue?.state === "saved" && window.fieldline.editor.store.elements.size === 19);
      for (const title of ["Plan A", "Plan B"]) {
        await ed(page, (t) => window.fieldline.createBoard({ title: t }), title);
        await page.waitForFunction((t) => window.fieldline.editor?.store.meta.title === t && window.fieldline.saveQueue?.state === "saved", title);
        await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
        await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      }
      await page.goto(`${APP}?debug#/library`);
      await page.waitForFunction(() => window.fieldline?.repo && document.querySelectorAll(".board-card:not(.board-new)").length === 3);
      const before = await boards();
      assert.deepEqual(before, ["Plan A:1", "Plan B:1", "Web service architecture:19"]);
      assert.ok(await page.locator(".library-tools a", { hasText: "Sign in" }).isVisible());

      await page.locator(".library-tools a", { hasText: "Sign in" }).click();
      await page.getByRole("link", { name: "Create a free account" }).click();
      await page.getByRole("button", { name: "Create account", exact: true }).waitFor();
      await page.getByLabel("Username").fill("lin");
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await submit(page, "Create account");
      await page.getByLabel("I saved my recovery codes").check();
      await submit(page, "Continue");
      await page.waitForFunction(() => !location.hash.startsWith("#/signup"));
      assert.deepEqual(await boards(), before, "after sign-up");

      await page.goto(`${APP}?debug#/account`);
      await page.getByRole("button", { name: "Sign out", exact: true }).first().click();
      await page.locator(".toast", { hasText: "Signed out. Your boards are still on this device." }).waitFor();
      assert.deepEqual(await boards(), before, "after sign-out");

      await route(page, "/signin");
      await page.getByLabel("Username").fill("lin");
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await submit(page, "Sign in");
      await page.waitForFunction(() => !location.hash.startsWith("#/signin"));
      assert.deepEqual(await boards(), before, "after sign-in");

      await route(page, "/account");
      const del = page.locator(".account-section", { hasText: "Delete account" });
      await del.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await del.getByRole("button", { name: "Delete account" }).click();
      await page.locator("dialog[open] button", { hasText: "Delete account" }).click();
      await page.locator("h1", { hasText: "Account deleted" }).waitFor();
      assert.deepEqual(await boards(), before, "after deleting the account");

      await page.goto(`${APP}?debug#/library`);
      await page.waitForFunction(() => document.querySelectorAll(".board-card:not(.board-new)").length === 3);
      assert.equal(state.calls.some((c) => c.path.startsWith("shares") && c.method !== "GET"), false, "no board was uploaded");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });
});
