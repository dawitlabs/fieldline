/**
 * HMAC-SHA256 room tickets and signed internal requests (docs/realtime.md). WebCrypto only, so the
 * same module runs in the Worker, in Node 22+ (the API can import it) and in tests.
 *
 * Ticket: "v1.<base64url(JSON claims)>.<base64url(HMAC(secret, 'v1.' + payload))>"
 * Claims: {board, sub, name, role, iat, exp, jti}; exp - iat at most 60 seconds.
 * Request signature header: "t=<unix seconds>,v1=<hex HMAC(secret, t + '.' + METHOD + '.' + path + '.' + body)>"
 */

export const TICKET_TTL_SECONDS = 60;
export const CLOCK_SKEW_SECONDS = 5;
export const REQUEST_TOLERANCE_SECONDS = 300;
const ROLES = ["viewer", "commenter", "editor"];
const enc = new TextEncoder();

function b64urlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function b64urlDecode(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

async function key(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("HMAC secret must be at least 32 characters");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signTicket(secret, { board, sub, name, role, jti = b64urlEncode(crypto.getRandomValues(new Uint8Array(18))), now = Date.now(), ttl = TICKET_TTL_SECONDS }) {
  const iat = Math.floor(now / 1000);
  const payload = b64urlEncode(enc.encode(JSON.stringify({ board, sub, name, role, iat, exp: iat + ttl, jti })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(`v1.${payload}`)));
  return `v1.${payload}.${b64urlEncode(sig)}`;
}

const claimsOk = (c) =>
  c &&
  typeof c === "object" &&
  typeof c.board === "string" &&
  /^[A-Za-z0-9_-]{1,64}$/.test(c.board) &&
  typeof c.sub === "string" &&
  c.sub.length >= 1 &&
  c.sub.length <= 128 &&
  typeof c.name === "string" &&
  c.name.length <= 200 &&
  ROLES.includes(c.role) &&
  Number.isSafeInteger(c.iat) &&
  Number.isSafeInteger(c.exp) &&
  c.exp > c.iat &&
  c.exp - c.iat <= TICKET_TTL_SECONDS &&
  typeof c.jti === "string" &&
  /^[A-Za-z0-9_-]{16,64}$/.test(c.jti);

/**
 * @returns {Promise<{ok: true, claims: object} | {ok: false, code: "bad_ticket" | "ticket_expired" | "wrong_board"}>}
 */
export async function verifyTicket(secret, ticket, { boardId, now = Date.now() }) {
  if (typeof ticket !== "string" || ticket.length > 4096) return { ok: false, code: "bad_ticket" };
  const parts = ticket.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return { ok: false, code: "bad_ticket" };
  const sig = b64urlDecode(parts[2]);
  const body = b64urlDecode(parts[1]);
  if (!sig || !body) return { ok: false, code: "bad_ticket" };
  const valid = await crypto.subtle.verify("HMAC", await key(secret), sig, enc.encode(`v1.${parts[1]}`));
  if (!valid) return { ok: false, code: "bad_ticket" };
  let claims;
  try {
    claims = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, code: "bad_ticket" };
  }
  if (!claimsOk(claims)) return { ok: false, code: "bad_ticket" };
  const t = now / 1000;
  if (t > claims.exp + CLOCK_SKEW_SECONDS || claims.iat > t + CLOCK_SKEW_SECONDS) return { ok: false, code: "ticket_expired" };
  if (claims.board !== boardId) return { ok: false, code: "wrong_board" };
  return { ok: true, claims };
}

export async function signRequest(secret, { method, path, body = "", now = Date.now() }) {
  const t = Math.floor(now / 1000);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(`${t}.${method.toUpperCase()}.${path}.${body}`)));
  return `t=${t},v1=${hex(sig)}`;
}

/** Constant-time check of a request signature header made by signRequest. */
export async function verifyRequest(secret, header, { method, path, body = "", now = Date.now(), tolerance = REQUEST_TOLERANCE_SECONDS }) {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(typeof header === "string" ? header : "");
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(now / 1000 - t) > tolerance) return false;
  const sig = Uint8Array.from(m[2].match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", await key(secret), sig, enc.encode(`${t}.${method.toUpperCase()}.${path}.${body}`));
}
