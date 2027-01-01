import { compareStamps, diffViews, isLocalWrite, materialize, rederive, RepairContext } from "./repair.js";

/**
 * Per-element last-writer-wins replica of one board. Every element, asset record and the board
 * meta is a register holding {value, clock, client}; value null is a tombstone. A write wins when
 * its Lamport clock is higher, then by client id, then by the JSON of the value, so any two
 * replicas that saw the same writes hold the same registers whatever the order. The engine-facing
 * document is derived from the registers by materialize() (see repair.js).
 *
 * Operations: {key, value, clock, client} with key "e:<elementId>", "a:<assetId>" or "m".
 */

export const META_KEY = "m";
export const elementKey = (id) => `e:${id}`;
export const assetKey = (id) => `a:${id}`;

function freeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) freeze(v);
  }
  return o;
}

const metaValue = (m) => ({ title: m.title, background: m.background });

export class Replica {
  /**
   * @param {import('../entities/registry.js').Registry} registry
   * @param {{clientId?: string, clock?: number, floor?: number, registers?: Array<[string, any, number, string]>}} [state]
   */
  constructor(registry, { clientId = "", clock = 0, floor = 0, registers = [] } = {}) {
    this.registry = registry;
    this.clientId = clientId;
    this.clock = clock;
    /** Tombstones at or below this clock were compacted away; older writes to unknown keys are stale. */
    this.floor = floor;
    this.registers = new Map();
    this.ctx = new RepairContext(registry);
    this.#liveElements = new Map();
    this.assets = new Map();
    this.meta = null;
    for (const [key, value, c, client] of registers) {
      this.#write(key, { value: freeze(value), clock: c, client });
      if (c > this.clock) this.clock = c;
    }
    this.elements = materialize(this.#liveElements, this.ctx);
  }

  #liveElements;

  /** Replica whose registers all carry one stamp, for seeding a room from a stored document. */
  static fromDocument(registry, doc, { clientId = "", clock = 0, client = "" } = {}) {
    const registers = [];
    for (const el of doc.elements ?? []) registers.push([elementKey(el.id), el, clock, client]);
    for (const a of doc.assets ?? []) registers.push([assetKey(a.id), a, clock, client]);
    if (doc.meta) registers.push([META_KEY, metaValue(doc.meta), clock, client]);
    return new Replica(registry, { clientId, clock, registers });
  }

  static deserialize(registry, data, clientId = "") {
    return new Replica(registry, { clientId, clock: data.clock, floor: data.floor, registers: data.registers });
  }

  serialize() {
    const registers = [];
    for (const [key, r] of this.registers) registers.push([key, r.value, r.clock, r.client]);
    return { clock: this.clock, floor: this.floor, registers };
  }

  observe(clock) {
    if (clock > this.clock) this.clock = clock;
  }

  get tombstones() {
    let n = 0;
    for (const r of this.registers.values()) if (r.value === null) n++;
    return n;
  }

  /** The derived document: meta (title, background) or null, elements and assets sorted by id. */
  toDocument() {
    const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return { meta: this.meta, elements: [...this.elements.values()].sort(byId), assets: [...this.assets.values()].sort(byId) };
  }

  /**
   * Stamps a committed local change set (store shape: element and asset maps of [before, after],
   * meta [before, after]) with one new clock tick and applies it.
   * @returns {{ops: object[], changes: object}} ops to send, and how the derived document changed
   */
  local(cs) {
    const clock = ++this.clock;
    const client = this.clientId;
    const ops = [];
    for (const [id, [, after]] of cs.elements) ops.push({ key: elementKey(id), value: after ?? null, clock, client });
    for (const [id, [, after]] of cs.assets ?? []) ops.push({ key: assetKey(id), value: after ?? null, clock, client });
    if (cs.meta) {
      const [b, a] = cs.meta;
      if (b.title !== a.title || b.background !== a.background) ops.push({ key: META_KEY, value: metaValue(a), clock, client });
    }
    const frozen = ops.map((op) => freeze({ ...op, value: op.value && freeze(op.value) }));
    return { ops: frozen, changes: this.#integrate(frozen) };
  }

  /**
   * Merges operations from elsewhere. Writes that lose are ignored. A write to a key this replica
   * does not know, at or below the compaction floor, may target a compacted tombstone: it is
   * returned as stale and not applied (the room re-stamps those, see restamp()).
   * @returns {{applied: object[], stale: object[], changes: object}}
   */
  apply(ops) {
    const applied = [];
    const stale = [];
    const winners = [];
    const pending = new Map();
    for (const op of ops) {
      this.observe(op.clock);
      const cur = pending.get(op.key) ?? this.registers.get(op.key);
      if (!cur && op.key !== META_KEY && op.clock <= this.floor) {
        stale.push(op);
        continue;
      }
      if (cur && compareStamps(op, cur) <= 0) continue;
      const frozen = freeze({ key: op.key, value: op.value === null ? null : freeze(op.value), clock: op.clock, client: op.client });
      pending.set(op.key, frozen);
      winners.push(frozen);
      applied.push(frozen);
    }
    return { applied, stale, changes: this.#integrate(winners) };
  }

  /** Re-issues stale writes as new writes with one fresh clock tick, and applies them. */
  restamp(ops) {
    if (!ops.length) return { ops: [], changes: { elements: new Map(), assets: new Map(), meta: null } };
    const clock = ++this.clock;
    const fresh = ops.map((op) => freeze({ key: op.key, value: op.value === null ? null : freeze(op.value), clock, client: op.client }));
    const winners = fresh.filter((op) => {
      const cur = this.registers.get(op.key);
      return !cur || compareStamps(op, cur) > 0;
    });
    return { ops: fresh, changes: this.#integrate(winners) };
  }

  /** Drops tombstones stamped at or below floor. @returns {number} removed */
  compact(floor) {
    let n = 0;
    for (const [key, r] of this.registers) {
      if (r.value === null && r.clock <= floor) {
        this.registers.delete(key);
        n++;
      }
    }
    if (floor > this.floor) this.floor = floor;
    return n;
  }

  #write(key, reg) {
    this.registers.set(key, reg);
    if (key === META_KEY) this.meta = reg.value;
    else if (key.startsWith("e:")) {
      const id = key.slice(2);
      if (reg.value) this.#liveElements.set(id, reg);
      else this.#liveElements.delete(id);
    } else if (key.startsWith("a:")) {
      const id = key.slice(2);
      if (reg.value) this.assets.set(id, reg.value);
      else this.assets.delete(id);
    }
  }

  #integrate(winners) {
    const changes = { elements: new Map(), assets: new Map(), meta: null };
    if (!winners.length) return changes;
    const startRaw = new Map();
    const metaBefore = this.meta;
    for (const op of winners) {
      if (op.key.startsWith("e:") && !startRaw.has(op.key)) startRaw.set(op.key, this.registers.get(op.key)?.value ?? null);
      if (op.key.startsWith("a:") && !changes.assets.has(op.key.slice(2))) changes.assets.set(op.key.slice(2), [this.assets.get(op.key.slice(2)) ?? null, null]);
      this.#write(op.key, { value: op.value, clock: op.clock, client: op.client });
    }
    for (const [id, entry] of changes.assets) {
      entry[1] = this.assets.get(id) ?? null;
      if (entry[0] === entry[1]) changes.assets.delete(id);
    }
    if (metaBefore !== this.meta) changes.meta = [metaBefore, this.meta];

    let fast = true;
    const touched = [];
    for (const [key, prevRaw] of startRaw) {
      const id = key.slice(2);
      const shown = this.elements.get(id);
      const raw = this.registers.get(key).value;
      if (!shown || !isLocalWrite(prevRaw, raw, this.ctx)) {
        fast = false;
        break;
      }
      touched.push([id, shown, raw]);
    }
    if (fast) {
      for (const [id, shown, raw] of touched) {
        const next = rederive(shown, raw, this.ctx);
        if (next !== shown) {
          changes.elements.set(id, [shown, next]);
          this.elements.set(id, next);
        }
      }
    } else if (startRaw.size) {
      const next = materialize(this.#liveElements, this.ctx);
      changes.elements = diffViews(this.elements, next);
      this.elements = next;
    }
    return changes;
  }
}
