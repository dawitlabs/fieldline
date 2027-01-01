import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { CLOSE_CODES, opError, parseClientMessage, PROTOCOL_VERSION, WIRE_LIMITS } from "../../src/engine/sync/protocol.js";
import { assetKey, elementKey, META_KEY, Replica } from "../../src/engine/sync/replica.js";
import { verifyTicket } from "./hmac.js";

/**
 * One board room, independent of the platform. The Durable Object (index.js) and the in-memory
 * test room (tests/support/memory-room.js) both drive it. Sockets are anything with the Durable
 * Object WebSocket surface: send(text), close(code, reason), serializeAttachment(value) and
 * deserializeAttachment().
 *
 * storage (synchronous): load(), putRegisters(ops, now), setKv(object), useTicket(jti, exp, now),
 *   tombstoneFloor(before), compact(floor), reset()
 * api (optional): load() -> {version, document} | null when the board is gone (HTTP 410);
 *   save({clock, document}) -> {status, version?}; only status 410 means the board was deleted
 */

export const ROOM_DEFAULTS = Object.freeze({
  maxElements: 20_000,
  maxDocumentBytes: 4 * 1024 * 1024,
  maxSockets: 64,
  joinTimeoutMs: 10_000,
  writebackIntervalMs: 10_000,
  writebackRetryMaxMs: 5 * 60_000,
  tombstoneTtlMs: 30 * 24 * 3600_000,
  compactEveryMs: 24 * 3600_000,
});

// No oranges: the editor draws its own selection in orange, a collaborator must never look like it.
const PALETTE = ["#1971c2", "#2f9e44", "#ae3ec9", "#0c8599", "#c2255c", "#5f3dc4", "#5c940d", "#862e9c"];

export function colorFor(userId) {
  let h = 2166136261;
  for (let i = 0; i < userId.length; i++) h = Math.imul(h ^ userId.charCodeAt(i), 16777619);
  return PALETTE[(h >>> 0) % PALETTE.length];
}

const cleanName = (name) => name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim().slice(0, WIRE_LIMITS.nameLength) || "Guest";

/** Token bucket: capacity and refill per second. */
class Bucket {
  constructor(capacity, perSecond, now) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.tokens = capacity;
    this.at = now;
  }

  take(n, now) {
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < n) return false;
    this.tokens -= n;
    return true;
  }
}

class BoardGone extends Error {}

export class RoomCore {
  /**
   * @param {{boardId: string, ticketSecret: string, storage: object, sockets: () => Iterable<object>,
   *   setAlarm: (at: number) => void, api?: object | null, now?: () => number, log?: (event: object) => void,
   *   limits?: Partial<typeof ROOM_DEFAULTS>}} options
   */
  constructor({ boardId, ticketSecret, storage, sockets, setAlarm, api = null, now = () => Date.now(), log = () => {}, limits = {} }) {
    this.boardId = boardId;
    this.ticketSecret = ticketSecret;
    this.storage = storage;
    this.sockets = sockets;
    this.setAlarm = setAlarm;
    this.api = api;
    this.now = now;
    this.log = log;
    this.limits = { ...ROOM_DEFAULTS, ...limits };
    this.registry = registerBuiltins(new Registry());
    this.replica = null;
    this.kv = null;
    this.sizes = null;
    this.bytes = 0;
    this.loading = null;
    this.writing = null;
    this.peers = new Map();
    this.meters = new WeakMap();
    this.chains = new WeakMap();
    this.gone = new WeakSet();
  }

  // Connections ---------------------------------------------------------------------------------

  /** Call right after accepting a socket. */
  opened(ws) {
    const live = [...this.sockets()].filter((s) => s !== ws && !this.gone.has(s)).length;
    if (live >= this.limits.maxSockets) {
      this.#fail(ws, "room_full", "This board has too many open connections", CLOSE_CODES.roomFull);
      return;
    }
    ws.serializeAttachment({ joined: false, at: this.now() });
    this.#scheduleAlarm();
  }

