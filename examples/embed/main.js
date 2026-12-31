import { createDocumentMeta, createEditor } from "../../src/engine/index.js";

const log = (msg) => {
  const el = document.getElementById("log");
  el.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n${el.textContent}`.slice(0, 4000);
};

const starter = {
  meta: createDocumentMeta({ title: "Embedded board" }),
  elements: [],
};

const left = createEditor(document.getElementById("left"), { document: starter, label: "Editable example canvas" });
const right = createEditor(document.getElementById("right"), { readOnly: true, label: "Read-only example canvas" });

left.createElement("client", { x: -300, y: -40, text: "Browser" });
left.createElement("service", { x: -40, y: -40, text: "API" });
const ids = [...left.store.elements.keys()];
left.transaction("Connect", (tx) => tx.create({ ...left.createConnectorProps(ids[0], ids[1]), id: tx.newId() }));
left.fit("all", { animate: false });

const offChange = left.subscribe("change", ({ revision }) => log(`left changed (revision ${revision})`));
left.subscribe("selection", (ids) => log(`left selection: ${ids.length} element(s)`));
right.subscribe("readonly", (ro) => log(`right read-only: ${ro}`));

document.getElementById("add").addEventListener("click", () => {
  const count = left.store.elements.size;
  left.createElement("service", { x: 260, y: -160 + count * 30, text: `Service ${count}` });
  left.focus();
});
document.getElementById("undo").addEventListener("click", () => left.undo());
document.getElementById("copy").addEventListener("click", () => {
  right.load(left.getSnapshot());
  const attempt = right.transaction("Should fail", (tx) => tx.remove([...right.store.elements.keys()][0]));
  document.getElementById("status").textContent = attempt.ok ? "edited (unexpected)" : `edit blocked: ${attempt.error.message}`;
});
document.getElementById("dispose").addEventListener("click", () => {
  offChange();
  left.dispose();
  left.dispose();
  log("left editor disposed (twice, safely)");
});

window.fieldlineExample = { left, right };
