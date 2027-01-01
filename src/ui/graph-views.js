import { buildGraph } from "../engine/graph/analysis.js";
import { impactOf, impactSelection } from "../engine/graph/impact.js";
import { lintBoard } from "../engine/graph/lint.js";
import { h, icon } from "./dom.js";
import { createDialog, toast } from "./overlays.js";

/** Impact analysis and architecture checks. Loaded on first use. */

const columns = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-4)", alignItems: "start" };
const itemStyle = { justifyContent: "flex-start", width: "100%", height: "auto", minHeight: "var(--control-s)", padding: "4px var(--space-2)", whiteSpace: "normal", textAlign: "left" };

export function nameOf(editor, id) {
  const el = editor.store.get(id);
  return String(el?.text || el?.name || editor.registry.get(el?.type)?.label || "Unnamed").split("\n")[0].slice(0, 60);
}

const graphOf = (editor) => buildGraph([...editor.store.elements.values()], (t) => editor.registry.get(t));

/** Selects ids, brings them into view and closes the dialog it was picked from. */
function pick(editor, close, ids) {
  const present = ids.filter((id) => editor.store.get(id));
  if (!present.length) return;
  editor.setSelection(present);
  editor.fit(present);
  close();
}

function itemButton(editor, id, onclick) {
  const el = editor.store.get(id);
  const type = editor.registry.get(el?.type)?.label ?? "";
  return h("button", { class: "btn btn-s", type: "button", style: itemStyle, onclick, "data-id": id }, h("span", { class: "grow" }, nameOf(editor, id)), h("span", { class: "small muted" }, type));
}

const selectedNode = (editor) => editor.getSelectedElements().find((x) => x.type !== "connector" && editor.registry.get(x.type)?.bindable)?.id ?? null;

/** Dialog listing everything downstream and upstream of a node, grouped by hop count. */
export function openImpact(app, nodeId = selectedNode(app.editor)) {
  const editor = app.editor;
  if (!nodeId || !editor.store.get(nodeId)) {
    toast("Select a shape to see what depends on it.");
    return null;
  }
  const graph = graphOf(editor);
  const r = graph.nodes.has(nodeId) ? impactOf(graph, nodeId) : { downstream: [], upstream: [], downstreamCount: 0, upstreamCount: 0 };
  const d = createDialog(`Impact of "${nameOf(editor, nodeId)}"`, { wide: true, cls: "impact-dialog" });
  const close = () => d.close();
  const side = (title, layers, count, empty) =>
    h(
      "section",
      { class: "field", "aria-label": `${title}, ${count} nodes`, "data-side": title.toLowerCase() },
      h("h3", { class: "label", style: { margin: 0 } }, `${title} (${count})`),
      layers.length
        ? layers.map((l) =>
            h(
              "div",
              { class: "field", "data-depth": l.depth },
              h("span", { class: "small muted" }, `${l.depth === 1 ? "Directly connected" : `${l.depth} steps away`} (${l.nodes.length})`),
              h("ul", { class: "list-plain", style: { margin: 0 } }, l.nodes.map((id) => h("li", { style: { padding: "2px 0" } }, itemButton(editor, id, () => pick(editor, close, [id]))))),
            ),
          )
        : h("p", { class: "small muted", style: { margin: 0 } }, empty),
    );
  d.body.append(
    h("p", { style: { margin: 0 } }, `${r.downstreamCount} downstream and ${r.upstreamCount} upstream. Downstream follows the arrows: what this affects. Upstream goes against them: what it depends on. Lines with no arrows or two arrows count both ways.`),
    h(
      "div",
      { style: columns },
      side("Downstream", r.downstream, r.downstreamCount, "Nothing downstream. No connection leads away from this shape."),
      side("Upstream", r.upstream, r.upstreamCount, "Nothing upstream. No connection leads into this shape."),
    ),
  );
  d.foot.append(
    h("button", { class: "btn btn-outline", type: "button", disabled: !r.upstreamCount, onclick: () => pick(editor, close, [nodeId, ...impactSelection(r.upstream)]) }, "Select all upstream"),
    h("button", { class: "btn btn-primary", type: "button", disabled: !r.downstreamCount, onclick: () => pick(editor, close, [nodeId, ...impactSelection(r.downstream)]) }, "Select all downstream"),
  );
  return d;
}

