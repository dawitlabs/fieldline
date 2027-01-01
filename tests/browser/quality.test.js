import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BASE, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

async function openTemplate(page, id) {
  await page.goto(`${APP}?debug#/new`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
  await page.evaluate(async (id) => {
    const { TEMPLATES } = await import("./src/app/templates.js");
    await window.fieldline.createBoard({ doc: TEMPLATES.find((t) => t.id === id).build(window.fieldline), title: TEMPLATES.find((t) => t.id === id).title });
  }, id);
  await page.waitForFunction(() => window.fieldline.editor?.store.elements.size > 3);
  await page.waitForTimeout(400);
}

/** Interactive elements without an accessible name (aria-label, aria-labelledby, label, text or title). */
const unnamedControls = (page) =>
  page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("button, input, select, textarea, a[href], [role=button], [role=tab], [role=menuitem], [role=treeitem]")) {
      if (el.closest("[hidden]") || el.type === "hidden" || getComputedStyle(el).display === "none") continue;
      const labelled = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") && document.getElementById(el.getAttribute("aria-labelledby"))?.textContent.trim());
      const label = el.id && document.querySelector(`label[for="${el.id}"]`);
      const wrapped = el.closest("label")?.textContent.trim();
      const text = el.textContent.trim();
      if (!(labelled || label || wrapped || text || el.title || el.placeholder)) out.push(el.outerHTML.slice(0, 120));
    }
    return out;
  });

