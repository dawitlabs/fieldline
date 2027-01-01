import { formatBinding } from "../engine/input/keymap.js";
import { h, icon, iconButton } from "./dom.js";
import { createDialog } from "./overlays.js";

/**
 * Command palette: searches every registered command plus board elements by text. Arrow keys
 * move, Enter runs, Escape closes and returns focus. Unavailable commands are listed with the
 * reason instead of hidden, so users learn what a command needs.
 */
/** Shown first, after recent commands, when the palette opens empty. */
const COMMON = ["app.templates", "insert.service", "insert.rect", "app.export", "graph.inspect", "layout.layered-tb", "app.present", "app.backup-all"];

export function openPalette(app, { query = "" } = {}) {
  const editor = app.editor;
  if (!editor) return;
  if (document.querySelector(".palette[open]")) return;
  const d = createDialog("Command palette", { cls: "palette" });
  d.dialog.querySelector(".dialog-head").remove();
  const input = h("input", {
    type: "text",
    placeholder: "Type a command or search the board",
    "aria-label": "Command or search",
    role: "combobox",
    "aria-expanded": "true",
    "aria-controls": "palette-list",
    "aria-autocomplete": "list",
    autocomplete: "off",
    spellcheck: "false",
    value: query,
  });
  const list = h("div", { class: "palette-list", id: "palette-list", role: "listbox", "aria-label": "Results" });
  d.body.replaceWith(h("div", { class: "palette-input" }, icon("search"), input, iconButton("close", "Close", { onclick: () => d.close() })), list);
  let items = [];
  let active = 0;

  function results() {
    const q = input.value;
    const recent = app.prefs.recentCommands ?? [];
    let cmds = editor.commands.search(q, editor).filter((r) => r.command.palette !== false);
    if (!q) {
      const byId = new Map(cmds.map((r) => [r.command.id, r]));
      const rec = recent.map((id) => byId.get(id)).filter((r) => r && r.available === true);
      const rest = cmds.filter((r) => !rec.includes(r));
      const common = COMMON.map((id) => rest.find((r) => r.command.id === id && r.available === true)).filter(Boolean);
      cmds = [...rec.map((r) => ({ ...r, recent: true })), ...common, ...rest.filter((r) => !common.includes(r))];
    }
    // Available commands first at every rank; the sort is stable, so search and recency order holds.
    cmds = [...cmds.filter((r) => r.available === true), ...cmds.filter((r) => r.available !== true)];
    const out = cmds.slice(0, 60).map((r) => ({ kind: "command", ...r }));
    if (q.trim().length >= 2) {
      const needle = q.trim().toLowerCase();
      let found = 0;
      for (const el of editor.store.elements.values()) {
        if (found >= 20) break;
        const hay = `${el.name}\n${el.text}\n${el.meta.tech}\n${el.meta.tags.join(" ")}`.toLowerCase();
        if (hay.includes(needle)) {
          found++;
          out.push({ kind: "element", el, label: (el.name || el.text || el.meta.tech).split("\n")[0].slice(0, 80), available: true });
        }
      }
    }
    return out;
  }

  function render() {
    items = results();
    active = Math.min(active, Math.max(0, items.length - 1));
    list.replaceChildren();
    if (!items.length) {
      list.append(h("div", { class: "palette-empty" }, "No commands or elements match."));
      input.removeAttribute("aria-activedescendant");
      return;
    }
    items.forEach((it, i) => {
      const id = `pal-${i}`;
      const disabled = it.available !== true;
      const row =
        it.kind === "command"
          ? h(
              "div",
              { class: "palette-item", id, role: "option", "aria-selected": String(i === active), "aria-disabled": disabled ? "true" : undefined, onclick: () => run(i), onpointermove: () => setActive(i) },
              h("span", { class: "cat" }, it.recent ? "Recent" : it.command.category),
              h("span", { class: "grow" }, it.command.label),
              disabled ? h("span", { class: "reason" }, it.available) : null,
              it.command.keys?.[0] ? h("kbd", {}, formatBinding(it.command.keys[0])) : null,
            )
          : h(
              "div",
              { class: "palette-item", id, role: "option", "aria-selected": String(i === active), onclick: () => run(i), onpointermove: () => setActive(i) },
              h("span", { class: "cat" }, "Board"),
              h("span", { class: "grow" }, it.label),
              h("span", { class: "reason" }, editor.registry.get(it.el.type)?.label ?? it.el.type),
            );
      list.append(row);
    });
    input.setAttribute("aria-activedescendant", `pal-${active}`);
  }

  function setActive(i) {
    if (i === active) return;
    list.querySelector(`#pal-${active}`)?.setAttribute("aria-selected", "false");
    active = i;
    const row = list.querySelector(`#pal-${active}`);
    row?.setAttribute("aria-selected", "true");
    row?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", `pal-${active}`);
  }

  function run(i) {
    const it = items[i];
    if (!it || it.available !== true) return;
    d.close();
    if (it.kind === "command") {
      const recent = [it.command.id, ...(app.prefs.recentCommands ?? []).filter((x) => x !== it.command.id)].slice(0, 5);
      app.setPref("recentCommands", recent);
      editor.focus();
      editor.dispatch(it.command.id);
    } else {
      editor.setSelection([editor.selectableFor(it.el).id]);
      editor.fit([it.el.id], { maxZoom: Math.max(1, editor.camera.zoom) });
      editor.focus();
    }
  }

  input.addEventListener("input", () => {
    active = 0;
    render();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(Math.min(items.length - 1, active + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(Math.max(0, active - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(active);
    }
  });
  render();
  queueMicrotask(() => input.focus());
}
