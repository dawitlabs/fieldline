import { DurableObject } from "cloudflare:workers";
import { signRequest, verifyRequest } from "./hmac.js";
import { RoomCore } from "./room.js";
import { SqliteStorage } from "./sqlite-storage.js";

/**
 * Fieldline realtime Worker. Routes:
 *   GET  /health                          -> {ok: true}
 *   GET  /rooms/<boardId>  (WebSocket)    -> the board's Durable Object room
 *   POST /internal/rooms/<boardId>/revoke -> closes connections; HMAC signed by the API
 * See docs/realtime.md for the protocol, the contracts with the API and the deploy steps.
 */

const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BOARD_HEADER = "X-Fieldline-Board";
const SIGNATURE_HEADER = "X-Fieldline-Signature";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const failure = (status, code, message) => json(status, { error: { code, message } });
const log = (event) => console.log(JSON.stringify(event));

// close() refuses the codes that only describe a closure (no status, abnormal, TLS failure).
const RESERVED_CLOSE = new Set([1005, 1006, 1015]);

function forwardClose(to, { code, reason }) {
  try {
    if (RESERVED_CLOSE.has(code)) to.close(code === 1005 ? 1000 : 1011, reason);
    else to.close(code, reason);
  } catch {
    // the other side is already closed
  }
}

/**
 * Relays the room's socket to the client instead of returning it as is. A socket passed straight
 * through never delivers the room's close frame to a client that has not sent anything yet (seen
 * in workerd), so a client that connects and stays silent would outlive the 4008 join timeout.
 */
function relay(room) {
  const [client, server] = Object.values(new WebSocketPair());
  room.accept();
  server.accept();
  room.addEventListener("message", (e) => server.send(e.data));
  server.addEventListener("message", (e) => room.send(e.data));
  room.addEventListener("close", (e) => forwardClose(server, e));
  server.addEventListener("close", (e) => forwardClose(room, e));
  room.addEventListener("error", () => forwardClose(server, { code: 1011, reason: "room error" }));
  server.addEventListener("error", () => forwardClose(room, { code: 1011, reason: "client error" }));
  return new Response(null, { status: 101, webSocket: client });
}

function roomStub(env, boardId) {
  return env.ROOMS.get(env.ROOMS.idFromName(boardId));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return json(200, { ok: true });

    const room = /^\/rooms\/([^/]+)$/.exec(url.pathname);
    if (room) {
      const boardId = room[1];
      if (!BOARD_ID.test(boardId)) return failure(404, "not_found", "Unknown room");
      if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return failure(426, "upgrade_required", "Connect with a WebSocket");
      const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
      if (!allowed.includes(request.headers.get("Origin") ?? "")) return failure(403, "origin_refused", "This origin may not open rooms");
      const headers = new Headers({ Upgrade: "websocket", [BOARD_HEADER]: boardId });
      const res = await roomStub(env, boardId).fetch("https://room/connect", { headers });
      return res.webSocket ? relay(res.webSocket) : res;
    }

    const revoke = /^\/internal\/rooms\/([^/]+)\/revoke$/.exec(url.pathname);
    if (revoke) {
      const boardId = revoke[1];
      if (request.method !== "POST" || !BOARD_ID.test(boardId)) return failure(404, "not_found", "Not found");
      const body = await request.text();
      if (body.length > 4096) return failure(413, "too_large", "Body too large");
      const ok = await verifyRequest(env.WRITEBACK_SECRET, request.headers.get(SIGNATURE_HEADER), { method: "POST", path: url.pathname, body });
      if (!ok) return failure(401, "unauthorized", "Signature refused");
      let input;
      try {
        input = JSON.parse(body);
      } catch {
        return failure(400, "malformed", "Body must be JSON");
      }
      const valid =
        input && typeof input === "object" && (typeof input.userId === "string" ? input.userId.length <= 128 : input.all === true || input.deleted === true) && Object.keys(input).every((k) => ["userId", "all", "deleted"].includes(k));
      if (!valid) return failure(400, "malformed", "Send {userId}, {all: true} or {deleted: true}");
      return roomStub(env, boardId).fetch("https://room/revoke", { method: "POST", headers: { [BOARD_HEADER]: boardId }, body: JSON.stringify(input) });
    }

    return failure(404, "not_found", "Not found");
  },
};

/** API client for the write-back contract: GET loads the stored board, PUT stores the merged one. */
function writebackApi(env, boardId) {
  if (!env.WRITEBACK_URL || !boardId) return null;
  const url = new URL(env.WRITEBACK_URL.replace("{boardId}", encodeURIComponent(boardId)));
  const path = url.pathname + url.search;
  return {
    async load() {
      const res = await fetch(url, { headers: { accept: "application/json", [SIGNATURE_HEADER]: await signRequest(env.WRITEBACK_SECRET, { method: "GET", path }) } });
      if (res.status === 410) return null;
      if (!res.ok) throw new Error(`load failed with ${res.status}`);
      const body = await res.json();
      if (!body || typeof body !== "object" || !body.document || typeof body.document !== "object" || !(typeof body.version === "number" || typeof body.version === "string"))
        throw new Error("load returned an unexpected body");
      return { version: body.version, document: body.document };
    },
    async save({ clock, document }) {
      const body = JSON.stringify({ boardId, clock, document });
      const res = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/json", [SIGNATURE_HEADER]: await signRequest(env.WRITEBACK_SECRET, { method: "PUT", path, body }) },
        body,
      });
      let version;
      if (res.ok) {
        try {
          version = (await res.json())?.version;
        } catch {
          version = undefined;
        }
      }
      return { status: res.status, version };
    },
  };
}

export class BoardRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.storage = new SqliteStorage(ctx.storage);
    this.room = null;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  #core(boardId = null) {
    if (boardId && this.storage.getKv("boardId") !== boardId) this.storage.setKv({ boardId });
    if (!this.room) {
      const id = boardId ?? this.storage.getKv("boardId");
      const env = this.env;
      const maxElements = Number(env.MAX_ELEMENTS);
      const maxDocumentBytes = Number(env.MAX_DOCUMENT_BYTES);
      this.room = new RoomCore({
        boardId: id,
        ticketSecret: env.ROOM_TICKET_SECRET,
        storage: this.storage,
        sockets: () => this.ctx.getWebSockets(),
        setAlarm: (at) => this.ctx.storage.setAlarm(at).catch((error) => log({ event: "room.alarm_failed", message: String(error?.message ?? error) })),
        api: writebackApi(env, id),
        log,
        limits: {
          ...(Number.isSafeInteger(maxElements) && maxElements > 0 ? { maxElements } : {}),
          ...(Number.isSafeInteger(maxDocumentBytes) && maxDocumentBytes > 0 ? { maxDocumentBytes } : {}),
        },
      });
    }
    return this.room;
  }

  async fetch(request) {
    const boardId = request.headers.get(BOARD_HEADER);
    if (!boardId) return failure(400, "malformed", "Missing board");
    const room = this.#core(boardId);
    const url = new URL(request.url);
    if (url.pathname === "/revoke") return json(200, await room.revoke(await request.json()));
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    room.opened(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    await this.#core().message(ws, message);
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000, "closed");
    } catch {
      // the runtime already completed the closing handshake
    }
    await this.#core().disconnected(ws);
  }

  async webSocketError(ws) {
    await this.#core().disconnected(ws);
  }

  async alarm() {
    await this.#core().alarm();
  }
}
