import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import { CollabSession } from "../../src/app/collab.js";
import { createMemoryOutbox } from "../../src/app/collab-outbox.js";
import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { moveElements } from "../../src/engine/state/operations.js";
import { normalizeElement } from "../../src/engine/state/schema.js";
import { headlessEditor } from "../../tests/support/headless-editor.js";
import { signRequest, signTicket, verifyRequest } from "../src/hmac.js";

/**
 * Runs the deployable bundle (dist/index.js from `wrangler deploy --dry-run`) in workerd through
 * Miniflare, with a SQLite-backed Durable Object and a fake API behind the write-back URL.
 */

const TICKET_SECRET = "ticket-secret-ticket-secret-ticket-01";
const WRITEBACK_SECRET = "writeback-secret-writeback-secret-01";
const ORIGIN = "https://fieldline.dawit.lol";
const SCRIPT = new URL("../dist/index.js", import.meta.url).pathname;
const registry = registerBuiltins(new Registry());
const rect = (id, props = {}) => normalizeElement({ ...registry.get("rect").defaults(), parentId: null, z: 0, ...props, id, type: "rect" }, registry);

const api = { boards: new Map(), saves: [], refused: 0 };

async function fakeApi(request) {
  const url = new URL(request.url);
  const m = /^\/api\/internal\/realtime\/boards\/([^/]+)$/.exec(url.pathname);
  const body = request.method === "PUT" ? await request.text() : "";
  if (!m || !(await verifyRequest(WRITEBACK_SECRET, request.headers.get("X-Fieldline-Signature"), { method: request.method, path: url.pathname, body }))) {
    api.refused++;
    return new Response("{}", { status: 401 });
  }
  const board = api.boards.get(m[1]) ?? { version: 1, document: { meta: { title: "Stored", background: "#ffffff" }, elements: [], assets: [] } };
  if (request.method === "GET") return Response.json(board);
  const payload = JSON.parse(body);
  api.saves.push(payload);
  const next = { version: board.version + 1, document: payload.document };
  api.boards.set(m[1], next);
  return Response.json({ version: next.version });
}

let mf;
let persist;

/** Options from the real wrangler.toml (binding, SQLite class, vars), plus test secrets and a fake API. */
function start() {
  const { workerOptions } = unstable_getMiniflareWorkerOptions(new URL("../wrangler.toml", import.meta.url).pathname);
  // The bundle is one ES module, so wrangler's rules for text, data and wasm imports do not apply;
  // Miniflare 5 refuses to convert them.
  delete workerOptions.modulesRules;
  return new Miniflare(
    convertV4MiniflareOptions({
      ...workerOptions,
      name: "fieldline-realtime",
      modules: true,
      scriptPath: SCRIPT,
      bindings: {
        ...workerOptions.bindings,
        ROOM_TICKET_SECRET: TICKET_SECRET,
        WRITEBACK_SECRET,
        WRITEBACK_URL: "https://api.test/api/internal/realtime/boards/{boardId}",
        MAX_ELEMENTS: "50",
      },
      outboundService: fakeApi,
      resourcePersistencePath: persist,
    }),
  );
}

before(() => {
  persist = mkdtempSync(join(tmpdir(), "fieldline-realtime-"));
  mf = start();
});

after(async () => {
  await mf?.dispose();
  rmSync(persist, { recursive: true, force: true });
});

const until = async (fn, ms = 5000, what = "condition") => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

let boardSeq = 0;
const newBoard = () => `board_${process.pid}_${++boardSeq}`;

/** Opens a raw protocol connection through the Worker's public route. */
async function raw(boardId, { origin = ORIGIN } = {}) {
  const res = await mf.dispatchFetch(`https://realtime.test/rooms/${boardId}`, { headers: { Upgrade: "websocket", Origin: origin } });
  if (!res.webSocket) return { status: res.status, body: await res.json() };
  const ws = res.webSocket;
  ws.accept();
  const c = { ws, messages: [], closed: null, clientId: `c_${Math.random().toString(36).slice(2, 12)}` };
  ws.addEventListener("message", (e) => c.messages.push(e.data === "pong" ? { type: "pong" } : JSON.parse(e.data)));
  ws.addEventListener("close", (e) => (c.closed = { code: e.code, reason: e.reason }));
  c.send = (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m));
  c.of = (type) => c.messages.filter((m) => m.type === type);
  c.op = (key, value, clock) => ({ key, value, clock, client: c.clientId });
  c.join = async (claims = {}) => {
    c.send({ type: "join", v: 1, ticket: await signTicket(TICKET_SECRET, { board: boardId, sub: "user-1", name: "Ada", role: "editor", ...claims }), clientId: c.clientId });
    if (!claims.expectFailure) await until(() => c.of("snapshot").some((s) => s.last) || c.closed, 5000, "snapshot");
  };
  return c;
}

