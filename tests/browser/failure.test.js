import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { APP, BASE, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);

async function open(page, hash = "#/new") {
  await page.goto(`${APP}?debug${hash}`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
}

const settled = (page) => page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty, null, { timeout: 8000 });

/**
 * Makes the next IndexedDB write to the "docs" store fail the way a real browser fails it: the put
 * is issued, then the whole transaction aborts. With kind "quota" the transaction reports a
 * QuotaExceededError, as it does when storage is full; with kind "abort" it reports no error, as
 * after a crash or a closed connection. Counts every docs write so a retry loop would be visible.
 */
function installStorageFaults(page) {
  return page.evaluate(() => {
    const errorGetter = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "error").get;
    Object.defineProperty(IDBTransaction.prototype, "error", {
      configurable: true,
      get() {
        return this.__injectedError ?? errorGetter.call(this);
      },
    });
    const put = IDBObjectStore.prototype.put;
    window.__faults = { next: null, docWrites: 0 };
    IDBObjectStore.prototype.put = function (...args) {
      const req = put.apply(this, args);
      if (this.name !== "docs") return req;
      window.__faults.docWrites++;
      const kind = window.__faults.next;
      if (kind) {
        window.__faults.next = null;
        if (kind === "quota") this.transaction.__injectedError = new DOMException("The quota has been exceeded.", "QuotaExceededError");
        this.transaction.abort();
      }
      return req;
    };
  });
}

const storedElementCount = (page) =>
  ed(page, async () => {
    const loaded = await window.fieldline.repo.loadBoard(window.fieldline.board.id);
    return { count: loaded.doc.elements.length, saveSeq: loaded.board.saveSeq };
  });

describe("storage failures", () => {
  it("storage full: keeps the work, says so once, offers download, and recovers on retry", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await settled(page);
      const before = await storedElementCount(page);
      await installStorageFaults(page);

      await ed(page, () => {
        window.__faults.next = "quota";
        window.fieldline.editor.dispatch("insert.service");
      });
      await page.waitForSelector('.save-state[data-state="error"]', { timeout: 8000 });
      const banner = await page.textContent('.banner[data-kind="save"]');
      assert.match(banner, /Saving failed: Browser storage is full\. Your work is still here\./);
      assert.equal(await page.getAttribute('.banner[data-kind="save"]', "role"), "alert");
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 2, "the unsaved edit stays in the editor");

      const stored = await storedElementCount(page);
      assert.deepEqual(stored, before, "the failed save changed nothing on disk, board record included");

      const writesAfterFailure = await ed(page, () => window.__faults.docWrites);
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await page.waitForTimeout(3000);
      assert.equal(await ed(page, () => window.__faults.docWrites), writesAfterFailure, "no automatic retry loop after a quota error");
      assert.equal(await page.getAttribute(".save-state", "data-state"), "error");

      const [download] = await Promise.all([page.waitForEvent("download"), page.click('.banner[data-kind="save"] button:text-is("Download")')]);
      assert.match(download.suggestedFilename(), /\.fieldline\.json$/);
      const file = JSON.parse(await readFile(await download.path(), "utf8"));
      assert.equal(file.board.elements.length, 3, "the download holds the unsaved work");

      await page.screenshot({ path: evidencePath("failure-quota.png") });
      await page.click('.banner[data-kind="save"] button:text-is("Retry")');
      await settled(page);
      assert.equal((await storedElementCount(page)).count, 3);
      assert.equal(await page.$('.banner[data-kind="save"]'), null, "the banner clears once saved");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("an aborted save leaves the stored board intact and the retry is not mistaken for a conflict", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await settled(page);
      const before = await storedElementCount(page);
      await installStorageFaults(page);

      await ed(page, () => {
        window.__faults.next = "abort";
        window.fieldline.editor.transaction("t", (tx) => tx.setMeta({ title: "Half written" }));
      });
      await page.waitForSelector('.save-state[data-state="error"]', { timeout: 8000 });
      assert.deepEqual(await storedElementCount(page), before, "neither the document nor the board record moved");
      const storedTitle = await ed(page, async () => (await window.fieldline.repo.loadBoard(window.fieldline.board.id)).doc.meta.title);
      assert.notEqual(storedTitle, "Half written");

      await ed(page, () => window.fieldline.saveQueue.retry());
      await settled(page);
      const afterRetry = await storedElementCount(page);
      assert.equal(afterRetry.saveSeq, before.saveSeq + 1, "the retry commits on top of the last good save");

      const hash = await page.evaluate(() => location.hash);
      await page.reload();
      await open(page, hash);
      assert.equal(await ed(page, () => window.fieldline.editor.store.meta.title), "Half written", "the retried save is what reloads");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("a board whose image file is missing still opens, marks the image, exports and saves", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const assetId = await ed(page, async () => {
        const c = new OffscreenCanvas(300, 150);
        const g = c.getContext("2d");
        g.fillStyle = "#1971c2";
        g.fillRect(0, 0, 300, 150);
        const blob = await c.convertToBlob({ type: "image/png" });
        const e = window.fieldline.editor;
        const [id] = await e.importImages([new File([blob], "lost.png", { type: "image/png" })]);
        e.dispatch("insert.service");
        return e.store.get(id).data.assetId;
      });
      await settled(page);

      await ed(page, (id) => new Promise((resolve, reject) => {
        const tx = window.fieldline.repo.db.transaction(["assets"], "readwrite");
        tx.objectStore("assets").delete(id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      }), assetId);

      const hash = await page.evaluate(() => location.hash);
      await page.reload();
      await open(page, hash);
      const state = await ed(page, async (id) => {
        const e = window.fieldline.editor;
        await e.images.ready(id);
        return { status: e.images.get(id).status, elements: e.store.elements.size };
      }, assetId);
      assert.deepEqual(state, { status: "missing", elements: 2 }, "the image is marked missing and nothing else is lost");

      const exported = await ed(page, async () => {
        const e = window.fieldline.editor;
        const png = await e.export("png", { scale: 1 });
        const svg = await e.export("svg");
        return { png: png.size > 0, svg: svg.includes("stroke-dasharray") };
      });
      assert.deepEqual(exported, { png: true, svg: true }, "exports still work and draw a placeholder");

      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await settled(page);
      await page.screenshot({ path: evidencePath("failure-missing-image.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
