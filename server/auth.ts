import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { roomsOf } from "./access.ts";
import { hashPassword, newRecoveryCode, normalizeRecoveryCode, sha256, verifyPassword } from "./crypto.ts";
import type { Queryable } from "./db/client.ts";
import { appUser, recoveryCode, session } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser, clientIp, notFound, readJson } from "./http.ts";
import { pruneExpired, shouldPrune } from "./maintenance.ts";
import { enforce, RATE_RULES } from "./rate-limit.ts";
import type { Services } from "./services.ts";
import { clearSessionCookie, endCurrentSession, isActiveSession, requireUser, revokeAllSessions, revokeOtherSessions, startSession } from "./sessions.ts";

const USERNAME = /^[a-z0-9_-]{3,32}$/;
const RESERVED = new Set(["admin", "administrator", "root", "system", "support", "security", "fieldline", "api", "help", "moderator"]);
const RECOVERY_CODE_COUNT = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const invalidCredentials = (): ApiError => new ApiError(401, "invalid_credentials", "Username or password is incorrect.");
const wrongPassword = (): ApiError => new ApiError(403, "wrong_password", "The password is incorrect.");

function text(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  return typeof value === "string" && value.length <= 1024 ? value : "";
}

function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

function newUsername(raw: string): string {
  const username = normalizeUsername(raw);
  if (!USERNAME.test(username)) throw new ApiError(400, "invalid_username", "Usernames are 3 to 32 characters: lowercase letters, digits, - and _.");
  if (RESERVED.has(username)) throw new ApiError(409, "username_taken", "That username is taken. Choose another.");
  return username;
}

async function acceptablePassword(c: Context<AppEnv>, services: Services, password: string): Promise<string> {
  const length = [...password].length;
  if (length < 15 || length > 128) throw new ApiError(400, "invalid_password", "Use a password of 15 to 128 characters.");
  const breach = await services.breachCheck(password);
  if (breach === "breached") throw new ApiError(400, "password_breached", "This password appears in known data breaches. Choose another.");
  if (breach === "unavailable") await services.event(c, "breach_check_unavailable");
  return hashPassword(password, services.scrypt);
}

async function issueRecoveryCodes(db: Queryable, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await db.delete(recoveryCode).where(eq(recoveryCode.userId, userId));
  await db.insert(recoveryCode).values(codes.map((code) => ({ userId, codeHash: sha256(normalizeRecoveryCode(code)) })));
  return codes;
}

async function confirmPassword(c: Context<AppEnv>, services: Services, user: CurrentUser, password: string): Promise<void> {
  await enforce(services.db, [[services.keyed(`password:${user.id}`), RATE_RULES.passwordCheckPerUser]]);
  const [row] = await services.db.select({ hash: appUser.passwordHash }).from(appUser).where(eq(appUser.id, user.id));
  if (!row || !(await verifyPassword(password, row.hash))) {
    await services.event(c, "password_confirm_failure", user.id);
    throw wrongPassword();
  }
}

const profile = (u: { username: string; createdAt: Date }) => ({ username: u.username, createdAt: u.createdAt.toISOString() });

function accountRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;
  const ip = (c: Context<AppEnv>) => services.keyed(`ip:${clientIp(c)}`);

  app.post("/signup", async (c) => {
    await enforce(db, [[`signup:${ip(c)}`, RATE_RULES.signUpPerIp]]);
    const body = await readJson(c);
    const username = newUsername(text(body, "username"));
    const passwordHash = await acceptablePassword(c, services, text(body, "password"));
    const created = await db.transaction(async (tx) => {
      const [user] = await tx.insert(appUser).values({ username, passwordHash }).onConflictDoNothing({ target: appUser.username }).returning();
      if (!user) return null;
      const codes = await issueRecoveryCodes(tx, user.id);
      return { user, codes };
    });
    if (!created) throw new ApiError(409, "username_taken", "That username is taken. Choose another.");
    await startSession(c, db, created.user.id);
    await services.event(c, "signup", created.user.id);
    return c.json({ username: created.user.username, recoveryCodes: created.codes }, 201);
  });

  app.post("/signin", async (c) => {
    const body = await readJson(c);
    const username = normalizeUsername(text(body, "username"));
    await enforce(db, [
      [`signin:${ip(c)}`, RATE_RULES.signInPerIp],
      [`signin-user:${services.keyed(username)}`, RATE_RULES.signInPerUser],
    ]);
    const [user] = await db.select().from(appUser).where(eq(appUser.username, username)).limit(1);
    const matches = await verifyPassword(text(body, "password"), user?.passwordHash ?? (await services.dummyHash));
    if (!user || !matches) {
      await services.event(c, "signin_failure", user?.id ?? null);
      throw invalidCredentials();
    }
    const previous = c.get("user");
    if (previous) await db.delete(session).where(eq(session.id, previous.sessionId));
    await startSession(c, db, user.id);
    await services.event(c, "signin", user.id);
    if (shouldPrune()) {
      await pruneExpired(db).catch((error: unknown) =>
        services.log({ event: "prune_failed", requestId: c.get("requestId"), name: error instanceof Error ? error.name : "unknown" }),
      );
    }
    return c.json(profile(user));
  });

  app.post("/signout", async (c) => {
    await endCurrentSession(c, db);
    return c.body(null, 204);
  });

  app.get("/session", (c) => {
    const user = c.get("user");
    return c.json({ user: user ? profile(user) : null });
  });

  app.post("/recover", async (c) => {
    const body = await readJson(c);
    const username = normalizeUsername(text(body, "username"));
    await enforce(db, [
      [`recover:${ip(c)}`, RATE_RULES.recoverPerIp],
      [`recover-user:${services.keyed(username)}`, RATE_RULES.recoverPerUser],
    ]);
    const passwordHash = await acceptablePassword(c, services, text(body, "newPassword"));
    const codeHash = sha256(normalizeRecoveryCode(text(body, "recoveryCode")));
    const recovered = await db.transaction(async (tx) => {
      const used = await tx.execute<{ user_id: string }>(sql`
        update recovery_code set used_at = now() from app_user
        where app_user.id = recovery_code.user_id and app_user.username = ${username}
          and recovery_code.code_hash = ${codeHash} and recovery_code.used_at is null
        returning recovery_code.user_id`);
      const userId = used.rows[0]?.user_id;
      if (!userId) return null;
      const [user] = await tx.update(appUser).set({ passwordHash, passwordChangedAt: sql`now()` }).where(eq(appUser.id, userId)).returning();
      await revokeAllSessions(tx, userId);
      const remaining = await tx.$count(recoveryCode, and(eq(recoveryCode.userId, userId), isNull(recoveryCode.usedAt)));
      return user ? { user, remaining } : null;
    });
    if (!recovered) {
      await services.event(c, "recover_failure");
      throw new ApiError(401, "invalid_recovery", "Username or recovery code is incorrect.");
    }
    await startSession(c, db, recovered.user.id);
    await services.event(c, "recover", recovered.user.id);
    return c.json({ ...profile(recovered.user), recoveryCodesRemaining: recovered.remaining });
  });

  app.post("/password", async (c) => {
    const user = requireUser(c);
    const body = await readJson(c);
    await confirmPassword(c, services, user, text(body, "currentPassword"));
    const passwordHash = await acceptablePassword(c, services, text(body, "newPassword"));
    await db.transaction(async (tx) => {
      await tx.update(appUser).set({ passwordHash, passwordChangedAt: sql`now()` }).where(eq(appUser.id, user.id));
      await revokeAllSessions(tx, user.id);
    });
    await startSession(c, db, user.id);
    await services.event(c, "password_changed", user.id);
    return c.json(profile(user));
  });

  app.post("/recovery-codes", async (c) => {
    const user = requireUser(c);
    const body = await readJson(c);
    await confirmPassword(c, services, user, text(body, "password"));
    const codes = await db.transaction((tx) => issueRecoveryCodes(tx, user.id));
    await services.event(c, "recovery_codes_regenerated", user.id);
    return c.json({ recoveryCodes: codes });
  });

  app.delete("/account", async (c) => {
    const user = requireUser(c);
    const body = await readJson(c);
    await confirmPassword(c, services, user, text(body, "password"));
    const rooms = await roomsOf(db, user.id);
    await db.delete(appUser).where(eq(appUser.id, user.id));
    for (const id of rooms.owned) services.realtime.revoke(id, { deleted: true }, c.get("requestId"));
    for (const id of rooms.member) services.realtime.revoke(id, { userId: user.id }, c.get("requestId"));
    c.set("user", undefined);
    clearSessionCookie(c);
    await services.event(c, "account_deleted");
    return c.body(null, 204);
  });
}

function sessionRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;

  app.get("/sessions", async (c) => {
    const user = requireUser(c);
    const rows = await db
      .select({ id: session.id, createdAt: session.createdAt, lastSeenAt: session.lastSeenAt, userAgent: session.userAgent })
      .from(session)
      .where(and(eq(session.userId, user.id), isActiveSession()))
      .orderBy(desc(session.lastSeenAt));
    return c.json({
      sessions: rows.map((s) => ({ id: s.id, createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt.toISOString(), userAgent: s.userAgent, current: s.id === user.sessionId })),
    });
  });

  app.delete("/sessions/:id", async (c) => {
    const user = requireUser(c);
    const id = c.req.param("id");
    if (!UUID.test(id)) throw notFound();
    const rows = await db.delete(session).where(and(eq(session.id, id), eq(session.userId, user.id))).returning({ id: session.id });
    if (!rows.length) throw notFound();
    if (id === user.sessionId) clearSessionCookie(c);
    await services.event(c, "session_revoked", user.id);
    return c.body(null, 204);
  });

  app.post("/sessions/revoke-others", async (c) => {
    const user = requireUser(c);
    const revoked = await revokeOtherSessions(db, user);
    await services.event(c, "sessions_revoked", user.id);
    return c.json({ revoked });
  });
}

export function authApp(services: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  accountRoutes(app, services);
  sessionRoutes(app, services);
  return app;
}