/** Browser-WebSocket-shaped sockets over Miniflare, with a switch that simulates going offline. */
function socketFactory(net) {
  return (url) => {
    const s = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, ws: null };
    s.send = (t) => s.ws.send(t);
    s.close = (code, reason) => s.ws?.close(code, reason);
    const fail = () => {
      s.readyState = 3;
      s.onclose?.({ code: 1006, reason: "" });
    };
    if (net.offline) {
      setTimeout(fail, 5);
      return s;
    }
    mf.dispatchFetch(url.replace("wss://", "https://"), { headers: { Upgrade: "websocket", Origin: ORIGIN } }).then((res) => {
      if (!res.webSocket) return fail();
      s.ws = res.webSocket;
      s.ws.accept();
      net.sockets.add(s);
      s.ws.addEventListener("message", (e) => s.onmessage?.({ data: e.data }));
      s.ws.addEventListener("close", (e) => {
        net.sockets.delete(s);
        if (s.readyState === 3) return;
        s.readyState = 3;
        s.onclose?.({ code: e.code, reason: e.reason });
      });
      s.readyState = 1;
      s.onopen?.({});
    }, fail);
    return s;
  };
}

function collab(boardId, net, { sub = "user-a", name = "Ada", role = "editor", outbox = createMemoryOutbox() } = {}) {
  const editor = headlessEditor();
  const session = new CollabSession(editor, {
    boardId,
    url: `wss://realtime.test/rooms/${boardId}`,
    getTicket: () => signTicket(TICKET_SECRET, { board: boardId, sub, name, role }),
    socketFactory: socketFactory(net),
    outbox,
    backoff: { baseMs: 20, maxMs: 200 },
  });
  session.start();
  return { editor, session };
}

const docOf = (editor) => JSON.stringify([...editor.store.elements.values()].map((e) => JSON.stringify(e)).sort());

