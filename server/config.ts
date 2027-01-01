import type pg from "pg";
import { hibpCheck } from "./breach.ts";
import { PRODUCTION_SCRYPT } from "./crypto.ts";
import { createDatabase } from "./db/client.ts";
import type { Logger } from "./http.ts";
import { createRealtime } from "./realtime.ts";
import { createServices, type Services } from "./services.ts";

export const jsonLogger: Logger = (entry) => {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
};

const https = (host: string | undefined): string[] => (host ? [`https://${host}`] : []);

/** Builds the services from environment variables. Throws naming only the missing variables, never their values. */
export function servicesFromEnv(env: NodeJS.ProcessEnv, defer?: (work: Promise<unknown>) => void): { services: Services; pool: pg.Pool } {
  const missing = ["DATABASE_URL", "FIELDLINE_SECRET"].filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(", ")}`);
  const secret = env.FIELDLINE_SECRET ?? "";
  if (secret.length < 32) throw new Error("FIELDLINE_SECRET must be at least 32 characters");
  const deploymentOrigins = [...https(env.VERCEL_BRANCH_URL), ...https(env.VERCEL_URL)];
  const appOrigin = env.APP_URL ? new URL(env.APP_URL).origin : deploymentOrigins[0];
  if (!appOrigin) throw new Error("Missing environment variables: APP_URL");
  const { db, pool } = createDatabase({ url: env.DATABASE_URL ?? "" });
  const services = createServices({
    db,
    log: jsonLogger,
    scrypt: PRODUCTION_SCRYPT,
    breachCheck: hibpCheck(),
    appOrigin,
    extraOrigins: deploymentOrigins.filter((o) => o !== appOrigin),
    secret,
    realtime: createRealtime({ ticketSecret: env.ROOM_TICKET_SECRET, writebackSecret: env.WRITEBACK_SECRET, baseUrl: env.REALTIME_URL, log: jsonLogger, ...(defer ? { defer } : {}) }),
  });
  pool.on("error", (error) => jsonLogger({ event: "db_pool_error", name: error.name }));
  return { services, pool };
}
