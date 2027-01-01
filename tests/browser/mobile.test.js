import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APP, BROWSER, evidencePath, launch, openContext, startServer } from "./harness.js";

// Regression tests for docs/qa/mobile-audit-2027-01-01.md. Every test runs at each size the audit
// lists for its finding. Touch input goes through CDP Input.dispatchTouchEvent; scrolling is
// judged from layout because synthetic swipes do not scroll reliably in headless Chromium.

const PHONES = [
  [320, 568],
  [360, 740],
  [375, 667],
  [390, 844],
  [430, 932],
];
const LANDSCAPE = [[844, 390]];
const TABLETS = [
  [768, 1024],
  [1024, 768],
];
const ALL = [...PHONES, ...LANDSCAPE, ...TABLETS];
const TOUCH_LAYOUTS = [...PHONES, ...LANDSCAPE];

let server;
let browser;
before(async () => {
  if (BROWSER === "firefox") return;
  server = await startServer();
  ({ browser } = await launch());
});
after(async () => {
  await browser?.close();
  server?.kill();
});

const skip = BROWSER === "firefox" ? "Firefox cannot emulate a touch phone (no isMobile, no CDP touch)" : false;

async function openPhone([width, height], { hash = "#/new", init } = {}) {
  const ctx = await openContext(browser, { viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  if (init) await ctx.context.addInitScript(init);
  ctx.cdp = await ctx.context.newCDPSession(ctx.page);
  ctx.size = `${width}x${height}`;
  if (hash !== null) {
    await ctx.page.goto(`${APP}?debug${hash}`);
    if (hash.startsWith("#/new") || hash.startsWith("#/b/")) {
      await ctx.page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 8000 });
      await ctx.page.waitForTimeout(150);
    }
  }
  return ctx;
}

const point = (x, y, id = 1) => ({ x: Math.round(x), y: Math.round(y), id, radiusX: 4, radiusY: 4, force: 1 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function tap(cdp, x, y) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(x, y)] });
  await wait(40);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(120);
}

async function press(cdp, x, y, ms = 800) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(x, y)] });
  await wait(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(150);
}

async function touchDrag(cdp, a, b, steps = 10) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(a.x, a.y)] });
  for (let i = 1; i <= steps; i++) {
    await wait(16);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps)] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await wait(150);
}

const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

async function rectOf(page, selector) {
  const r = await page.evaluate((s) => {
    const el = typeof s === "string" ? document.querySelector(s) : null;
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  }, selector);
  assert.ok(r, `${selector} not found`);
  return r;
}

