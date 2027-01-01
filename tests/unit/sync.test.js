import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { elementErrors, graphErrors, LIMITS, normalizeElement } from "../../src/engine/state/schema.js";
import { DocumentStore } from "../../src/engine/state/store.js";
import { materialize, RepairContext } from "../../src/engine/sync/repair.js";
import { assetKey, elementKey, META_KEY, Replica } from "../../src/engine/sync/replica.js";
import { rng } from "./helpers.js";

const registry = registerBuiltins(new Registry());

function make(type, props = {}) {
  const d = registry.get(type).defaults();
  return normalizeElement({ ...d, parentId: null, z: 0, ...props, type, style: { ...(d.style ?? {}), ...(props.style ?? {}) }, data: { ...(d.data ?? {}), ...(props.data ?? {}) } }, registry);
}

const cs = (entries, extra = {}) => ({ elements: new Map(entries), assets: new Map(extra.assets ?? []), meta: extra.meta ?? null });
const op = (key, value, clock, client) => ({ key, value, clock, client });

function assertEngineAccepts(replica) {
  for (const el of replica.elements.values()) assert.deepEqual(elementErrors(el, registry), [], `element ${el.id} invalid`);
  assert.deepEqual(graphErrors(replica.elements, registry), []);
  const store = new DocumentStore(registry);
  store.load({ meta: {}, elements: [...replica.elements.values()], assets: [...replica.assets.values()] });
  assert.equal(store.elements.size, replica.elements.size);
}

const canonical = (replica) =>
  JSON.stringify({
    registers: replica.serialize().registers.sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    doc: replica.toDocument(),
  });

