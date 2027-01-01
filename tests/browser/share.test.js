import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { addUser, createApiState, failNext, stubApi, unexpectedErrors } from "./api-stub.js";
import { APP, BASE, evidencePath, launch, openContext, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);
const ORIGIN = new URL(BASE).origin;

async function openTemplate(page, id = "architecture") {
  await page.goto(`${APP}?debug#/new/${id}`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved" && window.fieldline.editor.store.elements.size > 0, null, { timeout: 10_000 });
}

async function openShare(page) {
  await page.locator('.actionbar button[aria-label="Share"]').click();
  await page.locator(".share-dialog[open]").waitFor();
}

const viewerUrl = (url) => url.replace("/app#", "/app?debug#");

async function waitForViewer(page) {
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.board?.shared === true, null, { timeout: 10_000 });
  await page.locator(".banner", { hasText: "Shared board, view only" }).waitFor();
}

const libraryCount = (page) => ed(page, async () => (await window.fieldline.repo.listBoards()).length);

describe("share link with the board inside", () => {
  it("round trip: a fresh browser opens it read-only and can save a copy", { timeout: 60_000 }, async () => {
    const { browser, page, errors, requests } = await launch();
    try {
      await openTemplate(page);
      const original = await ed(page, () => ({ count: window.fieldline.editor.store.elements.size, title: window.fieldline.editor.store.meta.title }));
      await openShare(page);
      await page.locator(".share-dialog button", { hasText: "Create link" }).click();
      const input = page.locator('.share-dialog input[aria-label="View-only link"]');
      await input.waitFor();
      const url = await input.inputValue();
      assert.ok(url.startsWith(`${APP}#/v/`), url);
      assert.ok(url.length < 100 * 1024);
      assert.match(await page.locator(".share-dialog").textContent(), /KB of 100\.0 KB/);
      await page.screenshot({ path: evidencePath("share-dialog-link.png") });

      const viewer = await openContext(browser);
      try {
        await viewer.page.goto(viewerUrl(url));
        await waitForViewer(viewer.page);
        const seen = await ed(viewer.page, () => ({ count: window.fieldline.editor.store.elements.size, title: window.fieldline.editor.store.meta.title, readOnly: window.fieldline.editor.readOnly }));
        assert.deepEqual(seen, { ...original, readOnly: true });
        assert.equal(await libraryCount(viewer.page), 0, "viewing never writes the shared board into the library");
        assert.equal(await viewer.page.locator(".rail").isVisible(), false, "no drawing tools in the viewer");
        await ed(viewer.page, () => window.fieldline.editor.dispatch("insert.rect"));
        assert.equal(await ed(viewer.page, () => window.fieldline.editor.store.elements.size), original.count, "view only: edits are refused");
        await viewer.page.screenshot({ path: evidencePath("share-viewer.png") });

        await viewer.page.locator(".banner button", { hasText: "Save a copy" }).click();
        await viewer.page.waitForFunction(() => location.hash.startsWith("#/b/") && window.fieldline.saveQueue?.state === "saved" && !window.fieldline.editor.readOnly, null, { timeout: 10_000 });
        assert.equal(await viewer.page.locator(".rail").isVisible(), true, "the saved copy is a normal board");
        const saved = await ed(viewer.page, async () => (await window.fieldline.repo.listBoards()).map((b) => ({ title: b.title, elementCount: b.elementCount })));
        assert.deepEqual(saved, [{ title: original.title, elementCount: original.count }]);
        assert.deepEqual(viewer.errors, []);
        for (const r of viewer.requests) assert.ok(r.startsWith(ORIGIN) || r.startsWith("blob:") || r.startsWith("data:"), `unexpected request ${r}`);
        assert.equal(viewer.requests.some((r) => r.includes("/api/")), false, "a link with the board inside needs no server");
      } finally {
        await viewer.context.close();
      }
      assert.deepEqual(errors, []);
      assert.equal(requests.some((r) => r.includes("/api/")), false, "creating the link sends nothing to the server");
    } finally {
      await browser.close();
    }
  });

  it("refuses boards past 100 KB of link text and points to the hosted link", { timeout: 90_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${APP}?debug#/new`);
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
      await ed(page, async () => {
        const { createElement } = await import("./src/engine/state/operations.js");
        const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let seed = 7;
        const rand = () => (seed = (seed * 48271) % 2147483647) % letters.length;
        window.fieldline.editor.transaction("Fill", (tx, env) => {
          for (let i = 0; i < 900; i++) {
            let text = "";
            for (let j = 0; j < 200; j++) text += letters[rand()];
            createElement(tx, env, "text", { x: (i % 30) * 300, y: Math.floor(i / 30) * 100, w: 280, h: 80, text });
          }
        });
      });
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 900);
      await openShare(page);
      await page.locator(".share-dialog button", { hasText: "Create link" }).click();
      const note = page.locator('.share-dialog [data-kind="too-large"]');
      await note.waitFor({ timeout: 20_000 });
      assert.match(await note.textContent(), /too large for a link: \d+\.\d KB of 100\.0 KB\. Use a hosted link/);
      assert.equal(await page.locator('.share-dialog input[aria-label="View-only link"]').count(), 0, "no link is offered");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("treats link data as hostile: damaged, oversized, inflating and invalid links open nothing", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${APP}?debug#/library`);
      await page.waitForFunction(() => window.fieldline?.repo);
      const results = await ed(page, async () => {
        const { decodeBoard, encodeBoard, MAX_LINK_CHARS } = await import("./src/app/share-link.js");
        const { registerBuiltins } = await import("./src/engine/entities/builtins.js");
        const { Registry } = await import("./src/engine/entities/registry.js");
        const registry = registerBuiltins(new Registry());
        const pack = async (text) => {
          const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
          let bin = "";
          for (const b of bytes) bin += String.fromCharCode(b);
          return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        };
        const attempt = async (data) => {
          try {
            await decodeBoard(data, registry);
            return "accepted";
          } catch (error) {
            return `${error.name}: ${error.message}`;
          }
        };
        const bomb = await pack(" ".repeat(40 * 1024 * 1024));
        const hostile = await pack(JSON.stringify({ format: "fieldline", version: 1, board: { meta: {}, elements: [{ id: "x", type: "rect", x: "1e999", __proto__: { polluted: true } }, { id: "c", type: "connector", data: { start: { targetId: "missing" } } }] } }));
        const image = await encodeBoard({
          meta: { schemaVersion: 1, id: "b_test", title: "With image", background: "#ffffff", createdAt: 1, updatedAt: 1 },
          elements: [
            { id: "img", type: "image", parentId: null, z: 0, x: 10, y: 20, w: 300, h: 200, rotation: 0, flipX: false, flipY: false, locked: false, hidden: false, name: "", text: "", style: {}, meta: {}, data: { assetId: "a_0123456789abcdef" } },
            { id: "box", type: "rect", parentId: null, z: 1, x: 400, y: 20, w: 100, h: 60, rotation: 0, flipX: false, flipY: false, locked: false, hidden: false, name: "", text: "Box", style: {}, meta: {}, data: {} },
          ],
          assets: [{ id: "a_0123456789abcdef", mime: "image/png", width: 300, height: 200, bytes: 10, name: "shot.png" }],
        });
        const decoded = await decodeBoard(image.data, registry);
        return {
          garbage: await attempt("not*base64"),
          truncated: await attempt(image.data.slice(0, 20)),
          tooLong: await attempt("A".repeat(MAX_LINK_CHARS + 1)),
          bombLength: bomb.length,
          bomb: await attempt(bomb),
          hostile: await attempt(hostile),
          polluted: ({}).polluted === undefined,
          image: { removed: image.removedImages, assets: decoded.doc.assets.length, placeholder: decoded.doc.elements.find((e) => e.id === "img") && { type: decoded.doc.elements.find((e) => e.id === "img").type, x: decoded.doc.elements.find((e) => e.id === "img").x, w: decoded.doc.elements.find((e) => e.id === "img").w } },
        };
      });
      assert.match(results.garbage, /^ImportError: This link is incomplete or damaged/);
      assert.match(results.truncated, /^ImportError/);
      assert.match(results.tooLong, /^ImportError: This link is longer/);
      assert.ok(results.bombLength < 100 * 1024, "the inflating link fits the size cap, so only the expansion limit stops it");
      assert.match(results.bomb, /^ImportError: This link expands to more data/);
      assert.match(results.hostile, /^ImportError/);
      assert.equal(results.polluted, true);
      assert.deepEqual(results.image, { removed: 1, assets: 0, placeholder: { type: "rect", x: 10, w: 300 } });

      await page.goto(`${APP}?debug#/v/this-is-not-a-board`);
      await page.locator(".auth-card h1", { hasText: "This link could not be opened" }).waitFor();
      assert.equal(await libraryCount(page), 0);
      assert.equal(await page.locator("h1").count(), 1);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("hosted share links (stubbed API)", () => {
  it("signed out: asks for an account only for the hosted link, and sends no request", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    await stubApi(context, state);
    try {
      await openTemplate(page);
      await openShare(page);
      const prompt = page.locator(".share-prompt");
      await prompt.waitFor();
      assert.match(await prompt.textContent(), /Create a free account to get a hosted link\. Your boards stay on this device\./);
      for (const label of ["Create free account", "Sign in", "Continue without an account"]) assert.equal(await prompt.getByText(label, { exact: true }).count(), 1, label);
      await page.screenshot({ path: evidencePath("share-dialog-signed-out.png") });
      await prompt.getByText("Continue without an account").click();
      assert.equal(await page.locator("#share-hosted-title").isVisible(), false);
      await page.locator(".share-dialog button", { hasText: "Create link" }).click();
      await page.locator('.share-dialog input[aria-label="View-only link"]').waitFor();
      assert.deepEqual(state.calls, [], "no account check and no upload for a signed-out user");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("signed in: creates only on request, then copies, updates, sets expiry, views and revokes", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    addUser(state, "ada", "correct horse battery staple");
    await stubApi(context, state, { signedInAs: "ada" });
    try {
      await context.addInitScript(() => {
        if (location.protocol.startsWith("http")) localStorage.setItem("fieldline:prefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("fieldline:prefs") ?? "{}"), account: "ada" }));
      });
      await openTemplate(page);
      await page.waitForTimeout(500);
      assert.equal(state.calls.filter((c) => c.path.startsWith("shares")).length, 0, "opening a board uploads nothing");
      await openShare(page);
      const create = page.locator(".share-dialog button", { hasText: "Create hosted link" });
      await create.waitFor();
      assert.equal(state.calls.filter((c) => c.path.startsWith("shares")).length, 0, "opening the dialog uploads nothing");
      await create.click();
      const input = page.locator('.share-dialog input[aria-label="Hosted link"]');
      await input.waitFor();
      const url = await input.inputValue();
      assert.match(url, /\/app#\/s\/tok\d{6}x+$/);
      const post = state.calls.find((c) => c.method === "POST" && c.path === "shares");
      assert.equal(post.body.title, "Web service architecture");
      assert.deepEqual(Object.keys(post.body.document).sort(), ["assets", "elements", "meta"]);
      assert.equal(post.body.document.elements.length, 19);
      await page.screenshot({ path: evidencePath("share-dialog-hosted.png") });

      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await page.locator(".share-dialog button", { hasText: "Update to current version" }).click();
      await page.locator(".toast", { hasText: "now shows the current version" }).waitFor();
      const put = state.calls.filter((c) => c.method === "PUT").at(-1);
      assert.equal(put.body.document.elements.length, 20);
      await page.locator('.share-dialog select[aria-label="Link expiry"]').selectOption("7");
      await page.locator(".toast", { hasText: "The link now expires." }).waitFor();
      assert.ok(Date.parse(state.calls.filter((c) => c.method === "PUT").at(-1).body.expiresAt) > Date.now());

      await page.locator(".share-dialog .dialog-foot button", { hasText: "Done" }).click();
      await openShare(page);
      assert.equal(await page.locator('.share-dialog input[aria-label="Hosted link"]').inputValue(), url, "the link is remembered with the board");
      await page.locator(".share-dialog .dialog-foot button", { hasText: "Done" }).click();

      const viewer = await openContext(browser);
      await stubApi(viewer.context, state);
      try {
        await viewer.page.goto(viewerUrl(url));
        await waitForViewer(viewer.page);
        assert.equal(await ed(viewer.page, () => window.fieldline.editor.store.elements.size), 20);
        assert.equal(await libraryCount(viewer.page), 0);
        const view = state.calls.find((c) => c.path === "shares/view");
        assert.ok(view.body.token.startsWith("tok"), "the token travels in the body");

        await openShare(page);
        await page.locator(".share-dialog button", { hasText: "Revoke link" }).click();
        await page.locator("dialog[open] button", { hasText: "Revoke link" }).last().click();
        await page.locator(".share-dialog button", { hasText: "Create hosted link" }).waitFor();

        await viewer.page.goto("about:blank");
        await viewer.page.goto(viewerUrl(url));
        await viewer.page.locator(".auth-card h1", { hasText: "This link does not open a board" }).waitFor();
        assert.equal(await libraryCount(viewer.page), 0);
        assert.deepEqual(unexpectedErrors(viewer.errors), []);
      } finally {
        await viewer.context.close();
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("shows clear errors for 413, 429, 409 limits and an expired session", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    addUser(state, "ada", "correct horse battery staple");
    const me = await stubApi(context, state, { signedInAs: "ada" });
    try {
      await context.addInitScript(() => {
        if (location.protocol.startsWith("http")) localStorage.setItem("fieldline:prefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("fieldline:prefs") ?? "{}"), account: "ada" }));
      });
      await openTemplate(page);
      await openShare(page);
      const create = page.locator(".share-dialog button", { hasText: "Create hosted link" });
      await create.waitFor();
      const error = page.locator(".share-dialog .share-error");

      failNext(state, "POST", "shares", 413, "body_too_large");
      await create.click();
      await error.filter({ hasText: "too large to host" }).waitFor();
      failNext(state, "POST", "shares", 429, "rate_limited");
      await create.click();
      await error.filter({ hasText: "Too many attempts" }).waitFor();
      failNext(state, "POST", "shares", 409, "storage_limit_reached", "Your shared boards use all 20 MB. Revoke a link first.");
      await create.click();
      await error.filter({ hasText: "Your shared boards use all 20 MB" }).waitFor();
      failNext(state, "POST", "shares", 503, "service_unavailable");
      await create.click();
      await error.filter({ hasText: "not available right now" }).waitFor();
      assert.equal(state.shares.size, 0);

      me.username = null;
      await create.click();
      await page.locator(".share-prompt", { hasText: "Your session has ended" }).waitFor();
      assert.equal(await ed(page, () => window.fieldline.prefs.account), null, "an expired session clears the signed-in hint");
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });

  it("past 4 MB a board is never uploaded: the dialog says so and offers the board file", { timeout: 90_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    addUser(state, "ada", "correct horse battery staple");
    await stubApi(context, state, { signedInAs: "ada" });
    try {
      await context.addInitScript(() => {
        if (location.protocol.startsWith("http")) localStorage.setItem("fieldline:prefs", JSON.stringify({ ...JSON.parse(localStorage.getItem("fieldline:prefs") ?? "{}"), account: "ada" }));
      });
      await page.goto(`${APP}?debug#/new`);
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
      await ed(page, async () => {
        const { createElement } = await import("./src/engine/state/operations.js");
        const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        let seed = 11;
        const rand = () => (seed = (seed * 48271) % 2147483647) % letters.length;
        window.fieldline.editor.transaction("Fill", (tx, env) => {
          for (let i = 0; i < 100; i++) {
            let text = "";
            for (let j = 0; j < 45_000; j++) text += letters[rand()];
            createElement(tx, env, "text", { x: (i % 10) * 400, y: Math.floor(i / 10) * 300, w: 380, h: 280, text });
          }
        });
      });
      await openShare(page);
      const note = page.locator('.share-dialog [data-kind="host-too-large"]');
      await note.waitFor({ timeout: 20_000 });
      assert.match(await note.textContent(), /^This board is \d+\.\d MB, more than the 4 MB a hosted link can hold\.$/);
      const download = page.getByRole("button", { name: "Download the board file" });
      await download.waitFor({ timeout: 20_000 });
      assert.equal(await page.locator(".share-dialog button", { hasText: "Create hosted link" }).count(), 0);
      assert.match(await page.locator('.share-dialog [data-kind="too-large"]').textContent(), /also too large for a link/);
      const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
      assert.match(file.suggestedFilename(), /\.fieldline\.json$/);
      assert.equal(state.calls.some((c) => c.path === "shares" && c.method === "POST"), false, "nothing was uploaded");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("signing up from the share dialog returns to the board and reopens Share", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    const state = createApiState();
    await stubApi(context, state);
    try {
      await openTemplate(page);
      const boardHash = await page.evaluate(() => location.hash);
      await openShare(page);
      await page.locator(".share-prompt a", { hasText: "Create free account" }).click();
      await page.waitForFunction(() => location.hash.startsWith("#/signup?next=share%2F"));
      await page.getByLabel("Username").fill("grace");
      await page.getByLabel("Password", { exact: true }).fill("a long enough password");
      await page.getByRole("button", { name: "Create account" }).click();
      await page.getByText("I saved my recovery codes").click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.waitForFunction((h) => location.hash === h, boardHash);
      await page.locator(".share-dialog[open] button", { hasText: "Create hosted link" }).waitFor();
      assert.deepEqual(unexpectedErrors(errors), []);
    } finally {
      await browser.close();
    }
  });
});
