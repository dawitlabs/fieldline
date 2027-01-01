import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGraph } from "../../src/engine/graph/analysis.js";
import { impactLayers, impactOf, impactSelection } from "../../src/engine/graph/impact.js";
import { dependencyCycles, duplicateNames, foreignDatabaseAccess, freeEnds, lintBoard, lintContext, unconnectedNodes } from "../../src/engine/graph/lint.js";
import { diffDocuments } from "../../src/engine/diff.js";
import { moveElements } from "../../src/engine/state/operations.js";
import { setup } from "./helpers.js";

const node = (id, text = id, type = "service", kind = "") => ({ id, type, text, name: "", meta: { kind }, data: {} });
const conn = (id, s, t, { arrowStart = "none", arrowEnd = "arrow", text = "" } = {}) => ({
  id,
  type: "connector",
  text,
  name: "",
  meta: {},
  data: { start: { targetId: s }, end: { targetId: t }, arrowStart, arrowEnd, edgeKind: "generic" },
});
const defOf = (t) => ({ graphNode: t !== "connector", label: t });
const graphOf = (els) => buildGraph(els, defOf);

describe("impact analysis", () => {
  // web -> api -> {users, orders}; orders -> db; users -> db; db is reached twice at depth 3.
  const els = [node("web"), node("api"), node("users"), node("orders"), node("db", "DB", "database"), node("solo"), conn("e1", "web", "api"), conn("e2", "api", "users"), conn("e3", "api", "orders"), conn("e4", "orders", "db"), conn("e5", "users", "db")];
  const g = graphOf(els);

  it("groups downstream nodes by hop count with each node at its shortest depth", () => {
    const layers = impactLayers(g, "web", "out");
    assert.deepEqual(layers.map((l) => [l.depth, [...l.nodes].sort()]), [
      [1, ["api"]],
      [2, ["orders", "users"]],
      [3, ["db"]],
    ]);
    assert.deepEqual([...layers[2].edges].sort(), ["e4", "e5"], "both connectors into db are part of the impact");
  });

  it("walks upstream against the arrows and counts totals", () => {
    const r = impactOf(g, "db");
    assert.equal(r.upstreamCount, 4);
    assert.equal(r.downstreamCount, 0);
    assert.deepEqual(r.upstream.map((l) => l.nodes.length), [2, 1, 1]);
  });

  it("treats two-way and arrowless connectors as both directions and survives cycles", () => {
    const c = graphOf([node("a"), node("b"), node("c"), conn("x", "a", "b", { arrowEnd: "none" }), conn("y", "b", "c"), conn("z", "c", "a")]);
    assert.deepEqual(impactLayers(c, "b", "in").map((l) => [...l.nodes].sort()), [["a"], ["c"]]);
    const line = graphOf([node("p"), node("q"), node("r"), conn("u", "p", "q", { arrowEnd: "none" }), conn("v", "q", "r", { arrowStart: "arrow" })]);
    assert.deepEqual(impactLayers(line, "q", "out").map((l) => l.nodes), [["r", "p"]], "an arrowless line and a two-way arrow lead back too");
    assert.deepEqual(impactLayers(line, "p", "in").map((l) => l.nodes), [["q"], ["r"]], "upstream follows them forward as well");
    const sel = impactSelection(impactLayers(c, "a", "out"));
    assert.deepEqual([...sel].sort(), ["b", "c", "x", "y", "z"]);
  });

  it("returns nothing for an isolated node", () => {
    assert.deepEqual(impactOf(g, "solo"), { downstream: [], upstream: [], downstreamCount: 0, upstreamCount: 0 });
  });
});

describe("architecture lint", () => {
  const ctxOf = (els) => lintContext(els, defOf);

  it("reports unconnected nodes", () => {
    const f = unconnectedNodes(ctxOf([node("a", "API"), node("b"), node("c", "Lonely"), conn("e", "a", "b")]));
    assert.deepEqual(f, [{ message: '"Lonely" has no connections.', ids: ["c"] }]);
  });

  it("reports cycles with their connectors, and self-loops", () => {
    const f = dependencyCycles(ctxOf([node("a", "A"), node("b", "B"), node("c", "C"), conn("e1", "a", "b"), conn("e2", "b", "a"), conn("e3", "b", "c"), conn("e4", "c", "c")]));
    assert.equal(f.length, 2);
    const loop = f.find((x) => x.ids.includes("a"));
    assert.deepEqual([...loop.ids].sort(), ["a", "b", "e1", "e2"]);
    assert.match(loop.message, /^Cycle between "(A|B)", "(A|B)"\.$/);
    assert.deepEqual(f.find((x) => x.ids.includes("c")), { message: '"C" connects to itself.', ids: ["c", "e4"] });
  });

  it("reports connectors with a free end", () => {
    const f = freeEnds(ctxOf([node("a", "Gateway"), conn("e1", "a", null, { text: "HTTPS" }), conn("e2", null, null)]));
    assert.deepEqual(f, [
      { message: 'Connector "HTTPS" from "Gateway" has a free end.', ids: ["e1"] },
      { message: "A connector is not attached at either end.", ids: ["e2"] },
    ]);
  });

  it("reports services using a database another service owns, only when the kind says so", () => {
    const els = [
      node("users", "Users service"),
      node("orders", "Orders service"),
      node("udb", "Users DB", "database", "database owned by Users service"),
      node("shared", "Shared DB", "database"),
      conn("e1", "users", "udb"),
      conn("e2", "orders", "udb"),
      conn("e3", "udb", "orders"),
      conn("e4", "orders", "shared"),
    ];
    const f = foreignDatabaseAccess(ctxOf(els));
    assert.deepEqual(f, [
      { message: '"Orders service" uses "Users DB", which belongs to "Users service".', ids: ["orders", "udb", "e2"] },
      { message: '"Orders service" uses "Users DB", which belongs to "Users service".', ids: ["orders", "udb", "e3"] },
    ]);
    const byKind = foreignDatabaseAccess(ctxOf([node("w", "Worker", "rect", "service"), node("d", "Ledger", "rect", "DB owned by Billing"), conn("e", "w", "d")]));
    assert.equal(byKind.length, 1, "roles come from meta.kind when the shape type says nothing");
  });

  it("reports duplicate names ignoring case and spacing", () => {
    const f = duplicateNames(ctxOf([node("a", "Cache"), node("b", " cache "), node("c", "Queue"), node("d", ""), node("e", "")]));
    assert.deepEqual(f, [{ message: '2 nodes are named "Cache".', ids: ["a", "b"] }]);
  });

  it("runs every rule and stays quiet on a clean board", () => {
    const report = lintBoard([node("a", "A"), node("b", "B"), conn("e", "a", "b")], defOf);
    assert.deepEqual(report.map((r) => r.id), ["unconnected", "cycles", "free-ends", "foreign-database", "duplicate-names"]);
    assert.ok(report.every((r) => r.findings.length === 0));
  });
});

