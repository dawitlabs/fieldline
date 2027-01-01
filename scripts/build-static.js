import { cp, mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * Copies only the files the browser needs into dist/ (or the folder given as the first argument),
 * which is what Vercel publishes. Server code, migrations, configs, tests and docs sources stay out
 * of the public output even though they are uploaded for the API function.
 *   node scripts/build-static.js [outDir]
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const out = resolve(process.argv[2] ?? join(root, "dist"));
const STATIC_ENTRIES = ["app.html", "sw.js", "sw-manifest.js", "manifest.webmanifest", "robots.txt", "sitemap.xml", "src", "styles", "public", "site", "examples"];

if (`${root}/`.startsWith(`${out}/`)) throw new Error(`Refusing to replace ${out} with the static build`);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const entry of STATIC_ENTRIES) {
  const from = join(root, entry);
  await stat(from);
  await cp(from, join(out, entry), { recursive: true, filter: (path) => !path.startsWith(join(root, "site/pages")) });
}
console.log(`Static build: ${STATIC_ENTRIES.length} entries copied to ${out}`);
