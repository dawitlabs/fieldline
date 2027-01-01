import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { createApp } from "../../server/app.ts";
import type { BreachResult } from "../../server/breach.ts";
import type { ScryptCost } from "../../server/crypto.ts";
import { createDatabase, type Db } from "../../server/db/client.ts";
import type { LogEntry } from "../../server/http.ts";
import { createRealtime } from "../../server/realtime.ts";
import { createServices, type ServiceOptions } from "../../server/services.ts";

const DATABASE_URL = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;

/** node:test skip reason when no database is configured; false when the suite can run. */
export const skipWithoutDatabase: string | false = DATABASE_URL ? false : "DATABASE_URL_UNPOOLED is not set; see docs/server.md";

export const ORIGIN = "https://fieldline.test";
export const TEST_SCRYPT: ScryptCost = { N: 2 ** 12, r: 8, p: 1 };
export const GOOD_PASSWORD = "correct horse battery staple zebra";
export const BREACHED_PASSWORD = "passwordpassword123";
export const UNCHECKABLE_PASSWORD = "the breach service is down today";

const MIGRATIONS = new URL("../../server/db/migrations/", import.meta.url);
const SESSION_COOKIE = "__Host-fieldline_session";

async function applyMigrations(client: pg.Client, schemaName: string): Promise<void> {
  const journal: { entries: { tag: string }[] } = JSON.parse(await readFile(new URL("meta/_journal.json", MIGRATIONS), "utf8"));
  for (const { tag } of journal.entries) {
    const text = await readFile(new URL(`${tag}.sql`, MIGRATIONS), "utf8");
    // drizzle-kit qualifies foreign keys with "public"; point them at the test schema instead.
    const scoped = text.replaceAll('"public".', `"${schemaName}".`);
    if (/\bpublic\b/i.test(scoped)) throw new Error(`Migration ${tag} references the public schema in a way the test loader cannot scope`);
    for (const statement of scoped.split("--> statement-breakpoint")) if (statement.trim()) await client.query(statement);
  }
}

export type Reply = { status: number; body: unknown; text: string; headers: Headers };

export class Agent {
  cookie: string | undefined;
  readonly ip: string;
  private readonly app: ReturnType<typeof createApp>;
  constructor(app: ReturnType<typeof createApp>, ip = `198.${18 + (randomBytes(1)[0] ?? 0) % 2}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`) {
    this.app = app;
    this.ip = ip;
  }

  async call(method: string, path: string, body?: unknown, extra: { headers?: Record<string, string>; rawBody?: string } = {}): Promise<Reply> {
    const headers: Record<string, string> = { Origin: ORIGIN, "Content-Type": "application/json", "X-Forwarded-For": this.ip, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0", ...extra.headers };
    if (this.cookie) headers.Cookie = `${SESSION_COOKIE}=${this.cookie}`;
    const init: RequestInit = { method, headers };
    if (extra.rawBody !== undefined) init.body = extra.rawBody;
    else if (body !== undefined) init.body = JSON.stringify(body);
    const res = await this.app.request(`http://localhost${path}`, init);
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      if (!pair?.startsWith(`${SESSION_COOKIE}=`)) continue;
      const value = pair.slice(SESSION_COOKIE.length + 1);
      this.cookie = value && !/max-age=0/i.test(line) ? value : undefined;
    }
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed, text, headers: res.headers };
  }
}

export type TestApp = {
  app: ReturnType<typeof createApp>;
  db: Db;
  schema: string;
  logs: LogEntry[];
  agent: (ip?: string) => Agent;
  query: <T extends pg.QueryResultRow>(text: string, params?: unknown[]) => Promise<T[]>;
  stop: () => Promise<void>;
};

