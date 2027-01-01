import { formatBinding, matchesBinding } from "./input/keymap.js";

/**
 * @typedef {object} Command
 * @property {string} id  stable id, e.g. "edit.undo"
 * @property {string} label
 * @property {string} [category]
 * @property {string[]} [aliases]  extra search terms
 * @property {string[]} [keys]  bindings like "Mod+Z"
 * @property {boolean} [mutates]  blocked in read-only mode
 * @property {boolean} [palette]  listed in the command palette (default true)
 * @property {(editor, args) => true | string} [when]  true when available, or a reason string
 * @property {(editor, args) => any} run
 */

/** One registry per editor; menus, shortcuts, palette, toolbar and API all dispatch through it. */
export class CommandRegistry {
  #commands = new Map();

  register(command, owner = "core") {
    if (!command?.id || typeof command.run !== "function") throw new Error("Command needs an id and run()");
    if (this.#commands.has(command.id)) throw new Error(`Command "${command.id}" is already registered`);
    this.#commands.set(command.id, { palette: true, keys: [], aliases: [], category: "General", ...command, owner });
  }

  unregister(id) {
    this.#commands.delete(id);
  }

  get(id) {
    return this.#commands.get(id);
  }

  list() {
    return [...this.#commands.values()];
  }

  /** @returns {true | string} */
  availability(editor, id, args) {
    const c = this.#commands.get(id);
    if (!c) return `Unknown command ${id}`;
    if (c.mutates && editor.readOnly) return "The board is read-only";
    if (!c.when) return true;
    const r = c.when(editor, args);
    return r === true || r === undefined ? true : r || "Not available right now";
  }

  /** Finds the command bound to a keyboard event, skipping unavailable ones so a later binding can win. */
  match(event, editor) {
    for (const c of this.#commands.values()) {
      if (!c.keys?.length) continue;
      if (c.keys.some((k) => matchesBinding(event, k)) && this.availability(editor, c.id) === true) return c;
    }
    return null;
  }

  /** Case-insensitive search over labels, aliases, categories and shortcut text. */
  search(query, editor) {
    const q = query.trim().toLowerCase();
    const out = [];
    for (const c of this.#commands.values()) {
      if (!c.palette) continue;
      const hay = [c.label, c.category, ...c.aliases, ...(c.keys ?? []).map((k) => formatBinding(k))].join(" ").toLowerCase();
      let score = 0;
      if (!q) score = 1;
      else if (c.label.toLowerCase().startsWith(q)) score = 3;
      else if (c.label.toLowerCase().includes(q)) score = 2;
      else if (q.split(/\s+/).every((part) => hay.includes(part))) score = 1;
      if (score) out.push({ command: c, score, available: this.availability(editor, c.id) });
    }
    out.sort((a, b) => b.score - a.score || a.command.label.localeCompare(b.command.label));
    return out;
  }
}
