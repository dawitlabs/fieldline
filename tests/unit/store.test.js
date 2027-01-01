import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { History } from "../../src/engine/state/history.js";
import {
  createElement,
  deleteElements,
  groupElements,
  insertClones,
  collectForCopy,
  moveElements,
  setParent,
  ungroupElements,
} from "../../src/engine/state/operations.js";
import { reorder } from "../../src/engine/state/order.js";
import { setup, rng } from "./helpers.js";

describe("document store", () => {
  it("creates valid elements with defaults and rejects invalid ones atomically", () => {
    const { store, env, add } = setup();
    const a = add("rect", { x: 10, y: 20 });
    assert.equal(store.get(a.id).w, 160);
    const before = store.revision;
    const r = store.transact((tx) => {
      createElement(tx, env, "rect", { x: 0 });
      createElement(tx, env, "rect", { x: Number.NaN });
    });
    assert.equal(r.ok, false);
    assert.equal(store.revision, before);
    assert.equal(store.elements.size, 1);
  });

  it("rejects dangling parents, cycles and bindings to missing elements", () => {
    const { store, env, add } = setup();
    const g = add("frame");
    const a = add("rect", { parentId: g.id });
    assert.equal(store.transact((tx) => tx.update(g.id, { parentId: a.id })).ok, false);
    assert.equal(store.transact((tx) => tx.update(a.id, { parentId: "nope" })).ok, false);
    const bad = store.transact((tx) => createElement(tx, env, "connector", { data: { start: { x: 0, y: 0, targetId: "missing", anchor: null } } }));
    assert.equal(bad.ok, false);
    assert.equal(store.transact((tx) => tx.remove(g.id)).ok, false, "removing a parent while children remain must fail");
  });

  it("freezes committed elements so nobody mutates the document behind its back", () => {
    const { store, add } = setup();
    const a = add("rect");
    assert.throws(() => {
      "use strict";
      store.get(a.id).x = 5;
    });
  });

  it("notifies listeners once per commit, after indexes are coherent", () => {
    const { store, scene, add } = setup();
    const a = add("rect", { x: 0, y: 0 });
    let calls = 0;
    store.subscribe(() => {
      calls++;
      assert.ok(scene.bounds(a.id).minX > 50);
    });
    store.transact((tx) => moveElements(tx, [a.id], 100, 0));
    assert.equal(calls, 1);
  });

  it("drops no-op transactions without bumping the revision", () => {
    const { store, add } = setup();
    const a = add("rect", { x: 5 });
    const rev = store.revision;
    const r = store.transact((tx) => tx.update(a.id, { x: 5 }));
    assert.ok(r.noop);
    assert.equal(store.revision, rev);
  });
});

