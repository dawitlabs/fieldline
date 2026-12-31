import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

export const ROOT = resolve(new URL("../..", import.meta.url).pathname);
export const PORT = Number(process.env.PORT ?? 4173);
export const BASE_PATH = process.env.BASE_PATH ?? "/";
export const BASE = `http://127.0.0.1:${PORT}${BASE_PATH}`;
export const EVIDENCE = join(ROOT, "test-results");

const CHROMIUM = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));

/** Starts the static server and waits until it answers. */
export async function startServer() {
  const proc = spawn(process.execPath, [join(ROOT, "scripts/serve.js"), ROOT], { env: { ...process.env, PORT: String(PORT), BASE_PATH }, stdio: ["ignore", "pipe", "pipe"] });
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE);
      if (r.ok) return proc;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error("Static server did not start");
}

/**
 * Launches Chromium and returns {browser, context, page, errors}. Console errors and page errors
 * are collected so every test can assert none happened.
 */
export async function launch({ viewport = { width: 1366, height: 768 }, deviceScaleFactor = 1, hasTouch = false, colorScheme = "light", reducedMotion = "no-preference" } = {}) {
  if (!CHROMIUM) throw new Error("No Chromium found; set CHROMIUM_PATH");
  const browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
  const context = await browser.newContext({ viewport, deviceScaleFactor, hasTouch, colorScheme, reducedMotion });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(String(err?.stack ?? err)));
  page.on("request", (req) => requests.push(req.url()));
  return { browser, context, page, errors, requests };
}

export function evidencePath(name) {
  mkdirSync(EVIDENCE, { recursive: true });
  return join(EVIDENCE, name);
}

/** Opens a fresh board and waits for the editor. */
export async function openNewBoard(page) {
  await page.goto(`${BASE}#/new`);
  await page.waitForSelector(".fl-editor canvas");
  await page.waitForFunction(() => document.querySelector(".save-state")?.dataset.state === "saved");
  await page.waitForTimeout(100);
}

/** Drags with the mouse from a to b in steps (client coordinates). */
export async function drag(page, a, b, { steps = 8, modifiers = [] } = {}) {
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

/** Reads app/editor state through the debug handle (page opened with ?debug). */
export const appState = (page, fn) => page.evaluate(fn);