describe("sync registers: last writer wins", () => {
  it("higher clock wins, then client id, then value, regardless of order", () => {
    const v1 = make("rect", { id: "r1", x: 1 });
    const v2 = make("rect", { id: "r1", x: 2 });
    const v3 = make("rect", { id: "r1", x: 3 });
    const ops = [op("e:r1", v1, 5, "client-b1"), op("e:r1", v2, 5, "client-a1"), op("e:r1", v3, 4, "client-z1")];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const r = new Replica(registry);
      for (const i of order) r.apply([ops[i]]);
      assert.equal(r.elements.get("r1").x, 1, `order ${order}`);
    }
    const a = new Replica(registry);
    const b = new Replica(registry);
    const w = make("rect", { id: "r2", x: 10 });
    const x = make("rect", { id: "r2", x: 20 });
    a.apply([op("e:r2", w, 7, "client-a1"), op("e:r2", x, 7, "client-a1")]);
    b.apply([op("e:r2", x, 7, "client-a1"), op("e:r2", w, 7, "client-a1")]);
    assert.equal(a.elements.get("r2").x, b.elements.get("r2").x, "an exact stamp tie is still decided the same way everywhere");
  });

  it("is idempotent: applying the same operation twice changes nothing the second time", () => {
    const r = new Replica(registry);
    const o = op("e:r1", make("rect", { id: "r1" }), 3, "client-a1");
    assert.equal(r.apply([o]).applied.length, 1);
    const again = r.apply([o]);
    assert.equal(again.applied.length, 0);
    assert.equal(again.changes.elements.size, 0);
  });

  it("a tombstone beats older writes and loses to newer ones", () => {
    const r = new Replica(registry);
    r.apply([op("e:r1", make("rect", { id: "r1" }), 2, "client-a1"), op("e:r1", null, 3, "client-b1")]);
    assert.equal(r.elements.has("r1"), false);
    r.apply([op("e:r1", make("rect", { id: "r1", x: 9 }), 2, "client-c1")]);
    assert.equal(r.elements.has("r1"), false, "a late older write does not resurrect");
    r.apply([op("e:r1", make("rect", { id: "r1", x: 9 }), 4, "client-c1")]);
    assert.equal(r.elements.get("r1").x, 9);
  });

  it("stamps a local change set with one clock tick above everything seen", () => {
    const r = new Replica(registry, { clientId: "client-a1" });
    r.apply([op("e:x1", make("rect", { id: "x1" }), 41, "client-b1")]);
    const a = make("rect", { id: "a1", z: 1024 });
    const b = make("ellipse", { id: "b1", z: 2048 });
    const { ops, changes } = r.local(cs([["a1", [null, a]], ["b1", [null, b]]]));
    assert.deepEqual(ops.map((o) => [o.key, o.clock, o.client]), [["e:a1", 42, "client-a1"], ["e:b1", 42, "client-a1"]]);
    assert.deepEqual([...changes.elements.keys()].sort(), ["a1", "b1"]);
    assert.equal(r.clock, 42);
  });

  it("syncs board title and background, and asset records", () => {
    const r = new Replica(registry, { clientId: "client-a1" });
    const meta0 = { schemaVersion: 1, id: "b_1", title: "One", background: "#ffffff", createdAt: 1, updatedAt: 1 };
    const { ops } = r.local(cs([], { meta: [meta0, { ...meta0, title: "Two", updatedAt: 2 }] }));
    assert.deepEqual(ops[0].value, { title: "Two", background: "#ffffff" });
    assert.equal(r.local(cs([], { meta: [meta0, { ...meta0, updatedAt: 3 }] })).ops.length, 0, "meta fields other than title and background do not sync");
    const rec = { id: "a_0123456789abcdef", mime: "image/png", width: 10, height: 10, bytes: 100, name: "x.png" };
    const other = new Replica(registry);
    const res = other.apply([...ops, op(assetKey(rec.id), rec, 9, "client-a1")]);
    assert.deepEqual(res.changes.meta, [null, { title: "Two", background: "#ffffff" }]);
    assert.deepEqual(res.changes.assets.get(rec.id), [null, rec]);
    assert.equal(other.toDocument().meta.title, "Two");
  });

  it("round-trips through serialize and deserialize", () => {
    const r = new Replica(registry, { clientId: "client-a1" });
    r.local(cs([["a1", [null, make("rect", { id: "a1" })]]]));
    r.apply([op("e:gone", null, 3, "client-b1")]);
    const copy = Replica.deserialize(registry, JSON.parse(JSON.stringify(r.serialize())), "client-c1");
    assert.equal(canonical(copy), canonical(r));
    assert.equal(copy.tombstones, 1);
  });
});

describe("sync compaction", () => {
  it("drops old tombstones and reports writes that may target them as stale", () => {
    const r = new Replica(registry);
    r.apply([op("e:a1", null, 5, "client-a1"), op("e:b1", null, 9, "client-a1")]);
    assert.equal(r.compact(6), 1);
    assert.equal(r.floor, 6);
    const res = r.apply([op("e:a1", make("rect", { id: "a1" }), 4, "client-b1"), op("e:c1", make("rect", { id: "c1" }), 7, "client-b1")]);
    assert.deepEqual(res.stale.map((o) => o.key), ["e:a1"]);
    assert.deepEqual(res.applied.map((o) => o.key), ["e:c1"]);
    const { ops } = r.restamp(res.stale);
    assert.ok(ops[0].clock > 9);
    assert.ok(r.elements.has("a1"));
  });
});

