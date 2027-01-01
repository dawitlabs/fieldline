import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { History } from "../../src/engine/state/history.js";
import { rebaseHistory } from "../../src/engine/state/history-rebase.js";
import { moveElements } from "../../src/engine/state/operations.js";
import { setup } from "./helpers.js";

/** A collaborator's change applied the way the sync adapter applies it: outside history. */
function remote(store, history, fn) {
  const r = store.transact(fn, { source: "remote" });
  assert.ok(r.ok, r.error?.message);
  rebaseHistory(history, r.changes);
  return r;
}

function local(store, history, label, fn) {
  const r = store.transact(fn, { source: "edit" });
  assert.ok(r.ok, r.error?.message);
  history.record(r.changes, { label });
  return r;
}

describe("history rebase onto remote changes", () => {
  it("undo reverts only this session's fields and keeps a collaborator's edit to the same element", () => {
    const { store, add } = setup();
    const history = new History(store);
    const a = add("rect", { x: 0, y: 0 });
    local(store, history, "Move", (tx) => moveElements(tx, [a.id], 100, 0));
    remote(store, history, (tx) => tx.update(a.id, { style: { fill: "#ff0000" }, text: "theirs" }));
    assert.ok(history.undo());
    assert.equal(store.get(a.id).x, 0);
    assert.equal(store.get(a.id).style.fill, "#ff0000");
    assert.equal(store.get(a.id).text, "theirs");
    assert.ok(history.redo());
    assert.equal(store.get(a.id).x, 100);
    assert.equal(store.get(a.id).style.fill, "#ff0000");
  });

  it("keeps a chain of entries working after a remote edit between them", () => {
    const { store, add } = setup();
    const history = new History(store);
    const a = add("rect", { x: 0, y: 0 });
    local(store, history, "Move 1", (tx) => moveElements(tx, [a.id], 10, 0));
    local(store, history, "Move 2", (tx) => moveElements(tx, [a.id], 0, 20));
    remote(store, history, (tx) => tx.update(a.id, { text: "hi" }));
    history.undo();
    history.undo();
    assert.deepEqual([store.get(a.id).x, store.get(a.id).y, store.get(a.id).text], [0, 0, "hi"]);
  });

  it("drops entries about an element a collaborator deleted instead of failing undo", () => {
    const { store, add } = setup();
    const history = new History(store);
    const a = add("rect");
    const b = add("rect");
    local(store, history, "Move a", (tx) => moveElements(tx, [a.id], 5, 0));
    local(store, history, "Move both", (tx) => moveElements(tx, [a.id, b.id], 1, 0));
    remote(store, history, (tx) => tx.remove(a.id));
    assert.equal(history.undoStack.length, 1, "the entry that only touched a is gone");
    assert.ok(history.undo());
    assert.equal(store.get(b.id).x, b.x);
    assert.equal(store.get(a.id), null, "undo never brings back what the collaborator deleted");
  });

  it("does nothing when the remote change touches nothing in history", () => {
    const { store, add } = setup();
    const history = new History(store);
    const a = add("rect");
    local(store, history, "Move", (tx) => moveElements(tx, [a.id], 5, 0));
    let emitted = 0;
    history.subscribe(() => emitted++);
    const other = add("ellipse");
    remote(store, history, (tx) => tx.update(other.id, { x: 50 }));
    assert.equal(emitted, 0);
    assert.ok(history.undo());
  });

  it("rebases document meta field by field", () => {
    const { store } = setup();
    const history = new History(store);
    local(store, history, "Rename", (tx) => tx.setMeta({ title: "Mine" }));
    remote(store, history, (tx) => tx.setMeta({ background: "#000000" }));
    history.undo();
    assert.equal(store.meta.title, "Untitled board");
    assert.equal(store.meta.background, "#000000");
  });
});
