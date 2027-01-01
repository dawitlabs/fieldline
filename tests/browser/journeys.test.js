import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BASE, drag, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);

async function fresh(opts = {}) {
  const s = await launch(opts);
  await s.page.goto(`${APP}?debug#/new`);
  await s.page.waitForSelector(".fl-editor canvas");
  await s.page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
  return s;
}

async function waitSaved(page) {
  await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty, null, { timeout: 5000 });
}

/** Screen point of an element's center. */
const centerOf = (page, id) =>
  ed(page, (id) => {
    const e = window.fieldline.editor;
    const b = e.scene.bounds(id);
    const r = e.root.getBoundingClientRect();
    const p = e.worldToScreen({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
    return { x: p.x + r.left, y: p.y + r.top };
  }, id);

describe("journey A: blank board to architecture diagram", () => {
  it("draws, connects, edits, groups, survives reload and exports", { timeout: 90_000 }, async () => {
    const { browser, page, errors, requests } = await fresh();
    try {
      const types = [["rect", "r"], ["ellipse", "o"], ["diamond", "d"]];
      const ids = [];
      let x = 260;
      for (const [, key] of types) {
        await page.keyboard.press(key);
        await drag(page, { x, y: 200 }, { x: x + 130, y: 280 });
        ids.push(await ed(page, () => window.fieldline.editor.getSelection()[0]));
        x += 220;
      }
      for (const t of ["service", "database", "queue", "cache", "gateway"]) {
        await ed(page, (t) => window.fieldline.editor.dispatch(`insert.${t}`), t);
        ids.push(await ed(page, () => window.fieldline.editor.getSelection()[0]));
      }
      await ed(page, (ids) => {
        const e = window.fieldline.editor;
        ids.slice(3).forEach((id, i) => {
          const w = e.screenToWorld({ x: 240 + (i % 3) * 240, y: 380 + Math.floor(i / 3) * 190 });
          e.transaction("place", (tx) => tx.update(id, { x: w.x, y: w.y }));
        });
      }, ids);
      assert.equal(await ed(page, () => window.fieldline.editor.store.elements.size), 8);

      const pairs = [[0, 1], [1, 2], [0, 3], [3, 4], [3, 5], [5, 6], [4, 7], [2, 7], [1, 4], [6, 7]];
      for (const [a, b] of pairs) {
        await page.keyboard.press("c");
        const pa = await centerOf(page, ids[a]);
        const pb = await centerOf(page, ids[b]);
        await drag(page, pa, pb, { steps: 10 });
      }
      const bound = await ed(page, () => [...window.fieldline.editor.store.elements.values()].filter((e) => e.type === "connector" && e.data.start.targetId && e.data.end.targetId).length);
      assert.equal(bound, 10, "ten connectors bound at both ends");

      const p0 = await centerOf(page, ids[0]);
      await page.mouse.dblclick(p0.x, p0.y);
      await page.waitForSelector(".fl-text-editor");
      await page.keyboard.type("Edge router");
      await page.keyboard.press("Escape");
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).text, ids[0]), "Edge router");

      await ed(page, (id) => {
        const e = window.fieldline.editor;
        e.setSelection([id]);
        e.transaction("style", (tx) => tx.update(id, { style: { fill: "#d0ebff", strokeStyle: "dashed" }, rotation: 0.3, w: 200 }));
      }, ids[1]);

      await ed(page, (sel) => window.fieldline.editor.setSelection(sel), [ids[3], ids[4]]);
      await page.keyboard.press("Control+g");
      const groupId = await ed(page, () => window.fieldline.editor.getSelection()[0]);
      assert.equal(await ed(page, (id) => window.fieldline.editor.store.get(id).type, groupId), "group");

      const connId = await ed(page, (id) => [...window.fieldline.editor.store.bindingsOf(id)][0], ids[6]);
      const before = await ed(page, (c) => ({ ...window.fieldline.editor.scene.route(c).end }), connId);
      const from = await centerOf(page, ids[6]);
      await page.mouse.click(from.x, from.y);
      await page.waitForTimeout(450);
      await drag(page, from, { x: from.x + 90, y: from.y + 70 }, { steps: 10 });
      const afterMove = await ed(page, (c) => ({ ...window.fieldline.editor.scene.route(c).end, ...window.fieldline.editor.scene.route(c).start }), connId);
      assert.notDeepEqual(afterMove, before, "bound connector followed the moved node");

      const revBefore = await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements));
      await page.keyboard.press("Control+z");
      await page.keyboard.press("Control+Shift+z");
      assert.equal(await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements)), revBefore, "undo then redo restores the same document");

      await waitSaved(page);
      const snapshot = await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements));
      await page.screenshot({ path: evidencePath("journey-a-diagram.png") });
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor?.store.elements.size > 0);
      assert.equal(await ed(page, () => JSON.stringify(window.fieldline.editor.getSnapshot().elements)), snapshot, "reload shows exactly the saved document");

      const png = await ed(page, async () => {
        const blob = await window.fieldline.editor.export("png", { scale: 2 });
        const bmp = await createImageBitmap(blob);
        return { type: blob.type, w: bmp.width, h: bmp.height };
      });
      assert.equal(png.type, "image/png");
      assert.ok(png.w > 400 && png.h > 200);
      const svg = await ed(page, () => window.fieldline.editor.export("svg"));
      assert.ok(svg.startsWith("<svg") && svg.includes("Edge router"));
      const graph = await ed(page, () => window.fieldline.editor.export("graph"));
      assert.equal(graph.edges.length, 10);
      const originalCount = await ed(page, () => window.fieldline.editor.store.elements.size);
      const native = await ed(page, () => window.fieldline.editor.export("native"));
      const imported = await ed(page, async (text) => {
        const file = new File([text], "copy.fieldline.json", { type: "application/json" });
        await window.fieldline.importBoardFile(file);
        await new Promise((r) => setTimeout(r, 800));
        return { count: window.fieldline.editor.store.elements.size, title: window.fieldline.editor.store.meta.title };
      }, native);
      assert.equal(imported.count, originalCount, "imported copy has every element");
      assert.equal(originalCount, 19, "8 shapes, 1 group and 10 connectors");
      assert.deepEqual(errors, []);
      for (const url of requests) assert.ok(url.startsWith(BASE.replace(/\/$/, "")) || url.startsWith("blob:") || url.startsWith("data:"), `unexpected request ${url}`);
    } finally {
      await browser.close();
    }
  });
});
