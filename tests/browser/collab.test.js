import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BASE, evidencePath, launch, startServer } from "./harness.js";

/**
 * Two real editors on one page, each with its own collaboration session, against the real room
 * logic running in memory (tests/support/memory-room.js). Uses the default IndexedDB outbox and
 * the overlay hook, so everything but the network is what ships.
 */

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

/** Polls an async page expression from Node; waitForFunction does not await a returned promise. */
async function pollPage(page, fn, arg, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await page.evaluate(fn, arg))) {
    if (Date.now() > end) throw new Error("timed out polling the page");
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function setupPage(page) {
  await page.goto(`${BASE}tests/support/collab.html`);
  await page.evaluate(async () => {
    const { createEditor } = await import("/src/engine/index.js");
    const { connectCollab } = await import("/src/app/collab.js");
    const { MemoryRoom } = await import("/tests/support/memory-room.js");
    const { signTicket } = await import("/realtime/src/hmac.js");
    const secret = "browser-secret-browser-secret-browser-01";
    const room = new MemoryRoom({ ticketSecret: secret, latency: 5 });
    const make = (host, sub, name) => {
      const editor = createEditor(document.getElementById(host), { document: { meta: { title: "Shared" }, elements: [] } });
      const session = connectCollab(editor, { boardId: room.boardId, socketFactory: room.connect, getTicket: () => signTicket(secret, { board: room.boardId, sub, name, role: "editor" }), backoff: { baseMs: 20, maxMs: 200 } });
      return { editor, session };
    };
    const a = make("a", "user-a", "Ada");
    const b = make("b", "user-b", "Bo");
    const doc = (e) => JSON.stringify([...e.store.elements.values()].map((x) => JSON.stringify(x)).sort());
    const settled = () => [a, b].every((c) => c.session.status === "online" && c.session.pending === 0);
    const outboxRecords = () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("fieldline-collab");
        req.onsuccess = () => {
          const getAll = req.result.transaction("outbox").objectStore("outbox").getAll();
          getAll.onsuccess = () => {
            req.result.close();
            resolve(getAll.result);
          };
          getAll.onerror = () => reject(getAll.error);
        };
        req.onerror = () => reject(req.error);
      });
    window.t = { room, a, b, doc, settled, outboxRecords };
  });
  await page.waitForFunction(() => window.t.settled(), null, { timeout: 5000 });
}

describe("real-time collaboration in the browser", () => {
  it("two editors converge, undo stays per editor, and collaborators show on the canvas", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await setupPage(page);
      const ids = await page.evaluate(() => {
        const { a, b } = window.t;
        const r = a.editor.createElement("service", { x: 40, y: 40, text: "API" });
        const d = b.editor.createElement("database", { x: 320, y: 60, text: "DB" });
        return { r: r.value.id, d: d.value.id };
      });
      await page.waitForFunction(({ r, d }) => window.t.a.editor.store.get(d) && window.t.b.editor.store.get(r), ids);
      await page.evaluate(({ r, d }) => {
        const { a, b } = window.t;
        a.editor.transaction("Move", (tx) => tx.update(d, { x: 360 }));
        b.editor.transaction("Rename", (tx) => tx.update(r, { text: "Gateway" }));
        a.editor.setSelection([d]);
      }, ids);
      await page.waitForFunction(() => window.t.settled() && window.t.doc(window.t.a.editor) === window.t.doc(window.t.b.editor));
      const before = await page.evaluate(({ r, d }) => {
        const { a, b } = window.t;
        return { aUndo: a.editor.history.undoStack.map((e) => e.label), bUndo: b.editor.history.undoStack.map((e) => e.label), text: a.editor.store.get(r).text, x: b.editor.store.get(d).x };
      }, ids);
      assert.deepEqual(before.aUndo, ["Add Service", "Move"], "a's history holds only a's edits");
      assert.deepEqual(before.bUndo, ["Add Database", "Rename"]);
      assert.equal(before.text, "Gateway");
      assert.equal(before.x, 360);

      await page.evaluate(() => window.t.a.editor.undo());
      await page.waitForFunction(({ d }) => window.t.b.editor.store.get(d).x === 320, ids);
      const afterUndo = await page.evaluate(({ r }) => ({ text: window.t.b.editor.store.get(r).text, aRedo: window.t.a.editor.canRedo(), bUndo: window.t.b.editor.history.undoStack.length }), ids);
      assert.equal(afterUndo.text, "Gateway", "a's undo leaves b's rename alone");
      assert.equal(afterUndo.aRedo, true);
      assert.equal(afterUndo.bUndo, 2);

      await page.waitForFunction(() => [...window.t.b.session.peers.values()].some((p) => p.name === "Ada" && p.selection.length === 1));
      await page.mouse.move(200, 200);
      await page.mouse.move(220, 210);
      await page.waitForFunction(() => [...window.t.b.session.peers.values()].some((p) => p.cursor));
      const overlay = await page.evaluate(() => ({ layers: window.t.b.editor.overlayLayers.size }));
      assert.equal(overlay.layers, 1);
      await page.waitForTimeout(100);
      await page.screenshot({ path: evidencePath(`collab-two-editors-${new Date().toISOString().replace(/[:.]/g, "-")}.png`) });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("keeps offline edits in IndexedDB and replays them after reconnecting", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await setupPage(page);
      await page.evaluate(() => window.t.room.goOffline());
      await page.waitForFunction(() => window.t.a.session.status === "offline" && window.t.b.session.status === "offline");
      const ids = await page.evaluate(() => {
        const { a, b } = window.t;
        return { x: a.editor.createElement("rect", { x: 0, y: 300 }).value.id, y: b.editor.createElement("ellipse", { x: 300, y: 300 }).value.id };
      });
      await pollPage(page, async () => (await window.t.outboxRecords()).reduce((n, r) => n + r.ops.length, 0) === 2);
      const records = await page.evaluate(() => window.t.outboxRecords());
      assert.equal(records.length, 2, "one outbox record per tab session");
      assert.ok(records.every((r) => r.boardId === "board_1" && r.ops.length === 1));
      await page.evaluate(() => window.t.room.goOnline());
      await page.waitForFunction(() => window.t.settled(), null, { timeout: 10_000 });
      await page.waitForFunction(({ x, y }) => window.t.a.editor.store.get(y) && window.t.b.editor.store.get(x), ids);
      await pollPage(page, async () => (await window.t.outboxRecords()).length === 0);
      const same = await page.evaluate(() => window.t.doc(window.t.a.editor) === window.t.doc(window.t.b.editor));
      assert.equal(same, true);
      await page.evaluate(async () => {
        await window.t.a.session.dispose();
        await window.t.b.session.dispose();
      });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
