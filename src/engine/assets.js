export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 50_000_000;
export const MAX_IMAGE_SIDE = 16_384;

/** Sniffs the real image type from magic bytes; the declared MIME type of a file is not trusted. */
export function sniffImageType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  return null;
}

/** SHA-256 hex of bytes; asset ids are content hashes so identical images are stored once. */
export async function hashBytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/**
 * Validates and decodes an image file. GIFs decode to their first frame only.
 * @returns {Promise<{record: object, blob: Blob}>}
 */
export async function prepareImage(file) {
  if (file.size > MAX_IMAGE_BYTES) throw new Error(`Images are limited to ${MAX_IMAGE_BYTES / 1024 / 1024} MB; this one is ${(file.size / 1024 / 1024).toFixed(1)} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImageType(bytes);
  if (!mime) throw new Error("Only PNG, JPEG, WebP and GIF images can be imported.");
  const blob = new Blob([bytes], { type: mime });
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw new Error("The image could not be decoded.");
  });
  const { width, height } = bitmap;
  bitmap.close();
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS)
    throw new Error(`Image is ${width}×${height}; the limit is ${MAX_IMAGE_SIDE}px per side and ${MAX_IMAGE_PIXELS / 1e6} megapixels.`);
  const id = `a_${(await hashBytes(bytes)).slice(0, 40)}`;
  return {
    record: { id, mime, width, height, bytes: bytes.byteLength, name: (file.name || "image").slice(0, 120) },
    blob,
  };
}

/**
 * Decoded image cache for rendering. Bitmaps are loaded lazily from `source` (IndexedDB or memory)
 * and evicted least-recently-used beyond a byte budget.
 */
export class AssetCache {
  constructor(source, { budgetBytes = 256 * 1024 * 1024, onReady = () => {} } = {}) {
    this.source = source;
    this.budget = budgetBytes;
    this.onReady = onReady;
    this.entries = new Map();
    this.bytes = 0;
    this.disposed = false;
  }

  get(id) {
    let e = this.entries.get(id);
    if (!e) {
      e = { status: "loading", source: null, width: 0, height: 0, bytes: 0 };
      this.entries.set(id, e);
      this.#load(id, e);
    } else {
      this.entries.delete(id);
      this.entries.set(id, e);
    }
    return e;
  }

  async #load(id, e) {
    try {
      const blob = await this.source.get(id);
      if (!blob) {
        if (this.entries.get(id) === e) e.status = "missing";
        if (!this.disposed) this.onReady(id);
        return;
      }
      const bmp = await createImageBitmap(blob);
      if (this.disposed || this.entries.get(id) !== e) {
        bmp.close();
        return;
      }
      e.status = "ready";
      e.source = bmp;
      e.width = bmp.width;
      e.height = bmp.height;
      e.bytes = bmp.width * bmp.height * 4;
      this.bytes += e.bytes;
      this.#evict();
    } catch {
      if (this.entries.get(id) === e) e.status = "error";
    }
    if (!this.disposed) this.onReady(id);
  }

  #evict() {
    for (const [id, e] of this.entries) {
      if (this.bytes <= this.budget) break;
      if (e.status !== "ready") continue;
      e.source.close?.();
      this.bytes -= e.bytes;
      this.entries.delete(id);
    }
  }

  /** Resolves once the image has finished loading (ready or error). */
  async ready(id) {
    const e = this.get(id);
    if (e.status !== "loading") return e;
    await new Promise((resolve) => {
      const check = () => (e.status !== "loading" || this.disposed ? resolve() : setTimeout(check, 16));
      check();
    });
    return e;
  }

  forget(id) {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.status === "ready") {
      e.source.close?.();
      this.bytes -= e.bytes;
    }
    this.entries.delete(id);
  }

  dispose() {
    this.disposed = true;
    for (const e of this.entries.values()) if (e.status === "ready") e.source.close?.();
    this.entries.clear();
    this.bytes = 0;
  }
}

/** In-memory asset blob source for embeds and tests. Not durable. */
export class MemoryAssetSource {
  constructor() {
    this.blobs = new Map();
  }
  async get(id) {
    return this.blobs.get(id) ?? null;
  }
  async put(id, blob) {
    this.blobs.set(id, blob);
  }
}
