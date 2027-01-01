import { createId } from "../engine/state/ids.js";
import { sameElement } from "../engine/state/store.js";
import { CLOSE_CODES, parseServerMessage, PROTOCOL_VERSION, WIRE_LIMITS } from "../engine/sync/protocol.js";
import { diffViews } from "../engine/sync/repair.js";
import { Replica } from "../engine/sync/replica.js";
import { createIndexedDbOutbox } from "./collab-outbox.js";

/**
 * Connects an Editor to a board room (docs/realtime.md). Load lazily:
 *   const { connectCollab } = await import("./collab.js");
 *   const session = connectCollab(editor, { boardId });
 *
 * Local commits become operations (batched, at most 20 messages a second); remote operations apply
 * through store.transact with source "remote", so they never enter undo history, and the history
 * is re-based onto them so undo keeps reverting only this session's own edits. Unacknowledged
 * operations persist in an outbox (IndexedDB by default) and replay after reconnecting with
 * exponential backoff. Remote cursors and selections draw through editor.overlayLayers.
 */

export const REALTIME_ORIGIN = "wss://realtime.fieldline.dawit.lol";
const FLUSH_MS = 50;
const PRESENCE_MS = 50;
const SAVE_MS = 100;
const PING_MS = 30_000;
const SILENCE_MS = 75_000;
const STOP_CODES = new Set([CLOSE_CODES.revoked, CLOSE_CODES.boardDeleted, CLOSE_CODES.replaced]);
const RESYNC_ERRORS = new Set(["forbidden", "invalid_op", "clock_invalid", "board_full"]);