/** The lint rules as a checklist; each finding selects its elements when clicked. */
export function lintChecklist(app, close) {
  const editor = app.editor;
  const report = lintBoard([...editor.store.elements.values()], (t) => editor.registry.get(t));
  const total = report.reduce((n, r) => n + r.findings.length, 0);
  const list = h(
    "ul",
    { class: "list-plain lint-checklist", style: { margin: 0 } },
    report.map((rule) => {
      const ok = rule.findings.length === 0;
      return h(
        "li",
        { style: { display: "grid", gap: "var(--space-1)" }, "data-rule": rule.id, "data-state": ok ? "pass" : "fail" },
        h(
          "div",
          { class: "row", style: { gap: "var(--space-2)" } },
          h("span", { style: { color: ok ? "var(--success)" : "var(--warning)", display: "inline-flex" } }, icon(ok ? "check" : "warning", "icon-s")),
          h("strong", { class: "grow" }, rule.title),
          h("span", { class: "small muted" }, ok ? "Passed" : `${rule.findings.length} to review`),
        ),
        ok
          ? null
          : h(
              "ul",
              { class: "list-plain", style: { margin: 0, paddingLeft: "24px" } },
              rule.findings.slice(0, 50).map((f) => h("li", { style: { padding: "2px 0" } }, h("button", { class: "btn btn-s", type: "button", style: itemStyle, onclick: () => pick(editor, close, f.ids) }, f.message))),
              rule.findings.length > 50 ? h("li", { class: "small muted" }, `and ${rule.findings.length - 50} more`) : null,
            ),
      );
    }),
  );
  const summary = h("p", { class: "small muted", style: { margin: 0 } }, total ? `${total} finding${total === 1 ? "" : "s"}. Click one to select what it is about.` : "All checks pass.");
  return h("div", { class: "field" }, summary, list);
}

export function openLint(app) {
  const d = createDialog("Architecture checks", { wide: true });
  d.body.append(lintChecklist(app, () => d.close()), ownershipHint());
  return d;
}

const ownershipHint = () =>
  h("p", { class: "small muted", style: { margin: 0 } }, 'To check database ownership, set a database\'s kind to "database owned by" and the owning service\'s name, for example "database owned by Orders service".');

/** Sections added to Graph insights: impact entry points and the lint checklist. */
export function insightsSections(app, close) {
  const editor = app.editor;
  const graph = graphOf(editor);
  const sel = selectedNode(editor);
  // One walk per node: fine for diagrams, too slow to run on open for stress-test boards.
  const ranked = graph.nodes.size <= 1500;
  const widest = (ranked ? [...graph.nodes.keys()] : [])
    .map((id) => [id, impactOf(graph, id).downstreamCount])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  const open = (id) => {
    close();
    openImpact(app, id);
  };
  return [
    h(
      "section",
      { class: "field" },
      h("span", { class: "label" }, "Impact"),
      sel ? h("div", { class: "row" }, h("button", { class: "btn btn-s btn-outline", type: "button", onclick: () => open(sel) }, `Show impact of "${nameOf(editor, sel)}"`)) : null,
      widest.length
        ? h("ul", { class: "list-plain", style: { margin: 0 } }, widest.map(([id, n]) => h("li", { style: { padding: "2px 0" } }, h("button", { class: "btn btn-s", type: "button", style: itemStyle, onclick: () => open(id) }, h("span", { class: "grow" }, nameOf(editor, id)), h("span", { class: "small muted" }, `${n} downstream`)))))
        : h("p", { class: "small muted", style: { margin: 0 } }, ranked ? "No connections yet, so nothing has downstream impact." : "Select a shape and use Impact analysis to see what depends on it."),
    ),
    h("section", { class: "field" }, h("span", { class: "label" }, "Architecture checks"), lintChecklist(app, close), ownershipHint()),
  ];
}
