/**
 * RoomCore storage on a Durable Object's SQLite database. The registers table is the merged board:
 * one row per element, asset record and the board meta, with its winning stamp; value NULL is a
 * tombstone, deleted_at says when it was written so old tombstones can be compacted.
 */
export class SqliteStorage {
  /** @param {DurableObjectStorage} storage */
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS registers (key TEXT PRIMARY KEY, value TEXT, clock INTEGER NOT NULL, client TEXT NOT NULL, deleted_at INTEGER);
      CREATE INDEX IF NOT EXISTS registers_tombstones ON registers (deleted_at) WHERE value IS NULL;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS used_tickets (jti TEXT PRIMARY KEY, exp INTEGER NOT NULL);
    `);
  }

  load() {
    const registers = this.sql
      .exec("SELECT key, value, clock, client FROM registers")
      .toArray()
      .map((r) => [r.key, r.value === null ? null : JSON.parse(r.value), r.clock, r.client]);
    const kv = Object.fromEntries(this.sql.exec("SELECT key, value FROM kv").toArray().map((r) => [r.key, JSON.parse(r.value)]));
    return { clock: kv.clock ?? 0, floor: kv.floor ?? 0, registers, kv };
  }

  putRegisters(ops, now) {
    this.storage.transactionSync(() => {
      for (const op of ops) {
        this.sql.exec(
          "INSERT INTO registers (key, value, clock, client, deleted_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, clock = excluded.clock, client = excluded.client, deleted_at = excluded.deleted_at",
          op.key,
          op.value === null ? null : JSON.stringify(op.value),
          op.clock,
          op.client,
          op.value === null ? now : null,
        );
      }
    });
  }

  setKv(patch) {
    this.storage.transactionSync(() => {
      for (const [k, v] of Object.entries(patch)) this.sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", k, JSON.stringify(v));
    });
  }

  getKv(key) {
    const rows = this.sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray();
    return rows.length ? JSON.parse(rows[0].value) : null;
  }

  useTicket(jti, exp, nowSeconds) {
    return this.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM used_tickets WHERE exp < ?", nowSeconds - 60);
      if (this.sql.exec("SELECT 1 FROM used_tickets WHERE jti = ?", jti).toArray().length) return false;
      this.sql.exec("INSERT INTO used_tickets (jti, exp) VALUES (?, ?)", jti, exp);
      return true;
    });
  }

  tombstoneFloor(before) {
    const row = this.sql.exec("SELECT MAX(clock) AS floor FROM registers WHERE value IS NULL AND deleted_at < ?", before).one();
    return row.floor ?? null;
  }

  compact(floor) {
    this.sql.exec("DELETE FROM registers WHERE value IS NULL AND clock <= ?", floor);
  }

  reset() {
    this.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM registers");
      this.sql.exec("DELETE FROM used_tickets");
      this.sql.exec("DELETE FROM kv WHERE key <> 'boardId'");
    });
  }
}
