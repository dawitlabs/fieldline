import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { APP, BASE, EVIDENCE, ROOT, evidencePath, launch, startServer } from "./harness.js";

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
beforeEach(() => rm(join(overrides, "sw.js"), { force: true }));

const ed = (page, fn, arg) => page.evaluate(fn, arg);

async function open(page, hash = "#/new") {
  await page.goto(`${APP}?debug${hash}`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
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
  await writeFile(join(overrides, "sw.js"), body);
}

async function controlled(page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10_000 });
  await page.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("fieldline-shell-")));
}

describe("app updates", () => {
  it("waits for the user, saves unsaved work, then reloads into the new version", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await controlled(page);
      const hash = await page.evaluate(() => location.hash);
      await ed(page, () => (window.__sameDocument = true));
      const dialogs = [];
      page.on("dialog", (d) => {
        dialogs.push(d.type());
        d.accept();
      });

      await publishNewWorker();
      await ed(page, async () => (await navigator.serviceWorker.getRegistration()).update());
      const prompt = page.locator(".toast", { hasText: "A new version of Fieldline is ready." });
      await prompt.waitFor({ timeout: 15_000 });
      await page.waitForTimeout(1000);
      assert.equal(await ed(page, () => window.__sameDocument), true, "an update never reloads on its own");

      await ed(page, () => {
        const e = window.fieldline.editor;
        e.dispatch("insert.service");
        e.transaction("t", (tx) => tx.setMeta({ title: "Edited right before the update" }));
      });
      assert.equal(await ed(page, () => window.fieldline.saveQueue.dirty), true, "the edit is still unsaved when Reload is pressed");
      await page.screenshot({ path: evidencePath("update-prompt.png") });

      await Promise.all([page.waitForEvent("load", { timeout: 15_000 }), prompt.locator("button", { hasText: "Reload" }).click()]);
      await open(page, hash);
      assert.equal(await ed(page, () => window.__sameDocument), undefined, "the page reloaded");
      assert.deepEqual(dialogs, [], "the work is saved before reloading, so no leave-page prompt appears");
      assert.equal(await ed(page, () => window.fieldline.editor.store.meta.title), "Edited right before the update");
      assert.equal(await ed(page, () => [...window.fieldline.editor.store.elements.values()].filter((x) => x.type === "service").length), 1);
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
});