/** Visible floating bars, their buttons, overlaps and anything covered or off screen. */
function chromeReport() {
  const visible = (el) => {
    if (el.closest("[hidden]")) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
  };
  const view = document.querySelector(".editor-view");
  const bars = [...view.querySelectorAll(":scope > .docbar, :scope > .actionbar, :scope > .navbar, :scope > .rail, :scope > .tray, :scope > .minimap")].filter(visible);
  const name = (el) => el.className.split(" ").find((c) => ["docbar", "actionbar", "navbar", "rail", "tray", "minimap"].includes(c));
  const problems = [];
  const rects = bars.map((el) => ({ el, n: name(el), r: el.getBoundingClientRect() }));
  for (const { n, r } of rects) {
    if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) problems.push(`${n} off screen ${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)}`);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i].r;
      const b = rects[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const hgt = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 0 && hgt > 0) problems.push(`${rects[i].n} overlaps ${rects[j].n} by ${Math.round(w)}x${Math.round(hgt)}`);
    }
  }
  const coarse = matchMedia("(pointer: coarse)").matches;
  for (const { el, n } of rects) {
    const box = el.getBoundingClientRect();
    for (const b of el.querySelectorAll("button, a, input")) {
      if (!visible(b)) continue;
      const r = b.getBoundingClientRect();
      const label = b.getAttribute("aria-label") || b.textContent.trim() || b.className;
      if (coarse && (r.width < 43.5 || r.height < 43.5)) problems.push(`${n} "${label}" is ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) continue;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!b.contains(hit)) problems.push(`${n} "${label}" is covered by ${hit?.closest("[aria-label]")?.getAttribute("aria-label") ?? hit?.className}`);
    }
  }
  return { problems, bars: rects.map((x) => x.n) };
}

const elementCount = (page) => page.evaluate(() => window.fieldline.editor.store.elements.size);

describe("mobile audit blockers", { skip }, () => {
  it("1: one-finger input keeps working after a long press, at every size", { timeout: 180_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const [w, h] = size;
        const spot = { x: w / 2, y: h * 0.42 };
        await press(cdp, spot.x, spot.y);
        assert.ok(await page.$(".menu"), `${size}: long press opens the canvas menu`);
        await tap(cdp, w / 2, h * 0.2);
        const state = await page.evaluate(() => ({ mode: window.fieldline.editor.input.mode, pointers: window.fieldline.editor.input.pointers.size }));
        assert.deepEqual(state, { mode: "idle", pointers: 0 }, `${size}: no stale pointer after the long press`);
        await page.evaluate(() => window.fieldline.editor.setTool("rect"));
        const before = await elementCount(page);
        const zoom = await page.evaluate(() => window.fieldline.editor.camera.zoom);
        await touchDrag(cdp, { x: w / 2 - 50, y: h * 0.35 }, { x: w / 2 + 40, y: h * 0.35 + 60 });
        assert.equal(await elementCount(page), before + 1, `${size}: a rectangle is drawn after the long press`);
        assert.equal(await page.evaluate(() => window.fieldline.editor.camera.zoom), zoom, `${size}: the drag did not zoom`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("2 and 4: no floating bar overlaps another, nothing is covered or off screen, every bar control is 44 px", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, errors } = await openPhone(size);
      try {
        const report = await page.evaluate(chromeReport);
        assert.deepEqual(report.problems, [], `${size}: ${report.problems.join("; ")}`);
        for (const label of ["Undo", "Redo"]) {
          const ok = await page.evaluate((l) => {
            const b = document.querySelector(`.actionbar [aria-label="${l}"]`);
            const r = b.getBoundingClientRect();
            return r.width > 0 && b.contains(document.elementFromPoint(r.left + 2, r.top + r.height / 2)) && b.contains(document.elementFromPoint(r.right - 2, r.top + r.height / 2));
          }, label);
          assert.ok(ok, `${size}: ${label} is fully visible`);
        }
        if (size[0] === 390 || size[0] === 320 || size[0] === 844 || size[0] === 768) await page.screenshot({ path: evidencePath(`mobile-editor-${size[0]}x${size[1]}.png`) });
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("4: tapping the Board menu opens it at tablet sizes and on phones", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const r = await rectOf(page, '.docbar [aria-label="Board menu"]');
        await tap(cdp, center(r).x, center(r).y);
        const menu = await page.$('.menu[aria-label="Board menu"]');
        assert.ok(menu, `${size}: Board menu opens`);
        const mr = await menu.boundingBox();
        assert.ok(mr.y >= 0 && mr.y + mr.height <= size[1] + 0.5 && mr.x >= 0 && mr.x + mr.width <= size[0] + 0.5, `${size}: Board menu fits on screen`);
        const items = await page.$$eval('.menu [role="menuitem"]', (els) => els.map((e) => e.getBoundingClientRect().height));
        assert.ok(items.every((hgt) => hgt >= 44), `${size}: menu rows are 44 px (${Math.min(...items)})`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("3: the Shapes and Draw flyouts open fully on screen and every item can be chosen", { timeout: 180_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        for (const [group, pick, tool] of [
          ["Shapes", "Document", "document"],
          ["Shapes", "Ellipse", "ellipse"],
          ["Draw", "Highlighter", "highlighter"],
        ]) {
          const sel = `:is(.tray, .rail):not([hidden]) [aria-label="${group}"]`;
          const r = await page.evaluate((s) => {
            const b = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().width > 0);
            b.scrollIntoView({ inline: "nearest", block: "nearest" });
            const q = b.getBoundingClientRect();
            return { x: q.x, y: q.y, width: q.width, height: q.height };
          }, sel);
          await press(cdp, center(r).x, center(r).y, 600);
          const report = await page.evaluate(() => {
            const f = document.querySelector(".flyout");
            if (!f) return null;
            const fr = f.getBoundingClientRect();
            const bars = [...document.querySelectorAll(".tray, .rail")].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0);
            const overlapsBar = bars.some((b) => Math.min(b.right, fr.right) > Math.max(b.left, fr.left) && Math.min(b.bottom, fr.bottom) > Math.max(b.top, fr.top));
            const covered = [...f.querySelectorAll("button")].filter((b) => {
              const q = b.getBoundingClientRect();
              return !b.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2));
            }).map((b) => b.getAttribute("aria-label"));
            return { top: fr.top, bottom: fr.bottom, left: fr.left, right: fr.right, overlapsBar, covered };
          });
          assert.ok(report, `${size}: ${group} flyout opens`);
          assert.ok(report.top >= 0 && report.bottom <= size[1] && report.left >= 0 && report.right <= size[0], `${size}: ${group} flyout on screen ${JSON.stringify(report)}`);
          assert.equal(report.overlapsBar, false, `${size}: ${group} flyout does not cover the tools`);
          assert.deepEqual(report.covered, [], `${size}: every ${group} item is tappable`);
          if (size[0] === 390 && group === "Shapes" && pick === "Document") await page.screenshot({ path: evidencePath("mobile-shapes-flyout-390x844.png") });
          const ir = await rectOf(page, `.flyout [aria-label="${pick}"]`);
          await tap(cdp, center(ir).x, center(ir).y);
          assert.equal(await page.evaluate(() => window.fieldline.editor.toolId), tool, `${size}: ${pick} chosen`);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });
});

describe("mobile audit: canvas touch", { skip }, () => {
  it("5: the long-press menu opens clear of the finger and stays open after release", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const [w, h] = size;
        const spot = await page.evaluate(([x, y]) => {
          const e = window.fieldline.editor;
          const world = e.screenToWorld({ x, y });
          e.createElement("rect", { x: world.x - 60 / e.camera.zoom, y: world.y - 40 / e.camera.zoom, w: 120 / e.camera.zoom, h: 80 / e.camera.zoom, style: { fill: "#ffe8cc", fillStyle: "solid" } });
          e.setSelection([]);
          const r = e.root.getBoundingClientRect();
          return { x: x + r.left, y: y + r.top };
        }, [w / 2, h * 0.45]);
        const before = await elementCount(page);
        await press(cdp, spot.x, spot.y);
        const menu = await page.$(".menu");
        assert.ok(menu, `${size}: the menu is still open after release`);
        const mr = await menu.boundingBox();
        const under = spot.x >= mr.x && spot.x <= mr.x + mr.width && spot.y >= mr.y && spot.y <= mr.y + mr.height;
        assert.equal(under, false, `${size}: the menu is not under the finger`);
        assert.equal(await elementCount(page), before, `${size}: releasing the finger ran no menu item`);
        assert.ok((await page.textContent(".menu")).includes("Duplicate"), `${size}: it is the shape menu`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("6: a new sticky note opens its text editor on touch and keeps it open", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        await page.evaluate(() => window.fieldline.editor.setTool("sticky"));
        await tap(cdp, size[0] / 2, size[1] * 0.4);
        await page.waitForTimeout(300);
        const state = await page.evaluate(() => ({ editing: window.fieldline.editor.textEditor.active, focus: document.activeElement?.className }));
        assert.deepEqual(state, { editing: true, focus: "fl-text-editor" }, `${size}: sticky note editor stays open`);
        await page.keyboard.type("Hello");
        assert.equal(await page.evaluate(() => document.activeElement.value), "Hello");
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("7: the tool tray shows that it scrolls and every tool can be reached", { timeout: 120_000 }, async () => {
    for (const size of TOUCH_LAYOUTS) {
      const { context, page, errors } = await openPhone(size);
      try {
        const info = await page.evaluate(() => {
          const tray = document.querySelector(".tray");
          const scroller = tray.querySelector(".tray-scroll") ?? tray;
          const overflow = scroller.scrollWidth > scroller.clientWidth + 1;
          const mask = getComputedStyle(scroller).maskImage || getComputedStyle(scroller).webkitMaskImage;
          const s = getComputedStyle(scroller);
          return { overflow, mask, overflowX: s.overflowX, state: scroller.dataset.overflow ?? "", labels: [...tray.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label")) };
        });
        for (const label of ["Select", "Shapes", "Connector", "Draw", "Eraser", "Text", "Sticky note", "Frame", "Insert image", "Components", "Outline", "Properties"]) assert.ok(info.labels.includes(label), `${size}: ${label} in the tray`);
        if (info.overflow) {
          assert.equal(info.overflowX, "auto", `${size}: tray scrolls`);
          assert.equal(info.state, "end", `${size}: tray marks that more tools follow`);
          assert.ok(info.mask && info.mask !== "none", `${size}: tray fades its cut edge`);
        }
        const unreachable = await page.evaluate(async () => {
          const out = [];
          for (const b of document.querySelectorAll(".tray button[aria-label]")) {
            b.scrollIntoView({ inline: "nearest", block: "nearest" });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const q = b.getBoundingClientRect();
            if (!b.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2))) out.push(b.getAttribute("aria-label"));
          }
          return out;
        });
        assert.deepEqual(unreachable, [], `${size}: every tray tool can be scrolled to and tapped`);
        const endState = await page.evaluate(() => {
          const s = document.querySelector(".tray .tray-scroll") ?? document.querySelector(".tray");
          return s.scrollWidth > s.clientWidth + 1 ? s.dataset.overflow : "none";
        });
        assert.ok(["start", "none"].includes(endState), `${size}: at the end, the tray marks the tools before (${endState})`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("8: on touch, tapping inside an unfilled shape selects it; the mouse keeps the border rule", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const [w, h] = size;
        await page.evaluate(() => window.fieldline.editor.setTool("rect"));
        await touchDrag(cdp, { x: w / 2 - 70, y: h * 0.3 }, { x: w / 2 + 70, y: h * 0.3 + 100 });
        const id = await page.evaluate(() => window.fieldline.editor.selection[0]);
        assert.ok(id, `${size}: rectangle drawn`);
        await tap(cdp, w / 2, h * 0.72);
        assert.deepEqual(await page.evaluate(() => window.fieldline.editor.selection), [], `${size}: empty tap clears`);
        await tap(cdp, w / 2, h * 0.3 + 50);
        assert.deepEqual(await page.evaluate(() => window.fieldline.editor.selection), [id], `${size}: tap inside the hollow rectangle selects it`);
        await page.evaluate(() => window.fieldline.editor.setSelection([]));
        await press(cdp, w / 2, h * 0.3 + 50);
        assert.ok((await page.textContent(".menu")).includes("Duplicate"), `${size}: long press inside opens the shape menu`);
        await page.keyboard.press("Escape");
        const mouseHit = await page.evaluate(([x, y]) => {
          const e = window.fieldline.editor;
          e.setSelection([]);
          return Boolean(e.hitTest(e.screenToWorld({ x, y })));
        }, [w / 2, h * 0.3 + 50 - (await rectOf(page, ".fl-editor")).y]);
        assert.equal(mouseHit, false, `${size}: the default (mouse) hit rule still ignores hollow interiors`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("23: resize handles have a 44 px touch target", { timeout: 60_000 }, async () => {
    for (const size of [PHONES[0], PHONES[3], TABLETS[0]]) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const corner = await page.evaluate(([w, h]) => {
          const e = window.fieldline.editor;
          const c = e.screenToWorld({ x: w / 2, y: h * 0.4 });
          const r = e.createElement("rect", { x: c.x - 80 / e.camera.zoom, y: c.y - 60 / e.camera.zoom, w: 160 / e.camera.zoom, h: 120 / e.camera.zoom });
          e.setSelection([r.value.id]);
          const root = e.root.getBoundingClientRect();
          const p = e.worldToScreen({ x: r.value.x + r.value.w, y: r.value.y + r.value.h });
          return { x: p.x + root.left, y: p.y + root.top, id: r.value.id, w: r.value.w };
        }, size);
        await touchDrag(cdp, { x: corner.x + 14, y: corner.y + 14 }, { x: corner.x + 74, y: corner.y + 54 });
        const w = await page.evaluate((id) => window.fieldline.editor.store.get(id).w, corner.id);
        assert.ok(w > corner.w + 20, `${size}: a drag starting 20 px off the corner resizes (${corner.w} to ${w})`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });
});

describe("mobile audit: panels, dialogs and layout", { skip }, () => {
  it("9: Properties, Outline and Components open as bottom sheets above the tray and keep the selection visible", { timeout: 180_000 }, async () => {
    for (const size of TOUCH_LAYOUTS) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const [w, h] = size;
        await page.evaluate(([x, y]) => {
          const e = window.fieldline.editor;
          const world = e.screenToWorld({ x, y });
          const r = e.createElement("rect", { x: world.x - 50, y: world.y - 30, w: 100, h: 60 });
          e.setSelection([r.value.id]);
        }, [w / 2, h * 0.62]);
        for (const panel of ["Properties", "Outline", "Components"]) {
          const br = await page.evaluate((l) => {
            const b = document.querySelector(`.tray [aria-label="${l}"]`);
            b.scrollIntoView({ inline: "nearest" });
            const q = b.getBoundingClientRect();
            return { x: q.x, y: q.y, width: q.width, height: q.height };
          }, panel);
          await tap(cdp, center(br).x, center(br).y);
          const cls = { Properties: "inspector", Outline: "outline", Components: "components" }[panel];
          await page.waitForSelector(`.panel.${cls}:not([hidden])`);
          await page.waitForTimeout(400);
          const r = await page.evaluate((c) => {
            const sheet = document.querySelector(`.panel.${c}`).getBoundingClientRect();
            const tray = document.querySelector(".tray").getBoundingClientRect();
            const doc = document.querySelector(".docbar").getBoundingClientRect();
            const e = window.fieldline.editor;
            const b = e.selectionBounds();
            const root = e.root.getBoundingClientRect();
            const a = e.worldToScreen({ x: b.minX, y: b.minY });
            const z = e.worldToScreen({ x: b.maxX, y: b.maxY });
            const others = [...document.querySelectorAll(".panel:not([hidden])")].length;
            return { sheet: { top: sheet.top, bottom: sheet.bottom, left: sheet.left, right: sheet.right, height: sheet.height }, trayTop: tray.top, docBottom: doc.bottom, sel: { top: a.y + root.top, bottom: z.y + root.top, left: a.x + root.left, right: z.x + root.left }, others };
          }, cls);
          assert.ok(r.sheet.bottom <= r.trayTop + 0.5, `${size}: ${panel} leaves the tray uncovered (${r.sheet.bottom} > ${r.trayTop})`);
          assert.ok(r.sheet.top >= r.docBottom, `${size}: ${panel} stays below the top bar`);
          assert.ok(r.sel.top >= r.docBottom - 0.5 && r.sel.bottom <= r.sheet.top + 0.5 || r.sel.right <= r.sheet.left + 0.5 || r.sel.left >= r.sheet.right - 0.5, `${size}: the selection stays visible beside ${panel} ${JSON.stringify(r)}`);
          assert.equal(r.others, 1, `${size}: one sheet at a time`);
          if (size[0] === 390 && panel === "Properties") await page.screenshot({ path: evidencePath("mobile-properties-390x844.png") });
          if (size[0] === 844 && panel === "Properties") await page.screenshot({ path: evidencePath("mobile-properties-844x390.png") });
        }
        const close = await rectOf(page, '.panel.components:not([hidden]) .panel-head button[aria-label^="Close"]');
        await tap(cdp, center(close).x, center(close).y);
        assert.equal(await page.$(".panel:not([hidden])"), null, `${size}: the sheet closes`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("10 and 24: phone landscape gets a compact layout; tablets and landscape open without the Properties panel and minimap", { timeout: 120_000 }, async () => {
    for (const size of [...LANDSCAPE, ...TABLETS]) {
      const { context, page, errors } = await openPhone(size);
      try {
        const s = await page.evaluate(() => ({
          inspector: !document.querySelector(".panel.inspector").hidden,
          minimap: getComputedStyle(document.querySelector(".minimap")).display !== "none" && !document.querySelector(".minimap").hidden,
          rail: getComputedStyle(document.querySelector(".rail")).display,
          tray: getComputedStyle(document.querySelector(".tray")).display,
          pressed: document.querySelector('.actionbar [aria-label="Properties"]')?.getAttribute("aria-pressed") ?? null,
        }));
        assert.equal(s.inspector, false, `${size}: Properties starts closed`);
        assert.equal(s.minimap, false, `${size}: minimap starts hidden`);
        if (s.pressed !== null) assert.equal(s.pressed, "false", `${size}: the Properties button shows it is closed`);
        if (size[1] < 500) {
          assert.equal(s.rail, "none", `${size}: no squashed rail`);
          const tray = await page.evaluate(() => {
            const t = document.querySelector(".tray .tray-scroll") ?? document.querySelector(".tray");
            return { sw: t.scrollWidth, cw: t.clientWidth };
          });
          assert.ok(tray.sw <= tray.cw + 1, `${size}: every tool fits in the landscape tray (${tray.sw} > ${tray.cw})`);
          const canvas = await page.evaluate(() => {
            const top = document.querySelector(".docbar").getBoundingClientRect().bottom;
            const bottom = Math.min(...[...document.querySelectorAll(".tray, .navbar, .actionbar")].map((e) => e.getBoundingClientRect()).filter((r) => r.top > innerHeight / 2).map((r) => r.top));
            return bottom - top;
          });
          assert.ok(canvas >= 230, `${size}: at least 230 px of free canvas height (${canvas})`);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("15: export dialog formats and scales fit and can be tapped at every size", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, errors } = await openPhone(size);
      try {
        await page.evaluate(() => { window.fieldline.editor.dispatch("insert.service"); });
        await page.evaluate(() => { window.fieldline.editor.dispatch("app.export"); });
        await page.waitForSelector("dialog[open] .seg");
        const problems = await page.evaluate(() => {
          const d = document.querySelector("dialog[open]").getBoundingClientRect();
          const out = [];
          for (const b of document.querySelectorAll("dialog[open] .seg button")) {
            const r = b.getBoundingClientRect();
            const t = b.textContent.trim();
            if (r.left < d.left - 0.5 || r.right > d.right + 0.5) out.push(`${t} outside the dialog`);
            if (r.height < 43.5 || r.width < 43.5) out.push(`${t} is ${Math.round(r.width)}x${Math.round(r.height)}`);
            if (b.scrollWidth > b.clientWidth + 1) out.push(`${t} text overflows`);
            const lh = parseFloat(getComputedStyle(b).lineHeight) || 20;
            const range = document.createRange();
            range.selectNodeContents(b);
            if (range.getBoundingClientRect().height > lh * 1.5) out.push(`${t} wraps`);
            if (!b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) out.push(`${t} covered`);
          }
          for (const c of document.querySelectorAll("dialog[open] .check")) {
            if (c.getBoundingClientRect().height < 43.5) out.push(`checkbox row ${c.textContent.trim()} too short`);
          }
          return out;
        });
        assert.deepEqual(problems, [], `${size}: ${problems.join("; ")}`);
        if (size[0] === 320) await page.screenshot({ path: evidencePath("mobile-export-320x568.png") });
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("16: every text input is at least 16 px on touch screens", { timeout: 120_000 }, async () => {
    for (const size of [PHONES[0], PHONES[3], LANDSCAPE[0], TABLETS[0]]) {
      const { context, page, errors } = await openPhone(size);
      try {
        const small = [];
        const collect = async (where) => {
          const found = await page.evaluate(() =>
            [...document.querySelectorAll("input, select, textarea")]
              .filter((i) => !["checkbox", "radio", "color", "range", "file", "hidden"].includes(i.type) && i.getBoundingClientRect().width > 0)
              .map((i) => ({ name: i.getAttribute("aria-label") || i.name || i.className || i.type, size: parseFloat(getComputedStyle(i).fontSize) }))
              .filter((i) => i.size < 16),
          );
          for (const f of found) small.push(`${where}: ${f.name} ${f.size}px`);
        };
        await collect("editor");
        await page.evaluate(() => { window.fieldline.editor.dispatch("insert.service"); });
        await page.evaluate(() => { window.fieldline.editor.dispatch("view.toggle-inspector"); });
        await page.waitForTimeout(200);
        await collect("properties");
        await page.evaluate(() => { window.fieldline.editor.dispatch("view.toggle-inspector"); });
        for (const cmd of ["app.export", "app.checkpoint", "app.palette"]) {
          await page.evaluate((c) => {
            window.fieldline.editor.dispatch(c);
          }, cmd);
          await page.waitForSelector("dialog[open]");
          await page.waitForTimeout(150);
          await collect(cmd);
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => !document.querySelector("dialog[open]"));
        }
        await page.evaluate(() => {
          const e = window.fieldline.editor;
          const id = e.selection[0];
          e.editText(id);
        });
        await page.waitForTimeout(150);
        await collect("text editor");
        await page.keyboard.press("Escape");
        for (const hash of ["#/library", "#/signin", "#/signup", "#/recover"]) {
          await page.evaluate((hh) => (location.hash = hh), hash);
          await page.waitForTimeout(600);
          await collect(hash);
        }
        assert.deepEqual(small, [], `${size}: ${small.join("; ")}`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("17: toasts appear above the tool tray and the bottom bars", { timeout: 60_000 }, async () => {
    for (const size of TOUCH_LAYOUTS) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const r = await rectOf(page, ".save-state");
        await tap(cdp, center(r).x, center(r).y);
        await page.waitForSelector(".toast");
        const overlap = await page.evaluate(() => {
          const t = document.querySelector(".toast").getBoundingClientRect();
          return [...document.querySelectorAll(".tray, .navbar, .actionbar, .docbar")]
            .filter((b) => b.getBoundingClientRect().width > 0)
            .filter((b) => {
              const q = b.getBoundingClientRect();
              return Math.min(q.right, t.right) > Math.max(q.left, t.left) && Math.min(q.bottom, t.bottom) > Math.max(q.top, t.top);
            })
            .map((b) => b.className);
        });
        assert.deepEqual(overlap, [], `${size}: toast covers nothing`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("18 and 31: panel, dialog, library and account controls are at least 44 px", { timeout: 120_000 }, async () => {
    for (const size of [PHONES[0], PHONES[3], TABLETS[0]]) {
      const { context, page, errors } = await openPhone(size);
      try {
        const small = [];
        const measure = async (where, selector) => {
          const found = await page.evaluate((s) =>
            [...document.querySelectorAll(s)]
              .filter((el) => el.getBoundingClientRect().width > 0)
              .map((el) => {
                const r = el.getBoundingClientRect();
                return { name: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 30) || el.className, w: r.width, h: r.height };
              })
              .filter((x) => x.w < 43.5 || x.h < 43.5),
          selector);
          for (const f of found) small.push(`${where}: ${f.name} ${Math.round(f.w)}x${Math.round(f.h)}`);
        };
        await page.evaluate(() => {
          const e = window.fieldline.editor;
          e.dispatch("insert.service");
          e.dispatch("view.toggle-inspector");
        });
        await page.waitForTimeout(250);
        await measure("properties", ".panel.inspector .swatch, .panel.inspector .panel-head .btn, .panel.inspector .seg button");
        await page.evaluate(() => { window.fieldline.editor.dispatch("view.toggle-outline"); });
        await page.waitForSelector(".panel.outline:not([hidden]) .outline-item");
        await measure("outline", ".panel.outline .outline-item, .panel.outline .ol-actions .btn, .panel.outline .panel-head .btn");
        await page.evaluate(() => { window.fieldline.editor.dispatch("view.toggle-outline"); });
        await measure("editor", ".save-state");
        await page.evaluate(() => { window.fieldline.editor.dispatch("app.settings"); });
        await page.waitForSelector("dialog[open]");
        await measure("settings", "dialog[open] .check, dialog[open] .seg button, dialog[open] .dialog-head .btn");
        await page.keyboard.press("Escape");
        await page.evaluate(() => (location.hash = "#/library"));
        await page.waitForSelector(".board-card");
        await measure("library", ".tabs button, .board-more, .library-tools .btn, .library-tools input, .library-tools select");
        await page.evaluate(() => (location.hash = "#/signin"));
        await page.waitForSelector(".auth-form");
        await measure("sign in", ".auth-card a, .auth-card .btn, .auth-card .input");
        assert.deepEqual(small, [], `${size}: ${small.join("; ")}`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("21 and 22: presentation follows swipes; the command palette closes by button and hides key hints on touch", { timeout: 120_000 }, async () => {
    for (const size of [PHONES[0], PHONES[3], LANDSCAPE[0], TABLETS[0]]) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const [w, h] = size;
        await page.evaluate(() => {
          const e = window.fieldline.editor;
          e.createElement("frame", { x: 0, y: 0, w: 400, h: 300 });
          e.createElement("frame", { x: 600, y: 0, w: 400, h: 300 });
          e.setSelection([]);
        });
        await page.evaluate(() => { window.fieldline.editor.dispatch("app.present"); });
        await page.waitForSelector(".present-bar");
        assert.equal((await page.textContent(".present-bar .label")).trim(), "1 / 2");
        await touchDrag(cdp, { x: w * 0.8, y: h / 2 }, { x: w * 0.2, y: h / 2 }, 8);
        assert.equal((await page.textContent(".present-bar .label")).trim(), "2 / 2", `${size}: swipe left goes to the next slide`);
        await touchDrag(cdp, { x: w * 0.2, y: h / 2 }, { x: w * 0.8, y: h / 2 }, 8);
        assert.equal((await page.textContent(".present-bar .label")).trim(), "1 / 2", `${size}: swipe right goes back`);
        const exit = await page.evaluate(() => [...document.querySelectorAll(".present-bar button")].map((b) => b.getBoundingClientRect()).every((r) => r.height >= 43.5 && r.width >= 43.5));
        assert.ok(exit, `${size}: presentation buttons are 44 px`);
        await page.keyboard.press("Escape");

        await page.evaluate(() => { window.fieldline.editor.dispatch("app.palette"); });
        await page.waitForSelector(".palette[open] .palette-item");
        const pal = await page.evaluate(() => ({
          kbd: [...document.querySelectorAll(".palette kbd")].filter((k) => k.getBoundingClientRect().width > 0).length,
          rowH: Math.min(...[...document.querySelectorAll(".palette-item")].map((r) => r.getBoundingClientRect().height)),
          close: Boolean(document.querySelector('.palette [aria-label="Close"]')),
        }));
        assert.equal(pal.kbd, 0, `${size}: no keyboard hints on touch`);
        assert.ok(pal.rowH >= 43.5, `${size}: palette rows are 44 px (${pal.rowH})`);
        assert.ok(pal.close, `${size}: palette has a close button`);
        const cr = await rectOf(page, '.palette [aria-label="Close"]');
        assert.ok(cr.width >= 43.5 && cr.height >= 43.5, `${size}: palette close button is 44 px`);
        await tap(cdp, center(cr).x, center(cr).y);
        assert.equal(await page.$(".palette[open]"), null, `${size}: palette closes`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });
});

describe("mobile keyboard and safe areas", { skip }, () => {
  // Headless Chromium has no on-screen keyboard, so the visual viewport is replaced with a stub
  // that the test shrinks the way a phone keyboard does.
  const fakeViewport = () => {
    const target = new EventTarget();
    const state = { height: innerHeight, offsetTop: 0 };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: Object.defineProperties(target, {
        width: { get: () => innerWidth },
        height: { get: () => state.height },
        offsetTop: { get: () => state.offsetTop },
        offsetLeft: { value: 0 },
        pageTop: { get: () => state.offsetTop },
        scale: { value: 1 },
      }),
    });
    window.__keyboard = (px) => {
      state.height = innerHeight - px;
      target.dispatchEvent(new Event("resize"));
    };
  };

  it("keeps the canvas text editor, dialogs with inputs and account forms above the keyboard", { timeout: 120_000 }, async () => {
    for (const size of [PHONES[0], PHONES[3], LANDSCAPE[0], TABLETS[0]]) {
      const { context, page, errors } = await openPhone(size, { init: fakeViewport });
      try {
        const [w, h] = size;
        const kb = Math.round(h * (h > 500 ? 0.42 : 0.55));
        await page.evaluate(([x, y]) => {
          const e = window.fieldline.editor;
          const world = e.screenToWorld({ x, y });
          const r = e.createElement("rect", { x: world.x - 60, y: world.y - 30, w: 120, h: 60, text: "Label" });
          e.editText(r.value.id);
        }, [w / 2, h * 0.75]);
        await page.waitForSelector(".fl-text-editor");
        await page.evaluate((px) => window.__keyboard(px), kb);
        await page.waitForTimeout(500);
        const ta = await rectOf(page, ".fl-text-editor");
        assert.ok(ta.y + ta.height <= h - kb + 0.5, `${size}: text editor bottom ${Math.round(ta.y + ta.height)} is above the keyboard at ${h - kb}`);
        assert.ok(ta.y >= 0, `${size}: text editor is on screen`);
        const bars = await page.evaluate(() => [".tray", ".navbar", ".actionbar"].map((s) => document.querySelector(s)).filter((el) => el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== "hidden").map((el) => el.getBoundingClientRect().bottom));
        for (const b of bars) assert.ok(b <= h - kb + 0.5, `${size}: bottom bars sit above the keyboard (${b})`);
        await page.keyboard.press("Escape");
        await page.evaluate(() => window.__keyboard(0));

        await page.evaluate(() => { window.fieldline.editor.dispatch("app.checkpoint"); });
        await page.waitForSelector("dialog[open] input");
        await page.evaluate((px) => window.__keyboard(px), kb);
        await page.waitForTimeout(300);
        const d = await rectOf(page, "dialog[open]");
        const input = await rectOf(page, "dialog[open] input");
        assert.ok(d.y >= 0 && input.y + input.height <= h - kb + 0.5, `${size}: the dialog input stays above the keyboard`);
        await page.keyboard.press("Escape");
        await page.evaluate(() => window.__keyboard(0));

        await page.evaluate(() => (location.hash = "#/signup"));
        await page.waitForSelector(".auth-form input");
        await page.evaluate(() => {
          const inputs = document.querySelectorAll(".auth-form input");
          inputs[inputs.length - 1].focus();
        });
        await page.evaluate((px) => window.__keyboard(px), kb);
        await page.waitForTimeout(500);
        const focused = await page.evaluate(() => {
          const r = document.activeElement.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom };
        });
        assert.ok(focused.top >= 0 && focused.bottom <= h - kb + 0.5, `${size}: the focused account field is above the keyboard ${JSON.stringify(focused)}`);
        if (size[0] === 390) await page.screenshot({ path: evidencePath("mobile-keyboard-signup-390x844.png") });
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("insets every fixed bar by the safe areas", { timeout: 60_000 }, async () => {
    for (const size of [PHONES[3], LANDSCAPE[0], TABLETS[1]]) {
      const { context, page, errors } = await openPhone(size);
      try {
        await page.addStyleTag({ content: ":root { --safe-top: 40px; --safe-bottom: 30px; --safe-left: 36px; --safe-right: 36px; }" });
        await page.waitForTimeout(200);
        const bad = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll(".docbar, .actionbar, .navbar, .tray, .rail, .minimap")) {
            const r = el.getBoundingClientRect();
            if (!r.width || getComputedStyle(el).display === "none" || el.hidden) continue;
            const n = el.className;
            if (r.top < 40) out.push(`${n} top ${r.top}`);
            if (r.left < 36) out.push(`${n} left ${r.left}`);
            if (innerWidth - r.right < 36) out.push(`${n} right ${innerWidth - r.right}`);
            if (innerHeight - r.bottom < 30) out.push(`${n} bottom ${innerHeight - r.bottom}`);
          }
          return out;
        });
        assert.deepEqual(bad, [], `${size}: ${bad.join("; ")}`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("13: the fit area is the canvas the visible chrome leaves, at every layout", { timeout: 120_000 }, async () => {
    for (const size of ALL) {
      const { context, page, errors } = await openPhone(size);
      try {
        const m = await page.evaluate(() => {
          const visible = [...document.querySelectorAll(".docbar, .actionbar, .rail, .tray, .navbar")]
            .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
            .map((el) => ({ name: el.className, r: el.getBoundingClientRect().toJSON() }));
          return { fit: window.fieldline.editor.visibleRect(), bars: visible, w: innerWidth, h: innerHeight };
        });
        const { fit, bars, w, h } = m;
        for (const { name, r } of bars) {
          const overlaps = r.left < fit.x + fit.w && r.right > fit.x && r.top < fit.y + fit.h && r.bottom > fit.y;
          assert.equal(overlaps, false, `${size}: the fit area ${JSON.stringify(fit)} stays clear of ${name} ${JSON.stringify(r)}`);
        }
        const reach = (side) => Math.max(0, ...bars.map(({ r }) => ({ top: r.bottom, left: r.right, right: w - r.left, bottom: h - r.top })[side]).filter((d, i) => {
          const r = bars[i].r;
          const horizontal = r.width >= r.height;
          return side === "top" ? horizontal && r.top < h / 2 : side === "bottom" ? horizontal && r.top >= h / 2 : side === "left" ? !horizontal && r.left < w / 2 : !horizontal && r.left >= w / 2;
        }));
        const gaps = { top: fit.y - reach("top"), left: fit.x - reach("left"), right: w - fit.x - fit.w - reach("right"), bottom: h - fit.y - fit.h - reach("bottom") };
        for (const [side, gap] of Object.entries(gaps)) assert.ok(gap >= 0 && gap <= 12, `${size}: the fit area starts next to the ${side} chrome, not ${gap.toFixed(1)} px away ${JSON.stringify(m)}`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });

  it("13: phone landscape opens a template centred in the space between the bars", { timeout: 60_000 }, async () => {
    const { context, page, errors } = await openPhone(LANDSCAPE[0], { hash: "#/new/sequence" });
    try {
      await page.waitForFunction(() => location.hash.startsWith("#/b/") && window.fieldline?.editor?.store.elements.size > 0);
      await page.waitForTimeout(300);
      const m = await page.evaluate(() => {
        const ed = window.fieldline.editor;
        const b = ed.contentBounds();
        const c = ed.worldToScreen({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
        const top = document.querySelector(".docbar").getBoundingClientRect().bottom;
        const bottom = document.querySelector(".tray").getBoundingClientRect().top;
        const right = document.querySelector(".navbar").getBoundingClientRect().left;
        return { c, free: { x: right / 2, y: (top + bottom) / 2 } };
      });
      await page.screenshot({ path: evidencePath("mobile-landscape-template-fit-844x390.png") });
      assert.ok(Math.abs(m.c.x - m.free.x) <= 8, `the diagram middle sits mid-way between the left edge and the zoom bar ${JSON.stringify(m)}`);
      assert.ok(Math.abs(m.c.y - m.free.y) <= 8, `the diagram middle sits mid-way between the top bar and the tray ${JSON.stringify(m)}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it("the first tap on a tool after a quick pen stroke switches the tool, and a second tap on the active Draw opens the pen choices", { timeout: 90_000 }, async () => {
    for (const size of [[390, 844], [320, 568]]) {
      const { context, page, cdp, errors } = await openPhone(size);
      try {
        const box = async (label) => {
          const b = page.locator(`.tray button[aria-label="${label}"]`).first();
          await b.scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          return center(await b.boundingBox());
        };
        const tool = () => page.evaluate(() => window.fieldline.editor.toolId);
        const draw = await box("Draw");
        await tap(cdp, draw.x, draw.y);
        assert.equal(await tool(), "pen", `${size}: first tap on Draw picks the pen`);
        assert.equal(await page.locator(".flyout").count(), 0);
        await touchDrag(cdp, { x: 80, y: 300 }, { x: 300, y: 360 }, 3);
        const eraser = await box("Eraser");
        await tap(cdp, eraser.x, eraser.y);
        assert.equal(await tool(), "eraser", `${size}: one tap on Eraser right after a quick stroke selects it`);
        const drawAgain = await box("Draw");
        await tap(cdp, drawAgain.x, drawAgain.y);
        assert.equal(await tool(), "pen", `${size}: one tap on Draw returns to the pen`);
        await tap(cdp, drawAgain.x, drawAgain.y);
        assert.equal(await page.locator(".flyout").count(), 1, `${size}: a tap on the active Draw opens the pen choices`);
        const hl = center(await page.locator('.flyout button[aria-label="Highlighter"]').boundingBox());
        await tap(cdp, hl.x, hl.y);
        assert.equal(await tool(), "highlighter", `${size}: choosing Highlighter works`);
        assert.equal(await page.locator(".flyout").count(), 0, `${size}: the choices close after picking`);
        const shapes = await box("Shapes");
        await tap(cdp, shapes.x, shapes.y);
        await tap(cdp, shapes.x, shapes.y);
        assert.equal(await page.locator('.flyout[data-group="shapes"]').count(), 1, `${size}: a tap on the active Shapes opens the shape choices`);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
  });
});

