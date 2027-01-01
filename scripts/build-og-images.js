import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { TEMPLATES } from "../src/app/templates.js";

/**
 * Renders a 1200x630 Open Graph card for every website page into site/img/og/<key>.png: the
 * Fieldline paper and ink from styles/tokens.css, the page title, one line, and a real diagram
 * drawn by the engine (the template previews in site/templates/img). Development only.
 * Run after changing pages or templates: node scripts/build-og-images.js
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const out = join(root, "site/img/og");
const executablePath = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));

export const ogKey = (path) => (path === "/" ? "home" : path.slice(1).replace(/\//g, "-"));

const byId = Object.fromEntries(TEMPLATES.map((t) => [t.id, t]));
const PAGES = [
  ["/", "Complex systems. Clearly understood.", "Diagrams for software systems on an infinite canvas.", "architecture"],
  ["/features", "Draw a system and keep it.", "Connectors, layouts, graph insights, history and share links.", "event-driven"],
  ["/pricing", "Free during the beta.", "No paid plans, and no account needed to draw.", "flowchart"],
  ["/templates", "Diagram templates", "Architecture, events, sequences, flowcharts and more.", "sequence"],
  ...TEMPLATES.filter((t) => t.id !== "blank").map((t) => [`/templates/${t.id}`, `${t.title} template`, t.description, t.id]),
  ["/security", "Secure by keeping less.", "Boards stay on your device. Accounts need no email.", "architecture"],
  ["/about", "A diagram editor that understands systems.", "Built from scratch in HTML, CSS and JavaScript.", "mindmap"],
  ["/changelog", "Changelog", "What changed, release by release.", "timeline"],
  ["/privacy", "Privacy policy", "No email, no tracking, only anonymous totals.", "brainstorm"],
  ["/terms", "Terms of use", "Short beta terms in plain language.", "wireframe"],
  ["/docs", "Documentation", "Boards, connectors, layouts, sharing and accounts.", "flowchart"],
  ["/docs/file-format", "File format", "Plain, documented JSON with versioned schemas.", "architecture"],
  ["/docs/embedding", "Embedding the engine", "Put the Fieldline editor in your own page.", "event-driven"],
  ["/docs/architecture", "Architecture", "The engine, the app shell, storage and algorithms.", "architecture"],
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

if (import.meta.url === `file://${process.argv[1]}`) {
  const tokens = await readFile(join(root, "styles/tokens.css"), "utf8");
  const mark = await readFile(join(root, "public/icons/icon.svg"), "utf8");
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    for (const [path, title, line, templateId] of PAGES) {
      if (!byId[templateId]) throw new Error(`No template ${templateId} for ${path}`);
      const diagram = await readFile(join(root, `site/templates/img/${templateId}-light.svg`), "utf8");
      const long = title.length > 30;
      await page.setContent(`<!doctype html><html data-theme="light"><head><style>${tokens}
        * { box-sizing: border-box; margin: 0; }
        body { width: 1200px; height: 630px; overflow: hidden; background: var(--surface-0); color: var(--ink); font-family: var(--font-ui);
          background-image: radial-gradient(circle, var(--line-strong) 1.2px, transparent 1.4px); background-size: 28px 28px; }
        .card { position: absolute; inset: 0; display: grid; grid-template-columns: 560px 1fr; }
        .copy { display: flex; flex-direction: column; padding: 64px 0 56px 72px; }
        .brand { display: flex; align-items: center; gap: 14px; font-size: 30px; font-weight: 700; letter-spacing: -0.01em; }
        .brand svg { width: 44px; height: 44px; }
        .beta { padding: 4px 12px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font: 500 20px/1.4 var(--font-mono); }
        h1 { margin-top: auto; font-size: ${long ? 58 : 68}px; line-height: 1.04; letter-spacing: -0.035em; font-weight: 750; text-wrap: balance; }
        p { margin-top: 22px; color: var(--ink-muted); font-size: 28px; line-height: 1.35; max-width: 20em; text-wrap: balance; }
        .url { margin-top: auto; padding-top: 28px; color: var(--accent-ink); font: 500 22px/1 var(--font-mono); }
        .rule { position: absolute; left: 72px; bottom: 0; width: 120px; height: 8px; background: var(--accent); }
        .board { position: relative; margin: 56px -40px 56px 24px; border: 2px solid var(--line-strong); border-radius: 16px; background: #ffffff; overflow: hidden;
          box-shadow: 0 2px 6px oklch(0.2 0.01 260 / 0.08), 0 24px 48px oklch(0.2 0.01 260 / 0.12); display: flex; align-items: center; justify-content: safe center; padding: 20px; }
        .board svg { flex: none; height: 100%; width: auto; max-width: 880px; }
      </style></head><body><div class="card">
        <div class="copy">
          <div class="brand">${mark.replace("<svg ", '<svg aria-hidden="true" ')}<span>Fieldline</span><span class="beta">Beta</span></div>
          <h1>${esc(title)}</h1>
          <p>${esc(line)}</p>
          <div class="url">fieldline.dawit.lol</div>
        </div>
        <div class="board">${diagram.replace(/ width="\d+(\.\d+)?" height="\d+(\.\d+)?"/, ' preserveAspectRatio="xMidYMid meet"')}</div>
      </div><div class="rule"></div></body></html>`);
      await page.evaluate(() => document.fonts.ready);
      const file = join(out, `${ogKey(path)}.png`);
      await page.screenshot({ path: file, clip: { x: 0, y: 0, width: 1200, height: 630 } });
      const { size } = await stat(file);
      if (size > 200 * 1024) throw new Error(`${file} is ${Math.round(size / 1024)} KB, over the 200 KB budget`);
      console.log(`site/img/og/${ogKey(path)}.png ${Math.round(size / 1024)} KB`);
    }
  } finally {
    await browser.close();
  }
}
