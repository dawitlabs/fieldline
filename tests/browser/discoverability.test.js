import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { APP, BASE, launch, startServer } from "./harness.js";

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

  it("a first visit offers three ways in, the example teaches the graph, and returning visitors skip it", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(`${APP}?debug`);
      await page.waitForSelector(".welcome h1");
      const choices = await page.$$eval(".welcome-choice strong", (els) => els.map((el) => el.textContent));
      assert.deepEqual(choices, ["Start drawing", "Design a software system", "Explore an example"]);
      await page.waitForSelector(".welcome-choice:nth-child(3) .welcome-thumb img", { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.includes("Explore an example")), true, "the example has focus");

      await page.click('.welcome-choice:has-text("Explore an example")');
      await page.waitForFunction(() => window.fieldline.editor?.store.elements.size > 10 && window.fieldline.saveQueue?.state === "saved");
      const banner = page.locator('.banner[data-kind="tip"]');
      await banner.waitFor();
      await banner.locator("button", { hasText: "Trace Orders service" }).click();
      await page.waitForFunction(() => window.fieldline.editor.getSelection().length > 1);
      const traced = await ed(page, () => window.fieldline.editor.getSelectedElements().map((x) => x.text).filter(Boolean).sort());
      assert.ok(traced.includes("order-events") && traced.includes("Primary DB"), `downstream of Orders service is selected (${traced.join(", ")})`);

      await page.goto(`${APP}?debug#/`);
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor || document.querySelector(".board-grid"));
      assert.equal(await page.$(".welcome"), null, "a returning visitor never sees the welcome again");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("the template picker shows a real preview of every non-blank template", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch({ colorScheme: "dark" });
    try {
      await open(page);
      await ed(page, () => window.fieldline.editor.dispatch("app.templates"));
      await page.waitForSelector(".template-grid");
      await page.waitForFunction(() => document.querySelectorAll(".template .thumb img").length === 8, null, { timeout: 15_000 });
      const sizes = await page.$$eval(".template .thumb img", (imgs) => Promise.all(imgs.map((img) => img.decode().then(() => img.naturalWidth > 0))));
      assert.ok(sizes.every(Boolean), "every preview image decodes");
      const clipped = await page.$$eval(".template .thumb img", (imgs) => imgs.filter((img) => {
        const f = img.parentElement.getBoundingClientRect();
        const b = img.getBoundingClientRect();
        return b.top < f.top - 0.5 || b.bottom > f.bottom + 0.5;
      }).length);
      assert.equal(clipped, 0, "no preview overflows its frame");
      const blank = await page.$eval(".template:first-child .thumb", (t) => Boolean(t.querySelector("svg")) && !t.querySelector("img"));
      assert.equal(blank, true, "the blank template keeps its icon");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("the properties panel leads with the diagram, folds rarely used sections and remembers them", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const boardFirst = await page.$eval(".inspector .section-title", (el) => el.textContent.trim());
      assert.equal(boardFirst, "Board", "with nothing selected, the board summary and Graph insights come first");

      await ed(page, () => window.fieldline.editor.dispatch("insert.service"));
      await page.waitForSelector('.inspector details[data-section="Connections"]');
      const order = await page.$$eval(".inspector details.section", (els) => els.map((el) => [el.dataset.section, el.open]));
      const names = order.map(([n]) => n);
      assert.ok(names.indexOf("Connections") < names.indexOf("Style"), `Connections come before Style (${names.join(", ")})`);
      assert.ok(names.indexOf("Style") < names.indexOf("Details"), "metadata details follow styling");
      assert.ok(names.indexOf("Style") < names.indexOf("Position and size"), "geometry moves below styling");
      assert.deepEqual(order.filter(([, open]) => !open).map(([n]) => n).sort(), ["Arrange", "Details", "Position and size"], "only rarely used sections start closed");
      const diagramButtons = await page.$$eval('.inspector details[data-section="Connections"] button', (els) => els.map((el) => el.textContent.trim()));
      assert.deepEqual(diagramButtons, ["Upstream", "Downstream", "All", "Impact", "Graph insights"]);

      await page.focus('.inspector details[data-section="Position and size"] > summary');
      await page.keyboard.press("Enter");
      assert.equal(await page.$eval('.inspector details[data-section="Position and size"]', (d) => d.open), true, "a section opens from the keyboard");
      // The reload must not race the debounced autosave of the new shape (it lost that race in Firefox).
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
      await ed(page, () => {
        const e = window.fieldline.editor;
        e.setSelection([[...e.store.elements.keys()][0]]);
      });
      await page.waitForSelector('.inspector details[data-section="Position and size"]');
      assert.equal(await page.$eval('.inspector details[data-section="Position and size"]', (d) => d.open), true, "the open section is remembered");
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
      await page.goto(`${APP}?debug#/library`);
      await page.waitForSelector(".board-thumb img", { timeout: 8000 });
      await page.waitForFunction(() => document.querySelector(".board-thumb img").complete);
      const fit = await page.$eval(".board-thumb img", (img) => {
        const frame = img.parentElement.getBoundingClientRect();
        const box = img.getBoundingClientRect();
        const inside = box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5 && box.left >= frame.left - 0.5 && box.right <= frame.right + 0.5;
        return { fit: getComputedStyle(img).objectFit, tall: img.naturalHeight > img.naturalWidth, inside };
      });
      assert.deepEqual(fit, { fit: "contain", tall: true, inside: true }, "a tall board gets a tall thumbnail, shown whole inside its frame");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
