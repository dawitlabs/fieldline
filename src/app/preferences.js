const KEY = "fieldline:prefs";

export const DEFAULT_APP_PREFS = Object.freeze({
  theme: "system",
  grid: "dots",
  gridSize: 20,
  snapToGrid: false,
  snapToObjects: true,
  wheelZooms: false,
  keepToolActive: false,
  reducedMotion: false,
  connectorRoute: "orthogonal",
  showMinimap: true,
  showInspector: true,
  defaultStyle: {},
  lastBoardId: null,
  cameras: {},
  librarySort: "updated",
  libraryLayout: "grid",
  recentCommands: [],
  bookmarks: {},
  seenWelcome: false,
  inspectorSections: {},
  account: null,
  lastSeenVersion: null,
});

/**
 * Device-local preferences in localStorage (small, non-sensitive). They never travel with a board
 * and never override board content. Unknown or malformed values fall back to defaults.
 */
export function loadPreferences() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return { ...DEFAULT_APP_PREFS };
    const out = { ...DEFAULT_APP_PREFS };
    for (const key of Object.keys(DEFAULT_APP_PREFS)) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      const v = raw[key];
      const d = DEFAULT_APP_PREFS[key];
      if (d === null || typeof v === typeof d) out[key] = v;
    }
    if (!["system", "light", "dark"].includes(out.theme)) out.theme = "system";
    if (!["dots", "lines", "none"].includes(out.grid)) out.grid = "dots";
    if (!["orthogonal", "straight", "curved"].includes(out.connectorRoute)) out.connectorRoute = "orthogonal";
    if (!(out.gridSize >= 4 && out.gridSize <= 200)) out.gridSize = 20;
    if (typeof out.lastSeenVersion !== "string") out.lastSeenVersion = null;
    if (typeof out.account !== "string" || !/^[a-z0-9_-]{3,32}$/.test(out.account)) out.account = null;
    return out;
  } catch {
    return { ...DEFAULT_APP_PREFS };
  }
}

export function savePreferences(prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or disabled: preferences fall back to defaults next time; nothing else depends on them.
  }
}
