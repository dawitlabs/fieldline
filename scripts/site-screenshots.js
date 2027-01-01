import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BASE, ROOT, launch, startServer } from "../tests/browser/harness.js";

/**
 * Captures the landing page screenshots in site/img from the real app (development only).
 * Run: node scripts/site-screenshots.js
 */
const out = join(ROOT, "site/img");
mkdirSync(out, { recursive: true });
const server = await startServer();
const viewport = { width: 1280, height: 800 };

async function shoot(name, template, prepare) {
  for (const colorScheme of ["light", "dark"]) await shootScheme(colorScheme === "dark" ? name.replace(".png", "-dark.png") : name, template, prepare, colorScheme);
}

async function shootScheme(name, template, prepare, colorScheme) {
  const { browser, page, errors } = await launch({ viewport, colorScheme });
  try {
    await page.goto(`${BASE}?debug#/new`);
    await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
    await page.evaluate(async (id) => {
      const { TEMPLATES } = await import("./src/app/templates.js");
      const t = TEMPLATES.find((x) => x.id === id);
      await window.fieldline.createBoard({ doc: t.build(window.fieldline), title: t.title });
    }, template);
    await page.waitForFunction(() => window.fieldline.editor?.store.elements.size > 3);
    await page.waitForTimeout(500);
    if (prepare) await prepare(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, name) });
    if (errors.length) console.error(name, errors);
    console.log(`site/img/${name}`);
  } finally {
    await browser.close();
  }
}

try {
  await shoot("connectors.png", "architecture", (page) =>
    page.evaluate(() => {
      const e = window.fieldline.editor;
      const el = [...e.store.elements.values()].find((x) => x.text === "Orders service");
      e.setSelection([el.id]);
    }),
  );
  await shoot("layout.png", "flowchart", async (page) => {
    await page.evaluate(() => window.fieldline.editor.dispatch("view.toggle-inspector"));
    await page.evaluate(() => window.fieldline.editor.dispatch("layout.layered-lr"));
    await page.waitForSelector(".banner", { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => window.fieldline.editor.zoomBy(0.72));
  });
  await shoot("library.png", "architecture", async (page) => {
    await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);
    await page.goto(`${BASE}?debug#/library`);
    await page.waitForSelector(".board-card img", { timeout: 8000 }).catch(() => {});
  });
  await shoot("present.png", "brainstorm", async (page) => {
    await page.evaluate(() => window.fieldline.editor.dispatch("app.present"));
    await page.waitForTimeout(800);
  });
} finally {
  server.kill();
}
