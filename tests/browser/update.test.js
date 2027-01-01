import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { APP, EVIDENCE, ROOT, evidencePath, launch, startServer } from "./harness.js";

const overrides = join(EVIDENCE, `sw-override-${process.pid}`);
let server;
before(async () => {
  await mkdir(overrides, { recursive: true });
  server = await startServer({ env: { FIELDLINE_OVERRIDE_DIR: overrides } });
});
after(async () => {
  server?.kill();
  await rm(overrides, { recursive: true, force: true });
});
beforeEach(async () => {
  await rm(overrides, { recursive: true, force: true });
  await mkdir(overrides, { recursive: true });
});

const ed = (page, fn, arg) => page.evaluate(fn, arg);

async function open(page, hash = "#/new") {
  await page.goto(`${APP}?debug${hash}`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
}

async function override(rel, body) {
  await mkdir(dirname(join(overrides, rel)), { recursive: true });
  await writeFile(join(overrides, rel), body);
}

/**
 * Publishes a different sw.js through the dev server's override folder, so the browser sees a new
 * version on its next update check. `extra` is inserted after the manifest import, which lets a
 * test change the shell file list. (Playwright's request routing does not see update checks.)
 */
async function publishNewWorker(extra = "") {
  const original = await readFile(join(ROOT, "sw.js"), "utf8");
  const anchor = 'importScripts("sw-manifest.js");';
  assert.equal(original.split(anchor).length, 2, "sw.js imports the manifest exactly once");
  const body = original.replace(anchor, `${anchor}\n${extra}\n// test build ${Date.now()}`);
  await override("sw.js", body);
}

/**
 * Publishes a whole release under its own cache version, with `tag` written into the editor HTML
 * (a meta tag) and into one module (an export), so a page can report which version each came from.
 */
async function publishRelease(tag, { worker } = {}) {
  if (worker) await override("sw.js", worker);
  else await publishNewWorker();
  const manifest = await readFile(join(ROOT, "sw-manifest.js"), "utf8");
  assert.match(manifest, /FIELDLINE_VERSION = "[^"]+"/);
  await override("sw-manifest.js", manifest.replace(/FIELDLINE_VERSION = "[^"]+"/, `FIELDLINE_VERSION = "${tag}"`));
  const html = await readFile(join(ROOT, "app.html"), "utf8");
  await override("app.html", html.replace("<head>", `<head>\n<meta name="fl-release" content="${tag}">`));
  const prefs = await readFile(join(ROOT, "src/app/preferences.js"), "utf8");
  await override("src/app/preferences.js", `${prefs}\nexport const RELEASE_PROBE = "${tag}";\n`);
}

/** Which release the page's HTML came from, and which release a module it imports now comes from. */
const releaseOf = (page) =>
  page.evaluate(async () => ({
    html: document.querySelector('meta[name="fl-release"]')?.content ?? "base",
    module: (await import(`./src/app/preferences.js?probe=${Math.random()}`)).RELEASE_PROBE ?? "base",
  }));

async function controlled(page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10_000 });
  await page.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("fieldline-shell-")));
}

const shellCaches = (page) => page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("fieldline-shell-")).sort());

async function poll(fn, predicate, { timeout = 10_000, message = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`${message} not reached; last value ${JSON.stringify(last)}`);
}

const updated = (page) => page.locator(".toast", { hasText: "Fieldline was updated, reload to get the latest." });

/** Marks the document and counts controller changes, to tell a switch apart from a reload. */
const watchSwitch = (page) =>
  ed(page, () => {
    window.__sameDocument = true;
    window.__controllerChanges = 0;
    navigator.serviceWorker.addEventListener("controllerchange", () => window.__controllerChanges++);
  });

const buildId = async () => /FIELDLINE_VERSION = "([^"]+)"/.exec(await readFile(join(ROOT, "sw-manifest.js"), "utf8"))[1].slice(0, 7);

