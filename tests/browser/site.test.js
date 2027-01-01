import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { APP, BASE, BROWSER, ROOT, evidencePath, launch, startServer } from "./harness.js";

let server;
before(async () => {
  server = await startServer();
});
after(() => server?.kill());

const ORIGIN = new URL(BASE).origin;
const templateSlugs = (await readdir(join(ROOT, "site/templates"))).filter((f) => f.endsWith(".html")).map((f) => f.replace(/\.html$/, ""));
const PAGES = ["/", "/features", "/pricing", "/templates", ...templateSlugs.map((s) => `/templates/${s}`), "/security", "/about", "/changelog", "/privacy", "/terms", "/docs", "/docs/file-format", "/docs/embedding", "/docs/architecture"];
const url = (path) => `${ORIGIN}${path}`;

describe("website", () => {
  it("every page loads with one h1, a description, Open Graph tags and no outside requests", { timeout: 120_000 }, async () => {
    assert.ok(templateSlugs.length >= 8, "one page per template");
    const { browser, page, errors, requests } = await launch();
    const apiCalls = [];
    page.on("request", (r) => {
      const { pathname } = new URL(r.url());
      if (pathname === "/api" || pathname.startsWith("/api/")) apiCalls.push(`${r.method()} ${pathname}`);
    });
    try {
      for (const path of PAGES) {
        const loadedBefore = requests.length;
        const res = await page.goto(url(path));
        assert.equal(res.status(), 200, path);
        assert.match(res.headers()["content-type"], /text\/html/, path);
        if (path === "/") await page.locator("#demo.is-ready").waitFor();
        const info = await page.evaluate(() => ({
          h1: document.querySelectorAll("h1").length,
          main: document.querySelectorAll("main").length,
          description: document.querySelector('meta[name="description"]')?.content ?? "",
          og: ["og:title", "og:description", "og:url", "og:image"].map((p) => document.querySelector(`meta[property="${p}"]`)?.content ?? ""),
          canonical: document.querySelector('link[rel="canonical"]')?.href ?? "",
          lang: document.documentElement.lang,
          beta: document.querySelector(".top .brand .beta-tag")?.textContent,
          footBeta: document.querySelector(".foot-beta")?.textContent,
          dashes: /[\u2013\u2014]/.test(document.body.innerText + document.title + (document.querySelector('meta[name="description"]')?.content ?? "")),
          unlabeledImages: [...document.images].filter((img) => !img.hasAttribute("alt")).length,
        }));
        assert.equal(info.h1, 1, `${path}: one h1`);
        assert.equal(info.main, 1, `${path}: one main`);
        assert.ok(info.description.length > 40, `${path}: meta description`);
        assert.ok(info.og.every(Boolean), `${path}: Open Graph tags`);
        assert.equal(info.canonical, `https://fieldline.dawit.lol${path}`);
        assert.equal(info.lang, "en");
        assert.equal(info.beta, "Beta", `${path}: beta tag`);
        assert.equal(info.footBeta, "Fieldline is in beta. Features may change, and boards live in your browser, so keep a backup.");
        assert.equal(info.dashes, false, `${path}: no en or em dashes`);
        assert.equal(info.unlabeledImages, 0, `${path}: every image has alt`);
        assert.ok(requests.slice(loadedBefore).includes(`${ORIGIN}/site/count.js`), `${path}: loads the anonymous count script`);
      }
      for (const r of requests) assert.ok(r.startsWith(ORIGIN) || r.startsWith("data:") || r.startsWith("blob:"), `unexpected request ${r}`);
      assert.deepEqual(apiCalls.filter((call) => call !== "POST /api/count"), [], "the website calls no API but POST /api/count");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("routes: /app/ redirects, unknown pages 404, security headers are sent", async () => {
    const redirect = await fetch(url("/app/"), { redirect: "manual" });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get("location"), "/app");
    assert.equal((await fetch(url("/templates/no-such-template"))).status, 404);
    assert.equal((await fetch(url("/nothing-here"))).status, 404);
    const app = await fetch(url("/app"));
    assert.equal(app.status, 200);
    assert.match(await app.text(), /<script type="module" src="src\/main.js">/);
    const home = await fetch(url("/"));
    for (const res of [app, home]) {
      for (const [name, value] of [
        ["strict-transport-security", /^max-age=63072000; includeSubDomains$/],
        ["content-security-policy", /frame-ancestors 'self'/],
        ["content-security-policy", /connect-src 'self' wss:\/\/realtime\.fieldline\.dawit\.lol;/],
        ["x-content-type-options", /^nosniff$/],
        ["referrer-policy", /^no-referrer$/],
        ["x-frame-options", /^SAMEORIGIN$/],
        ["permissions-policy", /^camera=\(\), microphone=\(\), geolocation=\(\), payment=\(\), usb=\(\), interest-cohort=\(\)$/],
      ]) assert.match(res.headers.get(name) ?? "", value, `${res.url} ${name}`);
    }
  });

  it("every page has its own 1200x630 Open Graph card and Twitter tags", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      const seen = new Set();
      for (const path of PAGES) {
        await page.goto(url(path));
        const meta = await page.evaluate(() => Object.fromEntries(["og:image", "og:image:width", "og:image:height", "og:image:alt", "twitter:card", "twitter:title", "twitter:description", "twitter:image"].map((k) => [k, document.querySelector(`meta[property="${k}"], meta[name="${k}"]`)?.content ?? ""])));
        assert.match(meta["og:image"], /^https:\/\/fieldline\.dawit\.lol\/site\/img\/og\/[a-z0-9-]+\.png$/, path);
        assert.equal(meta["twitter:image"], meta["og:image"]);
        assert.deepEqual([meta["og:image:width"], meta["og:image:height"], meta["twitter:card"]], ["1200", "630", "summary_large_image"]);
        assert.ok(meta["og:image:alt"] && meta["twitter:title"] && meta["twitter:description"], path);
        seen.add(meta["og:image"]);
        const image = await fetch(url(new URL(meta["og:image"]).pathname));
        assert.equal(image.status, 200, meta["og:image"]);
        const bytes = new Uint8Array(await image.arrayBuffer());
        const view = new DataView(bytes.buffer);
        assert.deepEqual([view.getUint32(16), view.getUint32(20)], [1200, 630], `${meta["og:image"]} is 1200x630`);
        assert.ok(bytes.length < 220 * 1024, `${meta["og:image"]} is ${bytes.length} bytes`);
      }
      assert.equal(seen.size, PAGES.length, "one card per page");
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("sitemap lists every public page, each answers 200, and robots.txt keeps crawlers out of /app and /api", async () => {
    const sitemap = await (await fetch(url("/sitemap.xml"))).text();
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual([...locs].sort(), PAGES.map((p) => `https://fieldline.dawit.lol${p}`).sort());
    for (const loc of locs) assert.equal((await fetch(url(new URL(loc).pathname))).status, 200, loc);
    const robots = await (await fetch(url("/robots.txt"))).text();
    assert.match(robots, /^Disallow: \/app$/m);
    assert.match(robots, /^Disallow: \/api\/$/m);
    assert.match(robots, /^Sitemap: https:\/\/fieldline\.dawit\.lol\/sitemap\.xml$/m);
  });

  it("pricing says free with no paid plans, and the terms are marked as a draft", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(url("/pricing"));
      const pricing = await page.locator("main").innerText();
      assert.match(pricing, /Free during the beta/);
      assert.match(pricing, /no paid plans/);
      assert.doesNotMatch(pricing, /[$€£]|per month|\/mo\b|Pro plan|Team plan/);
      await page.goto(url("/terms"));
      const first = await page.locator("main .notice").first().innerText();
      assert.match(first, /^Draft, pending review\./);
      await page.goto(url("/privacy"));
      assert.doesNotMatch(await page.locator("main").innerText(), /email address (is|are) (stored|collected)/i);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("a returning visitor sees Continue to your boards; a new one sees Start drawing", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(url("/"));
      assert.equal(await page.getByRole("link", { name: "Start drawing" }).first().isVisible(), true);
      assert.equal(await page.getByRole("link", { name: "Continue to your boards" }).isVisible(), false);

      await page.goto(`${APP}#/new`);
      await page.waitForFunction(() => location.hash.startsWith("#/b/") && JSON.parse(localStorage.getItem("fieldline:prefs") ?? "{}").lastBoardId);
      await page.goto(url("/"));
      const cont = page.getByRole("link", { name: "Continue to your boards" });
      assert.equal(await cont.isVisible(), true);
      assert.equal(await page.locator(".hero").getByRole("link", { name: "Start drawing" }).isVisible(), false);
      await page.screenshot({ path: evidencePath("site-returning-1366.png") });
      await cont.click();
      await page.waitForFunction(() => location.pathname.endsWith("/app") && location.hash === "#/library" && document.querySelector(".board-card:not(.board-new)"));
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("old links to the root (/#/b/<id>) move to the editor, and Open in Fieldline creates the template", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(url("/#/library"));
      await page.waitForFunction(() => location.pathname.endsWith("/app") && location.hash === "#/library");
      await page.goto(url("/templates/sequence"));
      await page.getByRole("link", { name: "Open in Fieldline" }).click();
      await page.waitForFunction(() => location.hash.startsWith("#/b/") && document.querySelector(".save-state")?.dataset.state === "saved");
      await page.goto(`${APP}?debug${await page.evaluate(() => location.hash)}`);
      await page.waitForFunction(() => window.fieldline?.editor?.store.elements.size > 0);
      const board = await page.evaluate(() => ({ title: window.fieldline.editor.store.meta.title, lifelines: [...window.fieldline.editor.store.elements.values()].filter((e) => e.type === "lifeline").length }));
      assert.deepEqual(board, { title: "Sequence diagram", lifelines: 4 });
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("the beta tag shows in the library and in the editor, without crowding the title at 390 px", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch({ viewport: { width: 390, height: 844 } });
    try {
      await page.goto(`${APP}#/new`);
      await page.waitForFunction(() => document.querySelector(".save-state")?.dataset.state === "saved");
      const bar = await page.evaluate(() => {
        const tag = document.querySelector(".docbar .beta-tag");
        const title = document.querySelector(".docbar .doc-title").getBoundingClientRect();
        const docbar = document.querySelector(".docbar").getBoundingClientRect();
        return { text: tag?.textContent, titleWidth: title.width, inside: docbar.right <= innerWidth && title.right <= docbar.right };
      });
      assert.equal(bar.text, "Beta");
      assert.ok(bar.titleWidth >= 60, `board title keeps room (${bar.titleWidth}px)`);
      assert.equal(bar.inside, true, "the document bar fits the screen");
      await page.screenshot({ path: evidencePath("editor-beta-390.png") });
      await page.goto(`${APP}#/library`);
      await page.locator(".library-top h1 .beta-tag", { hasText: "Beta" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });

  it("after one visit, the editor at /app opens offline, and the website sends offline visitors there", { timeout: 60_000 }, async () => {
    const { browser, context, page, errors } = await launch();
    try {
      await page.goto(`${APP}?debug#/new`);
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10_000 });
      await page.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("fieldline-shell-")));
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved", null, { timeout: 10_000 });
      await page.evaluate(() => window.fieldline.editor.dispatch("insert.rect"));
      await page.waitForFunction(() => window.fieldline.saveQueue.state === "saved" && !window.fieldline.saveQueue.dirty);

      // Over WebDriver BiDi, Firefox's offline emulation does not reach the service worker's own
      // fetch, so the page would load from the network; only Chromium can prove the redirect.
      if (BROWSER === "chromium") {
        await page.goto(url("/pricing"));
        await page.waitForFunction(() => location.pathname.endsWith("/app") && document.querySelector(".fl-editor, .library-view, .welcome"), null, { timeout: 10_000 });
      }
      await context.setOffline(false);
      assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)), []);
    } finally {
      await browser.close();
    }
  });

  it("an existing visitor's boards from the old root address still appear at /app", { timeout: 60_000 }, async () => {
    const { browser, page, errors } = await launch();
    try {
      await page.goto(url("/"));
      await page.evaluate(async () => {
        const { BoardRepository } = await import("/src/storage/repository.js");
        const { createDocumentMeta } = await import("/src/engine/state/store.js");
        const repo = await BoardRepository.open({});
        const meta = createDocumentMeta({ title: "Made before the move", background: "#ffffff" });
        await repo.createBoard({ meta, elements: [], assets: [] });
        localStorage.setItem("fieldline:prefs", JSON.stringify({ lastBoardId: meta.id }));
      });
      await page.goto(`${APP}#/library`);
      await page.locator(".board-card", { hasText: "Made before the move" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
});
