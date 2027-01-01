import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { pruneExpired } from "../../server/maintenance.ts";
import { ERROR_LIMITS, OPS_RATE_RULES } from "../../server/ops.ts";
import { errorOf, skipWithoutDatabase, startTestApp, type TestApp } from "./harness.ts";

const SHARE_TOKEN = "q3Zt9xWmK2vB7nLpR4sYcD8fH1jA6eGuT0iOkXwVb5M"; // secret-scan: fake

type CountRow = { day: string; event: string; page: string; count: number };
type ErrorRow = { page: string; release: string; message: string; stack: string; count: number; fingerprint: string };

describe("counts and error reports", { skip: skipWithoutDatabase }, () => {
  let t: TestApp;
  before(async () => {
    t = await startTestApp();
  });
  after(async () => {
    await t?.stop();
  });

  const counts = () => t.query<CountRow>("select day::text, event, page, count from daily_count order by event, page");
  const errors = () => t.query<ErrorRow>("select page, release, message, stack, count, fingerprint from client_error order by id");

  describe("POST /api/count", () => {
    it("increments one row per UTC day, event and page, and stores nothing else", async () => {
      const agent = t.agent();
      for (let i = 0; i < 3; i++) assert.equal((await agent.call("POST", "/api/count", { event: "page_view", page: "/" })).status, 204);
      assert.equal((await agent.call("POST", "/api/count", { event: "editor_open", page: "/app" })).status, 204);
      const [today] = await t.query<{ d: string }>("select ((now() at time zone 'utc')::date)::text as d");
      assert.deepEqual(await counts(), [
        { day: today?.d, event: "editor_open", page: "/app", count: 1 },
        { day: today?.d, event: "page_view", page: "/", count: 3 },
      ]);
      const columns = await t.query<{ column_name: string }>("select column_name from information_schema.columns where table_schema = $1 and table_name = 'daily_count' order by 1", [t.schema]);
      assert.deepEqual(columns.map((c) => c.column_name), ["count", "day", "event", "page"]);
    });

    it("keeps rows out for events and pages outside the allow-list", async () => {
      const before = await counts();
      const reply = await t.agent().call("POST", "/api/count", { event: "purchase", page: "/" });
      assert.equal(errorOf(reply).code, "invalid_field");
      assert.deepEqual(await counts(), before);
    });

    it("drops Sec-GPC and DNT requests without a count or a rate-limit key", async () => {
      const before = await counts();
      const keys = (await t.query<{ n: number }>("select count(*)::int as n from rate_limit"))[0]?.n;
      const agent = t.agent("203.0.113.77");
      assert.equal((await agent.call("POST", "/api/count", { event: "signup", page: "/app" }, { headers: { "Sec-GPC": "1" } })).status, 204);
      assert.equal((await agent.call("POST", "/api/count", { event: "signup", page: "/app" }, { headers: { DNT: "1" } })).status, 204);
      assert.deepEqual(await counts(), before);
      assert.equal((await t.query<{ n: number }>("select count(*)::int as n from rate_limit"))[0]?.n, keys);
    });

    it("rate limits per IP under a keyed hash that never contains the address", async () => {
      const ip = "203.0.113.9";
      const agent = t.agent(ip);
      const statuses: number[] = [];
      // Parallel in small batches to keep the run short; the limit itself is one atomic upsert.
      for (let sent = 0; sent < OPS_RATE_RULES.countPerIp.max; sent += 20) {
        const batch = Array.from({ length: Math.min(20, OPS_RATE_RULES.countPerIp.max - sent) }, () => agent.call("POST", "/api/count", { event: "share_created", page: "/app" }));
        statuses.push(...(await Promise.all(batch)).map((r) => r.status));
      }
      assert.ok(statuses.every((s) => s === 204), statuses.join(","));
      const blocked = await agent.call("POST", "/api/count", { event: "share_created", page: "/app" });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
      assert.equal((await t.agent().call("POST", "/api/count", { event: "share_created", page: "/app" })).status, 204);
      const keys = await t.query<{ key: string }>("select key from rate_limit where key like 'ops:count:%'");
      assert.ok(keys.length >= 2);
      for (const { key } of keys) {
        assert.match(key, /^ops:count:[0-9a-f]{64}$/);
        assert.ok(!key.includes(ip));
      }
    });
  });

  describe("POST /api/errors", () => {
    it("stores a redacted report and counts repeats of the same bug within a day", async () => {
      const agent = t.agent();
      const report = (n: number) => ({
        message: `Share ${SHARE_TOKEN} failed for ada@example.com at item ${n}`,
        source: "https://fieldline.dawit.lol/src/app/app.js?v=9",
        line: 10,
        column: 4,
        stack: `Error: x\n    at open (https://fieldline.dawit.lol/src/app/app.js?v=9:10:4)\n    at file:///home/ada/fieldline/src/main.js:1:1`,
        page: `/app?share=${SHARE_TOKEN}#/s/${SHARE_TOKEN}`,
        release: "0.1.0",
      });
      for (const n of [1, 2, 3]) assert.equal((await agent.call("POST", "/api/errors", report(n))).status, 204);
      const rows = await errors();
      assert.equal(rows.length, 1);
      const [row] = rows;
      assert.equal(row?.count, 3);
      assert.equal(row?.page, "/app");
      assert.equal(row?.release, "0.1.0");
      const stored = JSON.stringify(rows);
      for (const leaked of [SHARE_TOKEN, "ada@example.com", "/home/ada", "v=9", "share="]) assert.ok(!stored.includes(leaked), `${leaked} stored: ${stored}`);
      assert.match(row?.stack ?? "", /app\.js:10:4/);
    });

    it("keeps different bugs apart", async () => {
      const agent = t.agent();
      await agent.call("POST", "/api/errors", { message: "TypeError: a is undefined", page: "/features" });
      await agent.call("POST", "/api/errors", { message: "RangeError: too deep", page: "/features" });
      const rows = (await errors()).filter((r) => r.page === "/features");
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0]?.fingerprint, rows[1]?.fingerprint);
    });

    it("rate limits reports per IP", async () => {
      const agent = t.agent("203.0.113.44");
      const replies = await Promise.all(Array.from({ length: OPS_RATE_RULES.errorPerIp.max }, (_, i) => agent.call("POST", "/api/errors", { message: `flood ${i}`, page: "/pricing" })));
      assert.ok(replies.every((r) => r.status === 204), replies.map((r) => r.status).join(","));
      assert.equal((await agent.call("POST", "/api/errors", { message: "one more", page: "/pricing" })).status, 429);
    });

    it("stops adding new rows at the daily cap but still counts known bugs", async () => {
      await t.query("delete from client_error");
      const agent = t.agent();
      await agent.call("POST", "/api/errors", { message: "known bug", page: "/about" });
      await t.query(
        `insert into client_error (day, release, page, message, stack, count, fingerprint)
         select (now() at time zone 'utc')::date, 'x', 'other', 'filler', '', 1, 'filler-' || g from generate_series(1, $1::int) g`,
        [ERROR_LIMITS.distinctPerDay - 1],
      );
      assert.equal((await agent.call("POST", "/api/errors", { message: "brand new bug", page: "/about" })).status, 204);
      assert.equal((await agent.call("POST", "/api/errors", { message: "known bug", page: "/about" })).status, 204);
      const rows = (await errors()).filter((r) => r.page === "/about");
      assert.deepEqual(rows.map((r) => [r.message, r.count]), [["known bug", 2]]);
    });
  });

  describe("retention", () => {
    it("deletes error reports after 30 days and count rate-limit keys after 10 minutes", async () => {
      await t.query("delete from client_error");
      await t.query(
        `insert into client_error (at, day, release, page, message, stack, count, fingerprint) values
         (now() - interval '31 days', current_date - 31, 'x', 'other', 'old', '', 1, 'old'),
         (now() - interval '29 days', current_date - 29, 'x', 'other', 'recent', '', 1, 'recent')`,
      );
      await t.query(
        `insert into rate_limit (key, window_start, count) values
         ('ops:count:stale', now() - interval '11 minutes', 1), ('ops:error:fresh', now() - interval '1 minute', 1), ('signin:ip:keep', now() - interval '11 minutes', 1)`,
      );
      await pruneExpired(t.db);
      assert.deepEqual((await errors()).map((r) => r.message), ["recent"]);
      const keys = (await t.query<{ key: string }>("select key from rate_limit where key in ('ops:count:stale', 'ops:error:fresh', 'signin:ip:keep') order by key")).map((r) => r.key);
      assert.deepEqual(keys, ["ops:error:fresh", "signin:ip:keep"]);
    });
  });
});