async function defaultTicket({ boardId }) {
  const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}/ticket`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}" });
  if (!res.ok) throw Object.assign(new Error("Could not get a room ticket"), { status: res.status });
  const body = await res.json();
  return body.ticket;
}

const byClock = (a, b) => a.clock - b.clock || (a.key < b.key ? -1 : 1);

/**
 * @param {import('../engine/editor.js').Editor} editor
 * @param {{boardId: string, getTicket?: (info: {boardId: string}) => Promise<string>, url?: string,
 *   socketFactory?: (url: string) => WebSocket, outbox?: object, baseClock?: number,
 *   backoff?: {baseMs?: number, maxMs?: number}, random?: () => number}} options
 */
export function connectCollab(editor, options) {
  const session = new CollabSession(editor, options);
  session.start();
  return session;
}

export class CollabSession {
  constructor(editor, { boardId, getTicket = defaultTicket, url, socketFactory = (u) => new WebSocket(u), outbox, baseClock = 0, backoff = {}, random = Math.random }) {
    this.editor = editor;
    this.boardId = boardId;
    this.clientId = createId("c_");
    this.url = url ?? `${REALTIME_ORIGIN}/rooms/${encodeURIComponent(boardId)}`;
    this.getTicket = getTicket;
    this.socketFactory = socketFactory;
    this.outbox = outbox ?? createIndexedDbOutbox(boardId, this.clientId);
    this.backoff = { baseMs: 500, maxMs: 30_000, ...backoff };
    this.random = random;
    this.replica = Replica.fromDocument(editor.registry, editor.getSnapshot(), { clientId: this.clientId });
    this.replica.observe(baseClock);
    this.status = "idle";
    this.role = null;
    this.self = null;
    this.peers = new Map();
    this.ws = null;
    this.seq = 0;
    this.queue = new Map();
    this.inflight = new Map();
    this.attempt = 0;
    this.authFailures = 0;
    this.disposed = false;
    this.#listeners = new Map();
    this.#localEvents = [];
    this.#timers = {};
  }

  #listeners;
  #localEvents;
  #timers;
  #snapshot = null;
  #welcome = null;
  #forcedReadOnly = false;
  #lastHeard = 0;
  #cursor = null;
  #unsubs = [];

  on(event, fn) {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  #emit(event, payload) {
    for (const fn of [...(this.#listeners.get(event) ?? [])]) fn(payload, this);
  }

  #setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.#emit("status", status);
  }

  async start() {
    const ed = this.editor;
    this.#unsubs.push(ed.subscribe("change", (e) => this.#onLocalChange(e)));
    this.#unsubs.push(ed.subscribe("selection", () => this.#schedulePresence()));
    ed.overlayLayers?.add(this.#draw);
    this.#unsubs.push(() => ed.overlayLayers?.delete(this.#draw));
    if (ed.root?.addEventListener) {
      const move = (e) => {
        const rect = ed.root.getBoundingClientRect();
        this.#cursor = ed.screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        this.#schedulePresence();
      };
      const leave = () => {
        this.#cursor = null;
        this.#schedulePresence();
      };
      ed.root.addEventListener("pointermove", move);
      ed.root.addEventListener("pointerleave", leave);
      this.#unsubs.push(() => {
        ed.root.removeEventListener("pointermove", move);
        ed.root.removeEventListener("pointerleave", leave);
      });
    }
    if (typeof window !== "undefined") {
      const online = () => this.#reconnectNow();
      window.addEventListener("online", online);
      this.#unsubs.push(() => window.removeEventListener("online", online));
    }
    try {
      const saved = await this.outbox.load();
      if (this.disposed) return;
      this.replica.observe(saved.clock);
      const ops = saved.ops.map((op) => ({ ...op, client: this.clientId }));
      for (const op of ops) this.replica.observe(op.clock);
      if (ops.length) {
        this.#reconcile(this.replica.apply(ops).changes);
        for (const op of ops) this.queue.set(op.key, op);
      }
    } catch (error) {
      this.#emit("error", { code: "outbox_failed", message: String(error?.message ?? error) });
    }
    this.#connect();
  }

  // Local edits ---------------------------------------------------------------------------------

  #onLocalChange(e) {
    if (e.source === "remote" || this.disposed) return;
    // Deferred so the editor records the commit in history first; fix-ups and re-basing then see it.
    if (this.#localEvents.push(e) === 1) queueMicrotask(() => this.#drainLocal());
  }

  #drainLocal() {
    const events = this.#localEvents;
    this.#localEvents = [];
    for (const e of events) {
      if (this.disposed) return;
      const cs = e.reset ? this.#storeDiff() : e.changes;
      const { ops, changes } = this.replica.local(cs);
      this.#reconcile(changes);
      if (this.role === null || this.role === "editor") for (const op of ops) this.queue.set(op.key, op);
    }
    this.#scheduleFlush();
    this.#scheduleSave();
  }

  /** What the store holds that the replica does not, as a change set (after editor.load). */
  #storeDiff() {
    const store = this.editor.store;
    const elements = new Map();
    for (const [id, el] of store.elements) {
      const mine = this.replica.elements.get(id) ?? null;
      if (!mine || !sameElement(mine, el)) elements.set(id, [mine, el]);
    }
    for (const [id, mine] of this.replica.elements) if (!store.elements.has(id)) elements.set(id, [mine, null]);
    const assets = new Map();
    for (const [id, a] of store.assets) if (!sameElement(this.replica.assets.get(id) ?? null, a)) assets.set(id, [this.replica.assets.get(id) ?? null, a]);
    for (const [id, a] of this.replica.assets) if (!store.assets.has(id)) assets.set(id, [a, null]);
    const m = this.replica.meta;
    const meta = m && (m.title !== store.meta.title || m.background !== store.meta.background) ? [m, store.meta] : null;
    return { elements, assets, meta };
  }

  /**
   * Makes the store hold what the replica derived for the changed ids, as one transaction with
   * source "remote", and re-bases undo history onto it.
   */
  #reconcile(changes) {
    const { store, history } = this.editor;
    const result = store.transact(
      (tx) => {
        for (const [id, [, next]] of changes.elements) {
          const cur = tx.get(id);
          if (next === null) {
            if (cur) tx.remove(id);
          } else if (!cur) tx.create(next);
          else if (cur.type !== next.type) {
            tx.remove(id);
            tx.create(next);
          } else if (!sameElement(cur, next)) tx.replace(next);
        }
        for (const [id, [, next]] of changes.assets) {
          const cur = tx.getAsset(id);
          if (next === null) {
            if (cur) tx.removeAsset(id);
          } else if (!cur || !sameElement(cur, next)) tx.putAsset(next);
        }
        const m = changes.meta?.[1];
        if (m && (m.title !== tx.getMeta().title || m.background !== tx.getMeta().background)) tx.setMeta({ title: m.title, background: m.background });
      },
      { source: "remote", label: "Collaborator change" },
    );
    if (!result.ok) {
      this.#emit("error", { code: "apply_failed", message: result.error.message });
      this.#resync();
      return;
    }
    if (!result.noop) history?.rebase(result.changes);
  }

  // Connection ----------------------------------------------------------------------------------

  async #connect() {
    if (this.disposed || this.ws) return;
    this.#setStatus("connecting");
    let ticket;
    try {
      ticket = await this.getTicket({ boardId: this.boardId });
    } catch (error) {
      if (this.disposed) return;
      if ([401, 403, 404].includes(error?.status)) return this.#stop("no_access");
      return this.#retry();
    }
    if (this.disposed) return;
    let ws;
    try {
      ws = this.socketFactory(this.url);
    } catch {
      return this.#retry();
    }
    this.ws = ws;
    this.#snapshot = null;
    this.#welcome = null;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.#lastHeard = Date.now();
      ws.send(JSON.stringify({ type: "join", v: PROTOCOL_VERSION, ticket, clientId: this.clientId }));
      this.#setStatus("syncing");
      this.#startPing(ws);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.#lastHeard = Date.now();
      this.#onMessage(e.data);
    };
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.#onClose(e.code);
    };
  }

  #startPing(ws) {
    clearInterval(this.#timers.ping);
    this.#timers.ping = setInterval(() => {
      if (this.ws !== ws) return clearInterval(this.#timers.ping);
      if (Date.now() - this.#lastHeard > SILENCE_MS) {
        this.ws = null;
        try {
          ws.close(CLOSE_CODES.normal, "silent");
        } catch {
          // already closed
        }
        this.#onClose(1006);
        return;
      }
      try {
        ws.send("ping");
      } catch {
        // onclose follows
      }
    }, PING_MS);
  }

  #onClose(code) {
    clearInterval(this.#timers.ping);
    this.ws = null;
    this.#requeueInflight();
    if (this.peers.size) {
      this.peers.clear();
      this.#peersChanged();
    }
    if (this.disposed) return;
    if (STOP_CODES.has(code)) return this.#stop(code === CLOSE_CODES.revoked ? "revoked" : code === CLOSE_CODES.boardDeleted ? "board_deleted" : "replaced");
    if (code === CLOSE_CODES.unauthorized && ++this.authFailures >= 5) return this.#stop("no_access");
    this.#retry();
  }

  #requeueInflight() {
    const back = [...this.inflight.values()].flat();
    this.inflight.clear();
    for (const op of back) {
      const cur = this.queue.get(op.key);
      if (!cur || cur.clock < op.clock) this.queue.set(op.key, op);
    }
  }

  #retry() {
    if (this.disposed) return;
    this.#setStatus("offline");
    const { baseMs, maxMs } = this.backoff;
    const delay = Math.min(maxMs, baseMs * 2 ** this.attempt) * (0.5 + this.random() * 0.5);
    this.attempt = Math.min(this.attempt + 1, 16);
    clearTimeout(this.#timers.retry);
    this.#timers.retry = setTimeout(() => this.#connect(), delay);
  }

  #reconnectNow() {
    if (this.disposed || this.ws || this.status === "closed") return;
    clearTimeout(this.#timers.retry);
    this.#connect();
  }

  /** Drops the connection and joins again for a fresh snapshot. */
  #resync() {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    try {
      ws.close(CLOSE_CODES.normal, "resync");
    } catch {
      // already closed
    }
    clearInterval(this.#timers.ping);
    this.#requeueInflight();
    this.#connect();
  }

  #stop(reason) {
    this.#setStatus("closed");
    this.#emit("error", { code: reason, message: "The collaboration session ended" });
    this.#restoreReadOnly();
  }

  // Messages ------------------------------------------------------------------------------------

  #onMessage(data) {
    if (data === "pong") return;
    const parsed = parseServerMessage(data, this.editor.registry);
    if (!parsed.ok) {
      this.#emit("error", { code: parsed.code, message: parsed.reason });
      return;
    }
    const m = parsed.message;
    switch (m.type) {
      case "welcome":
        this.#welcome = m;
        this.#snapshot = [];
        this.role = m.role;
        this.self = { userId: m.userId, name: m.name, color: m.color };
        this.peers = new Map(m.peers.map((p) => [p.clientId, p]));
        this.#applyRole();
        this.#peersChanged();
        return;
      case "snapshot":
        if (!this.#snapshot) return;
        for (const r of m.registers) this.#snapshot.push(r);
        if (m.last) this.#onSnapshot();
        return;
      case "ops":
        this.replica.observe(m.clock);
        this.#reconcile(this.replica.apply(m.ops).changes);
        return;
      case "ack": {
        this.inflight.delete(m.seq);
        this.replica.observe(m.clock);
        if (m.restamped.length) this.#reconcile(this.replica.apply(m.restamped).changes);
        this.#scheduleSave();
        return;
      }
      case "presence":
        this.peers.set(m.clientId, { clientId: m.clientId, userId: m.userId, name: m.name, color: m.color, cursor: m.cursor, selection: m.selection });
        this.#peersChanged();
        return;
      case "leave":
        if (this.peers.delete(m.clientId)) this.#peersChanged();
        return;
      case "error":
        this.#onError(m);
        return;
    }
  }

  #onSnapshot() {
    const w = this.#welcome;
    const fresh = Replica.deserialize(this.editor.registry, { clock: w.clock, floor: w.floor, registers: this.#snapshot }, this.clientId);
    this.#snapshot = null;
    fresh.observe(this.replica.clock);
    const pending = [...this.queue.values()].sort(byClock);
    if (pending.length) fresh.apply(pending);
    const old = this.replica;
    this.replica = fresh;
    const metaChanged = JSON.stringify(old.meta) !== JSON.stringify(fresh.meta);
    this.#reconcile({ elements: diffViews(old.elements, fresh.elements), assets: diffViews(old.assets, fresh.assets), meta: metaChanged ? [old.meta, fresh.meta] : null });
    this.attempt = 0;
    this.authFailures = 0;
    this.#setStatus("online");
    if (this.role !== "editor") this.queue.clear();
    this.#flush();
    this.#schedulePresence();
  }

  #onError(m) {
    this.#emit("error", { code: m.code, message: m.message });
    if (m.seq === undefined) return;
    const batch = this.inflight.get(m.seq);
    if (!batch) return;
    this.inflight.delete(m.seq);
    if (m.code === "rate_limited") {
      for (const op of batch) if (!this.queue.has(op.key)) this.queue.set(op.key, op);
      this.#scheduleFlush(1000);
      return;
    }
    if (RESYNC_ERRORS.has(m.code)) {
      this.#scheduleSave();
      this.#resync();
    }
  }

  #applyRole() {
    const ed = this.editor;
    if (this.role !== "editor" && !ed.readOnly) {
      this.#forcedReadOnly = true;
      ed.setReadOnly?.(true);
    } else if (this.role === "editor") this.#restoreReadOnly();
  }

  #restoreReadOnly() {
    if (!this.#forcedReadOnly) return;
    this.#forcedReadOnly = false;
    this.editor.setReadOnly?.(false);
  }

  // Sending -------------------------------------------------------------------------------------

  #scheduleFlush(delay = FLUSH_MS) {
    if (this.#timers.flush || !this.queue.size) return;
    this.#timers.flush = setTimeout(() => {
      this.#timers.flush = 0;
      this.#flush();
    }, delay);
  }

  #flush() {
    if (this.status !== "online" || !this.ws || !this.queue.size) return;
    const ops = [...this.queue.values()].sort(byClock);
    this.queue.clear();
    let batch = [];
    let bytes = 0;
    const send = () => {
      if (!batch.length) return;
      const seq = ++this.seq;
      this.inflight.set(seq, batch);
      try {
        this.ws.send(JSON.stringify({ type: "ops", seq, ops: batch }));
      } catch {
        // onclose puts the batch back in the queue
      }
      batch = [];
      bytes = 0;
    };
    for (const op of ops) {
      const size = JSON.stringify(op).length;
      if (batch.length && (bytes + size > WIRE_LIMITS.batchBytes || batch.length >= WIRE_LIMITS.opsPerMessage)) send();
      batch.push(op);
      bytes += size;
    }
    send();
    this.#scheduleSave();
  }

  #scheduleSave() {
    if (this.#timers.save) return;
    this.#timers.save = setTimeout(() => {
      this.#timers.save = 0;
      this.#save();
    }, SAVE_MS);
  }

  #pendingOps() {
    const all = new Map();
    for (const op of [...this.inflight.values()].flat()) all.set(op.key, op);
    for (const op of this.queue.values()) if (!all.has(op.key) || all.get(op.key).clock < op.clock) all.set(op.key, op);
    return [...all.values()].sort(byClock);
  }

  #save() {
    return this.outbox.save({ clock: this.replica.clock, ops: this.#pendingOps() }).catch((error) => this.#emit("error", { code: "outbox_failed", message: String(error?.message ?? error) }));
  }

  /** Operations not yet acknowledged by the room. */
  get pending() {
    return this.#pendingOps().length;
  }

  #schedulePresence() {
    if (this.#timers.presence) return;
    this.#timers.presence = setTimeout(() => {
      this.#timers.presence = 0;
      if (this.status !== "online" || !this.ws) return;
      const selection = this.editor.getSelection().slice(0, WIRE_LIMITS.selection);
      const c = this.#cursor;
      const cursor = c && Number.isFinite(c.x) && Number.isFinite(c.y) ? { x: c.x, y: c.y } : null;
      try {
        this.ws.send(JSON.stringify({ type: "presence", cursor, selection }));
      } catch {
        // onclose follows
      }
    }, PRESENCE_MS);
  }

  // Presence drawing ----------------------------------------------------------------------------

  #peersChanged() {
    this.editor.renderer?.invalidate("overlay");
    this.#emit("peers", [...this.peers.values()]);
  }

  #draw = (ctx, editor, { outline }) => {
    for (const p of this.peers.values()) {
      for (const id of p.selection) {
        const el = editor.shown(id);
        if (el) outline(el, p.color, 2);
      }
      if (!p.cursor) continue;
      const s = editor.worldToScreen(p.cursor);
      ctx.save();
      ctx.translate(Math.round(s.x), Math.round(s.y));
      ctx.fillStyle = p.color;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, 16);
      ctx.lineTo(4.5, 12);
      ctx.lineTo(8, 19);
      ctx.lineTo(10.5, 18);
      ctx.lineTo(7, 11);
      ctx.lineTo(12.5, 11);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.font = '500 12px system-ui, -apple-system, "Segoe UI", sans-serif';
      const w = ctx.measureText(p.name).width + 10;
      ctx.beginPath();
      ctx.roundRect(12, 18, w, 18, 4);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(p.name, 17, 27);
      ctx.restore();
    }
  };

  // Lifecycle -----------------------------------------------------------------------------------

  /** Leaves the room, keeps unacknowledged operations in the outbox, and detaches from the editor. */
  async dispose() {
    if (this.disposed) return;
    if (this.#localEvents.length) this.#drainLocal();
    this.disposed = true;
    for (const t of ["retry", "flush", "save", "presence"]) clearTimeout(this.#timers[t]);
    clearInterval(this.#timers.ping);
    for (const off of this.#unsubs) off();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "leave" }));
        ws.close(CLOSE_CODES.normal, "leave");
      } catch {
        // already closed
      }
    }
    this.#requeueInflight();
    this.peers.clear();
    this.editor.renderer?.invalidate("overlay");
    this.#restoreReadOnly();
    this.#setStatus("closed");
    await this.#save();
    await this.outbox.close();
  }
}
