import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { after, describe, it } from "node:test";
import { createApp } from "../../server/app.ts";
import { createDatabase, type Db } from "../../server/db/client.ts";
import type { LogEntry } from "../../server/http.ts";
import { COUNT_PAGES, ERROR_LIMITS, normalizePage, sanitizeErrorReport } from "../../server/ops.ts";
import { redact } from "../../server/redact.ts";
import { createServices } from "../../server/services.ts";
import { Agent, errorOf, ORIGIN, TEST_SCRYPT } from "./harness.ts";

const SHARE_TOKEN = "q3Zt9xWmK2vB7nLpR4sYcD8fH1jA6eGuT0iOkXwVb5M"; // secret-scan: fake
const SESSION_TOKEN = "Zk4n8Qw2Er6Ty0Ui3Op7As1Df5Gh9Jk2Lz4Xc6Vb8N"; // secret-scan: fake
const RECOVERY = "7hkq-2m9x-c4tz-8wnp";

function appWith(db: Db) {
  const logs: LogEntry[] = [];
  const services = createServices({ db, log: (e) => logs.push(e), scrypt: TEST_SCRYPT, breachCheck: async () => "clean", appOrigin: ORIGIN, secret: "x".repeat(32) });
  return { app: createApp(services), logs };
}

// Port 1 on loopback refuses connections: any request that reaches the database fails with 503.
const unreachable = createDatabase({ url: "postgresql://fieldline:not-a-secret@127.0.0.1:1/fieldline", max: 1 }); // secret-scan: fake
unreachable.pool.on("error", () => undefined);
after(() => unreachable.pool.end());
const offline = appWith(unreachable.db);

describe("redaction", () => {
  it("removes share and session tokens, recovery codes, emails, query strings, hash routes and local paths", () => {
    const input = [
      `Failed to load https://fieldline.dawit.lol/app?ref=mail&token=${SESSION_TOKEN}#/s/${SHARE_TOKEN}`,
      `share ${SHARE_TOKEN} for ada.lovelace@example.com with code ${RECOVERY} and ${RECOVERY.replaceAll("-", "")}`,
      "at load (file:///home/dave/dev/projects/fieldline/src/app/app.js:12:5)",
      "at C:\\Users\\Ada\\AppData\\Local\\fieldline\\main.js:3:1",
      "at /Users/ada/Library/fieldline.js:1:1 and /api/shares/view?token=abc",
      "at chrome-extension://abcdefghijklmnop/content.js:9:9",
    ].join("\n");
    const out = redact(input);
    for (const leaked of [SHARE_TOKEN, SESSION_TOKEN, RECOVERY, RECOVERY.replaceAll("-", ""), "ada.lovelace", "example.com", "ref=mail", "/home/dave", "Users", "AppData", "token=abc", "abcdefghijklmnop"]) {
      assert.ok(!out.includes(leaked), `${leaked} survived: ${out}`);
    }
    assert.match(out, /https:\/\/fieldline\.dawit\.lol\/app(?!\?)/);
    assert.match(out, /\[path\]:12:5/);
    assert.match(out, /\/api\/shares\/view(?!\?)/);
  });

  it("keeps ordinary error text and stack positions readable", () => {
    const text = "TypeError: Cannot read properties of undefined (reading 'x')\n    at paint (https://fieldline.dawit.lol/src/engine/render/painter.js?v=2:120:14)";
    assert.equal(
      redact(text),
      "TypeError: Cannot read properties of undefined (reading 'x')\n    at paint (https://fieldline.dawit.lol/src/engine/render/painter.js:120:14)",
    );
    assert.equal(redact("ResizeObserverLoopCompletedWithUndeliveredNotifications"), "ResizeObserverLoopCompletedWithUndeliveredNotifications");
  });
});

