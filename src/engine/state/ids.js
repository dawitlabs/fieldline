const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * 16 random base-36 characters (about 82 bits). Collisions are still checked by the store,
 * which re-rolls on conflict, so this does not need to be a full UUID.
 */
export function createId(prefix = "") {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let out = prefix;
  for (const b of bytes) out += ALPHABET[b % 36];
  return out;
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidId = (id) => typeof id === "string" && ID_PATTERN.test(id);
