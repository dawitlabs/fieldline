import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase } from "./client.ts";

const MIGRATIONS_FOLDER = new URL("./migrations", import.meta.url).pathname;

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL_UNPOOLED or DATABASE_URL to run migrations.");
  process.exit(1);
}

const { db, pool } = createDatabase({ url, max: 1 });
try {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  console.log("Migrations applied.");
} finally {
  await pool.end();
}
