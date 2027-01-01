import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { type Browser, chromium } from "playwright-core";
import { createApp } from "../../server/app.ts";
import type { Db } from "../../server/db/client.ts";
import { createServices } from "../../server/services.ts";
import { TEST_SCRYPT } from "./harness.ts";

const CHROMIUM = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const PORT = 4182;
const HOST = "fieldline.test";
const ORIGIN = `http://${HOST}:${PORT}`;
const ROOT = new URL("../../", import.meta.url);

// The production headers that matter here: a strict CSP and no-referrer, which changes what Origin a beacon carries.
const PAGE_HEADERS = { "Content-Security-Policy": "default-src 'self'; script-src 'self'; connect-src 'self'", "Referrer-Policy": "no-referrer" };
const PAGE = `<!doctype html><meta charset="utf-8"><title>ops client</title><script type="module" src="/probe.js"></script>`;
const PROBE = `import { count } from "/src/app/count.js";
import { startErrorReporting } from "/src/app/error-report.js";
window.fieldlineProbe = { count, startErrorReporting };
document.title = "ready";`;

// The real editor and a real website page, served the way vercel.json rewrites them.
const REAL_FILES: Record<string, string> = { "/app.html": "app.html", "/sw-manifest.js": "sw-manifest.js", "/sw.js": "sw.js", "/manifest.webmanifest": "manifest.webmanifest", "/privacy": "site/privacy.html" };
const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml", png: "image/png", webmanifest: "application/manifest+json" };

type Seen = { path: string; origin: string | undefined; type: string | undefined; body: Record<string, unknown>; status: number };

// Only the rate-limit upsert and the count upsert run; both succeed with a row that allows the request.
const fakeDb = { execute: async () => ({ rows: [{ count: 1, retry: 60 }] }) } as unknown as Db;
const app = createApp(createServices({ db: fakeDb, log: () => undefined, scrypt: TEST_SCRYPT, breachCheck: async () => "clean", appOrigin: ORIGIN, secret: "y".repeat(32) }));

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

