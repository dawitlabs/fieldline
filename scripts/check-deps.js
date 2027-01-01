import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * Release gate: the editor has zero runtime dependencies and makes no cross-origin or remote module
 * loads. Packages are allowed only for the server (server/, api/). Fails (exit 1) when a browser file
 * imports a bare package specifier, an http(s) URL or server code, when HTML references a remote
 * script or stylesheet, when package.json declares peer, optional or bundled dependencies, or when
 * any tracked file contains something that looks like a credential.
 */
const root = resolve(new URL("..", import.meta.url).pathname);
const problems = [];

const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
for (const field of ["peerDependencies", "optionalDependencies", "bundledDependencies"]) {
  const deps = pkg[field] ?? {};
  if (Object.keys(deps).length) problems.push(`package.json ${field}: ${Object.keys(deps).join(", ")}`);
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const browser = [...(await walk("src")), "sw.js", "app.html", ...(await walk("examples")), ...(await walk("site"))];
const importRe = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;
for (const file of browser) {
  const text = await readFile(join(root, file), "utf8");
  if (file.endsWith(".js")) {
    for (const m of text.matchAll(importRe)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      if (!spec.startsWith(".") && !spec.startsWith("/")) problems.push(`${file}: imports package "${spec}"`);
      if (/^https?:/.test(spec)) problems.push(`${file}: imports remote module ${spec}`);
      if (/(^|\/)(server|api)\//.test(spec)) problems.push(`${file}: imports server code "${spec}"`);
    }
    if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) problems.push(`${file}: uses eval or new Function`);
  }
  if (file.endsWith(".html")) {
    // A canonical link names the page's public address; the browser never fetches it.
    for (const m of text.matchAll(/<(?:script|link)(?![^>]*rel=["']canonical["'])[^>]+(?:src|href)=["'](https?:)?\/\/[^"']+["']/g)) problems.push(`${file}: remote resource ${m[0].slice(0, 80)}`);
  }
}

const SECRET_PATTERNS = [
  ["database URL with a password", /postgres(?:ql)?:\/\/[^\s:@/'"`]+:[^\s@/'"`]+@/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["Vercel token", /\bvc[pkrai]_[A-Za-z0-9]{24,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Stripe secret key", /\b[rs]k_live_[A-Za-z0-9]{20,}/],
  ["Resend key", /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/],
  ["env-file secret", /^\s*(?:export\s+)?(?:FIELDLINE_SECRET|DATABASE_URL(?:_UNPOOLED)?|ROOM_TICKET_SECRET)=["']?[^\s"'$]{8,}/],
];
// A test that needs an obviously fake credential marks that line with this directive.
const FAKE_MARKER = "secret-scan: fake";
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
const binary = /\.(png|jpe?g|gif|webp|ico|woff2?|pdf)$/i;
for (const file of tracked) {
  if (binary.test(file) || file === "pnpm-lock.yaml") continue;
  let text;
  try {
    text = await readFile(join(root, file), "utf8");
  } catch {
    continue;
  }
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes(FAKE_MARKER)) continue;
    for (const [label, re] of SECRET_PATTERNS) if (re.test(line)) problems.push(`${file}:${i + 1}: looks like it contains a ${label}`);
  }
}

if (problems.length) {
  console.error(`Dependency and secret check failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
const serverDeps = Object.keys(pkg.dependencies ?? {}).length;
console.log(
  `Dependency check passed: zero runtime dependencies in the editor (${browser.length} browser files with only relative imports; ${serverDeps} server-only dependencies). Secret scan passed over ${tracked.length} tracked files.`,
);
