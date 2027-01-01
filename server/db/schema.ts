import { sql } from "drizzle-orm";
import { bigint, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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

const MEMBER_ROLE = sql`in ('viewer', 'commenter', 'editor')`;

export const board = pgTable(
  "board",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    document: jsonb("document"),
    version: integer("version").notNull().default(1),
    bytes: integer("bytes").notNull(),
    elementCount: integer("element_count").notNull(),
    realtimeClock: bigint("realtime_clock", { mode: "number" }).notNull().default(0),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("board_owner_id_idx").on(t.ownerId)],
);

export const boardMember = pgTable(
  "board_member",
  {
    boardId: uuid("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.boardId, t.userId] }), index("board_member_user_id_idx").on(t.userId), check("board_member_role_check", sql`${t.role} ${MEMBER_ROLE}`)],
);

export const invitation = pgTable(
  "invitation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    inviteeId: uuid("invitee_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    createdAt: at("created_at").notNull().defaultNow(),
    expiresAt: at("expires_at").notNull(),
    acceptedAt: at("accepted_at"),
    declinedAt: at("declined_at"),
    revokedAt: at("revoked_at"),
  },
  (t) => [
    index("invitation_invitee_id_idx").on(t.inviteeId),
    index("invitation_board_id_idx").on(t.boardId),
    index("invitation_invited_by_idx").on(t.invitedBy),
    uniqueIndex("invitation_pending_unique").on(t.boardId, t.inviteeId).where(sql`${t.acceptedAt} is null and ${t.declinedAt} is null and ${t.revokedAt} is null`),
    check("invitation_role_check", sql`${t.role} ${MEMBER_ROLE}`),
  ],
);

export const notification = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    readAt: at("read_at"),
  },
  (t) => [index("notification_user_created_idx").on(t.userId, t.createdAt)],
);

export const comment = pgTable(
  "comment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    elementId: text("element_id"),
    authorId: uuid("author_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    editedAt: at("edited_at"),
    resolvedAt: at("resolved_at"),
    deletedAt: at("deleted_at"),
  },
  (t) => [index("comment_board_id_idx").on(t.boardId, t.createdAt), index("comment_author_id_idx").on(t.authorId), check("comment_body_length", sql`char_length(${t.body}) <= 5000`)],
);

export const boardVersion = pgTable(
  "board_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => board.id, { onDelete: "cascade" }),
    document: jsonb("document").notNull(),
    version: integer("version").notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => appUser.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("board_version_board_version_unique").on(t.boardId, t.version), index("board_version_created_by_idx").on(t.createdBy)],
);

export const schema = { appUser, session, recoveryCode, rateLimit, securityEvent, share, board, boardMember, invitation, notification, comment, boardVersion };

export { clientError, dailyCount } from "./ops-schema.ts";
