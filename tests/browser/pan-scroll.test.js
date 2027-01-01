import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BASE, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

describe("pan scrolling", () => {
  it("a scrolled frame matches a full repaint, and edits still repaint", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${BASE}benchmarks/bench.html`);
      await page.waitForFunction(() => window.fieldlineBench);
      const r = await page.evaluate(async () => {
        const bench = window.fieldlineBench;
        await bench.prepareInteractive("S1");
        const ed = bench.liveEditor();
        const rd = ed.renderer;
        const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const pixels = () => rd.sceneCtx.getImageData(0, 0, rd.sceneCanvas.width, rd.sceneCanvas.height).data;
        // Skia anti-aliases a diagonal stroke slightly differently depending on the clip it is drawn
        // under (measured up to 70 of 255 on edge pixels, with culling off too), so only larger
        // differences count. A missing or shifted line differs by about 220.
        const differing = (a, b) => {
          let n = 0;
          for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 96) n++;
          return n;
        };
        ed.fit("all", { animate: false, maxZoom: 1 });
        const c0 = ed.getCamera();
        ed.setCamera({ ...c0, zoom: 1.3 });
        await frame();
        const s0 = rd.stats.scrolls;
        const c1 = ed.getCamera();
        // Fractional steps in both directions, the way wheel and trackpad pans arrive.
        for (let i = 1; i <= 24; i++) {
          ed.setCamera({ ...c1, x: c1.x + Math.sin(i / 4) * 90 + i * 3.37, y: c1.y + Math.cos(i / 5) * 60 - i * 1.61 });
          await frame();
        }
        const scrolls = rd.stats.scrolls - s0;
        const scrolled = pixels();
        rd.invalidate("scene");
        await frame();
        const repainted = pixels();
        const panDiff = differing(scrolled, repainted);
        // A document change during a pan must repaint, not reuse stale pixels.
        const before = pixels();
        const target = [...ed.store.elements.values()].find((e) => e.type !== "connector" && ed.scene.query(ed.viewportWorldBounds()).has(e.id));
        ed.transaction("Restyle", (tx) => tx.update(target.id, { style: { fill: "#e03131" } }));
        ed.setCamera({ ...ed.getCamera(), x: ed.getCamera().x + 5 });
        await frame();
        const editScrolled = pixels();
        rd.invalidate("scene");
        await frame();
        const editDiff = differing(editScrolled, pixels());
        const changed = differing(before, editScrolled);
        return { scrolls, panDiff, editDiff, changed, total: scrolled.length / 4 };
      });
      assert.ok(r.scrolls >= 20, `pans reused the previous frame (${r.scrolls} scrolls)`);
      assert.equal(r.panDiff, 0, `scrolled frame differs from a repaint in ${r.panDiff} of ${r.total} pixels`);
      assert.equal(r.editDiff, 0, "a change followed by a pan shows the change everywhere");
      assert.ok(r.changed > 0, "the edit was visible");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("the minimap follows pans and shows edits while reusing its element layer", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${APP}?debug#/new`);
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
      const snap = () => page.evaluate(() => Array.from(document.querySelector(".minimap canvas").getContext("2d").getImageData(0, 0, 200, 120).data).join(","));
      const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.evaluate(() => {
        const e = window.fieldline.editor;
        for (let i = 0; i < 6; i++) e.createElement("service", { x: i * 400, y: (i % 2) * 300, text: `S${i}` });
        e.fit("all", { animate: false });
        e.setCamera({ ...e.getCamera(), zoom: 1 });
      });
      await frame();
      const a = await snap();
      await page.evaluate(() => {
        const e = window.fieldline.editor;
        e.setCamera({ ...e.getCamera(), x: e.getCamera().x - 120 });
      });
      await frame();
      const b = await snap();
      assert.notEqual(a, b, "the viewport rectangle moved");
      await page.evaluate(() => {
        const e = window.fieldline.editor;
        e.setCamera({ ...e.getCamera(), x: e.getCamera().x + 120 });
      });
      await frame();
      assert.equal(await snap(), a, "panning back restores the same picture");
      await page.evaluate(() => window.fieldline.editor.createElement("database", { x: 800, y: 150, text: "New" }));
      await frame();
      assert.notEqual(await snap(), a, "an added element appears");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
