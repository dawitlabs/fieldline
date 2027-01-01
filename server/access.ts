import { and, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import type { Queryable } from "./db/client.ts";
import { board, boardMember } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser, notFound } from "./http.ts";

export const MEMBER_ROLES = ["viewer", "commenter", "editor"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export type Role = MemberRole | "owner";

const RANK: Record<Role, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 };
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isMemberRole = (value: unknown): value is MemberRole => typeof value === "string" && (MEMBER_ROLES as readonly string[]).includes(value);

/** Every board column except the document, which can be 4 MiB and is read only where it is needed. */
export const BOARD_FIELDS = {
  id: board.id,
  ownerId: board.ownerId,
  title: board.title,
  version: board.version,
  bytes: board.bytes,
  elementCount: board.elementCount,
  realtimeClock: board.realtimeClock,
  createdAt: board.createdAt,
  updatedAt: board.updatedAt,
};

export type BoardInfo = { id: string; ownerId: string; title: string; version: number; bytes: number; elementCount: number; realtimeClock: number; createdAt: Date; updatedAt: Date };
export type BoardAccess = { board: BoardInfo; role: Role };

/** The user's role on a live board, or null when the board is missing, deleted or not theirs to see. */
export async function findAccess(db: Queryable, boardId: string, userId: string): Promise<BoardAccess | null> {
  if (!UUID.test(boardId)) return null;
  const [row] = await db
    .select({ board: BOARD_FIELDS, memberRole: boardMember.role })
    .from(board)
    .leftJoin(boardMember, and(eq(boardMember.boardId, board.id), eq(boardMember.userId, userId)))
    .where(and(eq(board.id, boardId), isNull(board.deletedAt)))
    .limit(1);
  if (!row) return null;
  if (row.board.ownerId === userId) return { board: row.board, role: "owner" };
  return isMemberRole(row.memberRole) ? { board: row.board, role: row.memberRole } : null;
}

export const atLeast = (role: Role, min: Role): boolean => RANK[role] >= RANK[min];

export const forbiddenRole = (): ApiError => new ApiError(403, "insufficient_role", "Your role on this board does not allow that.");

/** 404 for boards the user cannot see (deny by default), 403 when their role is too low. */
export async function requireAccess(c: Context<AppEnv>, db: Queryable, user: CurrentUser, min: Role): Promise<BoardAccess> {
  const access = await findAccess(db, c.req.param("id") ?? "", user.id);
  if (!access) throw notFound();
  if (!atLeast(access.role, min)) throw forbiddenRole();
  return access;
}

/** Live boards a user owns or belongs to, so their rooms can be closed when the account goes. */
export async function roomsOf(db: Queryable, userId: string): Promise<{ owned: string[]; member: string[] }> {
  const owned = await db.select({ id: board.id }).from(board).where(and(eq(board.ownerId, userId), isNull(board.deletedAt)));
  const member = await db.select({ id: boardMember.boardId }).from(boardMember).where(eq(boardMember.userId, userId));
  return { owned: owned.map((r) => r.id), member: member.map((r) => r.id) };
}
