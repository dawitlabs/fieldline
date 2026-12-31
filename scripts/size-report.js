import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

/**
 * Size budget report for the shipped files. "Initial" is everything the editor loads to become
 * interactive (it has no bundler, so that is every module reachable from src/main.js). Compressed
 * sizes are computed per file, which is how a static host serves them.
 * Budget: initial JS <= 150 KiB gzip (docs/performance.md). Exits 1 if exceeded.
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const BUDGET_JS_GZIP = 150 * 1024;

async function reachable(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = await readFile(join(root, file), "utf8");
    for (const m of text.matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const dir = file.split("/").slice(0, -1).join("/");
      const parts = `${dir}/${m[1]}`.split("/");
      const out = [];
      for (const p of parts) {
        if (p === "..") out.pop();
        else if (p !== "." && p !== "") out.push(p);
      }
      queue.push(out.join("/"));
    }
  }
  return [...seen];
}

const sizeOf = async (files) => {
  let raw = 0;
  let gz = 0;
  let br = 0;
  for (const f of files) {
    const buf = await readFile(join(root, f));
    raw += buf.length;
    gz += gzipSync(buf, { level: 9 }).length;
    br += brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  }
  return { files: files.length, raw, gz, br };
};

const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;
const js = await reachable("src/main.js");
const lazyWorker = ["src/workers/layout-worker.js"];
const css = (await readdir(join(root, "styles"))).map((f) => `styles/${f}`);
const other = ["index.html", "sw.js", "sw-manifest.js", "manifest.webmanifest"];
for (const f of other) await stat(join(root, f));

const rows = [
  ["Initial JavaScript", await sizeOf(js)],
  ["Layout worker (lazy)", await sizeOf(lazyWorker)],
  ["CSS", await sizeOf(css)],
  ["HTML, service worker, manifest", await sizeOf(other)],
];
console.log("Size report (per-file compression, as a static host serves them)");
for (const [name, s] of rows) console.log(`${name.padEnd(32)} ${String(s.files).padStart(3)} files  raw ${kib(s.raw).padStart(10)}  gzip ${kib(s.gz).padStart(9)}  brotli ${kib(s.br).padStart(9)}`);
const total = rows.reduce((t, [, s]) => t + s.gz, 0) - rows[1][1].gz;
console.log(`Initial total (gzip, excluding lazy worker): ${kib(total)}`);
const initialJs = rows[0][1].gz;
if (initialJs > BUDGET_JS_GZIP) {
  console.error(`Budget exceeded: initial JS ${kib(initialJs)} > ${kib(BUDGET_JS_GZIP)}`);
  process.exit(1);
}
console.log(`Budget met: initial JS ${kib(initialJs)} <= ${kib(BUDGET_JS_GZIP)} gzip`);
