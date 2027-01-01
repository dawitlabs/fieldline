import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { signRequest, verifyRequest, verifyTicket } from "../../realtime/src/hmac.js";
import { createApp } from "../../server/app.ts";
import { HISTORY_KEEP } from "../../server/boards.ts";
import { createServices } from "../../server/services.ts";
import {
  type Agent,
  Agent as AgentClass,
  board,
  errorOf,
  ORIGIN,
  type Reply,
  REALTIME_URL,
  realtimeStub,
  signUp,
  skipWithoutDatabase,
  startTestApp,
  TEST_SCRYPT,
  type TestApp,
  TICKET_SECRET,
  WRITEBACK_SECRET,
} from "./harness.ts";

type Summary = { id: string; title: string; role: string; owner: string; version: number; elementCount: number };
type Member = { agent: Agent; username: string; id: string };

describe("cloud boards", { skip: skipWithoutDatabase }, () => {
  let t: TestApp;
  let stub: ReturnType<typeof realtimeStub>;
  let owner: Member;
  let viewer: Member;
  let commenter: Member;
  let editor: Member;
  let stranger: Member;
  let boardId: string;

  async function user(): Promise<Member> {
    const agent = t.agent();
    const { username } = await signUp(agent);
    const [row] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
    assert.ok(row);
    return { agent, username, id: row.id };
  }

  async function create(agent: Agent, document: unknown = board(3), title = "Cloud board"): Promise<Summary> {
    const reply = await agent.call("POST", "/api/boards", { title, document });
    assert.equal(reply.status, 201, reply.text);
    return reply.body as Summary;
  }

  async function addMember(id: string, member: Member, role: string): Promise<void> {
    assert.equal((await owner.agent.call("POST", `/api/boards/${id}/invitations`, { username: member.username, role })).status, 202);
    const list = (await member.agent.call("GET", "/api/invitations")).body as { invitations: { id: string; boardId: string }[] };
    const invitation = list.invitations.find((i) => i.boardId === id);
    assert.ok(invitation, "the invitee sees the invitation");
    assert.equal((await member.agent.call("POST", `/api/invitations/${invitation.id}/accept`)).status, 200);
  }

  async function version(agent: Agent, id = boardId): Promise<number> {
    return ((await agent.call("GET", `/api/boards/${id}`)).body as { version: number }).version;
  }

  const put = async (agent: Agent, id: string, document: unknown, baseVersion?: number): Promise<Reply> =>
    agent.call("PUT", `/api/boards/${id}`, { document, baseVersion: baseVersion ?? (await version(owner.agent, id)) });

  before(async () => {
    stub = realtimeStub();
    t = await startTestApp({ services: { realtime: stub.realtime } });
    [owner, viewer, commenter, editor, stranger] = [await user(), await user(), await user(), await user(), await user()];
    boardId = (await create(owner.agent)).id;
    await addMember(boardId, viewer, "viewer");
    await addMember(boardId, commenter, "commenter");
    await addMember(boardId, editor, "editor");
  });
  after(async () => {
    await t?.stop();
  });

  describe("create, list, read", () => {
    it("uploads one board and lists it for the owner and every member with their role", async () => {
      const created = await create(owner.agent, board(2), "Payments");
      assert.equal(created.role, "owner");
      assert.equal(created.version, 1);
      assert.equal(created.elementCount, 2);
      const list = (await owner.agent.call("GET", "/api/boards")).body as { boards: Summary[] };
      assert.ok(list.boards.some((b) => b.id === created.id && b.title === "Payments"));
      const memberList = (await viewer.agent.call("GET", "/api/boards")).body as { boards: Summary[] };
      assert.deepEqual(memberList.boards.map((b) => [b.id, b.role, b.owner]), [[boardId, "viewer", owner.username]]);
      const read = (await viewer.agent.call("GET", `/api/boards/${boardId}`)).body as { document: { elements: unknown[] }; realtimeClock: number; role: string };
      assert.equal(read.document.elements.length, 3);
      assert.equal(read.realtimeClock, 0);
      assert.equal(read.role, "viewer");
    });

    it("requires a session for every route", async () => {
      const anonymous = t.agent();
      for (const [method, path] of [["GET", "/api/boards"], ["POST", "/api/boards"], ["GET", `/api/boards/${boardId}`], ["PUT", `/api/boards/${boardId}`], ["POST", `/api/boards/${boardId}/ticket`], ["GET", "/api/notifications"], ["GET", "/api/invitations"]] as const) {
        const reply = await anonymous.call(method, path, method === "GET" ? undefined : { document: board(1), baseVersion: 1 });
        assert.equal(reply.status, 401, `${method} ${path}`);
      }
    });
  });

  describe("role boundaries", () => {
    it("gives non-members the same 404 as a missing board on every board route", async () => {
      const missing = "00000000-0000-4000-8000-000000000000";
      for (const id of [boardId, missing, "not-a-uuid"]) {
        for (const [method, path, body] of [
          ["GET", `/api/boards/${id}`],
          ["PUT", `/api/boards/${id}`, { document: board(1), baseVersion: 1 }],
          ["DELETE", `/api/boards/${id}`],
          ["GET", `/api/boards/${id}/members`],
          ["POST", `/api/boards/${id}/invitations`, { username: viewer.username, role: "editor" }],
          ["PATCH", `/api/boards/${id}/members/${viewer.id}`, { role: "editor" }],
          ["DELETE", `/api/boards/${id}/members/${viewer.id}`],
          ["GET", `/api/boards/${id}/comments`],
          ["POST", `/api/boards/${id}/comments`, { body: "hello" }],
          ["GET", `/api/boards/${id}/versions`],
          ["POST", `/api/boards/${id}/ticket`],
        ] as const) {
          const reply = await stranger.agent.call(method, path, body);
          assert.equal(reply.status, 404, `${method} ${path}: ${reply.text}`);
          assert.equal(errorOf(reply).code, "not_found");
        }
      }
    });

    it("viewer reads but cannot write, comment, invite, manage members or delete", async () => {
      assert.equal((await viewer.agent.call("GET", `/api/boards/${boardId}/comments`)).status, 200);
      assert.equal((await viewer.agent.call("GET", `/api/boards/${boardId}/versions`)).status, 200);
      assert.equal((await viewer.agent.call("GET", `/api/boards/${boardId}/members`)).status, 200);
      for (const reply of [
        await put(viewer.agent, boardId, board(4)),
        await viewer.agent.call("POST", `/api/boards/${boardId}/comments`, { body: "hi" }),
        await viewer.agent.call("POST", `/api/boards/${boardId}/invitations`, { username: stranger.username, role: "viewer" }),
        await viewer.agent.call("PATCH", `/api/boards/${boardId}/members/${commenter.id}`, { role: "viewer" }),
        await viewer.agent.call("DELETE", `/api/boards/${boardId}/members/${commenter.id}`),
        await viewer.agent.call("DELETE", `/api/boards/${boardId}`),
      ]) {
        assert.equal(reply.status, 403, reply.text);
        assert.equal(errorOf(reply).code, "insufficient_role");
      }
    });

    it("commenter comments but cannot write the document", async () => {
      assert.equal((await commenter.agent.call("POST", `/api/boards/${boardId}/comments`, { body: "Looks good" })).status, 201);
      const reply = await put(commenter.agent, boardId, board(4));
      assert.equal(reply.status, 403);
      assert.equal(errorOf(reply).code, "insufficient_role");
    });

    it("editor writes but cannot invite, change roles, remove others or delete", async () => {
      assert.equal((await put(editor.agent, boardId, board(4))).status, 200);
      for (const reply of [
        await editor.agent.call("POST", `/api/boards/${boardId}/invitations`, { username: stranger.username, role: "viewer" }),
        await editor.agent.call("PATCH", `/api/boards/${boardId}/members/${viewer.id}`, { role: "editor" }),
        await editor.agent.call("DELETE", `/api/boards/${boardId}/members/${viewer.id}`),
        await editor.agent.call("DELETE", `/api/boards/${boardId}`),
      ]) assert.equal(reply.status, 403, reply.text);
    });

    it("only the owner sees pending invitations in the member list", async () => {
      assert.equal((await owner.agent.call("POST", `/api/boards/${boardId}/invitations`, { username: stranger.username, role: "viewer" })).status, 202);
      const asOwner = (await owner.agent.call("GET", `/api/boards/${boardId}/members`)).body as { invitations: { username: string }[]; members: { username: string; role: string }[] };
      assert.ok(asOwner.invitations.some((i) => i.username === stranger.username));
      assert.deepEqual(asOwner.members.map((m) => m.role).sort(), ["commenter", "editor", "viewer"]);
      const asEditor = (await editor.agent.call("GET", `/api/boards/${boardId}/members`)).body as { invitations: unknown[] };
      assert.deepEqual(asEditor.invitations, []);
    });
  });

  describe("saving with baseVersion", () => {
    it("answers a stale baseVersion with 409 version_conflict and the current version", async () => {
      const current = await version(owner.agent);
      assert.equal((await put(editor.agent, boardId, board(5), current)).status, 200);
      const stale = await put(owner.agent, boardId, board(6), current);
      assert.equal(stale.status, 409);
      const error = errorOf(stale) as { code: string; currentVersion?: number };
      assert.equal(error.code, "version_conflict");
      assert.equal(error.currentVersion, current + 1);
      assert.equal(await version(owner.agent), current + 1, "the stale write changed nothing");
    });

    it("refuses a missing or invalid baseVersion", async () => {
      for (const baseVersion of [undefined, 0, -1, 1.5, "3"]) {
        const reply = await owner.agent.call("PUT", `/api/boards/${boardId}`, { document: board(1), baseVersion });
        assert.equal(reply.status, 400, String(baseVersion));
      }
    });

    it("rejects boards over 4 MiB or 20,000 elements with 413 on create and save", async () => {
      for (const document of [board(90, "x".repeat(49_000)), board(20_001)]) {
        const created = await owner.agent.call("POST", "/api/boards", { title: "big", document });
        assert.equal(created.status, 413);
        assert.equal(errorOf(created).code, "document_too_large");
        const saved = await put(owner.agent, boardId, document);
        assert.equal(saved.status, 413);
      }
    });

    it("strips image data before storing", async () => {
      const document = { ...board(1), assets: [{ id: "a_0123456789abcdef", mime: "image/png", width: 2, height: 2, bytes: 9, name: "p.png", data: "data:image/png;base64,iVBORw0KGgo=" }] };
      const created = await create(owner.agent, document);
      const [row] = await t.query<{ document: unknown }>("select document from board where id = $1", [created.id]);
      assert.equal(JSON.stringify(row?.document).includes("base64"), false);
    });
  });

  describe("cloud history", () => {
    it("stores every accepted write and keeps the newest 50; an old version restores as a new one", { timeout: 300_000 }, async () => {
      const { id } = await create(owner.agent, board(1), "History");
      let current = 1;
      for (let i = 0; i < HISTORY_KEEP + 2; i++) {
        const reply = await put(owner.agent, id, board(1, `step ${i}`), current);
        assert.equal(reply.status, 200, reply.text);
        current = (reply.body as Summary).version;
      }
      assert.equal(current, HISTORY_KEEP + 3);
      assert.equal((await viewer.agent.call("GET", `/api/boards/${id}/versions`)).status, 404, "a member of another board cannot list it");
      const versions = ((await owner.agent.call("GET", `/api/boards/${id}/versions`)).body as { versions: { id: string; version: number; createdBy: string }[] }).versions;
      assert.equal(versions.length, HISTORY_KEEP);
      assert.equal(versions[0]?.version, current);
      assert.equal(versions.at(-1)?.version, current - HISTORY_KEEP + 1);
      assert.equal(versions[0]?.createdBy, owner.username);
      const [{ n } = { n: -1 }] = await t.query<{ n: number }>("select count(*)::int as n from board_version where board_id = $1", [id]);
      assert.equal(n, HISTORY_KEEP);

      const oldest = versions.at(-1);
      assert.ok(oldest);
      const read = (await owner.agent.call("GET", `/api/boards/${id}/versions/${oldest.id}`)).body as { document: { elements: { text: string }[] } };
      const restored = await put(owner.agent, id, read.document, current);
      assert.equal(restored.status, 200);
      const now = (await owner.agent.call("GET", `/api/boards/${id}`)).body as { version: number; document: { elements: { text: string }[] } };
      assert.equal(now.version, current + 1);
      assert.equal(now.document.elements[0]?.text, read.document.elements[0]?.text);
      assert.equal((await owner.agent.call("GET", `/api/boards/${boardId}/versions/${oldest.id}`)).status, 404, "a version id only opens under its own board");
    });
  });

  describe("room tickets", () => {
    it("signs a 60-second ticket with the caller's role; the owner gets editor", async () => {
      for (const [member, role] of [[owner, "editor"], [viewer, "viewer"], [commenter, "commenter"], [editor, "editor"]] as const) {
        const reply = await member.agent.call("POST", `/api/boards/${boardId}/ticket`);
        assert.equal(reply.status, 200, reply.text);
        assert.equal(reply.headers.get("Cache-Control"), "no-store");
        const { ticket } = reply.body as { ticket: string };
        const result = await verifyTicket(TICKET_SECRET, ticket, { boardId });
        assert.equal(result.ok, true);
        const claims = (result as { claims: { board: string; sub: string; name: string; role: string; iat: number; exp: number } }).claims;
        assert.deepEqual([claims.board, claims.sub, claims.name, claims.role], [boardId, member.id, member.username, role]);
        assert.equal(claims.exp - claims.iat, 60);
        const later = await verifyTicket(TICKET_SECRET, ticket, { boardId, now: Date.now() + 70_000 });
        assert.deepEqual(later, { ok: false, code: "ticket_expired" });
        assert.deepEqual(await verifyTicket(`${TICKET_SECRET}x`, ticket, { boardId }), { ok: false, code: "bad_ticket" });
      }
      assert.equal(t.logs.some((l) => JSON.stringify(l).includes("v1.")), false, "tickets are never logged");
    });

    it("answers 503 when no ticket secret is configured", async () => {
      const app = createApp(createServices({ db: t.db, log: () => undefined, scrypt: TEST_SCRYPT, breachCheck: async () => "clean", appOrigin: ORIGIN, secret: "s".repeat(32) }));
      const agent = new AgentClass(app);
      agent.cookie = owner.agent.cookie;
      const reply = await agent.call("POST", `/api/boards/${boardId}/ticket`);
      assert.equal(reply.status, 503);
      assert.equal(errorOf(reply).code, "realtime_unavailable");
    });
  });

  describe("realtime write-back", () => {
    const path = (id: string) => `/api/internal/realtime/boards/${id}`;
    const signed = async (method: "GET" | "PUT", id: string, body?: unknown, secret = WRITEBACK_SECRET): Promise<Reply> => {
      const text = body === undefined ? "" : JSON.stringify(body);
      const signature = await signRequest(secret, { method, path: path(id), body: text });
      return t.agent().call(method, path(id), undefined, { ...(method === "GET" ? {} : { rawBody: text }), headers: { Origin: "", "X-Fieldline-Signature": signature } });
    };

    it("loads the stored board with its version", async () => {
      const reply = await signed("GET", boardId);
      assert.equal(reply.status, 200, reply.text);
      const body = reply.body as { version: number; document: { elements: unknown[] } };
      assert.equal(body.version, await version(owner.agent));
      assert.ok(Array.isArray(body.document.elements));
      assert.equal((await signed("GET", boardId, undefined, `${WRITEBACK_SECRET}x`)).status, 401);
    });

    it("stores a newer clock as a new version, keeps id and createdAt, and ignores clocks that are not newer", async () => {
      const { id } = await create(owner.agent, board(2), "Live");
      const [before] = await t.query<{ document: { meta: { id: string; createdAt: number } } }>("select document from board where id = $1", [id]);
      const doc = (title: string, n: number) => ({ meta: { title, background: "#1b1c20" }, elements: board(n).elements, assets: [] });
      const first = await signed("PUT", id, { boardId: id, clock: 10, document: doc("Live edit", 4) });
      assert.equal(first.status, 200, first.text);
      assert.deepEqual(first.body, { version: 2 });
      const [row] = await t.query<{ title: string; realtime_clock: string; document: { meta: { id: string; createdAt: number; background: string }; elements: unknown[] } }>("select title, realtime_clock, document from board where id = $1", [id]);
      assert.equal(row?.title, "Live edit");
      assert.equal(Number(row?.realtime_clock), 10);
      assert.equal(row?.document.elements.length, 4);
      assert.equal(row?.document.meta.background, "#1b1c20");
      assert.equal(row?.document.meta.id, before?.document.meta.id);
      assert.equal(row?.document.meta.createdAt, before?.document.meta.createdAt);
      const [history] = await t.query<{ created_by: string | null }>("select created_by from board_version where board_id = $1 and version = 2", [id]);
      assert.equal(history?.created_by, null);

      for (const clock of [10, 9, 0]) {
        const replay = await signed("PUT", id, { boardId: id, clock, document: doc(`stale ${clock}`, 1) });
        assert.deepEqual([replay.status, replay.body], [200, { version: 2 }], `clock ${clock} changes nothing`);
      }
      assert.equal((await t.query<{ title: string }>("select title from board where id = $1", [id]))[0]?.title, "Live edit");
      const newer = await signed("PUT", id, { boardId: id, clock: 11, document: doc("Newer", 1) });
      assert.deepEqual(newer.body, { version: 3 });
      const client = (await owner.agent.call("GET", `/api/boards/${id}`)).body as { realtimeClock: number; version: number };
      assert.deepEqual([client.realtimeClock, client.version], [11, 3]);
    });

    it("refuses a mismatched board id, a bad clock and an invalid document", async () => {
      const doc = { meta: { title: "x" }, elements: [], assets: [] };
      assert.equal((await signed("PUT", boardId, { boardId: "00000000-0000-4000-8000-000000000000", clock: 99, document: doc })).status, 400);
      assert.equal((await signed("PUT", boardId, { boardId, clock: -1, document: doc })).status, 400);
      assert.equal((await signed("PUT", boardId, { boardId, clock: 99, document: { elements: "nope" } })).status, 422);
    });

    it("answers 410 only for a deleted board and 404 for one that never existed; deletion closes the room", async () => {
      const { id } = await create(owner.agent, board(1), "Doomed");
      await addMember(id, viewer, "viewer");
      stub.calls.length = 0;
      assert.equal((await owner.agent.call("DELETE", `/api/boards/${id}`)).status, 204);
      await stub.flush();
      assert.equal(stub.calls.length, 1);
      const call = stub.calls[0];
      assert.ok(call);
      const revokePath = `/internal/rooms/${id}/revoke`;
      assert.equal(call.url, `${REALTIME_URL}${revokePath}`);
      assert.deepEqual(call.body, { deleted: true });
      assert.equal(await verifyRequest(WRITEBACK_SECRET, call.signature, { method: "POST", path: revokePath, body: JSON.stringify(call.body) }), true);

      assert.equal((await signed("GET", id)).status, 410);
      assert.equal((await signed("PUT", id, { boardId: id, clock: 50, document: { meta: { title: "x" }, elements: [], assets: [] } })).status, 410);
      assert.equal((await owner.agent.call("GET", `/api/boards/${id}`)).status, 404);
      assert.equal((await viewer.agent.call("GET", `/api/boards/${id}`)).status, 404);
      const [counts] = await t.query<Record<string, number>>(
        `select (select count(*)::int from board_member where board_id = $1) as members, (select count(*)::int from board_version where board_id = $1) as versions, (select count(*)::int from board where id = $1 and document is null) as cleared`,
        [id],
      );
      assert.deepEqual(counts, { members: 0, versions: 0, cleared: 1 });
      const missing = "00000000-0000-4000-8000-000000000001";
      assert.equal((await signed("GET", missing)).status, 404);
    });

    it("tells the room when a member is removed or their role changes", async () => {
      const { id } = await create(owner.agent, board(1), "Roles");
      await addMember(id, commenter, "commenter");
      stub.calls.length = 0;
      assert.equal((await owner.agent.call("PATCH", `/api/boards/${id}/members/${commenter.id}`, { role: "editor" })).status, 200);
      assert.equal((await put(commenter.agent, id, board(2))).status, 200, "the new role takes effect at once");
      assert.equal((await owner.agent.call("DELETE", `/api/boards/${id}/members/${commenter.id}`)).status, 204);
      assert.equal((await commenter.agent.call("GET", `/api/boards/${id}`)).status, 404);
      await stub.flush();
      assert.deepEqual(stub.calls.map((c) => c.body), [{ userId: commenter.id }, { userId: commenter.id }]);
    });

    it("never blocks or fails the API response when the room cannot be reached", async () => {
      const logs: Record<string, unknown>[] = [];
      const { createRealtime } = await import("../../server/realtime.ts");
      let release: () => void = () => undefined;
      const hanging = new Promise<void>((resolve) => {
        release = resolve;
      });
      const realtime = createRealtime({
        ticketSecret: TICKET_SECRET,
        writebackSecret: WRITEBACK_SECRET,
        log: (e) => logs.push(e),
        fetch: async () => {
          await hanging;
          throw new TypeError("fetch failed");
        },
        defer: () => undefined,
      });
      const started = Date.now();
      realtime.revoke(boardId, { all: true }, "req-1");
      assert.ok(Date.now() - started < 50);
      release();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(logs, [{ event: "realtime.revoke_failed", requestId: "req-1", boardId, name: "TypeError" }]);
    });
  });
});
