import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { atLeast, type BoardInfo, findAccess, forbiddenRole, requireAccess, UUID } from "./access.ts";
import { appUser, comment, notification } from "./db/schema.ts";
import { ApiError, type AppEnv, type CurrentUser, notFound, readJson } from "./http.ts";
import { enforce, RATE_RULES } from "./rate-limit.ts";
import type { Services } from "./services.ts";
import { requireUser } from "./sessions.ts";

export const COMMENT_MAX_CHARS = 5_000;
const ELEMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EXCERPT_CHARS = 140;

type CommentRow = { id: string; elementId: string | null; authorId: string; author: string; body: string; createdAt: Date; editedAt: Date | null; resolvedAt: Date | null };

const COMMENT_FIELDS = {
  id: comment.id,
  elementId: comment.elementId,
  authorId: comment.authorId,
  author: appUser.username,
  body: comment.body,
  createdAt: comment.createdAt,
  editedAt: comment.editedAt,
  resolvedAt: comment.resolvedAt,
};

function present(row: CommentRow, user: CurrentUser) {
  return {
    id: row.id,
    elementId: row.elementId,
    author: row.author,
    mine: row.authorId === user.id,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  };
}

function bodyField(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\u0000/g, "").trim() : "";
  if (!text || [...text].length > COMMENT_MAX_CHARS) throw new ApiError(400, "invalid_field", `A comment is 1 to ${COMMENT_MAX_CHARS.toLocaleString("en")} characters.`);
  return text;
}

function elementField(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !ELEMENT_ID.test(value)) throw new ApiError(400, "invalid_field", "elementId must be an element id.");
  return value;
}

async function limitWrites(services: Services, user: CurrentUser): Promise<void> {
  await enforce(services.db, [[`comment-write:${user.id}`, RATE_RULES.commentWritePerUser]]);
}

/** A reply is a new comment in a thread (the board, or one element): earlier participants who can still see the board hear about it. */
async function notifyThread(services: Services, info: BoardInfo, author: CurrentUser, created: { id: string; elementId: string | null; body: string }): Promise<void> {
  const participants = await services.db.execute<{ author_id: string }>(sql`
    select distinct c.author_id from comment c
    where c.board_id = ${info.id} and c.element_id is not distinct from ${created.elementId} and c.deleted_at is null
      and c.id <> ${created.id} and c.author_id <> ${author.id}
      and (c.author_id = ${info.ownerId} or exists (select 1 from board_member m where m.board_id = ${info.id} and m.user_id = c.author_id))`);
  if (!participants.rows.length) return;
  const excerpt = [...created.body].slice(0, EXCERPT_CHARS).join("");
  await services.db.insert(notification).values(
    participants.rows.map((p) => ({
      userId: p.author_id,
      kind: "comment_reply",
      payload: { boardId: info.id, boardTitle: info.title, commentId: created.id, elementId: created.elementId, from: author.username, excerpt },
    })),
  );
}

export function boardCommentRoutes(app: Hono<AppEnv>, services: Services): void {
  const { db } = services;

  app.get("/:id/comments", async (c) => {
    const user = requireUser(c);
    const { board: info } = await requireAccess(c, db, user, "viewer");
    const rows = await db
      .select(COMMENT_FIELDS)
      .from(comment)
      .innerJoin(appUser, eq(appUser.id, comment.authorId))
      .where(and(eq(comment.boardId, info.id), isNull(comment.deletedAt)))
      .orderBy(asc(comment.createdAt));
    return c.json({ comments: rows.map((r) => present(r, user)) });
  });

  app.post("/:id/comments", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const body = await readJson(c);
    const text = bodyField(body.body);
    const elementId = elementField(body.elementId);
    const { board: info } = await requireAccess(c, db, user, "commenter");
    const [created] = await db.insert(comment).values({ boardId: info.id, elementId, authorId: user.id, body: text }).returning();
    if (!created) throw new Error("comment insert returned no row");
    await notifyThread(services, info, user, created);
    return c.json(present({ ...created, author: user.username }, user), 201);
  });
}

async function visibleComment(c: Context<AppEnv>, services: Services, user: CurrentUser) {
  const id = c.req.param("id") ?? "";
  if (!UUID.test(id)) throw notFound();
  const [row] = await services.db
    .select({ ...COMMENT_FIELDS, boardId: comment.boardId })
    .from(comment)
    .innerJoin(appUser, eq(appUser.id, comment.authorId))
    .where(and(eq(comment.id, id), isNull(comment.deletedAt)));
  const access = row ? await findAccess(services.db, row.boardId, user.id) : null;
  if (!row || !access) throw notFound();
  return { row, access };
}

export function commentsApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();

  app.patch("/:id", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const body = await readJson(c);
    const { row, access } = await visibleComment(c, services, user);
    if (body.body === undefined && body.resolved === undefined) throw new ApiError(400, "invalid_field", "Send body or resolved.");
    if (body.resolved !== undefined && typeof body.resolved !== "boolean") throw new ApiError(400, "invalid_field", "resolved must be true or false.");
    if (!atLeast(access.role, "commenter")) throw forbiddenRole();
    if (body.body !== undefined && row.authorId !== user.id) throw new ApiError(403, "not_author", "Only the author can edit a comment.");
    const text = body.body === undefined ? undefined : bodyField(body.body);
    const changes = {
      ...(text === undefined || text === row.body ? {} : { body: text, editedAt: sql`now()` }),
      ...(body.resolved === undefined ? {} : { resolvedAt: body.resolved ? sql`coalesce(${comment.resolvedAt}, now())` : null }),
    };
    if (!Object.keys(changes).length) return c.json(present(row, user));
    const [updated] = await db
      .update(comment)
      .set(changes)
      .where(and(eq(comment.id, row.id), isNull(comment.deletedAt)))
      .returning();
    if (!updated) throw notFound();
    return c.json(present({ ...updated, author: row.author }, user));
  });

  app.delete("/:id", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const { row, access } = await visibleComment(c, services, user);
    if (row.authorId !== user.id && access.role !== "owner") throw new ApiError(403, "not_author", "Only the author or the board owner can delete a comment.");
    await db.update(comment).set({ deletedAt: sql`now()`, body: "" }).where(eq(comment.id, row.id));
    return c.body(null, 204);
  });

  return app;
}
