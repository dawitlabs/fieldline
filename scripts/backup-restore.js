import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { decryptEnvelope, gunzip, pemToDer, sha256Hex } from "../backup/src/envelope.js";

/**
 * Restore drill for the nightly backups (docs/operations.md). Downloads nothing: give it a backup
 * file and its manifest from R2.
 *   node --env-file=.env.local scripts/backup-restore.js <backup.flbk> --key <private.pem> [--manifest <file>] [--drop]
 * Decrypts, checks the manifest's hashes and row counts, restores into a fresh fieldline_restore_<random>
 * schema of the database at DATABASE_URL_UNPOOLED (else DATABASE_URL) in one transaction, compares
 * row counts again, and with --drop removes the schema afterwards. Never prints key material.
 */

const MIGRATIONS = new URL("../server/db/migrations/", import.meta.url);
const RESTORE_SCHEMA = /^fieldline_restore_[0-9a-f]{12}$/;
const BATCH_ROWS = 500;
const quote = (name) => `"${name.replaceAll('"', '""')}"`;

export async function readPrivateKey(pem) {
  return crypto.subtle.importKey("pkcs8", pemToDer(pem, "PRIVATE KEY"), { name: "X25519" }, true, ["deriveBits"]);
}

/** Decrypts and decompresses, then checks both hashes and every table's row count against the manifest. */
export async function openBackup(envelope, privatePem, manifest) {
  if (manifest.format !== "fieldline-backup" || manifest.version !== 1) throw new Error("Not a version 1 Fieldline backup manifest");
  if ((await sha256Hex(envelope)) !== manifest.ciphertextSha256) throw new Error("The backup file does not match its manifest (ciphertext hash)");
  const plaintext = await gunzip(await decryptEnvelope(envelope, await readPrivateKey(privatePem)));
  if ((await sha256Hex(plaintext)) !== manifest.plaintextSha256) throw new Error("The decrypted export does not match its manifest (plaintext hash)");
  const tables = new Map(manifest.tables.map((t) => [t.name, []]));
  const text = new TextDecoder().decode(plaintext);
  for (const line of text.split("\n")) {
    if (!line) continue;
    const { t, r } = JSON.parse(line);
    const rows = tables.get(t);
    if (!rows) throw new Error(`The export has rows for ${t}, which the manifest does not list`);
    rows.push(r);
  }
  for (const { name, rows } of manifest.tables) {
    if (tables.get(name)?.length !== rows) throw new Error(`${name}: the export has ${tables.get(name)?.length} rows, the manifest says ${rows}`);
  }
  return tables;
}

async function applyMigrations(client, schema, migration) {
  if (!migration) throw new Error("The manifest has no migration id, so the matching schema is unknown");
  const journal = JSON.parse(await readFile(new URL("meta/_journal.json", MIGRATIONS), "utf8"));
  const entries = journal.entries.filter((e) => e.when <= migration.createdAt);
  if (!entries.some((e) => e.when === migration.createdAt)) {
    throw new Error(`This checkout has no migration created at ${migration.createdAt}; check out the commit the backup was taken from`);
  }
  for (const { tag } of entries) {
    const text = (await readFile(new URL(`${tag}.sql`, MIGRATIONS), "utf8")).replaceAll('"public".', `${quote(schema)}.`);
    if (/\bpublic\b/i.test(text)) throw new Error(`Migration ${tag} names the public schema in a way this script cannot redirect`);
    for (const statement of text.split("--> statement-breakpoint")) if (statement.trim()) await client.query(statement);
  }
}

/** Parents before children, from the foreign keys the migrations created. */
async function loadOrder(client, schema, names) {
  const { rows } = await client.query(
    `select child.relname as child, parent.relname as parent from pg_constraint k
     join pg_class child on child.oid = k.conrelid join pg_class parent on parent.oid = k.confrelid
     join pg_namespace n on n.oid = child.relnamespace where k.contype = 'f' and n.nspname = $1 and child.oid <> parent.oid`,
    [schema],
  );
  const order = [];
  const pending = new Set(names);
  while (pending.size) {
    const ready = [...pending].filter((name) => !rows.some((e) => e.child === name && pending.has(e.parent)));
    if (!ready.length) throw new Error(`Foreign keys form a cycle among: ${[...pending].join(", ")}`);
    for (const name of ready.sort()) {
      order.push(name);
      pending.delete(name);
    }
  }
  return order;
}

