import { TEMPLATES } from "../src/app/templates.js";
import { createEditor } from "../src/engine/index.js";

const host = document.getElementById("demo");
const undo = document.getElementById("demo-undo");
const fit = document.getElementById("demo-fit");
const reset = document.getElementById("demo-reset");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const architecture = TEMPLATES.find((t) => t.id === "architecture");

const buildDoc = () => architecture.build({ effectiveTheme: () => (scheme.matches ? "dark" : "light") });

function showFallback(error) {
  host.classList.add("is-failed");
  host.replaceChildren();
  const note = document.createElement("p");
  note.className = "demo-error";
  note.textContent = "The live editor could not start in this browser, so here is a screenshot of it instead.";
  const img = document.createElement("img");
  img.src = "/site/img/connectors.png";
  img.alt = "The Fieldline editor showing a web service architecture diagram.";
  host.append(note, img);
  for (const b of [undo, fit, reset]) b.disabled = true;
  console.warn("Fieldline demo failed to start:", error);
}

try {
  const editor = createEditor(host, { document: buildDoc(), label: "Live Fieldline demo: web service architecture" });
  const core = ["API gateway", "Users service", "Orders service", "Session cache", "Primary DB", "order-events"];
  // On a narrow host the whole diagram is too small to read, so start on the services inside the network.
  const fitAll = () => {
    if (host.clientWidth >= 640) return editor.fit("all", { animate: false, maxZoom: 1 });
    const ids = [...editor.store.elements.values()].filter((el) => core.includes(el.text)).map((el) => el.id);
    editor.fit(ids, { animate: false, maxZoom: 1 });
  };
  fitAll();
  host.classList.add("is-ready");

  editor.subscribe("history", ({ canUndo }) => (undo.disabled = !canUndo));
  undo.addEventListener("click", () => editor.undo());
  fit.addEventListener("click", () => fitAll());
  reset.addEventListener("click", () => {
    editor.load(buildDoc());
    fitAll();
  });
  scheme.addEventListener("change", () => {
    editor.load(buildDoc());
    fitAll();
  });

  // Plain wheel scrolls the page, not the canvas: a landing page must never trap scrolling.
  // Ctrl or Cmd with the wheel (and trackpad pinch, reported the same way) still zooms.
  host.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    },
    { capture: true },
  );

  new ResizeObserver(() => fitAll()).observe(host);
  if (new URLSearchParams(location.search).has("debug")) window.fieldlineDemo = editor;
} catch (error) {
  showFallback(error);
}
