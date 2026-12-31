import { MAX_IMAGE_BYTES, sniffImageType } from "../engine/assets.js";
import { isValidId } from "../engine/state/ids.js";
import { elementErrors, graphErrors, LIMITS, normalizeElement, SCHEMA_VERSION } from "../engine/state/schema.js";

export const FILE_EXTENSION = ".fieldline.json";
export const MAX_FILE_BYTES = 200 * 1024 * 1024;
const COLOR = /^#[0-9a-fA-F]{6}$/;

export class ImportError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = "ImportError";
    this.details = details;
  }
}

/**
 * Stepwise document migrations: MIGRATIONS[n] upgrades a board object from version n to n + 1.
 * Each returns a new object and must be covered by a fixture test (tests/fixtures/migrations).
 */
export const MIGRATIONS = {};

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBytes(url) {
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(url);
  if (!m) return null;
  const bin = atob(m[2].replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Serializes one board. With includeAssets, referenced image bytes are embedded as data URLs so the
 * file is a complete, portable backup.
 * @param {{meta, elements, assets}} doc
 * @param {(id: string) => Promise<Blob|null>} [getBlob]
 */
export async function serializeBoard(doc, { includeAssets = true, getBlob = null } = {}) {
  const assetData = {};
  if (includeAssets && getBlob) {
    for (const a of doc.assets) {
      const used = doc.elements.some((el) => el.type === "image" && el.data.assetId === a.id);
      if (!used) continue;
      const blob = await getBlob(a.id);
      if (blob) assetData[a.id] = await blobToDataUrl(blob);
    }
  }
  const usedIds = new Set(doc.elements.filter((e) => e.type === "image").map((e) => e.data.assetId));
  return JSON.stringify(
    {
      format: "fieldline",
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      board: { meta: doc.meta, elements: doc.elements, assets: doc.assets.filter((a) => usedIds.has(a.id)) },
      assetData,
    },
    null,
    1,
  );
}

function sanitizeMeta(raw) {
  const m = raw && typeof raw === "object" ? raw : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    id: isValidId(m.id) ? m.id : null,
    title: typeof m.title === "string" ? m.title.slice(0, 200) : "Imported board",
    background: typeof m.background === "string" && COLOR.test(m.background) ? m.background : "#ffffff",
    createdAt: Number.isFinite(m.createdAt) ? m.createdAt : Date.now(),
    updatedAt: Number.isFinite(m.updatedAt) ? m.updatedAt : Date.now(),
  };
}

function sanitizeAssetRecord(a) {
  if (!a || typeof a !== "object" || typeof a.id !== "string" || !/^a_[0-9a-f]{8,64}$/.test(a.id)) return null;
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(a.mime)) return null;
  const n = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? v : 0);
  return { id: a.id, mime: a.mime, width: n(a.width, 1e6), height: n(a.height, 1e6), bytes: n(a.bytes, MAX_IMAGE_BYTES), name: typeof a.name === "string" ? a.name.slice(0, 120) : "image" };
}

/**
 * Validates an untrusted board object into a canonical document. All-or-nothing: any element that
 * cannot be made valid aborts the import with the reasons. Unregistered element types become inert
 * "unknown" placeholders that keep their original type and data.
 * @returns {{doc: {meta, elements, assets}, warnings: string[]}}
 */
export function validateBoard(board, registry, { version = SCHEMA_VERSION } = {}) {
  let b = board;
  if (!Number.isInteger(version) || version < 1) throw new ImportError("The file has no valid format version");
  if (version > SCHEMA_VERSION) throw new ImportError(`This file was made by a newer Fieldline (format ${version}). This version reads up to format ${SCHEMA_VERSION}; nothing was changed.`);
  for (let v = version; v < SCHEMA_VERSION; v++) {
    if (!MIGRATIONS[v]) throw new ImportError(`No migration from format ${v}`);
    b = MIGRATIONS[v](b);
  }
  if (!b || typeof b !== "object" || !Array.isArray(b.elements)) throw new ImportError("The file does not contain a board");
  if (b.elements.length > LIMITS.elements) throw new ImportError(`The board has ${b.elements.length} elements; the limit is ${LIMITS.elements}`);
  const warnings = [];
  const elements = [];
  const errors = [];
  const ids = new Set();
  let unknownCount = 0;
  for (let i = 0; i < b.elements.length; i++) {
    const raw = b.elements[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push(`element ${i}: not an object`);
      continue;
    }
    let source = raw;
    if (!registry.has(raw.type)) {
      unknownCount++;
      let payload = "";
      try {
        payload = JSON.stringify(raw.data ?? {});
      } catch {
        payload = "";
      }
      source = { ...raw, type: "unknown", data: { originalType: String(raw.type ?? "").slice(0, 80), payload: payload.length <= LIMITS.extensionBytes ? payload : "" } };
    }
    const el = normalizeElement(source, registry);
    const e = elementErrors(el, registry);
    if (ids.has(el.id)) e.push("duplicate id");
    if (e.length) {
      errors.push(`element ${i} (${String(raw.type).slice(0, 30)}): ${e[0]}`);
      if (errors.length > 20) break;
      continue;
    }
    ids.add(el.id);
    elements.push(el);
  }
  if (errors.length) throw new ImportError(`The board contains ${errors.length} invalid element${errors.length === 1 ? "" : "s"}. Nothing was imported.`, errors);
  const map = new Map(elements.map((e) => [e.id, e]));
  const g = graphErrors(map, registry);
  if (g.length) throw new ImportError("The board's structure is inconsistent (missing parents, cycles or broken connections). Nothing was imported.", g.slice(0, 20));
  if (unknownCount) warnings.push(`${unknownCount} element${unknownCount === 1 ? " uses a type" : "s use types"} this version does not know. They are kept as placeholders and saved unchanged.`);
  const assets = (Array.isArray(b.assets) ? b.assets : []).map(sanitizeAssetRecord).filter(Boolean);
  const assetIds = new Set(assets.map((a) => a.id));
  const missing = elements.filter((e) => e.type === "image" && !assetIds.has(e.data.assetId)).length;
  if (missing) warnings.push(`${missing} image${missing === 1 ? " has" : "s have"} no image data and will show as missing.`);
  return { doc: { meta: sanitizeMeta(b.meta), elements, assets }, warnings };
}

