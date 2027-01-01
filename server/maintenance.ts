import { sql } from "drizzle-orm";
import type { Db } from "./db/client.ts";

export const SECURITY_EVENT_RETENTION_DAYS = 90;
export const CLIENT_ERROR_RETENTION_DAYS = 30;
const PRUNE_PROBABILITY = 0.01;

/** Deletes rows nothing can use any more: finished rate-limit windows, dead sessions, old security events and client error reports. */
export async function pruneExpired(db: Db): Promise<void> {
  await db.execute(sql`delete from rate_limit where window_start < now() - interval '1 day'`);
  // Count and error-report windows hold a keyed hash of an IP address; keep it no longer than the window needs.
  await db.execute(sql`delete from rate_limit where key like 'ops:%' and window_start < now() - interval '10 minutes'`);
  await db.execute(sql`delete from session where expires_at < now() or last_seen_at < now() - interval '7 days'`);
  await db.execute(sql`delete from security_event where at < now() - make_interval(days => ${SECURITY_EVENT_RETENTION_DAYS})`);
  await db.execute(sql`delete from client_error where at < now() - make_interval(days => ${CLIENT_ERROR_RETENTION_DAYS})`);
}

/** There is no scheduler, so about one sign-in, count or error report in a hundred does the cleanup. */
export function shouldPrune(random = Math.random): boolean {
  return random() < PRUNE_PROBABILITY;
}