export async function startTestApp(options: { services?: Partial<ServiceOptions> } = {}): Promise<TestApp> {
  if (!DATABASE_URL) throw new Error("No database configured");
  const schema = `fieldline_test_${randomBytes(6).toString("hex")}`;
  const adminUrl = DATABASE_URL.replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, "$1verify-full");
  // A fresh connection for the drop: Neon closes connections that sit idle through a long suite.
  const dropSchema = async () => {
    if (!schema.startsWith("fieldline_test_")) throw new Error("Refusing to drop a non-test schema");
    const cleaner = new pg.Client({ connectionString: adminUrl });
    await cleaner.connect();
    try {
      await cleaner.query(`drop schema if exists "${schema}" cascade`);
    } finally {
      await cleaner.end();
    }
  };
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  let database: ReturnType<typeof createDatabase> | undefined;
  try {
    await admin.query(`create schema "${schema}"`);
    await admin.query(`set search_path to "${schema}"`);
    await applyMigrations(admin, schema);
    await admin.end();
    database = createDatabase({ url: DATABASE_URL, searchPath: schema, max: 4 });
    const { db, pool } = database;
    const [check] = (await pool.query<{ sp: string }>("select current_setting('search_path') as sp")).rows;
    if (check?.sp !== schema) throw new Error("Test connections are not scoped to the test schema");
    const logs: LogEntry[] = [];
    const breachCheck = async (password: string): Promise<BreachResult> =>
      password === BREACHED_PASSWORD ? "breached" : password === UNCHECKABLE_PASSWORD ? "unavailable" : "clean";
    const log = (entry: LogEntry) => logs.push(entry);
    const services = createServices({ db, log, scrypt: TEST_SCRYPT, breachCheck, appOrigin: ORIGIN, secret: randomBytes(32).toString("base64"), ...options.services });
    const app = createApp(services);
    return {
      app,
      db,
      schema,
      logs,
      agent: (ip) => new Agent(app, ip),
      query: async (text, params) => (await pool.query(text, params)).rows,
      stop: async () => {
        await pool.end();
        await dropSchema();
      },
    };
  } catch (error) {
    await admin.end().catch(() => undefined);
    await database?.pool.end().catch(() => undefined);
    await dropSchema();
    throw error;
  }
}

export function uniqueName(prefix = "u"): string {
  return `${prefix}_${randomBytes(5).toString("hex")}`;
}

export async function signUp(agent: Agent, username = uniqueName(), password = GOOD_PASSWORD): Promise<{ username: string; password: string; recoveryCodes: string[] }> {
  const reply = await agent.call("POST", "/api/auth/signup", { username, password });
  if (reply.status !== 201) throw new Error(`sign-up failed with ${reply.status}: ${reply.text}`);
  const body = reply.body as { recoveryCodes: string[] }; // Shape asserted by the auth tests.
  return { username, password, recoveryCodes: body.recoveryCodes };
}

export function board(elementCount = 3, text = ""): { meta: { title: string }; elements: Record<string, unknown>[]; assets: unknown[] } {
  const elements = Array.from({ length: elementCount }, (_, i) => ({ id: `r${i}`, type: "rect", x: i * 20, y: 0, w: 10, h: 10, ...(text ? { text } : {}) }));
  return { meta: { title: "Test board" }, elements, assets: [] };
}

export function errorOf(reply: Reply): { code: string; message: string; requestId: string } {
  const body = reply.body as { error?: { code: string; message: string; requestId: string } } | null; // Checked by callers.
  if (!body?.error) throw new Error(`expected an error body, got ${reply.status}: ${reply.text.slice(0, 200)}`);
  return body.error;
}

export const TICKET_SECRET = "ticket-secret-for-tests-only-0123456789"; // secret-scan: fake
export const WRITEBACK_SECRET = "writeback-secret-for-tests-only-0123456789"; // secret-scan: fake
export const REALTIME_URL = "https://realtime.test";

export type RevokeCall = { url: string; body: unknown; signature: string };

/** A realtime service whose revoke calls are recorded instead of sent; flush() waits for the background work. */
export function realtimeStub(log: (entry: LogEntry) => void = () => undefined) {
  const calls: RevokeCall[] = [];
  const pending: Promise<unknown>[] = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "null")), signature: headers.get("X-Fieldline-Signature") ?? "" });
    return new Response(JSON.stringify({ closed: 0 }), { status: 200 });
  };
  const realtime = createRealtime({ ticketSecret: TICKET_SECRET, writebackSecret: WRITEBACK_SECRET, baseUrl: REALTIME_URL, log, fetch: fakeFetch, defer: (work) => pending.push(work) });
  return {
    realtime,
    calls,
    flush: async () => {
      await Promise.all(pending.splice(0));
    },
  };
}
