import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ApiError, type AppEnv, clientIp, errorResponse, readJson } from "./http.ts";
import { pruneExpired, shouldPrune } from "./maintenance.ts";
import { enforce, type RateRule } from "./rate-limit.ts";
import { redact, truncate } from "./redact.ts";
import type { Services } from "./services.ts";

export const COUNT_EVENTS = ["page_view", "editor_open", "signup", "share_created"] as const;

const TEMPLATE_SLUGS = ["architecture", "brainstorm", "event-driven", "flowchart", "mindmap", "sequence", "timeline", "wireframe"];
const DOC_SLUGS = ["architecture", "embedding", "file-format"];
const SITE_PAGES = ["features", "pricing", "templates", "security", "about", "changelog", "privacy", "terms", "docs"];

/** Every route the website and editor serve (vercel.json rewrites); a test keeps this in step with site/. */
export const COUNT_PAGES: readonly string[] = [
  "/",
  "/app",
  ...SITE_PAGES.map((p) => `/${p}`),
  ...TEMPLATE_SLUGS.map((s) => `/templates/${s}`),
  ...DOC_SLUGS.map((s) => `/docs/${s}`),
];

export const OPS_RATE_RULES = {
  countPerIp: { max: 120, windowSeconds: 60 },
  errorPerIp: { max: 20, windowSeconds: 60 },
} as const satisfies Record<string, RateRule>;

export const ERROR_LIMITS = { message: 500, stack: 4000, stackLines: 20, source: 300, rawField: 20_000, distinctPerDay: 1000 } as const;

const COUNT_BODY_BYTES = 1024;
const ERROR_BODY_BYTES = 48 * 1024;
const RELEASE = /^[A-Za-z0-9._-]{1,40}$/;
const UTC_DAY = sql`(now() at time zone 'utc')::date`;

const eventSet = new Set<string>(COUNT_EVENTS);
const pageSet = new Set(COUNT_PAGES);

/** The visitor asked not to be tracked: accept the request and keep nothing, not even a rate-limit key. */
function optedOut(c: Context<AppEnv>): boolean {
  return c.req.header("Sec-GPC")?.trim() === "1" || c.req.header("DNT")?.trim() === "1";
}

const limited = (max: number) =>
  bodyLimit({ maxSize: max, onError: (c) => errorResponse(c, new ApiError(413, "body_too_large", "The request is too large.")) });

function invalid(name: string): ApiError {
  return new ApiError(400, "invalid_field", `${name} is not accepted.`);
}

function optionalText(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > ERROR_LIMITS.rawField) throw invalid(name);
  return value;
}

function optionalPosition(body: Record<string, unknown>, name: string): number | null {
  const value = body[name];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10_000_000) throw invalid(name);
  return value;
}

export function normalizePage(raw: string): string {
  let path: string;
  try {
    path = new URL(raw, "https://fieldline.invalid").pathname;
  } catch {
    return "other";
  }
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return pageSet.has(trimmed) ? trimmed : "other";
}

export type ClientErrorReport = { release: string; page: string; message: string; stack: string; fingerprint: string };

/** Validates, scrubs and caps one report from the browser. Throws ApiError 400 for malformed input. */
export function sanitizeErrorReport(body: Record<string, unknown>): ClientErrorReport {
  const rawMessage = optionalText(body, "message").trim();
  if (!rawMessage) throw invalid("message");
  const message = truncate(redact(rawMessage), ERROR_LIMITS.message);
  const source = truncate(redact(optionalText(body, "source")), ERROR_LIMITS.source);
  const line = optionalPosition(body, "line");
  const column = optionalPosition(body, "column");
  const frames = optionalText(body, "stack").split("\n").slice(0, ERROR_LIMITS.stackLines).join("\n").trim();
  let stack = truncate(redact(frames), ERROR_LIMITS.stack);
  if (!stack && source) stack = `at ${source}${line === null ? "" : `:${line}`}${column === null ? "" : `:${column}`}`;
  const rawRelease = optionalText(body, "release");
  const release = RELEASE.test(rawRelease) ? rawRelease : "unknown";
  const page = normalizePage(optionalText(body, "page"));
  // Numbers vary between occurrences of one bug ("index 41", "index 42"), so they do not split it.
  const topFrames = stack.split("\n").slice(0, 3).join("\n");
  const fingerprint = createHash("sha256").update(`${release}\n${message.replace(/\d+/g, "0")}\n${topFrames}`).digest("hex");
  return { release, page, message, stack, fingerprint };
}

export function opsApp(services: Services): Hono<AppEnv> {
  const { db } = services;
  const app = new Hono<AppEnv>();
  const ipKey = (c: Context<AppEnv>, kind: string) => `ops:${kind}:${services.keyed(`ip:${clientIp(c)}`)}`;

  const maybePrune = async (c: Context<AppEnv>) => {
    if (!shouldPrune()) return;
    await pruneExpired(db).catch((error: unknown) =>
      services.log({ event: "prune_failed", requestId: c.get("requestId"), name: error instanceof Error ? error.name : "unknown" }),
    );
  };

  app.post("/count", limited(COUNT_BODY_BYTES), async (c) => {
    if (optedOut(c)) return c.body(null, 204);
    const body = await readJson(c);
    const { event, page } = body;
    if (typeof event !== "string" || !eventSet.has(event)) throw invalid("event");
    if (typeof page !== "string" || !pageSet.has(page)) throw invalid("page");
    await enforce(db, [[ipKey(c, "count"), OPS_RATE_RULES.countPerIp]]);
    await db.execute(sql`
      insert into daily_count (day, event, page, count) values (${UTC_DAY}, ${event}, ${page}, 1)
      on conflict (day, event, page) do update set count = daily_count.count + 1`);
    await maybePrune(c);
    return c.body(null, 204);
  });

  app.post("/errors", limited(ERROR_BODY_BYTES), async (c) => {
    if (optedOut(c)) return c.body(null, 204);
    const report = sanitizeErrorReport(await readJson(c));
    await enforce(db, [[ipKey(c, "error"), OPS_RATE_RULES.errorPerIp]]);
    // A flood of distinct errors stops adding rows at the daily cap; known ones still count.
    await db.execute(sql`
      insert into client_error (day, release, page, message, stack, count, fingerprint)
      select ${UTC_DAY}, ${report.release}, ${report.page}, ${report.message}, ${report.stack}, 1, ${report.fingerprint}
      where exists (select 1 from client_error e where e.fingerprint = ${report.fingerprint} and e.day = ${UTC_DAY})
         or (select count(*) from client_error e where e.day = ${UTC_DAY}) < ${ERROR_LIMITS.distinctPerDay}
      on conflict (fingerprint, day) do update set count = client_error.count + 1`);
    await maybePrune(c);
    return c.body(null, 204);
  });

  return app;
}
