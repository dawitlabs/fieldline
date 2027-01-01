import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const port = Number(process.env.PORT ?? 4173);
const basePath = (process.env.BASE_PATH ?? "/").replace(/\/?$/, "/");
// Test seam: a file at the same relative path in this folder is served instead of the real one,
// so browser tests can publish a new service worker version while the server keeps running.
const overrideRoot = process.env.FIELDLINE_OVERRIDE_DIR ? resolve(process.env.FIELDLINE_OVERRIDE_DIR) : null;

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

// Redirects, rewrites and headers come from vercel.json itself, so local runs and tests exercise
// exactly the routing production uses. Supported source syntax is the subset vercel.json here uses:
// literal segments, `:name`, `:name(a|b)` and raw regex groups such as `/(.*)`.
const vercel = JSON.parse(readFileSync(resolve(new URL("..", import.meta.url).pathname, "vercel.json"), "utf8"));

function compile(source) {
  let re = "";
  for (let i = 0; i < source.length; ) {
    const param = /^:(\w+)(\([^)]*\))?/.exec(source.slice(i));
    if (param) {
      re += `(?<${param[1]}>${param[2] ? param[2].slice(1, -1) : "[^/]+"})`;
      i += param[0].length;
      continue;
    }
    const group = source[i] === "(" ? /^\([^)]*\)/.exec(source.slice(i)) : null;
    if (group) {
      re += group[0];
      i += group[0].length;
      continue;
    }
    re += source[i].replace(/[.*+?^${}|[\]\\]/g, "\\$&");
    i++;
  }
  return new RegExp(`^${re}$`);
}

const fill = (destination, groups) => destination.replace(/:(\w+)/g, (_, name) => groups?.[name] ?? "");
const redirects = (vercel.redirects ?? []).map((r) => ({ ...r, re: compile(r.source) }));
const rewrites = (vercel.rewrites ?? []).map((r) => ({ ...r, re: compile(r.source) }));
const headerRules = (vercel.headers ?? []).map((r) => ({ ...r, re: compile(r.source) }));

function headersFor(path) {
  const out = {};
  for (const rule of headerRules) if (rule.re.test(path)) for (const { key, value } of rule.headers) out[key] = value;
  return out;
}

async function findFile(rel) {
  const path = rel === "" || rel.endsWith("/") ? `${rel}index.html` : rel;
  const file = normalize(join(root, path));
  if (!file.startsWith(root)) return null;
  const override = overrideRoot ? normalize(join(overrideRoot, path)) : null;
  if (override?.startsWith(overrideRoot) && (await stat(override).catch(() => null))?.isFile()) return { source: override, file };
  return (await stat(file).catch(() => null))?.isFile() ? { source: file, file } : null;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith(basePath)) {
      res.writeHead(404).end("Not found");
      return;
    }
    const rel = decodeURIComponent(url.pathname.slice(basePath.length));
    const path = `/${rel}`;
    const headers = { "Cache-Control": "no-cache", ...headersFor(path) };
    for (const r of redirects) {
      const m = r.re.exec(path);
      if (!m) continue;
      res.writeHead(r.permanent === false ? 307 : 308, { ...headers, Location: `${basePath}${fill(r.destination, m.groups).slice(1)}${url.search}` });
      res.end();
      return;
    }
    let found = await findFile(rel);
    if (!found) {
      for (const r of rewrites) {
        const m = r.re.exec(path);
        if (!m) continue;
        found = await findFile(fill(r.destination, m.groups).slice(1));
        break;
      }
    }
    if (!found) {
      res.writeHead(404, { ...headers, "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const body = await readFile(found.source);
    res.writeHead(200, { ...headers, "Content-Type": types[extname(found.file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(500).end("Server error");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Fieldline serving ${root} at http://127.0.0.1:${port}${basePath}`);
});