describe("sync repair: merged documents always pass engine validation", () => {
  const apply = (r, ...ops) => r.apply(ops);

  it("frees connector ends bound to an element another client deleted", () => {
    const r = new Replica(registry);
    const c = make("connector", { id: "c1", data: { start: { x: 3, y: 4, targetId: "t1", anchor: { nx: 0.5, ny: 0 } }, end: { x: 90, y: 0, targetId: null, anchor: null } } });
    apply(r, op("e:t1", make("rect", { id: "t1" }), 1, "client-a1"), op("e:c1", c, 2, "client-b1"));
    assert.equal(r.elements.get("c1").data.start.targetId, "t1");
    apply(r, op("e:t1", null, 3, "client-a1"));
    assert.deepEqual(r.elements.get("c1").data.start, { x: 3, y: 4, targetId: null, anchor: null });
    assertEngineAccepts(r);
    apply(r, op("e:t1", make("rect", { id: "t1" }), 4, "client-a1"));
    assert.equal(r.elements.get("c1").data.start.targetId, "t1", "the binding comes back when the target does");
  });

  it("moves children of a vanished or non-container parent to the root", () => {
    const r = new Replica(registry);
    apply(r, op("e:k1", make("rect", { id: "k1", parentId: "f1" }), 1, "client-a1"), op("e:k2", make("rect", { id: "k2", parentId: "k3" }), 1, "client-a1"), op("e:k3", make("rect", { id: "k3" }), 1, "client-a1"));
    assert.equal(r.elements.get("k1").parentId, null);
    assert.equal(r.elements.get("k2").parentId, null);
    assertEngineAccepts(r);
  });

  it("breaks a parent cycle made by two concurrent moves, the same way on every replica", () => {
    const f1 = make("frame", { id: "f1" });
    const f2 = make("frame", { id: "f2" });
    const a = [op("e:f1", f1, 1, "client-a1"), op("e:f2", f2, 1, "client-a1")];
    const moveA = op("e:f1", { ...f1, parentId: "f2" }, 2, "client-a1");
    const moveB = op("e:f2", { ...f2, parentId: "f1" }, 2, "client-b1");
    const x = new Replica(registry);
    const y = new Replica(registry);
    x.apply([...a, moveA, moveB]);
    y.apply([...a, moveB]);
    y.apply([moveA]);
    assert.equal(canonical(x), canonical(y));
    assert.equal(x.elements.get("f1").parentId, null, "the smallest id in the cycle loses its parent");
    assert.equal(x.elements.get("f2").parentId, "f1");
    assertEngineAccepts(x);
  });

  it("cuts nesting deeper than the engine allows", () => {
    const r = new Replica(registry);
    const ops = [];
    for (let i = 0; i < LIMITS.depth + 3; i++) ops.push(op(`e:f${String(i).padStart(2, "0")}`, make("frame", { id: `f${String(i).padStart(2, "0")}`, parentId: i ? `f${String(i - 1).padStart(2, "0")}` : null }), 1, "client-a1"));
    r.apply(ops);
    assertEngineAccepts(r);
    assert.equal(r.elements.get(`f${LIMITS.depth + 1}`).parentId, null);
  });

  it("clears a frame placed inside a group and drops groups left with no children", () => {
    const r = new Replica(registry);
    apply(r, op("e:g1", make("group", { id: "g1" }), 1, "client-a1"), op("e:f1", make("frame", { id: "f1", parentId: "g1" }), 1, "client-a1"), op("e:g2", make("group", { id: "g2" }), 1, "client-a1"), op("e:g3", make("group", { id: "g3", parentId: "g2" }), 1, "client-a1"));
    assert.equal(r.elements.get("f1").parentId, null);
    assert.equal(r.elements.has("g1"), false);
    assert.equal(r.elements.has("g2"), false, "a group holding only empty groups is empty too");
    assertEngineAccepts(r);
  });

  it("spreads siblings that share a z key without changing their order", () => {
    const r = new Replica(registry);
    apply(r, op("e:b", make("rect", { id: "b", z: 1024 }), 1, "client-a1"), op("e:a", make("rect", { id: "a", z: 1024 }), 1, "client-b1"), op("e:c", make("rect", { id: "c", z: 2048 }), 1, "client-b1"));
    const z = (id) => r.elements.get(id).z;
    assert.ok(z("a") < z("b") && z("b") < z("c"), `${z("a")} ${z("b")} ${z("c")}`);
    assert.equal(z("a"), 1024);
  });

  it("leaves out an element whose own fields are invalid", () => {
    const r = new Replica(registry);
    apply(r, op("e:bad", { ...make("rect", { id: "bad" }), x: Number.MAX_VALUE }, 1, "client-a1"));
    assert.equal(r.elements.has("bad"), false);
  });
});

