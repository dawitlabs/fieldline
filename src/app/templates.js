import { registerBuiltins } from "../engine/entities/builtins.js";
import { Registry } from "../engine/entities/registry.js";
import { SceneIndex } from "../engine/scene/scene-index.js";
import { createElement } from "../engine/state/operations.js";
import { createDocumentMeta, DocumentStore } from "../engine/state/store.js";

/**
 * Original templates, built with the same operations the editor uses, so every template is a
 * valid document by construction. Content is generic and editable immediately.
 */
function build(title, background, fn, linkStyle = {}) {
  const registry = registerBuiltins(new Registry());
  const store = new DocumentStore(registry, createDocumentMeta({ title, background }));
  const scene = new SceneIndex(store);
  store.subscribe((e) => scene.apply(e));
  const env = { registry, scene };
  const r = store.transact((tx) => {
    const add = (type, props = {}) => createElement(tx, env, type, props);
    const link = (a, b, data = {}, text = "") =>
      createElement(tx, env, "connector", {
        text,
        style: linkStyle,
        data: { route: "orthogonal", ...data, start: { x: 0, y: 0, targetId: a.id, anchor: data.startAnchor ?? null }, end: { x: 0, y: 0, targetId: b.id, anchor: data.endAnchor ?? null } },
      });
    fn(add, link);
  });
  if (!r.ok) throw r.error;
  return store.snapshot();
}

const dark = (app) => app?.effectiveTheme?.() === "dark";
const bg = (app) => (dark(app) ? "#1b1c20" : "#ffffff");
const ink = (app) => (dark(app) ? { stroke: "#d9dbdf", textColor: "#eceef1" } : {});
const nodeFill = (app) => (dark(app) ? { fill: "#25272c" } : {});

