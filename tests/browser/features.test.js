import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BASE, drag, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);
async function open(page) {
  await page.goto(`${APP}?debug#/new`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
  await page.focus(".fl-editor");
}
const count = (page, type) => ed(page, (t) => [...window.fieldline.editor.store.elements.values()].filter((e) => e.type === t).length, type);

describe("drawing tools", () => {
  it("draws with the pen, cuts the stroke with the eraser in one undo step, and edits line points", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await page.keyboard.press("p");
      await drag(page, { x: 300, y: 300 }, { x: 700, y: 300 }, { steps: 40 });
      assert.equal(await count(page, "freehand"), 1);
      const points = await ed(page, () => [...window.fieldline.editor.store.elements.values()].find((e) => e.type === "freehand").data.points.length / 3);
      assert.ok(points >= 2, "stroke kept its samples after simplification");
      await page.keyboard.press("e");
      await drag(page, { x: 500, y: 250 }, { x: 500, y: 350 }, { steps: 12 });
      assert.equal(await count(page, "freehand"), 2, "erasing through the middle leaves two strokes");
      await page.keyboard.press("Control+z");
      assert.equal(await count(page, "freehand"), 1, "one undo restores the original stroke");
      await page.keyboard.press("l");
      await page.mouse.click(300, 500);
      await page.mouse.click(450, 560);
      await page.mouse.click(600, 500);
      await page.keyboard.press("Enter");
      const line = await ed(page, () => [...window.fieldline.editor.store.elements.values()].find((e) => e.type === "path"));
      assert.equal(line.data.points.length, 6, "three-point polyline");
      await ed(page, (id) => window.fieldline.editor.setSelection([id]), line.id);
      await page.waitForTimeout(100);
      await drag(page, { x: 450, y: 560 }, { x: 450, y: 620 }, { steps: 6 });
      const before = line.data.points[3];
      const after = await ed(page, (id) => window.fieldline.editor.store.get(id).data.points[3], line.id);
      assert.ok(after - before > 50, `dragging the middle point 60 px down moved it (${before} → ${after})`);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("inspector", () => {
  it("changes style through the panel as one undoable step", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await page.click('.inspector button[aria-label="Red"]');
      const id = await ed(page, () => window.fieldline.editor.getSelection()[0]);
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).style.stroke, id), "#e03131");
      await page.click('.inspector details[data-section="Position and size"] > summary');
      await page.fill('.inspector input[aria-label="Width"]', "240");
      await page.press('.inspector input[aria-label="Width"]', "Enter");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).w, id), 240);
      await page.fill('.inspector input[aria-label="Width"]', "-5");
      await page.press('.inspector input[aria-label="Width"]', "Enter");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).w, id), 240, "invalid input is rejected");
      assert.equal(await page.getAttribute('.inspector input[aria-label="Width"]', "aria-invalid"), "true");
      await page.focus(".fl-editor");
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+z");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).style.stroke, id), "#1f2328");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("components, checkpoints, backups, printing and bookmarks", () => {
  it("saves a component and inserts a fresh bound copy on another board", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => {
        const e = window.fieldline.editor;
        e.dispatch("insert.service");
        e.dispatch("insert.database");
        e.dispatch("edit.select-all");
        e.dispatch("connect.selected");
        e.dispatch("edit.select-all");
      });
      await ed(page, () => window.fieldline.editor.dispatch("library.save-selection"));
      await page.waitForSelector('.components button:has-text("Save selection")');
      await page.click('.components button:has-text("Save selection")');
      await page.fill("dialog[open] input", "API with DB");
      await page.keyboard.press("Enter");
      await page.waitForSelector('.components .component:has-text("API with DB")');
      await ed(page, () => window.fieldline.createBoard());
      await page.waitForFunction(() => window.fieldline.editor?.store.elements.size === 0);
      await ed(page, () => window.fieldline.editor.dispatch("view.toggle-components"));
      await page.waitForSelector('.components [data-tab="library"]');
      await page.click('.components [data-tab="library"]');
      await page.waitForSelector('.components .component:has-text("API with DB")');
      await page.click('.components .component:has-text("API with DB")');
      const inserted = await ed(page, () => [...window.fieldline.editor.store.elements.values()].map((e) => [e.type, e.data.start?.targetId ?? null]));
      assert.equal(inserted.length, 3, "two shapes and their connector");
      const conn = inserted.find(([t]) => t === "connector");
      assert.ok(conn[1], "connector bound to the inserted copy");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("saves a named checkpoint and restores it as an undoable change", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await ed(page, async () => {
        const app = window.fieldline;
        await app.saveQueue.flush();
        await app.repo.addRevision(app.board.id, app.editor.getSnapshot(), { name: "One rectangle", auto: false });
        app.editor.dispatch("insert.ellipse");
        app.editor.dispatch("insert.diamond");
      });
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 3);
      await ed(page, () => window.fieldline.editor.dispatch("app.history"));
      await page.waitForSelector('dialog[open] button:has-text("Restore")');
      await page.locator('dialog[open] button:has-text("Restore")').first().click();
      await page.waitForFunction(() => document.querySelectorAll("dialog[open]").length === 2);
      await page.locator("dialog[open]").last().locator('button:has-text("Restore")').click();
      await page.waitForFunction(() => window.fieldline.editor.store.elements.size === 1, null, { timeout: 5000 });
      await page.focus(".fl-editor");
      await page.keyboard.press("Control+z");
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 3, "undo brings back the newer content");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("backs up every board and restores them into a fresh browser profile", { timeout: 60_000 }, async () => {
    const first = await launch();
    let backup;
    try {
      await open(first.page);
      await ed(first.page, () => window.fieldline.editor.dispatch("insert.service"));
      await ed(first.page, async () => {
        await window.fieldline.saveQueue.flush();
        const c = new OffscreenCanvas(40, 40);
        c.getContext("2d").fillRect(0, 0, 20, 20);
        const blob = await c.convertToBlob({ type: "image/png" });
        await window.fieldline.editor.importImages([new File([blob], "dot.png", { type: "image/png" })]);
        await window.fieldline.saveQueue.flush();
      });
      backup = await ed(first.page, async () => {
        const { serializeBackup } = await import("./src/formats/native.js");
        const repo = window.fieldline.repo;
        const boards = [];
        for (const b of await repo.listBoards()) {
          const l = await repo.loadBoard(b.id);
          boards.push({ meta: l.doc.meta, elements: l.doc.elements, assets: l.doc.assets });
        }
        return serializeBackup(boards, (id) => repo.getAssetBlob(id));
      });
    } finally {
      await first.browser.close();
    }
    const second = await launch();
    try {
      await open(second.page);
      const restored = await ed(second.page, async (text) => {
        const { parseBackupFile } = await import("./src/formats/native.js");
        const parsed = parseBackupFile(text, window.fieldline.editor.registry);
        for (const [id, blob] of parsed.blobs) await window.fieldline.repo.putAsset(parsed.boards[0].assets.find((a) => a.id === id), blob);
        for (const doc of parsed.boards) await window.fieldline.repo.createBoard(doc);
        const loaded = await window.fieldline.repo.loadBoard(parsed.boards[0].meta.id);
        const img = loaded.doc.elements.find((e) => e.type === "image");
        return { count: loaded.doc.elements.length, blob: Boolean(await window.fieldline.repo.getAssetBlob(img.data.assetId)) };
      }, backup);
      assert.equal(restored.count, 2);
      assert.ok(restored.blob, "image bytes came along");
      assert.deepEqual(second.errors, []);
    } finally {
      await second.browser.close();
    }
  });

  it("rejects oversized PNG exports, prints a frame image, and jumps to a bookmark", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.frame"));
      const tooBig = await ed(page, async () => {
        try {
          await window.fieldline.editor.export("png", { scale: 200 });
          return "exported";
        } catch (e) {
          return e.message;
        }
      });
      assert.match(tooBig, /limit/);
      await ed(page, () => {
        window.print = () => {
          window.__printed = document.querySelector(".print-view img")?.src.startsWith("blob:");
          dispatchEvent(new Event("afterprint"));
        };
        window.fieldline.editor.dispatch("app.print");
      });
      await page.waitForFunction(() => window.__printed === true);
      assert.equal(await page.evaluate(() => document.querySelector(".print-view")), null, "print view removed afterwards");
      const cam = await ed(page, () => window.fieldline.editor.getCamera());
      await ed(page, (camera) => window.fieldline.setPref("bookmarks", { [window.fieldline.board.id]: [{ id: "v1", name: "Start", camera }] }), cam);
      await ed(page, () => window.fieldline.editor.setCamera({ x: 5000, y: 5000, zoom: 3 }));
      await ed(page, () => window.fieldline.editor.dispatch("view.bookmarks"));
      await page.click('.menu [role=menuitem]:has-text("Start")');
      await page.waitForFunction((z) => Math.abs(window.fieldline.editor.camera.zoom - z) < 1e-6, cam.zoom);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("rejects files that are not images even with an image name", { timeout: 30_000 }, async () => {
    const { browser, page } = await launch();
    try {
      await open(page);
      const r = await ed(page, async () => {
        const ids = await window.fieldline.editor.importImages([new File(["<svg onload=alert(1)>"], "evil.png", { type: "image/png" })]);
        return { ids: ids.length, toast: document.querySelector(".toasts")?.textContent ?? "" };
      });
      assert.equal(r.ids, 0);
      assert.match(r.toast, /PNG, JPEG, WebP and GIF/);
    } finally {
      await browser.close();
    }
  });
});

describe("fractional device pixel ratio", () => {
  it("picks the right element under the pointer at 1.5x", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch({ deviceScaleFactor: 1.5 });
    try {
      await open(page);
      const ids = await ed(page, () => {
        const e = window.fieldline.editor;
        const a = e.createElement("rect", { x: -150, y: -40, w: 100, h: 80, style: { fill: "#ffffff" } }).value.id;
        const b = e.createElement("rect", { x: 30, y: -40, w: 100, h: 80, style: { fill: "#ffffff" } }).value.id;
        e.setSelection([]);
        return [a, b];
      });
      const p = await ed(page, () => {
        const e = window.fieldline.editor;
        const r = e.root.getBoundingClientRect();
        const s = e.worldToScreen({ x: 80, y: 0 });
        return { x: s.x + r.left, y: s.y + r.top, backing: e.renderer.sceneCanvas.width / e.renderer.width };
      });
      assert.equal(p.backing, 1.5, "backing store matches the device pixel ratio");
      await page.mouse.click(p.x, p.y);
      assert.deepEqual(await ed(page, () => window.fieldline.editor.getSelection()), [ids[1]]);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
