import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createApp, MAX_BODY_BYTES } from "../../server/app.ts";
import { createDatabase } from "../../server/db/client.ts";
import type { LogEntry } from "../../server/http.ts";
import { signRequest } from "../../realtime/src/hmac.js";
import { createRealtime } from "../../server/realtime.ts";
import { createServices } from "../../server/services.ts";
import { Agent, errorOf, ORIGIN, type Reply, TEST_SCRYPT } from "./harness.ts";

// Port 1 on loopback refuses connections, which is how a database outage looks to the app.
const unreachable = createDatabase({ url: "postgresql://fieldline:not-a-secret@127.0.0.1:1/fieldline", max: 1 }); // secret-scan: fake
unreachable.pool.on("error", () => undefined);
const logs: LogEntry[] = [];
const app = createApp(
  createServices({ db: unreachable.db, log: (e) => logs.push(e), scrypt: TEST_SCRYPT, breachCheck: async () => "clean", appOrigin: ORIGIN, secret: "x".repeat(32) }),
);
const agent = () => new Agent(app);
after(() => unreachable.pool.end());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LEAKS = [/\bat\s+\S+\s+\(/, /node_modules/, /\/home\//, /\bselect\b|\binsert\b|\bupdate\b.*\bset\b/i, /ECONNREFUSED/, /127\.0\.0\.1/, /not-a-secret/, /postgres/i, /hono/i, /v\d+\.\d+\.\d+/, /\.ts\b/];

function assertSafeError(reply: Reply, status: number, code: string): void {
  assert.equal(reply.status, status, reply.text);
  const error = errorOf(reply);
  assert.equal(error.code, code);
  assert.equal(error.requestId, reply.headers.get("X-Request-Id"));
  for (const pattern of LEAKS) assert.doesNotMatch(reply.text, pattern);
}

function assertSecurityHeaders(reply: Reply): void {
  const h = reply.headers;
  assert.match(h.get("X-Request-Id") ?? "", UUID);
  assert.match(h.get("Content-Security-Policy") ?? "", /default-src 'none'/);
  assert.match(h.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
  assert.match(h.get("Strict-Transport-Security") ?? "", /max-age=\d{7,}/);
  assert.equal(h.get("X-Content-Type-Options"), "nosniff");
  assert.equal(h.get("Referrer-Policy"), "no-referrer");
  assert.equal(h.get("X-Frame-Options"), "DENY");
  assert.equal(h.get("Cache-Control"), "no-store");
  assert.equal(h.get("X-Powered-By"), null);
  assert.equal(h.get("Server"), null);
}

describe("health", () => {
  it("answers {ok: true} with nothing about the database", async () => {
    const reply = await agent().call("GET", "/api/health");
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body, { ok: true });
    assertSecurityHeaders(reply);
  });
});

describe("errors disclose nothing", () => {
  it("returns the contract's JSON shape for unknown routes", async () => {
    const reply = await agent().call("GET", "/api/nope");
    assertSafeError(reply, 404, "not_found");
    assertSecurityHeaders(reply);
  });

  it("maps a database outage to 503 with no stack, SQL, address or driver detail", async () => {
    const reply = await agent().call("POST", "/api/auth/signin", { username: "someone", password: "whatever it is here" });
    assertSafeError(reply, 503, "service_unavailable");
    assertSecurityHeaders(reply);
    const logged = logs.find((l) => l.event === "unhandled_error" && l.requestId === reply.headers.get("X-Request-Id"));
    assert.ok(logged, "the failure is logged privately with the same request id");
  });

  it("maps an unexpected failure to 500 internal_error", async () => {
    const broken = createDatabase({ url: "postgresql://u@127.0.0.1:1/x", max: 1 });
    await broken.pool.end();
    const brokenApp = createApp(createServices({ db: broken.db, log: () => undefined, scrypt: TEST_SCRYPT, breachCheck: async () => "clean", appOrigin: ORIGIN, secret: "y".repeat(32) }));
    const reply = await new Agent(brokenApp).call("POST", "/api/shares/view", { token: "A".repeat(43) });
    assertSafeError(reply, 500, "internal_error");
    assert.equal(errorOf(reply).message, "Something went wrong.");
  });
});

describe("CSRF defence", () => {
  it("rejects state-changing requests without a same-origin Origin header", async () => {
    for (const origin of [undefined, "https://evil.example", "null", "https://fieldline.test.evil.example"]) {
      const headers: Record<string, string> = origin ? { Origin: origin } : {};
      const reply = await agent().call("POST", "/api/auth/signout", {}, { headers: origin ? headers : { Origin: "" } });
      assertSafeError(reply, 403, "forbidden_origin");
    }
  });

  it("rejects non-JSON content types, which a cross-site form could send", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const reply = await agent().call("POST", "/api/shares/view", undefined, { headers: { "Content-Type": type }, rawBody: "token=x" });
      assertSafeError(reply, 415, "unsupported_media_type");
    }
  });

  it("applies to PUT and DELETE too, and lets GET through", async () => {
    assertSafeError(await agent().call("DELETE", "/api/shares/00000000-0000-0000-0000-000000000000", undefined, { headers: { Origin: "https://evil.example" } }), 403, "forbidden_origin");
    assertSafeError(await agent().call("PUT", "/api/shares/x", {}, { headers: { Origin: "https://evil.example" } }), 403, "forbidden_origin");
    assert.equal((await agent().call("GET", "/api/health", undefined, { headers: { Origin: "https://evil.example" } })).status, 200);
  });
});

