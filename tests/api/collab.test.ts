import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { type Agent, board, errorOf, GOOD_PASSWORD, realtimeStub, signUp, skipWithoutDatabase, startTestApp, type TestApp, uniqueName } from "./harness.ts";

type Member = { agent: Agent; username: string; id: string };
type Invitation = { id: string; boardId: string; boardTitle: string; role: string; invitedBy: string };
type Notification = { id: string; kind: string; payload: Record<string, unknown>; readAt: string | null };
type Comment = { id: string; elementId: string | null; author: string; mine: boolean; body: string; editedAt: string | null; resolvedAt: string | null };

describe("members, invitations, notifications and comments", { skip: skipWithoutDatabase }, () => {
  let t: TestApp;
  let stub: ReturnType<typeof realtimeStub>;

  before(async () => {
    stub = realtimeStub();
    t = await startTestApp({ services: { realtime: stub.realtime } });
  });
  after(async () => {
    await t?.stop();
  });

  async function user(): Promise<Member> {
    const agent = t.agent();
    const { username } = await signUp(agent);
    const [row] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
    assert.ok(row);
    return { agent, username, id: row.id };
  }

  async function newBoard(owner: Member, title = "Team board"): Promise<string> {
    const reply = await owner.agent.call("POST", "/api/boards", { title, document: board(3) });
    assert.equal(reply.status, 201, reply.text);
    return (reply.body as { id: string }).id;
  }

  const invitations = async (member: Member): Promise<Invitation[]> => ((await member.agent.call("GET", "/api/invitations")).body as { invitations: Invitation[] }).invitations;
  const notifications = async (member: Member) => (await member.agent.call("GET", "/api/notifications")).body as { unread: number; notifications: Notification[] };
  const invite = (owner: Member, boardId: string, username: string, role = "editor") => owner.agent.call("POST", `/api/boards/${boardId}/invitations`, { username, role });

  async function join(owner: Member, boardId: string, member: Member, role: string): Promise<void> {
    assert.equal((await invite(owner, boardId, member.username, role)).status, 202);
    const pending = (await invitations(member)).find((i) => i.boardId === boardId);
    assert.ok(pending);
    assert.equal((await member.agent.call("POST", `/api/invitations/${pending.id}/accept`)).status, 200);
  }

  describe("invitations by username", () => {
    it("answers an unknown username exactly like a known one, so usernames cannot be probed", async () => {
      const owner = await user();
      const invitee = await user();
      const boardId = await newBoard(owner);
      const known = await invite(owner, boardId, invitee.username);
      const unknown = await invite(owner, boardId, uniqueName("nobody"));
      const self = await invite(owner, boardId, owner.username);
      for (const reply of [known, unknown, self]) {
        assert.equal(reply.status, 202);
        assert.equal(reply.text, known.text);
        assert.deepEqual([...reply.headers.keys()].sort(), [...known.headers.keys()].sort());
      }
      const rows = await t.query<{ n: number }>("select count(*)::int as n from invitation where board_id = $1", [boardId]);
      assert.equal(rows[0]?.n, 1, "only the real user got an invitation");
      assert.equal((await invite(owner, boardId, invitee.username, "owner")).status, 400, "owner is not an invitable role");
    });

    it("shows the invitee the invitation and an in-app notification; accepting makes them a member", async () => {
      const owner = await user();
      const invitee = await user();
      const boardId = await newBoard(owner, "Roadmap");
      await invite(owner, boardId, invitee.username, "commenter");
      const [pending] = await invitations(invitee);
      assert.deepEqual(pending && [pending.boardId, pending.boardTitle, pending.role, pending.invitedBy], [boardId, "Roadmap", "commenter", owner.username]);
      const inbox = await notifications(invitee);
      assert.equal(inbox.unread, 1);
      assert.equal(inbox.notifications[0]?.kind, "invitation");
      assert.equal(inbox.notifications[0]?.payload.invitationId, pending?.id);
      assert.equal((await invitee.agent.call("GET", `/api/boards/${boardId}`)).status, 404, "not a member before accepting");

      const accepted = await invitee.agent.call("POST", `/api/invitations/${pending?.id}/accept`);
      assert.deepEqual(accepted.body, { boardId, role: "commenter" });
      assert.equal((await invitee.agent.call("GET", `/api/boards/${boardId}`)).status, 200);
      assert.deepEqual(await invitations(invitee), []);
      assert.equal((await notifications(invitee)).unread, 0, "answering marks the notification read");
      assert.equal((await invitee.agent.call("POST", `/api/invitations/${pending?.id}/accept`)).status, 404, "single use");
      const again = await invite(owner, boardId, invitee.username, "editor");
      assert.equal(again.status, 202);
      assert.deepEqual(await invitations(invitee), [], "members are not invited again");
    });

    it("declines, refuses someone else's invitation, expires, and lets the owner revoke", async () => {
      const owner = await user();
      const invitee = await user();
      const other = await user();
      const boardId = await newBoard(owner);
      await invite(owner, boardId, invitee.username, "viewer");
      const [pending] = await invitations(invitee);
      assert.ok(pending);
      assert.equal((await other.agent.call("POST", `/api/invitations/${pending.id}/accept`)).status, 404);
      assert.equal((await owner.agent.call("POST", `/api/invitations/${pending.id}/accept`)).status, 404);
      assert.equal((await invitee.agent.call("POST", `/api/invitations/${pending.id}/decline`)).status, 204);
      assert.equal((await invitee.agent.call("POST", `/api/invitations/${pending.id}/accept`)).status, 404);
      assert.equal((await invitee.agent.call("GET", `/api/boards/${boardId}`)).status, 404);

      await invite(owner, boardId, invitee.username, "viewer");
      const [second] = await invitations(invitee);
      assert.ok(second);
      await t.query("update invitation set expires_at = now() - interval '1 minute' where id = $1", [second.id]);
      assert.deepEqual(await invitations(invitee), []);
      assert.equal((await invitee.agent.call("POST", `/api/invitations/${second.id}/accept`)).status, 404);

      await invite(owner, boardId, invitee.username, "viewer");
      const [third] = await invitations(invitee);
      assert.ok(third);
      assert.equal((await owner.agent.call("DELETE", `/api/boards/${boardId}/invitations/${third.id}`)).status, 204);
      assert.deepEqual(await invitations(invitee), []);
      assert.equal((await invitee.agent.call("POST", `/api/invitations/${third.id}/accept`)).status, 404);
    });

    it("lets a member leave, and only the owner remove others", async () => {
      const owner = await user();
      const a = await user();
      const b = await user();
      const boardId = await newBoard(owner);
      await join(owner, boardId, a, "editor");
      await join(owner, boardId, b, "editor");
      assert.equal((await a.agent.call("DELETE", `/api/boards/${boardId}/members/${b.id}`)).status, 403);
      assert.equal((await a.agent.call("DELETE", `/api/boards/${boardId}/members/${a.id}`)).status, 204);
      assert.equal((await a.agent.call("GET", `/api/boards/${boardId}`)).status, 404);
      assert.equal((await owner.agent.call("DELETE", `/api/boards/${boardId}/members/${owner.id}`)).status, 404, "the owner is not a member row");
      assert.equal((await owner.agent.call("PATCH", `/api/boards/${boardId}/members/${b.id}`, { role: "admin" })).status, 400);
    });
  });

  describe("notifications", () => {
    it("marks only the caller's own notifications read and validates ids", async () => {
      const owner = await user();
      const invitee = await user();
      const intruder = await user();
      const boardId = await newBoard(owner);
      await invite(owner, boardId, invitee.username);
      const [note] = (await notifications(invitee)).notifications;
      assert.ok(note);
      const foreign = await intruder.agent.call("POST", "/api/notifications/read", { ids: [note.id] });
      assert.deepEqual(foreign.body, { updated: 0 });
      assert.equal((await notifications(invitee)).unread, 1);
      for (const ids of [undefined, [], ["nope"], Array.from({ length: 101 }, () => note.id)]) {
        assert.equal((await invitee.agent.call("POST", "/api/notifications/read", { ids })).status, 400);
      }
      assert.deepEqual((await invitee.agent.call("POST", "/api/notifications/read", { ids: [note.id] })).body, { updated: 1 });
      assert.equal((await notifications(invitee)).unread, 0);
    });
  });

  describe("comments", () => {
    let owner: Member;
    let commenter: Member;
    let commenter2: Member;
    let viewer: Member;
    let boardId: string;

    before(async () => {
      [owner, commenter, commenter2, viewer] = [await user(), await user(), await user(), await user()];
      boardId = await newBoard(owner);
      await join(owner, boardId, commenter, "commenter");
      await join(owner, boardId, commenter2, "commenter");
      await join(owner, boardId, viewer, "viewer");
    });

    const post = (m: Member, body: unknown, elementId?: unknown) => m.agent.call("POST", `/api/boards/${boardId}/comments`, { body, ...(elementId === undefined ? {} : { elementId }) });
    const list = async (m: Member) => ((await m.agent.call("GET", `/api/boards/${boardId}/comments`)).body as { comments: Comment[] }).comments;

    it("adds board and element comments, and notifies earlier participants of a thread about replies", async () => {
      const first = await post(commenter, "Is this the right queue?", "r1");
      assert.equal(first.status, 201, first.text);
      const reply = await post(owner, "Yes, the orders queue.", "r1");
      assert.equal(reply.status, 201);
      assert.equal((await post(commenter2, "General note")).status, 201);
      const comments = await list(viewer);
      assert.deepEqual(comments.map((c) => [c.elementId, c.author, c.mine]), [["r1", commenter.username, false], ["r1", owner.username, false], [null, commenter2.username, false]]);
      const inbox = await notifications(commenter);
      const replyNote = inbox.notifications.find((n) => n.kind === "comment_reply");
      assert.ok(replyNote);
      assert.deepEqual([replyNote.payload.boardId, replyNote.payload.elementId, replyNote.payload.from, replyNote.payload.excerpt], [boardId, "r1", owner.username, "Yes, the orders queue."]);
      assert.equal((await notifications(commenter2)).notifications.some((n) => n.kind === "comment_reply"), false, "another thread hears nothing");
    });

    it("validates the body and element id", async () => {
      assert.equal((await post(commenter, "")).status, 400);
      assert.equal((await post(commenter, "x".repeat(5_001))).status, 400);
      assert.equal((await post(commenter, "x".repeat(5_000))).status, 201);
      assert.equal((await post(commenter, "ok", "bad id!")).status, 400);
      assert.equal((await post(commenter, "ok", 5)).status, 400);
    });

    it("lets only the author edit; any commenter resolves; a viewer does neither", async () => {
      const created = (await post(commenter, "Typo here")).body as Comment;
      const edited = await commenter.agent.call("PATCH", `/api/comments/${created.id}`, { body: "Typo fixed" });
      assert.equal(edited.status, 200);
      assert.equal((edited.body as Comment).body, "Typo fixed");
      assert.notEqual((edited.body as Comment).editedAt, null);
      const foreign = await commenter2.agent.call("PATCH", `/api/comments/${created.id}`, { body: "hijack" });
      assert.equal(foreign.status, 403);
      assert.equal(errorOf(foreign).code, "not_author");
      assert.equal((await owner.agent.call("PATCH", `/api/comments/${created.id}`, { body: "owner edit" })).status, 403);
      const resolved = await commenter2.agent.call("PATCH", `/api/comments/${created.id}`, { resolved: true });
      assert.notEqual((resolved.body as Comment).resolvedAt, null);
      assert.equal((await viewer.agent.call("PATCH", `/api/comments/${created.id}`, { resolved: false })).status, 403);
      const reopened = await owner.agent.call("PATCH", `/api/comments/${created.id}`, { resolved: false });
      assert.equal((reopened.body as Comment).resolvedAt, null);
      assert.equal((await commenter.agent.call("PATCH", `/api/comments/${created.id}`, {})).status, 400);
    });

    it("lets the author or the owner delete, nobody else; deleted comments disappear", async () => {
      const a = (await post(commenter, "delete me (author)")).body as Comment;
      const b = (await post(commenter, "delete me (owner)")).body as Comment;
      assert.equal((await commenter2.agent.call("DELETE", `/api/comments/${a.id}`)).status, 403);
      assert.equal((await viewer.agent.call("DELETE", `/api/comments/${a.id}`)).status, 403);
      assert.equal((await commenter.agent.call("DELETE", `/api/comments/${a.id}`)).status, 204);
      assert.equal((await owner.agent.call("DELETE", `/api/comments/${b.id}`)).status, 204);
      const ids = (await list(owner)).map((c) => c.id);
      assert.equal(ids.includes(a.id) || ids.includes(b.id), false);
      assert.equal((await commenter.agent.call("DELETE", `/api/comments/${a.id}`)).status, 404);
      const [row] = await t.query<{ body: string }>("select body from comment where id = $1", [a.id]);
      assert.equal(row?.body, "", "a deleted comment keeps no text");
    });

    it("hides comments from anyone outside the board", async () => {
      const outsider = await user();
      const [any] = await list(owner);
      assert.ok(any);
      assert.equal((await outsider.agent.call("PATCH", `/api/comments/${any.id}`, { resolved: true })).status, 404);
      assert.equal((await outsider.agent.call("DELETE", `/api/comments/${any.id}`)).status, 404);
    });
  });

  describe("account deletion", () => {
    it("removes owned boards, memberships, invitations, notifications and comments, and closes their rooms", async () => {
      const leaving = await user();
      const other = await user();
      const owned = await newBoard(leaving, "Mine");
      const theirs = await newBoard(other, "Theirs");
      await join(other, theirs, leaving, "commenter");
      await join(leaving, owned, other, "editor");
      assert.equal((await leaving.agent.call("POST", `/api/boards/${theirs}/comments`, { body: "from the leaver" })).status, 201);
      assert.equal((await other.agent.call("POST", `/api/boards/${theirs}/comments`, { body: "reply", elementId: undefined })).status, 201);
      const third = await newBoard(other, "Pending");
      await invite(other, third, leaving.username, "viewer");
      stub.calls.length = 0;

      assert.equal((await leaving.agent.call("DELETE", "/api/auth/account", { password: GOOD_PASSWORD })).status, 204);
      const [counts] = await t.query<Record<string, number>>(
        `select
          (select count(*)::int from board where owner_id = $1) as boards,
          (select count(*)::int from board_member where user_id = $1) as memberships,
          (select count(*)::int from invitation where invitee_id = $1 or invited_by = $1) as invitations,
          (select count(*)::int from notification where user_id = $1) as notifications,
          (select count(*)::int from comment where author_id = $1) as comments,
          (select count(*)::int from board_member where board_id = $2) as owned_members`,
        [leaving.id, owned],
      );
      assert.deepEqual(counts, { boards: 0, memberships: 0, invitations: 0, notifications: 0, comments: 0, owned_members: 0 });
      assert.equal((await other.agent.call("GET", `/api/boards/${theirs}`)).status, 200, "other people's boards survive");
      assert.equal((await other.agent.call("GET", `/api/boards/${owned}`)).status, 404);
      const remaining = ((await other.agent.call("GET", `/api/boards/${theirs}/comments`)).body as { comments: Comment[] }).comments;
      assert.deepEqual(remaining.map((c) => c.body), ["reply"]);
      await stub.flush();
      assert.deepEqual(
        stub.calls.map((c) => [c.url.split("/").at(-2), c.body]),
        [
          [owned, { deleted: true }],
          [theirs, { userId: leaving.id }],
        ],
      );
    });
  });
});
