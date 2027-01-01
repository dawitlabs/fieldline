import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";

const root = resolve(new URL("../..", import.meta.url).pathname);
const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

async function walk(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full, base)));
    else out.push(full.slice(base.length + 1));
  }
  return out;
}

describe("static build (what Vercel publishes)", () => {
  it("contains the site and the editor, and no server code, migrations, configs or secrets", async () => {
    const out = await mkdtemp(join(tmpdir(), "fieldline-dist-"));
    dirs.push(out);
    execFileSync(process.execPath, [join(root, "scripts/build-static.js"), out], { stdio: "ignore" });
    const files = await walk(out);
    for (const needed of ["app.html", "sw.js", "sw-manifest.js", "manifest.webmanifest", "robots.txt", "sitemap.xml", "site/index.html", "site/pricing.html", "src/main.js", "styles/tokens.css", "public/icons/icon.svg"]) assert.ok(files.includes(needed), `${needed} is published`);
    const forbidden = files.filter((f) => /^(server|api|tests|docs|scripts|node_modules|benchmarks|site\/pages)\//.test(f) || /\.(ts|sql|md)$/.test(f) || /(^|\/)(\.env[^/]*|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|drizzle\.config\.[a-z]+|vercel\.json)$/.test(f));
    assert.deepEqual(forbidden, []);
    const manifest = await readFile(join(root, "sw-manifest.js"), "utf8");
    for (const p of JSON.parse(manifest.slice(manifest.indexOf("["), manifest.lastIndexOf("]") + 1))) assert.ok(files.includes(p.replace(/^\.\//, "")), `service worker file ${p} is published`);
  });

  it("vercel.json publishes dist, sends /api/* to the one API function first, and no page rewrite can capture /api", async () => {
    const config = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
    assert.equal(config.outputDirectory, "dist");
    assert.equal(config.buildCommand, "node scripts/build-static.js");
    const toRegExp = (source) => new RegExp(`^${source.replace(/\./g, "\\.").replace(/:\w+\(([^)]*)\)/g, "($1)").replace(/:\w+/g, "[^/]+")}$`);
    const apiPaths = ["/api", "/api/", "/api/health", "/api/auth/session", "/api/shares/abc", "/api/boards/abc/members/def"];
    const touchesApi = (r) => r.source.startsWith("/api") || r.destination.startsWith("/api") || apiPaths.some((path) => toRegExp(r.source).test(path));
    assert.deepEqual(config.rewrites.filter(touchesApi), [{ source: "/api/(.*)", destination: "/api" }], "exactly one rewrite touches /api");
    assert.deepEqual(config.rewrites[0], { source: "/api/(.*)", destination: "/api" }, "the API rewrite comes first");
    for (const r of [...config.rewrites.slice(1), ...config.redirects]) {
      for (const path of apiPaths) assert.equal(toRegExp(r.source).test(path), false, `${r.source} must not match ${path}`);
    }
  });

  it("every CSP allows exactly this origin and the realtime Worker to connect", async () => {
    const config = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
    const connectSrc = (csp) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("connect-src "));
    const header = config.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy").value;
    const expected = "connect-src 'self' wss://realtime.fieldline.dawit.lol";
    assert.equal(connectSrc(header), expected, "vercel.json header");
    const pages = ["app.html", ...(await walk(join(root, "site"))).filter((f) => f.endsWith(".html") && !f.startsWith("pages/")).map((f) => `site/${f}`)];
    assert.ok(pages.length > 20);
    for (const file of pages) {
      const meta = (await readFile(join(root, file), "utf8")).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
      assert.ok(meta, `${file} has a CSP meta tag`);
      assert.equal(connectSrc(meta[1]), expected, file);
    }
  });
});