describe("count and error clients in a real browser", { skip: CHROMIUM ? false : "no Chromium found; set CHROMIUM_PATH" }, () => {
  const seen: Seen[] = [];
  let server: Server;
  let browser: Browser;

  before(async () => {
    server = createServer(async (req, res) => {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (path.startsWith("/api/")) {
        const text = await readBody(req);
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
        const reply = await app.fetch(new Request(`${ORIGIN}${req.url}`, { method: req.method, headers, body: text || undefined }));
        seen.push({ path, origin: req.headers.origin, type: req.headers["content-type"], body: text ? JSON.parse(text) : {}, status: reply.status });
        res.writeHead(reply.status).end(await reply.text());
        return;
      }
      if (path === "/app") return void res.writeHead(200, { "Content-Type": "text/html", ...PAGE_HEADERS }).end(PAGE);
      if (path === "/probe.js") return void res.writeHead(200, { "Content-Type": "text/javascript", ...PAGE_HEADERS }).end(PROBE);
      if (/^\/src\/app\/[a-z-]+\.js$/.test(path)) {
        return void res.writeHead(200, { "Content-Type": "text/javascript", ...PAGE_HEADERS }).end(await readFile(new URL(`.${path}`, ROOT)));
      }
      const real = REAL_FILES[path] ?? (/^\/(src|styles|public|site)\/[\w./-]+$/.test(path) && !path.includes("..") ? path.slice(1) : null);
      if (real && existsSync(new URL(real, ROOT))) {
        return void res.writeHead(200, { "Content-Type": TYPES[real.split(".").pop() ?? ""] ?? "application/octet-stream", ...PAGE_HEADERS }).end(await readFile(new URL(real, ROOT)));
      }
      res.writeHead(path === "/favicon.ico" ? 204 : 404).end();
    });
    await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
    browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox", `--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  async function openProbe(url: string, init?: () => void) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m) => problems.push(`${m.type()}: ${m.text()}`));
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    if (init) await page.addInitScript(init);
    await page.goto(url);
    await page.waitForFunction(() => document.title === "ready");
    return { page, context, problems };
  }

  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 50 && !predicate(); i++) await new Promise((r) => setTimeout(r, 100));
  };

  it("sends a count with the real Origin and a JSON type, so the server's CSRF rule accepts it", async () => {
    seen.length = 0;
    const { page, context, problems } = await openProbe(`${ORIGIN}/app`);
    await page.evaluate(() => (window as unknown as { fieldlineProbe: { count: (e: string) => void } }).fieldlineProbe.count("editor_open"));
    await settle(() => seen.length > 0);
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], { path: "/api/count", origin: ORIGIN, type: "application/json", body: { event: "editor_open", page: "/app" }, status: 204 });
    assert.deepEqual(problems, []);
    await context.close();
  });

  it("reports at most five errors per page load, without query strings or hash routes", async () => {
    seen.length = 0;
    const { page, context } = await openProbe(`${ORIGIN}/app?board=7#/s/secret-share-token-value`);
    await page.evaluate(() => {
      (window as unknown as { fieldlineProbe: { startErrorReporting: (o: { release: string }) => void } }).fieldlineProbe.startErrorReporting({ release: "0.1.0" });
      for (let i = 0; i < 4; i++) setTimeout(() => { throw new Error(`thrown ${i}`); });
      for (let i = 0; i < 4; i++) Promise.reject(new TypeError(`rejected ${i}`));
    });
    await settle(() => seen.length >= 5);
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(seen.length, 5, JSON.stringify(seen));
    for (const request of seen) {
      assert.equal(request.path, "/api/errors");
      assert.equal(request.status, 204);
      assert.equal(request.body.page, "/app");
      assert.equal(request.body.release, "0.1.0");
      assert.ok(!JSON.stringify(request.body).includes("secret-share-token-value"));
      assert.ok(!JSON.stringify(request.body).includes("board=7"));
    }
    assert.ok(seen.some((r) => String(r.body.message).includes("thrown")));
    assert.ok(seen.some((r) => String(r.body.message).startsWith("TypeError: rejected")));
    await context.close();
  });

  it("the real editor counts editor_open and reports errors with the service worker release; website pages count page_view", async () => {
    seen.length = 0;
    const release = (await readFile(new URL("sw-manifest.js", ROOT), "utf8")).match(/FIELDLINE_VERSION = "([^"]+)"/)?.[1];
    assert.ok(release);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/app.html`);
    await settle(() => seen.some((r) => r.path === "/api/count"));
    assert.deepEqual(seen.filter((r) => r.path === "/api/count").map((r) => [r.body, r.status]), [[{ event: "editor_open", page: "/app" }, 204]]);
    await page.waitForFunction(() => document.getElementById("app")?.dataset.view !== "loading");
    await page.evaluate(() => setTimeout(() => { throw new Error("wired up"); }));
    await settle(() => seen.some((r) => r.path === "/api/errors"));
    const report = seen.find((r) => r.path === "/api/errors");
    assert.equal(report?.body.release, release);
    assert.equal(report?.body.page, "/app");
    assert.equal(report?.status, 204);

    seen.length = 0;
    await page.goto(`${ORIGIN}/privacy`);
    await settle(() => seen.length > 0);
    assert.deepEqual(seen.map((r) => [r.path, r.body, r.status]), [["/api/count", { event: "page_view", page: "/privacy" }, 204]]);
    await context.close();
  });

  it("sends nothing when Do Not Track or Global Privacy Control is on", async () => {
    seen.length = 0;
    const signals = [
      () => Object.defineProperty(Navigator.prototype, "doNotTrack", { get: () => "1" }),
      () => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true }),
    ];
    for (const signal of signals) {
      const { page, context } = await openProbe(`${ORIGIN}/app`, signal);
      await page.evaluate(() => {
        const probe = (window as unknown as { fieldlineProbe: { count: (e: string) => void; startErrorReporting: () => void } }).fieldlineProbe;
        probe.count("page_view");
        probe.startErrorReporting();
        setTimeout(() => { throw new Error("not reported"); });
      });
      await new Promise((r) => setTimeout(r, 600));
      await context.close();
    }
    assert.deepEqual(seen, []);
  });

  it("sends nothing on localhost", async () => {
    seen.length = 0;
    const { page, context } = await openProbe(`http://localhost:${PORT}/app`);
    await page.evaluate(() => (window as unknown as { fieldlineProbe: { count: (e: string) => void } }).fieldlineProbe.count("page_view"));
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(seen, []);
    await context.close();
  });
});