export const TEMPLATES = [
  {
    id: "blank",
    title: "Blank board",
    description: "An empty canvas.",
    icon: "rect",
    build: (app) => build("Untitled board", bg(app), () => {}),
  },
  {
    id: "architecture",
    title: "Web service architecture",
    description: "Clients, gateway, services, cache, database and a queue.",
    icon: "service",
    build: (app) =>
      build("Web service architecture", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        add("boundary", { x: 300, y: -40, w: 760, h: 520, text: "Private network", style: { ...ink(app) } });
        const web = add("client", { x: 0, y: 60, text: "Web app", meta: { tech: "Browser" }, style: s });
        const mobile = add("mobile", { x: 46, y: 240, text: "iOS / Android", style: s });
        const gw = add("gateway", { x: 340, y: 160, text: "API gateway", meta: { tech: "TLS, rate limits" }, style: s });
        const users = add("service", { x: 600, y: 40, text: "Users service", meta: { tech: "Go" }, style: s });
        const orders = add("service", { x: 600, y: 260, text: "Orders service", meta: { tech: "Node.js" }, style: s });
        const cache = add("cache", { x: 860, y: 50, text: "Session cache", meta: { tech: "Redis" }, style: s });
        const db = add("database", { x: 870, y: 240, text: "Primary DB", meta: { tech: "PostgreSQL" }, style: s });
        const q = add("queue", { x: 590, y: 400, text: "order-events", meta: { kind: "topic" }, style: s });
        const mail = add("external", { x: 1120, y: 380, text: "Email provider", style: s });
        link(web, gw, { edgeKind: "request" }, "HTTPS");
        link(mobile, gw, { edgeKind: "request" }, "HTTPS");
        link(gw, users, { edgeKind: "request" });
        link(gw, orders, { edgeKind: "request" });
        link(users, cache, { edgeKind: "request" });
        link(orders, db, { edgeKind: "request" }, "SQL");
        link(users, db, { edgeKind: "request" });
        link(orders, q, { edgeKind: "event" }, "publish");
        link(q, mail, { edgeKind: "event" }, "consume");
      }, ink(app)),
  },
  {
    id: "event-driven",
    title: "Event-driven pipeline",
    description: "Producers, a topic, consumers and a data store.",
    icon: "queue",
    build: (app) =>
      build("Event-driven pipeline", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        const p1 = add("service", { x: 0, y: 0, text: "Checkout", style: s });
        const p2 = add("service", { x: 0, y: 160, text: "Inventory", style: s });
        const topic = add("queue", { x: 280, y: 90, w: 200, text: "domain-events", style: s });
        const c1 = add("service", { x: 560, y: -40, text: "Billing worker", style: s });
        const c2 = add("service", { x: 560, y: 110, text: "Analytics worker", style: s });
        const c3 = add("service", { x: 560, y: 260, text: "Notifier", style: s });
        const wh = add("storage", { x: 840, y: 80, text: "Event archive", style: s });
        for (const p of [p1, p2]) link(p, topic, { edgeKind: "event" }, "emit");
        for (const c of [c1, c2, c3]) link(topic, c, { edgeKind: "event" });
        link(c2, wh, { edgeKind: "replication" }, "batch");
      }, ink(app)),
  },
  {
    id: "flowchart",
    title: "Flowchart",
    description: "Start, steps, a decision and two outcomes.",
    icon: "diamond",
    build: (app) =>
      build("Flowchart", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        const start = add("pill", { x: 60, y: 0, text: "Request received", style: s });
        const validate = add("rect", { x: 50, y: 120, w: 170, h: 72, text: "Validate input", style: { ...s, radius: 8 } });
        const ok = add("diamond", { x: 65, y: 250, w: 140, h: 110, text: "Valid?", style: s });
        const process = add("rect", { x: 50, y: 420, w: 170, h: 72, text: "Process request", style: { ...s, radius: 8 } });
        const reject = add("rect", { x: 320, y: 269, w: 170, h: 72, text: "Return error", style: { ...s, radius: 8 } });
        const done = add("pill", { x: 60, y: 550, text: "Done", style: s });
        link(start, validate);
        link(validate, ok);
        link(ok, process, {}, "yes");
        link(ok, reject, {}, "no");
        link(process, done);
        link(reject, done);
      }, ink(app)),
  },
  {
    id: "sequence",
    title: "Sequence diagram",
    description: "Participants with lifelines and ordered messages.",
    icon: "lifeline",
    build: (app) =>
      build("Sequence diagram", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        const names = ["Client", "API", "Auth", "Database"];
        const lines = names.map((n, i) => add("lifeline", { x: i * 220, y: 0, h: 420, text: n, style: s }));
        const msgs = [
          [0, 1, "POST /login"],
          [1, 2, "verify credentials"],
          [2, 3, "SELECT user"],
          [3, 2, "row"],
          [2, 1, "token"],
          [1, 0, "200 OK"],
        ];
        msgs.forEach(([a, b, text], i) => {
          const ny = (110 + i * 48) / 420;
          link(lines[a], lines[b], { route: "straight", startAnchor: { nx: 0.5, ny }, endAnchor: { nx: 0.5, ny }, arrowEnd: a < b ? "triangle" : "arrow" }, text);
        });
      }, ink(app)),
  },
  {
    id: "brainstorm",
    title: "Brainstorm",
    description: "Sticky notes grouped into three frames.",
    icon: "sticky",
    build: (app) =>
      build("Brainstorm", bg(app), (add) => {
        const cols = [
          ["Problems", "#ffe3e3", ["Onboarding takes too long", "Unclear pricing page", "Slow search"]],
          ["Ideas", "#fff3bf", ["Guided first project", "Pricing calculator", "Search index per team", "Keyboard shortcuts"]],
          ["Next steps", "#d3f9d8", ["Interview five users", "Prototype the guide"]],
        ];
        cols.forEach(([title, color, notes], c) => {
          const frame = add("frame", { x: c * 460, y: 0, w: 420, h: 640, name: title, style: dark(app) ? { fill: "#222428", stroke: "#3a3d44" } : {} });
          notes.forEach((text, i) => add("sticky", { parentId: frame.id, x: c * 460 + 20 + (i % 2) * 200, y: 30 + Math.floor(i / 2) * 200, w: 180, h: 180, text, style: { fill: color } }));
        });
      }, ink(app)),
  },
  {
    id: "mindmap",
    title: "Mind map",
    description: "A central topic with branches on both sides.",
    icon: "graph",
    build: (app) =>
      build("Mind map", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        const root = add("ellipse", { x: 0, y: 0, w: 200, h: 100, text: "Product launch", style: { ...s, fontSize: 20, fontWeight: 600 } });
        const branches = [
          ["Audience", ["Developers", "Small teams"], 1],
          ["Channels", ["Blog post", "Release notes", "Community forum"], 1],
          ["Risks", ["Migration effort", "Support load"], -1],
          ["Metrics", ["Activation", "Retention"], -1],
        ];
        branches.forEach(([name, leaves, side], bi) => {
          const by = -180 + (bi % 2) * 260;
          const bx = side > 0 ? 300 : -300;
          const b = add("pill", { x: bx, y: by, w: 150, h: 48, text: name, style: s });
          link(root, b, { route: "curved", arrowEnd: "none" });
          leaves.forEach((leaf, li) => {
            const l = add("text", { x: bx + side * 220, y: by - 30 + li * 40, w: 150, h: 26, text: leaf, style: { ...ink(app), fontSize: 16 } });
            link(b, l, { route: "curved", arrowEnd: "none" });
          });
        });
      }, ink(app)),
  },
  {
    id: "wireframe",
    title: "Screen wireframe",
    description: "A simple sign-in screen layout.",
    icon: "wire",
    build: (app) =>
      build("Screen wireframe", bg(app), (add) => {
        const s = dark(app) ? { stroke: "#a7abb3", textColor: "#eceef1", fill: "#25272c" } : {};
        add("wire-window", { x: 0, y: 0, w: 420, h: 520, text: "Sign in", style: s });
        add("wire-image", { x: 160, y: 60, w: 100, h: 70, style: s });
        add("text", { x: 40, y: 150, w: 340, h: 30, text: "Welcome back", style: { ...s, fontSize: 22, fontWeight: 600, textAlign: "center" }, data: { autoWidth: false } });
        add("wire-input", { x: 40, y: 210, w: 340, text: "Email", style: s });
        add("wire-input", { x: 40, y: 266, w: 340, text: "Password", style: s });
        add("wire-button", { x: 40, y: 330, w: 340, h: 44, text: "Continue", style: dark(app) ? { ...s, fill: "#3a3d44" } : {} });
        add("text", { x: 40, y: 400, w: 340, h: 24, text: "Forgot password?", style: { ...s, fontSize: 14, textAlign: "center" }, data: { autoWidth: false } });
      }, ink(app)),
  },
  {
    id: "timeline",
    title: "Project timeline",
    description: "Quarters with milestones along a line.",
    icon: "line",
    build: (app) =>
      build("Project timeline", bg(app), (add, link) => {
        const s = { ...ink(app), ...nodeFill(app) };
        add("path", { x: 0, y: 100, w: 1200, h: 0, data: { points: [0, 0, 1200, 0] }, style: { ...ink(app), strokeWidth: 3 } });
        const quarters = ["Q1", "Q2", "Q3", "Q4"];
        quarters.forEach((q, i) => add("text", { x: i * 300 + 10, y: 60, w: 60, h: 28, text: q, style: { ...ink(app), fontSize: 20, fontWeight: 600 } }));
        const items = [
          [60, "Research"],
          [330, "Prototype"],
          [620, "Beta"],
          [920, "Launch"],
        ];
        let prev = null;
        for (const [x, text] of items) {
          const m = add("rect", { x, y: 140, w: 160, h: 64, text, style: { ...s, radius: 8 } });
          if (prev) link(prev, m, { route: "straight" });
          prev = m;
        }
      }, ink(app)),
  },
];