describe("accessibility", () => {
  it("every visible control has an accessible name in the editor, panels, dialogs and library", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await openTemplate(page, "architecture");
      assert.deepEqual(await unnamedControls(page), [], "editor");
      await page.evaluate(() => window.fieldline.editor.setSelection([[...window.fieldline.editor.store.elements.values()].find((e) => e.type === "service").id]));
      await page.waitForTimeout(100);
      assert.deepEqual(await unnamedControls(page), [], "inspector with a selection");
      await page.keyboard.press("Control+Shift+o");
      await page.waitForSelector(".outline-item");
      assert.deepEqual(await unnamedControls(page), [], "outline");
      await page.evaluate(() => window.fieldline.editor.dispatch("view.toggle-components"));
      await page.waitForSelector(".components:not([hidden]) .component");
      assert.deepEqual(await unnamedControls(page), [], "components");
      for (const cmd of ["app.export", "app.settings", "app.shortcuts", "app.templates"]) {
        await page.evaluate((c) => window.fieldline.editor.dispatch(c), cmd);
        await page.waitForSelector("dialog[open]");
        await page.waitForTimeout(200);
        assert.deepEqual(await unnamedControls(page), [], cmd);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector("dialog[open]"));
      }
      await page.goto(`${APP}?debug#/library`);
      await page.waitForSelector(".board-card");
      assert.deepEqual(await unnamedControls(page), [], "library");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("text colors meet WCAG AA contrast in light and dark themes (measured from rendered pixels)", { timeout: 60_000 }, async () => {
    for (const colorScheme of ["light", "dark"]) {
      const { browser, page } = await launch({ colorScheme });
      try {
        await page.goto(`${APP}#/library`);
        await page.waitForSelector(".library-view");
        const ratios = await page.evaluate(() => {
          const read = (css) => {
            const c = document.createElement("canvas");
            c.width = c.height = 1;
            const g = c.getContext("2d");
            g.fillStyle = css;
            g.fillRect(0, 0, 1, 1);
            return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const lum = ([r, g, b]) => {
            const f = (v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const ratio = (a, b) => {
            const [l1, l2] = [lum(read(a)), lum(read(b))].sort((x, y) => y - x);
            return +((l1 + 0.05) / (l2 + 0.05)).toFixed(2);
          };
          const v = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          const out = {};
          for (const bg of ["--surface-0", "--surface-1", "--surface-2"]) {
            out[`ink on ${bg}`] = ratio(v("--ink"), v(bg));
            out[`muted on ${bg}`] = ratio(v("--ink-muted"), v(bg));
          }
          out["accent-ink on surface-1"] = ratio(v("--accent-ink"), v("--surface-1"));
          out["danger on surface-1"] = ratio(v("--danger"), v("--surface-1"));
          return out;
        });
        for (const [pair, r] of Object.entries(ratios)) assert.ok(r >= 4.5, `${colorScheme}: ${pair} is ${r}:1`);
      } finally {
        await browser.close();
      }
    }
  });

  it("forced colors: the selected tool and options stay distinguishable and swatches keep their colors", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch({ forcedColors: "active" });
    try {
      await openTemplate(page, "architecture");
      assert.equal(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), true, "forced colors are really on");
      await page.evaluate(() => {
        const e = window.fieldline.editor;
        e.setSelection([[...e.store.elements.values()].find((x) => x.text === "Orders service").id]);
      });
      await page.waitForSelector(".inspector .swatch");
      const r = await page.evaluate(() => {
        const bg = (el) => getComputedStyle(el).backgroundColor;
        const differs = (sel) => {
          const on = document.querySelector(`${sel}[aria-pressed="true"]`);
          const off = document.querySelector(`${sel}[aria-pressed="false"]`);
          return Boolean(on && off && bg(on) !== bg(off));
        };
        const swatchColors = new Set([...document.querySelectorAll(".inspector .swatch:not(.none):not(.custom)")].map(bg));
        return { tool: differs(".rail .btn"), segment: differs(".inspector .seg button"), swatchColors: swatchColors.size };
      });
      assert.equal(r.tool, true, "the active tool looks different from the others");
      assert.equal(r.segment, true, "the chosen option in a segmented control looks different");
      assert.ok(r.swatchColors >= 8, `color swatches show their colors (${r.swatchColors} distinct)`);
      await page.screenshot({ path: evidencePath("forced-colors-editor.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("screen readers get named regions, a navigable outline and announcements for selection and undo", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await openTemplate(page, "architecture");
      const snapshot = await page.locator("body").ariaSnapshot();
      for (const expected of ['application "', 'toolbar "Tools"', 'toolbar "Actions"']) assert.ok(snapshot.includes(expected), `accessibility tree has ${expected}`);

      await page.focus(".fl-editor");
      await page.keyboard.press("Control+Shift+O");
      const tree = page.getByRole("tree", { name: "Board outline" });
      await tree.waitFor();
      const items = await tree.getByRole("treeitem").allTextContents();
      assert.ok(items.length >= 10, `outline lists the board (${items.length} items)`);
      const names = await tree.getByRole("treeitem").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
      assert.ok(names.some((n) => /Orders service/.test(n)), "outline items are named by their content");

      const live = page.locator(".fl-editor [aria-live]").first();
      const focusOutlineItem = async (label) => {
        await tree.getByRole("treeitem").first().focus();
        for (let i = 0; i < 40; i++) {
          if ((await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "")) === label) return;
          await page.keyboard.press("ArrowDown");
        }
        throw new Error(`no outline item "${label}" reachable with the arrow keys`);
      };
      await focusOutlineItem("API gateway → Orders service");
      await page.keyboard.press("Space");
      await page.waitForFunction(() => document.querySelector(".fl-editor [aria-live]").textContent.startsWith("Selected"));
      assert.equal(await live.textContent(), "Selected Connector from API gateway to Orders service", "a connector is announced by what it joins");

      await focusOutlineItem("Orders service");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => /Selected .*"Orders service"/.test(document.querySelector(".fl-editor [aria-live]").textContent));
      assert.equal(await live.textContent(), 'Selected Service "Orders service"');
      assert.equal(await page.evaluate(() => document.activeElement === document.querySelector(".fl-editor")), true, "Enter moves focus to the canvas");

      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Control+z");
      await page.waitForFunction(() => /^Undid /.test(document.querySelector(".fl-editor [aria-live]").textContent));
      assert.match(await live.textContent(), /^Undid /);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("respects reduced motion for camera moves", { timeout: 30_000 }, async () => {
    const { browser, page } = await launch({ reducedMotion: "reduce" });
    try {
      await openTemplate(page, "flowchart");
      const moved = await page.evaluate(() => {
        const e = window.fieldline.editor;
        const before = e.getCamera();
        e.zoomBy(2, null, { animate: true });
        const after = e.getCamera();
        return after.zoom !== before.zoom;
      });
      assert.ok(moved, "camera jumps immediately instead of animating");
    } finally {
      await browser.close();
    }
  });
});

describe("viewport matrix", () => {
  const sizes = [
    [1366, 768, 1],
    [1920, 1080, 1],
    [768, 1024, 2],
    [360, 800, 2],
    [390, 844, 3],
  ];
  for (const [width, height, dpr] of sizes) {
    it(`editor and library fit ${width}×${height} without overflow`, { timeout: 60_000 }, async () => {
      const { browser, page, errors } = await launch({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: width < 800 });
      try {
        await openTemplate(page, "architecture");
        const layout = await page.evaluate(() => {
          const inView = (sel) => {
            const el = document.querySelector(sel);
            if (!el || el.closest("[hidden]")) return "missing";
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return "hidden";
            return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 ? "ok" : `out ${JSON.stringify(r)}`;
          };
          return {
            overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
            docbar: inView(".docbar"),
            actions: inView(".actionbar"),
            tools: innerWidth > 760 ? inView(".rail") : inView(".tray"),
            zoom: inView(".navbar"),
          };
        });
        assert.equal(layout.overflow, false, "no page overflow");
        for (const k of ["docbar", "actions", "tools", "zoom"]) assert.equal(layout[k], "ok", `${k} visible`);
        await page.screenshot({ path: evidencePath(`viewport-editor-${width}x${height}.png`) });
        await page.evaluate(() => window.fieldline.editor.setSelection([[...window.fieldline.editor.store.elements.values()].find((e) => e.type === "service").id]));
        // Touch screens start with Properties closed (mobile audit finding 24), so open it to measure it.
        await page.evaluate(() => {
          if (document.querySelector(".inspector").hidden) window.fieldline.editor.dispatch("view.toggle-inspector");
        });
        await page.waitForTimeout(200);
        const inspector = await page.evaluate(() => {
          const r = document.querySelector(".inspector").getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && r.height > 100;
        });
        assert.ok(inspector, "properties panel fits the viewport");
        await page.screenshot({ path: evidencePath(`viewport-inspector-${width}x${height}.png`) });
        await page.goto(`${APP}?debug#/library`);
        await page.waitForSelector(".board-card");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "library has no horizontal overflow");
        await page.screenshot({ path: evidencePath(`viewport-library-${width}x${height}.png`) });
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });
  }
});
