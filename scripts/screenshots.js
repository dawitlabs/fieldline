import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BASE, ROOT, launch, startServer } from "../tests/browser/harness.js";

/**
 * Captures the documentation screenshots in docs/evidence from the real app (development only).
 * Run: node scripts/screenshots.js
 */
const out = join(ROOT, "docs/evidence");
mkdirSync(out, { recursive: true });
const server = await startServer();

async function shoot(name, opts, template, prepare) {
  const { browser, page, errors } = await launch(opts);
  try {
    await page.goto(`${BASE}?debug#/new`);
    await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
    if (template) {
      await page.evaluate(async (id) => {
        const { TEMPLATES } = await import("./src/app/templates.js");
        const t = TEMPLATES.find((x) => x.id === id);
        await window.fieldline.createBoard({ doc: t.build(window.fieldline), title: t.title });
      }, template);
      await page.waitForFunction(() => window.fieldline.editor?.store.elements.size > 3);
    }
    await page.waitForTimeout(500);
    if (prepare) await prepare(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, name) });
    if (errors.length) console.error(name, errors);
    console.log(`docs/evidence/${name}`);
  } finally {
    await browser.close();
  }
}

const selectByText = (text) => async (page) =>
  page.evaluate((t) => {
    const e = window.fieldline.editor;
    const el = [...e.store.elements.values()].find((x) => x.text === t);
    if (el) e.setSelection([el.id]);
  }, text);

try {
  await shoot("editor-light-1366.png", {}, "architecture", selectByText("Orders service"));
  await shoot("editor-dark-1366.png", { colorScheme: "dark" }, "event-driven");
  await shoot("brainstorm-frames-1366.png", {}, "brainstorm");
  await shoot("sequence-1366.png", {}, "sequence");
  await shoot("editor-phone-390.png", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true }, "flowchart");
  await shoot("palette-1366.png", {}, "architecture", async (page) => {
    await page.focus(".fl-editor");
    await page.keyboard.press("Control+k");
    await page.waitForSelector(".palette[open] input");
    await page.keyboard.type("layout");
  });
  await shoot("library-1366.png", {}, "architecture", async (page) => {
    await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
    await page.goto(`${BASE}?debug#/library`);
    await page.waitForSelector(".board-card img", { timeout: 8000 }).catch(() => {});
  });
} finally {
  server.kill();
}
