/**
 * Backup envelope, version 1. WebCrypto only, so the same code runs in workerd and Node.
 *
 *   offset  bytes  field
 *   0       8      magic "FLBACKUP" (ASCII)
 *   8       1      version (1)
 *   9       32     ephemeral X25519 public key (raw)
 *   41      16     HKDF salt (random)
 *   57      12     AES-GCM IV (random)
 *   69      rest   AES-256-GCM ciphertext of the gzip-compressed export, then the 16-byte tag
 *
 * key = HKDF-SHA256(ikm = X25519(ephemeral private, recipient public), salt, info = INFO || ephemeral
 * public || recipient public), 256 bits. The 69 header bytes are the GCM additional data, so any
 * change to them fails decryption. A fresh ephemeral key per backup means the Worker holds nothing
 * that can decrypt an old backup.
 */

export const MAGIC = "FLBACKUP";
export const VERSION = 1;
export const HEADER_BYTES = 69;
export const INFO = "fieldline-backup/v1";

const encoder = new TextEncoder();

export function pemToDer(pem, label) {
  const match = new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`).exec(pem);
  if (!match) throw new Error(`Expected a PEM ${label}`);
  return Uint8Array.from(atob(match[1].replace(/\s+/g, "")), (c) => c.charCodeAt(0));
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function importRecipient(pem) {
  return crypto.subtle.importKey("spki", pemToDer(pem, "PUBLIC KEY"), { name: "X25519" }, true, []);
}

/** Derives the AES key both sides agree on; `privateKey` is ours, `publicKey` is the other side's. */
export async function deriveAesKey({ privateKey, publicKey, salt, ephemeralRaw, recipientRaw, usage }) {
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const info = concat(encoder.encode(INFO), ephemeralRaw, recipientRaw);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, ikm, { name: "AES-GCM", length: 256 }, false, [usage]);
}

export async function encryptEnvelope(plaintext, recipientPem) {
  const recipient = await importRecipient(recipientPem);
  const recipientRaw = new Uint8Array(await crypto.subtle.exportKey("raw", recipient));
  const ephemeral = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  const ephemeralRaw = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey({ privateKey: ephemeral.privateKey, publicKey: recipient, salt, ephemeralRaw, recipientRaw, usage: "encrypt" });
  const header = concat(encoder.encode(MAGIC), Uint8Array.of(VERSION), ephemeralRaw, salt, iv);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: header }, key, plaintext));
  return concat(header, ciphertext);
}

export async function decryptEnvelope(envelope, privateKey) {
  const bytes = new Uint8Array(envelope);
  if (bytes.byteLength < HEADER_BYTES + 16 || new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC) throw new Error("Not a Fieldline backup file");
  if (bytes[8] !== VERSION) throw new Error(`Unsupported backup version ${bytes[8]}`);
  const header = bytes.subarray(0, HEADER_BYTES);
  const ephemeralRaw = bytes.slice(9, 41);
  const salt = bytes.slice(41, 57);
  const iv = bytes.slice(57, 69);
  const ephemeral = await crypto.subtle.importKey("raw", ephemeralRaw, { name: "X25519" }, true, []);
  const recipientRaw = await recipientRawFromPrivate(privateKey);
  const key = await deriveAesKey({ privateKey, publicKey: ephemeral, salt, ephemeralRaw, recipientRaw, usage: "decrypt" });
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: header }, key, bytes.subarray(HEADER_BYTES)));
  } catch {
    throw new Error("Decryption failed: wrong key, or the file was changed or truncated");
  }
}

/** WebCrypto cannot export a public key from an X25519 private key, so it is read from the JWK's x. */
async function recipientRawFromPrivate(privateKey) {
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  const base64 = jwk.x.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

export async function gzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

export async function gunzip(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
