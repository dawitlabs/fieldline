import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { schema } from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Queryable = Db | Tx;

export type Database = { db: Db; pool: pg.Pool };

/** pg 8 already treats these modes as verify-full; naming it keeps that behaviour when pg 9 changes the aliases. */
function explicitSslMode(url: string): string {
  return url.replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, "$1verify-full");
}

/**
 * searchPath is sent as a connection startup parameter, so no query can ever run on a connection
 * without it (tests rely on this to stay inside their own schema).
 */
export function createDatabase(options: { url: string; searchPath?: string; max?: number }): Database {
  const { searchPath } = options;
  if (searchPath !== undefined && !/^[a-z_][a-z0-9_]*$/.test(searchPath)) throw new Error("Invalid search path");
  const pool = new pg.Pool({
    connectionString: explicitSslMode(options.url),
    max: options.max ?? 5,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 10_000,
    ...(searchPath ? { options: `-c search_path=${searchPath}` } : {}),
  });
  return { db: drizzle(pool, { schema }), pool };
}
