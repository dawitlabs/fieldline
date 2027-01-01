import { Client } from "@neondatabase/serverless";
import { runBackup } from "./backup.js";
import { exportSnapshot } from "./export.js";

const log = (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry }));

/** Connection details never reach the log: only the error class and Postgres or system code. */
const describe = (error) => ({ name: error instanceof Error ? error.name : "unknown", code: typeof error?.code === "string" ? error.code : null });

export async function backup(env, now = new Date()) {
  if (!env.DATABASE_URL) {
    log({ event: "backup.failed", reason: "DATABASE_URL is not set; run wrangler secret put DATABASE_URL" });
    throw new Error("DATABASE_URL is not set");
  }
  if (!env.RECIPIENT_PUBLIC_KEY) throw new Error("RECIPIENT_PUBLIC_KEY is not set");
  // The Neon driver's WebSocket cannot outlive one invocation, so the client lives only in here.
  const client = new Client(env.DATABASE_URL);
  let snapshot;
  try {
    await client.connect();
    snapshot = await exportSnapshot(client, { schema: env.BACKUP_SCHEMA || "public", migrationsTable: env.MIGRATIONS_TABLE || "drizzle.__drizzle_migrations" });
  } catch (error) {
    log({ event: "backup.failed", stage: "export", ...describe(error) });
    throw new Error("Database export failed");
  } finally {
    await client.end().catch(() => {});
  }
  try {
    return await runBackup({ snapshot, bucket: env.BACKUPS, recipientPem: env.RECIPIENT_PUBLIC_KEY, now, log });
  } catch (error) {
    log({ event: "backup.failed", stage: "store", ...describe(error), message: error instanceof Error ? error.message : null });
    throw error;
  }
}

export default {
  async fetch() {
    return new Response("Not found", { status: 404 });
  },
  async scheduled(controller, env) {
    await backup(env, new Date(controller.scheduledTime));
  },
};
