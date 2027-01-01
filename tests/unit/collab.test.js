import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { signTicket } from "../../realtime/src/hmac.js";
import { CollabSession } from "../../src/app/collab.js";
import { createMemoryOutbox } from "../../src/app/collab-outbox.js";
import { History } from "../../src/engine/state/history.js";
import { createElement, moveElements } from "../../src/engine/state/operations.js";
import { MemoryRoom } from "../support/memory-room.js";
import { setup } from "./helpers.js";

const SECRET = "test-secret-test-secret-test-secret-0123";

/** The parts of Editor the adapter uses, over a real store, scene and history. */
function headlessEditor() {
  const { registry, store, scene, env } = setup();
  const history = new History(store);
  const listeners = new Map();
  const editor = {
    registry,
    store,
    scene,
    history,
    readOnly: false,
    selection: [],
    overlayLayers: new Set(),
    renderer: { invalidate() {} },
    subscribe(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    getSnapshot: () => store.snapshot(),
    getSelection: () => [...editor.selection],
    setSelection(ids) {
      editor.selection = ids;
      editor.emit("selection", ids);
    },
    setReadOnly(v) {
      editor.readOnly = v;
    },
    shown: (id) => store.get(id),
    worldToScreen: (p) => p,
    transaction(label, fn) {
      if (editor.readOnly) return { ok: false };
      const r = store.transact((tx) => fn(tx, env), { label, source: "edit" });
      if (r.ok && !r.noop) history.record(r.changes, { label });
      return r;
    },
    add(type, props = {}) {
      return editor.transaction("Add", (tx) => createElement(tx, env, type, props)).value;
    },
    undo() {
      const e = history.undo();
      return Boolean(e);
    },
  };
  store.subscribe((e) => {
    scene.apply(e);
    editor.emit("change", { changes: e.changes, reset: Boolean(e.reset), source: e.source ?? "edit" });
  });
  return editor;
}

const until = async (fn, ms = 3000, what = "condition") => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

const ticketFor = (room, { role = "editor", sub = "user-a", name = "Ada" } = {}) => () => signTicket(SECRET, { board: room.boardId, sub, name, role });

const live = new Set();
afterEach(async () => {
  for (const s of live) await s.dispose();
  live.clear();
});

function join(room, { role, sub, name, outbox, editor = headlessEditor() } = {}) {
  const session = new CollabSession(editor, {
    boardId: room.boardId,
    getTicket: ticketFor(room, { role, sub, name }),
    socketFactory: room.connect,
    outbox: outbox ?? createMemoryOutbox(),
    backoff: { baseMs: 5, maxMs: 40 },
  });
  session.start();
  live.add(session);
  return { editor, session };
}

const docOf = (editor) => JSON.stringify([...editor.store.elements.values()].map((e) => JSON.stringify(e)).sort());
const settled = (room, ...clients) => until(() => clients.every(({ session }) => session.status === "online" && session.pending === 0), 3000, "sessions to settle");

describe("collab adapter against an in-memory room", () => {
  it("two editors converge and remote edits never enter undo history", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = join(room, { sub: "user-a", name: "Ada" });
    const b = join(room, { sub: "user-b", name: "Bo" });
    await settled(room, a, b);
    const rect = a.editor.add("rect", { x: 0, y: 0 });
    await until(() => b.editor.store.get(rect.id), 2000, "b to see the rect");
    assert.equal(b.editor.history.undoStack.length, 0, "a remote create is not undoable on b");
    b.editor.transaction("Recolor", (tx) => tx.update(rect.id, { style: { fill: "#ff0000" } }));
    a.editor.transaction("Move", (tx) => moveElements(tx, [rect.id], 100, 0));
    await settled(room, a, b);
    await until(() => docOf(a.editor) === docOf(b.editor), 2000, "convergence");
    const merged = a.editor.store.get(rect.id);
    const recolorWon = merged.style.fill === "#ff0000" && merged.x === 0;
    const moveWon = merged.style.fill !== "#ff0000" && merged.x === 100;
    assert.ok(recolorWon || moveWon, "concurrent writes to one element: one whole version wins, the same on both");
    assert.equal(docOf(a.editor), JSON.stringify(room.document().elements.map((e) => JSON.stringify(e)).sort()));
    await Promise.all([a.session.dispose(), b.session.dispose()]);
  });

  it("undo on one editor reverts only its own change, everywhere", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = join(room, { sub: "user-a" });
    const b = join(room, { sub: "user-b" });
    await settled(room, a, b);
    const rect = a.editor.add("rect", { x: 0, y: 0 });
    await until(() => b.editor.store.get(rect.id));
    a.editor.transaction("Move", (tx) => moveElements(tx, [rect.id], 50, 0));
    await until(() => b.editor.store.get(rect.id).x === 50);
    b.editor.transaction("Rename", (tx) => tx.update(rect.id, { text: "from b" }));
    await until(() => a.editor.store.get(rect.id).text === "from b");
    assert.equal(a.editor.history.undoStack.length, 2, "a holds its own create and move only");
    assert.ok(a.editor.undo());
    await until(() => b.editor.store.get(rect.id).x === 0, 2000, "a's undo to reach b");
    assert.equal(b.editor.store.get(rect.id).text, "from b", "b's edit survives a's undo");
    assert.equal(a.editor.store.get(rect.id).text, "from b");
    assert.equal(b.editor.history.undoStack.length, 1);
    assert.ok(b.editor.undo());
    await until(() => a.editor.store.get(rect.id).text === "");
    assert.equal(a.editor.store.get(rect.id).x, 0);
    await Promise.all([a.session.dispose(), b.session.dispose()]);
  });

  it("queues edits while offline and converges after reconnecting with backoff", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = join(room, { sub: "user-a" });
    const b = join(room, { sub: "user-b" });
    await settled(room, a, b);
    const r1 = a.editor.add("rect", { x: 0 });
    await until(() => b.editor.store.get(r1.id));
    room.goOffline();
    await until(() => a.session.status === "offline" && b.session.status === "offline");
    const r2 = a.editor.add("ellipse", { x: 300 });
    a.editor.transaction("Move", (tx) => moveElements(tx, [r1.id], 10, 0));
    b.editor.transaction("Rename", (tx) => tx.update(r1.id, { text: "offline b" }));
    const r3 = b.editor.add("diamond", { x: 600 });
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(a.session.pending >= 2);
    await new Promise((r) => setTimeout(r, 60));
    room.goOnline();
    await settled(room, a, b);
    await until(() => docOf(a.editor) === docOf(b.editor), 2000, "convergence after reconnect");
    for (const id of [r1.id, r2.id, r3.id]) assert.ok(a.editor.store.get(id), id);
    assert.ok(a.session.attempt === 0 && b.session.attempt === 0);
    await Promise.all([a.session.dispose(), b.session.dispose()]);
  });

  it("replays unacknowledged operations persisted by a closed session", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const records = new Map();
    const first = join(room, { sub: "user-a", outbox: createMemoryOutbox(records) });
    await settled(room, first);
    room.goOffline();
    await until(() => first.session.status === "offline");
    const rect = first.editor.add("rect", { x: 42 });
    await first.session.dispose();
    assert.equal(records.get("memory").ops.length, 1, "the offline edit is in the outbox");
    room.goOnline();
    const second = join(room, { sub: "user-a", outbox: createMemoryOutbox(records) });
    await settled(room, second);
    assert.equal(room.document().elements.find((e) => e.id === rect.id)?.x, 42);
    await until(() => !records.has("memory"), 2000, "acknowledged operations to leave the outbox");
    await second.session.dispose();
  });

  it("makes viewers read-only and never sends their edits", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const owner = join(room, { sub: "user-a" });
    const viewer = join(room, { sub: "user-v", role: "viewer" });
    await settled(room, owner, viewer);
    assert.equal(viewer.editor.readOnly, true);
    assert.equal(viewer.session.role, "viewer");
    const rect = owner.editor.add("rect");
    await until(() => viewer.editor.store.get(rect.id), 2000, "viewers still receive edits");
    viewer.editor.store.transact((tx) => tx.update(rect.id, { x: 999 }), { source: "edit" });
    await new Promise((r) => setTimeout(r, 100));
    assert.notEqual(owner.editor.store.get(rect.id).x, 999);
    assert.equal(viewer.session.pending, 0);
    await viewer.session.dispose();
    assert.equal(viewer.editor.readOnly, false, "read-only is lifted when the session ends");
    await owner.session.dispose();
  });

  it("shares cursors and selections with names and colors", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = join(room, { sub: "user-a", name: "Ada" });
    const b = join(room, { sub: "user-b", name: "Bo" });
    await settled(room, a, b);
    const rect = a.editor.add("rect");
    a.editor.setSelection([rect.id]);
    await until(() => b.session.peers.get(a.session.clientId)?.selection[0] === rect.id, 2000, "presence");
    const peer = b.session.peers.get(a.session.clientId);
    assert.equal(peer.name, "Ada");
    assert.match(peer.color, /^#[0-9a-f]{6}$/);
    assert.equal(b.editor.overlayLayers.size, 1, "the adapter draws through the overlay hook");
    await a.session.dispose();
    await until(() => !b.session.peers.has(a.session.clientId), 2000, "leave");
    await b.session.dispose();
  });

  it("stops retrying after repeated ticket refusals", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const editor = headlessEditor();
    const session = new CollabSession(editor, { boardId: room.boardId, getTicket: async () => "v1.bad.ticket", socketFactory: room.connect, outbox: createMemoryOutbox(), backoff: { baseMs: 2, maxMs: 5 } });
    const errors = [];
    session.on("error", (e) => errors.push(e.code));
    session.start();
    live.add(session);
    await until(() => session.status === "closed", 3000, "the session to give up");
    assert.ok(errors.includes("bad_ticket"));
    assert.ok(errors.includes("no_access"));
  });
});
