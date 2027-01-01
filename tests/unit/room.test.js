import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { signRequest, signTicket, verifyRequest, verifyTicket } from "../../realtime/src/hmac.js";
import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { normalizeElement } from "../../src/engine/state/schema.js";
import { colorFor } from "../../realtime/src/room.js";
import { MemoryRoom } from "../support/memory-room.js";

const SECRET = "room-secret-room-secret-room-secret-0123";
const registry = registerBuiltins(new Registry());
const rect = (id, props = {}) => normalizeElement({ ...registry.get("rect").defaults(), parentId: null, z: 0, ...props, id, type: "rect" }, registry);

const until = async (fn, ms = 2000, what = "condition") => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
};

/** A raw protocol client on a memory room. */
function rawClient(room) {
  const ws = room.connect();
  const c = { ws, messages: [], closed: null, clientId: `c_${Math.random().toString(36).slice(2, 12)}` };
  ws.onmessage = (e) => c.messages.push(e.data === "pong" ? { type: "pong" } : JSON.parse(e.data));
  ws.onclose = (e) => (c.closed = e);
  c.opened = new Promise((r) => (ws.onopen = r));
  c.send = (msg) => ws.send(typeof msg === "string" ? msg : JSON.stringify(msg));
  c.of = (type) => c.messages.filter((m) => m.type === type);
  c.join = async (claims = {}, now) => {
    await c.opened;
    const ticket = await signTicket(SECRET, { board: room.boardId, sub: "user-1", name: "Ada", role: "editor", now, ...claims });
    c.send({ type: "join", v: 1, ticket, clientId: c.clientId });
  };
  c.joined = () => until(() => c.of("snapshot").some((m) => m.last), 2000, "snapshot");
  c.op = (key, value, clock) => ({ key, value, clock, client: c.clientId });
  return c;
}

async function joinedClient(room, claims) {
  const c = rawClient(room);
  await c.join(claims);
  await c.joined();
  return c;
}

