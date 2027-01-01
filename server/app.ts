import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { authApp } from "./auth.ts";
import { ApiError, type AppEnv, errorResponse, notFound, requestContext, sameOriginJson } from "./http.ts";
import { opsApp } from "./ops.ts";
import type { Services } from "./services.ts";
import { loadSession } from "./sessions.ts";
import { sharesApp } from "./shares.ts";

export const MAX_BODY_BYTES = 2.5 * 1024 * 1024;
const MAX_AUTH_BODY_BYTES = 16 * 1024;

const UNAVAILABLE_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "53300", "57P01", "57P03"]);

function errorCode(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" ? code : undefined;
}

function isDatabaseUnavailable(error: Error): boolean {
  const code = errorCode(error) ?? errorCode(error.cause);
  return (code !== undefined && (UNAVAILABLE_CODES.has(code) || code.startsWith("08"))) || /timeout exceeded when trying to connect/i.test(error.message);
}

const oversize = (limit: number) =>
  bodyLimit({ maxSize: limit, onError: (c) => errorResponse(c, new ApiError(413, "body_too_large", "The request is too large.")) });

export function createApp(services: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>().basePath("/api");
  app.use(requestContext(services.log));
  app.use("/auth/*", oversize(MAX_AUTH_BODY_BYTES));
  app.use(oversize(MAX_BODY_BYTES));
  app.use(sameOriginJson(services.allowedOrigins));

  app.get("/health", (c) => c.json({ ok: true }));
  // Before loadSession: counts and error reports must never look up, or log, who sent them.
  app.route("/", opsApp(services));

  app.use(loadSession(services));
  app.route("/auth", authApp(services));
  app.route("/shares", sharesApp(services));

  app.notFound((c) => errorResponse(c, notFound()));
  app.onError((error, c) => {
    if (error instanceof ApiError) return errorResponse(c, error);
    const unavailable = isDatabaseUnavailable(error);
    services.log({
      event: "unhandled_error",
      requestId: c.get("requestId"),
      name: error.name,
      code: errorCode(error) ?? null,
      frames: error.stack?.split("\n").slice(1, 8).join("\n") ?? null,
    });
    if (unavailable) return errorResponse(c, new ApiError(503, "service_unavailable", "Service temporarily unavailable. Try again shortly."));
    return errorResponse(c, new ApiError(500, "internal_error", "Something went wrong."));
  });
  return app;
}
