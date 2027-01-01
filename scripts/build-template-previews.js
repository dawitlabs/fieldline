import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

/**
 * Writes site/templates/img/<id>-light.svg and -dark.svg: each template drawn by the engine's own
 * SVG exporter in a real browser, so the website previews match what "Open in Fieldline" creates.
 * Development only (needs playwright-core and Chromium). Run after changing src/app/templates.js:
 *   node scripts/build-template-previews.js && node scripts/build-site.js
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const port = Number(process.env.PORT ?? 4176);
const out = join(root, "site/templates/img");
const executablePath = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));

const server = spawn(process.execPath, [join(root, "scripts/serve.js"), root], { env: { ...process.env, PORT: String(port), BASE_PATH: "/" }, stdio: "ignore" });
const base = `http://127.0.0.1:${port}/`;
for (let i = 0; i < 50; i++) {
  if (await fetch(`${base}site/site.css`).then((r) => r.ok, () => false)) break;
  await new Promise((r) => setTimeout(r, 100));
}

const browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto(`${base}site/site.css`);
  const previews = await page.evaluate(async () => {
    const { TEMPLATES } = await import("/src/app/templates.js");
    const { createEditor, registerExporters } = await import("/src/engine/index.js");
    registerExporters();
    const result = [];
    for (const template of TEMPLATES) {
      for (const theme of ["light", "dark"]) {
        const doc = template.build({ effectiveTheme: () => theme });
        if (!doc.elements.length) continue;
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;left:0;top:0;width:960px;height:600px";
        document.body.append(host);
        const editor = createEditor(host, { document: doc, readOnly: true, label: "Template preview" });
        const svg = await editor.export("svg", { padding: 32, background: true });
        editor.dispose();
        host.remove();
        result.push({ id: template.id, theme, svg });
      }
    }
    return result;
  });
  await mkdir(out, { recursive: true });
  for (const p of previews) await writeFile(join(out, `${p.id}-${p.theme}.svg`), p.svg);
  console.log(`Wrote ${previews.length} template previews to site/templates/img`);
} finally {
  await browser.close();
  server.kill();
}
