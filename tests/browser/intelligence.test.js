import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BASE, evidencePath, launch, startServer } from "./harness.js";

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

/** Opens a new board built from a built-in template and waits until it is the current board. */
async function openTemplate(page, id) {
  await open(page);
  await ed(page, async (templateId) => {
    const { TEMPLATES } = await import("./src/app/templates.js");
    const t = TEMPLATES.find((x) => x.id === templateId);
    await window.fieldline.createBoard({ doc: t.build(window.fieldline), title: t.title });
  }, id);
  await page.waitForFunction((title) => window.fieldline.editor?.store.meta.title === title && window.fieldline.saveQueue?.state === "saved", id === "architecture" ? "Web service architecture" : undefined);
}

const idByText = (page, text) => ed(page, (t) => [...window.fieldline.editor.store.elements.values()].find((e) => e.text === t || e.name === t)?.id, text);
const selection = (page) => ed(page, () => window.fieldline.editor.getSelection().slice().sort());

async function runCommand(page, query) {
  await page.focus(".fl-editor");
  await page.keyboard.press("Control+k");
  await page.waitForSelector(".palette[open]");
  await page.keyboard.type(query);
  await page.waitForFunction((q) => document.querySelector(".palette-item")?.textContent.toLowerCase().includes(q.toLowerCase()), query);
  await page.keyboard.press("Enter");
}

