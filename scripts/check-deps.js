import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * Release gate: the shipped editor has zero runtime dependencies and makes no cross-origin or
 * remote module loads. Fails (exit 1) when package.json declares dependencies, when shipped code
 * imports a bare package specifier or an http(s) URL, or when HTML references a remote script or
 * stylesheet.
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const problems = [];

const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundledDependencies"]) {
  const deps = pkg[field] ?? {};
  if (Object.keys(deps).length) problems.push(`package.json ${field}: ${Object.keys(deps).join(", ")}`);
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const shipped = [...(await walk("src")), "sw.js", "app.html", ...(await walk("examples")), ...(await walk("site"))];
const importRe = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;
for (const file of shipped) {
  const text = await readFile(join(root, file), "utf8");
  if (file.endsWith(".js")) {
    for (const m of text.matchAll(importRe)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      if (!spec.startsWith(".") && !spec.startsWith("/")) problems.push(`${file}: imports package "${spec}"`);
      if (/^https?:/.test(spec)) problems.push(`${file}: imports remote module ${spec}`);
    }
    if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) problems.push(`${file}: uses eval or new Function`);
  }
  if (file.endsWith(".html")) {
    // A canonical link names the page's public address; the browser never fetches it.
    for (const m of text.matchAll(/<(?:script|link)(?![^>]*rel=["']canonical["'])[^>]+(?:src|href)=["'](https?:)?\/\/[^"']+["']/g)) problems.push(`${file}: remote resource ${m[0].slice(0, 80)}`);
  }
}

if (problems.length) {
  console.error(`Dependency check failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Dependency check passed: 0 runtime dependencies, ${shipped.length} shipped files with only relative imports.`);
