import { eq, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { UUID } from "./access.ts";
import { type StoredDocument, validateDocument } from "./board.ts";
import { recordVersion } from "./boards.ts";
import { board } from "./db/schema.ts";
import { ApiError, type AppEnv, notFound } from "./http.ts";
import { SIGNATURE_HEADER } from "./realtime.ts";
import type { Services } from "./services.ts";

const gone = (): ApiError => new ApiError(410, "board_deleted", "This board was deleted.");

function boardIdParam(c: Context<AppEnv>): string {
  const id = c.req.param("boardId") ?? "";
  if (!UUID.test(id)) throw notFound();
  return id;
}

/** Verifies the room's HMAC signature over method, path with query and the raw body, before anything else is read. */
async function verified(c: Context<AppEnv>, services: Services): Promise<string> {
  const body = c.req.method === "GET" ? "" : await c.req.text();
  const url = new URL(c.req.url);
  const ok = await services.realtime.verify(c.req.header(SIGNATURE_HEADER), { method: c.req.method, path: url.pathname + url.search, body });
  if (!ok) {
    await services.event(c, "writeback_signature_rejected");
    throw new ApiError(401, "unauthorized", "Signature refused.");
  }
  return body;
}

function parseEnvelope(text: string, boardId: string): { clock: number; document: unknown } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  const envelope = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}; // Narrowed: a non-null, non-array object.
  const clock = envelope.clock;
  if (envelope.boardId !== boardId) throw new ApiError(400, "invalid_field", "boardId does not match the URL.");
  if (typeof clock !== "number" || !Number.isSafeInteger(clock) || clock < 0) throw new ApiError(400, "invalid_field", "clock must be a non-negative integer.");
  return { clock, document: envelope.document };
}

/**
 * The room's load and write-back endpoint (docs/realtime.md, contract 2). No session: the Worker signs
 * every request with WRITEBACK_SECRET. 410 only for a deleted board; a missing one is 404.
 */
export function writebackApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();

  app.get("/:boardId", async (c) => {
    await verified(c, services);
    const id = boardIdParam(c);
    const [row] = await db.select({ version: board.version, document: board.document, deletedAt: board.deletedAt }).from(board).where(eq(board.id, id));
    if (!row) throw notFound();
    if (row.deletedAt || !row.document) throw gone();
    return c.json({ version: row.version, document: row.document });
  });

  app.put("/:boardId", async (c) => {
    const text = await verified(c, services);
    const id = boardIdParam(c);
    const { clock, document } = parseEnvelope(text, id);
    const valid = validateDocument(document);
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ version: board.version, document: board.document, deletedAt: board.deletedAt, realtimeClock: board.realtimeClock })
        .from(board)
        .where(eq(board.id, id))
        .for("update");
      if (!row) return { status: 404 } as const;
      if (row.deletedAt || !row.document) return { status: 410 } as const;
      if (clock <= row.realtimeClock) return { status: 200, version: row.version } as const;
      const stored = row.document as StoredDocument; // Written only by this API after validateDocument.
      const meta = { ...valid.document.meta, id: stored.meta.id, createdAt: stored.meta.createdAt, updatedAt: Date.now() };
      const merged: StoredDocument = { ...valid.document, meta };
      const [updated] = await tx
        .update(board)
        .set({ document: merged, title: valid.title.trim() || "Untitled board", bytes: valid.bytes, elementCount: valid.elementCount, version: sql`${board.version} + 1`, realtimeClock: clock, updatedAt: sql`now()` })
        .where(eq(board.id, id))
        .returning({ version: board.version });
      if (!updated) throw new Error("write-back update returned no row");
      await recordVersion(tx, id, updated.version, merged, null);
      return { status: 200, version: updated.version } as const;
    });
    if (result.status === 404) throw notFound();
    if (result.status === 410) throw gone();
    return c.json({ version: result.version });
  });

  return app;
}
