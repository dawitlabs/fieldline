import { createEditor } from "../engine/index.js";

/**
 * Real previews of templates, drawn by the engine's own SVG exporter from the template document,
 * so they always match what the template creates, follow the current theme and work offline.
 * Built on first request into a hidden read-only editor and cached as object URLs per theme.
 */
const cache = new Map();

export function templatePreview(app, template) {
  const key = `${template.id}:${app.effectiveTheme()}`;
  if (!cache.has(key)) cache.set(key, render(app, template));
  return cache.get(key);
}

async function render(app, template) {
  const doc = template.build(app);
  if (!doc.elements.length) return null;
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:640px;height:400px;overflow:hidden;visibility:hidden";
  document.body.append(host);
  const editor = createEditor(host, { document: doc, readOnly: true, label: "Template preview" });
  try {
    const svg = await editor.export("svg", { padding: 24, background: true });
    return URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  } catch {
    return null;
  } finally {
    editor.dispose();
    host.remove();
  }
}

/** Fills `thumb` with the template's preview, keeping `fallback` (an icon) if none can be drawn. */
export async function showTemplatePreview(app, template, thumb) {
  const url = await templatePreview(app, template);
  if (!url || !thumb.isConnected) return;
  const img = document.createElement("img");
  img.alt = "";
  img.src = url;
  img.decoding = "async";
  thumb.replaceChildren(img);
}
