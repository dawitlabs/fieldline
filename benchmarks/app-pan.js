import { chromium } from "playwright-core";
import { BASE, startServer } from "../tests/browser/harness.js";

/**
 * Pans a 10,000-element board inside the full app (toolbars, properties panel and minimap
 * included), after deferred routing has finished, and prints frame intervals plus the hottest
 * functions of a CPU profile. Usage: node benchmarks/app-pan.js [S2-10k]
 */
const key = process.argv[2] ?? "S2-10k";
const server = await startServer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
try {
  await page.goto(`${BASE}?debug#/new`);
  await page.waitForFunction(() => window.fieldline?.editor && window.fieldline.saveQueue?.state === "saved");
  const size = await page.evaluate(async (k) => {
    const { buildFixture, SCENARIOS } = await import("./benchmarks/fixtures.js");
    const { normalizeElement } = await import("./src/engine/state/schema.js");
    const app = window.fieldline;
    const doc = buildFixture(SCENARIOS[k]);
    const elements = doc.elements.map((e) => normalizeElement(e, app.editor.registry));
    await app.createBoard({ doc: { meta: doc.meta, elements, assets: [] }, title: k });
    return elements.length;
  }, key);
  await page.waitForFunction((n) => window.fieldline.editor?.store.elements.size === n && window.fieldline.editor.scene.pendingRefine.size === 0, size, { timeout: 120_000, polling: 500 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  const r = await page.evaluate(async () => {
    const e = window.fieldline.editor;
    e.fit("all", { animate: false, maxZoom: 1 });
    const c = e.getCamera();
    e.setCamera({ ...c, zoom: Math.max(c.zoom, 1) });
    const raf = () => new Promise((res) => requestAnimationFrame(res));
    await raf();
    await raf();
    const c0 = e.getCamera();
    const iv = [];
    let last = await raf();
    for (let i = 0; i < 120; i++) {
      e.setCamera({ ...c0, x: c0.x + Math.sin(i / 10) * 300, y: c0.y + Math.cos(i / 13) * 200 });
      const t = await raf();
      iv.push(t - last);
      last = t;
    }
    const s = [...iv].sort((a, b) => a - b);
    return { p50: s[60].toFixed(1), p95: s[114].toFixed(1), missed: iv.filter((x) => x > 25).length };
  });
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map();
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => {
    const f = nodes.get(id).callFrame;
    const name = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}`;
    self.set(name, (self.get(name) ?? 0) + (profile.timeDeltas[i] ?? 0));
  });
  console.log(`app pan ${key}: frame interval p50 ${r.p50} ms, p95 ${r.p95} ms, ${r.missed}/120 frames over 25 ms`);
  for (const [name, us] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 18)) console.log(`${(us / 1000).toFixed(1).padStart(8)} ms  ${name}`);
} finally {
  await browser.close();
  server.kill();
}
