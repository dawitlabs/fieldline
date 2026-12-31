/**
 * Fieldline engine public API (version 1). Import from this module only; other paths are
 * internal and may change without notice. See docs/api.md.
 */
export { createEditor, Editor, DEFAULT_PREFS } from "./editor.js";
export { API_VERSION, Registry } from "./entities/registry.js";
export { BUILTIN_DEFINITIONS } from "./entities/builtins.js";
export { boxTool, textTool } from "./input/tools/create.js";
export { connectorTool } from "./input/tools/connect.js";
export { MemoryAssetSource } from "./assets.js";
export { ellipseCommands, polygonCommands, rectCommands } from "./geometry/commands.js";
export { regularPolygon } from "./geometry/path.js";
export { createDocumentMeta } from "./state/store.js";
export { SCHEMA_VERSION, LIMITS } from "./state/schema.js";
export { createElement, deleteElements, moveElements } from "./state/operations.js";
export { registerExporters } from "../formats/exporters.js";
