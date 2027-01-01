import { and, eq, gt, ne, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomToken, sha256 } from "./crypto.ts";
import type { Db, Queryable } from "./db/client.ts";
import { appUser, session } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser } from "./http.ts";
import type { Services } from "./services.ts";

const COOKIE = "fieldline_session";
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 30 * DAY_MS;
export const SESSION_IDLE_MS = 7 * DAY_MS;
const TOUCH_AFTER_MS = 5 * 60 * 1000;

export function coarseUserAgent(ua: string | undefined): string {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "unknown OS";
  return `${browser} on ${os}`;
}

function activeSince(now: number): { expires: Date; idle: Date } {
  return { expires: new Date(now), idle: new Date(now - SESSION_IDLE_MS) };
}

export const isActiveSession = (now = Date.now()) => {
  const { expires, idle } = activeSince(now);
  return and(gt(session.expiresAt, expires), gt(session.lastSeenAt, idle));
};

/** Creates a session and sets its cookie. Only the token's SHA-256 is stored. */
export async function startSession(c: Context<AppEnv>, db: Db, userId: string): Promise<void> {
  const token = randomToken();
  await db.insert(session).values({
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + SESSION_ABSOLUTE_MS),
    userAgent: coarseUserAgent(c.req.header("User-Agent")),
  });
  setCookie(c, COOKIE, token, { prefix: "host", httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: SESSION_ABSOLUTE_MS / 1000 });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, COOKIE, { prefix: "host", httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
}

export async function endCurrentSession(c: Context<AppEnv>, db: Db): Promise<void> {
  const user = c.get("user");
  if (user) await db.delete(session).where(eq(session.id, user.sessionId));
  c.set("user", undefined);
  clearSessionCookie(c);
}

export async function revokeAllSessions(db: Queryable, userId: string): Promise<void> {
  await db.delete(session).where(eq(session.userId, userId));
}

export async function revokeOtherSessions(db: Db, user: CurrentUser): Promise<number> {
  const rows = await db.delete(session).where(and(eq(session.userId, user.id), ne(session.id, user.sessionId))).returning({ id: session.id });
  return rows.length;
}

/** Resolves the session cookie into c.var.user. An unknown or expired cookie is cleared, never an error. */
export function loadSession(services: Services): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("user", undefined);
    const token = getCookie(c, COOKIE, "host");
    if (!token) return next();
    const [row] = await services.db
      .select({ sessionId: session.id, lastSeenAt: session.lastSeenAt, id: appUser.id, username: appUser.username, createdAt: appUser.createdAt })
      .from(session)
      .innerJoin(appUser, eq(appUser.id, session.userId))
      .where(and(eq(session.tokenHash, sha256(token)), isActiveSession()))
      .limit(1);
    if (!row) {
      clearSessionCookie(c);
      return next();
    }
    if (Date.now() - row.lastSeenAt.getTime() > TOUCH_AFTER_MS) {
      await services.db.update(session).set({ lastSeenAt: sql`now()` }).where(eq(session.id, row.sessionId));
    }
    c.set("user", { id: row.id, username: row.username, createdAt: row.createdAt, sessionId: row.sessionId });
    return next();
  };
}

export function requireUser(c: Context<AppEnv>): CurrentUser {
  const user = c.get("user");
  if (!user) throw new ApiError(401, "unauthorized", "Sign in to continue.");
  return user;
}
