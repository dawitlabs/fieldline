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
  const narrowCore = ["API gateway", "Users service", "Orders service"];
  // On a small host the whole diagram is too small to read, so start on the services inside the
  // network, never below the zoom at which 16 px labels render at 10 px.
  const fitAll = () => {
    if (host.clientWidth >= 640 && host.clientHeight >= 420) return editor.fit("all", { animate: false, maxZoom: 1 });
    const names = host.clientWidth < 640 ? narrowCore : core;
    const ids = [...editor.store.elements.values()].filter((el) => names.includes(el.text)).map((el) => el.id);
    editor.fit(ids, { animate: false, maxZoom: 1, minZoom: 0.625, padding: 16 });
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

  // A touch that starts on the live editor would pan the diagram instead of the page, so on touch
  // screens the demo starts behind a button that hands it touch input until Done is tapped.
  if (matchMedia("(pointer: coarse)").matches) {
    const gate = document.createElement("button");
    gate.type = "button";
    gate.className = "demo-gate";
    const label = document.createElement("span");
    label.textContent = "Tap to try the editor";
    gate.append(label);
    const done = document.createElement("button");
    done.type = "button";
    done.className = "btn btn-small btn-primary demo-done";
    done.textContent = "Done";
    const lock = () => {
      done.remove();
      host.append(gate);
    };
    gate.addEventListener("click", () => {
      gate.remove();
      host.append(done);
      done.focus({ preventScroll: true });
    });
    done.addEventListener("click", () => {
      lock();
      gate.focus({ preventScroll: true });
    });
    lock();
  }

  new ResizeObserver(() => fitAll()).observe(host);
  if (new URLSearchParams(location.search).has("debug")) window.fieldlineDemo = editor;
} catch (error) {
  showFallback(error);
}
