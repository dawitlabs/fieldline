import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_BYTES } from "../assets.js";
import { isValidId } from "../state/ids.js";
import { COLOR_PATTERN, elementErrors } from "../state/schema.js";

/**
 * Wire protocol between the editor and a board room (docs/realtime.md). Every inbound message on
 * either side goes through parseClientMessage / parseServerMessage: JSON, a known type, exactly the
 * documented fields, bounded sizes, and operations that pass the engine's own element validation.
 */

export const PROTOCOL_VERSION = 1;

export const WIRE_LIMITS = Object.freeze({
  messageBytes: 2 * 1024 * 1024,
  batchBytes: 1024 * 1024,
  snapshotChunkBytes: 1024 * 1024,
  opsPerMessage: 2_000,
  ticketLength: 4_096,
  selection: 200,
  nameLength: 80,
  maxClockAhead: 1_000_000,
});

export const ROLES = Object.freeze(["viewer", "commenter", "editor"]);
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const ASSET_ID_PATTERN = /^a_[0-9a-f]{8,64}$/;
const KEY_PATTERN = /^(m|e:[A-Za-z0-9_-]{1,64}|a:a_[0-9a-f]{8,64})$/;

/** Error codes a room sends in {type: "error"} messages and as WebSocket close reasons. */
export const ERROR_CODES = Object.freeze([
  "malformed",
  "too_large",
  "rate_limited",
  "not_joined",
  "already_joined",
  "bad_ticket",
  "ticket_expired",
  "ticket_reused",
  "wrong_board",
  "client_in_use",
  "forbidden",
  "invalid_op",
  "clock_invalid",
  "board_full",
  "room_full",
  "join_timeout",
  "load_failed",
  "revoked",
  "board_deleted",
  "server_error",
]);

/** WebSocket close codes used by the room (4000-4999 are reserved for applications). */
export const CLOSE_CODES = Object.freeze({
  normal: 1000,
  policy: 1008,
  tooLarge: 1009,
  serverError: 1011,
  unauthorized: 4001,
  replaced: 4002,
  revoked: 4003,
  boardDeleted: 4004,
  joinTimeout: 4008,
  roomFull: 4010,
});

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasExactly = (o, required, optional = []) => {
  const keys = Object.keys(o);
  return required.every((k) => Object.hasOwn(o, k)) && keys.every((k) => required.includes(k) || optional.includes(k));
};
const isClock = (v) => Number.isSafeInteger(v) && v >= 0;
const isFiniteNumber = (v) => typeof v === "number" && Number.isFinite(v);

export function assetRecordErrors(a) {
  if (!isPlainObject(a) || !hasExactly(a, ["id", "mime", "width", "height", "bytes", "name"])) return ["asset record fields invalid"];
  const e = [];
  if (typeof a.id !== "string" || !ASSET_ID_PATTERN.test(a.id)) e.push("asset id invalid");
  if (!ALLOWED_IMAGE_TYPES.includes(a.mime)) e.push("asset mime invalid");
  for (const [k, max] of [["width", 1e6], ["height", 1e6], ["bytes", MAX_IMAGE_BYTES]]) if (!(isFiniteNumber(a[k]) && a[k] >= 0 && a[k] <= max)) e.push(`asset ${k} invalid`);
  if (typeof a.name !== "string" || a.name.length > 120) e.push("asset name invalid");
  return e;
}

export function boardMetaErrors(m) {
  if (!isPlainObject(m) || !hasExactly(m, ["title", "background"])) return ["meta fields invalid"];
  const e = [];
  if (typeof m.title !== "string" || m.title.length > 200) e.push("meta.title invalid");
  if (typeof m.background !== "string" || !COLOR_PATTERN.test(m.background)) e.push("meta.background invalid");
  return e;
}

/** @returns {string | null} the first problem with an operation, or null when it is acceptable */
export function opError(op, registry, { clientPattern = CLIENT_ID_PATTERN } = {}) {
  if (!isPlainObject(op) || !hasExactly(op, ["key", "value", "clock", "client"])) return "operation fields invalid";
  if (typeof op.key !== "string" || !KEY_PATTERN.test(op.key)) return "operation key invalid";
  if (!isClock(op.clock) || op.clock < 1) return "operation clock invalid";
  if (typeof op.client !== "string" || !clientPattern.test(op.client)) return "operation client invalid";
  const v = op.value;
  if (op.key === "m") return v !== null && boardMetaErrors(v).length === 0 ? null : "meta value invalid";
  if (v === null) return null;
  if (op.key.startsWith("a:")) {
    if (assetRecordErrors(v).length) return "asset value invalid";
    return v.id === op.key.slice(2) ? null : "asset id does not match key";
  }
  const errors = elementErrors(v, registry);
  if (errors.length) return `element invalid: ${errors[0]}`;
  return v.id === op.key.slice(2) ? null : "element id does not match key";
}

const fail = (code, reason) => ({ ok: false, code, reason });

function parseJson(text) {
  if (typeof text !== "string") return fail("malformed", "messages must be text");
  if (text.length > WIRE_LIMITS.messageBytes || (text.length * 3 > WIRE_LIMITS.messageBytes && new TextEncoder().encode(text).length > WIRE_LIMITS.messageBytes))
    return fail("too_large", `messages are limited to ${WIRE_LIMITS.messageBytes} bytes`);
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return fail("malformed", "not JSON");
  }
  if (!isPlainObject(msg) || typeof msg.type !== "string") return fail("malformed", "missing type");
  return { ok: true, message: msg };
}

