import { registerBuiltins } from "../engine/entities/builtins.js";
import { Registry } from "../engine/entities/registry.js";
import { createDocumentMeta } from "../engine/state/store.js";
import { FILE_EXTENSION, parseBackupFile, safeFileName, serializeBoard } from "../formats/native.js";
import { BoardRepository } from "../storage/repository.js";
import { download, formatBytes, formatRelativeTime, h, icon, iconButton, installTooltips, pickFiles } from "./dom.js";
import { openTemplates } from "./dialogs.js";
import { confirmDialog, promptDialog, showMenu, toast } from "./overlays.js";

/**
 * Board library: every board on this device with real thumbnails and timestamps, search, sort,
 * trash with restore, and whole-library backup and restore.
 */
export function renderLibrary(app, root) {
  const repo = app.repo;
  let tab = "boards";
  let query = "";
  let sort = app.prefs.librarySort;
  const urls = new Set();
  const grid = h("div", { class: "board-grid", role: "list" });
  const status = h("p", { class: "small muted", "aria-live": "polite" });
  const search = h("input", { class: "input", type: "search", placeholder: "Search boards and their text", "aria-label": "Search boards", oninput: () => {
    query = search.value.trim().toLowerCase();
    render();
  } });
  const sortSel = h(
    "select",
    { class: "select", "aria-label": "Sort boards", style: { width: "auto", height: "var(--control)" }, onchange: () => {
      sort = sortSel.value;
      app.setPref("librarySort", sort);
      render();
    } },
    h("option", { value: "updated", selected: sort === "updated" }, "Last edited"),
    h("option", { value: "created", selected: sort === "created" }, "Date created"),
    h("option", { value: "title", selected: sort === "title" }, "Title"),
  );
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Board lists" });
  for (const [id, label] of [["boards", "Boards"], ["trash", "Trash"], ...(app.prefs.account ? [["cloud", "Cloud"]] : [])]) {
    tabs.append(h("button", { type: "button", role: "tab", "aria-selected": String(tab === id), "data-tab": id, onclick: () => {
      tab = id;
      for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === id));
      render();
    } }, label));
  }
  const storageNote = h("p", { class: "storage-note" });
  const view = h(
    "main",
    { class: "library-view" },
    h(
      "div",
      { class: "library-inner" },
      h(
        "div",
        { class: "library-top" },
        h("h1", {}, icon("mark", "icon-l"), "Fieldline", h("span", { class: "beta-tag" }, "Beta")),
        h(
          "div",
          { class: "library-tools" },
          h("label", { class: "search" }, icon("search", "icon-s"), search),
          sortSel,
          h("button", { class: "btn btn-outline", type: "button", onclick: () => openTemplates(app) }, icon("layout", "icon-s"), "Templates"),
          h("button", { class: "btn btn-primary", type: "button", onclick: () => app.createBoard() }, icon("plus", "icon-s"), "New board"),
          iconButton("more", "More library actions", { onclick: (e) => moreMenu(e.currentTarget) }),
          h("a", { class: "btn btn-outline", href: app.prefs.account ? "#/account" : "#/signin", "aria-label": app.prefs.account ? `Account: ${app.prefs.account}` : undefined }, icon("user", "icon-s"), app.prefs.account ?? "Sign in"),
        ),
      ),
      tabs,
      status,
      grid,
      storageNote,
    ),
  );
  installTooltips(view);
  import("./touch-taps.js").then((m) => m.installTouchTaps()).catch(() => {});
  root.append(view);
  if (app.prefs.account) import("./cloud-inbox.js").then((m) => m.showUnreadBadge(app, view.querySelector('.library-tools a[href="#/account"]')));

  function moreMenu(anchor) {
    showMenu(
      [
        { label: "Import board file…", icon: "import", run: () => app.importBoardFromPicker() },
        { label: "Download backup of all boards", icon: "export", run: async () => (await import("../app/app-actions.js")).backupAllBoards(app) },
        { label: "Restore from backup…", icon: "history", run: () => restoreBackup() },
        "-",
        { label: "Theme: " + ({ system: "System", light: "Light", dark: "Dark" }[app.prefs.theme]), icon: app.effectiveTheme() === "dark" ? "moon" : "sun", run: () => {
          const next = { system: "light", light: "dark", dark: "system" }[app.prefs.theme];
          app.setPref("theme", next);
          toast(`Theme: ${next}`);
        } },
        { label: "Clean up unused images", icon: "trash", run: async () => {
          const n = await repo.collectAssets();
          toast(n ? `Removed ${n} image${n === 1 ? "" : "s"} no board uses.` : "No unused images found.");
        } },
      ],
      { anchor, label: "Library actions" },
    );
  }

  async function render() {
    // Revoke the previous thumbnails only once their cards have left the page: a lazy <img> still
    // on screen during the awaits below would otherwise load a revoked URL (net::ERR_FILE_NOT_FOUND).
    const stale = [...urls];
    urls.clear();
    const revoke = () => stale.forEach((u) => URL.revokeObjectURL(u));
    if (tab === "cloud") return (await import("./cloud-library.js")).renderCloudTab(app, { grid, status, query }).finally(revoke);
    let boards;
    try {
      boards = await repo.listBoards({ includeDeleted: true });
    } catch (error) {
      grid.replaceChildren(h("div", { class: "empty" }, h("strong", {}, "Could not read your boards"), h("span", {}, error.message)));
      revoke();
      return;
    }
    const inTrash = (b) => Boolean(b.deletedAt);
    let list = boards.filter((b) => (tab === "trash" ? inTrash(b) : !inTrash(b)));
    if (query) list = list.filter((b) => b.title.toLowerCase().includes(query) || (b.searchText ?? "").includes(query));
    list.sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title) : sort === "created" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt));
    grid.replaceChildren();
    revoke();
    const trashCount = boards.filter(inTrash).length;
    tabs.children[1].textContent = trashCount ? `Trash (${trashCount})` : "Trash";
    if (tab === "boards" && !query) {
      grid.append(h("button", { class: "board-card board-new", type: "button", role: "listitem", onclick: () => app.createBoard() }, icon("plus", "icon-l"), "New board"));
    }
    if (!list.length) {
      status.textContent = query ? "No boards match that search." : tab === "trash" ? "The trash is empty." : "";
      if (tab === "trash" && !query) grid.append(h("div", { class: "empty", style: { gridColumn: "1 / -1" } }, h("strong", {}, "Nothing in the trash"), h("span", {}, "Boards you move to the trash stay here until you delete them for good.")));
    } else status.textContent = query ? `${list.length} board${list.length === 1 ? "" : "s"} found` : "";
    for (const b of list) grid.append(card(b));
    const est = await BoardRepository.estimate();
    storageNote.replaceChildren(icon("warning", "icon-s"), h("span", {}, `Boards are stored in this browser only${est ? ` (${formatBytes(est.usage)} used)` : ""}. Clearing site data removes them. Download a backup from the menu to keep a copy.`));
  }

  function card(b) {
    let thumb = h("div", { class: "board-thumb" }, icon("mark"));
    if (b.thumbnail instanceof Blob) {
      const url = URL.createObjectURL(b.thumbnail);
      urls.add(url);
      thumb = h("div", { class: "board-thumb" }, h("img", { src: url, alt: "", loading: "lazy" }));
    }
    const trash = Boolean(b.deletedAt);
    const meta = trash ? `Deleted ${formatRelativeTime(b.deletedAt)}` : `Edited ${formatRelativeTime(b.updatedAt)} · ${b.elementCount} element${b.elementCount === 1 ? "" : "s"}`;
    return h(
      "article",
      { class: "board-card", role: "listitem" },
      h(
        "button",
        { class: "board-open", type: "button", "aria-label": `${trash ? "Restore" : "Open"} ${b.title}`, onclick: () => (trash ? restore(b) : (location.hash = `#/b/${encodeURIComponent(b.id)}`)) },
        thumb,
        h("div", { class: "board-meta" }, h("strong", {}, b.title), h("span", {}, meta)),
      ),
      iconButton("more", `Actions for ${b.title}`, { cls: "board-more btn-s", onclick: (e) => boardMenu(b, e.currentTarget) }),
    );
  }

  async function restore(b) {
    await repo.restoreBoard(b.id);
    app.tabs.post({ type: "boards-changed" });
    toast(`Restored "${b.title}".`);
    render();
  }

  function boardMenu(b, anchor) {
    if (b.deletedAt) {
      showMenu(
        [
          { label: "Restore", icon: "history", run: () => restore(b) },
          { label: "Delete forever…", icon: "trash", danger: true, run: async () => {
            if (!(await confirmDialog({ title: "Delete forever?", message: `"${b.title}" and its version history will be permanently removed from this device. This cannot be undone.`, confirm: "Delete forever", danger: true }))) return;
            await repo.deleteBoard(b.id);
            app.tabs.post({ type: "boards-changed" });
            render();
          } },
        ],
        { anchor, label: "Board actions" },
      );
      return;
    }
    showMenu(
      [
        { label: "Open", icon: "chevron", run: () => (location.hash = `#/b/${encodeURIComponent(b.id)}`) },
        { label: "Rename…", run: async () => {
          const title = await promptDialog({ title: "Rename board", label: "Title", value: b.title });
          if (!title) return;
          try {
            await repo.renameBoard(b.id, title);
            app.tabs.post({ type: "boards-changed" });
            render();
          } catch (error) {
            toast(`Could not rename: ${error.message}`, { tone: "danger" });
          }
        } },
        { label: "Duplicate", icon: "copy", run: async () => {
          const loaded = await repo.loadBoard(b.id);
          if (!loaded) return;
          const meta = createDocumentMeta({ title: `${b.title} (copy)`, background: loaded.doc.meta.background });
          await repo.createBoard({ meta, elements: loaded.doc.elements, assets: loaded.doc.assets });
          const thumbBlob = b.thumbnail;
          if (thumbBlob) await repo.setThumbnail(meta.id, thumbBlob);
          app.tabs.post({ type: "boards-changed" });
          render();
        } },
        { label: "Download board file", icon: "export", run: async () => {
          const loaded = await repo.loadBoard(b.id);
          if (!loaded) return;
          const text = await serializeBoard({ meta: loaded.doc.meta, elements: loaded.doc.elements, assets: loaded.doc.assets }, { getBlob: (id) => repo.getAssetBlob(id) });
          download(new Blob([text], { type: "application/json" }), safeFileName(b.title, FILE_EXTENSION));
        } },
        app.prefs.account ? { label: "Save to cloud", icon: "share", run: async () => (await import("./cloud-library.js")).uploadLocalBoard(app, b.id) } : null,
        "-",
        { label: "Move to trash", icon: "trash", danger: true, run: async () => {
          await repo.trashBoard(b.id);
          app.tabs.post({ type: "boards-changed" });
          render();
          toast(`Moved "${b.title}" to the trash.`, { action: { label: "Undo", run: () => restore(b) } });
        } },
      ],
      { anchor, label: "Board actions" },
    );
  }

  async function restoreBackup() {
    const files = await pickFiles({ accept: ".json,application/json" });
    if (!files[0]) return;
    let parsed;
    try {
      parsed = parseBackupFile(await files[0].text(), registerBuiltins(new Registry()));
    } catch (error) {
      toast(`${error.message}${error.details?.length ? ` First problem: ${error.details[0]}` : ""}`, { tone: "danger" });
      return;
    }
    if (!(await confirmDialog({ title: "Restore backup?", message: `${parsed.boards.length} board${parsed.boards.length === 1 ? "" : "s"} will be added. Existing boards are kept; restored boards get new copies if they already exist.`, confirm: "Restore" }))) return;
    for (const [id, blob] of parsed.blobs) {
      const rec = parsed.boards.flatMap((b) => b.assets).find((a) => a.id === id);
      if (rec) await repo.putAsset(rec, blob);
    }
    let n = 0;
    for (const doc of parsed.boards) {
      const exists = doc.meta.id && (await repo.getBoard(doc.meta.id));
      const meta = exists || !doc.meta.id ? createDocumentMeta({ title: doc.meta.title, background: doc.meta.background }) : { ...createDocumentMeta(), ...doc.meta };
      await repo.createBoard({ ...doc, meta });
      n++;
    }
    for (const w of parsed.warnings.slice(0, 3)) toast(w);
    toast(`Restored ${n} board${n === 1 ? "" : "s"}.`);
    app.tabs.post({ type: "boards-changed" });
    render();
  }

  render();
}
