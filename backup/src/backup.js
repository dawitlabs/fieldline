import { encryptEnvelope, gzip, pemToDer, sha256Hex } from "./envelope.js";

export const OBJECT_PREFIX = "nightly/";
export const LATEST_MANIFEST = "latest.manifest.json";

const encoder = new TextEncoder();

/** 2027-01-01T03:15:00.123Z -> 2027-01-01T031500Z, sortable and safe in an object key. */
export function stamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "");
}

/**
 * One line per row: {"t":"<table>","r":<row as JSON>}. Rows arrive as JSON text from Postgres
 * (row_to_json), so they are spliced in without being parsed again.
 */
export function toJsonLines(tables) {
  const lines = [];
  for (const table of tables) {
    const prefix = `{"t":${JSON.stringify(table.name)},"r":`;
    for (const row of table.rows) lines.push(`${prefix}${row}}`);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * Exports, encrypts, uploads, reads the object back to verify it, then writes the manifest. The
 * manifest is written last, so a backup without one is incomplete and restore tooling skips it.
 */
export async function runBackup({ snapshot, bucket, recipientPem, now = new Date(), log = () => {} }) {
  const plaintext = encoder.encode(toJsonLines(snapshot.tables));
  const plaintextSha256 = await sha256Hex(plaintext);
  const envelope = await encryptEnvelope(await gzip(plaintext), recipientPem);
  const ciphertextSha256 = await sha256Hex(envelope);
  const key = `${OBJECT_PREFIX}${stamp(now)}.flbk`;

  await bucket.put(key, envelope, { sha256: ciphertextSha256, httpMetadata: { contentType: "application/octet-stream" } });
  const stored = await bucket.get(key);
  const storedBytes = stored ? new Uint8Array(await stored.arrayBuffer()) : null;
  const storedSha256 = storedBytes ? await sha256Hex(storedBytes) : null;
  if (!storedBytes || storedBytes.byteLength !== envelope.byteLength || storedSha256 !== ciphertextSha256) {
    await bucket.delete(key);
    throw new Error(`Read-back check failed for ${key}: the stored object does not match what was uploaded`);
  }

  const manifest = {
    format: "fieldline-backup",
    version: 1,
    createdAt: now.toISOString(),
    object: key,
    migration: snapshot.migration,
    tables: snapshot.tables.map((t) => ({ name: t.name, rows: t.rows.length })),
    plaintextBytes: plaintext.byteLength,
    plaintextSha256,
    ciphertextBytes: envelope.byteLength,
    ciphertextSha256,
    recipientKeySha256: await sha256Hex(pemToDer(recipientPem, "PUBLIC KEY")),
  };
  const manifestJson = JSON.stringify(manifest, null, 2);
  await bucket.put(key.replace(/\.flbk$/, ".manifest.json"), manifestJson, { httpMetadata: { contentType: "application/json" } });
  // wrangler cannot list a bucket, so the drill starts from this fixed name.
  await bucket.put(LATEST_MANIFEST, manifestJson, { httpMetadata: { contentType: "application/json" } });
  log({ event: "backup.stored", object: key, tables: manifest.tables.length, rows: manifest.tables.reduce((n, t) => n + t.rows, 0), bytes: envelope.byteLength });
  return manifest;
}