describe("diagram diff", () => {
  function board() {
    const s = setup();
    const a = s.add("service", { x: 0, y: 0, text: "API" });
    const b = s.add("database", { x: 400, y: 0, text: "DB" });
    const c = s.add("cache", { x: 400, y: 300, text: "Cache" });
    const link = s.add("connector", { data: { start: { x: 0, y: 0, targetId: a.id }, end: { x: 0, y: 0, targetId: b.id } } });
    return { ...s, a, b, c, link, snap: () => s.store.snapshot().elements };
  }

  it("classifies added, removed, moved, restyled, relabelled and reconnected", () => {
    const t = board();
    const before = t.snap();
    t.store.transact((tx) => moveElements(tx, [t.a.id], 50, 20));
    t.store.transact((tx) => tx.update(t.b.id, { style: { fill: "#ffc9c9" } }));
    t.store.transact((tx) => tx.update(t.c.id, { text: "Session cache" }));
    t.store.transact((tx) => tx.update(t.link.id, { data: { ...t.store.get(t.link.id).data, end: { x: 0, y: 0, targetId: t.c.id, anchor: null } } }));
    const added = t.add("queue", { x: 0, y: 400, text: "Jobs" });
    const removed = t.add("rect", { x: 900, y: 900 });
    const before2 = [...before, t.store.get(removed.id)];
    assert.ok(t.store.transact((tx) => tx.remove(removed.id)).ok);
    const { entries, counts } = diffDocuments(before2, t.snap());
    const kinds = Object.fromEntries(entries.map((e) => [e.id, e.kinds]));
    assert.deepEqual(kinds[t.a.id], ["moved"]);
    assert.deepEqual(kinds[t.b.id], ["restyled"]);
    assert.deepEqual(kinds[t.c.id], ["relabelled"]);
    assert.deepEqual(kinds[t.link.id], ["reconnected"], "a bound connector whose shape moved did not move itself");
    assert.deepEqual(kinds[added.id], ["added"]);
    assert.deepEqual(kinds[removed.id], ["removed"]);
    assert.deepEqual(counts, { added: 1, removed: 1, moved: 1, restyled: 1, relabelled: 1, reconnected: 1, changed: 0 });
    assert.equal(entries.at(-1).id, removed.id, "removed elements are listed last");
  });

  it("reports nothing for identical versions and other changes as changed", () => {
    const t = board();
    assert.deepEqual(diffDocuments(t.snap(), t.snap()).entries, []);
    const before = t.snap();
    t.store.transact((tx) => tx.update(t.a.id, { meta: { ...t.store.get(t.a.id).meta, tech: "Go" } }));
    assert.deepEqual(diffDocuments(before, t.snap()).entries.map((e) => e.kinds), [["changed"]]);
  });

  it("pairs elements of another copy by type and label when ids differ", () => {
    const t = board();
    const before = t.snap().map((e) => ({ ...e, id: `old_${e.id}`, data: e.type === "connector" ? { ...e.data, start: { ...e.data.start, targetId: `old_${e.data.start.targetId}` }, end: { ...e.data.end, targetId: `old_${e.data.end.targetId}` } } : e.data }));
    const moved = before.map((e) => (e.text === "DB" ? { ...e, x: e.x + 10 } : e));
    const { entries } = diffDocuments(moved, t.snap());
    const byText = entries.map((e) => [e.after?.text ?? e.before.text, e.kinds]);
    assert.deepEqual(byText.find(([text]) => text === "DB"), ["DB", ["moved"]]);
    assert.ok(byText.some(([, k]) => k[0] === "added") && byText.some(([, k]) => k[0] === "removed"), "the unlabelled connector has no unique label, so it shows as removed and added");
    assert.ok(!byText.some(([text, k]) => text === "API" && k.length), "a paired element with no changes is not listed");
  });
});
