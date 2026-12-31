// Node-only timing of document load, scene index build and a move commit for one scenario.
// Usage: node benchmarks/profile-scene.js S1   (add --cpu-prof to node for a CPU profile)
import { registerBuiltins } from "../src/engine/entities/builtins.js";
import { Registry } from "../src/engine/entities/registry.js";
import { SceneIndex } from "../src/engine/scene/scene-index.js";
import { DocumentStore } from "../src/engine/state/store.js";
import { normalizeElement } from "../src/engine/state/schema.js";
import { moveElements } from "../src/engine/state/operations.js";
import { buildFixture, SCENARIOS } from "./fixtures.js";
const key = process.argv[2] ?? "S1";
const registry = registerBuiltins(new Registry());
const doc = buildFixture(SCENARIOS[key]);
let t = performance.now();
const els = doc.elements.map((e) => normalizeElement(e, registry));
console.log("normalize", (performance.now() - t).toFixed(1));
const store = new DocumentStore(registry);
t = performance.now();
store.load({ meta: doc.meta, elements: els });
console.log("store.load", (performance.now() - t).toFixed(1));
t = performance.now();
const scene = new SceneIndex(store);
console.log("scene.rebuild", (performance.now() - t).toFixed(1));
store.subscribe((e) => scene.apply(e));
const target = els.find((e) => store.bindingsOf(e.id).size > 2) ?? els[0];
t = performance.now();
const r = store.transact((tx) => moveElements(tx, [target.id], 180, 120));
console.log("move commit+scene", (performance.now() - t).toFixed(1), r.ok);
