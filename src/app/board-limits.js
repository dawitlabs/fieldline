import { formatBytes } from "../ui/dom.js";

/** The server's limit for one stored board (server/board.ts DOCUMENT_LIMITS). */
export const MAX_STORED_BYTES = 4 * 1024 * 1024;
export const MAX_STORED_ELEMENTS = 20_000;

/**
 * Checks a board against the server's limit before it is uploaded, so the user gets a plain reason
 * instead of a failed request. `what` names the destination: "a hosted link", "a cloud board".
 * Returns the message, or null when the board fits.
 */
export function storedLimitProblem(snapshot, what) {
  if (snapshot.elements.length > MAX_STORED_ELEMENTS) return `This board has ${snapshot.elements.length.toLocaleString("en")} elements, more than the 20,000 ${what} can hold.`;
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).length;
  if (bytes > MAX_STORED_BYTES) return `This board is ${formatBytes(bytes)}, more than the 4 MB ${what} can hold.`;
  return null;
}