describe("realtime write-back signature (docs/realtime.md)", () => {
  const WRITEBACK_SECRET = "w".repeat(40); // secret-scan: fake
  const signedApp = createApp(
    createServices({
      db: unreachable.db,
      log: (e) => logs.push(e),
      scrypt: TEST_SCRYPT,
      breachCheck: async () => "clean",
      appOrigin: ORIGIN,
      secret: "x".repeat(32),
      realtime: createRealtime({ ticketSecret: "t".repeat(40), writebackSecret: WRITEBACK_SECRET, log: () => undefined }),
    }),
  );
  const path = "/api/internal/realtime/boards/00000000-0000-4000-8000-000000000000";
  const body = JSON.stringify({ boardId: "00000000-0000-4000-8000-000000000000", clock: 5, document: { meta: { title: "t" }, elements: [], assets: [] } });
  const put = (signature: string | undefined, rawBody = body, target = signedApp) =>
    new Agent(target).call("PUT", path, undefined, { rawBody, headers: { Origin: "", ...(signature ? { "X-Fieldline-Signature": signature } : {}) } });

  it("refuses missing, forged, stale, re-targeted and altered signatures with 401 before reading the database", async () => {
    const stale = await signRequest(WRITEBACK_SECRET, { method: "PUT", path, body, now: Date.now() - 10 * 60 * 1000 });
    const otherPath = await signRequest(WRITEBACK_SECRET, { method: "PUT", path: `${path}x`, body });
    const otherMethod = await signRequest(WRITEBACK_SECRET, { method: "GET", path, body });
    const forged = await signRequest("f".repeat(40), { method: "PUT", path, body }); // secret-scan: fake
    const good = await signRequest(WRITEBACK_SECRET, { method: "PUT", path, body });
    for (const [label, reply] of [
      ["missing", await put(undefined)],
      ["malformed", await put("t=1,v1=zz")],
      ["forged", await put(forged)],
      ["stale", await put(stale)],
      ["other path", await put(otherPath)],
      ["other method", await put(otherMethod)],
      ["altered body", await put(good, body.replace('"clock":5', '"clock":6'))],
      ["no secret configured", await put(good, body, app)],
    ] as const) {
      assert.equal(reply.status, 401, label);
      assert.equal(errorOf(reply).code, "unauthorized", label);
    }
    const accepted = await put(good);
    assert.equal(accepted.status, 503, "a valid signature gets past verification to the (unreachable) database");
  });

  it("needs no Origin header, unlike browser routes", async () => {
    const reply = await new Agent(signedApp).call("GET", path, undefined, { headers: { Origin: "" } });
    assert.equal(reply.status, 401);
    assertSafeError(await agent().call("POST", "/api/boards", {}, { headers: { Origin: "https://evil.example" } }), 403, "forbidden_origin");
  });
});

describe("request size limits", () => {
  it("rejects bodies over 4,500,000 bytes (Vercel's 4.5 MB) with 413 before reading them", async () => {
    assert.equal(MAX_BODY_BYTES, 4_500_000);
    for (const path of ["/api/shares", "/api/boards"]) {
      const reply = await agent().call("POST", path, undefined, { rawBody: JSON.stringify({ document: "x".repeat(4_500_001) }) });
      assertSafeError(reply, 413, "body_too_large");
    }
    const writeback = await agent().call("PUT", "/api/internal/realtime/boards/00000000-0000-4000-8000-000000000000", undefined, { rawBody: "x".repeat(4_500_001), headers: { Origin: "" } });
    assertSafeError(writeback, 413, "body_too_large");
    const fits = await agent().call("POST", "/api/boards", undefined, { rawBody: JSON.stringify({ document: "x".repeat(4_499_000) }) });
    assert.notEqual(fits.status, 413, "a body just under the limit is read");
  });

  it("caps auth bodies at 16 KB", async () => {
    const reply = await agent().call("POST", "/api/auth/signin", { username: "a", password: "p".repeat(20_000) });
    assertSafeError(reply, 413, "body_too_large");
  });
});

describe("logging", () => {
  it("writes one structured line per request with id, route, status, duration and category", async () => {
    const reply = await agent().call("GET", "/api/nope");
    const line = logs.find((l) => l.event === "request" && l.requestId === reply.headers.get("X-Request-Id"));
    assert.ok(line);
    assert.equal(line.status, 404);
    assert.equal(line.category, "not_found");
    assert.equal(typeof line.durationMs, "number");
    assert.equal(typeof line.route, "string");
    const csrf = await agent().call("POST", "/api/shares", {}, { headers: { Origin: "https://evil.example" } });
    assert.equal(logs.find((l) => l.requestId === csrf.headers.get("X-Request-Id") && l.event === "request")?.category, "csrf_rejected");
  });

  it("never logs bodies, passwords or the database address", () => {
    const all = JSON.stringify(logs);
    for (const secret of ["whatever it is here", "not-a-secret", "127.0.0.1", "token=x"]) assert.equal(all.includes(secret), false, secret);
  });
});
