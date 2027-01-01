import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem, release } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { BASE, ROOT, startServer } from "../tests/browser/harness.js";

/**
 * Runs the benchmark scenarios in Chromium and writes raw results to benchmarks/results.
 * Usage: node benchmarks/run.js [S0 S1 S2-1k ...] [--headed] [--repeat=N]
 */
const args = process.argv.slice(2);
const headed = args.includes("--headed");
const repeat = Number(args.find((a) => a.startsWith("--repeat="))?.split("=")[1] ?? 1);
const wanted = args.filter((a) => !a.startsWith("--"));

const server = await startServer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium", headless: !headed, args: ["--enable-precise-memory-info"] });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
const results = [];
try {
  await page.goto(`${BASE}benchmarks/bench.html`);
  await page.waitForFunction(() => window.fieldlineBench);
  const keys = wanted.length ? wanted : await page.evaluate(() => Object.keys(window.fieldlineBench.SCENARIOS));
  for (const key of keys) {
    for (let run = 0; run < repeat; run++) {
      const r = await page.evaluate((k) => window.fieldlineBench.runScenario(k), key);
      r.run = run + 1;
      results.push(r);
      const p = (x) => (x ? `${x.median}/${x.p95}` : "n/a");
      console.log(
        `${key.padEnd(14)} n=${String(r.elements).padStart(6)} load ${String(r.loadMs).padStart(7)}ms  pan sparse render ${p(r.panSparse.renderMs)}ms (visible ${r.panSparse.visible})  dense ${p(r.panDense.renderMs)}ms  drag ${p(r.dragNode?.renderMs)}ms commit ${r.dragNode?.commitMs ?? "-"}ms  hit p95 ${r.hitTestMs?.p95}ms  idle ${r.idleFramesPerSecond}fps`,
      );
    }
  }
} finally {
  await browser.close();
  server.kill();
}

const commit = (() => {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim();
  } catch {
    return "unknown";
  }
})();
const env = {
  date: new Date().toISOString(),
  commit,
  cpu: cpus()[0]?.model ?? "unknown",
  cores: cpus().length,
  memoryGB: +(totalmem() / 1024 ** 3).toFixed(1),
  os: `${process.platform} ${release()}`,
  browser: `Chromium ${browser.version()} (${headed ? "headed" : "headless"})`,
  viewport: "1366x768 @1x",
};
mkdirSync(join(ROOT, "benchmarks/results"), { recursive: true });
const file = join(ROOT, "benchmarks/results", `${env.date.replace(/[:.]/g, "-")}-${commit}.json`);
writeFileSync(file, JSON.stringify({ env, results }, null, 2));
console.log(`\n${env.cpu}, ${env.cores} threads, ${env.memoryGB} GB, ${env.os}, ${env.browser}`);
console.log(`Raw results: ${file}`);
