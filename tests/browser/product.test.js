import assert from "node:assert/strict";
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

describe("board library", () => {
  it("creates, renames, duplicates, trashes, restores and searches boards", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await ed(page, () => window.fieldline.editor.transaction("t", (tx) => tx.setMeta({ title: "Payments" })));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      const id = await ed(page, () => window.fieldline.board.id);
      await ed(page, async (id) => {
        const repo = window.fieldline.repo;
        await repo.renameBoard(id, "Payments platform");
      }, id);
      await page.goto(`${APP}?debug#/library`);
      await page.waitForSelector(".board-card strong");
      assert.ok((await page.textContent(".board-grid")).includes("Payments platform"));
      await page.click('button[aria-label="Actions for Payments platform"]');
      await page.click('text="Duplicate"');
      await page.waitForFunction(() => document.querySelectorAll(".board-card:not(.board-new)").length === 2);
      await page.click('button[aria-label="Actions for Payments platform"]');
      await page.click('text="Move to trash"');
      await page.waitForFunction(() => document.querySelectorAll(".board-card:not(.board-new)").length === 1);
      await page.click('[role=tab][data-tab="trash"]');
      await page.waitForSelector('button[aria-label="Restore Payments platform"]');
      await page.click('button[aria-label="Restore Payments platform"]');
      await page.click('[role=tab][data-tab="boards"]');
      await page.waitForFunction(() => document.querySelectorAll(".board-card:not(.board-new)").length === 2);
      await page.fill('input[aria-label="Search boards"]', "copy");
      await page.waitForFunction(() => document.querySelectorAll(".board-card:not(.board-new)").length === 1);
      await page.screenshot({ path: evidencePath("library-search.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("multi-tab safety", () => {
  it("second tab is read-only, refreshes on save, and can take over without losing data", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    try {
      await open(page);
      const hash = await page.evaluate(() => location.hash);
      const second = await context.newPage();
      const errors2 = [];
      second.on("pageerror", (e) => errors2.push(String(e)));
      await second.goto(`${APP}?debug${hash}`);
      await second.waitForFunction(() => window.fieldline?.editor);
      await second.waitForFunction(() => window.fieldline.readOnlyReason === "other-tab");
      assert.equal(await ed(second, () => window.fieldline.editor.readOnly), true);
      await ed(page, () => window.fieldline.editor.dispatch("insert.database"));
      await second.waitForFunction(() => window.fieldline.editor.store.elements.size === 1, null, { timeout: 5000 });
      await second.click('text="Edit here instead"');
      await second.waitForFunction(() => window.fieldline.readOnlyReason === null, null, { timeout: 6000 });
      await page.waitForFunction(() => window.fieldline.readOnlyReason === "other-tab", null, { timeout: 6000 });
      await ed(second, () => window.fieldline.editor.dispatch("insert.cache"));
      await second.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      await page.waitForFunction(() => window.fieldline.editor.store.elements.size === 2, null, { timeout: 5000 });
      assert.deepEqual([...errors, ...errors2], []);
    } finally {
      await browser.close();
    }
  });

  it("refuses a stale save instead of overwriting newer data", { timeout: 30_000 }, async () => {
    const { browser, page } = await launch();
    try {
      await open(page);
      const result = await ed(page, async () => {
        const app = window.fieldline;
        const repo = app.repo;
        const id = app.board.id;
        const loaded = await repo.loadBoard(id);
        await repo.saveBoard(id, loaded.doc, loaded.doc.saveSeq);
        try {
          await repo.saveBoard(id, loaded.doc, loaded.doc.saveSeq);
          return "overwrote";
        } catch (e) {
          return e.name;
        }
      });
      assert.equal(result, "ConflictError");
    } finally {
      await browser.close();
    }
  });
});

describe("hostile and invalid imports", () => {
  it("rejects bad files without touching existing boards", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      const before = await ed(page, async () => (await window.fieldline.repo.listBoards()).length);
      for (const text of ["not json", JSON.stringify({ format: "fieldline", version: 99, board: { elements: [] } }), JSON.stringify({ format: "fieldline", version: 1, board: { elements: [{ id: "x", type: "rect", x: "<script>" }] } })]) {
        await ed(page, (t) => window.fieldline.importBoardFile(new File([t], "bad.json")), text);
      }
      const afterCount = await ed(page, async () => (await window.fieldline.repo.listBoards()).length);
      assert.equal(afterCount, before);
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 1);
      assert.ok((await page.textContent(".toasts")).length > 0, "user sees an explanation");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("keyboard-only workflow", () => {
  it("creates, names, connects, moves, groups, undoes and exports without a pointer", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await page.focus(".fl-editor");
      for (const t of ["Insert service", "Insert database"]) {
        await page.keyboard.press("Control+k");
        await page.waitForSelector(".palette[open] input");
        await page.keyboard.type(t);
        await page.keyboard.press("Enter");
      }
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 2);
      await page.keyboard.press("Enter");
      await page.keyboard.type("Database");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Alt+c");
      assert.equal(await ed(page, () => [...window.fieldline.editor.store.elements.values()].filter((e) => e.type === "connector").length), 1);
      await page.keyboard.press("n");
      const sel = await ed(page, () => window.fieldline.editor.getSelection());
      const x0 = await ed(page, (id) => window.fieldline.editor.store.get(id).x, sel[0]);
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("ArrowRight");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).x, sel[0]), x0 + 11);
      await page.keyboard.press("Control+z");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).x, sel[0]), x0, "nudges coalesce into one undo step");
      await page.keyboard.press("Control+Shift+o");
      await page.waitForSelector(".outline-item");
      await page.keyboard.press("Control+Shift+E");
      await page.waitForSelector("dialog[open] .export-preview img, dialog[open] .export-preview span", { timeout: 5000 });
      await page.keyboard.press("Escape");
      assert.equal(await page.evaluate(() => Boolean(document.querySelector("dialog[open]"))), false);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("touch input", () => {
  it("pinch zooms around the midpoint and a second finger cancels the tool gesture", { timeout: 30_000 }, async () => {
    const { browser, page, errors } = await launch({ hasTouch: true, viewport: { width: 390, height: 844 } });
    try {
      await open(page);
      const result = await ed(page, async () => {
        const root = window.fieldline.editor.root;
        const r = root.getBoundingClientRect();
        const fire = (type, id, x, y) => root.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: r.left + x, clientY: r.top + y, bubbles: true, isPrimary: id === 1, buttons: type === "pointerup" ? 0 : 1 }));
        const z0 = window.fieldline.editor.camera.zoom;
        const world0 = window.fieldline.editor.screenToWorld({ x: 195, y: 400 });
        fire("pointerdown", 1, 145, 400);
        fire("pointerdown", 2, 245, 400);
        for (let i = 1; i <= 10; i++) {
          fire("pointermove", 1, 145 - i * 5, 400);
          fire("pointermove", 2, 245 + i * 5, 400);
        }
        fire("pointerup", 2, 295, 400);
        fire("pointermove", 1, 60, 300);
        fire("pointerup", 1, 60, 300);
        const world1 = window.fieldline.editor.screenToWorld({ x: 195, y: 400 });
        return { z0, z1: window.fieldline.editor.camera.zoom, drift: Math.hypot(world1.x - world0.x, world1.y - world0.y), mode: window.fieldline.editor.input.mode, count: window.fieldline.editor.store.elements.size };
      });
      assert.ok(Math.abs(result.z1 / result.z0 - 2) < 0.01, `zoom doubled (${result.z0} → ${result.z1})`);
      assert.ok(result.drift < 1, "midpoint stayed fixed");
      assert.equal(result.mode, "idle", "no stuck gesture after fingers lift");
      assert.equal(result.count, 0, "lifting one finger did not start drawing or moving");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("images, clipboard and read-only", () => {
  it("imports an image, crops with undo, copies and pastes with assets, and blocks edits when read-only", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const r = await ed(page, async () => {
        const c = new OffscreenCanvas(400, 200);
        const g = c.getContext("2d");
        g.fillStyle = "#1971c2";
        g.fillRect(0, 0, 400, 200);
        g.fillStyle = "#ffffff";
        g.fillRect(150, 50, 100, 100);
        const blob = await c.convertToBlob({ type: "image/png" });
        const e = window.fieldline.editor;
        const ids = await e.importImages([new File([blob], "test.png", { type: "image/png" })]);
        const el = e.store.get(ids[0]);
        e.transaction("Crop", (tx) => tx.update(el.id, { data: { crop: { x: 0.25, y: 0, w: 0.5, h: 1 } } }));
        const cropped = e.store.get(el.id).data.crop.w;
        e.undo();
        const restored = e.store.get(el.id).data.crop.w;
        e.setSelection([el.id]);
        const text = e.clipboard.copy();
        e.clipboard.paste(text);
        const images = [...e.store.elements.values()].filter((x) => x.type === "image");
        const sameAsset = images.length === 2 && images[0].data.assetId === images[1].data.assetId;
        const png = await e.export("png", { scale: 1, padding: 0, scope: "selection" });
        const bmp = await createImageBitmap(png);
        e.setReadOnly(true);
        const blocked = e.dispatch("edit.delete").ok === false && e.transaction("x", (tx) => tx.remove(el.id)).ok === false && !e.undo();
        e.setReadOnly(false);
        return { cropped, restored, sameAsset, w: bmp.width, h: bmp.height, blocked, status: e.images.get(el.data.assetId).status };
      });
      assert.equal(r.cropped, 0.5);
      assert.equal(r.restored, 1);
      assert.ok(r.sameAsset, "pasted copy reuses the stored image");
      assert.equal(r.status, "ready");
      assert.ok(r.w > 10 && r.h > 10);
      assert.ok(r.blocked, "read-only blocks commands, transactions and undo");
      await page.screenshot({ path: evidencePath("images.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("layout, presentation and graph tools", () => {
  it("previews and applies an automatic layout as one undo step, then presents frames", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, async () => {
        const { TEMPLATES } = await import("./src/app/templates.js");
        await window.fieldline.createBoard({ doc: TEMPLATES.find((t) => t.id === "event-driven").build(window.fieldline) });
      });
      await page.waitForFunction(() => window.fieldline.editor?.store.elements.size > 5);
      const before = await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements));
      await ed(page, () => window.fieldline.editor.dispatch("layout.layered-lr"));
      await page.waitForSelector('.banner button:has-text("Apply")');
      await page.screenshot({ path: evidencePath("layout-preview.png") });
      await page.click('.banner button:has-text("Apply")');
      const afterLayout = await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements));
      assert.notEqual(afterLayout, before);
      await page.keyboard.press("Control+z");
      assert.equal(await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements)), before);
      await ed(page, () => window.fieldline.editor.dispatch("graph.inspect"));
      await page.waitForSelector("dialog[open]");
      assert.ok((await page.textContent("dialog[open]")).includes("nodes"));
      await page.keyboard.press("Escape");
      await ed(page, async () => {
        const { TEMPLATES } = await import("./src/app/templates.js");
        await window.fieldline.createBoard({ doc: TEMPLATES.find((t) => t.id === "brainstorm").build(window.fieldline) });
      });
      // The previous board also has more than five elements, so wait for this one by its frames.
      await page.waitForFunction(() => [...(window.fieldline.editor?.store.elements.values() ?? [])].filter((e) => e.type === "frame").length === 3 && window.fieldline.saveQueue?.state === "saved");
      await page.focus(".fl-editor");
      await page.keyboard.press("Control+Alt+p");
      await page.waitForSelector(".present-bar");
      assert.equal(await ed(page, () => window.fieldline.editor.readOnly), true);
      await page.keyboard.press("ArrowRight");
      assert.ok((await page.textContent(".present-bar")).includes("2 / 3"));
      await page.keyboard.press("Escape");
      assert.equal(await ed(page, () => window.fieldline.editor.readOnly), false);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("offline app shell", () => {
  it("reloads offline after the first visit", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    try {
      await open(page);
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10_000 });
      await page.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("fieldline-shell-")));
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor, null, { timeout: 10_000 });
      await ed(page, () => window.fieldline.editor.dispatch("insert.rect"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      await context.setOffline(false);
      assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)), []);
    } finally {
      await browser.close();
    }
  });
});

describe("resource lifecycle", () => {
  it("does not leak editors, listeners or animation frames across board switches", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const r = await ed(page, async () => {
        const app = window.fieldline;
        for (let i = 0; i < 6; i++) {
          await app.createBoard({ title: `B${i}` });
          await new Promise((res) => {
            const t = setInterval(() => {
              if (app.editor && app.board?.title === `B${i}` || app.editor?.store.meta.title === `B${i}`) {
                clearInterval(t);
                res();
              }
            }, 30);
          });
        }
        await new Promise((res) => setTimeout(res, 500));
        return { editors: document.querySelectorAll(".fl-editor").length, canvases: document.querySelectorAll("canvas").length, menus: document.querySelectorAll(".menu").length };
      });
      assert.equal(r.editors, 1);
      assert.ok(r.canvases <= 3, `canvases ${r.canvases}`);
      const idle = await ed(page, async () => {
        const stats = window.fieldline.editor.renderer.stats;
        const f0 = stats.frames;
        await new Promise((res) => setTimeout(res, 1000));
        return stats.frames - f0;
      });
      assert.ok(idle <= 1, `renderer idle frames in 1s: ${idle}`);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

