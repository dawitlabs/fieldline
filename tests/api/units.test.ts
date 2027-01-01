import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { DOCUMENT_LIMITS, validateDocument } from "../../server/board.ts";
import { hibpCheck } from "../../server/breach.ts";
import { servicesFromEnv } from "../../server/config.ts";
import { hashPassword, newRecoveryCode, normalizeRecoveryCode, PRODUCTION_SCRYPT, randomToken, verifyPassword } from "../../server/crypto.ts";
import { ApiError } from "../../server/http.ts";
import { coarseUserAgent } from "../../server/sessions.ts";
import { board } from "./harness.ts";

function apiError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected an ApiError");
}

describe("password hashing", () => {
  it("uses scrypt N=2^17, r=8, p=1 with a 16-byte salt and 64-byte key, and verifies only the right password", async () => {
    const stored = await hashPassword("a long enough passphrase", PRODUCTION_SCRYPT);
    const [kind, n, r, p, salt, key] = stored.split("$");
    assert.deepEqual([kind, n, r, p], ["scrypt", "131072", "8", "1"]);
    assert.equal(Buffer.from(salt ?? "", "base64url").length, 16);
    assert.equal(Buffer.from(key ?? "", "base64url").length, 64);
    assert.equal(await verifyPassword("a long enough passphrase", stored), true);
    assert.equal(await verifyPassword("a long enough passphrasE", stored), false);
  });

  it("salts every hash and rejects malformed stored values", async () => {
    const cost = { N: 2 ** 10, r: 8, p: 1 };
    assert.notEqual(await hashPassword("same password here", cost), await hashPassword("same password here", cost));
    assert.equal(await verifyPassword("x", "not-a-hash"), false);
  });
});

describe("tokens and recovery codes", () => {
  it("makes 32-byte base64url tokens", () => {
    const tokens = new Set(Array.from({ length: 100 }, randomToken));
    assert.equal(tokens.size, 100);
    for (const t of tokens) assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  });

  it("makes 80-bit codes in four groups and normalizes what people type", () => {
    const code = newRecoveryCode();
    assert.match(code, /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/);
    assert.equal(normalizeRecoveryCode(` ${code.toUpperCase().replaceAll("-", " ")} `), code.replaceAll("-", ""));
    assert.equal(normalizeRecoveryCode("O0-Il"), "0011");
  });

  it("records only a coarse device label", () => {
    assert.equal(coarseUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0"), "Edge on Windows");
    assert.equal(coarseUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1"), "Safari on iOS");
    assert.equal(coarseUserAgent(undefined), "Unknown device");
  });
});

describe("breached-password check", () => {
  const password = "correct horse battery staple";
  const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();

  it("sends only the five-character prefix, with padding, and finds the suffix", async () => {
    const seen: { url: string; padding: string | null }[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), padding: new Headers(init?.headers).get("Add-Padding") });
      return new Response(`0000000000000000000000000000000000A:0\r\n${sha1.slice(5)}:42\r\n`);
    }) as typeof fetch; // Test double with the fetch call signature.
    assert.equal(await hibpCheck(fake)(password), "breached");
    assert.equal(seen[0]?.url, `https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`);
    assert.equal(seen[0]?.padding, "true");
    assert.equal(seen[0]?.url.includes(sha1.slice(5)), false);
  });

  it("treats padding rows (count 0) as clean and failures as unavailable", async () => {
    const respond = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch; // Test double.
    assert.equal(await hibpCheck(respond(`${sha1.slice(5)}:0\n`))(password), "clean");
    assert.equal(await hibpCheck(respond("", 503))(password), "unavailable");
    assert.equal(await hibpCheck((async () => Promise.reject(new Error("offline"))) as typeof fetch)(password), "unavailable");
  });
});

describe("board validation for shares", () => {
  it("keeps only the canonical snapshot: no image bytes, no unknown keys", () => {
    const input = {
      ...board(1),
      assetData: { a_0123456789abcdef: "data:image/png;base64,iVBORw0KGgo=" },
      assets: [{ id: "a_0123456789abcdef", mime: "image/png", width: 1, height: 1, bytes: 10, name: "x.png", dataUrl: "data:image/png;base64,AAAA" }],
      extra: "dropped",
    };
    const result = validateDocument(input);
    const json = JSON.stringify(result.document);
    assert.equal(json.includes("data:image"), false);
    assert.equal(json.includes("dropped"), false);
    assert.deepEqual(Object.keys(result.document as object).sort(), ["assets", "elements", "meta"]);
    assert.equal(result.elementCount, 1);
    assert.equal(result.bytes, Buffer.byteLength(json));
  });

  it("rejects non-objects, broken elements and broken structure with 422", () => {
    for (const bad of [null, "board", [], { elements: "no" }, { elements: [{ id: "a", type: "rect", x: 1e12, y: 0, w: 1, h: 1 }] }, { elements: [{ id: "c", type: "rect", parentId: "ghost", x: 0, y: 0, w: 1, h: 1 }] }]) {
      const error = apiError(() => validateDocument(bad));
      assert.equal(error.status, 422, JSON.stringify(bad));
      assert.equal(error.code, "invalid_document");
    }
  });

  it("drops prototype keys, unsafe links and NUL characters", () => {
    const text = '{"meta":{},"elements":[{"id":"p1","type":"service","x":0,"y":0,"w":10,"h":10,"text":"a\\u0000b","meta":{"url":"javascript:alert(1)"},"__proto__":{"polluted":true}}],"assets":[]}';
    const result = validateDocument(JSON.parse(text));
    const [el] = (result.document as { elements: { text: string; meta: { url: string } }[] }).elements;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(el?.text, "ab");
    assert.equal(el?.meta.url, "");
    assert.equal(JSON.stringify(result.document).includes("__proto__"), false);
  });

  it("survives deeply nested hostile data without crashing", () => {
    const deep = `{"elements":[{"id":"d","type":"acme:x","x":0,"y":0,"w":1,"h":1,"data":${"[".repeat(50_000)}${"]".repeat(50_000)}}]}`;
    assert.doesNotThrow(() => {
      try {
        validateDocument(JSON.parse(deep));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
      }
    });
  });

  it("enforces 20,000 elements and 4 MiB with 413", () => {
    assert.equal(DOCUMENT_LIMITS.bytes, 4 * 1024 * 1024);
    assert.equal(apiError(() => validateDocument(board(DOCUMENT_LIMITS.elements + 1))).status, 413);
    const big = board(90, "x".repeat(49_000));
    assert.equal(apiError(() => validateDocument(big)).code, "document_too_large");
    assert.equal(validateDocument(board(7_000)).elementCount, 7_000);
  });

  it("measures 4 MiB as the canonical JSON, so about 7,700 plain shapes fit (the byte limit binds before 20,000)", () => {
    assert.equal(apiError(() => validateDocument(board(DOCUMENT_LIMITS.elements))).code, "document_too_large");
  });
});

describe("configuration", () => {
  it("names missing variables without printing any value", () => {
    assert.throws(() => servicesFromEnv({ DATABASE_URL: "postgresql://u:supersecret@db.example/x" }), (e: Error) => /FIELDLINE_SECRET/.test(e.message) && !/supersecret/.test(e.message)); // secret-scan: fake
    assert.throws(() => servicesFromEnv({ DATABASE_URL: "postgresql://db.example/x", FIELDLINE_SECRET: "short" }), /at least 32/);
  });
});
