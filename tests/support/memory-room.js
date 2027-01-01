import { RoomCore } from "../../realtime/src/room.js";

/**
 * A board room in memory: the real RoomCore with in-memory storage and WebSocket-like pairs, so
 * client tests (unit and browser) run against the exact server logic without a network.
 */

export class MemoryStorage {
  constructor() {
    this.reset();
  }

  reset() {
    this.registers = new Map();
    this.kv = {};
    this.tickets = new Map();
    this.deletedAt = new Map();
  }

  load() {
    return {
      clock: this.kv.clock ?? 0,
      floor: this.kv.floor ?? 0,
      registers: [...this.registers].map(([key, r]) => [key, structuredClone(r.value), r.clock, r.client]),
      kv: { ...this.kv },
    };
  }

  putRegisters(ops, now) {
    for (const op of ops) {
      this.registers.set(op.key, { value: structuredClone(op.value), clock: op.clock, client: op.client });
      if (op.value === null) this.deletedAt.set(op.key, now);
      else this.deletedAt.delete(op.key);
    }
  }

  setKv(patch) {
    Object.assign(this.kv, patch);
  }

  useTicket(jti, exp, nowSeconds) {
    for (const [k, e] of this.tickets) if (e < nowSeconds - 60) this.tickets.delete(k);
    if (this.tickets.has(jti)) return false;
    this.tickets.set(jti, exp);
    return true;
  }

  tombstoneFloor(before) {
    let floor = null;
    for (const [key, at] of this.deletedAt) if (at < before) floor = Math.max(floor ?? 0, this.registers.get(key).clock);
    return floor;
  }

  compact(floor) {
    for (const [key, r] of this.registers) {
      if (r.value === null && r.clock <= floor) {
        this.registers.delete(key);
        this.deletedAt.delete(key);
      }
    }
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class ServerSocket {
  constructor(room, client) {
    this.room = room;
    this.client = client;
    this.attachment = null;
    this.open = true;
  }

  send(text) {
    if (!this.open) throw new Error("socket closed");
    this.client.receive(text);
  }

  close(code = 1000, reason = "") {
    if (!this.open) return;
    this.open = false;
    this.room.sockets.delete(this);
    this.client.closedByServer(code, reason);
  }

  serializeAttachment(v) {
    this.attachment = structuredClone(v);
  }

  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
}

/** The client end, shaped like a browser WebSocket (readyState and on* handlers). */
export class MemorySocket {
  constructor(room, latency) {
    this.room = room;
    this.latency = latency;
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this.sent = [];
    this.#toClient = Promise.resolve();
    this.#toServer = Promise.resolve();
    this.server = new ServerSocket(room, this);
    room.sockets.add(this.server);
    room.core.opened(this.server);
    this.#toClient = this.#toClient.then(() => wait(latency)).then(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  #toClient;
  #toServer;

  send(text) {
    if (this.readyState !== 1) throw new Error("WebSocket is not open");
    this.sent.push(text);
    this.#toServer = this.#toServer.then(() => wait(this.latency)).then(async () => {
      if (!this.server.open) return;
      if (text === "ping") return this.receive("pong");
      await this.room.core.message(this.server, text);
    });
  }

  receive(text) {
    this.#toClient = this.#toClient.then(() => wait(this.latency)).then(() => {
      if (this.readyState === 1) this.onmessage?.({ data: text });
    });
  }

  closedByServer(code, reason) {
    this.#toClient = this.#toClient.then(() => wait(this.latency)).then(() => this.#finish(code, reason));
  }

  #finish(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean: code !== 1006 });
  }

  close(code = 1000, reason = "") {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.#toServer = this.#toServer.then(async () => {
      if (this.server.open) {
        this.server.open = false;
        this.room.sockets.delete(this.server);
        await this.room.core.disconnected(this.server);
      }
      this.#finish(code, reason);
    });
  }

  /** Simulates the network dropping: both ends see an abnormal close, nothing in flight arrives. */
  sever() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.server.open) {
      this.server.open = false;
      this.room.sockets.delete(this.server);
      this.room.core.disconnected(this.server);
    }
    this.onclose?.({ code: 1006, reason: "", wasClean: false });
  }
}

export class MemoryRoom {
  /**
   * @param {{boardId?: string, ticketSecret: string, api?: object, limits?: object, latency?: number, now?: () => number}} options
   */
  constructor({ boardId = "board_1", ticketSecret, api = null, limits = {}, latency = 0, now } = {}) {
    this.boardId = boardId;
    this.latency = latency;
    this.sockets = new Set();
    this.clients = new Set();
    this.storage = new MemoryStorage();
    this.alarmAt = null;
    this.offline = false;
    this.events = [];
    this.core = new RoomCore({
      boardId,
      ticketSecret,
      storage: this.storage,
      sockets: () => this.sockets,
      setAlarm: (at) => (this.alarmAt = at),
      api,
      now,
      limits,
      log: (e) => this.events.push(e),
    });
  }

  /** Socket factory for the collab adapter: refuses while the room is "offline". */
  connect = () => {
    if (this.offline) {
      const s = { readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
      setTimeout(() => {
        s.onerror?.({});
        s.onclose?.({ code: 1006, reason: "", wasClean: false });
      }, this.latency);
      return s;
    }
    const s = new MemorySocket(this, this.latency);
    this.clients.add(s);
    return s;
  };

  /** Drops every connection and refuses new ones until goOnline(). */
  goOffline() {
    this.offline = true;
    for (const c of this.clients) c.sever();
    this.clients.clear();
  }

  goOnline() {
    this.offline = false;
  }

  async runAlarm() {
    this.alarmAt = null;
    await this.core.alarm();
  }

  /** Current merged document as the room holds it. */
  document() {
    return this.core.replica?.toDocument() ?? null;
  }
}
