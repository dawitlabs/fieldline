// Runs before first paint on every website page, so nothing shifts once the page shows.
const scheme = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => (document.documentElement.dataset.theme = scheme.matches ? "dark" : "light");
applyTheme();
scheme.addEventListener("change", applyTheme);

// The editor used to live at the site root, so old links and bookmarks look like /#/b/<id>.
if (/^#\/./.test(location.hash)) location.replace(`/app${location.hash}`);

// Someone who already has boards on this device sees "Continue to your boards" first. The check
// reads this browser's own editor preferences and sends nothing anywhere.
try {
  const prefs = JSON.parse(localStorage.getItem("fieldline:prefs") ?? "null");
  if (typeof prefs?.lastBoardId === "string" && prefs.lastBoardId) document.documentElement.dataset.returning = "";
} catch {
  // Storage blocked or unreadable: show the first-visit actions.
}
