import { History } from "../../src/engine/state/history.js";
import { createElement } from "../../src/engine/state/operations.js";
import { setup } from "../unit/helpers.js";

/** The parts of Editor the adapter uses, over a real store, scene and history. */
export function headlessEditor() {
  const { registry, store, scene, env } = setup();
  const history = new History(store);
  const listeners = new Map();
  const editor = {
    registry,
    store,
    scene,
    history,
    readOnly: false,
    selection: [],
    overlayLayers: new Set(),
    renderer: { invalidate() {} },
    subscribe(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    getSnapshot: () => store.snapshot(),
    getSelection: () => [...editor.selection],
    setSelection(ids) {
      editor.selection = ids;
      editor.emit("selection", ids);
    },
    setReadOnly(v) {
      editor.readOnly = v;
    },
    shown: (id) => store.get(id),
    worldToScreen: (p) => p,
    transaction(label, fn) {
      if (editor.readOnly) return { ok: false };
      const r = store.transact((tx) => fn(tx, env), { label, source: "edit" });
      if (r.ok && !r.noop) history.record(r.changes, { label });
      return r;
    },
    add(type, props = {}) {
      return editor.transaction("Add", (tx) => createElement(tx, env, type, props)).value;
    },
    undo() {
      const e = history.undo();
      return Boolean(e);
    },
  };
  store.subscribe((e) => {
    scene.apply(e);
    editor.emit("change", { changes: e.changes, reset: Boolean(e.reset), source: e.source ?? "edit" });
  });
  return editor;
}
