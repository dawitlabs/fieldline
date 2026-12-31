import { connectorTool } from "./connect.js";
import { boxTool, textTool } from "./create.js";
import { eraserTool, handTool, lineTool, penTool } from "./draw.js";
import { BUILTIN_DEFINITIONS } from "../../entities/builtins.js";
import { selectTool } from "./select.js";

const labelOf = (type) => BUILTIN_DEFINITIONS.find((d) => d.type === type)?.label ?? type;

/**
 * @typedef {object} ToolDefinition
 * @property {string} id
 * @property {string} label
 * @property {string} [key]  single-key shortcut
 * @property {boolean} [mutates]  false for tools usable in read-only mode
 * @property {string} [shapeType]  element type created, if any
 * @property {(editor, controller) => object} create  returns the per-editor tool instance
 */

export class ToolRegistry {
  #tools = new Map();

  register(tool, owner = "core") {
    if (!tool?.id || typeof tool.create !== "function") throw new Error("Tool needs an id and create()");
    if (this.#tools.has(tool.id)) throw new Error(`Tool "${tool.id}" is already registered`);
    this.#tools.set(tool.id, { mutates: true, ...tool, owner });
  }

  unregister(id) {
    this.#tools.delete(id);
  }

  get(id) {
    return this.#tools.get(id);
  }

  list() {
    return [...this.#tools.values()];
  }
}

export const BUILTIN_TOOLS = [
  selectTool,
  handTool,
  boxTool("rect", { label: "Rectangle", key: "r" }),
  boxTool("ellipse", { label: "Ellipse", key: "o" }),
  boxTool("diamond", { label: "Diamond", key: "d" }),
  boxTool("triangle", { label: "Triangle" }),
  boxTool("polygon", { label: "Polygon" }),
  boxTool("pill", { label: "Terminal" }),
  boxTool("parallelogram", { label: "Input / output" }),
  boxTool("document", { label: "Document" }),
  connectorTool({ id: "connector", label: "Connector", key: "c" }),
  connectorTool({ id: "arrow", label: "Arrow", key: "a", route: "straight" }),
  lineTool,
  penTool({ id: "pen", label: "Pen", key: "p" }),
  penTool({ id: "highlighter", label: "Highlighter", key: "m", highlighter: true }),
  eraserTool,
  textTool,
  boxTool("sticky", { label: "Sticky note", key: "s" }),
  boxTool("frame", { label: "Frame", key: "f" }),
  ...["service", "database", "cache", "queue", "gateway", "client", "mobile", "external", "storage", "actor", "boundary", "lifeline"].map((t) => boxTool(t, { id: `node:${t}`, label: labelOf(t) })),
  ...["wire-window", "wire-button", "wire-input", "wire-image"].map((t) => boxTool(t, { id: `node:${t}`, label: labelOf(t) })),
];

export function registerBuiltinTools(registry) {
  for (const tool of BUILTIN_TOOLS) registry.register(tool);
  return registry;
}
