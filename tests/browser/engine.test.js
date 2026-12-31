import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BASE, drag, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

describe("embeddable engine", () => {
  it("runs two isolated editors on one page, one read-only, and disposes safely", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${BASE}examples/embed/`);
      await page.waitForFunction(() => window.fieldlineExample?.left.store.elements.size === 3);
      const r = await page.evaluate(() => {
        const { left, right } = window.fieldlineExample;
        const sameRegistry = left.registry === right.registry;
        left.createElement("database", { x: 0, y: 200 });
        const rightCount = right.store.elements.size;
        right.load(left.getSnapshot());
        const blockedDispatch = right.dispatch("edit.select-all") && right.dispatch("edit.delete").ok === false;
        const blockedTx = right.transaction("x", (tx) => tx.remove([...right.store.elements.keys()][0])).ok === false;
        const blockedTool = right.setTool("rect") === false;
        return { sameRegistry, rightCount, blockedDispatch, blockedTx, blockedTool, leftCount: left.store.elements.size, rightAfter: right.store.elements.size };
      });
      assert.equal(r.sameRegistry, false);
      assert.equal(r.rightCount, 0, "editing the left editor did not touch the right one");
      assert.ok(r.blockedDispatch && r.blockedTx && r.blockedTool, "read-only blocks commands, transactions and tools");
      assert.equal(r.rightAfter, r.leftCount);
      // Keyboard shortcuts stay scoped to the focused editor.
      await page.click("#left");
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Delete");
      const counts = await page.evaluate(() => [window.fieldlineExample.left.store.elements.size, window.fieldlineExample.right.store.elements.size]);
      assert.equal(counts[0], 0);
      assert.ok(counts[1] > 0);
      await page.screenshot({ path: evidencePath("embed-example.png") });
      await page.click("#dispose");
      const disposed = await page.evaluate(() => ({ disposed: window.fieldlineExample.left.disposed, roots: document.querySelectorAll(".fl-editor").length }));
      assert.equal(disposed.disposed, true);
      assert.equal(disposed.roots, 1);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("trusted extensions", () => {
  it("registers a custom shape, tool and command that render, validate, undo and round-trip", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${BASE}examples/extension/`);
      await page.waitForFunction(() => window.fieldlineExtension?.editor.store.elements.size === 1);
      await page.click("#host");
      await page.keyboard.press("b");
      const box = await page.locator("#host").boundingBox();
      await drag(page, { x: box.x + 60, y: box.y + 60 }, { x: box.x + 260, y: box.y + 120 });
      const r = await page.evaluate(async () => {
        const { editor, extension } = window.fieldlineExtension;
        const badges = () => [...editor.store.elements.values()].filter((e) => e.type === "demo:badge");
        const created = badges().length;
        editor.setSelection(badges().map((b) => b.id));
        editor.dispatch("demo.cycle-status");
        const statuses = badges().map((b) => b.data.status);
        editor.undo();
        const undone = badges().map((b) => b.data.status);
        const invalid = editor.transaction("bad", (tx) => tx.update(badges()[0].id, { data: { status: "exploded" } })).ok;
        const { createEditor } = await import("/src/engine/index.js");
        const host = document.createElement("div");
        host.style.cssText = "position:absolute;width:200px;height:200px;left:-9999px";
        document.body.append(host);
        const copy = createEditor(host, { extensions: [extension] });
        copy.load(editor.getSnapshot());
        const roundTrip = JSON.stringify(copy.getSnapshot().elements) === JSON.stringify(editor.getSnapshot().elements);
        copy.dispose();
        host.remove();
        let uninstallError = "";
        try {
          editor.uninstallExtension("demo");
        } catch (e) {
          uninstallError = e.message;
        }
        let duplicate = "";
        try {
          editor.installExtension(extension);
        } catch (e) {
          duplicate = e.message;
        }
        let wrongApi = "";
        try {
          editor.installExtension({ ...extension, id: "other", apiVersion: 99, shapes: [] });
        } catch (e) {
          wrongApi = e.message;
        }
        return { created, statuses, undone, invalid, roundTrip, uninstallError, duplicate, wrongApi };
      });
      assert.equal(r.created, 2);
      assert.deepEqual(r.statuses, ["degraded", "degraded"]);
      assert.deepEqual(r.undone, ["healthy", "healthy"]);
      assert.equal(r.invalid, false, "extension data validation rejects bad values");
      assert.ok(r.roundTrip, "snapshot loads unchanged into another editor with the extension");
      assert.match(r.uninstallError, /still has 2 elements/);
      assert.match(r.duplicate, /already installed/);
      assert.match(r.wrongApi, /targets API 99/);
      await page.screenshot({ path: evidencePath("extension-example.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