describe("app updates", () => {
  it("a new version takes over without any click; the open page keeps working from its own version and saves", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await controlled(page);
      const hash = await page.evaluate(() => location.hash);
      await watchSwitch(page);
      const dialogs = [];
      page.on("dialog", (d) => {
        dialogs.push(d.type());
        d.accept();
      });

      await publishRelease("r2");
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      await poll(() => ed(page, () => window.__controllerChanges), (n) => n >= 1, { timeout: 15_000, message: "the new version activating without any click" });
      assert.equal(await ed(page, async () => (await navigator.serviceWorker.getRegistration()).waiting), null, "nothing is left waiting");
      assert.equal(await ed(page, () => window.__sameDocument), true, "the open page is never reloaded under the user");
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" }, "the open page lazy-loads modules from the version it started with");

      await ed(page, () => {
        const e = window.fieldline.editor;
        e.dispatch("insert.service");
        e.transaction("t", (tx) => tx.setMeta({ title: "Edited during the switch" }));
      });
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty, null, { timeout: 10_000 });
      await updated(page).waitFor({ timeout: 5000 });
      await page.screenshot({ path: evidencePath("update-applied-toast.png") });

      await ed(page, () => window.fieldline.editor.transaction("t", (tx) => tx.setMeta({ title: "Edited right before Reload" })));
      assert.equal(await ed(page, () => window.fieldline.saveQueue.dirty), true, "the edit is still unsaved when Reload is pressed");
      await Promise.all([page.waitForEvent("load", { timeout: 15_000 }), updated(page).locator("button", { hasText: "Reload" }).click()]);
      await open(page, hash);
      assert.deepEqual(dialogs, [], "the work is saved before reloading, so no leave-page prompt appears");
      assert.deepEqual(await releaseOf(page), { html: "r2", module: "r2" }, "after the reload the page runs the new version, whole");
      const doc = await ed(page, () => ({ title: window.fieldline.editor.store.meta.title, services: [...window.fieldline.editor.store.elements.values()].filter((x) => x.type === "service").length }));
      assert.deepEqual(doc, { title: "Edited right before Reload", services: 1 });
      await poll(() => shellCaches(page), (names) => names.length === 1 && names[0] === "fieldline-shell-r2", { message: "the previous version's cache being deleted once no page uses it" });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("a failed update install keeps the current version and its offline cache", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    try {
      await open(page);
      await controlled(page);
      const cacheBefore = await ed(page, async () => {
        const name = (await caches.keys()).find((k) => k.startsWith("fieldline-shell-"));
        return { name, entries: (await (await caches.open(name)).keys()).length };
      });

      await publishNewWorker('self.FIELDLINE_SHELL = [...self.FIELDLINE_SHELL, "this-file-does-not-exist.css"];');
      const outcome = await ed(page, async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        const active = reg.active;
        const installing = new Promise((resolve) => reg.addEventListener("updatefound", () => resolve(reg.installing), { once: true }));
        await reg.update().catch(() => {});
        const worker = await installing;
        await new Promise((resolve) => {
          if (worker.state === "redundant") return resolve();
          worker.addEventListener("statechange", () => worker.state === "redundant" && resolve());
        });
        return { workerState: worker.state, sameActive: reg.active === active, waiting: reg.waiting !== null };
      });
      assert.deepEqual(outcome, { workerState: "redundant", sameActive: true, waiting: false }, "the broken version is discarded and the old one stays active");

      const cacheAfter = await ed(page, async () => {
        const names = (await caches.keys()).filter((k) => k.startsWith("fieldline-shell-"));
        return { names, entries: (await (await caches.open(names[0])).keys()).length };
      });
      assert.deepEqual(cacheAfter, { names: [cacheBefore.name], entries: cacheBefore.entries }, "the old cache is untouched");
      assert.equal(await page.locator(".toast", { hasText: "A new version" }).count(), 0, "no update prompt for a failed install");

      await rm(join(overrides, "sw.js"), { force: true });
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor, null, { timeout: 10_000 });
      await context.setOffline(false);
      assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource|this-file-does-not-exist/.test(e)), []);
    } finally {
      await browser.close();
    }
  });

  it("moves a user of the 0.2.0 worker to the new version with no click, keeping an open page working", { timeout: 90_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await publishRelease("v020", { worker: await readFile(join(ROOT, "tests/support/sw-0.2.0.js"), "utf8") });
      await open(page);
      await controlled(page);
      assert.deepEqual(await shellCaches(page), ["fieldline-shell-v020"], "the 0.2.0 worker is installed");
      const hash = await page.evaluate(() => location.hash);
      await watchSwitch(page);

      await rm(overrides, { recursive: true, force: true });
      await mkdir(overrides, { recursive: true });
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      await poll(() => ed(page, () => window.__controllerChanges), (n) => n >= 1, { timeout: 15_000, message: "the new worker replacing 0.2.0 without any click" });
      assert.equal(await ed(page, () => window.__sameDocument), true);
      assert.deepEqual(await releaseOf(page), { html: "v020", module: "v020" }, "the open 0.2.0 page keeps loading its own modules");
      await ed(page, () => window.fieldline.editor.dispatch("insert.database"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty, null, { timeout: 10_000 });

      await page.reload();
      await open(page, hash);
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" }, "a plain reload gets the new version");
      assert.deepEqual(await ed(page, () => [...window.fieldline.editor.store.elements.values()].map((x) => x.type).sort()), ["database", "service"]);
      await poll(() => shellCaches(page), (names) => !names.includes("fieldline-shell-v020"), { message: "the 0.2.0 cache being deleted once no page uses it" });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("moves a user of the 0.1.0 worker to the new version on its own, without losing an unsaved edit", { timeout: 90_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await publishRelease("legacy", { worker: await readFile(join(ROOT, "tests/support/sw-0.1.0.js"), "utf8") });
      await open(page);
      await controlled(page);
      assert.deepEqual(await shellCaches(page), ["fieldline-shell-legacy"], "the 0.1.0 worker is installed");
      assert.deepEqual(await releaseOf(page), { html: "legacy", module: "legacy" });
      const hash = await page.evaluate(() => location.hash);
      await ed(page, () => {
        window.__sameDocument = true;
        window.__controllerChanges = 0;
        navigator.serviceWorker.addEventListener("controllerchange", () => window.__controllerChanges++);
      });

      await rm(overrides, { recursive: true, force: true });
      await mkdir(overrides, { recursive: true });
      await ed(page, () => {
        const e = window.fieldline.editor;
        e.dispatch("insert.service");
        e.transaction("t", (tx) => tx.setMeta({ title: "Edited during the switch" }));
      });
      assert.equal(await ed(page, () => window.fieldline.saveQueue.dirty), true, "the edit is unsaved when the new version arrives");
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      await poll(() => ed(page, () => window.__controllerChanges), (n) => n >= 1, { timeout: 15_000, message: "the new worker taking over without any user action" });

      assert.equal(await ed(page, () => window.__sameDocument), true, "the open page is never reloaded under the user");
      assert.deepEqual(await releaseOf(page), { html: "legacy", module: "legacy" }, "the open page keeps loading its modules from the version it started with");
      await ed(page, () => window.fieldline.editor.dispatch("insert.database"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty, null, { timeout: 10_000 });

      await page.reload();
      await open(page, hash);
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" }, "the next load is the new version, whole");
      const doc = await ed(page, () => ({ title: window.fieldline.editor.store.meta.title, types: [...window.fieldline.editor.store.elements.values()].map((x) => x.type).sort() }));
      assert.deepEqual(doc, { title: "Edited during the switch", types: ["database", "service"] });
      await poll(() => shellCaches(page), (names) => !names.includes("fieldline-shell-legacy"), { message: "the 0.1.0 cache being deleted once no page uses it" });

      await watchSwitch(page);
      await publishNewWorker();
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      await poll(() => ed(page, () => window.__controllerChanges), (n) => n >= 1, { timeout: 15_000, message: "a further version also taking over by itself" });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("the editor's HTML and its modules always come from the same version", { timeout: 90_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    try {
      await open(page);
      await controlled(page);
      const hash = await page.evaluate(() => location.hash);
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" });
      await watchSwitch(page);

      await publishRelease("r2");
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      await poll(() => ed(page, () => window.__controllerChanges), (n) => n >= 1, { timeout: 15_000, message: "r2 taking over" });
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" }, "the tab that was open keeps its version, HTML and modules alike");

      const second = await context.newPage();
      second.on("pageerror", (e) => errors.push(String(e)));
      await open(second);
      assert.deepEqual(await releaseOf(second), { html: "r2", module: "r2" }, "a tab opened after the switch runs r2, whole");
      assert.deepEqual(await releaseOf(page), { html: "base", module: "base" }, "the old tab still loads its own version's modules");
      assert.equal((await shellCaches(page)).length, 2, "the previous version's cache is kept while a tab still uses it");

      await page.reload();
      await open(page, hash);
      assert.deepEqual(await releaseOf(page), { html: "r2", module: "r2" });
      await poll(() => shellCaches(page), (names) => names.length === 1 && names[0] === "fieldline-shell-r2", { message: "only r2's cache remaining once no tab uses the old one" });
      await second.close();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("checks for a new version every hour and whenever the tab becomes visible again", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.addInitScript(() => {
        window.__updateChecks = 0;
        const update = ServiceWorkerRegistration.prototype.update;
        ServiceWorkerRegistration.prototype.update = function () {
          window.__updateChecks++;
          return update.call(this);
        };
      });
      await page.clock.install();
      await open(page);
      await controlled(page);
      assert.equal(await ed(page, async () => (await navigator.serviceWorker.getRegistration()).updateViaCache), "none", "update checks bypass the HTTP cache, imported scripts included");
      const checks = () => ed(page, () => window.__updateChecks);
      const start = await checks();

      await page.clock.fastForward("59:00");
      assert.equal(await checks(), start, "no check before the hour is up");
      await page.clock.fastForward("01:00");
      assert.equal(await checks(), start + 1, "one check after an hour");

      const setVisibility = (state) =>
        ed(page, (s) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
          document.dispatchEvent(new Event("visibilitychange"));
        }, state);
      await setVisibility("hidden");
      assert.equal(await checks(), start + 1, "hiding the tab does not check");
      await setVisibility("visible");
      assert.equal(await checks(), start + 2, "returning to the tab checks");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("shows What's new once per version, and the version with its build in Settings, Help and the account screens", { timeout: 60_000 }, async () => {
    const { APP_VERSION } = await import("../../src/app/version.js");
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const hash = await page.evaluate(() => location.hash);
      const panel = page.locator("dialog", { hasText: `What's new in Fieldline ${APP_VERSION}` });
      assert.equal(await panel.count(), 0, "a first-time visitor is not shown What's new");
      assert.equal(await ed(page, () => JSON.parse(localStorage.getItem("fieldline:prefs")).lastSeenVersion), APP_VERSION, "the version is remembered silently");

      // A returning user from 0.1.0, which never stored a version. (Set through the app, which
      // writes its preferences again when the page unloads.)
      await ed(page, () => window.fieldline.setPref("lastSeenVersion", null));
      await page.reload();
      await open(page, hash);
      await panel.waitFor({ timeout: 5000 });
      const link = panel.getByRole("link", { name: /changelog/i });
      assert.equal(new URL(await link.evaluate((a) => a.href)).pathname, "/changelog");
      assert.ok((await panel.locator("li").count()) >= 3, "the main changes are listed");
      await page.screenshot({ path: evidencePath("whats-new.png") });
      await panel.getByRole("button", { name: "Got it" }).click();
      assert.equal(await panel.count(), 0);

      await page.reload();
      await open(page, hash);
      await page.waitForTimeout(500);
      assert.equal(await panel.count(), 0, "What's new appears only once per version");

      await ed(page, () => window.fieldline.setPref("lastSeenVersion", "0.0.1"));
      await page.reload();
      await open(page, hash);
      await panel.waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      assert.equal(await panel.count(), 0);

      const label = `Version ${APP_VERSION} (build ${await buildId()})`;
      await ed(page, () => window.fieldline.editor.dispatch("app.settings"));
      await page.locator("dialog", { hasText: "Settings" }).getByText(label).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await ed(page, () => window.fieldline.editor.dispatch("app.shortcuts"));
      await page.locator("dialog", { hasText: "Keyboard shortcuts" }).getByText(label).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.goto(`${APP}?debug#/signin`);
      await page.locator(".auth-view").getByText(label).waitFor({ timeout: 5000 });
      assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
    } finally {
      await browser.close();
    }
  });
});
