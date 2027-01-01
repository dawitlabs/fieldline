import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { APP_VERSION } from "../../src/app/version.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

describe("app version", () => {
  it("is semantic, and package.json and the changelog use the one in src/app/version.js", async () => {
    assert.match(APP_VERSION, /^\d+\.\d+\.\d+(-[0-9a-z.]+)?$/);
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.equal(pkg.version, APP_VERSION);
    const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
    const first = /^## (\S+)/m.exec(changelog)?.[1];
    assert.equal(first, APP_VERSION, "the newest changelog section is this version");
  });

  it("every release changes the bytes of sw.js itself, and the worker files are never HTTP-cached", async () => {
    const manifest = await readFile(join(root, "sw-manifest.js"), "utf8");
    const build = /FIELDLINE_VERSION = "([^"]+)"/.exec(manifest)?.[1];
    const worker = await readFile(join(root, "sw.js"), "utf8");
    // Browsers that do not compare imported scripts only notice a new release when sw.js changes.
    assert.match(worker, new RegExp(`^const BUILD = "${build}";`, "m"));
    const vercel = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
    const noCache = vercel.headers.filter((r) => r.headers.some((x) => x.key === "Cache-Control" && x.value === "no-cache")).map((r) => r.source);
    for (const file of ["sw.js", "sw-manifest.js", "app.html"]) assert.ok(noCache.some((source) => new RegExp(source.replace(/^\//, "^/")).test(`/${file}`)), `${file} is served no-cache`);
  });
});