function cursorOk(c) {
  return c === null || (isPlainObject(c) && hasExactly(c, ["x", "y"]) && isFiniteNumber(c.x) && isFiniteNumber(c.y) && Math.abs(c.x) <= 1e9 && Math.abs(c.y) <= 1e9);
}

function selectionOk(s) {
  return Array.isArray(s) && s.length <= WIRE_LIMITS.selection && s.every(isValidId);
}

function opsOk(ops, registry, opts) {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > WIRE_LIMITS.opsPerMessage) return `ops must hold 1 to ${WIRE_LIMITS.opsPerMessage} operations`;
  for (const op of ops) {
    const e = opError(op, registry, opts);
    if (e) return e;
  }
  return null;
}

/** Validates a message a client sent to a room. */
export function parseClientMessage(text, registry) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  const m = parsed.message;
  switch (m.type) {
    case "join":
      if (!hasExactly(m, ["type", "v", "ticket", "clientId"])) return fail("malformed", "join fields invalid");
      if (m.v !== PROTOCOL_VERSION) return fail("malformed", `protocol version ${PROTOCOL_VERSION} required`);
      if (typeof m.ticket !== "string" || m.ticket.length === 0 || m.ticket.length > WIRE_LIMITS.ticketLength) return fail("bad_ticket", "ticket missing");
      if (typeof m.clientId !== "string" || !CLIENT_ID_PATTERN.test(m.clientId)) return fail("malformed", "clientId invalid");
      return parsed;
    case "ops": {
      if (!hasExactly(m, ["type", "seq", "ops"]) || !Number.isSafeInteger(m.seq) || m.seq < 1) return fail("malformed", "ops fields invalid");
      const e = opsOk(m.ops, registry);
      return e ? { ...fail("invalid_op", e), seq: m.seq } : parsed;
    }
    case "presence":
      if (!hasExactly(m, ["type", "cursor", "selection"]) || !cursorOk(m.cursor) || !selectionOk(m.selection)) return fail("malformed", "presence fields invalid");
      return parsed;
    case "leave":
      return hasExactly(m, ["type"]) ? parsed : fail("malformed", "leave takes no fields");
    default:
      return fail("malformed", "unknown message type");
  }
}

const peerOk = (p) =>
  isPlainObject(p) &&
  typeof p.clientId === "string" &&
  CLIENT_ID_PATTERN.test(p.clientId) &&
  typeof p.userId === "string" &&
  typeof p.name === "string" &&
  p.name.length <= WIRE_LIMITS.nameLength &&
  typeof p.color === "string" &&
  COLOR_PATTERN.test(p.color) &&
  cursorOk(p.cursor) &&
  selectionOk(p.selection);

/**
 * Validates a message a room sent to a client. Room stamps are accepted from any client id,
 * including the empty id the room uses for documents it seeds itself.
 */
export function parseServerMessage(text, registry) {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  const m = parsed.message;
  const roomOps = { clientPattern: /^(|[A-Za-z0-9_-]{8,64})$/ };
  switch (m.type) {
    case "welcome":
      if (!hasExactly(m, ["type", "v", "clientId", "userId", "name", "color", "role", "clock", "floor", "peers"])) return fail("malformed", "welcome fields invalid");
      if (m.v !== PROTOCOL_VERSION || !ROLES.includes(m.role) || !isClock(m.clock) || !isClock(m.floor) || !Array.isArray(m.peers) || !m.peers.every(peerOk))
        return fail("malformed", "welcome values invalid");
      return parsed;
    case "snapshot": {
      if (!hasExactly(m, ["type", "part", "last", "registers"]) || !Number.isSafeInteger(m.part) || typeof m.last !== "boolean" || !Array.isArray(m.registers))
        return fail("malformed", "snapshot fields invalid");
      for (const r of m.registers) {
        if (!Array.isArray(r) || r.length !== 4) return fail("malformed", "register invalid");
        const [key, value, clock, client] = r;
        const e = opError({ key, value, clock, client }, registry, roomOps);
        if (e) return fail("invalid_op", e);
      }
      return parsed;
    }
    case "ops": {
      if (!hasExactly(m, ["type", "ops", "clock"]) || !isClock(m.clock)) return fail("malformed", "ops fields invalid");
      const e = opsOk(m.ops, registry, roomOps);
      return e ? fail("invalid_op", e) : parsed;
    }
    case "ack": {
      if (!hasExactly(m, ["type", "seq", "clock", "restamped"]) || !Number.isSafeInteger(m.seq) || !isClock(m.clock) || !Array.isArray(m.restamped)) return fail("malformed", "ack fields invalid");
      for (const op of m.restamped) if (opError(op, registry, roomOps)) return fail("invalid_op", "restamped operation invalid");
      return parsed;
    }
    case "presence":
      return hasExactly(m, ["type", "clientId", "userId", "name", "color", "cursor", "selection"]) && peerOk(m) ? parsed : fail("malformed", "presence fields invalid");
    case "leave":
      return hasExactly(m, ["type", "clientId"]) && typeof m.clientId === "string" && CLIENT_ID_PATTERN.test(m.clientId) ? parsed : fail("malformed", "leave fields invalid");
    case "error":
      return hasExactly(m, ["type", "code", "message"], ["seq"]) && ERROR_CODES.includes(m.code) && typeof m.message === "string" ? parsed : fail("malformed", "error fields invalid");
    default:
      return fail("malformed", "unknown message type");
  }
}