describe("room tickets", () => {
  it("verifies signature, expiry, board and structure", async () => {
    const t = await signTicket(SECRET, { board: "b1", sub: "u1", name: "A", role: "editor" });
    assert.equal((await verifyTicket(SECRET, t, { boardId: "b1" })).ok, true);
    assert.equal((await verifyTicket(SECRET, t, { boardId: "b2" })).code, "wrong_board");
    assert.equal((await verifyTicket("x".repeat(40), t, { boardId: "b1" })).code, "bad_ticket");
    assert.equal((await verifyTicket(SECRET, t, { boardId: "b1", now: Date.now() + 70_000 })).code, "ticket_expired");
    const long = await signTicket(SECRET, { board: "b1", sub: "u1", name: "A", role: "editor", ttl: 3600 });
    assert.equal((await verifyTicket(SECRET, long, { boardId: "b1" })).code, "bad_ticket", "tickets may not live longer than 60 seconds");
    const owner = await signTicket(SECRET, { board: "b1", sub: "u1", name: "A", role: "owner" });
    assert.equal((await verifyTicket(SECRET, owner, { boardId: "b1" })).code, "bad_ticket");
    const [v, payload, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url")), role: "editor", sub: "u2" })).toString("base64url");
    assert.equal((await verifyTicket(SECRET, `${v}.${forged}.${sig}`, { boardId: "b1" })).code, "bad_ticket");
    await assert.rejects(signTicket("short", { board: "b1", sub: "u", name: "", role: "viewer" }));
  });

  it("signs and verifies internal requests, refusing tampering and stale timestamps", async () => {
    const h = await signRequest(SECRET, { method: "PUT", path: "/api/x", body: "{}" });
    assert.equal(await verifyRequest(SECRET, h, { method: "PUT", path: "/api/x", body: "{}" }), true);
    assert.equal(await verifyRequest(SECRET, h, { method: "PUT", path: "/api/y", body: "{}" }), false);
    assert.equal(await verifyRequest(SECRET, h, { method: "GET", path: "/api/x", body: "{}" }), false);
    assert.equal(await verifyRequest(SECRET, h, { method: "PUT", path: "/api/x", body: "{ }" }), false);
    assert.equal(await verifyRequest(SECRET, h, { method: "PUT", path: "/api/x", body: "{}", now: Date.now() + 600_000 }), false);
  });
});

describe("room core", () => {
  it("gives each user a stable color that never matches the editor's own selection orange", () => {
    const colors = new Set(Array.from({ length: 500 }, (_, i) => colorFor(`user-${i}`)));
    assert.ok(colors.size >= 6);
    assert.equal(colors.has("#e8590c"), false);
    assert.equal(colorFor("user-7"), colorFor("user-7"));
  });

  it("refuses bad, expired, foreign and reused tickets", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const bad = rawClient(room);
    await bad.opened;
    bad.send({ type: "join", v: 1, ticket: "v1.nope.nope", clientId: bad.clientId });
    await until(() => bad.closed);
    assert.equal(bad.closed.code, 4001);
    assert.equal(bad.of("error")[0].code, "bad_ticket");

    const expired = rawClient(room);
    await expired.join({}, Date.now() - 120_000);
    await until(() => expired.closed);
    assert.equal(expired.of("error")[0].code, "ticket_expired");

    const foreign = rawClient(room);
    await foreign.join({ board: "another" });
    await until(() => foreign.closed);
    assert.equal(foreign.of("error")[0].code, "wrong_board");

    const ticket = await signTicket(SECRET, { board: room.boardId, sub: "u", name: "A", role: "editor" });
    const first = rawClient(room);
    await first.opened;
    first.send({ type: "join", v: 1, ticket, clientId: first.clientId });
    await first.joined();
    const replay = rawClient(room);
    await replay.opened;
    replay.send({ type: "join", v: 1, ticket, clientId: replay.clientId });
    await until(() => replay.closed);
    assert.equal(replay.of("error")[0].code, "ticket_reused");
  });

  it("answers messages before join with not_joined and closes sockets that never join", async () => {
    let now = Date.now();
    const room = new MemoryRoom({ ticketSecret: SECRET, now: () => now });
    const c = rawClient(room);
    await c.opened;
    c.send({ type: "presence", cursor: null, selection: [] });
    await until(() => c.of("error").length);
    assert.equal(c.of("error")[0].code, "not_joined");
    assert.ok(room.alarmAt <= now + 10_000);
    now += 10_001;
    await room.runAlarm();
    await until(() => c.closed);
    assert.equal(c.closed.code, 4008);
  });

  it("refuses edits from viewers and commenters but still sends them updates", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const editor = await joinedClient(room, { sub: "u-e" });
    for (const role of ["viewer", "commenter"]) {
      const c = await joinedClient(room, { sub: `u-${role}`, role });
      assert.equal(c.of("welcome")[0].role, role);
      c.send({ type: "ops", seq: 1, ops: [c.op("e:r1", rect("r1"), 1)] });
      await until(() => c.of("error").length);
      assert.deepEqual(c.of("error")[0], { type: "error", code: "forbidden", message: "Your role cannot edit this board", seq: 1 });
      assert.equal(room.document().elements.some((e) => e.id === "r1"), false);
      editor.send({ type: "ops", seq: role === "viewer" ? 1 : 2, ops: [editor.op(`e:by_${role}`, rect(`by_${role}`), 5)] });
      await until(() => c.of("ops").length === 1, 2000, `${role} to receive the edit`);
    }
  });

  it("rejects oversize, malformed and invalid messages", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const c = await joinedClient(room);
    c.send("{not json");
    c.send({ type: "teleport" });
    c.send({ type: "presence", cursor: { x: 1, y: 2, z: 3 }, selection: [] });
    c.send({ type: "ops", seq: 7, ops: [c.op("e:r1", { ...rect("r1"), x: Number.MAX_VALUE }, 1)] });
    c.send({ type: "ops", seq: 8, ops: [{ ...c.op("e:r1", rect("r1"), 1), client: "c_someoneelse" }] });
    c.send({ type: "ops", seq: 9, ops: [c.op("e:r1", rect("r1"), 10_000_000)] });
    c.send({ type: "ops", seq: 10, ops: [c.op("e:r1", rect("r2"), 1)] });
    await until(() => c.of("error").length === 7);
    assert.deepEqual(c.of("error").map((e) => [e.code, e.seq]), [["malformed", undefined], ["malformed", undefined], ["malformed", undefined], ["invalid_op", 7], ["invalid_op", 8], ["clock_invalid", 9], ["invalid_op", 10]]);
    assert.equal(room.document().elements.length, 0);
    c.send(JSON.stringify({ type: "presence", cursor: null, selection: [], pad: "x".repeat(2 * 1024 * 1024) }));
    await until(() => c.closed);
    assert.equal(c.closed.code, 1009);
    assert.equal(c.of("error").at(-1).code, "too_large");
  });

  it("closes a socket that keeps sending rejected messages", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const c = await joinedClient(room);
    for (let i = 0; i < 19; i++) c.send("nope");
    await until(() => c.of("error").length === 19);
    assert.equal(c.closed, null);
    c.send("nope");
    await until(() => c.closed);
    assert.equal(c.closed.code, 1008);
  });

  it("broadcasts presence with the server's identity, throttled to 20 a second", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = await joinedClient(room, { sub: "u-a", name: "Ada\u202e evil" });
    const b = await joinedClient(room, { sub: "u-b", name: "Bo" });
    await until(() => a.of("presence").length === 1, 2000, "join presence");
    assert.equal(b.of("welcome")[0].peers[0].name, "Ada evil", "bidi controls are stripped from names");
    for (let i = 0; i < 40; i++) a.send({ type: "presence", cursor: { x: i, y: 0 }, selection: ["r1"] });
    await new Promise((r) => setTimeout(r, 50));
    const got = b.of("presence");
    assert.ok(got.length >= 15 && got.length <= 21, `received ${got.length}`);
    assert.deepEqual(Object.keys(got[0]).sort(), ["clientId", "color", "cursor", "name", "selection", "type", "userId"]);
    assert.equal(got[0].userId, "u-a");
    a.ws.close();
    await until(() => b.of("leave").length === 1);
    assert.equal(b.of("leave")[0].clientId, a.clientId);
  });

  it("merges, acknowledges and broadcasts operations", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = await joinedClient(room, { sub: "u-a" });
    const b = await joinedClient(room, { sub: "u-b" });
    a.send({ type: "ops", seq: 1, ops: [a.op("e:r1", rect("r1", { x: 1 }), 3)] });
    b.send({ type: "ops", seq: 1, ops: [b.op("e:r1", rect("r1", { x: 2 }), 2)] });
    await until(() => a.of("ack").length && b.of("ack").length);
    assert.equal(room.document().elements[0].x, 1, "the higher clock wins");
    assert.equal(b.of("ops").length, 1, "the winning write reaches the other client");
    assert.equal(a.of("ops").length, 0, "the losing write is not broadcast");
    assert.equal(a.of("ack")[0].clock, 3);
  });

  it("re-stamps writes that may target compacted tombstones and tells the sender", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = await joinedClient(room);
    a.send({ type: "ops", seq: 1, ops: [a.op("e:x", null, 9)] });
    await until(() => a.of("ack").length);
    room.core.replica.compact(9);
    a.send({ type: "ops", seq: 2, ops: [a.op("e:old", rect("old"), 4)] });
    await until(() => a.of("ack").length === 2);
    const ack = a.of("ack")[1];
    assert.equal(ack.restamped.length, 1);
    assert.ok(ack.restamped[0].clock > 9);
    assert.ok(room.document().elements.some((e) => e.id === "old"));
  });

  it("enforces the element limit and the connection limit", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET, limits: { maxElements: 2, maxSockets: 2 } });
    const a = await joinedClient(room);
    a.send({ type: "ops", seq: 1, ops: [a.op("e:a", rect("a"), 1), a.op("e:b", rect("b"), 1), a.op("e:c", rect("c"), 1)] });
    await until(() => a.of("error").length);
    assert.equal(a.of("error")[0].code, "board_full");
    await joinedClient(room, { sub: "u2" });
    const third = rawClient(room);
    await until(() => third.closed);
    assert.equal(third.closed.code, 4010);
  });

  it("refuses growth past the document byte limit so write-backs stay deliverable", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET, limits: { maxDocumentBytes: 20_000 } });
    const a = await joinedClient(room);
    a.send({ type: "ops", seq: 1, ops: [a.op("e:big", rect("big", { text: "x".repeat(15_000) }), 1)] });
    await until(() => a.of("ack").length === 1);
    a.send({ type: "ops", seq: 2, ops: [a.op("e:big2", rect("big2", { text: "y".repeat(8_000) }), 2)] });
    await until(() => a.of("error").length === 1);
    assert.equal(a.of("error")[0].code, "board_full");
    a.send({ type: "ops", seq: 3, ops: [a.op("e:big", null, 3), a.op("e:big2", rect("big2", { text: "y".repeat(8_000) }), 3)] });
    await until(() => a.of("ack").length === 2);
    assert.deepEqual(room.document().elements.map((e) => e.id), ["big2"]);
  });

  it("sends large boards as several snapshot parts", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = await joinedClient(room);
    const ops = [];
    for (let i = 0; i < 400; i++) ops.push(a.op(`e:r${i}`, rect(`r${i}`, { text: "x".repeat(4000), z: i }), 1));
    a.send({ type: "ops", seq: 1, ops });
    await until(() => a.of("ack").length);
    const b = await joinedClient(room, { sub: "u2" });
    const parts = b.of("snapshot");
    assert.ok(parts.length >= 2, `${parts.length} parts`);
    assert.equal(parts.reduce((n, p) => n + p.registers.length, 0), 400);
    assert.deepEqual(parts.map((p) => p.last), [...parts.slice(1).map(() => false), true]);
  });

  it("revokes one user's connections on request", async () => {
    const room = new MemoryRoom({ ticketSecret: SECRET });
    const a = await joinedClient(room, { sub: "u-a" });
    const b = await joinedClient(room, { sub: "u-b" });
    assert.deepEqual(await room.core.revoke({ userId: "u-b" }), { closed: 1 });
    await until(() => b.closed);
    assert.equal(b.closed.code, 4003);
    assert.equal(a.closed, null);
  });
});

