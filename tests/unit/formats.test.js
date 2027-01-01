import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseClipboard } from "../../src/engine/clipboard.js";
import { TextMeasurer } from "../../src/engine/render/text-layout.js";
import { exportGraph, graphToElements } from "../../src/formats/graph.js";
import { exportMermaid, parseMermaid } from "../../src/formats/mermaid.js";
import { ImportError, parseBoardFile, safeFileName, serializeBoard, validateBoard } from "../../src/formats/native.js";
import { exportSvg, escapeXml } from "../../src/formats/svg.js";
import { flattenPathData, parseSvg, SvgImportError } from "../../src/formats/svg-import.js";
import { SCHEMA_VERSION } from "../../src/engine/state/schema.js";
import { setup } from "./helpers.js";

function sample() {
  const ctx = setup();
  const a = ctx.add("service", { x: 0, y: 0, text: "API", meta: { tech: "Go" } });
  const b = ctx.add("database", { x: 400, y: 0, text: 'Main "DB" <primary>' });
  ctx.add("connector", { text: "SQL", data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 0, y: 0, targetId: b.id, anchor: null } } });
  ctx.add("connector", { data: { start: { x: 0, y: 0, targetId: a.id, anchor: null }, end: { x: 900, y: 50, targetId: null, anchor: null } } });
  return { ...ctx, a, b };
}

const fakeEditor = (ctx) => ({
  store: ctx.store,
  scene: ctx.scene,
  registry: ctx.registry,
  measurer: new TextMeasurer(),
  selection: [],
  isEffectivelyHidden: (el) => el.hidden,
  assetSource: { get: async () => null },
});

describe("native format", () => {
  it("round-trips a board through serialize and parse", async () => {
    const ctx = sample();
    const snap = ctx.store.snapshot();
    const text = await serializeBoard(snap, { includeAssets: false });
    const parsed = parseBoardFile(text, ctx.registry);
    assert.deepEqual(parsed.doc.elements, snap.elements);
    assert.equal(parsed.doc.meta.title, snap.meta.title);
  });

  it("rejects files from a newer format without touching anything", () => {
    const { registry } = setup();
    assert.throws(() => parseBoardFile(JSON.stringify({ format: "fieldline", version: SCHEMA_VERSION + 1, board: { elements: [] } }), registry), (e) => e instanceof ImportError && /newer/.test(e.message));
  });

  it("rejects malformed JSON, foreign files and invalid elements all-or-nothing", () => {
    const { registry } = setup();
    assert.throws(() => parseBoardFile("{nope", registry), ImportError);
    assert.throws(() => parseBoardFile(JSON.stringify({ hello: 1 }), registry), ImportError);
    const bad = { format: "fieldline", version: 1, board: { meta: {}, elements: [{ id: "a1", type: "rect", x: 0, y: 0, w: 10, h: 10 }, { id: "a2", type: "rect", x: 1e12, y: 0, w: 10, h: 10 }] } };
    assert.throws(() => parseBoardFile(JSON.stringify(bad), registry), (e) => e instanceof ImportError && e.details.length >= 1);
  });

  it("rejects dangling parents and bindings", () => {
    const { registry } = setup();
    const orphan = { format: "fieldline", version: 1, board: { elements: [{ id: "c1", type: "rect", parentId: "missing", x: 0, y: 0, w: 10, h: 10 }] } };
    assert.throws(() => parseBoardFile(JSON.stringify(orphan), registry), /structure/);
    const conn = { format: "fieldline", version: 1, board: { elements: [{ id: "k1", type: "connector", data: { start: { x: 0, y: 0, targetId: "ghost", anchor: null }, end: { x: 1, y: 1, targetId: null, anchor: null } } }] } };
    assert.throws(() => parseBoardFile(JSON.stringify(conn), registry), /structure/);
  });

  it("keeps unknown element types as inert placeholders with a warning", () => {
    const { registry } = setup();
    const file = { format: "fieldline", version: 1, board: { elements: [{ id: "u1", type: "acme:widget", x: 5, y: 5, w: 50, h: 20, data: { secret: 1 } }] } };
    const r = parseBoardFile(JSON.stringify(file), registry);
    assert.equal(r.doc.elements[0].type, "unknown");
    assert.equal(r.doc.elements[0].data.originalType, "acme:widget");
    assert.match(r.warnings[0], /placeholder/);
  });

  it("drops prototype-pollution keys and unknown fields instead of merging them", () => {
    const { registry } = setup();
    const text = '{"format":"fieldline","version":1,"board":{"elements":[{"id":"p1","type":"rect","x":0,"y":0,"w":10,"h":10,"__proto__":{"polluted":true},"constructor":{"x":1},"style":{"__proto__":{"evil":1},"stroke":"#000000"}}]}}';
    const r = parseBoardFile(text, registry);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.keys(r.doc.elements[0]).includes("__proto__"), false);
    assert.equal(r.doc.elements[0].style.evil, undefined);
  });

  it("rejects unsafe link URLs in metadata", () => {
    const { registry } = setup();
    const file = { format: "fieldline", version: 1, board: { elements: [{ id: "l1", type: "service", x: 0, y: 0, w: 10, h: 10, meta: { url: "javascript:alert(1)" } }] } };
    const r = validateBoard(file.board, registry);
    assert.equal(r.doc.elements[0].meta.url, "");
  });

  it("sanitizes file names", () => {
    assert.equal(safeFileName('a/b:c*?"<>|d', ".png"), "a b c d.png");
    assert.equal(safeFileName("", ".svg"), "board.svg");
  });
});