/** Decodes embedded asset data, verifying type by magic bytes and size. Invalid entries are dropped with a warning. */
export function decodeAssetData(assetData, assets, warnings) {
  const blobs = new Map();
  if (!assetData || typeof assetData !== "object") return blobs;
  const byId = new Map(assets.map((a) => [a.id, a]));
  for (const [id, url] of Object.entries(assetData)) {
    const rec = byId.get(id);
    if (!rec || typeof url !== "string" || url.length > MAX_IMAGE_BYTES * 1.4) continue;
    const bytes = dataUrlToBytes(url);
    const type = bytes && sniffImageType(bytes);
    if (!type || bytes.byteLength > MAX_IMAGE_BYTES) {
      warnings.push(`Image ${rec.name} was not valid image data and was skipped.`);
      continue;
    }
    blobs.set(id, new Blob([bytes], { type }));
  }
  return blobs;
}

/**
 * Parses a native Fieldline file (single board). Throws ImportError with a user-facing message.
 * @returns {{doc, blobs: Map<string, Blob>, warnings: string[]}}
 */
export function parseBoardFile(text, registry) {
  if (typeof text !== "string") throw new ImportError("The file could not be read");
  if (text.length > MAX_FILE_BYTES) throw new ImportError(`The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ImportError("The file is not valid JSON, so it is not a Fieldline board");
  }
  if (!raw || typeof raw !== "object") throw new ImportError("The file is not a Fieldline board");
  if (raw.format === "fieldline-backup") throw new ImportError("This is a multi-board backup. Use Restore backup in the board library.");
  if (raw.format === "fieldline-library") throw new ImportError("This is a component library file. Import it from the components panel.");
  if (raw.format !== "fieldline") throw new ImportError("The file is not a Fieldline board");
  const { doc, warnings } = validateBoard(raw.board, registry, { version: raw.version });
  const blobs = decodeAssetData(raw.assetData, doc.assets, warnings);
  return { doc, blobs, warnings };
}

/** Multi-board backup with embedded assets and optional library. */
export async function serializeBackup(boards, getBlob, library = []) {
  const assetData = {};
  const want = new Set();
  for (const b of boards) for (const el of b.elements) if (el.type === "image") want.add(el.data.assetId);
  for (const item of library) for (const el of item.elements) if (el.type === "image") want.add(el.data.assetId);
  for (const id of want) {
    const blob = await getBlob(id);
    if (blob) assetData[id] = await blobToDataUrl(blob);
  }
  return JSON.stringify({ format: "fieldline-backup", version: SCHEMA_VERSION, exportedAt: new Date().toISOString(), boards, library, assetData });
}

export function parseBackupFile(text, registry) {
  if (typeof text !== "string" || text.length > MAX_FILE_BYTES) throw new ImportError("The backup is too large or unreadable");
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ImportError("The file is not valid JSON");
  }
  if (raw?.format !== "fieldline-backup" || !Array.isArray(raw.boards)) throw new ImportError("The file is not a Fieldline backup");
  const warnings = [];
  const boards = raw.boards.map((b, i) => {
    try {
      const r = validateBoard(b, registry, { version: raw.version });
      warnings.push(...r.warnings.map((w) => `${r.doc.meta.title}: ${w}`));
      return r.doc;
    } catch (error) {
      throw new ImportError(`Board ${i + 1} in the backup is invalid: ${error.message}`, error.details ?? []);
    }
  });
  const allAssets = boards.flatMap((b) => b.assets);
  const blobs = decodeAssetData(raw.assetData, allAssets, warnings);
  return { boards, blobs, warnings, library: Array.isArray(raw.library) ? raw.library : [] };
}

/** File name safe on all major file systems. */
export function safeFileName(title, extension) {
  const base = String(title || "board")
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "board";
  return `${base}${extension}`;
}
