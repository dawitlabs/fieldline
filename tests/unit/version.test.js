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
});