describe("error report sanitizing", () => {
  it("caps message and stack sizes and the number of stack lines", () => {
    const stack = Array.from({ length: 120 }, (_, i) => `    at frame${"x".repeat(80)} (https://fieldline.dawit.lol/src/a.js:${i}:1)`).join("\n");
    const report = sanitizeErrorReport({ message: "m ".repeat(5000), stack, page: "/app", release: "0.1.0" });
    assert.ok(report.message.length <= ERROR_LIMITS.message);
    assert.ok(report.stack.length <= ERROR_LIMITS.stack);
    assert.ok(report.stack.split("\n").length <= ERROR_LIMITS.stackLines);
  });

  it("builds a frame from source, line and column when there is no stack", () => {
    const report = sanitizeErrorReport({ message: "boom", source: "https://fieldline.dawit.lol/src/main.js?x=1", line: 4, column: 7 });
    assert.equal(report.stack, "at https://fieldline.dawit.lol/src/main.js:4:7");
  });

  it("maps unknown pages to other, strips their query and hash, and rejects odd releases", () => {
    assert.equal(normalizePage("/app?board=1#/s/abc"), "/app");
    assert.equal(normalizePage("/templates/flowchart/"), "/templates/flowchart");
    assert.equal(normalizePage("/admin/secret"), "other");
    assert.equal(sanitizeErrorReport({ message: "x", release: "<script>" }).release, "unknown");
  });

  it("gives one bug the same fingerprint when only numbers change, and different bugs different ones", () => {
    const a = sanitizeErrorReport({ message: "index 41 out of range", stack: "at f (https://x.test/a.js:1:2)" });
    const b = sanitizeErrorReport({ message: "index 42 out of range", stack: "at f (https://x.test/a.js:1:2)" });
    const c = sanitizeErrorReport({ message: "other failure", stack: "at f (https://x.test/a.js:1:2)" });
    assert.equal(a.fingerprint, b.fingerprint);
    assert.notEqual(a.fingerprint, c.fingerprint);
  });

  it("rejects a missing message and wrongly typed fields", () => {
    for (const body of [{}, { message: "" }, { message: 5 }, { message: "x", line: "3" }, { message: "x", stack: ["a"] }, { message: "x".repeat(ERROR_LIMITS.rawField + 1) }]) {
      assert.throws(() => sanitizeErrorReport(body), { code: "invalid_field" });
    }
  });
});

describe("count page allow-list", () => {
  it("lists exactly the pages the website and editor serve", async () => {
    const site = new URL("../../site/", import.meta.url);
    const html = async (dir: string) => (await readdir(new URL(dir, site))).filter((f) => f.endsWith(".html")).map((f) => f.slice(0, -5));
    const pages = new Set(["/app"]);
    for (const name of await html("./")) pages.add(name === "index" ? "/" : `/${name}`);
    for (const name of await html("templates/")) pages.add(`/templates/${name}`);
    for (const name of await html("docs/")) pages.add(`/docs/${name}`);
    assert.deepEqual([...COUNT_PAGES].sort(), [...pages].sort());
  });
});

describe("count and error endpoints without a database", () => {
  const agent = () => new Agent(offline.app);

  it("accept and drop requests that carry Sec-GPC: 1 or DNT: 1 without touching the database", async () => {
    const optOuts: Record<string, string>[] = [{ "Sec-GPC": "1" }, { DNT: "1" }];
    for (const headers of optOuts) {
      assert.equal((await agent().call("POST", "/api/count", { event: "page_view", page: "/" }, { headers })).status, 204);
      assert.equal((await agent().call("POST", "/api/errors", { message: "boom" }, { headers })).status, 204);
    }
  });

  it("reject events and pages outside the allow-list before any database work", async () => {
    for (const body of [{ event: "click", page: "/" }, { event: "page_view", page: "/admin" }, { event: "page_view" }, { event: ["page_view"], page: "/" }, {}]) {
      const reply = await agent().call("POST", "/api/count", body);
      assert.equal(reply.status, 400, reply.text);
      assert.equal(errorOf(reply).code, "invalid_field");
    }
  });

  it("reject oversize bodies with 413", async () => {
    const count = await agent().call("POST", "/api/count", { event: "page_view", page: "/", pad: "x".repeat(2000) });
    assert.equal(count.status, 413);
    const errors = await agent().call("POST", "/api/errors", { message: "x", stack: "y".repeat(60_000) });
    assert.equal(errors.status, 413);
  });

  it("keep the CSRF rules: a foreign origin is refused", async () => {
    const reply = await agent().call("POST", "/api/count", { event: "page_view", page: "/" }, { headers: { Origin: "https://evil.example" } });
    assert.equal(reply.status, 403);
  });
});

describe("server error logging", () => {
  // Only execute is reached on this path; a thrown TypeError is what an unexpected bug looks like.
  const broken = { execute: async () => { throw new TypeError("unexpected"); } } as unknown as Db;
  const { app, logs } = appWith(broken);

  it("gives every log line for a 500 the response's request id, and never an account id for counts", async () => {
    const agent = new Agent(app);
    agent.cookie = SESSION_TOKEN;
    const reply = await agent.call("POST", "/api/count", { event: "page_view", page: "/" });
    assert.equal(reply.status, 500);
    const requestId = reply.headers.get("X-Request-Id");
    const lines = logs.filter((l) => l.requestId === requestId);
    assert.deepEqual(lines.map((l) => l.event).sort(), ["request", "unhandled_error"]);
    assert.ok(logs.every((l) => l.requestId === requestId));
    assert.equal(lines.find((l) => l.event === "request")?.userId, null);
    assert.ok(!JSON.stringify(logs).includes(SESSION_TOKEN));
  });
});