describe("operations", () => {
  it("deleting a target frees bound connector endpoints at their resolved position", () => {
    const { store, env, add } = setup();
    const a = add("rect", { x: 0, y: 0 });
    const b = add("rect", { x: 400, y: 0 });
    const c = add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: b.id, anchor: null }, route: "straight" } });
    const r = store.transact((tx) => deleteElements(tx, env, [b.id]));
    assert.ok(r.ok, r.error?.message);
    const conn = store.get(c.id);
    assert.equal(conn.data.end.targetId, null);
    assert.equal(conn.data.end.x, 400);
    assert.equal(store.bindingsOf(b.id).size, 0);
  });

  it("groups and ungroups preserving members and stacking", () => {
    const { store, env, add } = setup();
    const a = add("rect");
    const b = add("ellipse");
    const c = add("diamond");
    const g = store.transact((tx) => groupElements(tx, env, [a.id, b.id])).value;
    assert.equal(store.get(a.id).parentId, g.id);
    assert.ok(store.get(g.id).z < store.get(c.id).z, "group takes the top member's slot, below later siblings");
    store.transact((tx) => ungroupElements(tx, env, [g.id]));
    assert.equal(store.get(g.id), null);
    assert.equal(store.get(a.id).parentId, null);
    const order = store.paintOrder();
    assert.ok(order.indexOf(a.id) < order.indexOf(b.id));
  });

  it("refuses to put a frame inside a group or an element inside its own descendant", () => {
    const { store, env, add } = setup();
    const f = add("frame");
    const a = add("rect");
    const b = add("rect");
    const g = store.transact((tx) => groupElements(tx, env, [a.id, b.id])).value;
    assert.equal(store.transact((tx) => setParent(tx, env, [f.id], g.id)).ok, false);
    const inner = add("frame", { parentId: f.id });
    assert.equal(store.transact((tx) => setParent(tx, env, [f.id], inner.id)).ok, false);
  });

  it("reorders siblings to front/back/forward/backward", () => {
    const { store, add } = setup();
    const [a, b, c, d] = ["rect", "rect", "rect", "rect"].map((t) => add(t));
    store.transact((tx) => reorder(tx, [a.id], "front"));
    assert.deepEqual(store.paintOrder(), [b.id, c.id, d.id, a.id]);
    store.transact((tx) => reorder(tx, [d.id], "back"));
    assert.deepEqual(store.paintOrder(), [d.id, b.id, c.id, a.id]);
    store.transact((tx) => reorder(tx, [b.id], "forward"));
    assert.deepEqual(store.paintOrder(), [d.id, c.id, b.id, a.id]);
    store.transact((tx) => reorder(tx, [a.id], "backward"));
    assert.deepEqual(store.paintOrder(), [d.id, c.id, a.id, b.id]);
  });

  it("copies and pastes with fresh ids, remapped parents and internal bindings", () => {
    const { store, env, add } = setup();
    const a = add("rect", { x: 0 });
    const b = add("rect", { x: 300 });
    const outside = add("rect", { x: 900 });
    add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: b.id, anchor: null } } });
    add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: outside.id, anchor: null } } });
    const g = store.transact((tx) => groupElements(tx, env, [a.id, b.id])).value;
    const copied = store.transact((tx) => collectForCopy(tx, [g.id])).value;
    assert.equal(copied.length, 4, "group, two members and the internal connector");
    const created = store.transact((tx) => insertClones(tx, env, copied, { dx: 20, dy: 20 })).value;
    const ids = new Set(created.map((e) => e.id));
    for (const el of created) {
      assert.ok(!copied.some((c) => c.id === el.id));
      if (el.parentId) assert.ok(ids.has(el.parentId));
      if (el.type === "connector") {
        assert.ok(ids.has(el.data.start.targetId) && ids.has(el.data.end.targetId));
      }
    }
  });
});