describe("realtime worker (workerd via Miniflare)", () => {
  it("answers health checks and refuses foreign origins and plain requests", async () => {
    assert.deepEqual(await (await mf.dispatchFetch("https://realtime.test/health")).json(), { ok: true });
    const foreign = await raw(newBoard(), { origin: "https://evil.example" });
    assert.equal(foreign.status, 403);
    assert.equal((await mf.dispatchFetch(`https://realtime.test/rooms/${newBoard()}`)).status, 426);
    assert.equal((await mf.dispatchFetch("https://realtime.test/rooms/bad%20id", { headers: { Upgrade: "websocket", Origin: ORIGIN } })).status, 404);
  });

  it("refuses bad, expired and foreign tickets", async () => {
    const board = newBoard();
    const bad = await raw(board);
    bad.send({ type: "join", v: 1, ticket: "v1.aaaa.bbbb", clientId: bad.clientId });
    await until(() => bad.closed);
    assert.equal(bad.closed.code, 4001);
    assert.equal(bad.of("error")[0].code, "bad_ticket");

    const expired = await raw(board);
    expired.send({ type: "join", v: 1, ticket: await signTicket(TICKET_SECRET, { board, sub: "u", name: "A", role: "editor", now: Date.now() - 120_000 }), clientId: expired.clientId });
    await until(() => expired.closed);
    assert.equal(expired.of("error")[0].code, "ticket_expired");

    const forged = await raw(board);
    forged.send({ type: "join", v: 1, ticket: await signTicket("x".repeat(40), { board, sub: "u", name: "A", role: "editor" }), clientId: forged.clientId });
    await until(() => forged.closed);
    assert.equal(forged.of("error")[0].code, "bad_ticket");
  });

  it("closes sockets that never complete a valid join within 10 seconds with 4008", { timeout: 30_000 }, async () => {
    const board = newBoard();
    const opened = Date.now();
    const silent = await raw(board);
    const chatty = await raw(board);
    chatty.send({ type: "presence", cursor: { x: 1, y: 2 }, selection: [] });
    const member = await raw(board);
    await member.join();
    await until(() => silent.closed && chatty.closed, 15_000, "join timeout");
    const waited = Date.now() - opened;
    assert.ok(waited >= 9_500 && waited <= 13_000, `closed after ${waited} ms`);
    for (const c of [silent, chatty]) {
      assert.deepEqual(c.closed, { code: 4008, reason: "join_timeout" });
      assert.equal(c.of("error").at(-1).code, "join_timeout");
    }
    assert.equal(chatty.of("error")[0].code, "not_joined");
    assert.equal(member.closed, null, "a joined socket stays open");
    member.ws.close(1000, "done");
  });

  it("refuses edits from viewers while sending them updates", async () => {
    const board = newBoard();
    const editor = await raw(board);
    await editor.join({ sub: "u-e" });
    const viewer = await raw(board);
    await viewer.join({ sub: "u-v", role: "viewer" });
    viewer.send({ type: "ops", seq: 1, ops: [viewer.op("e:r1", rect("r1"), 1)] });
    await until(() => viewer.of("error").length);
    assert.equal(viewer.of("error")[0].code, "forbidden");
    editor.send({ type: "ops", seq: 1, ops: [editor.op("e:r2", rect("r2"), 5)] });
    await until(() => viewer.of("ops").length === 1);
    assert.deepEqual(viewer.of("ops")[0].ops.map((o) => o.key), ["e:r2"]);
    assert.equal(editor.of("ops").length, 0);
  });

  it("rejects malformed and oversize messages", async () => {
    const board = newBoard();
    const c = await raw(board);
    await c.join();
    c.send("{nope");
    c.send({ type: "ops", seq: 3, ops: [c.op("e:r1", { ...rect("r1"), style: { evil: true } }, 1)] });
    await until(() => c.of("error").length === 2);
    assert.deepEqual(c.of("error").map((e) => e.code), ["malformed", "invalid_op"]);
    c.send(JSON.stringify({ type: "leave", pad: "x".repeat(2 * 1024 * 1024 + 10) }));
    await until(() => c.closed);
    assert.equal(c.closed.code, 1009);
  });

  it("broadcasts presence with server-assigned identity", async () => {
    const board = newBoard();
    const a = await raw(board);
    await a.join({ sub: "u-a", name: "Ada" });
    const b = await raw(board);
    await b.join({ sub: "u-b", name: "Bo" });
    a.send({ type: "presence", cursor: { x: 10, y: 20 }, selection: ["r1"] });
    await until(() => b.of("presence").some((p) => p.cursor));
    const p = b.of("presence").find((m) => m.cursor);
    assert.deepEqual([p.userId, p.name, p.cursor, p.selection], ["u-a", "Ada", { x: 10, y: 20 }, ["r1"]]);
    assert.match(p.color, /^#[0-9a-f]{6}$/);
    a.send("ping");
    await until(() => a.of("pong").length === 1, 5000, "auto-response pong");
  });

  it("two editors converge through the real room, without remote edits in undo history", async () => {
    const board = newBoard();
    const net = { offline: false, sockets: new Set() };
    const a = collab(board, net, { sub: "u-a" });
    const b = collab(board, net, { sub: "u-b", name: "Bo" });
    await until(() => a.session.status === "online" && b.session.status === "online", 5000, "online");
    const r = a.editor.add("rect", { x: 0 });
    const e = b.editor.add("ellipse", { x: 300 });
    await until(() => a.editor.store.get(e.id) && b.editor.store.get(r.id), 5000, "both creates");
    a.editor.transaction("Move", (tx) => moveElements(tx, [e.id], 5, 5));
    b.editor.transaction("Rename", (tx) => tx.update(r.id, { text: "hello" }));
    await until(() => docOf(a.editor) === docOf(b.editor) && a.session.pending === 0 && b.session.pending === 0, 5000, "convergence");
    assert.equal(a.editor.store.get(r.id).text, "hello");
    assert.equal(a.editor.history.undoStack.length, 2, "a's history holds only a's own edits");
    await Promise.all([a.session.dispose(), b.session.dispose()]);
  });

  it("reconnects with pending operations and converges", async () => {
    const board = newBoard();
    const net = { offline: false, sockets: new Set() };
    const a = collab(board, net, { sub: "u-a" });
    const b = collab(board, net, { sub: "u-b" });
    await until(() => a.session.status === "online" && b.session.status === "online", 5000, "online");
    const shared = a.editor.add("rect", { x: 0 });
    await until(() => b.editor.store.get(shared.id));
    net.offline = true;
    for (const s of [...net.sockets]) s.ws.close(1001, "network down");
    await until(() => a.session.status === "offline" && b.session.status === "offline", 5000, "offline");
    const offlineA = a.editor.add("diamond", { x: 100 });
    b.editor.transaction("Move", (tx) => moveElements(tx, [shared.id], 40, 0));
    const offlineB = b.editor.add("ellipse", { x: 200 });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(a.session.pending > 0 && b.session.pending > 0);
    net.offline = false;
    await until(() => a.session.status === "online" && b.session.status === "online" && a.session.pending === 0 && b.session.pending === 0, 8000, "reconnect and replay");
    await until(() => docOf(a.editor) === docOf(b.editor), 5000, "convergence");
    for (const id of [shared.id, offlineA.id, offlineB.id]) assert.ok(a.editor.store.get(id), id);
    assert.equal(a.editor.store.get(shared.id).x, 40);
    await Promise.all([a.session.dispose(), b.session.dispose()]);
  });

  it("persists the merged board in SQLite and writes it back on last disconnect", async () => {
    const board = newBoard();
    api.boards.set(board, { version: 7, document: { meta: { title: "From API", background: "#ffffff" }, elements: [rect("seed")], assets: [] } });
    const c = await raw(board);
    await c.join();
    assert.ok(c.of("snapshot")[0].registers.some((r) => r[0] === "e:seed"), "an empty room seeds from the API");
    const savedWith = (id) => api.saves.find((s) => s.boardId === board && s.document.elements.some((e) => e.id === id));
    c.send({ type: "ops", seq: 1, ops: [c.op("e:r1", rect("r1", { x: 5 }), 100)] });
    await until(() => savedWith("r1"), 5000, "first write-back, due at once");
    c.send({ type: "ops", seq: 2, ops: [c.op("e:r2", rect("r2", { z: 1 }), 101)] });
    await until(() => c.of("ack").length === 2);
    const started = Date.now();
    c.ws.close(1000, "bye");
    await until(() => savedWith("r2"), 5000, "last-disconnect write-back");
    assert.ok(Date.now() - started < 9000, "written on disconnect, not by the 10 second interval");
    const saved = savedWith("r2");
    assert.deepEqual(saved.document.elements.map((e) => e.id), ["r1", "r2", "seed"]);
    assert.equal(api.refused, 0, "every write-back carried a valid signature");

    await mf.dispose();
    mf = start();
    const again = await raw(board);
    await again.join({ sub: "user-2" });
    const keys = again.of("snapshot").flatMap((s) => s.registers.map((r) => r[0]));
    assert.ok(keys.includes("e:r2") && keys.includes("e:seed"), "the room state survived a restart");
  });

  it("enforces the configured element limit", async () => {
    const board = newBoard();
    const c = await raw(board);
    await c.join();
    const ops = Array.from({ length: 51 }, (_, i) => c.op(`e:n${i}`, rect(`n${i}`, { z: i }), 1));
    c.send({ type: "ops", seq: 1, ops });
    await until(() => c.of("error").length);
    assert.equal(c.of("error")[0].code, "board_full");
  });

  it("closes a revoked user's connections only for signed requests", async () => {
    const board = newBoard();
    const c = await raw(board);
    await c.join({ sub: "u-gone" });
    const path = `/internal/rooms/${board}/revoke`;
    const body = JSON.stringify({ userId: "u-gone" });
    const unsigned = await mf.dispatchFetch(`https://realtime.test${path}`, { method: "POST", body });
    assert.equal(unsigned.status, 401);
    const res = await mf.dispatchFetch(`https://realtime.test${path}`, { method: "POST", body, headers: { "X-Fieldline-Signature": await signRequest(WRITEBACK_SECRET, { method: "POST", path, body }) } });
    assert.deepEqual(await res.json(), { closed: 1 });
    await until(() => c.closed);
    assert.equal(c.closed.code, 4003);
  });
});
