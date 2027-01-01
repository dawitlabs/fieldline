const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Reads every table of `schema` inside one REPEATABLE READ, READ ONLY transaction, so all tables
 * come from the same snapshot. `client` is anything with node-postgres's query(text, params):
 * the Neon serverless Client in the Worker, pg in the tests.
 */
export async function exportSnapshot(client, { schema, migrationsTable }) {
  if (!IDENTIFIER.test(schema)) throw new Error("BACKUP_SCHEMA must be a plain lowercase identifier");
  const [migrationSchema, migrationName, extra] = migrationsTable.split(".");
  if (extra !== undefined || !IDENTIFIER.test(migrationSchema ?? "") || !IDENTIFIER.test(migrationName ?? "")) {
    throw new Error("MIGRATIONS_TABLE must look like schema.table");
  }
  await client.query("begin isolation level repeatable read read only");
  try {
    const { rows: tableRows } = await client.query(
      `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind in ('r', 'p') and not c.relispartition order by c.relname`,
      [schema],
    );
    let migration = null;
    const { rows: present } = await client.query("select to_regclass($1) is not null as present", [`${migrationSchema}.${migrationName}`]);
    if (present[0]?.present) {
      const { rows } = await client.query(`select hash, created_at::text as created_at from ${quote(migrationSchema)}.${quote(migrationName)} order by created_at desc limit 1`);
      if (rows[0]) migration = { hash: rows[0].hash, createdAt: Number(rows[0].created_at) };
    }
    const tables = [];
    // One table at a time keeps a single result set in memory alongside the export built so far.
    for (const { name } of tableRows) {
      const { rows } = await client.query(`select row_to_json(t)::text as j from ${quote(schema)}.${quote(name)} t`);
      tables.push({ name, rows: rows.map((r) => r.j) });
    }
    await client.query("commit");
    return { migration, tables };
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  }
}
