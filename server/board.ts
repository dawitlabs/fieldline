import { registerBuiltins } from "../src/engine/entities/builtins.js";
import { Registry } from "../src/engine/entities/registry.js";
import { ImportError, validateBoard } from "../src/formats/native.js";
import { ApiError } from "./http.ts";

/** Matches the realtime room's MAX_DOCUMENT_BYTES and MAX_ELEMENTS, so a write-back always fits. */
export const DOCUMENT_LIMITS = { bytes: 4 * 1024 * 1024, elements: 20_000 } as const;

const registry = registerBuiltins(new Registry());

export type ValidDocument = { document: StoredDocument; bytes: number; elementCount: number; title: string };
export type StoredDocument = { meta: Record<string, unknown>; elements: unknown[]; assets: unknown[] };

const invalid = (message: string): ApiError => new ApiError(422, "invalid_document", message);
const tooLarge = (): ApiError =>
  new ApiError(413, "document_too_large", `Boards can be stored up to ${DOCUMENT_LIMITS.bytes / 1024 / 1024} MB and ${DOCUMENT_LIMITS.elements.toLocaleString("en")} elements.`);

// Postgres jsonb cannot store U+0000, and it is never meaningful board text.
const withoutNul = (_key: string, value: unknown): unknown => (typeof value === "string" ? value.replaceAll("\u0000", "") : value);

/**
 * Validates an untrusted board snapshot with the editor's own import rules. Only the canonical
 * {meta, elements, assets} survives: image bytes, unknown keys and anything the schema drops are gone.
 */
export function validateDocument(input: unknown): ValidDocument {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid("document must be a board snapshot object.");
  const raw = input as { elements?: unknown }; // Narrowed above: a non-null, non-array object.
  if (Array.isArray(raw.elements) && raw.elements.length > DOCUMENT_LIMITS.elements) throw tooLarge();
  let doc: { meta: { title: string } & Record<string, unknown>; elements: unknown[]; assets: unknown[] };
  try {
    doc = validateBoard(input, registry).doc;
  } catch (error) {
    if (error instanceof ImportError) throw invalid(error.message);
    throw invalid("The board could not be read.");
  }
  const canonical = JSON.stringify({ meta: doc.meta, elements: doc.elements, assets: doc.assets }, withoutNul);
  const bytes = Buffer.byteLength(canonical, "utf8");
  if (bytes > DOCUMENT_LIMITS.bytes) throw tooLarge();
  const document: StoredDocument = JSON.parse(canonical);
  return { document, bytes, elementCount: doc.elements.length, title: doc.meta.title };
}
