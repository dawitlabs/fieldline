export const API_VERSION = 1;

/**
 * @typedef {object} ShapeDefinition
 * @property {string} type  unique id; extensions use "namespace:name"
 * @property {string} label  human name
 * @property {string} category  basic | line | content | architecture | flow | wireframe | extension
 * @property {boolean} [container]  may hold children (group, frame)
 * @property {(child: object, childDef: ShapeDefinition) => boolean} [acceptsChild]
 * @property {boolean} [bindable]  connectors may attach to it
 * @property {boolean} [graphNode]  counted as a node in graph analysis and export
 * @property {boolean} [rotatable]  default true
 * @property {boolean} [resizable]  default true
 * @property {boolean} [derivedBounds]  geometry comes from data or children, not x/y/w/h
 * @property {boolean} [editableText]  double click opens the text editor
 * @property {() => object} defaults  partial element: w, h, style, data, meta, text
 * @property {(raw: unknown, defaults?: object) => object} [normalizeData]
 * @property {(data: object, el: object) => string[]} [validateData]
 * @property {(el: object) => string[]} [references]  ids this element binds to
 * @property {(el: object) => {fill?: Array, stroke?: Array, extra?: Array, text?: object|null, outline?: Array}} [geometry]
 * @property {Function} [paint]  custom canvas painter (ctx, el, env)
 * @property {Function} [toSvg]  custom SVG fragment (el, env) -> string
 */

/**
 * Per-editor registry. Not a module singleton: two editors on one page can register different
 * extensions without seeing each other's types.
 */
export class Registry {
  #defs = new Map();
  #extensions = new Map();

  register(def, owner = "core") {
    if (!def || typeof def.type !== "string" || !/^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$/.test(def.type))
      throw new Error(`Invalid shape type id "${def?.type}"`);
    if (this.#defs.has(def.type)) throw new Error(`Shape type "${def.type}" is already registered`);
    if (typeof def.defaults !== "function") throw new Error(`Shape "${def.type}" needs defaults()`);
    if (!def.geometry && !def.derivedBounds) throw new Error(`Shape "${def.type}" needs geometry()`);
    this.#defs.set(def.type, Object.freeze({ rotatable: true, resizable: true, ...def, owner }));
  }

  unregister(type) {
    this.#defs.delete(type);
  }

  get(type) {
    return this.#defs.get(type);
  }

  has(type) {
    return this.#defs.has(type);
  }

  types() {
    return [...this.#defs.keys()];
  }

  list(category) {
    return [...this.#defs.values()].filter((d) => !category || d.category === category);
  }

  /**
   * Installs a trusted extension: {id, version, apiVersion, shapes?, tools?, commands?}.
   * Registration is all-or-nothing; a failure rolls back the shapes it added.
   */
  installExtension(ext, { tools, commands } = {}) {
    if (!ext || typeof ext.id !== "string" || !/^[a-z][a-z0-9-]{1,40}$/.test(ext.id))
      throw new Error("Extension needs an id of lowercase letters, digits and dashes");
    if (this.#extensions.has(ext.id)) throw new Error(`Extension "${ext.id}" is already installed`);
    if (ext.apiVersion !== API_VERSION)
      throw new Error(`Extension "${ext.id}" targets API ${ext.apiVersion}; this editor provides ${API_VERSION}`);
    const added = { shapes: [], tools: [], commands: [] };
    try {
      for (const shape of ext.shapes ?? []) {
        if (!shape.type.startsWith(`${ext.id}:`)) throw new Error(`Shape "${shape.type}" must be namespaced "${ext.id}:..."`);
        this.register({ category: "extension", ...shape }, ext.id);
        added.shapes.push(shape.type);
      }
      for (const tool of ext.tools ?? []) {
        tools?.register(tool, ext.id);
        added.tools.push(tool.id);
      }
      for (const command of ext.commands ?? []) {
        commands?.register(command, ext.id);
        added.commands.push(command.id);
      }
    } catch (error) {
      for (const t of added.shapes) this.unregister(t);
      for (const t of added.tools) tools?.unregister(t);
      for (const c of added.commands) commands?.unregister(c);
      throw error;
    }
    this.#extensions.set(ext.id, { ext, added });
    return ext.id;
  }

  uninstallExtension(id, { tools, commands } = {}) {
    const entry = this.#extensions.get(id);
    if (!entry) return false;
    for (const t of entry.added.shapes) this.unregister(t);
    for (const t of entry.added.tools) tools?.unregister(t);
    for (const c of entry.added.commands) commands?.unregister(c);
    this.#extensions.delete(id);
    return true;
  }

  extensions() {
    return [...this.#extensions.values()].map(({ ext }) => ({ id: ext.id, version: ext.version }));
  }
}
