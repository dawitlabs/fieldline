import { sql } from "drizzle-orm";
import type { Db } from "./db/client.ts";
import { ApiError } from "./http.ts";

export type RateRule = { max: number; windowSeconds: number };

export const RATE_RULES = {
  signInPerIp: { max: 20, windowSeconds: 600 },
  signInPerUser: { max: 10, windowSeconds: 900 },
  signUpPerIp: { max: 5, windowSeconds: 3600 },
  recoverPerIp: { max: 10, windowSeconds: 900 },
  recoverPerUser: { max: 5, windowSeconds: 3600 },
  passwordCheckPerUser: { max: 5, windowSeconds: 900 },
  shareViewPerIp: { max: 60, windowSeconds: 60 },
  shareWritePerUser: { max: 30, windowSeconds: 60 },
  boardWritePerUser: { max: 120, windowSeconds: 60 },
  commentWritePerUser: { max: 30, windowSeconds: 60 },
  invitePerUser: { max: 60, windowSeconds: 3600 },
  ticketPerUser: { max: 30, windowSeconds: 60 },
} as const satisfies Record<string, RateRule>;

/** Fixed-window counter; the check and the increment are one statement, so concurrent requests cannot both pass. */
export async function consume(db: Db, key: string, rule: RateRule): Promise<{ allowed: boolean; retryAfter: number }> {
  const window = sql`make_interval(secs => ${rule.windowSeconds}::double precision)`;
  const result = await db.execute<{ count: number; retry: number }>(sql`
    insert into rate_limit (key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      window_start = case when rate_limit.window_start <= now() - ${window} then now() else rate_limit.window_start end,
      count = case when rate_limit.window_start <= now() - ${window} then 1 else rate_limit.count + 1 end
    returning count, greatest(1, ceil(extract(epoch from (window_start + ${window} - now()))))::int as retry`);
  const row = result.rows[0];
  if (!row) throw new Error("rate limit upsert returned no row");
  return { allowed: row.count <= rule.max, retryAfter: row.retry };
}

export async function enforce(db: Db, keys: readonly (readonly [string, RateRule])[]): Promise<void> {
  const results = await Promise.all(keys.map(([key, rule]) => consume(db, key, rule)));
  const blocked = results.filter((r) => !r.allowed);
  if (!blocked.length) return;
  const retryAfter = Math.max(...blocked.map((r) => r.retryAfter));
  throw new ApiError(429, "rate_limited", "Too many attempts. Try again later.", { "Retry-After": String(retryAfter) });
}