  /** Messages of one socket are handled strictly in order, even across awaits. */
  message(ws, data) {
    const prev = this.chains.get(ws) ?? Promise.resolve();
    const next = prev.then(() => this.#handle(ws, data)).catch((error) => {
      this.log({ event: "room.error", boardId: this.boardId, message: String(error?.message ?? error) });
      this.#fail(ws, "server_error", "The room failed to handle a message", CLOSE_CODES.serverError);
    });
    this.chains.set(ws, next);
    return next;
  }

  /** Call when the runtime reports a socket closed or errored. */
  disconnected(ws) {
    return this.#drop(ws);
  }

  async #drop(ws) {
    if (this.gone.has(ws)) return;
    this.gone.add(ws);
    const att = this.#att(ws);
    if (att?.joined) {
      this.peers.delete(att.clientId);
      this.#broadcast(JSON.stringify({ type: "leave", clientId: att.clientId }), ws);
    }
    if (!this.#joined().length && this.#dirty()) await this.writeback("last_disconnect");
    this.#scheduleAlarm();
  }

  #att(ws) {
    try {
      return ws.deserializeAttachment();
    } catch {
      return null;
    }
  }

  #joined(except = null) {
    const out = [];
    for (const s of this.sockets()) {
      if (s === except || this.gone.has(s)) continue;
      const a = this.#att(s);
      if (a?.joined) out.push([s, a]);
    }
    return out;
  }

  #send(ws, text) {
    try {
      ws.send(text);
    } catch {
      this.#drop(ws);
    }
  }

  #error(ws, code, message, seq) {
    this.#send(ws, JSON.stringify(seq === undefined ? { type: "error", code, message } : { type: "error", code, message, seq }));
  }

  #fail(ws, code, message, closeCode) {
    this.#error(ws, code, message);
    try {
      ws.close(closeCode, code);
    } catch {
      // already closed by the peer
    }
    this.#drop(ws);
  }

  #broadcast(text, except) {
    for (const [s] of this.#joined(except)) this.#send(s, text);
  }

  #meter(ws) {
    let m = this.meters.get(ws);
    if (!m) {
      const now = this.now();
      m = { all: new Bucket(120, 60, now), bytes: new Bucket(8 * 1024 * 1024, 2 * 1024 * 1024, now), presence: new Bucket(20, 20, now), strikes: 0 };
      this.meters.set(ws, m);
    }
    return m;
  }

  #strike(ws, meter) {
    if (++meter.strikes >= 20) this.#fail(ws, "rate_limited", "Too many rejected messages", CLOSE_CODES.policy);
  }

  async #handle(ws, data) {
    if (this.gone.has(ws)) return;
    const now = this.now();
    const meter = this.#meter(ws);
    const size = typeof data === "string" ? data.length : (data?.byteLength ?? 0);
    if (size > WIRE_LIMITS.messageBytes) {
      this.#fail(ws, "too_large", `Messages are limited to ${WIRE_LIMITS.messageBytes} bytes`, CLOSE_CODES.tooLarge);
      return;
    }
    if (!meter.all.take(1, now) || !meter.bytes.take(size, now)) {
      this.#error(ws, "rate_limited", "Slow down");
      this.#strike(ws, meter);
      return;
    }
    const parsed = parseClientMessage(data, this.registry);
    if (!parsed.ok) {
      if (parsed.code === "too_large") {
        this.#fail(ws, "too_large", parsed.reason, CLOSE_CODES.tooLarge);
        return;
      }
      this.#error(ws, parsed.code, parsed.reason, parsed.seq);
      this.#strike(ws, meter);
      return;
    }
    const msg = parsed.message;
    const att = this.#att(ws);
    if (msg.type === "join") {
      if (att?.joined || att?.joining) return this.#error(ws, "already_joined", "This connection already joined");
      return this.#join(ws, msg);
    }
    if (!att?.joined) return this.#error(ws, "not_joined", "Send join first");
    if (msg.type === "ops") return this.#ops(ws, att, msg);
    if (msg.type === "presence") {
      if (!meter.presence.take(1, now)) return;
      const p = { type: "presence", clientId: att.clientId, userId: att.userId, name: att.name, color: att.color, cursor: msg.cursor, selection: msg.selection };
      this.peers.set(att.clientId, p);
      this.#broadcast(JSON.stringify(p), ws);
      return;
    }
    if (msg.type === "leave") {
      try {
        ws.close(CLOSE_CODES.normal, "leave");
      } catch {
        // already closed
      }
      await this.#drop(ws);
    }
  }

  // Join ----------------------------------------------------------------------------------------

  async #join(ws, msg) {
    ws.serializeAttachment({ ...this.#att(ws), joining: true });
    const now = this.now();
    const v = await verifyTicket(this.ticketSecret, msg.ticket, { boardId: this.boardId, now });
    if (!v.ok) return this.#fail(ws, v.code, "The room ticket was refused", CLOSE_CODES.unauthorized);
    const c = v.claims;
    if (!this.storage.useTicket(c.jti, c.exp, Math.floor(now / 1000))) return this.#fail(ws, "ticket_reused", "The room ticket was already used", CLOSE_CODES.unauthorized);
    for (const [s, a] of this.#joined(ws)) {
      if (a.clientId !== msg.clientId) continue;
      if (a.userId !== c.sub) return this.#fail(ws, "client_in_use", "That client id is taken", CLOSE_CODES.unauthorized);
      this.#fail(s, "client_in_use", "Replaced by a newer connection", CLOSE_CODES.replaced);
    }
    try {
      await this.#ensureLoaded(this.#joined(ws).length === 0);
    } catch (error) {
      if (error instanceof BoardGone) return this.#boardGone();
      this.log({ event: "room.load_failed", boardId: this.boardId, message: String(error?.message ?? error) });
      return this.#fail(ws, "load_failed", "The board could not be loaded", CLOSE_CODES.serverError);
    }
    if (this.gone.has(ws)) return;
    const att = { joined: true, at: now, userId: c.sub, name: cleanName(c.name), role: c.role, clientId: msg.clientId, color: colorFor(c.sub) };
    ws.serializeAttachment(att);
    const peers = this.#joined(ws).map(([, a]) => this.peers.get(a.clientId) ?? { clientId: a.clientId, userId: a.userId, name: a.name, color: a.color, cursor: null, selection: [] });
    const r = this.replica;
    this.#send(ws, JSON.stringify({ type: "welcome", v: PROTOCOL_VERSION, clientId: att.clientId, userId: att.userId, name: att.name, color: att.color, role: att.role, clock: r.clock, floor: r.floor, peers: peers.map(({ type, ...p }) => p) }));
    this.#sendSnapshot(ws);
    const hello = { type: "presence", clientId: att.clientId, userId: att.userId, name: att.name, color: att.color, cursor: null, selection: [] };
    this.peers.set(att.clientId, hello);
    this.#broadcast(JSON.stringify(hello), ws);
    this.log({ event: "room.join", boardId: this.boardId, userId: att.userId, role: att.role });
    this.#scheduleAlarm();
  }

  #sendSnapshot(ws) {
    let part = 0;
    let chunk = [];
    let bytes = 0;
    const flush = (last) => {
      this.#send(ws, `{"type":"snapshot","part":${part++},"last":${last},"registers":[${chunk.join(",")}]}`);
      chunk = [];
      bytes = 0;
    };
    for (const [key, reg] of this.replica.registers) {
      const text = JSON.stringify([key, reg.value, reg.clock, reg.client]);
      if (bytes + text.length > WIRE_LIMITS.snapshotChunkBytes && chunk.length) flush(false);
      chunk.push(text);
      bytes += text.length;
    }
    flush(true);
  }

  async #ensureLoaded(refresh) {
    if (!this.replica) {
      const state = this.storage.load();
      this.replica = new Replica(this.registry, { clock: state.clock, floor: state.floor, registers: state.registers });
      this.kv = { writtenClock: 0, syncedVersion: null, lastWritebackAt: 0, failures: 0, retryAt: 0, lastCompactAt: 0, ...state.kv };
    }
    if (!refresh || !this.api) return;
    this.loading ??= this.#refresh().finally(() => (this.loading = null));
    await this.loading;
  }

  /** Pulls the stored board when the room wakes with nobody in it; a newer stored version wins. */
  async #refresh() {
    let loaded;
    try {
      loaded = await this.api.load();
    } catch (error) {
      if (this.replica.registers.size === 0 && this.kv.syncedVersion === null) throw error;
      this.log({ event: "room.refresh_failed", boardId: this.boardId, message: String(error?.message ?? error) });
      return;
    }
    if (loaded === null) throw new BoardGone();
    if (loaded.version === this.kv.syncedVersion) return;
    if (this.#dirty()) this.log({ event: "room.unsynced_changes_replaced", boardId: this.boardId, clock: this.replica.clock });
    const r = this.replica;
    const clock = r.clock + 1;
    const next = new Map();
    const doc = loaded.document ?? {};
    for (const el of Array.isArray(doc.elements) ? doc.elements : []) next.set(elementKey(el?.id), el);
    for (const a of Array.isArray(doc.assets) ? doc.assets : []) next.set(assetKey(a?.id), a);
    if (doc.meta) next.set(META_KEY, { title: doc.meta.title, background: doc.meta.background });
    const ops = [];
    let skipped = 0;
    for (const [key, value] of next) {
      const o = { key, value, clock, client: "" };
      if (opError(o, this.registry, { clientPattern: /^$/ })) skipped++;
      else ops.push(o);
    }
    for (const [key, reg] of r.registers) if (reg.value !== null && key !== META_KEY && !next.has(key)) ops.push({ key, value: null, clock, client: "" });
    const { applied } = r.apply(ops);
    this.storage.putRegisters(applied, this.now());
    this.sizes = null;
    this.#setKv({ syncedVersion: loaded.version, writtenClock: r.clock, clock: r.clock });
    if (skipped) this.log({ event: "room.seed_skipped", boardId: this.boardId, count: skipped });
  }

  // Edits ---------------------------------------------------------------------------------------

  /** JSON size of every live value, so the write-back body stays under the API's request limit. */
  #measure() {
    this.sizes = new Map();
    this.bytes = 0;
    for (const [key, reg] of this.replica.registers) {
      if (reg.value === null) continue;
      const n = JSON.stringify(reg.value).length;
      this.sizes.set(key, n);
      this.bytes += n;
    }
  }

  #resize(ops) {
    for (const op of ops) {
      const n = op.value === null ? 0 : JSON.stringify(op.value).length;
      this.bytes += n - (this.sizes.get(op.key) ?? 0);
      if (n) this.sizes.set(op.key, n);
      else this.sizes.delete(op.key);
    }
  }

  #ops(ws, att, msg) {
    if (att.role !== "editor") return this.#error(ws, "forbidden", "Your role cannot edit this board", msg.seq);
    const r = this.replica;
    if (!this.sizes) this.#measure();
    let delta = 0;
    let growth = 0;
    for (const op of msg.ops) {
      if (op.client !== att.clientId) return this.#error(ws, "invalid_op", "Operations must carry your client id", msg.seq);
      if (op.clock > r.clock + WIRE_LIMITS.maxClockAhead) return this.#error(ws, "clock_invalid", "Operation clock too far ahead", msg.seq);
      if (op.key.startsWith("e:")) {
        const live = r.registers.get(op.key)?.value;
        if (op.value && !live) delta++;
        else if (!op.value && live) delta--;
      }
      growth += (op.value === null ? 0 : JSON.stringify(op.value).length) - (this.sizes.get(op.key) ?? 0);
    }
    if (delta > 0 && r.elements.size + delta > this.limits.maxElements) return this.#error(ws, "board_full", `Boards are limited to ${this.limits.maxElements} elements`, msg.seq);
    if (growth > 0 && this.bytes + growth > this.limits.maxDocumentBytes) return this.#error(ws, "board_full", `Boards are limited to ${this.limits.maxDocumentBytes} bytes`, msg.seq);
    const res = r.apply(msg.ops);
    const re = r.restamp(res.stale);
    const effective = [...res.applied, ...re.ops];
    if (effective.length) {
      this.#resize(effective);
      this.storage.putRegisters(effective, this.now());
      this.#setKv({ clock: r.clock });
      this.#broadcast(JSON.stringify({ type: "ops", ops: effective, clock: r.clock }), ws);
      this.#scheduleAlarm();
    }
    this.#send(ws, JSON.stringify({ type: "ack", seq: msg.seq, clock: r.clock, restamped: re.ops }));
  }

  // Write-back, alarms, compaction ----------------------------------------------------------------

  #setKv(patch) {
    Object.assign(this.kv, patch);
    this.storage.setKv(patch);
  }

  #dirty() {
    return Boolean(this.replica && this.api && this.replica.clock > this.kv.writtenClock);
  }

  #writebackDue() {
    if (!this.#dirty()) return Infinity;
    return Math.max(this.kv.lastWritebackAt + this.limits.writebackIntervalMs, this.kv.retryAt);
  }

  #scheduleAlarm() {
    const now = this.now();
    let next = this.#writebackDue();
    for (const s of this.sockets()) {
      if (this.gone.has(s)) continue;
      const a = this.#att(s);
      if (a && !a.joined) next = Math.min(next, a.at + this.limits.joinTimeoutMs);
    }
    if (this.replica && this.replica.tombstones > 0) next = Math.min(next, (this.kv.lastCompactAt || now) + this.limits.compactEveryMs);
    if (next !== Infinity) this.setAlarm(Math.max(next, now));
  }

  /** Writes the merged document to the API. At most one runs at a time. */
  async writeback(reason = "interval") {
    if (!this.#dirty()) return;
    if (this.writing) return this.writing;
    this.writing = this.#writeOnce(reason).finally(() => (this.writing = null));
    return this.writing;
  }

  async #writeOnce(reason) {
    const r = this.replica;
    const clock = r.clock;
    const document = r.toDocument();
    let res;
    try {
      res = await this.api.save({ clock, document });
    } catch (error) {
      res = { status: 0, error };
    }
    const now = this.now();
    if (res.status >= 200 && res.status < 300) {
      this.#setKv({ writtenClock: Math.max(this.kv.writtenClock, clock), syncedVersion: res.version ?? this.kv.syncedVersion, lastWritebackAt: now, failures: 0, retryAt: 0 });
      this.log({ event: "room.writeback", boardId: this.boardId, reason, clock, elements: document.elements.length });
    } else if (res.status === 410) {
      await this.#boardGone();
      return;
    } else {
      const failures = this.kv.failures + 1;
      const delay = Math.min(this.limits.writebackRetryMaxMs, this.limits.writebackIntervalMs * 2 ** Math.min(failures, 10));
      this.#setKv({ failures, retryAt: now + delay });
      this.log({ event: "room.writeback_failed", boardId: this.boardId, reason, status: res.status, failures });
    }
    this.#scheduleAlarm();
  }

  async alarm() {
    const now = this.now();
    for (const s of this.sockets()) {
      if (this.gone.has(s)) continue;
      const a = this.#att(s);
      if (a && !a.joined && now - a.at >= this.limits.joinTimeoutMs) this.#fail(s, "join_timeout", "Join took too long", CLOSE_CODES.joinTimeout);
    }
    if (!this.replica) await this.#ensureLoaded(false);
    if (this.#dirty() && now >= this.#writebackDue()) await this.writeback("interval");
    if (this.replica && this.replica.tombstones > 0 && now >= (this.kv.lastCompactAt || 0) + this.limits.compactEveryMs) {
      const floor = this.storage.tombstoneFloor(now - this.limits.tombstoneTtlMs);
      if (floor !== null && floor > this.replica.floor) {
        this.replica.compact(floor);
        this.storage.compact(floor);
        this.#setKv({ floor });
      }
      this.#setKv({ lastCompactAt: now });
    }
    this.#scheduleAlarm();
  }

  // Internal API -----------------------------------------------------------------------------------

  /** Closes a user's connections (role change, removal) or everyone's (board deleted). */
  async revoke({ userId = null, all = false, deleted = false }) {
    if (deleted) {
      await this.#boardGone();
      return { closed: -1 };
    }
    let closed = 0;
    for (const s of [...this.sockets()]) {
      if (this.gone.has(s)) continue;
      const a = this.#att(s);
      if (all || (a?.joined && a.userId === userId)) {
        this.#fail(s, "revoked", "Your access to this board changed", CLOSE_CODES.revoked);
        closed++;
      }
    }
    return { closed };
  }

  async #boardGone() {
    this.replica = null;
    this.kv = null;
    this.sizes = null;
    this.storage.reset();
    this.peers.clear();
    for (const s of [...this.sockets()]) if (!this.gone.has(s)) this.#fail(s, "board_deleted", "This board was deleted", CLOSE_CODES.boardDeleted);
    this.log({ event: "room.deleted", boardId: this.boardId });
  }
}
