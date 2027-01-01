export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Parses a binding like "Mod+Shift+Z" or "Alt+ArrowUp". Mod is Cmd on macOS, Ctrl elsewhere.
 * Single printable keys match KeyboardEvent.key case-insensitively; named keys match exactly.
 */
export function parseBinding(binding) {
  const parts = binding.split("+");
  const key = parts.pop();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return { key: key.length === 1 ? key.toLowerCase() : key, mod: mods.has("mod"), shift: mods.has("shift"), alt: mods.has("alt"), ctrl: mods.has("ctrl") };
}

export function matchesBinding(event, binding, mac = isMac()) {
  const b = typeof binding === "string" ? parseBinding(binding) : binding;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  // Non-Latin layouts and macOS Option produce other characters; fall back to the physical key.
  const latin = /^[a-z0-9]$/.test(key);
  const codeKey = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : /^Digit\d$/.test(event.code) ? event.code.slice(5) : null;
  if (!(key === b.key || (!latin && codeKey !== null && codeKey === b.key))) return false;
  if ((mac ? event.metaKey : event.ctrlKey) !== b.mod) return false;
  if (event.altKey !== b.alt) return false;
  if (mac && event.ctrlKey && !b.ctrl) return false;
  if (!mac && event.metaKey) return false;
  // For symbols such as "?" or "+", Shift is part of producing the character, so it is not compared.
  const shiftMatters = /^[a-z0-9]$/.test(b.key) || b.key.length > 1;
  if (shiftMatters && event.shiftKey !== b.shift) return false;
  return true;
}

export function formatBinding(binding, mac = isMac()) {
  const b = parseBinding(binding);
  const parts = [];
  if (b.ctrl) parts.push(mac ? "⌃" : "Ctrl");
  if (b.mod) parts.push(mac ? "⌘" : "Ctrl");
  if (b.alt) parts.push(mac ? "⌥" : "Alt");
  if (b.shift) parts.push(mac ? "⇧" : "Shift");
  const names = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Escape: "Esc", Delete: "Del", Backspace: "⌫", " ": "Space", Enter: "Enter" };
  parts.push(names[b.key] ?? (b.key.length === 1 ? b.key.toUpperCase() : b.key));
  return mac ? parts.join("") : parts.join("+");
}

/** True when keyboard focus is in a native text entry, where editor shortcuts must not fire. */
export function isTypingTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(target.type);
  }
  return false;
}
