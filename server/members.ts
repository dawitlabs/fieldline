import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Context, Hono } from "hono";
import { atLeast, findAccess, forbiddenRole, isMemberRole, type MemberRole, requireAccess, UUID } from "./access.ts";
import type { Queryable } from "./db/client.ts";
import { appUser, board, boardMember, invitation, notification } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser, notFound, readJson } from "./http.ts";
import { enforce, RATE_RULES } from "./rate-limit.ts";
import type { Services } from "./services.ts";
import { requireUser } from "./sessions.ts";

export const INVITATION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const isPending = () => and(isNull(invitation.acceptedAt), isNull(invitation.declinedAt), isNull(invitation.revokedAt), gt(invitation.expiresAt, sql`now()`));

function roleField(value: unknown): MemberRole {
  if (!isMemberRole(value)) throw new ApiError(400, "invalid_role", "role must be viewer, commenter or editor.");
  return value;
}

function userIdParam(c: Context<AppEnv>): string {
  const id = c.req.param("userId") ?? "";
  if (!UUID.test(id)) throw notFound();
  return id;
}

/** Marks the invitation's in-app notification read once it has been answered. */
async function closeNotification(db: Queryable, userId: string, invitationId: string): Promise<void> {
  await db
    .update(notification)
    .set({ readAt: sql`coalesce(${notification.readAt}, now())` })
    .where(and(eq(notification.userId, userId), eq(notification.kind, "invitation"), sql`${notification.payload}->>'invitationId' = ${invitationId}`));
}

async function invite(services: Services, owner: CurrentUser, boardInfo: { id: string; title: string; ownerId: string }, username: string, role: MemberRole): Promise<boolean> {
  const { db } = services;
  const [invitee] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.username, username)).limit(1);
  if (!invitee || invitee.id === boardInfo.ownerId) return false;
  const [member] = await db.select({ role: boardMember.role }).from(boardMember).where(and(eq(boardMember.boardId, boardInfo.id), eq(boardMember.userId, invitee.id)));
  if (member) return false;
  await db.transaction(async (tx) => {
    await tx
      .update(invitation)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(invitation.boardId, boardInfo.id), eq(invitation.inviteeId, invitee.id), isNull(invitation.acceptedAt), isNull(invitation.declinedAt), isNull(invitation.revokedAt)));
    const [created] = await tx
      .insert(invitation)
      .values({ boardId: boardInfo.id, inviteeId: invitee.id, role, invitedBy: owner.id, expiresAt: new Date(Date.now() + INVITATION_TTL_MS) })
      .returning({ id: invitation.id });
    if (!created) throw new Error("invitation insert returned no row");
    await tx.insert(notification).values({
      userId: invitee.id,
      kind: "invitation",
      payload: { invitationId: created.id, boardId: boardInfo.id, boardTitle: boardInfo.title, role, from: owner.username },
    });
  });
  return true;
}

