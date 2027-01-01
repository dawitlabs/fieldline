import { bigint, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const appUser = pgTable("app_user", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  passwordChangedAt: at("password_changed_at").notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: at("created_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
    userAgent: text("user_agent"),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const recoveryCode = pgTable(
  "recovery_code",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: at("used_at"),
  },
  (t) => [index("recovery_code_user_id_idx").on(t.userId)],
);

export const rateLimit = pgTable("rate_limit", {
  key: text("key").primaryKey(),
  windowStart: at("window_start").notNull(),
  count: integer("count").notNull(),
});

export const securityEvent = pgTable(
  "security_event",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: at("at").notNull().defaultNow(),
    category: text("category").notNull(),
    userId: uuid("user_id").references(() => appUser.id, { onDelete: "set null" }),
    ipHash: text("ip_hash"),
  },
  (t) => [index("security_event_at_idx").on(t.at), index("security_event_user_id_idx").on(t.userId)],
);

export const share = pgTable(
  "share",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    title: text("title").notNull(),
    document: jsonb("document"),
    bytes: integer("bytes").notNull(),
    elementCount: integer("element_count").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    expiresAt: at("expires_at"),
    revokedAt: at("revoked_at"),
  },
  (t) => [index("share_owner_id_idx").on(t.ownerId)],
);

export const schema = { appUser, session, recoveryCode, rateLimit, securityEvent, share };

export { clientError, dailyCount } from "./ops-schema.ts";
