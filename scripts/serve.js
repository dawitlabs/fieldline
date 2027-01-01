import { createServer } from "node:http";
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
};

const securityHeaders = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith(basePath)) {
      res.writeHead(404).end("Not found");
      return;
    }
    let rel = decodeURIComponent(url.pathname.slice(basePath.length));
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    const override = overrideRoot ? normalize(join(overrideRoot, rel)) : null;
    const overridden = override?.startsWith(overrideRoot) && (await stat(override).catch(() => null))?.isFile();
    const source = overridden ? override : file;
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) {
      res.writeHead(404).end("Not found");
      return;
    }
    const body = await readFile(source);
    res.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "application/octet-stream",
      "Cache-Control": "no-cache",
      ...securityHeaders,
    });
    res.end(body);
  } catch {
    res.writeHead(500).end("Server error");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Fieldline serving ${root} at http://127.0.0.1:${port}${basePath}`);
});
