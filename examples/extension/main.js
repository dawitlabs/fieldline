import { API_VERSION, boxTool, createEditor, rectCommands } from "../../src/engine/index.js";

const STATUSES = ["healthy", "degraded", "down"];
const COLORS = { healthy: "#2f9e44", degraded: "#f08c00", down: "#e03131" };

/** A shape definition: defaults, data normalization/validation, geometry shared by render, export and hit testing. */
const badge = {
  type: "demo:badge",
  label: "Status badge",
  bindable: true,
  graphNode: true,
  editableText: true,
  defaults: () => ({ w: 180, h: 56, text: "Checkout API", style: { fill: "#ffffff", radius: 28 }, meta: { kind: "service" }, data: { status: "healthy" } }),
  normalizeData: (raw) => ({ status: STATUSES.includes(raw?.status) ? raw.status : "healthy" }),
  validateData: (d) => (STATUSES.includes(d.status) && Object.keys(d).length === 1 ? [] : ["data.status must be healthy, degraded or down"]),
  geometry: (el) => {
    const body = rectCommands(0, 0, el.w, el.h, Math.min(el.h / 2, el.style.radius));
    const r = Math.min(9, el.h / 5);
    return {
      fill: body,
      stroke: body,
      outline: body,
      extra: [{ commands: [["E", el.h / 2, el.h / 2, r, r]], fill: true }],
      text: { x: el.h * 0.9, y: 4, w: el.w - el.h * 1.1, h: el.h - 8 },
    };
  },
};

const extension = {
  id: "demo",
  version: "1.0.0",
  apiVersion: API_VERSION,
  shapes: [badge],
  tools: [boxTool("demo:badge", { id: "demo:badge-tool", label: "Status badge", key: "b" })],
  commands: [
    { id: "demo.badge-tool", label: "Status badge tool", keys: ["b"], mutates: true, run: (e) => e.setTool("demo:badge-tool") },
    {
      id: "demo.cycle-status",
      label: "Cycle badge status",
      keys: ["Alt+S"],
      mutates: true,
      when: (e) => (e.getSelectedElements().some((x) => x.type === "demo:badge") ? true : "Select a badge"),
      run: (e) =>
        e.transaction("Cycle status", (tx) => {
          for (const el of e.getSelectedElements().filter((x) => x.type === "demo:badge")) {
            const next = STATUSES[(STATUSES.indexOf(el.data.status) + 1) % STATUSES.length];
            tx.update(el.id, { data: { status: next }, style: { stroke: COLORS[next] } });
          }
        }),
    },
  ],
};

const log = (msg) => {
  const el = document.getElementById("log");
  el.textContent = `${msg}\n${el.textContent}`.slice(0, 4000);
};

const editor = createEditor(document.getElementById("host"), { extensions: [extension], label: "Extension example canvas" });
editor.createElement("demo:badge", { x: -90, y: -28 });
editor.fit("all", { animate: false, maxZoom: 1 });
editor.subscribe("change", () => log(`document: ${[...editor.store.elements.values()].map((e) => `${e.type}${e.data.status ? `(${e.data.status})` : ""}`).join(", ")}`));
editor.subscribe("error", ({ message }) => log(`error: ${message}`));

document.getElementById("tool").addEventListener("click", () => {
  editor.setTool("demo:badge-tool");
  editor.focus();
});
document.getElementById("cycle").addEventListener("click", () => editor.dispatch("demo.cycle-status"));
document.getElementById("export").addEventListener("click", () => log(JSON.stringify(editor.getSnapshot().elements, null, 1)));
document.getElementById("uninstall").addEventListener("click", () => {
  try {
    editor.uninstallExtension("demo");
    log("extension uninstalled; existing badges keep their data but this type is no longer registered");
  } catch (error) {
    log(`uninstall failed: ${error.message}`);
  }
});

window.fieldlineExtension = { editor, extension };
