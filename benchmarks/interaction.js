import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { BASE, ROOT, startServer } from "../tests/browser/harness.js";

/**
 * Interaction benchmarks with real input: pointer-to-paint latency while dragging a connected
 * node, panning a steady-state board (deferred routing finished), and heap growth over repeated
 * editing. Usage: node benchmarks/interaction.js [S1 S2-10k ...] [--repeat=N]
 */
const args = process.argv.slice(2);
const repeat = Number(args.find((a) => a.startsWith("--repeat="))?.split("=")[1] ?? 1);
const wanted = args.filter((a) => !a.startsWith("--"));
const keys = wanted.length ? wanted : ["S1", "S2-1k", "S2-10k"];

const server = await startServer();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
  args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"],
});
const version = browser.version();
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
const results = [];
try {
  await page.goto(`${BASE}benchmarks/bench.html`);
  await page.waitForFunction(() => window.fieldlineBench);
  for (const key of keys) {
    for (let run = 0; run < repeat; run++) {
      const start = await page.evaluate((k) => window.fieldlineBench.prepareInteractive(k), key);
      await page.evaluate(() => window.fieldlineBench.startLatency());
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      for (let i = 1; i <= 120; i++) {
        await page.mouse.move(start.x + Math.sin(i / 8) * 160, start.y + Math.cos(i / 11) * 110);
        await page.waitForTimeout(16);
      }
      await page.mouse.up();
      const drag = await page.evaluate(() => window.fieldlineBench.stopLatency());
      if (!drag.movedBy) throw new Error(`${key}: the drag did not move node ${start.target}`);
      const pan = await page.evaluate(() => window.fieldlineBench.panSteady());
      const memory = await page.evaluate((k) => window.fieldlineBench.runMemory(k), key);
      const r = { scenario: key, run: run + 1, elements: start.elements, dragTarget: start.target, dragConnectors: start.connectors, ...drag, panSteady: pan, memory };
      results.push(r);
      console.log(
        `${key.padEnd(8)} n=${String(r.elements).padStart(6)} latency median/p95 ${r.latencyMs?.median}/${r.latencyMs?.p95}ms (n=${r.latencyMs?.n}, moved ${r.movedBy}px)  steady pan interval p95 ${pan.frameInterval.p95}ms render p95 ${pan.renderMs.p95}ms missed ${pan.missedFrames}  heap ${memory.heapMB.join(" > ")} MB`,
      );
    }
  }
} finally {
  await browser.close();
  server.kill();
}

const commit = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim();
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out = join(ROOT, "benchmarks/results");
mkdirSync(out, { recursive: true });
const file = join(out, `interaction-${stamp}-${commit}.json`);
writeFileSync(
  file,
  JSON.stringify({ commit, date: new Date().toISOString(), machine: { cpu: cpus()[0]?.model, cores: cpus().length, memGB: Math.round(totalmem() / 2 ** 30), kernel: release() }, browser: `Chromium ${version} headless`, results }, null, 1),
);
console.log(`wrote ${file}`);
