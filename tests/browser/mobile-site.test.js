import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BASE, BROWSER, evidencePath, launch, startServer } from "./harness.js";

/*
 * Phone and tablet defects outside the editor chrome, from docs/qa/mobile-audit-2027-01-01.md.
 * Scrolling is asserted from layout (what sits under the finger and its touch-action), because
 * synthetic swipes are unreliable in headless Chromium.
 */
const PHONES = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];
// Long enough for the default 16 px label to render at 10 px.
const READABLE_ZOOM = 0.62;
const url = (path) => `${BASE}${path.replace(/^\//, "")}`;
const phone = (viewport) => launch({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const name = ({ width, height }) => `${width}x${height}`;

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

/** True when a vertical swipe starting on this point may scroll the page. */
const pageCanPanAt = (page, x, y) =>
  page.evaluate(([px, py]) => {
    let el = document.elementFromPoint(px, py);
    const blocked = [];
    for (; el; el = el.parentElement) {
      const t = getComputedStyle(el).touchAction;
      if (!(t === "auto" || t === "manipulation" || t.includes("pan-y"))) blocked.push(`${el.tagName.toLowerCase()}.${el.className}: ${t}`);
    }
    return blocked;
  }, [x, y]);

describe("mobile: website, welcome and opening boards", { skip: BROWSER !== "chromium" && "needs Chromium mobile emulation" }, () => {
  for (const viewport of PHONES) {
    it(`the welcome screen opens at the top (${name(viewport)})`, { timeout: 60_000 }, async () => {
      const { browser, page, errors } = await phone(viewport);
      try {
        await page.goto(APP);
        await page.waitForSelector(".welcome-choice:nth-child(3) .welcome-thumb img", { timeout: 8000 });
        await page.waitForTimeout(300);
        const layout = await page.evaluate(() => ({
          scrollTop: document.querySelector(".welcome").scrollTop,
          h1Top: document.querySelector(".welcome h1").getBoundingClientRect().top,
          focused: document.activeElement?.textContent?.includes("Explore an example") ?? false,
          openIt: document.querySelector(".welcome-link").getBoundingClientRect().height,
        }));
        await page.screenshot({ path: evidencePath(`mobile-welcome-${name(viewport)}.png`) });
        assert.equal(layout.scrollTop, 0, "the welcome screen is not scrolled");
        assert.ok(layout.h1Top >= 0, `the headline is on screen (top ${layout.h1Top})`);
        assert.equal(layout.focused, true, "keyboard focus still starts on the example");
        assert.ok(layout.openIt >= 44, `"Open it" is a 44 px target (${layout.openIt})`);
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });

    it(`the landing demo leaves page scrolling alone until tapped, and opens readable (${name(viewport)})`, { timeout: 60_000 }, async () => {
      const { browser, page, errors } = await phone(viewport);
      try {
        await page.goto(url("/?debug"));
        await page.waitForSelector(".demo-host.is-ready");
        await page.locator(".demo-host").scrollIntoViewIfNeeded();
        const box = await page.locator(".demo-host").boundingBox();
        const cx = box.x + box.width / 2;
        const cy = box.y + Math.min(box.height / 2, (viewport.height - box.y) / 2);
        assert.deepEqual(await pageCanPanAt(page, cx, cy), [], "a swipe on the demo scrolls the page");
        assert.ok(box.height <= viewport.height * 0.75, `the demo leaves room to scroll past it (${box.height} of ${viewport.height})`);

        const camera = await page.evaluate(() => {
          const ed = window.fieldlineDemo;
          const host = document.getElementById("demo").getBoundingClientRect();
          const core = ["API gateway", "Users service", "Orders service", "Session cache", "Primary DB", "order-events"];
          const visible = [...ed.store.elements.values()].filter((el) => core.includes(el.text)).filter((el) => {
            const a = ed.worldToScreen({ x: el.x, y: el.y });
            const b = ed.worldToScreen({ x: el.x + el.w, y: el.y + el.h });
            return a.x >= 0 && a.y >= 0 && b.x <= host.width && b.y <= host.height;
          });
          return { zoom: ed.getCamera().zoom, visible: visible.length };
        });
        assert.ok(camera.zoom >= READABLE_ZOOM, `labels are readable (zoom ${camera.zoom.toFixed(3)})`);
        assert.ok(camera.visible >= 2, `the key services are in view (${camera.visible})`);
        const title = await page.evaluate(() => {
          const t = document.querySelector(".demo-title");
          return { scroll: t.scrollWidth, client: t.clientWidth };
        });
        assert.ok(title.scroll <= title.client, `the demo title is not cut off (${title.scroll} > ${title.client})`);
        await page.screenshot({ path: evidencePath(`mobile-landing-demo-${name(viewport)}.png`) });

        await page.getByRole("button", { name: "Tap to try the editor" }).tap();
        const blocked = await pageCanPanAt(page, cx, cy);
        assert.ok(blocked.some((b) => b.startsWith("div.fl-editor")), "once tapped, the editor takes touch input");
        await page.screenshot({ path: evidencePath(`mobile-landing-demo-active-${name(viewport)}.png`) });
        await page.getByRole("button", { name: "Done" }).tap();
        assert.deepEqual(await pageCanPanAt(page, cx, cy), [], "Done gives scrolling back to the page");
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });

    it(`the example and a template open at a readable zoom, with Fit all one tap away (${name(viewport)})`, { timeout: 60_000 }, async () => {
      const { browser, page, errors } = await phone(viewport);
      try {
        await page.goto(`${APP}?debug`);
        await page.getByRole("button", { name: /Explore an example/ }).tap();
        await page.waitForFunction(() => window.fieldline?.editor?.store.elements.size > 0 && window.fieldline.saveQueue?.state === "saved");
        await page.waitForTimeout(300);
        const zoom = () => page.evaluate(() => window.fieldline.editor.getCamera().zoom);
        const example = await zoom();
        await page.screenshot({ path: evidencePath(`mobile-example-${name(viewport)}.png`) });
        assert.ok(example >= READABLE_ZOOM, `the example opens readable (zoom ${example.toFixed(3)})`);
        const centred = await page.evaluate(() => {
          const ed = window.fieldline.editor;
          const b = ed.contentBounds();
          const c = ed.worldToScreen({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
          const hit = [...ed.store.elements.values()].some((el) => {
            const a = ed.worldToScreen({ x: el.x, y: el.y });
            const z = ed.worldToScreen({ x: el.x + el.w, y: el.y + el.h });
            return el.type !== "connector" && a.x >= 0 && a.y >= 0 && z.x <= innerWidth && z.y <= innerHeight;
          });
          return { x: c.x, y: c.y, hit };
        });
        assert.ok(centred.hit, "at least one whole shape is on screen");
        assert.ok(centred.x > 0 && centred.x < viewport.width && centred.y > 0 && centred.y < viewport.height, "the view starts on the middle of the diagram");

        await page.getByRole("button", { name: "Zoom to fit" }).first().tap();
        await page.waitForTimeout(500);
        assert.ok((await zoom()) < example, "Zoom to fit shows the whole diagram");

        await page.goto(`${APP}?debug#/new/sequence`);
        await page.waitForFunction(() => location.hash.startsWith("#/b/") && window.fieldline?.editor?.store.elements.size > 0);
        await page.waitForTimeout(300);
        const template = await zoom();
        await page.screenshot({ path: evidencePath(`mobile-template-${name(viewport)}.png`) });
        assert.ok(template >= READABLE_ZOOM, `a template opens readable (zoom ${template.toFixed(3)})`);
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    });
  }

  it("the website menu closes on an outside tap or Escape, and website tap targets are 44 px", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await phone({ width: 390, height: 844 });
    try {
      await page.goto(url("/templates/sequence"));
      const menu = page.locator("details.top-menu");
      await menu.locator("summary").tap();
      assert.equal(await menu.evaluate((d) => d.open), true);
      const panel = await page.locator(".top-menu-panel").boundingBox();
      await page.touchscreen.tap(20, panel.y + panel.height + 40);
      assert.equal(await menu.evaluate((d) => d.open), false, "an outside tap closes the menu");
      await menu.locator("summary").tap();
      await page.keyboard.press("Escape");
      assert.equal(await menu.evaluate((d) => d.open), false, "Escape closes the menu");

      const heights = async (selectors) =>
        page.evaluate((list) => list.flatMap((s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent).map((e) => ({ s, text: e.textContent.trim().slice(0, 20), h: Math.round(e.getBoundingClientRect().height) }))), selectors);
      const small = (list) => list.filter((t) => t.h < 44);
      assert.deepEqual(small(await heights([".top .brand", ".foot-brand .brand", ".crumbs a"])), [], "brand and breadcrumb links");
      await page.goto(url("/"));
      await page.waitForSelector(".demo-host.is-ready");
      assert.deepEqual(small(await heights([".demo-controls .btn"])), [], "demo buttons");
      await page.goto(url("/docs"));
      assert.deepEqual(small(await heights([".doc-nav a"])), [], "docs navigation");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("on a 1024 px touch tablet the header links are 44 px targets", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await phone({ width: 1024, height: 768 });
    try {
      await page.goto(url("/features"));
      const list = await page.evaluate(() => [...document.querySelectorAll(".top-nav a, .top-actions a")].map((e) => ({ text: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height) })));
      assert.ok(list.length >= 5);
      assert.deepEqual(list.filter((t) => t.h < 44), []);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("website text follows the reader's font size setting", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await phone({ width: 390, height: 844 });
    try {
      await page.goto(url("/features"));
      const size = () => page.evaluate(() => ({ body: parseFloat(getComputedStyle(document.body).fontSize), h1: parseFloat(getComputedStyle(document.querySelector("h1")).fontSize), tag: parseFloat(getComputedStyle(document.querySelector(".beta-tag")).fontSize) }));
      const normal = await size();
      await page.evaluate(() => (document.documentElement.style.fontSize = "125%"));
      const large = await size();
      for (const key of Object.keys(normal)) assert.ok(large[key] > normal[key], `${key} grows from ${normal[key]} px (got ${large[key]} px)`);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
