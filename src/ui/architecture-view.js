import { ARCHITECTURE_EXTENSION, ARCHITECTURE_HEADER, architectureToDocument, architectureTypes, parseArchitecture } from "../formats/architecture.js";
import { h, icon, pickFiles } from "./dom.js";
import { createDialog, toast } from "./overlays.js";

/** Import architecture text (docs/format.md) as a new, auto-laid-out board. Loaded on first use. */

const EXAMPLE = `${ARCHITECTURE_HEADER}
title "Checkout"

boundary cloud "Cloud account" {
  service api "Checkout API" tech "Go"
  database orders_db "Orders DB" tech "PostgreSQL"
}
client web "Web shop"

web -> api "HTTPS" request
api -> orders_db "SQL"`;

const DARK = { background: "#1b1c20", nodeStyle: { stroke: "#d9dbdf", textColor: "#eceef1", fill: "#25272c" }, lineStyle: { stroke: "#d9dbdf", textColor: "#eceef1" } };

/** Parses and builds a board; returns null (with the error shown) when the text is invalid. */
export async function importArchitectureText(app, text, showError = (m) => toast(m, { tone: "danger" })) {
  const registry = app.editor.registry;
  let built;
  try {
    const model = parseArchitecture(text, { types: architectureTypes(registry) });
    if (!model.nodes.length) throw new Error("The text has no nodes");
    built = { model, ...architectureToDocument(model, registry, app.effectiveTheme?.() === "dark" ? DARK : {}) };
  } catch (error) {
    showError(error.message);
    return null;
  }
  await app.createBoard({ doc: built.doc, title: built.doc.meta.title });
  toast([`Created a board with ${built.model.nodes.length} nodes and ${built.model.edges.length} connections.`, ...built.warnings].join(" "));
  return built;
}

export function openArchitectureImport(app) {
  const d = createDialog("Import architecture text", { wide: true });
  const error = h("p", { class: "small", role: "alert", style: { margin: 0, color: "var(--danger)", minHeight: "1.4em" } });
  const ta = h("textarea", {
    class: "textarea",
    rows: 14,
    spellcheck: "false",
    placeholder: EXAMPLE,
    "aria-label": "Architecture text",
    "aria-describedby": "arch-help",
    style: { fontFamily: "var(--font-mono)", whiteSpace: "pre", overflowWrap: "normal", overflowX: "auto" },
    oninput: () => (error.textContent = ""),
  });
  d.body.append(
    h("p", { class: "small muted", id: "arch-help", style: { margin: 0 } }, "Nodes, containers and connections as text, one per line. The board is laid out automatically and opens as a new board; the current board is not changed. The format is described in the project's docs/format.md."),
    ta,
    error,
  );
  const submit = h("button", { class: "btn btn-primary", type: "button", onclick: async () => {
    if (!ta.value.trim()) {
      error.textContent = "Paste or type architecture text first, or choose a file.";
      ta.focus();
      return;
    }
    submit.disabled = true;
    const done = await importArchitectureText(app, ta.value, (m) => (error.textContent = m));
    submit.disabled = false;
    if (done) d.close();
    else ta.focus();
  } }, icon("import", "icon-s"), "Create board");
  d.foot.append(
    h("button", { class: "btn btn-outline", type: "button", onclick: async () => {
      const [file] = await pickFiles({ accept: `${ARCHITECTURE_EXTENSION},.txt,text/plain` });
      if (!file) return;
      if (file.size > 2_000_000) {
        error.textContent = "The file is larger than 2 MB.";
        return;
      }
      ta.value = await file.text();
      error.textContent = "";
    } }, "Choose file…"),
    h("button", { class: "btn btn-outline", type: "button", onclick: () => {
      ta.value = EXAMPLE;
      error.textContent = "";
    } }, "Insert example"),
    submit,
  );
  queueMicrotask(() => ta.focus());
  return d;
}
