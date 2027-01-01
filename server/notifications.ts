import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { UUID } from "./access.ts";
import { notification } from "./db/schema.ts";
import { ApiError, type AppEnv, readJson } from "./http.ts";
import type { Services } from "./services.ts";
import { requireUser } from "./sessions.ts";

export const NOTIFICATION_PAGE = 100;

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > NOTIFICATION_PAGE || !value.every((v) => typeof v === "string" && UUID.test(v))) {
    throw new ApiError(400, "invalid_field", `ids must list 1 to ${NOTIFICATION_PAGE} notification ids.`);
  }
  return value;
}

export function notificationsApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();

  app.get("/", async (c) => {
    const user = requireUser(c);
    const rows = await db
      .select({ id: notification.id, kind: notification.kind, payload: notification.payload, createdAt: notification.createdAt, readAt: notification.readAt })
      .from(notification)
      .where(eq(notification.userId, user.id))
      .orderBy(desc(notification.createdAt))
      .limit(NOTIFICATION_PAGE);
    const unread = await db.$count(notification, and(eq(notification.userId, user.id), isNull(notification.readAt)));
    return c.json({
      unread,
      notifications: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), readAt: r.readAt?.toISOString() ?? null })),
    });
  });

  app.post("/read", async (c) => {
    const user = requireUser(c);
    const body = await readJson(c);
    const rows = await db
      .update(notification)
      .set({ readAt: sql`now()` })
      .where(and(eq(notification.userId, user.id), inArray(notification.id, ids(body.ids)), isNull(notification.readAt)))
      .returning({ id: notification.id });
    return c.json({ updated: rows.length });
  });

  return app;
}
