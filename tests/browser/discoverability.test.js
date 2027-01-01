import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { BASE, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ed = (page, fn, arg) => page.evaluate(fn, arg);

async function open(page, hash = "#/new") {
  await page.goto(`${BASE}?debug${hash}`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
}

describe("discoverability", () => {
  it("the empty command palette leads with commands that work right now", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await page.focus(".fl-editor");
      await page.keyboard.press("Control+k");
      await page.waitForSelector(".palette[open] .palette-item");
      const rows = await page.$$eval(".palette-item", (els) => els.map((el) => ({ text: el.textContent, disabled: el.getAttribute("aria-disabled") === "true" })));
      const firstDisabled = rows.findIndex((r) => r.disabled);
      assert.ok(firstDisabled === -1 || rows.slice(firstDisabled).every((r) => r.disabled), "no available command is listed after an unavailable one");
      assert.ok(rows.slice(0, 8).every((r) => !r.disabled), "the first screen holds only available commands");
      assert.match(rows[0].text, /template/i, "common actions come first for a new user");

      await page.keyboard.press("Escape");
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await page.keyboard.press("Control+k");
      await page.keyboard.type("align");
      await page.waitForFunction(() => document.querySelectorAll(".palette-item").length > 0);
      const align = await page.$$eval(".palette-item", (els) => els.map((el) => el.getAttribute("aria-disabled") === "true"));
      assert.deepEqual(align, [...align].sort((a, b) => Number(a) - Number(b)), "search results keep available commands above unavailable ones");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("graph insights has its own button and every board can be backed up from the board menu", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      await page.click('.actionbar button[aria-label="Graph insights"]');
      await page.waitForSelector('dialog[open] :text("Graph insights")');
      await page.keyboard.press("Escape");

      await page.click('button[aria-label="Board menu"]');
      const [download] = await Promise.all([page.waitForEvent("download"), page.click('[role=menuitem]:has-text("Back up all boards")')]);
      assert.match(download.suggestedFilename(), /^fieldline-backup-\d{4}-\d{2}-\d{2}\.json$/);
      const backup = JSON.parse(await readFile(await download.path(), "utf8"));
      assert.ok(Array.isArray(backup.boards) && backup.boards.length >= 1, "the backup holds the boards");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("board thumbnails show the whole diagram instead of cropping it", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      await ed(page, () => {
        const e = window.fieldline.editor;
        e.createElement("service", { x: 0, y: 0, text: "Top" });
        e.createElement("service", { x: 0, y: 900, text: "Bottom" });
      });
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      await page.goto(`${BASE}?debug#/library`);
      await page.waitForSelector(".board-thumb img", { timeout: 8000 });
      await page.waitForFunction(() => document.querySelector(".board-thumb img").complete);
      const fit = await page.$eval(".board-thumb img", (img) => ({ fit: getComputedStyle(img).objectFit, tall: img.naturalHeight > img.naturalWidth }));
      assert.deepEqual(fit, { fit: "contain", tall: true }, "a tall board gets a tall thumbnail, shown whole");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