export function memberRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;

  app.get("/:id/members", async (c) => {
    const user = requireUser(c);
    const { board: info, role } = await requireAccess(c, db, user, "viewer");
    const [owner] = await db.select({ userId: appUser.id, username: appUser.username }).from(appUser).where(eq(appUser.id, info.ownerId));
    const members = await db
      .select({ userId: boardMember.userId, username: appUser.username, role: boardMember.role, createdAt: boardMember.createdAt })
      .from(boardMember)
      .innerJoin(appUser, eq(appUser.id, boardMember.userId))
      .where(eq(boardMember.boardId, info.id))
      .orderBy(asc(boardMember.createdAt));
    const pending =
      role === "owner"
        ? await db
            .select({ id: invitation.id, username: appUser.username, role: invitation.role, createdAt: invitation.createdAt, expiresAt: invitation.expiresAt })
            .from(invitation)
            .innerJoin(appUser, eq(appUser.id, invitation.inviteeId))
            .where(and(eq(invitation.boardId, info.id), isPending()))
            .orderBy(desc(invitation.createdAt))
        : [];
    return c.json({
      role,
      owner: owner ?? null,
      members: members.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
      invitations: pending.map((i) => ({ ...i, createdAt: i.createdAt.toISOString(), expiresAt: i.expiresAt.toISOString() })),
    });
  });

  app.post("/:id/invitations", async (c) => {
    const user = requireUser(c);
    await enforce(db, [[`invite:${user.id}`, RATE_RULES.invitePerUser]]);
    const body = await readJson(c);
    const role = roleField(body.role);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!username || username.length > 64) throw new ApiError(400, "invalid_field", "username must be 1 to 64 characters.");
    const { board: info } = await requireAccess(c, db, user, "owner");
    const sent = await invite(services, user, info, username, role);
    if (sent) await services.event(c, "invitation_sent", user.id);
    return c.json({ accepted: true }, 202);
  });

  app.delete("/:id/invitations/:invitationId", async (c) => {
    const user = requireUser(c);
    const { board: info } = await requireAccess(c, db, user, "owner");
    const invitationId = c.req.param("invitationId");
    if (!UUID.test(invitationId)) throw notFound();
    const rows = await db
      .update(invitation)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(invitation.id, invitationId), eq(invitation.boardId, info.id), isNull(invitation.acceptedAt), isNull(invitation.declinedAt), isNull(invitation.revokedAt)))
      .returning({ inviteeId: invitation.inviteeId });
    if (!rows[0]) throw notFound();
    await closeNotification(db, rows[0].inviteeId, invitationId);
    return c.body(null, 204);
  });

  app.delete("/:id/members/:userId", async (c) => {
    const user = requireUser(c);
    const target = userIdParam(c);
    const access = await findAccess(db, c.req.param("id"), user.id);
    if (!access) throw notFound();
    const leaving = target === user.id && access.role !== "owner";
    if (!leaving && !atLeast(access.role, "owner")) throw forbiddenRole();
    const rows = await db.delete(boardMember).where(and(eq(boardMember.boardId, access.board.id), eq(boardMember.userId, target))).returning({ userId: boardMember.userId });
    if (!rows.length) throw notFound();
    services.realtime.revoke(access.board.id, { userId: target }, c.get("requestId"));
    await services.event(c, leaving ? "board_left" : "member_removed", user.id);
    return c.body(null, 204);
  });

  app.patch("/:id/members/:userId", async (c) => {
    const user = requireUser(c);
    const target = userIdParam(c);
    const body = await readJson(c);
    const role = roleField(body.role);
    const { board: info } = await requireAccess(c, db, user, "owner");
    const [row] = await db
      .update(boardMember)
      .set({ role })
      .where(and(eq(boardMember.boardId, info.id), eq(boardMember.userId, target)))
      .returning({ userId: boardMember.userId, role: boardMember.role, createdAt: boardMember.createdAt });
    if (!row) throw notFound();
    services.realtime.revoke(info.id, { userId: target }, c.get("requestId"));
    await services.event(c, "member_role_changed", user.id);
    return c.json({ userId: row.userId, role: row.role, createdAt: row.createdAt.toISOString() });
  });
}

export function invitationsApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();
  const inviter = alias(appUser, "inviter");

  app.get("/", async (c) => {
    const user = requireUser(c);
    const rows = await db
      .select({ id: invitation.id, boardId: invitation.boardId, boardTitle: board.title, role: invitation.role, invitedBy: inviter.username, createdAt: invitation.createdAt, expiresAt: invitation.expiresAt })
      .from(invitation)
      .innerJoin(board, eq(board.id, invitation.boardId))
      .innerJoin(inviter, eq(inviter.id, invitation.invitedBy))
      .where(and(eq(invitation.inviteeId, user.id), isPending(), isNull(board.deletedAt)))
      .orderBy(desc(invitation.createdAt));
    return c.json({ invitations: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString() })) });
  });

  async function answer(c: Context<AppEnv>, accept: boolean) {
    const user = requireUser(c);
    const id = c.req.param("id") ?? "";
    if (!UUID.test(id)) throw notFound();
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(invitation)
        .set(accept ? { acceptedAt: sql`now()` } : { declinedAt: sql`now()` })
        .where(and(eq(invitation.id, id), eq(invitation.inviteeId, user.id), isPending(), sql`exists (select 1 from board where board.id = ${invitation.boardId} and board.deleted_at is null)`))
        .returning({ boardId: invitation.boardId, role: invitation.role });
      if (!row) return null;
      if (accept) {
        await tx
          .insert(boardMember)
          .values({ boardId: row.boardId, userId: user.id, role: row.role })
          .onConflictDoUpdate({ target: [boardMember.boardId, boardMember.userId], set: { role: row.role } });
      }
      await closeNotification(tx, user.id, id);
      return row;
    });
    if (!result) throw notFound();
    await services.event(c, accept ? "invitation_accepted" : "invitation_declined", user.id);
    return result;
  }

  app.post("/:id/accept", async (c) => c.json(await answer(c, true)));
  app.post("/:id/decline", async (c) => {
    await answer(c, false);
    return c.body(null, 204);
  });

  return app;
}
