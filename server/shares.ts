import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { validateDocument } from "./board.ts";
import { randomToken, sha256 } from "./crypto.ts";
import type { Tx } from "./db/client.ts";
import { share } from "./db/schema.ts";
import { ApiError, type AppEnv, clientIp, type CurrentUser, notFound, readJson } from "./http.ts";
import { enforce, RATE_RULES } from "./rate-limit.ts";
import type { Services } from "./services.ts";
import { requireUser } from "./sessions.ts";

export const SHARE_QUOTA = { active: 50, bytes: 20 * 1024 * 1024 } as const;
const MAX_EXPIRY_MS = 366 * 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type ShareRow = typeof share.$inferSelect;

const isLive = () => and(isNull(share.revokedAt), or(isNull(share.expiresAt), gt(share.expiresAt, sql`now()`)));

function summary(row: ShareRow) {
  return {
    id: row.id,
    title: row.title,
    elementCount: row.elementCount,
    bytes: row.bytes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revoked: row.revokedAt !== null,
  };
}

export function title(value: unknown, fallback: string): string {
  if (value === undefined) return fallback.trim().slice(0, 200) || "Untitled board";
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", "title must be text.");
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!clean || clean.length > 200) throw new ApiError(400, "invalid_field", "title must be 1 to 200 characters.");
  return clean;
}

/** undefined keeps the current value; null removes the expiry. */
function expiry(value: unknown): Date | null | undefined {
  if (value === undefined || value === null) return value;
  const date = typeof value === "string" ? new Date(value) : null;
  const ms = date?.getTime() ?? Number.NaN;
  if (!date || Number.isNaN(ms) || ms <= Date.now() || ms > Date.now() + MAX_EXPIRY_MS) {
    throw new ApiError(400, "invalid_expiry", "expiresAt must be a future date within a year, or null.");
  }
  return date;
}

/** Serializes one owner's share writes so concurrent requests cannot both slip under the quota. */
async function checkQuota(tx: Tx, ownerId: string, { addShares, addBytes, exceptId }: { addShares: number; addBytes: number; exceptId?: string }): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`share-quota:${ownerId}`}, 0))`);
  const others = exceptId ? sql`and id <> ${exceptId}` : sql``;
  const result = await tx.execute<{ count: number; bytes: number }>(sql`
    select count(*)::int as count, coalesce(sum(bytes), 0)::int as bytes from share
    where owner_id = ${ownerId} and revoked_at is null and (expires_at is null or expires_at > now()) ${others}`);
  const used = result.rows[0] ?? { count: 0, bytes: 0 };
  if (used.count + addShares > SHARE_QUOTA.active) throw new ApiError(409, "share_limit_reached", `You can have ${SHARE_QUOTA.active} active links. Revoke one first.`);
  if (used.bytes + addBytes > SHARE_QUOTA.bytes) throw new ApiError(409, "storage_limit_reached", "Your shared boards use all 20 MB. Revoke a link first.");
}

async function limitWrites(services: Services, user: CurrentUser): Promise<void> {
  await enforce(services.db, [[`share-write:${user.id}`, RATE_RULES.shareWritePerUser]]);
}

function ownedShare(c: Context<AppEnv>, user: CurrentUser) {
  const id = c.req.param("id") ?? "";
  if (!UUID.test(id)) throw notFound();
  return and(eq(share.id, id), eq(share.ownerId, user.id));
}

export function sharesApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();

  app.post("/", async (c) => {
    const user = requireUser(c);
    await limitWrites(services, user);
    const body = await readJson(c);
    const valid = validateDocument(body.document);
    const shareTitle = title(body.title, valid.title);
    const expiresAt = expiry(body.expiresAt) ?? null;
    const token = randomToken();
    const row = await db.transaction(async (tx) => {
      await checkQuota(tx, user.id, { addShares: 1, addBytes: valid.bytes });
      const [created] = await tx
        .insert(share)
        .values({ ownerId: user.id, tokenHash: sha256(token), title: shareTitle, document: valid.document, bytes: valid.bytes, elementCount: valid.elementCount, expiresAt })
        .returning();
      return created;
    });
    if (!row) throw new Error("share insert returned no row");
    await services.event(c, "share_created", user.id);
    return c.json({ id: row.id, token, url: `${services.appOrigin}/app#/s/${token}`, expiresAt: row.expiresAt?.toISOString() ?? null }, 201);
  });

  app.get("/", async (c) => {
    const user = requireUser(c);
    const rows = await db.select().from(share).where(eq(share.ownerId, user.id)).orderBy(desc(share.createdAt));
    return c.json({ shares: rows.map(summary) });
  });

  app.post("/view", async (c) => {
    await enforce(db, [[`share-view:${services.keyed(`ip:${clientIp(c)}`)}`, RATE_RULES.shareViewPerIp]]);
    const body = await readJson(c);
    const token = typeof body.token === "string" ? body.token : "";
    if (!TOKEN.test(token)) throw notFound();
    const [row] = await db
      .select({ title: share.title, document: share.document, updatedAt: share.updatedAt })
      .from(share)
      .where(and(eq(share.tokenHash, sha256(token)), isLive()))
      .limit(1);
    if (!row) throw notFound();
    return c.json({ title: row.title, document: row.document, updatedAt: row.updatedAt.toISOString() });
  });

  app.put("/:id", async (c) => {
    const user = requireUser(c);
    const where = and(ownedShare(c, user), isNull(share.revokedAt));
    await limitWrites(services, user);
    const body = await readJson(c);
    const valid = body.document === undefined ? null : validateDocument(body.document);
    const changes = {
      ...(body.title === undefined ? {} : { title: title(body.title, "") }),
      ...(valid ? { document: valid.document, bytes: valid.bytes, elementCount: valid.elementCount } : {}),
      ...(body.expiresAt === undefined ? {} : { expiresAt: expiry(body.expiresAt) }),
      updatedAt: sql`now()`,
    };
    const row = await db.transaction(async (tx) => {
      const [current] = await tx.select({ id: share.id }).from(share).where(where);
      if (!current) return null;
      if (valid) await checkQuota(tx, user.id, { addShares: 0, addBytes: valid.bytes, exceptId: current.id });
      const [updated] = await tx.update(share).set(changes).where(where).returning();
      return updated ?? null;
    });
    if (!row) throw notFound();
    await services.event(c, "share_updated", user.id);
    return c.json(summary(row));
  });

  app.delete("/:id", async (c) => {
    const user = requireUser(c);
    const where = ownedShare(c, user);
    await limitWrites(services, user);
    const rows = await db
      .update(share)
      .set({ revokedAt: sql`coalesce(${share.revokedAt}, now())`, document: null })
      .where(where)
      .returning({ id: share.id });
    if (!rows.length) throw notFound();
    await services.event(c, "share_revoked", user.id);
    return c.body(null, 204);
  });

  return app;
}
