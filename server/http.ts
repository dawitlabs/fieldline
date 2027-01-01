import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export type LogEntry = Record<string, string | number | boolean | null>;
export type Logger = (entry: LogEntry) => void;

export type CurrentUser = { id: string; username: string; createdAt: Date; sessionId: string };

export type AppEnv = {
  Variables: {
    requestId: string;
    securityEvent: string | undefined;
    user: CurrentUser | undefined;
  };
};

export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;
  readonly headers: Record<string, string>;
  /** Extra safe fields for the client, such as the current version on a conflict. */
  readonly details: Record<string, string | number>;
  constructor(status: ContentfulStatusCode, code: string, message: string, headers: Record<string, string> = {}, details: Record<string, string | number> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.headers = headers;
    this.details = details;
  }
}

export const notFound = (): ApiError => new ApiError(404, "not_found", "Not found.");

export function errorResponse(c: Context<AppEnv>, error: ApiError): Response {
  for (const [name, value] of Object.entries(error.headers)) c.header(name, value);
  return c.json({ error: { ...error.details, code: error.code, message: error.message, requestId: c.get("requestId") } }, error.status);
}

const API_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

function categoryFor(status: number, explicit: string | undefined): string | null {
  if (explicit) return explicit;
  if (status >= 500) return "server_error";
  if (status === 401) return "authn_required";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 413) return "oversize";
  if (status === 429) return "rate_limited";
  if (status >= 400) return "invalid_request";
  return null;
}

/** Request id, security headers and one structured log line per request. Never logs bodies, cookies or query strings. */
export function requestContext(log: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = performance.now();
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    await next();
    for (const [name, value] of Object.entries(API_HEADERS)) c.res.headers.set(name, value);
    c.res.headers.set("X-Request-Id", requestId);
    c.res.headers.delete("X-Powered-By");
    const status = c.res.status;
    log({
      event: "request",
      requestId,
      method: c.req.method,
      route: matchedRoutes(c).filter((r) => r.method !== "ALL").at(-1)?.path ?? "unmatched",
      status,
      durationMs: Math.round(performance.now() - started),
      category: categoryFor(status, c.get("securityEvent")),
      userId: c.get("user")?.id ?? null,
    });
  };
}

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** CSRF defence: state-changing requests need a same-origin Origin header and a JSON content type. */
export function sameOriginJson(allowedOrigins: readonly string[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!STATE_CHANGING.has(c.req.method)) return next();
    const origin = c.req.header("Origin");
    if (!origin || !allowedOrigins.includes(origin)) {
      c.set("securityEvent", "csrf_rejected");
      throw new ApiError(403, "forbidden_origin", "This request must come from the Fieldline app.");
    }
    const type = c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") throw new ApiError(415, "unsupported_media_type", "Send the request as application/json.");
    return next();
  };
}

/** Reads the JSON body as a plain object; an empty body reads as {}. */
export async function readJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "invalid_json", "The request body must be a JSON object.");
  return value as Record<string, unknown>; // Narrowed above: a non-null, non-array object.
}

export function stringField(body: Record<string, unknown>, name: string, { min, max }: { min: number; max: number }): string {
  const value = body[name];
  if (typeof value !== "string" || value.length < min || value.length > max) {
    throw new ApiError(400, "invalid_field", `${name} must be text of ${min} to ${max} characters.`);
  }
  return value;
}

export function clientIp(c: Context<AppEnv>): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}
