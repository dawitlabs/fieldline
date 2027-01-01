import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { SHARE_QUOTA } from "../../server/shares.ts";
import { type Agent, board, errorOf, ORIGIN, type Reply, signUp, skipWithoutDatabase, startTestApp, type TestApp } from "./harness.ts";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const MARKER = "board-content-marker-7f3a";

type Created = { id: string; token: string; url: string; expiresAt: string | null };

describe("shares", { skip: skipWithoutDatabase }, () => {
  let t: TestApp;
  let alice: Agent;
  let bob: Agent;
  const tokens: string[] = [];

  before(async () => {
    t = await startTestApp();
    alice = t.agent();
    bob = t.agent();
    await signUp(alice);
    await signUp(bob);
  });
  after(async () => {
    await t?.stop();
  });

  async function create(agent: Agent, document: unknown = board(2, MARKER), extra: Record<string, unknown> = {}): Promise<Created> {
    const reply = await agent.call("POST", "/api/shares", { title: "Architecture", document, ...extra });
    assert.equal(reply.status, 201, reply.text);
    const created = reply.body as Created;
    tokens.push(created.token);
    return created;
  }

  const view = (token: unknown, agent = t.agent()) => agent.call("POST", "/api/shares/view", { token });

  function assertNotFound(reply: Reply): void {
    assert.equal(reply.status, 404, reply.text);
    const { code, message } = errorOf(reply);
    assert.deepEqual({ code, message }, { code: "not_found", message: "Not found." });
  }

  describe("create and view", () => {
    it("returns the raw token once and stores only its SHA-256", async () => {
      const created = await create(alice);
      assert.match(created.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(created.url, `${ORIGIN}/app#/s/${created.token}`);
      assert.equal(created.expiresAt, null);
      const rows = await t.query<Record<string, unknown>>("select * from share where id = $1", [created.id]);
      assert.equal(rows[0]?.token_hash, sha256(created.token));
      assert.equal(JSON.stringify(rows).includes(created.token), false);
    });

    it("lets anyone with the token view the board without a session", async () => {
      const created = await create(alice);
      const reply = await view(created.token);
      assert.equal(reply.status, 200);
      const body = reply.body as { title: string; document: { elements: { text: string }[] }; updatedAt: string };
      assert.equal(body.title, "Architecture");
      assert.equal(body.document.elements[0]?.text, MARKER);
      assert.ok(!Number.isNaN(Date.parse(body.updatedAt)));
    });

    it("strips image data and unknown keys before storing", async () => {
      const document = { ...board(1), assets: [{ id: "a_0123456789abcdef", mime: "image/png", width: 2, height: 2, bytes: 9, name: "p.png", data: "data:image/png;base64,iVBORw0KGgo=" }], assetData: { a_0123456789abcdef: "data:image/png;base64,iVBORw0KGgo=" } };
      const created = await create(alice, document);
      const [row] = await t.query<{ document: unknown }>("select document from share where id = $1", [created.id]);
      assert.equal(JSON.stringify(row?.document).includes("base64"), false);
      assert.equal(JSON.stringify(row?.document).includes("assetData"), false);
    });

    it("requires a session to create, list, update or revoke", async () => {
      const anonymous = t.agent();
      const created = await create(alice);
      for (const [method, path] of [["POST", "/api/shares"], ["GET", "/api/shares"], ["PUT", `/api/shares/${created.id}`], ["DELETE", `/api/shares/${created.id}`]] as const) {
        const reply = await anonymous.call(method, path, method === "GET" ? undefined : { title: "hijack", document: board(1) });
        assert.equal(reply.status, 401, `${method} ${path}`);
        assert.equal(errorOf(reply).code, "unauthorized");
      }
      assert.equal(((await view(created.token)).body as { title: string }).title, "Architecture");
    });
  });

  describe("ownership", () => {
    it("never shows, updates or revokes another user's share, and answers 404 as if it did not exist", async () => {
      const created = await create(alice);
      const list = (await bob.call("GET", "/api/shares")).body as { shares: { id: string }[] };
      assert.equal(list.shares.some((s) => s.id === created.id), false);
      const missing = `${randomBytes(4).toString("hex")}-0000-4000-8000-000000000000`;
      for (const id of [created.id, missing, "not-a-uuid", "../shares"]) {
        assertNotFound(await bob.call("PUT", `/api/shares/${encodeURIComponent(id)}`, { title: "mine now" }));
        assertNotFound(await bob.call("DELETE", `/api/shares/${encodeURIComponent(id)}`));
      }
      const still = (await view(created.token)).body as { title: string };
      assert.equal(still.title, "Architecture");
    });

    it("lists only the owner's shares with the contract's fields", async () => {
      const created = await create(bob);
      const list = (await bob.call("GET", "/api/shares")).body as { shares: Record<string, unknown>[] };
      const item = list.shares.find((s) => s.id === created.id);
      assert.ok(item);
      assert.deepEqual(Object.keys(item).sort(), ["bytes", "createdAt", "elementCount", "expiresAt", "id", "revoked", "title", "updatedAt"]);
      assert.equal(item.elementCount, 2);
      assert.equal(item.revoked, false);
    });
  });

  describe("update, revoke and expiry", () => {
    it("updates the title, snapshot and expiry", async () => {
      const created = await create(alice);
      const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
      const reply = await alice.call("PUT", `/api/shares/${created.id}`, { title: "v2", document: board(5), expiresAt });
      assert.equal(reply.status, 200, reply.text);
      const body = reply.body as { title: string; elementCount: number; expiresAt: string };
      assert.deepEqual([body.title, body.elementCount, body.expiresAt], ["v2", 5, expiresAt]);
      const viewed = (await view(created.token)).body as { title: string; document: { elements: unknown[] } };
      assert.equal(viewed.document.elements.length, 5);
      for (const bad of ["yesterday", new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 400 * 86_400_000).toISOString(), 5]) {
        assert.equal(errorOf(await alice.call("PUT", `/api/shares/${created.id}`, { expiresAt: bad })).code, "invalid_expiry");
      }
    });

    it("answers 404 for revoked, expired and unknown tokens alike", async () => {
      const revoked = await create(alice);
      assert.equal((await alice.call("DELETE", `/api/shares/${revoked.id}`)).status, 204);
      const expired = await create(alice);
      await t.query("update share set expires_at = now() - interval '1 second' where id = $1", [expired.id]);
      for (const token of [revoked.token, expired.token, randomBytes(32).toString("base64url"), "short", 42, null]) assertNotFound(await view(token));
    });

    it("clears a revoked share's document, keeps it listed as revoked, and refuses to update it", async () => {
      const created = await create(alice);
      await alice.call("DELETE", `/api/shares/${created.id}`);
      const [row] = await t.query<{ document: unknown; revoked_at: Date | null }>("select document, revoked_at from share where id = $1", [created.id]);
      assert.equal(row?.document, null);
      assert.ok(row?.revoked_at);
      const list = (await alice.call("GET", "/api/shares")).body as { shares: { id: string; revoked: boolean }[] };
      assert.equal(list.shares.find((s) => s.id === created.id)?.revoked, true);
      assertNotFound(await alice.call("PUT", `/api/shares/${created.id}`, { title: "back" }));
      assert.equal((await alice.call("DELETE", `/api/shares/${created.id}`)).status, 204);
    });
  });

  describe("limits and hostile input", () => {
    it("rejects malformed and hostile bodies with 4xx, never 5xx", async () => {
      const erin = t.agent();
      await signUp(erin);
      const cases: [string | undefined, unknown, number][] = [
        ["{not json", undefined, 400],
        ["[1,2]", undefined, 400],
        [undefined, { title: "x" }, 422],
        [undefined, { title: "x", document: "board" }, 422],
        [undefined, { title: "x", document: { elements: [{ id: "a", type: "rect", x: Number.MAX_VALUE, y: 0, w: 1, h: 1 }] } }, 422],
        [undefined, { title: 7, document: board(1) }, 400],
        [undefined, { title: "x".repeat(201), document: board(1) }, 400],
        [`{"title":"x","document":{"elements":[{"id":"d","type":"acme:x","x":0,"y":0,"w":1,"h":1,"data":${"[".repeat(20_000)}${"]".repeat(20_000)}}]}}`, undefined, 201],
      ];
      for (const [rawBody, body, status] of cases) {
        const reply = await erin.call("POST", "/api/shares", body, rawBody === undefined ? {} : { rawBody });
        assert.equal(reply.status, status, `${rawBody?.slice(0, 40) ?? JSON.stringify(body).slice(0, 80)} -> ${reply.text.slice(0, 200)}`);
      }
    });

    it("rejects boards over 4 MiB or 20,000 elements with 413", async () => {
      const frank = t.agent();
      await signUp(frank);
      const big = await frank.call("POST", "/api/shares", { title: "big", document: board(90, "x".repeat(49_000)) });
      assert.equal(big.status, 413);
      assert.equal(errorOf(big).code, "document_too_large");
      const many = await frank.call("POST", "/api/shares", { title: "many", document: board(20_001) });
      assert.equal(errorOf(many).code, "document_too_large");
    });

    it("enforces 50 active shares and 20 MB per account", async () => {
      const carol = t.agent();
      const { username } = await signUp(carol);
      const [user] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
      await t.query(
        `insert into share (owner_id, token_hash, title, document, bytes, element_count)
         select $1, md5(random()::text) || g, 'filler', '{}'::jsonb, 1000, 1 from generate_series(1, $2::int) g`,
        [user?.id, SHARE_QUOTA.active],
      );
      assert.equal(errorOf(await carol.call("POST", "/api/shares", { document: board(1) })).code, "share_limit_reached");
      await t.query("update share set revoked_at = now() where owner_id = $1 and title = 'filler' and ctid in (select ctid from share where owner_id = $1 and title = 'filler' limit 1)", [user?.id]);
      await t.query("update share set bytes = $2 where owner_id = $1 and revoked_at is null", [user?.id, Math.floor(SHARE_QUOTA.bytes / (SHARE_QUOTA.active - 1))]);
      assert.equal(errorOf(await carol.call("POST", "/api/shares", { document: board(1) })).code, "storage_limit_reached");
      await t.query("update share set bytes = 10 where owner_id = $1", [user?.id]);
      assert.equal((await carol.call("POST", "/api/shares", { document: board(1) })).status, 201);
    });

    it("rate limits share writes per user and share views per IP", async () => {
      const dave = t.agent();
      await signUp(dave);
      let last: Reply | undefined;
      for (let i = 0; i < 31; i++) last = await dave.call("DELETE", "/api/shares/00000000-0000-4000-8000-000000000000");
      assert.equal(last?.status, 429);
      const viewer = t.agent();
      const statuses: number[] = [];
      for (let i = 0; i < 61; i++) statuses.push((await view("x", viewer)).status);
      assert.equal(statuses.filter((s) => s === 404).length, 60);
      assert.equal(statuses.at(-1), 429);
    });
  });

  it("never logs share tokens or board contents", () => {
    const all = JSON.stringify(t.logs);
    assert.equal(all.includes(MARKER), false);
    for (const token of tokens) assert.equal(all.includes(token), false);
    assert.ok(t.logs.some((l) => l.route === "/api/shares/view"));
  });
});
