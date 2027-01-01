import { App } from "./app/app.js";

function fatal(error) {
  const root = document.getElementById("app");
  if (!root) return;
  root.dataset.view = "error";
  const box = document.createElement("div");
  box.className = "boot";
  box.setAttribute("role", "alert");
  const title = document.createElement("strong");
  title.textContent = "Fieldline could not start.";
  const msg = document.createElement("span");
  msg.textContent = `${error?.message ?? error}. Your boards are untouched in this browser's storage. Reload to try again.`;
  const btn = document.createElement("button");
  btn.className = "btn btn-outline";
  btn.type = "button";
  btn.textContent = "Reload";
  btn.addEventListener("click", () => location.reload());
  box.append(title, msg, btn);
  root.replaceChildren(box);
}

const required = typeof HTMLCanvasElement !== "undefined" && typeof PointerEvent !== "undefined" && typeof ResizeObserver !== "undefined" && typeof structuredClone === "function";
if (!required) {
  fatal(new Error("This browser is missing features Fieldline needs (Canvas, Pointer Events, ResizeObserver or structuredClone). Use a current Chromium, Firefox or Safari"));
} else {
  const app = new App(document.getElementById("app"));
  window.addEventListener("unhandledrejection", (e) => console.error("Fieldline: unhandled rejection", e.reason));
  app.start().catch(fatal);
  // Dynamic imports keep both modules out of the initial size budget.
  import("./app/error-report.js").then(({ startErrorReporting }) => startErrorReporting({ release: self.FIELDLINE_VERSION ?? "unknown" })).catch(() => {});
  import("./app/count.js").then(({ count }) => count("editor_open")).catch(() => {});
  if (new URLSearchParams(location.search).has("debug")) window.fieldline = app;
}
