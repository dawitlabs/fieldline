import type { Context } from "hono";
import type { BreachCheck } from "./breach.ts";
import { hashPassword, keyedHash, type ScryptCost } from "./crypto.ts";
import type { Db } from "./db/client.ts";
import { securityEvent } from "./db/schema.ts";
import { type AppEnv, clientIp, type Logger } from "./http.ts";

export type Services = {
  db: Db;
  log: Logger;
  scrypt: ScryptCost;
  breachCheck: BreachCheck;
  /** Origin the app is served from, for share URLs and the CSRF check. */
  appOrigin: string;
  allowedOrigins: readonly string[];
  keyed: (value: string) => string;
  /** Hash verified against when a username is unknown, so sign-in takes the same time either way. */
  dummyHash: Promise<string>;
  event: (c: Context<AppEnv>, category: string, userId?: string | null) => Promise<void>;
};

export type ServiceOptions = Pick<Services, "db" | "log" | "scrypt" | "breachCheck" | "appOrigin"> & {
  secret: string;
  extraOrigins?: readonly string[];
};

export function createServices(options: ServiceOptions): Services {
  const keyed = (value: string): string => keyedHash(options.secret, value);
  const dummyHash = hashPassword(crypto.randomUUID(), options.scrypt);
  dummyHash.catch(() => undefined);
  return {
    ...options,
    allowedOrigins: [options.appOrigin, ...(options.extraOrigins ?? [])],
    keyed,
    dummyHash,
    async event(c, category, userId = null) {
      c.set("securityEvent", category);
      try {
        await options.db.insert(securityEvent).values({ category, userId, ipHash: keyed(`ip:${clientIp(c)}`) });
      } catch (error) {
        options.log({ event: "security_event.write_failed", requestId: c.get("requestId"), category, error: error instanceof Error ? error.name : "unknown" });
      }
    },
  };
}
