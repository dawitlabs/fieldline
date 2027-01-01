import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TEMPLATES } from "../../src/app/templates.js";
import { registerBuiltins } from "../../src/engine/entities/builtins.js";
import { Registry } from "../../src/engine/entities/registry.js";
import { overlaps } from "../../src/engine/graph/layout.js";
import { validateBoard } from "../../src/formats/native.js";
import {
  ARCHITECTURE_HEADER,
  architectureFromDocument,
  architectureToDocument,
  architectureTypes,
  parseArchitecture,
  serializeArchitecture,
} from "../../src/formats/architecture.js";

const registry = registerBuiltins(new Registry());
const types = architectureTypes(registry);
const parse = (text) => parseArchitecture(text, { types });

describe("architecture text round trip", () => {
  for (const t of TEMPLATES) {
    it(`keeps the structure of the "${t.title}" template`, () => {
      const board = t.build(null);
      const { model, skipped } = architectureFromDocument(board, registry);
      const text = serializeArchitecture(model);
      assert.deepEqual(parse(text), model, "parsing the text gives the same model");
      const { doc, warnings } = architectureToDocument(parse(text), registry);
      assert.deepEqual(warnings, []);
      validateBoard(doc, registry);
      const again = architectureFromDocument(doc, registry);
      assert.deepEqual(again.model, model, "a board built from the text has the same architecture");
      assert.equal(serializeArchitecture(again.model), text, "and writes the same text");
      assert.deepEqual(again.skipped, [], "nothing in an imported board is left out");
      const drawn = board.elements.filter((e) => ["path", "freehand", "image"].includes(e.type)).map((e) => e.id);
      assert.deepEqual(skipped.map((s) => s.id).sort(), drawn.sort(), "only drawings are left out");
    });
  }

  it("writes the architecture template as readable text", () => {
    const text = serializeArchitecture(architectureFromDocument(TEMPLATES.find((t) => t.id === "architecture").build(null), registry).model);
    const lines = text.split("\n");
    assert.equal(lines[0], ARCHITECTURE_HEADER);
    assert.ok(lines.includes('boundary private_network "Private network" {'));
    assert.ok(lines.includes('  gateway api_gateway "API gateway" tech "TLS, rate limits"'));
    assert.ok(lines.includes('  queue order_events "order-events" kind "topic"'));
    assert.ok(lines.includes('web_app -> api_gateway "HTTPS" request'));
    assert.ok(lines.includes('orders_service -> primary_db "SQL" request'));
  });
});

describe("architecture text import", () => {
  const sample = `${ARCHITECTURE_HEADER}
# comments and blank lines are ignored
title "Shop"
direction TB

frame backend "Backend" {
  service api "API" tech "Go"
  boundary data "Data tier" {
    database db "Orders DB" kind "database owned by API"
  }
}
client web "Web \\"shop\\""
web -> api "HTTPS" request
api <-> db
web -- db
db <- api "replicate" replication
`;

  it("parses nodes, nesting, escapes and every arrow", () => {
    const m = parse(sample);
    assert.equal(m.title, "Shop");
    assert.equal(m.direction, "TB");
    assert.deepEqual(m.nodes.map((n) => [n.id, n.parent]), [["backend", null], ["api", "backend"], ["data", "backend"], ["db", "data"], ["web", null]]);
    assert.equal(m.nodes[4].label, 'Web "shop"');
    assert.deepEqual(m.edges.map((e) => e.direction), ["forward", "both", "none", "back"]);
    assert.deepEqual(m.edges[3], { source: "db", target: "api", label: "replicate", kind: "replication", direction: "back" });
  });

  it("builds a valid board with containers around their members and no overlaps", () => {
    const { doc } = architectureToDocument(parse(sample), registry);
    validateBoard(doc, registry);
    const by = (text) => doc.elements.find((e) => e.text === text || e.name === text);
    const frame = by("Backend");
    const api = by("API");
    const db = by("Orders DB");
    const tier = by("Data tier");
    assert.equal(api.parentId, frame.id, "frame members are its children");
    assert.equal(tier.parentId, frame.id);
    assert.equal(db.parentId, frame.id, "boundary members stay with the boundary's parent");
    const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
    assert.ok(inside(db, tier) && inside(tier, frame) && inside(api, frame));
    assert.equal(db.meta.kind, "database owned by API");
    assert.equal(api.meta.tech, "Go");
    const top = doc.elements.filter((e) => e.parentId === null && e.type !== "connector");
    assert.deepEqual(overlaps(top, new Map(top.map((e) => [e.id, e]))), []);
    const conns = doc.elements.filter((e) => e.type === "connector");
    assert.deepEqual(conns.map((c) => [c.data.arrowStart, c.data.arrowEnd]), [["none", "arrow"], ["arrow", "arrow"], ["none", "none"], ["arrow", "none"]]);
  });

  it("round-trips nested boundaries, every arrow and frame names through a board", () => {
    const text = `${ARCHITECTURE_HEADER}
title "Nested"

boundary outer "Cloud account" {
  boundary inner "VPC" {
    service a "A"
    service b "B"
  }
  external c "C"
}
frame f "Team board" {
  sticky s "Note"
}

a -> b
b <- c "pull"
a <-> c event
a -- s
`;
    const model = parse(text);
    const { doc } = architectureToDocument(model, registry);
    assert.equal(doc.elements.find((e) => e.type === "frame").name, "Team board", "frames keep their label in the name field");
    const back = architectureFromDocument(doc, registry).model;
    assert.deepEqual(back, model);
    assert.equal(serializeArchitecture(back), text);
  });

  it("rejects bad input with the line number", () => {
    const bad = [
      ["service a \"A\"", /Line 1: the text must start with/],
      [`${ARCHITECTURE_HEADER}\nspaceship a "A"`, /Line 2: unknown node type "spaceship"/],
      [`${ARCHITECTURE_HEADER}\nservice a "A"\nservice a "B"`, /Line 3: the id "a" is used twice/],
      [`${ARCHITECTURE_HEADER}\nservice a "A"\na -> b`, /Line 3: "b" is not declared/],
      [`${ARCHITECTURE_HEADER}\nframe f "F" {\nservice a "A"`, /container "f" is not closed/],
      [`${ARCHITECTURE_HEADER}\n}`, /Line 2: "}" has no open container/],
      [`${ARCHITECTURE_HEADER}\nservice a "A" {`, /Line 2: a service cannot contain/],
      [`${ARCHITECTURE_HEADER}\nservice a "A\nservice b "B"`, /Line 2: a quoted text is not closed/],
      [`${ARCHITECTURE_HEADER}\nservice a "A"\nservice b "B"\na -> b "x" sometimes`, /Line 4: unknown connection kind "sometimes"/],
      [`${ARCHITECTURE_HEADER}\nservice 9a "A"`, /Line 2: "9a" is not a valid id/],
      [`${ARCHITECTURE_HEADER}\npath p "P"`, /unknown node type "path"/],
      [`${ARCHITECTURE_HEADER}\nservice a "A" owner "x"`, /Line 2: unexpected text after the node/],
    ];
    for (const [text, re] of bad) assert.throws(() => parse(text), re, text);
  });

  it("leaves out empty groups with a warning and keeps empty frames", () => {
    const { doc, warnings } = architectureToDocument(parse(`${ARCHITECTURE_HEADER}\ngroup g "G" {\n}\nframe f "F" {\n}\n`), registry);
    assert.deepEqual(warnings, ["1 empty group was left out."]);
    assert.deepEqual(doc.elements.map((e) => e.type), ["frame"]);
  });
});