async function loadTable(client, schema, name, rows) {
  const target = `${quote(schema)}.${quote(name)}`;
  for (let i = 0; i < rows.length; i += BATCH_ROWS) {
    await client.query(`insert into ${target} overriding system value select * from json_populate_recordset(null::${target}, $1::json)`, [JSON.stringify(rows.slice(i, i + BATCH_ROWS))]);
  }
  const { rows: identities } = await client.query("select attname from pg_attribute where attrelid = $1::regclass and attidentity in ('a', 'd')", [target]);
  for (const { attname } of identities) {
    await client.query(`select setval(pg_get_serial_sequence($1, $2), coalesce((select max(${quote(attname)}) from ${target}), 0) + 1, false)`, [target, attname]);
  }
}

/** Restores into a new schema inside one transaction: a failure leaves nothing behind. */
export async function restore({ databaseUrl, manifest, tables, drop = false }) {
  const schema = `fieldline_restore_${randomBytes(6).toString("hex")}`;
  const client = new pg.Client({ connectionString: databaseUrl.replace(/([?&]sslmode=)(require|prefer|verify-ca)\b/, "$1verify-full") });
  await client.connect();
  try {
    await client.query("begin");
    try {
      await client.query(`create schema ${quote(schema)}`);
      await client.query(`set local search_path to ${quote(schema)}`);
      await applyMigrations(client, schema, manifest.migration);
      const { rows: created } = await client.query("select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind in ('r', 'p') order by 1", [schema]);
      const expected = manifest.tables.map((t) => t.name).sort();
      const actual = created.map((r) => r.relname).sort();
      if (expected.join() !== actual.join()) throw new Error(`Tables differ. Backup: ${expected.join(", ")}. Migrations: ${actual.join(", ")}`);
      for (const name of await loadOrder(client, schema, expected)) await loadTable(client, schema, name, tables.get(name) ?? []);
      const counts = [];
      for (const { name, rows } of manifest.tables) {
        const { rows: result } = await client.query(`select count(*)::int as n from ${quote(schema)}.${quote(name)}`);
        counts.push({ name, expected: rows, restored: result[0]?.n ?? -1 });
      }
      await client.query("commit");
      return { schema, counts, ok: counts.every((c) => c.expected === c.restored) };
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  } finally {
    if (drop && RESTORE_SCHEMA.test(schema)) await client.query(`drop schema if exists ${quote(schema)} cascade`).catch(() => {});
    await client.end();
  }
}

function parseArgs(argv) {
  const args = { file: null, key: null, manifest: null, drop: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--key") args.key = argv[++i];
    else if (arg === "--manifest") args.manifest = argv[++i];
    else if (arg === "--drop") args.drop = true;
    else if (!args.file && !arg.startsWith("--")) args.file = arg;
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (!args.file || !args.key) throw new Error("Usage: backup-restore.js <backup.flbk> --key <private.pem> [--manifest <file>] [--drop]");
  args.manifest ??= args.file.replace(/\.flbk$/, ".manifest.json");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("Set DATABASE_URL_UNPOOLED or DATABASE_URL");
  const manifest = JSON.parse(await readFile(args.manifest, "utf8"));
  const tables = await openBackup(await readFile(args.file), await readFile(args.key, "utf8"), manifest);
  console.log(`Decrypted ${manifest.object} (${manifest.createdAt}); hashes and row counts match the manifest.`);
  const result = await restore({ databaseUrl, manifest, tables, drop: args.drop });
  const width = Math.max(...result.counts.map((c) => c.name.length));
  for (const c of result.counts) console.log(`${c.name.padEnd(width)}  ${String(c.expected).padStart(8)}  ${String(c.restored).padStart(8)}  ${c.expected === c.restored ? "ok" : "MISMATCH"}`);
  console.log(args.drop ? `Restored into ${result.schema}, compared, and dropped it.` : `Restored into ${result.schema}. Drop it when done: drop schema ${result.schema} cascade;`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Restore failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
