import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { SceneIndex } from "../../src/engine/scene/scene-index.js";
import { createElement } from "../../src/engine/state/operations.js";
import { DocumentStore } from "../../src/engine/state/store.js";

export function setup() {
  const registry = registerBuiltins(new Registry());
  const store = new DocumentStore(registry);
  const scene = new SceneIndex(store);
  store.subscribe((e) => scene.apply(e));
  const env = { registry, scene };
  const add = (type, props = {}) => {
    const r = store.transact((tx) => createElement(tx, env, type, props));
    if (!r.ok) throw r.error;
    return r.value;
  };
  return { registry, store, scene, env, add };
}

/** Deterministic PRNG (mulberry32) for seeded property tests. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