/**
 * Simulated clients edit their own views and exchange operations through arbitrary interleavings,
 * batchings and duplications. Every replica must end with identical registers and documents, and
 * every intermediate and final document must load into the engine.
 */
function simulate(seed, { clients = 3, steps = 160 } = {}) {
  const rand = rng(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const replicas = Array.from({ length: clients }, (_, i) => new Replica(registry, { clientId: `client-${i}xx` }));
  const log = [];
  const delivered = replicas.map(() => new Set());
  let nextId = 0;

  const randomChange = (r) => {
    const els = [...r.elements.values()];
    const containers = els.filter((e) => e.type === "frame" || e.type === "group");
    const bindable = els.filter((e) => registry.get(e.type)?.bindable);
    const roll = rand();
    const id = `n${seed}_${nextId++}`;
    if (roll < 0.3 || els.length < 3) {
      const type = pick(["rect", "rect", "ellipse", "frame", "group", "text"]);
      const parent = rand() < 0.4 && containers.length ? pick(containers).id : null;
      if (type === "group") {
        const child = make("rect", { id: `${id}k`, parentId: id, z: 0 });
        return cs([[id, [null, make("group", { id, parentId: parent, z: Math.floor(rand() * 3) * 1024 })]], [child.id, [null, child]]]);
      }
      return cs([[id, [null, make(type, { id, parentId: parent, z: Math.floor(rand() * 3) * 1024, x: Math.floor(rand() * 500) })]]]);
    }
    if (roll < 0.4 && bindable.length) {
      const end = (t) => ({ x: Math.floor(rand() * 100), y: 0, targetId: t ? t.id : null, anchor: null });
      return cs([[id, [null, make("connector", { id, z: 5000, data: { start: end(pick(bindable)), end: end(rand() < 0.7 ? pick(bindable) : null) } })]]]);
    }
    const target = pick(els);
    if (roll < 0.55) return cs([[target.id, [target, null]]]);
    if (roll < 0.7) return cs([[target.id, [target, { ...target, x: target.type === "connector" ? target.x : target.x + 10, text: `t${Math.floor(rand() * 99)}` }]]]);
    if (roll < 0.8 && containers.length) {
      const p = pick(containers);
      if (p.id !== target.id) return cs([[target.id, [target, { ...target, parentId: p.id }]]]);
    }
    if (roll < 0.87) return cs([[target.id, [target, { ...target, z: Math.floor(rand() * 3) * 1024 }]]]);
    if (roll < 0.93 && target.type === "connector" && bindable.length) {
      return cs([[target.id, [target, { ...target, data: { ...target.data, end: { x: 1, y: 2, targetId: pick(bindable).id, anchor: null } } }]]]);
    }
    if (roll < 0.97) {
      const meta = { title: `T${Math.floor(rand() * 50)}`, background: "#ffffff" };
      return cs([], { meta: [{ title: "", background: "#ffffff" }, meta] });
    }
    const rec = { id: `a_${(0x10000000 + nextId).toString(16)}`, mime: "image/png", width: 1, height: 1, bytes: 1, name: "i" };
    return cs([], { assets: [[rec.id, [null, rand() < 0.8 ? rec : null]]] });
  };

  const deliver = (i, count) => {
    const missing = log.map((_, k) => k).filter((k) => !delivered[i].has(k));
    for (let k = missing.length - 1; k > 0; k--) {
      const j = Math.floor(rand() * (k + 1));
      [missing[k], missing[j]] = [missing[j], missing[k]];
    }
    const chosen = missing.slice(0, count);
    let batch = [];
    for (const k of chosen) {
      delivered[i].add(k);
      if (log[k].from === i) continue;
      batch.push(log[k].op);
      if (rand() < 0.1) batch.push(log[k].op);
      if (rand() < 0.4) {
        replicas[i].apply(batch);
        batch = [];
      }
    }
    if (batch.length) replicas[i].apply(batch);
  };

  for (let s = 0; s < steps; s++) {
    const i = Math.floor(rand() * clients);
    if (rand() < 0.6) {
      const { ops } = replicas[i].local(randomChange(replicas[i]));
      for (const o of ops) {
        delivered[i].add(log.length);
        log.push({ from: i, op: JSON.parse(JSON.stringify(o)) });
      }
    } else deliver(i, 1 + Math.floor(rand() * 8));
    if (s % 40 === 0) assertEngineAccepts(replicas[i]);
  }
  for (let i = 0; i < clients; i++) deliver(i, log.length);
  return replicas;
}

describe("sync convergence (seeded randomized)", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) {
    it(`seed ${seed}: every interleaving converges to one valid document`, () => {
      const replicas = simulate(seed);
      const first = canonical(replicas[0]);
      for (const r of replicas.slice(1)) assert.equal(canonical(r), first);
      for (const r of replicas) assertEngineAccepts(r);
      const rebuilt = Replica.deserialize(registry, replicas[0].serialize());
      assert.equal(JSON.stringify(rebuilt.toDocument()), JSON.stringify(replicas[0].toDocument()), "incremental derivation equals a fresh one");
    });
  }

  it("the single-element fast path always agrees with a full derivation", () => {
    const rand = rng(99);
    const r = new Replica(registry, { clientId: "client-a1" });
    const seedOps = [];
    for (let i = 0; i < 40; i++) seedOps.push(op(elementKey(`e${i}`), make(i % 5 === 0 ? "frame" : "rect", { id: `e${i}`, parentId: i % 5 && rand() < 0.5 ? `e${i - (i % 5)}` : null, z: (i % 3) * 1024 }), 1, "client-b1"));
    seedOps.push(op(elementKey("c0"), make("connector", { id: "c0", data: { start: { x: 0, y: 0, targetId: "e1", anchor: null }, end: { x: 5, y: 5, targetId: "missing", anchor: null } } }), 1, "client-b1"));
    r.apply(seedOps);
    for (let step = 0; step < 200; step++) {
      const el = [...r.elements.values()][Math.floor(rand() * r.elements.size)];
      const raw = r.registers.get(elementKey(el.id)).value;
      r.apply([op(elementKey(el.id), { ...raw, text: `s${step}`, x: raw.x + 1 }, r.clock + 1, "client-c1")]);
      const fresh = materialize(new Map([...r.registers].filter(([k, v]) => k.startsWith("e:") && v.value).map(([k, v]) => [k.slice(2), v])), new RepairContext(registry));
      assert.equal(JSON.stringify([...r.elements.entries()].sort()), JSON.stringify([...fresh.entries()].sort()), `step ${step}`);
    }
  });

  it("handles a 20,000 element room within a practical time", () => {
    const r = new Replica(registry, { clientId: "client-a1" });
    const ops = [];
    for (let i = 0; i < 20_000; i++) ops.push(op(elementKey(`e${i}`), make("rect", { id: `e${i}`, z: i * 1024 }), 1, "client-b1"));
    let t = performance.now();
    r.apply(ops);
    const seedMs = performance.now() - t;
    const el = r.registers.get("e:e5").value;
    t = performance.now();
    r.apply([op("e:e5", { ...el, x: 50 }, 2, "client-b1")]);
    const moveMs = performance.now() - t;
    t = performance.now();
    r.apply([op("e:new", make("rect", { id: "new" }), 3, "client-b1")]);
    const createMs = performance.now() - t;
    assert.ok(moveMs < 5, `non-structural edit took ${moveMs.toFixed(1)} ms`);
    assert.ok(createMs < 400, `structural edit took ${createMs.toFixed(1)} ms`);
    assert.ok(seedMs < 3000, `seeding took ${seedMs.toFixed(0)} ms`);
    assert.equal(r.elements.size, 20_001);
    assert.ok(r.registers.has(META_KEY) === false);
  });
});
