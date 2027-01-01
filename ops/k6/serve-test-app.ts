import { createServer } from "node:http";
import { startTestApp } from "../../tests/api/harness.ts";

/**
 * The real Hono app on 127.0.0.1:$PORT (default 4181), backed by a fresh fieldline_test_<random>
 * schema that is dropped on Ctrl-C. Load tests run against this, never against production.
 *   node --experimental-strip-types --env-file=.env.test.local ops/k6/serve-test-app.ts
 * Sign-in here uses the test scrypt cost (N=2^12), far cheaper than production's N=2^17.
 */
const port = Number(process.env.PORT ?? 4181);
const t = await startTestApp();

const server = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
    const hasBody = req.method !== "GET" && req.method !== "HEAD" && chunks.length > 0;
    const reply = await t.app.fetch(new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined }));
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(Buffer.from(await reply.arrayBuffer()));
  } catch {
    res.writeHead(500).end();
  }
});

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close();
  await t.stop();
  process.stdout.write(`Stopped; dropped schema ${t.schema}. Request log lines kept in memory: ${t.logs.length}.\n`);
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

server.listen(port, "127.0.0.1", () => process.stdout.write(`Fieldline API on http://127.0.0.1:${port}/api (schema ${t.schema}, origin https://fieldline.test)\n`));