describe("history", () => {
  it("undoes and redoes exactly, and a new edit clears redo", () => {
    const { store, env } = setup();
    const h = new History(store);
    const run = (fn, label) => {
      const r = store.transact(fn);
      assert.ok(r.ok, r.error?.message);
      if (!r.noop) h.record(r.changes, { label });
    };
    run((tx) => createElement(tx, env, "rect", { x: 1 }), "a");
    const id = [...store.elements.keys()][0];
    run((tx) => moveElements(tx, [id], 10, 10), "move");
    assert.equal(store.get(id).x, 11);
    h.undo();
    assert.equal(store.get(id).x, 1);
    h.redo();
    assert.equal(store.get(id).x, 11);
    h.undo();
    run((tx) => moveElements(tx, [id], 0, 5), "move2");
    assert.equal(h.canRedo(), false);
  });

  it("coalesces entries with the same key inside the window", () => {
    const { store, add } = setup();
    const a = add("rect", { x: 0 });
    const h = new History(store);
    for (let i = 0; i < 5; i++) {
      const r = store.transact((tx) => moveElements(tx, [a.id], 1, 0));
      h.record(r.changes, { coalesceKey: "nudge", now: 1000 + i * 100 });
    }
    assert.equal(h.undoStack.length, 1);
    h.undo();
    assert.equal(store.get(a.id).x, 0);
  });

  it("random command sequences undo to the initial document and redo to the final one", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { store, env } = setup();
      const h = new History(store, { maxEntries: 10_000 });
      const r = rng(seed);
      const snapshots = [JSON.stringify(store.snapshot().elements)];
      const types = ["rect", "ellipse", "diamond", "sticky", "service", "database"];
      for (let step = 0; step < 120; step++) {
        const ids = [...store.elements.keys()];
        const pick = () => ids[Math.floor(r() * ids.length)];
        const op = Math.floor(r() * 7);
        const res = store.transact((tx) => {
          if (op <= 1 || ids.length < 3) createElement(tx, env, types[Math.floor(r() * types.length)], { x: r() * 1000, y: r() * 1000 });
          else if (op === 2) moveElements(tx, [pick(), pick()], r() * 50 - 25, r() * 50 - 25);
          else if (op === 3) deleteElements(tx, env, [pick()]);
          else if (op === 4) {
            const a = tx.get(pick());
            const b = tx.get(pick());
            if (a && b && a.id !== b.id && a.parentId === null && b.parentId === null) groupElements(tx, env, [a.id, b.id]);
          } else if (op === 5) reorder(tx, [pick()], r() < 0.5 ? "front" : "back");
          else {
            const a = pick();
            const b = pick();
            if (a !== b && tx.get(a) && tx.get(b) && tx.get(a).type !== "group" && tx.get(b).type !== "group")
              createElement(tx, env, "connector", { data: { start: { x: 0, y: 0, targetId: a, anchor: null }, end: { x: 0, y: 0, targetId: b, anchor: null } } });
          }
        });
        if (res.ok && !res.noop) {
          h.record(res.changes, { label: `op${op}` });
          snapshots.push(JSON.stringify(store.snapshot().elements));
        }
      }
      const final = snapshots[snapshots.length - 1];
      let i = snapshots.length - 1;
      while (h.canUndo()) {
        h.undo();
        i--;
        assert.equal(JSON.stringify(store.snapshot().elements), snapshots[i], `seed ${seed} undo step ${i}`);
      }
      while (h.canRedo()) h.redo();
      assert.equal(JSON.stringify(store.snapshot().elements), final, `seed ${seed} redo`);
    }
  });
});

describe("align, distribute and templates", () => {
  it("aligns and distributes by world bounds and leaves locked elements in place", async () => {
    const { alignElements } = await import("../../src/engine/state/operations.js");
    const { store, env, add, scene } = setup();
    const a = add("rect", { x: 0, y: 0, w: 100, h: 50 });
    const b = add("rect", { x: 300, y: 40, w: 100, h: 50 });
    const c = add("rect", { x: 900, y: 80, w: 100, h: 50, locked: true });
    const boundsOf = (el) => scene.bounds(el.id);
    store.transact((tx) => alignElements(tx, env, [a.id, b.id, c.id], "top", boundsOf));
    assert.equal(store.get(b.id).y, store.get(a.id).y);
    assert.equal(store.get(c.id).y, 80, "locked element did not move");
    store.transact((tx) => alignElements(tx, env, [a.id, b.id, c.id], "distribute-h", boundsOf));
    const xs = [a, b, c].map((e) => store.get(e.id).x);
    assert.ok(Math.abs(xs[1] - xs[0] - (xs[2] - xs[1])) < 1e-6, "equal gaps");
  });

  it("every template builds a document that passes import validation", async () => {
    const { TEMPLATES } = await import("../../src/app/templates.js");
    const { validateBoard } = await import("../../src/formats/native.js");
    const { registry } = setup();
    for (const t of TEMPLATES) {
      const doc = t.build({ effectiveTheme: () => "light" });
      const r = validateBoard(doc, registry);
      assert.equal(r.doc.elements.length, doc.elements.length, t.id);
      const dark = t.build({ effectiveTheme: () => "dark" });
      assert.equal(validateBoard(dark, registry).doc.meta.background, "#1b1c20", `${t.id} dark background`);
    }
  });
});
