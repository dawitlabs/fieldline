import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { BOARD_FIELDS, type BoardInfo, requireAccess, type Role, UUID } from "./access.ts";
import { type StoredDocument, validateDocument } from "./board.ts";
import { boardCommentRoutes } from "./comments.ts";
import type { Tx } from "./db/client.ts";
import { appUser, board, boardMember, boardVersion, comment, invitation } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser, notFound, readJson } from "./http.ts";
import { memberRoutes } from "./members.ts";
import { enforce, RATE_RULES } from "./rate-limit.ts";
import type { Services } from "./services.ts";
import { requireUser } from "./sessions.ts";
import { title as titleField } from "./shares.ts";

export const BOARD_QUOTA = { boards: 100, bytes: 100 * 1024 * 1024 } as const;
export const HISTORY_KEEP = 50;

export function summary(row: BoardInfo, role: Role, owner: string) {
  return {
    id: row.id,
    title: row.title,
    role,
    owner,
    version: row.version,
    elementCount: row.elementCount,
    bytes: row.bytes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Stores a version row and drops the ones past the newest 50. Versions are consecutive, so a range delete suffices. */
export async function recordVersion(tx: Tx, boardId: string, version: number, document: StoredDocument, createdBy: string | null): Promise<void> {
  await tx.insert(boardVersion).values({ boardId, version, document, createdBy });
  await tx.delete(boardVersion).where(and(eq(boardVersion.boardId, boardId), lte(boardVersion.version, version - HISTORY_KEEP)));
}

/** Serializes one owner's board writes so concurrent requests cannot both slip under the quota. */
async function checkQuota(tx: Tx, ownerId: string, { addBoards, bytes, exceptId }: { addBoards: number; bytes: number; exceptId?: string }): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`board-quota:${ownerId}`}, 0))`);
  const others = exceptId ? sql`and id <> ${exceptId}` : sql``;
  const result = await tx.execute<{ count: number; bytes: number }>(sql`
    select count(*)::int as count, coalesce(sum(bytes), 0)::bigint::float8 as bytes from board
    where owner_id = ${ownerId} and deleted_at is null ${others}`);
  const used = result.rows[0] ?? { count: 0, bytes: 0 };
  if (used.count + addBoards > BOARD_QUOTA.boards) throw new ApiError(409, "board_limit_reached", `You can keep ${BOARD_QUOTA.boards} cloud boards. Delete one first.`);
  if (used.bytes + bytes > BOARD_QUOTA.bytes) throw new ApiError(409, "storage_limit_reached", "Your cloud boards use all 100 MB. Delete a board first.");
}

function baseVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 1) throw new ApiError(400, "invalid_field", "baseVersion must be the version you loaded.");
  return value;
}

async function limitWrites(services: Services, user: CurrentUser): Promise<void> {
  await enforce(services.db, [[`board-write:${user.id}`, RATE_RULES.boardWritePerUser]]);
}

async function ownerName(services: Services, ownerId: string): Promise<string> {
  const [row] = await services.db.select({ username: appUser.username }).from(appUser).where(eq(appUser.id, ownerId));
  return row?.username ?? "";
}

function boardRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;

  app.get("/", async (c) => {
    const user = requireUser(c);
    const rows = await db
      .select({ board: BOARD_FIELDS, owner: appUser.username, memberRole: boardMember.role })
      .from(board)
      .innerJoin(appUser, eq(appUser.id, board.ownerId))
      .leftJoin(boardMember, and(eq(boardMember.boardId, board.id), eq(boardMember.userId, user.id)))
      .where(and(isNull(board.deletedAt), or(eq(board.ownerId, user.id), eq(boardMember.userId, user.id))))
      .orderBy(desc(board.updatedAt));
    const boards = rows.map((r) => summary(r.board, r.board.ownerId === user.id ? "owner" : (r.memberRole as Role), r.owner)); // memberRole is set: the where clause admits only owners and members.
    return c.json({ boards });
  });

  app.post("/", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const body = await readJson(c);
    const valid = validateDocument(body.document);
    const boardTitle = titleField(body.title, valid.title);
    const document = { ...valid.document, meta: { ...valid.document.meta, title: boardTitle } };
    const row = await db.transaction(async (tx) => {
      await checkQuota(tx, user.id, { addBoards: 1, bytes: valid.bytes });
      const [created] = await tx.insert(board).values({ ownerId: user.id, title: boardTitle, document, bytes: valid.bytes, elementCount: valid.elementCount }).returning(BOARD_FIELDS);
      if (!created) throw new Error("board insert returned no row");
      await recordVersion(tx, created.id, created.version, document, user.id);
      return created;
    });
    await services.event(c, "board_created", user.id);
    return c.json(summary(row, "owner", user.username), 201);
  });

  app.get("/:id", async (c) => {
    const user = requireUser(c);
    const { board: info, role } = await requireAccess(c, db, user, "viewer");
    const [row] = await db.select({ document: board.document }).from(board).where(eq(board.id, info.id));
    if (!row?.document) throw notFound();
    return c.json({ ...summary(info, role, await ownerName(services, info.ownerId)), realtimeClock: info.realtimeClock, document: row.document });
  });

  app.put("/:id", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const body = await readJson(c);
    const base = baseVersion(body.baseVersion);
    const { board: info, role } = await requireAccess(c, db, user, "editor");
    const valid = validateDocument(body.document);
    const row = await db.transaction(async (tx) => {
      await checkQuota(tx, info.ownerId, { addBoards: 0, bytes: valid.bytes, exceptId: info.id });
      const [updated] = await tx
        .update(board)
        .set({ document: valid.document, title: valid.title.trim() || "Untitled board", bytes: valid.bytes, elementCount: valid.elementCount, version: sql`${board.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(board.id, info.id), eq(board.version, base), isNull(board.deletedAt)))
        .returning(BOARD_FIELDS);
      if (!updated) return null;
      await recordVersion(tx, updated.id, updated.version, valid.document, user.id);
      return updated;
    });
    if (!row) {
      const [current] = await db.select({ version: board.version }).from(board).where(and(eq(board.id, info.id), isNull(board.deletedAt)));
      if (!current) throw notFound();
      throw new ApiError(409, "version_conflict", "This board was changed by someone else after you loaded it.", {}, { currentVersion: current.version });
    }
    return c.json(summary(row, role, await ownerName(services, row.ownerId)));
  });

  app.delete("/:id", async (c) => {
    const user = requireUser(c);
    const { board: info } = await requireAccess(c, db, user, "owner");
    await db.transaction(async (tx) => {
      await tx.update(board).set({ deletedAt: sql`now()`, document: null, bytes: 0, elementCount: 0 }).where(eq(board.id, info.id));
      await tx.delete(boardMember).where(eq(boardMember.boardId, info.id));
      await tx.delete(invitation).where(eq(invitation.boardId, info.id));
      await tx.delete(comment).where(eq(comment.boardId, info.id));
      await tx.delete(boardVersion).where(eq(boardVersion.boardId, info.id));
    });
    services.realtime.revoke(info.id, { deleted: true }, c.get("requestId"));
    await services.event(c, "board_deleted", user.id);
    return c.body(null, 204);
  });
}

function versionRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;

  app.get("/:id/versions", async (c) => {
    const user = requireUser(c);
    const { board: info } = await requireAccess(c, db, user, "viewer");
    const rows = await db
      .select({ id: boardVersion.id, version: boardVersion.version, createdAt: boardVersion.createdAt, createdBy: appUser.username })
      .from(boardVersion)
      .leftJoin(appUser, eq(appUser.id, boardVersion.createdBy))
      .where(eq(boardVersion.boardId, info.id))
      .orderBy(desc(boardVersion.version))
      .limit(HISTORY_KEEP);
    return c.json({ versions: rows.map((r) => ({ id: r.id, version: r.version, createdAt: r.createdAt.toISOString(), createdBy: r.createdBy })) });
  });

  app.get("/:id/versions/:versionId", async (c) => {
    const user = requireUser(c);
    const { board: info } = await requireAccess(c, db, user, "viewer");
    const versionId = c.req.param("versionId");
    if (!UUID.test(versionId)) throw notFound();
    const [row] = await db
      .select({ id: boardVersion.id, version: boardVersion.version, createdAt: boardVersion.createdAt, document: boardVersion.document })
      .from(boardVersion)
      .where(and(eq(boardVersion.id, versionId), eq(boardVersion.boardId, info.id)));
    if (!row) throw notFound();
    return c.json({ id: row.id, version: row.version, createdAt: row.createdAt.toISOString(), document: row.document });
  });

  app.post("/:id/ticket", async (c) => {
    const user = requireUser(c);
    await enforce(db, [[`ticket:${user.id}`, RATE_RULES.ticketPerUser]]);
    const { board: info, role } = await requireAccess(c, db, user, "viewer");
    const sign = services.realtime.ticket;
    if (!sign) throw new ApiError(503, "realtime_unavailable", "Live collaboration is not available right now.");
    const ticket = await sign({ board: info.id, sub: user.id, name: user.username, role: role === "owner" ? "editor" : role });
    return c.json({ ticket });
  });
}

export function boardsApp(services: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  boardRoutes(app, services);
  versionRoutes(app, services);
  memberRoutes(app, services);
  boardCommentRoutes(app, services);
  return app;
}
