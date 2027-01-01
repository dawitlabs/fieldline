import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { BASE, ROOT, startServer } from "../tests/browser/harness.js";

/**
 * Records a Chrome trace and a CPU profile while a steady-state board pans, then prints where the
 * main thread and the compositor spent the time between frames.
 * Usage: node benchmarks/trace-pan.js [S2-10k] [--keep]   (--keep writes the raw trace JSON)
 */
const args = process.argv.slice(2);
const key = args.find((a) => !a.startsWith("--")) ?? "S2-10k";
const keep = args.includes("--keep");

const server = await startServer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium", args: ["--enable-precise-memory-info"] });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
try {
  await page.goto(`${BASE}benchmarks/bench.html`);
  await page.waitForFunction(() => window.fieldlineBench);
  await page.evaluate((k) => window.fieldlineBench.prepareInteractive(k), key);
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on("Tracing.dataCollected", (e) => events.push(...e.value));
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "v8", "v8.execute", "blink", "cc", "gpu", "viz", "toplevel", "benchmark"],
    },
    transferMode: "ReportEvents",
  });
  await cdp.send("Profiler.start");
  const pan = await page.evaluate(() => window.fieldlineBench.panSteady());
  const { profile } = await cdp.send("Profiler.stop");
  await cdp.send("Tracing.end");
  await done;

  console.log(`${key} steady pan: interval p95 ${pan.frameInterval.p95} ms, render p95 ${pan.renderMs.p95} ms, missed ${pan.missedFrames}/${pan.frameInterval.n}`);

  const threads = new Map();
  for (const e of events) if (e.ph === "M" && e.name === "thread_name") threads.set(`${e.pid}:${e.tid}`, e.args.name);
  const tname = (e) => threads.get(`${e.pid}:${e.tid}`) ?? `${e.pid}:${e.tid}`;
  const complete = events.filter((e) => e.ph === "X" && e.dur);
  const panStart = Math.min(...complete.filter((e) => tname(e) === "CrRendererMain").map((e) => e.ts));
  const panEnd = Math.max(...complete.filter((e) => tname(e) === "CrRendererMain").map((e) => e.ts + e.dur));
  const spanMs = (panEnd - panStart) / 1000;
  console.log(`trace span ${spanMs.toFixed(0)} ms`);

  // Self time per event name per thread (children subtracted), top entries.
  const byThread = new Map();
  for (const [, name] of threads) byThread.set(name, new Map());
  const stacks = new Map();
  const sorted = complete.slice().sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  for (const e of sorted) {
    const t = tname(e);
    if (!byThread.has(t)) byThread.set(t, new Map());
    const stack = stacks.get(t) ?? [];
    stacks.set(t, stack);
    while (stack.length && stack[stack.length - 1].ts + stack[stack.length - 1].dur <= e.ts) stack.pop();
    const parent = stack[stack.length - 1];
    const m = byThread.get(t);
    m.set(e.name, (m.get(e.name) ?? 0) + e.dur);
    if (parent) m.set(parent.name, (m.get(parent.name) ?? 0) - e.dur);
    stack.push(e);
  }
  for (const [t, m] of byThread) {
    const rows = [...m].filter(([, v]) => v > 2000).sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (!rows.length) continue;
    const total = rows.reduce((s, [, v]) => s + v, 0) / 1000;
    console.log(`\n[${t}] self time, top entries (${total.toFixed(0)} ms of ${spanMs.toFixed(0)} ms)`);
    for (const [n, v] of rows) console.log(`  ${(v / 1000).toFixed(1).padStart(8)} ms  ${n}`);
  }

  // JS self time by function from the sampling profile.
  const self = new Map();
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const dt = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) {
    const n = nodes.get(profile.samples[i]);
    const f = n.callFrame;
    const k = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}`;
    self.set(k, (self.get(k) ?? 0) + (dt[i] ?? 0));
  }
  const totalJs = [...self].filter(([k]) => !k.startsWith("(idle)") && !k.startsWith("(program)")).reduce((s, [, v]) => s + v, 0);
  console.log(`\nJS profile self time (${(totalJs / 1000).toFixed(0)} ms non-idle)`);
  for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${(v / 1000).toFixed(1).padStart(8)} ms  ${k}`);

  if (keep) {
    const commit = execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim();
    const dir = join(ROOT, "test-results");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = join(dir, `trace-${key}-${stamp}-${commit}.json`);
    writeFileSync(file, JSON.stringify({ traceEvents: events }));
    writeFileSync(file.replace(/\.json$/, ".cpuprofile"), JSON.stringify(profile));
    console.log(`\nwrote ${file}`);
  }
} finally {
  await browser.close();
  server.kill();
}