describe("room write-back and refresh", () => {
  function fakeApi({ version = 1, document = { meta: { title: "Stored", background: "#ffffff" }, elements: [], assets: [] } } = {}) {
    const api = {
      version,
      document,
      saves: [],
      loads: 0,
      status: 200,
      async load() {
        api.loads++;
        return api.status === 410 ? null : { version: api.version, document: api.document };
      },
      async save(body) {
        api.saves.push(body);
        if (api.status === 200) api.version++;
        return { status: api.status, version: api.version };
      },
    };
    return api;
  }

  it("seeds an empty room from the stored board and writes back at most every 10 seconds", async () => {
    let now = 1_000_000_000_000;
    const api = fakeApi({ document: { meta: { title: "Stored", background: "#ffffff" }, elements: [rect("s1")], assets: [] } });
    const room = new MemoryRoom({ ticketSecret: SECRET, api, now: () => now });
    const a = rawClient(room);
    await a.join({}, now);
    await a.joined();
    assert.equal(api.loads, 1);
    assert.deepEqual(a.of("snapshot")[0].registers.map((r) => r[0]).sort(), ["e:s1", "m"]);
    a.send({ type: "ops", seq: 1, ops: [a.op("e:r1", rect("r1"), 5)] });
    await until(() => a.of("ack").length);
    assert.ok(room.alarmAt <= now + 10_000);
    await room.runAlarm();
    assert.equal(api.saves.length, 1);
    assert.deepEqual(api.saves[0].document.elements.map((e) => e.id), ["r1", "s1"]);
    assert.deepEqual(api.saves[0].document.meta, { title: "Stored", background: "#ffffff" });
    a.send({ type: "ops", seq: 2, ops: [a.op("e:r2", rect("r2"), 6)] });
    await until(() => a.of("ack").length === 2);
    now += 3_000;
    await room.runAlarm();
    assert.equal(api.saves.length, 1, "no second write inside 10 seconds");
    assert.equal(room.alarmAt, now + 7_000);
    now += 7_000;
    await room.runAlarm();
    assert.equal(api.saves.length, 2);
  });

  it("writes back on last disconnect and retries failures with backoff", async () => {
    let now = 1_000_000_000_000;
    const api = fakeApi();
    const room = new MemoryRoom({ ticketSecret: SECRET, api, now: () => now });
    const a = rawClient(room);
    await a.join({}, now);
    await a.joined();
    api.status = 503;
    a.send({ type: "ops", seq: 1, ops: [a.op("e:r1", rect("r1"), 5)] });
    await until(() => a.of("ack").length);
    a.ws.close();
    await until(() => api.saves.length === 1, 2000, "last-disconnect write-back");
    assert.equal(room.storage.kv.failures, 1);
    assert.equal(room.alarmAt, now + 20_000);
    api.status = 200;
    now += 20_000;
    await room.runAlarm();
    assert.equal(api.saves.length, 2);
    assert.equal(room.storage.kv.failures, 0);
    assert.equal(room.storage.kv.writtenClock, room.core.replica.clock);
  });

  it("lets a newer stored version win when the room wakes empty, and closes rooms of deleted boards", async () => {
    let now = 1_000_000_000_000;
    const api = fakeApi();
    const room = new MemoryRoom({ ticketSecret: SECRET, api, now: () => now });
    const a = rawClient(room);
    await a.join({}, now);
    await a.joined();
    a.send({ type: "ops", seq: 1, ops: [a.op("e:r1", rect("r1"), 5)] });
    await until(() => a.of("ack").length);
    a.ws.close();
    await until(() => api.saves.length === 1);
    api.version = 99;
    api.document = { meta: { title: "Restored", background: "#000000" }, elements: [rect("v1")], assets: [] };
    const b = rawClient(room);
    await b.join({ sub: "u2" }, now);
    await b.joined();
    assert.deepEqual(room.document().elements.map((e) => e.id), ["v1"]);
    assert.equal(room.document().meta.title, "Restored");
    const tomb = b.of("snapshot")[0].registers.find((r) => r[0] === "e:r1");
    assert.equal(tomb[1], null, "what the stored version lacks becomes a tombstone");
    api.status = 404;
    b.send({ type: "ops", seq: 2, ops: [b.op("e:r3", rect("r3"), 60)] });
    await until(() => b.of("ack").length === 1);
    now += 10_000;
    await room.runAlarm();
    assert.equal(b.closed, null, "a 404 is a failed write-back, never a deletion");
    assert.equal(room.storage.kv.failures, 1);
    api.status = 410;
    b.send({ type: "ops", seq: 1, ops: [b.op("e:r2", rect("r2"), 50)] });
    await until(() => b.of("ack").length === 2);
    now += 30_000;
    await room.runAlarm();
    await until(() => b.closed);
    assert.equal(b.closed.code, 4004);
    assert.equal(room.storage.registers.size, 0);
  });
});
