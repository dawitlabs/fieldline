import { bigint, date, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const dailyCount = pgTable(
  "daily_count",
  {
    day: date("day", { mode: "string" }).notNull(),
    event: text("event").notNull(),
    page: text("page").notNull(),
    count: integer("count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.day, t.event, t.page] })],
);

export const clientError = pgTable(
  "client_error",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp("at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    day: date("day", { mode: "string" }).notNull(),
    release: text("release").notNull(),
    page: text("page").notNull(),
    message: text("message").notNull(),
    stack: text("stack").notNull(),
    count: integer("count").notNull(),
    fingerprint: text("fingerprint").notNull(),
  },
  (t) => [uniqueIndex("client_error_fingerprint_day_idx").on(t.fingerprint, t.day), index("client_error_at_idx").on(t.at)],
);
