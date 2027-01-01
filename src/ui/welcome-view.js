import { TEMPLATES } from "../app/templates.js";
import { h, icon, pickFiles } from "./dom.js";
import { showTemplatePreview } from "./template-previews.js";

/**
 * First visit only: three ways in, so a new visitor sees what Fieldline is for before facing an
 * empty canvas. Any choice records `seenWelcome`, and returning visitors go straight to their work.
 */
export function renderWelcome(app, root) {
  const done = () => app.setPref("seenWelcome", true);
  const architecture = TEMPLATES.find((t) => t.id === "architecture");

  const choice = ({ title, text, action, preview, run }) => {
    const thumb = h("div", { class: "welcome-thumb", "aria-hidden": "true" }, preview);
    const button = h(
      "button",
      { class: "welcome-choice", type: "button", onclick: async () => {
        done();
        await run();
      } },
      thumb,
      h("span", { class: "welcome-choice-text" }, h("strong", {}, title), h("span", {}, text)),
      h("span", { class: "welcome-choice-action" }, action, icon("chevron", "icon-s")),
    );
    return { button, thumb };
  };

  const blank = choice({
    title: "Start drawing",
    text: "A blank canvas with shapes, connectors, sticky notes, pen and text.",
    action: "Open a blank board",
    preview: h("div", { class: "welcome-blank" }),
    run: () => app.createBoard({ welcome: true }),
  });
  const system = choice({
    title: "Design a software system",
    text: "Start from a template: architecture, event pipeline, sequence, flowchart and more.",
    action: "Choose a template",
    preview: icon("layout", "icon-l"),
    run: async () => {
      const { openTemplates } = await import("./dialogs.js");
      openTemplates(app);
    },
  });
  const example = choice({
    title: "Explore an example",
    text: "A live web service architecture. Move a service and watch its connections follow, then trace what depends on what.",
    action: "Open the example",
    preview: icon("service", "icon-l"),
    run: async () => {
      const id = await app.createBoard({ doc: architecture.build(app), title: "Example: web service architecture" });
      if (id) app.pendingTip = { boardId: id, kind: "example" };
    },
  });

  const main = h(
    "main",
    { class: "welcome", "aria-labelledby": "welcome-title" },
    h(
      "div",
      { class: "welcome-inner" },
      h("div", { class: "welcome-brand" }, h("img", { src: "public/icons/icon.svg", alt: "", width: 32, height: 32 }), h("span", {}, "Fieldline"), h("span", { class: "beta-tag" }, "Beta")),
      h("h1", { id: "welcome-title" }, "Design, understand and document software systems."),
      h("p", { class: "welcome-lede" }, "An infinite canvas that knows how your diagram connects. Everything stays in this browser: no account, and it works offline."),
      h("div", { class: "welcome-choices" }, blank.button, system.button, example.button),
      h(
        "p",
        { class: "small muted welcome-foot" },
        "Have a Fieldline board file? ",
        h("button", { class: "welcome-link", type: "button", onclick: async () => {
          const files = await pickFiles({ accept: ".json,application/json" });
          if (!files.length) return;
          done();
          await app.importFiles(files);
        } }, "Open it"),
        ".",
      ),
    ),
  );
  root.replaceChildren(main);
  showTemplatePreview(app, architecture, example.thumb);
  showTemplatePreview(app, TEMPLATES.find((t) => t.id === "sequence"), system.thumb);
  // Without preventScroll the browser scrolls the third card into view and the headline is hidden.
  example.button.focus({ preventScroll: true });
}
