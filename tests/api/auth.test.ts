import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { pruneExpired, shouldPrune } from "../../server/maintenance.ts";
import { type Agent, BREACHED_PASSWORD, errorOf, GOOD_PASSWORD, type Reply, signUp, skipWithoutDatabase, startTestApp, type TestApp, UNCHECKABLE_PASSWORD, uniqueName } from "./harness.ts";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const NEW_PASSWORD = "a different long passphrase 42";

function sameError(a: Reply, b: Reply): void {
  assert.equal(a.status, b.status);
  const { requestId: _a, ...restA } = errorOf(a);
  const { requestId: _b, ...restB } = errorOf(b);
  assert.deepEqual(restA, restB);
}

async function median(times: number[]): Promise<number> {
  const sorted = [...times].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

type SessionUser = { username: string; createdAt: string } | null;

async function sessionUser(agent: Agent): Promise<SessionUser> {
  const reply = await agent.call("GET", "/api/auth/session");
  assert.equal(reply.status, 200, reply.text);
  return (reply.body as { user: SessionUser }).user;
}

describe("accounts", { skip: skipWithoutDatabase }, () => {
  let t: TestApp;
  const secrets: string[] = [];
  before(async () => {
    t = await startTestApp();
  });
  after(async () => {
    await t?.stop();
  });

  const remember = (...values: (string | undefined)[]) => {
    for (const v of values) if (v) secrets.push(v);
  };

  describe("sign-up", () => {
    it("creates the account, returns 10 one-time recovery codes and a __Host- session cookie", async () => {
      const agent = t.agent();
      const username = uniqueName();
      const reply = await agent.call("POST", "/api/auth/signup", { username: username.toUpperCase(), password: GOOD_PASSWORD });
      assert.equal(reply.status, 201, reply.text);
      const body = reply.body as { username: string; recoveryCodes: string[] };
      assert.equal(body.username, username);
      assert.equal(new Set(body.recoveryCodes).size, 10);
      const cookie = reply.headers.getSetCookie().find((c) => c.startsWith("__Host-fieldline_session="));
      assert.ok(cookie);
      for (const attribute of [/; HttpOnly/i, /; Secure/i, /; SameSite=Lax/i, /; Path=\//i]) assert.match(cookie, attribute);
      assert.doesNotMatch(cookie, /Domain=/i);
      assert.ok(await sessionUser(agent));
      remember(agent.cookie, ...body.recoveryCodes);
    });

    it("stores only hashes of the password, the session token and the recovery codes", async () => {
      const agent = t.agent();
      const { username, recoveryCodes } = await signUp(agent);
      const [user] = await t.query<{ id: string; password_hash: string }>("select id, password_hash from app_user where username = $1", [username]);
      assert.ok(user);
      assert.match(user.password_hash, /^scrypt\$\d+\$8\$1\$/);
      assert.equal(user.password_hash.includes(GOOD_PASSWORD), false);
      const sessions = await t.query<{ token_hash: string }>("select token_hash from session where user_id = $1", [user.id]);
      assert.deepEqual(sessions.map((s) => s.token_hash), [sha256(agent.cookie ?? "")]);
      const codes = await t.query<{ code_hash: string }>("select code_hash from recovery_code where user_id = $1", [user.id]);
      assert.equal(codes.length, 10);
      const stored = JSON.stringify(await t.query("select * from recovery_code where user_id = $1", [user.id]));
      for (const code of recoveryCodes) assert.equal(stored.includes(code) || stored.includes(code.replaceAll("-", "")), false);
      remember(agent.cookie);
    });

    it("enforces 15 to 128 characters with no composition rules", async () => {
      const agent = t.agent();
      for (const password of ["fourteen chars", "x".repeat(129)]) {
        const reply = await agent.call("POST", "/api/auth/signup", { username: uniqueName(), password });
        assert.equal(reply.status, 400);
        assert.equal(errorOf(reply).code, "invalid_password");
      }
      assert.equal((await agent.call("POST", "/api/auth/signup", { username: uniqueName(), password: "aaaaaaaaaaaaaaa" })).status, 201);
    });

    it("refuses breached passwords and allows sign-up when the breach service is down, recording a security event", async () => {
      const breached = await t.agent().call("POST", "/api/auth/signup", { username: uniqueName(), password: BREACHED_PASSWORD });
      assert.equal(breached.status, 400);
      assert.equal(errorOf(breached).code, "password_breached");
      const before = await t.query<{ n: number }>("select count(*)::int as n from security_event where category = 'breach_check_unavailable'");
      assert.equal((await t.agent().call("POST", "/api/auth/signup", { username: uniqueName(), password: UNCHECKABLE_PASSWORD })).status, 201);
      const afterCount = await t.query<{ n: number }>("select count(*)::int as n from security_event where category = 'breach_check_unavailable'");
      assert.equal((afterCount[0]?.n ?? 0) - (before[0]?.n ?? 0), 1);
    });

    it("validates usernames, stores them lowercase and treats reserved names as taken", async () => {
      for (const username of ["ab", "x".repeat(33), "has space", "ünï", "dot.name"]) {
        const reply = await t.agent().call("POST", "/api/auth/signup", { username, password: GOOD_PASSWORD });
        assert.equal(errorOf(reply).code, "invalid_username", username);
      }
      const existing = await signUp(t.agent());
      const taken = await t.agent().call("POST", "/api/auth/signup", { username: existing.username.toUpperCase(), password: GOOD_PASSWORD });
      const reserved = await t.agent().call("POST", "/api/auth/signup", { username: "admin", password: GOOD_PASSWORD });
      assert.equal(taken.status, 409);
      sameError(taken, reserved);
    });

    it("rate limits sign-up per IP, which bounds probing for taken usernames", async () => {
      const agent = t.agent();
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await agent.call("POST", "/api/auth/signup", { username: "ab", password: GOOD_PASSWORD })).status);
      assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
    });
  });

  describe("sign-in", () => {
    it("gives the identical invalid_credentials error for an unknown user and a wrong password", async () => {
      const { username } = await signUp(t.agent());
      const wrong = await t.agent().call("POST", "/api/auth/signin", { username, password: "not the right password at all" });
      const unknown = await t.agent().call("POST", "/api/auth/signin", { username: uniqueName(), password: "not the right password at all" });
      const malformed = await t.agent().call("POST", "/api/auth/signin", { username: 42, password: null });
      assert.equal(wrong.status, 401);
      assert.equal(errorOf(wrong).code, "invalid_credentials");
      sameError(wrong, unknown);
      sameError(wrong, malformed);
    });

    it("takes about as long for an unknown user as for a wrong password", async () => {
      const { username } = await signUp(t.agent());
      const known: number[] = [];
      const unknown: number[] = [];
      for (let i = 0; i < 7; i++) {
        for (const [name, bucket] of [[username, known], [uniqueName(), unknown]] as const) {
          const started = performance.now();
          await t.agent().call("POST", "/api/auth/signin", { username: name, password: "wrong wrong wrong wrong" });
          bucket.push(performance.now() - started);
        }
      }
      const [k, u] = [await median(known), await median(unknown)];
      assert.ok(Math.max(k, u) / Math.min(k, u) < 1.5, `median known ${k.toFixed(1)} ms, unknown ${u.toFixed(1)} ms`);
    });

    it("rotates the session: the cookie held before sign-in stops working", async () => {
      const agent = t.agent();
      const { username } = await signUp(agent);
      const before = agent.cookie;
      const reply = await agent.call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD });
      assert.equal(reply.status, 200);
      assert.notEqual(agent.cookie, before);
      const stale = t.agent();
      stale.cookie = before;
      assert.equal(await sessionUser(stale), null);
      remember(before, agent.cookie);
    });

    it("rate limits per IP and per username, so spreading guesses over many IPs does not help", async () => {
      const single = t.agent();
      let last: Reply | undefined;
      for (let i = 0; i < 21; i++) last = await single.call("POST", "/api/auth/signin", { username: uniqueName(), password: "guess guess guess guess" });
      assert.equal(last?.status, 429);
      assert.match(last?.headers.get("Retry-After") ?? "", /^\d+$/);

      const { username } = await signUp(t.agent());
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) statuses.push((await t.agent().call("POST", "/api/auth/signin", { username, password: "guess guess guess guess" })).status);
      assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
    });
  });

  describe("sessions", () => {
    async function signedIn(): Promise<{ agent: Agent; username: string; userId: string }> {
      const agent = t.agent();
      const { username } = await signUp(agent);
      const [row] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
      return { agent, username, userId: row?.id ?? "" };
    }

    it("answers 200 with no user when signed out, and the profile when signed in", async () => {
      const visitor = t.agent();
      const signedOut = await visitor.call("GET", "/api/auth/session");
      assert.equal(signedOut.status, 200);
      assert.deepEqual(signedOut.body, { user: null });
      const { agent, username } = await signedIn();
      const reply = await agent.call("GET", "/api/auth/session");
      assert.equal(reply.status, 200);
      const user = (reply.body as { user: { username: string; createdAt: string } }).user;
      assert.deepEqual(Object.keys(user).sort(), ["createdAt", "username"]);
      assert.equal(user.username, username);
      assert.ok(!Number.isNaN(Date.parse(user.createdAt)));
    });

    it("rejects a signed-out session when it is replayed", async () => {
      const { agent } = await signedIn();
      const token = agent.cookie;
      assert.equal((await agent.call("POST", "/api/auth/signout")).status, 204);
      assert.equal(agent.cookie, undefined);
      const replay = t.agent();
      replay.cookie = token;
      assert.equal(await sessionUser(replay), null);
      assert.equal((await replay.call("GET", "/api/shares")).status, 401);
    });

    it("rejects sessions past the 30-day absolute expiry or 7 days idle", async () => {
      const a = await signedIn();
      await t.query("update session set expires_at = now() - interval '1 second' where user_id = $1", [a.userId]);
      assert.equal(await sessionUser(a.agent), null);
      const b = await signedIn();
      await t.query("update session set last_seen_at = now() - interval '7 days 1 minute' where user_id = $1", [b.userId]);
      assert.equal(await sessionUser(b.agent), null);
      const c = await signedIn();
      const [s] = await t.query<{ seconds: number }>("select round(extract(epoch from (expires_at - created_at)))::int as seconds from session where user_id = $1", [c.userId]);
      assert.equal(s?.seconds, 30 * 24 * 60 * 60);
    });

    it("rejects made-up session tokens", async () => {
      const forged = t.agent();
      forged.cookie = "A".repeat(43);
      assert.equal(await sessionUser(forged), null);
    });

    it("lists sessions with a coarse device label and revokes one or all others", async () => {
      const { agent, username } = await signedIn();
      const second = t.agent();
      await second.call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD });
      const third = t.agent();
      await third.call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD });
      const list = (await agent.call("GET", "/api/auth/sessions")).body as { sessions: { id: string; current: boolean; userAgent: string }[] };
      assert.equal(list.sessions.length, 3);
      assert.equal(list.sessions.filter((s) => s.current).length, 1);
      assert.equal(list.sessions[0]?.userAgent, "Firefox on Linux");
      const other = list.sessions.find((s) => !s.current);
      assert.equal((await agent.call("DELETE", `/api/auth/sessions/${other?.id}`)).status, 204);
      const stillSignedIn = [await sessionUser(second), await sessionUser(third)].filter((user) => user !== null);
      assert.equal(stillSignedIn.length, 1);
      const others = await agent.call("POST", "/api/auth/sessions/revoke-others");
      assert.equal(others.status, 200);
      assert.equal(await sessionUser(second), null);
      assert.equal(await sessionUser(third), null);
      assert.ok(await sessionUser(agent));
    });

    it("returns 404 for another user's session id", async () => {
      const a = await signedIn();
      const b = await signedIn();
      const [bSession] = await t.query<{ id: string }>("select id from session where user_id = $1", [b.userId]);
      assert.equal((await a.agent.call("DELETE", `/api/auth/sessions/${bSession?.id}`)).status, 404);
      assert.equal((await a.agent.call("DELETE", "/api/auth/sessions/not-a-uuid")).status, 404);
      assert.ok(await sessionUser(b.agent));
    });
  });

  describe("recovery", () => {
    it("sets a new password with a code, signs in, and revokes every other session", async () => {
      const first = t.agent();
      const { username, recoveryCodes } = await signUp(first);
      const code = recoveryCodes[3] ?? "";
      const stranger = t.agent();
      const reply = await stranger.call("POST", "/api/auth/recover", { username, recoveryCode: code.toUpperCase(), newPassword: NEW_PASSWORD });
      assert.equal(reply.status, 200, reply.text);
      assert.equal((reply.body as { recoveryCodesRemaining: number }).recoveryCodesRemaining, 9);
      assert.equal(await sessionUser(first), null);
      assert.ok(await sessionUser(stranger));
      assert.equal((await t.agent().call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD })).status, 401);
      assert.equal((await t.agent().call("POST", "/api/auth/signin", { username, password: NEW_PASSWORD })).status, 200);
      remember(code);
    });

    it("accepts each code once", async () => {
      const { username, recoveryCodes } = await signUp(t.agent());
      const code = recoveryCodes[0] ?? "";
      assert.equal((await t.agent().call("POST", "/api/auth/recover", { username, recoveryCode: code, newPassword: NEW_PASSWORD })).status, 200);
      const reuse = await t.agent().call("POST", "/api/auth/recover", { username, recoveryCode: code, newPassword: "yet another long passphrase" });
      assert.equal(reuse.status, 401);
      assert.equal(errorOf(reuse).code, "invalid_recovery");
    });

    it("gives the same error for an unknown user, a wrong code and another user's code", async () => {
      const a = await signUp(t.agent());
      const b = await signUp(t.agent());
      const wrong = await t.agent().call("POST", "/api/auth/recover", { username: a.username, recoveryCode: "0000-0000-0000-0000", newPassword: NEW_PASSWORD });
      const unknown = await t.agent().call("POST", "/api/auth/recover", { username: uniqueName(), recoveryCode: a.recoveryCodes[0], newPassword: NEW_PASSWORD });
      const crossed = await t.agent().call("POST", "/api/auth/recover", { username: a.username, recoveryCode: b.recoveryCodes[0], newPassword: NEW_PASSWORD });
      sameError(wrong, unknown);
      sameError(wrong, crossed);
      assert.equal((await t.agent().call("POST", "/api/auth/signin", { username: a.username, password: GOOD_PASSWORD })).status, 200);
    });

    it("rate limits recovery per username across IPs", async () => {
      const { username } = await signUp(t.agent());
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await t.agent().call("POST", "/api/auth/recover", { username, recoveryCode: "0000-0000-0000-0000", newPassword: NEW_PASSWORD })).status);
      assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
    });

    it("regenerates codes with the password; the old codes stop working", async () => {
      const agent = t.agent();
      const { username, recoveryCodes } = await signUp(agent);
      assert.equal((await agent.call("POST", "/api/auth/recovery-codes", { password: "wrong password wrong" })).status, 403);
      const reply = await agent.call("POST", "/api/auth/recovery-codes", { password: GOOD_PASSWORD });
      const fresh = (reply.body as { recoveryCodes: string[] }).recoveryCodes;
      assert.equal(fresh.length, 10);
      assert.equal(fresh.some((c) => recoveryCodes.includes(c)), false);
      assert.equal((await t.agent().call("POST", "/api/auth/recover", { username, recoveryCode: recoveryCodes[0], newPassword: NEW_PASSWORD })).status, 401);
      assert.equal((await t.agent().call("POST", "/api/auth/recover", { username, recoveryCode: fresh[0], newPassword: NEW_PASSWORD })).status, 200);
    });
  });

  describe("password change and account deletion", () => {
    it("changes the password only with the current one and revokes every session, re-issuing this one", async () => {
      const agent = t.agent();
      const { username } = await signUp(agent);
      const other = t.agent();
      await other.call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD });
      const before = agent.cookie;
      const wrong = await agent.call("POST", "/api/auth/password", { currentPassword: "not my password at all", newPassword: NEW_PASSWORD });
      assert.equal(errorOf(wrong).code, "wrong_password");
      const reply = await agent.call("POST", "/api/auth/password", { currentPassword: GOOD_PASSWORD, newPassword: NEW_PASSWORD });
      assert.equal(reply.status, 200);
      assert.notEqual(agent.cookie, before);
      assert.ok(await sessionUser(agent));
      assert.equal(await sessionUser(other), null);
      const stale = t.agent();
      stale.cookie = before;
      assert.equal(await sessionUser(stale), null);
      assert.equal((await t.agent().call("POST", "/api/auth/signin", { username, password: NEW_PASSWORD })).status, 200);
    });

    it("rate limits password confirmation per user", async () => {
      const agent = t.agent();
      await signUp(agent);
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await agent.call("DELETE", "/api/auth/account", { password: "wrong password wrong" })).status);
      assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429]);
    });

    it("deletes the user with the password, together with sessions, codes and shares", async () => {
      const agent = t.agent();
      const { username } = await signUp(agent);
      const [user] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
      const created = await agent.call("POST", "/api/shares", { title: "Mine", document: { meta: {}, elements: [{ id: "r", type: "rect", x: 0, y: 0, w: 1, h: 1 }], assets: [] } });
      const token = (created.body as { token: string }).token;
      const reply = await agent.call("DELETE", "/api/auth/account", { password: GOOD_PASSWORD });
      assert.equal(reply.status, 204);
      for (const table of ["session", "recovery_code"]) assert.deepEqual(await t.query(`select 1 from ${table} where user_id = $1`, [user?.id]), []);
      assert.deepEqual(await t.query("select 1 from share where owner_id = $1", [user?.id]), []);
      assert.deepEqual(await t.query("select 1 from security_event where user_id = $1", [user?.id]), []);
      assert.equal((await t.agent().call("POST", "/api/shares/view", { token })).status, 404);
      assert.equal((await t.agent().call("POST", "/api/auth/signin", { username, password: GOOD_PASSWORD })).status, 401);
      remember(token);
    });
  });

  it("prunes finished rate-limit windows, dead sessions and security events past retention, and nothing live", async () => {
    const agent = t.agent();
    const { username } = await signUp(agent);
    const [user] = await t.query<{ id: string }>("select id from app_user where username = $1", [username]);
    await t.query("insert into rate_limit (key, window_start, count) values ('old-window', now() - interval '2 days', 3), ('live-window', now(), 1)");
    await t.query("insert into session (user_id, token_hash, expires_at) values ($1, 'dead-session', now() - interval '1 minute')", [user?.id]);
    await t.query("insert into security_event (at, category) values (now() - interval '91 days', 'old'), (now(), 'recent')");
    await pruneExpired(t.db);
    assert.deepEqual((await t.query<{ key: string }>("select key from rate_limit where key in ('old-window', 'live-window')")).map((r) => r.key), ["live-window"]);
    assert.deepEqual(await t.query("select 1 from session where token_hash = 'dead-session'"), []);
    assert.deepEqual((await t.query<{ category: string }>("select category from security_event where category in ('old', 'recent')")).map((r) => r.category), ["recent"]);
    assert.ok(await sessionUser(agent));
    assert.equal(shouldPrune(() => 0.001), true);
    assert.equal(shouldPrune(() => 0.5), false);
  });

  it("never logs passwords, session tokens or recovery codes", () => {
    const all = JSON.stringify(t.logs);
    for (const secret of [GOOD_PASSWORD, NEW_PASSWORD, BREACHED_PASSWORD, ...secrets]) assert.equal(all.includes(secret), false);
    assert.ok(t.logs.filter((l) => l.event === "request").length > 50);
  });
});
