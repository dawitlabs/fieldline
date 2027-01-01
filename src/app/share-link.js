import { SCHEMA_VERSION } from "../engine/state/schema.js";
import { ImportError, parseBoardFile } from "../formats/native.js";

/**
 * View-only links that carry the board itself after "#/v/": the native file format without image
 * data, deflate-raw compressed and base64url encoded. Browsers never send the fragment to a server.
 */
export const MAX_LINK_CHARS = 100 * 1024;
// A crafted link could inflate enormously; stop reading well before that hurts the page.
const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;

/** Images cannot travel in a link, so each becomes a same-size placeholder that keeps its connectors. */
export function withoutImages(doc) {
  let removed = 0;
  const elements = doc.elements.map((el) => {
    if (el.type !== "image") return el;
    removed++;
    return { ...el, type: "rect", data: {}, text: el.text || "Image not included", style: { ...el.style, fill: "transparent", strokeStyle: "dashed", strokeWidth: el.style?.strokeWidth || 2 } };
  });
  return { doc: { meta: doc.meta, elements, assets: [] }, removed };
}

const toBase64Url = (bytes) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text) => {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

async function readAll(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new ImportError("This link expands to more data than a shared board may contain");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** @returns {Promise<{data: string, removedImages: number}>} */
export async function encodeBoard(doc) {
  const { doc: clean, removed } = withoutImages(doc);
  const json = JSON.stringify({ format: "fieldline", version: SCHEMA_VERSION, board: clean });
  const bytes = await readAll(new Blob([json]).stream().pipeThrough(new CompressionStream("deflate-raw")), Infinity);
  return { data: toBase64Url(bytes), removedImages: removed };
}

/**
 * Decodes and fully validates link data from an untrusted source. Throws ImportError.
 * @returns {{doc, warnings: string[]}}
 */
export async function decodeBoard(data, registry) {
  if (typeof data !== "string" || !data || !/^[A-Za-z0-9_-]+$/.test(data)) throw new ImportError("This link is incomplete or damaged");
  if (data.length > MAX_LINK_CHARS) throw new ImportError("This link is longer than Fieldline creates");
  let bytes;
  try {
    bytes = fromBase64Url(data);
  } catch {
    throw new ImportError("This link is incomplete or damaged");
  }
  let text;
  try {
    const expanded = await readAll(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")), MAX_EXPANDED_BYTES);
    text = new TextDecoder("utf-8", { fatal: true }).decode(expanded);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("This link is incomplete or damaged");
  }
  const { doc, warnings } = parseBoardFile(text, registry);
  return { doc: { ...doc, assets: [] }, warnings };
}
