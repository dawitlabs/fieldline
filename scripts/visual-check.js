import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { comparePixels, decodePng, encodePng } from "./png.js";

/**
 * Visual regression check: screenshots key screens at 390 and 1440 wide in Chromium and compares
 * them with the baselines in tests/visual/<platform>/. System fonts render differently per OS, so
 * each platform keeps its own baselines.
 *   node scripts/visual-check.js             compare; diff images go to test-results/visual/
 *   node scripts/visual-check.js --update    write new baselines after an intended change
 * Options: --threshold <ratio of changed pixels, default 0.001>, --tolerance <0-255 per channel, default 32>.
 * Exit codes: 0 pass, 1 differences, 2 no baselines for this platform (candidates written for review).
 */

const root = resolve(new URL("..", import.meta.url).pathname);
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : fallback);
const UPDATE = args.includes("--update");
const THRESHOLD = option("--threshold", 0.001);
const TOLERANCE = option("--tolerance", 32);
const PORT = Number(process.env.PORT ?? 4182);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROMIUM = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));
if (!CHROMIUM) throw new Error("No Chromium found; set CHROMIUM_PATH");

const osId = (() => {
  try {
    return /^ID=("?)([\w.-]+)\1$/m.exec(readFileSync("/etc/os-release", "utf8"))?.[2] ?? process.platform;
  } catch {
    return process.platform;
  }
})();
const PLATFORM = process.env.VISUAL_PLATFORM ?? `${osId}-${basename(CHROMIUM)}`;
const BASELINES = join(root, "tests/visual", PLATFORM);
const OUT = join(root, "test-results/visual");

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

const waitForEditor = async (page) => {
  await page.waitForSelector(".fl-editor canvas");
  await page.waitForFunction(() => document.querySelector(".save-state")?.dataset.state === "saved");
};

const SHOTS = [
  { name: "landing", path: "/", fullPage: true, ready: (page) => page.waitForSelector("main") },
  { name: "app-empty-board", path: "/app#/new", ready: waitForEditor },
  {
    name: "library",
    path: "/app#/new",
    ready: async (page) => {
      await waitForEditor(page);
      await page.goto(`${BASE}/app#/library`);
      await page.waitForSelector(".library-view .board-card:not(.board-new)");
    },
  },
  { name: "template-flowchart", path: "/templates/flowchart", fullPage: true, ready: (page) => page.waitForSelector("main") },
];

// Motion, carets and scrollbars are the usual sources of noise between two runs of the same build.
const STILL = "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; } ::-webkit-scrollbar { display: none; }";

async function startServer() {
  const server = spawn(process.execPath, [join(root, "scripts/serve.js"), root], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ready, fail) => {
    server.stdout.on("data", (d) => String(d).includes("serving") && ready());
    server.on("exit", (code) => fail(new Error(`dev server exited with ${code}`)));
  });
  return server;
}

async function capture(browser, shot, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: "light", reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC" });
  await context.addInitScript(() => {
    if (!localStorage.getItem("fieldline:prefs")) localStorage.setItem("fieldline:prefs", JSON.stringify({ seenWelcome: true }));
  });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`${BASE}${shot.path}`);
  await shot.ready(page);
  await page.addStyleTag({ content: STILL });
  // A full-page screenshot does not scroll, so lazy images below the fold would never load.
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = "eager";
    await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
    await document.fonts.ready;
  });
  await page.waitForTimeout(300);
  const png = await page.screenshot({ fullPage: Boolean(shot.fullPage) });
  await context.close();
  return { png, problems };
}

const server = await startServer();
const browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-gpu-sandbox", "--font-render-hinting=none", "--hide-scrollbars"] });
const failures = [];
let missing = 0;
try {
  mkdirSync(OUT, { recursive: true });
  if (UPDATE) mkdirSync(BASELINES, { recursive: true });
  for (const shot of SHOTS) {
    for (const viewport of VIEWPORTS) {
      const file = `${shot.name}-${viewport.width}.png`;
      const { png, problems } = await capture(browser, shot, viewport);
      if (problems.length) failures.push(`${file}: page errors: ${problems.join("; ")}`);
      if (UPDATE) {
        writeFileSync(join(BASELINES, file), png);
        console.log(`baseline  ${PLATFORM}/${file}`);
        continue;
      }
      const baselinePath = join(BASELINES, file);
      if (!existsSync(baselinePath)) {
        writeFileSync(join(OUT, file), png);
        missing++;
        console.log(`missing   ${PLATFORM}/${file} (candidate in test-results/visual/)`);
        continue;
      }
      const result = comparePixels(decodePng(readFileSync(baselinePath)), decodePng(png), { tolerance: TOLERANCE });
      const percent = `${(result.ratio * 100).toFixed(3)}%`;
      if (result.sameSize && result.ratio <= THRESHOLD) {
        console.log(`ok        ${file} (${percent} changed)`);
        continue;
      }
      writeFileSync(join(OUT, file), png);
      if (result.diff) writeFileSync(join(OUT, file.replace(/\.png$/, ".diff.png")), encodePng(result.diff));
      failures.push(result.sameSize ? `${file}: ${percent} of pixels changed (limit ${(THRESHOLD * 100).toFixed(3)}%)` : `${file}: size changed`);
      console.log(`DIFFERENT ${file}`);
    }
  }
} finally {
  await browser.close();
  server.kill();
}

if (failures.length) {
  console.error(`\nVisual check failed (${PLATFORM}):\n${failures.map((f) => `  ${f}`).join("\n")}\nScreenshots and diffs: test-results/visual/. If the change is intended: node scripts/visual-check.js --update`);
  process.exit(1);
}
if (missing) {
  console.error(`\nNo baselines for platform ${PLATFORM} (${missing} missing). Review the candidates in test-results/visual/ and commit them to tests/visual/${PLATFORM}/, or run with --update.`);
  process.exit(2);
}
console.log(UPDATE ? `\nBaselines written to tests/visual/${PLATFORM}/` : `\nVisual check passed (${PLATFORM}).`);