describe("clipboard payloads", () => {
  it("parses only valid Fieldline payloads and repairs dangling parents", () => {
    const { registry } = setup();
    assert.equal(parseClipboard("plain text", registry), null);
    const payload = JSON.stringify({ type: "fieldline/clipboard", version: 1, elements: [{ id: "x1", type: "rect", parentId: "gone", x: 0, y: 0, w: 10, h: 10 }, { id: "x2", type: "nonsense" }, { id: "x3", type: "rect", x: Number.NaN }] });
    const r = parseClipboard(payload, registry);
    assert.equal(r.elements.length, 1, "unknown types and non-finite geometry are dropped");
    assert.equal(r.elements[0].parentId, null);
  });
});

describe("SVG export", () => {
  it("escapes text and emits no scripts, handlers or external references", async () => {
    const ctx = setup();
    ctx.add("rect", { x: 0, y: 0, text: '</text><script>alert(1)</script> & "quotes"' });
    ctx.store.transact((tx) => tx.setMeta({ title: '<img src=x onerror="x">' }));
    const svg = await exportSvg(fakeEditor(ctx), { embedImages: false });
    assert.ok(svg.startsWith("<svg"));
    assert.ok(!/<script/i.test(svg));
    const tags = svg.match(/<[^>]+>/g) ?? [];
    const attributeNames = tags.flatMap((t) => t.replace(/"[^"]*"/g, '""').match(/\s[a-zA-Z_:][\w:.-]*(?==)/g) ?? []);
    assert.ok(!attributeNames.some((n) => /^\son/i.test(n)), "no event handler attributes");
    assert.ok(!/<foreignObject/i.test(svg));
    assert.ok(!/javascript:/i.test(svg));
    assert.ok(svg.includes("&lt;/text&gt;&lt;script&gt;"));
    assert.equal(escapeXml("a\u0000b<"), "ab&lt;");
  });

  it("includes connectors, arrowheads and labels", async () => {
    const ctx = sample();
    const svg = await exportSvg(fakeEditor(ctx), {});
    assert.ok(svg.includes(">SQL<"));
    assert.ok((svg.match(/<path/g) ?? []).length > 6);
  });
});

describe("SVG import", () => {
  it("rejects DOCTYPE and entity declarations", () => {
    assert.throws(() => parseSvg('<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>'), SvgImportError);
  });

  it("imports whitelisted shapes and reports what it dropped", () => {
    const r = parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">
      <script>alert(1)</script>
      <foreignObject><div>x</div></foreignObject>
      <image href="https://example.com/a.png"/>
      <g transform="translate(10 20)"><rect x="0" y="0" width="100" height="50" fill="#ff0000"/></g>
      <path d="M0 0 L10 0 A5 5 0 0 1 20 0 Z" stroke="blue"/>
      <circle cx="0" cy="0" r="5" style="fill:url(javascript:alert(1))"/>
    </svg>`);
    assert.equal(r.shapes.length, 3);
    assert.ok(r.dropped.some((d) => d.includes("script")));
    assert.ok(r.dropped.some((d) => d.includes("foreignobject") || d.includes("foreignObject")));
    assert.ok(r.dropped.some((d) => d.includes("event handler")));
    const rect = r.shapes[0].props;
    assert.equal(rect.x, 10);
    assert.equal(rect.y, 20);
    assert.equal(rect.style.fill, "#ff0000");
    assert.match(r.shapes[2].props.style.fill, /^#[0-9a-f]{6}$/, "a url() fill is ignored and SVG's default applies");
  });

  it("flattens path commands including relative curves and arcs", () => {
    const sp = flattenPathData("m0 0 h10 v10 c0 5 -5 5 -10 0 q0 -5 0 -10 a5 5 0 1 0 10 0 z");
    assert.equal(sp.length, 1);
    assert.ok(sp[0].closed);
    assert.ok(sp[0].points.length > 20);
    for (const p of sp[0].points) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
  });
});

describe("graph and Mermaid", () => {
  it("exports nodes and bound edges only, with a warning for dangling connectors", () => {
    const ctx = sample();
    const g = exportGraph(ctx.store.snapshot(), ctx.registry);
    assert.equal(g.nodes.length, 2);
    assert.equal(g.edges.length, 1);
    assert.equal(g.edges[0].label, "SQL");
    assert.match(g.warnings[0], /not attached/);
  });

  it("writes escaped deterministic Mermaid and reports what is lost", () => {
    const ctx = sample();
    const m = exportMermaid(exportGraph(ctx.store.snapshot(), ctx.registry));
    assert.match(m.text, /^flowchart LR\n/);
    assert.ok(m.text.includes('n2[("Main #quot;DB#quot; #lt;primary#gt;")]'));
    assert.ok(m.text.includes('n1 -->|"SQL"| n2'));
    assert.ok(m.lost.includes("positions"));
  });

  it("parses a Mermaid flowchart subset including chains and labels", () => {
    const r = parseMermaid(`flowchart TD
      A[Client] -->|HTTPS| B{{Gateway}}
      B --> C[(DB)] --> D((Cache))
      B -. event .-> E([Done])
      B -- uses --> C
      subgraph x
      end
      style A fill:#f00`);
    assert.equal(r.direction, "TB");
    assert.deepEqual(r.nodes.map((n) => [n.id, n.type, n.label]), [["A", "rect", "Client"], ["B", "gateway", "Gateway"], ["C", "database", "DB"], ["D", "ellipse", "Cache"], ["E", "pill", "Done"]]);
    assert.equal(r.edges.length, 5);
    assert.equal(r.edges[0].label, "HTTPS");
    assert.equal(r.skipped.length, 3);
  });

  it("round-trips Mermaid output back into the same graph shape", () => {
    const ctx = sample();
    const text = exportMermaid(exportGraph(ctx.store.snapshot(), ctx.registry)).text;
    const r = parseMermaid(text);
    assert.equal(r.nodes.length, 2);
    assert.equal(r.edges.length, 1);
    assert.equal(r.nodes[1].label, 'Main "DB" <primary>');
  });

  it("validates imported graph JSON and skips edges to missing nodes", () => {
    const r = graphToElements({ nodes: [{ id: "a", label: "A", kind: "database" }, { id: "b" }], edges: [{ source: "a", target: "b" }, { source: "a", target: "zzz" }] });
    assert.equal(r.nodes[0].type, "database");
    assert.equal(r.edges.length, 1);
    assert.equal(r.warnings.length, 1);
    assert.throws(() => graphToElements({}), /nodes/);
  });
});
