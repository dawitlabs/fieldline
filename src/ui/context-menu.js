/**
 * Context menu items for the canvas: empty canvas, single element, multiple elements, frame,
 * connector or locked element. Every item dispatches a command so availability rules apply.
 */
export function contextMenuItems(app, { targetId, world }) {
  const editor = app.editor;
  const cmd = (id, label, ic) => {
    const c = editor.commands.get(id);
    if (!c) return null;
    const avail = editor.commands.availability(editor, id);
    return { label: label ?? c.label, icon: ic, keys: c.keys, disabled: avail === true ? false : avail, run: () => editor.dispatch(id) };
  };
  if (!targetId) {
    return [
      { label: "Paste here", icon: "copy", disabled: editor.readOnly || !editor.clipboard.memory ? "Nothing copied yet" : false, run: () => editor.clipboard.paste(editor.clipboard.memory, { at: world }) },
      cmd("edit.select-all", null, "select"),
      "-",
      cmd("view.fit-all", null, "fit"),
      cmd("view.zoom-in", null, "plus"),
      cmd("view.zoom-out", null, "minus"),
      cmd("view.toggle-grid"),
      "-",
      { heading: "Insert" },
      cmd("insert.rect", "Rectangle", "rect"),
      cmd("insert.service", "Service", "service"),
      cmd("insert.sticky", "Sticky note", "sticky"),
      cmd("insert.text", "Text", "text"),
      "-",
      cmd("arrange.show-all"),
    ];
  }
  const sel = editor.getSelectedElements();
  const el = editor.store.get(targetId);
  const items = [];
  if (el?.locked) items.push(cmd("arrange.lock", "Unlock", "unlock"), "-");
  items.push(cmd("edit.copy", "Copy", "copy"), cmd("edit.cut", "Cut"), cmd("edit.duplicate", null, "copy"), cmd("edit.delete", null, "trash"), "-");
  if (sel.length === 1 && (editor.registry.get(el?.type)?.editableText || el?.type === "connector")) items.push(cmd("edit.text", el.type === "connector" ? "Edit label" : "Edit text", "text"));
  if (sel.length > 1) items.push(cmd("arrange.group", null, "group"), cmd("connect.selected", null, "connector"));
  if (sel.some((x) => x.type === "group")) items.push(cmd("arrange.ungroup", null, "group"));
  if (el?.type === "frame") items.push(cmd("frame.fit-content"), { label: "Export frame…", icon: "export", run: () => editor.dispatch("app.export", { frameId: el.id }) }, cmd("app.present", "Present from here", "present"));
  if (el?.type === "path") items.push(cmd("path.toggle-curve"), cmd("path.toggle-closed"));
  items.push("-", cmd("arrange.front", null, "front"), cmd("arrange.back", null, "back"), cmd("arrange.lock", el?.locked ? "Unlock" : "Lock", el?.locked ? "unlock" : "lock"), cmd("arrange.hide", null, "eye-off"));
  items.push("-", cmd("edit.copy-style"), cmd("edit.paste-style"), cmd("edit.select-same-type"));
  if (editor.registry.get(el?.type)?.bindable) items.push("-", cmd("graph.highlight-downstream", null, "graph"), cmd("graph.highlight-upstream"));
  items.push("-", cmd("library.save-selection", "Save as component", "components"));
  return items.filter(Boolean);
}