describe("impact analysis", () => {
  it("lists downstream and upstream by depth, selects items and selects all downstream", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await openTemplate(page, "architecture");
      const gw = await idByText(page, "API gateway");
      await ed(page, (id) => window.fieldline.editor.setSelection([id]), gw);
      await page.click('.inspector details[data-section="Connections"] button:text-is("Impact")');
      await page.waitForSelector("dialog[open].impact-dialog");
      const view = await page.$eval("dialog[open]", (d) => ({
        title: d.querySelector("h2").textContent,
        down: [...d.querySelectorAll('[data-side="downstream"] [data-depth]')].map((g) => [g.dataset.depth, [...g.querySelectorAll("button .grow")].map((b) => b.textContent).sort()]),
        up: [...d.querySelectorAll('[data-side="upstream"] [data-depth]')].map((g) => [g.dataset.depth, [...g.querySelectorAll("button .grow")].map((b) => b.textContent).sort()]),
        heading: d.querySelector('[data-side="downstream"] h3').textContent,
      }));
      assert.equal(view.title, 'Impact of "API gateway"');
      assert.deepEqual(view.down, [
        ["1", ["Orders service", "Users service"]],
        ["2", ["Primary DB", "Session cache", "order-events"]],
        ["3", ["Email provider"]],
      ]);
      assert.equal(view.heading, "Downstream (6)");
      assert.deepEqual(view.up, [["1", ["Web app", "iOS / Android"]]]);
      await page.screenshot({ path: evidencePath("impact-desktop.png") });

      await page.click('dialog[open] [data-depth="3"] button');
      assert.deepEqual(await selection(page), [await idByText(page, "Email provider")], "clicking an item selects it");
      assert.equal(await page.$("dialog[open]"), null);

      await ed(page, (id) => window.fieldline.editor.setSelection([id]), gw);
      await runCommand(page, "Impact analysis");
      await page.waitForSelector("dialog[open].impact-dialog");
      await page.click('dialog[open] button:text-is("Select all downstream")');
      const sel = await selection(page);
      const expected = await ed(page, async (id) => {
        const e = window.fieldline.editor;
        const { buildGraph, reachable } = await import("./src/engine/graph/analysis.js");
        const r = reachable(buildGraph([...e.store.elements.values()], (t) => e.registry.get(t)), id, "out");
        return [id, ...r.nodes, ...r.edges].sort();
      }, gw);
      assert.deepEqual(sel, expected, "select all downstream takes every downstream node and connector");
      assert.equal(sel.length, 1 + 6 + 7);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("fits a phone screen and is reachable from Graph insights", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
    try {
      await openTemplate(page, "architecture");
      await ed(page, () => window.fieldline.editor.dispatch("graph.inspect"));
      await page.waitForSelector('dialog[open] .lint-checklist');
      await page.click('dialog[open] button:has-text("Orders service")');
      await page.waitForSelector("dialog[open].impact-dialog");
      const fit = await page.$eval("dialog[open]", (d) => ({ over: d.scrollWidth - d.clientWidth, right: d.getBoundingClientRect().right, body: d.querySelector(".dialog-body").scrollWidth - d.querySelector(".dialog-body").clientWidth }));
      assert.ok(fit.over <= 0 && fit.body <= 0 && fit.right <= 390, `no horizontal overflow at 390 px (${JSON.stringify(fit)})`);
      await page.screenshot({ path: evidencePath("impact-phone.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("architecture lint", () => {
  it("shows the rules as a checklist in Graph insights and selects what a finding is about", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await open(page);
      const ids = await ed(page, () => {
        const e = window.fieldline.editor;
        const make = (type, x, text, kind = "") => e.createElement(type, { x, y: 0, text, meta: { kind } }).value.id;
        const link = (a, b) => e.transaction("Link", (tx) => tx.create({ ...e.createConnectorProps(a, b), id: tx.newId() })).value;
        const users = make("service", 0, "Users service");
        const orders = make("service", 300, "Orders service");
        const db = make("database", 600, "Users DB", "database owned by Users service");
        const lonely = make("cache", 900, "Cache");
        const dup = make("cache", 1200, "cache");
        link(users, db);
        const bad = link(orders, db);
        link(db, orders);
        const loose = e.transaction("Loose", (tx) => tx.create({ ...e.createConnectorProps(users, users), id: tx.newId(), data: { ...e.createConnectorProps(users, users).data, end: { x: 50, y: 400, targetId: null, anchor: null } } })).value;
        return { users, orders, db, lonely, dup, bad: bad.id, loose: loose.id };
      });
      await ed(page, () => window.fieldline.editor.dispatch("graph.inspect"));
      await page.waitForSelector("dialog[open] .lint-checklist");
      const rules = await page.$$eval("dialog[open] .lint-checklist > li", (els) => els.map((li) => [li.dataset.rule, li.dataset.state, li.querySelectorAll("button").length]));
      assert.deepEqual(rules, [
        ["unconnected", "fail", 2],
        ["cycles", "fail", 1],
        ["free-ends", "fail", 1],
        ["foreign-database", "fail", 2],
        ["duplicate-names", "fail", 1],
      ]);
      await page.screenshot({ path: evidencePath("lint-checklist.png") });
      await page.click('dialog[open] [data-rule="foreign-database"] button >> nth=0');
      assert.deepEqual(await selection(page), [ids.orders, ids.db, ids.bad].sort(), "the finding selects the service, the database and the connector");
      assert.equal(await page.$("dialog[open]"), null);

      await runCommand(page, "Check architecture");
      await page.waitForSelector("dialog[open] .lint-checklist");
      await page.click('dialog[open] [data-rule="free-ends"] button');
      assert.deepEqual(await selection(page), [ids.loose]);
      await ed(page, (x) => {
        const e = window.fieldline.editor;
        e.transaction("Clean", (tx) => {
          for (const c of [...e.store.elements.values()]) if (c.type === "connector" && (c.data.start.targetId === x.orders || c.data.end.targetId === x.orders)) tx.remove(c.id);
          for (const id of [x.lonely, x.dup, x.loose, x.orders]) tx.remove(id);
        });
      }, ids);
      await runCommand(page, "Check architecture");
      await page.waitForSelector("dialog[open] .lint-checklist");
      const after = await page.$$eval("dialog[open] .lint-checklist > li", (els) => els.map((li) => li.dataset.state));
      assert.deepEqual(after, ["pass", "pass", "pass", "pass", "pass"]);
      assert.match(await page.textContent("dialog[open]"), /All checks pass/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("architecture as code", () => {
  it("exports from the export dialog and imports text as a new laid-out board", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await openTemplate(page, "architecture");
      const before = await ed(page, () => window.fieldline.board.id);
      await ed(page, () => window.fieldline.editor.dispatch("app.export"));
      await page.click('dialog[open] [role="radio"]:text-is("Architecture")');
      await page.waitForFunction(() => /Positions and styles/.test(document.querySelector("dialog[open]")?.textContent ?? ""));
      const download = page.waitForEvent("download");
      await page.click('dialog[open] button:has-text("Download")');
      const file = await download;
      assert.equal(file.suggestedFilename(), "Web service architecture.arch.txt");
      const text = await (await import("node:fs/promises")).readFile(await file.path(), "utf8");
      assert.match(text, /^fieldline-architecture 1\ntitle "Web service architecture"\n/);
      await page.keyboard.press("Escape");

      await runCommand(page, "Import architecture text");
      await page.waitForSelector('dialog[open] textarea[aria-label="Architecture text"]');
      await page.fill("dialog[open] textarea", "fieldline-architecture 1\nservice a \"A\"\na -> missing");
      await page.click('dialog[open] button:has-text("Create board")');
      await page.waitForFunction(() => document.querySelector('dialog[open] [role="alert"]')?.textContent.length > 0);
      assert.equal(await page.textContent('dialog[open] [role="alert"]'), 'Line 3: "missing" is not declared as a node');
      assert.equal(await ed(page, () => window.fieldline.board.id), before, "an invalid text creates nothing");

      await page.fill("dialog[open] textarea", text);
      await page.click('dialog[open] button:has-text("Create board")');
      await page.waitForFunction((id) => window.fieldline.board?.id !== id && window.fieldline.editor?.store.elements.size > 0 && window.fieldline.saveQueue?.state === "saved", before);
      const imported = await ed(page, async () => {
        const e = window.fieldline.editor;
        const { architectureFromDocument, serializeArchitecture } = await import("./src/formats/architecture.js");
        const els = [...e.store.elements.values()];
        return {
          title: e.store.meta.title,
          text: serializeArchitecture(architectureFromDocument(e.getSnapshot(), e.registry).model),
          nodes: els.filter((x) => x.type !== "connector").length,
          edges: els.filter((x) => x.type === "connector").length,
          overlapping: (await import("./src/engine/graph/layout.js")).overlaps(els.filter((x) => x.type !== "connector" && x.type !== "boundary"), new Map(els.map((x) => [x.id, x]))).length,
        };
      });
      assert.equal(imported.title, "Web service architecture");
      assert.equal(imported.text, text, "the imported board exports the same text");
      assert.deepEqual([imported.nodes, imported.edges], [10, 9]);
      assert.equal(imported.overlapping, 0, "the layered layout places nodes without overlaps");
      await page.screenshot({ path: evidencePath("architecture-import.png") });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});

describe("diagram diff", () => {
  it("compares with a checkpoint, lists each kind of change and highlights it without editing", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await openTemplate(page, "architecture");
      await ed(page, async () => {
        const app = window.fieldline;
        await app.saveQueue.flush();
        await app.repo.addRevision(app.board.id, app.editor.getSnapshot(), { name: "Baseline", auto: false });
      });
      const ids = await ed(page, async () => {
        const e = window.fieldline.editor;
        const find = (t) => [...e.store.elements.values()].find((x) => x.text === t);
        const { moveElements } = await import("./src/engine/state/operations.js");
        const gw = find("API gateway");
        const db = find("Primary DB");
        const cache = find("Session cache");
        const mail = find("Email provider");
        const sql = find("SQL");
        e.transaction("Move", (tx) => moveElements(tx, [gw.id], 0, 60));
        e.transaction("Style", (tx) => tx.update(db.id, { style: { fill: "#ffc9c9" } }));
        e.transaction("Rename", (tx) => tx.update(cache.id, { text: "Redis sessions" }));
        e.transaction("Reconnect", (tx) => tx.update(sql.id, { data: { ...sql.data, end: { x: 0, y: 0, targetId: cache.id, anchor: null } } }));
        const added = e.createElement("queue", { x: 1200, y: 100, text: "Audit log" }).value;
        e.transaction("Delete", (tx) => {
          for (const c of [...e.store.elements.values()]) if (c.type === "connector" && (c.data.end.targetId === mail.id || c.data.start.targetId === mail.id)) tx.remove(c.id);
          tx.remove(mail.id);
        });
        return { gw: gw.id, db: db.id, cache: cache.id, sql: sql.id, added: added.id };
      });
      await runCommand(page, "Version history");
      await page.waitForSelector('dialog[open] button:text-is("Compare")');
      await page.click('dialog[open] button:text-is("Compare")');
      await page.waitForSelector("dialog[open].diff-dialog");
      const sections = await page.$$eval("dialog[open] section[data-kind]", (els) => els.map((s) => [s.dataset.kind, s.querySelectorAll("li").length]));
      assert.deepEqual(sections, [
        ["added", 1],
        ["removed", 2],
        ["moved", 1],
        ["restyled", 1],
        ["relabelled", 1],
        ["reconnected", 1],
      ]);
      assert.match(await page.textContent("dialog[open] h2"), /Changes since "Baseline"/);
      await page.screenshot({ path: evidencePath("diff-summary.png") });

      const revision = await ed(page, () => window.fieldline.editor.store.revision ?? window.fieldline.editor.getSnapshot().elements.length);
      const overlayInk = () =>
        ed(page, () => {
          const c = document.querySelector(".fl-canvas-overlay");
          const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
          return n;
        });
      await ed(page, () => window.fieldline.editor.setSelection([]));
      const inkBefore = await overlayInk();
      await page.click('dialog[open] button:has-text("Show on canvas")');
      await page.waitForSelector(".diff-legend");
      await page.waitForTimeout(100);
      const inkAfter = await overlayInk();
      assert.ok(inkAfter > inkBefore + 500, `the overlay draws the changes (${inkBefore} to ${inkAfter} painted pixels)`);
      assert.match(await page.textContent(".diff-legend"), /7 changes since "Baseline"/);
      assert.equal(await ed(page, () => window.fieldline.editor.store.revision ?? window.fieldline.editor.getSnapshot().elements.length), revision, "highlighting does not change the document");
      assert.equal(await ed(page, () => window.fieldline.editor.canUndo() && window.fieldline.editor.history.undoStack.at(-1).label), "Delete", "and adds nothing to undo");
      await page.screenshot({ path: evidencePath("diff-canvas.png") });

      await ed(page, () => window.fieldline.editor.setCamera({ ...window.fieldline.editor.getCamera(), x: window.fieldline.editor.getCamera().x + 40 }));
      await page.waitForTimeout(50);
      assert.ok((await overlayInk()) > inkBefore + 500, "the highlight stays while panning");
      await runCommand(page, "Clear change highlights");
      await page.waitForFunction(() => !document.querySelector(".diff-legend"));
      await page.waitForTimeout(50);
      assert.ok((await overlayInk()) <= inkBefore + 50, "clearing removes the highlight");

      const chooser = page.waitForEvent("filechooser");
      await runCommand(page, "Compare with a board file");
      const fileText = await ed(page, () => window.fieldline.editor.export("native"));
      await (await chooser).setFiles({ name: "copy.fieldline.json", mimeType: "application/json", buffer: Buffer.from(fileText) });
      await page.waitForSelector("dialog[open].diff-dialog");
      assert.match(await page.textContent("dialog[open]"), /No differences/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
