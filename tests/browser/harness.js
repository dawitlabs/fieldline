import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, firefox } from "playwright-core";

export const ROOT = resolve(new URL("../..", import.meta.url).pathname);
export const PORT = Number(process.env.PORT ?? 4173);
export const BASE_PATH = process.env.BASE_PATH ?? "/";
export const BASE = `http://127.0.0.1:${PORT}${BASE_PATH}`;
export const APP = `${BASE}app`;
export const EVIDENCE = join(ROOT, "test-results");

const CHROMIUM = process.env.CHROMIUM_PATH ?? ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find((p) => existsSync(p));
const FIREFOX = process.env.FIREFOX_PATH ?? ["/usr/bin/firefox", "/usr/lib/firefox/firefox"].find((p) => existsSync(p));
export const BROWSER = process.env.BROWSER === "firefox" ? "firefox" : "chromium";

// Stock Firefox is driven over WebDriver BiDi. Playwright's own sandboxed helper tries to insert an
// inline script, which our CSP blocks and Firefox reports as a page error. Those reports are dropped
// here; any other CSP violation is still collected (see the securitypolicyviolation listener below).
const isDriverCspNoise = (text) => BROWSER === "firefox" && text.startsWith("Content-Security-Policy: The page’s settings blocked an inline script");

async function launchBrowser({ reducedMotion, forcedColors }) {
  if (BROWSER === "firefox") {
    if (!FIREFOX) throw new Error("No Firefox found; set FIREFOX_PATH");
    // Over BiDi, Playwright's reducedMotion and forcedColors options have no effect, so set
    // Firefox's own prefs. Tests that depend on them assert the media query actually matches.
    const firefoxUserPrefs = {};
    if (reducedMotion === "reduce") firefoxUserPrefs["ui.prefersReducedMotion"] = 1;
    if (forcedColors === "active") Object.assign(firefoxUserPrefs, { "ui.useAccessibilityTheme": 1, "browser.display.document_color_use": 2 });
    return firefox.launch({ channel: "moz-firefox", executablePath: FIREFOX, headless: true, firefoxUserPrefs });
  }
  if (!CHROMIUM) throw new Error("No Chromium found; set CHROMIUM_PATH");
  return chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
}

/** Starts the static server and waits until it answers. */
export async function startServer({ env = {} } = {}) {
  const proc = spawn(process.execPath, [join(ROOT, "scripts/serve.js"), ROOT], { env: { ...process.env, PORT: String(PORT), BASE_PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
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
 * Launches the browser and returns {browser, context, page, errors, requests}. Console errors and
 * page errors are collected so every test can assert none happened.
 */
export async function launch({ viewport = { width: 1366, height: 768 }, deviceScaleFactor = 1, hasTouch = false, isMobile = false, colorScheme = "light", reducedMotion = "no-preference", forcedColors = "none" } = {}) {
  const browser = await launchBrowser({ reducedMotion, forcedColors });
  return { browser, ...(await openContext(browser, { viewport, deviceScaleFactor, hasTouch, isMobile, colorScheme, reducedMotion, forcedColors })) };
}

/** A fresh, fully separate browser context (its own storage) with the same error and request logging. */
export async function openContext(browser, { viewport = { width: 1366, height: 768 }, deviceScaleFactor = 1, hasTouch = false, isMobile = false, colorScheme = "light", reducedMotion = "no-preference", forcedColors = "none", acceptDownloads } = {}) {
  // Firefox has no mobile emulation; isMobile is a Chromium option.
  const mobile = BROWSER === "chromium" && isMobile ? { isMobile } : {};
  const context = await browser.newContext({ viewport, deviceScaleFactor, hasTouch, colorScheme, reducedMotion, forcedColors, acceptDownloads, ...mobile });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  await context.exposeBinding("__flCspViolation", (_, v) => errors.push(`CSP violation: ${JSON.stringify(v)}`));
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      if (e.sourceFile === "sandbox eval code") return;
      window.__flCspViolation({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber });
    });
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && !isDriverCspNoise(msg.text())) errors.push(msg.text());
  });
  page.on("pageerror", (err) => {
    const text = String(err?.stack ?? err);
    if (!isDriverCspNoise(text)) errors.push(text);
  });
  page.on("request", (req) => requests.push(req.url()));
  return { context, page, errors, requests };
}

export function evidencePath(name) {
  mkdirSync(EVIDENCE, { recursive: true });
  return join(EVIDENCE, name);
}

/** Opens a fresh board and waits for the editor. */
export async function openNewBoard(page) {
  await page.goto(`${APP}#/new`);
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
