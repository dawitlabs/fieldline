/**
 * Scrubs text that came from a visitor's browser before it is stored. Over-redaction is fine; a
 * leaked share link, session token, recovery code, email address or home folder is not.
 */

const URL_PATTERN = /\b(?:https?|file|blob:https?|chrome-extension|moz-extension|safari-web-extension|webpack):\/\/[^\s"'()<>]+/gi;
const TRAILING_POSITION = /(?::\d+){1,2}$/;
const RELATIVE_QUERY = /(\/[^\s?#"'()<>]*)\?[^\s#"'()<>]*/g;
const HASH_ROUTE = /#\/([a-z]+)\/[^\s"'()<>]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const RECOVERY_CODE = /\b[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}\b/gi;
// Random tokens (share and session tokens are 43 base64url characters) mix letters and digits;
// requiring both keeps ordinary long identifiers such as ResizeObserverLoopErrors readable.
const TOKEN = /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}/g;
const UNIX_PATH = /(?:~|\/(?:home|Users|root|private|var|tmp|mnt|opt|srv|Volumes|media|run))\/[^\s"'():]+/g;
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s"'():]+/g;

function scrubUrl(match: string): string {
  const position = TRAILING_POSITION.exec(match)?.[0] ?? "";
  const bare = match.slice(0, match.length - position.length);
  if (/^file:/i.test(bare)) return `[path]${position}`;
  if (/^(?:chrome|moz|safari-web)-extension:/i.test(bare)) return `[extension]${position}`;
  const blob = /^blob:/i.test(bare);
  try {
    const url = new URL(blob ? bare.slice(5) : bare);
    return `${blob ? "blob:" : ""}${url.origin}${url.pathname}${position}`;
  } catch {
    return `[url]${position}`;
  }
}

export function redact(text: string): string {
  return text
    .replace(URL_PATTERN, scrubUrl)
    .replace(RELATIVE_QUERY, "$1")
    .replace(HASH_ROUTE, "#/$1/[id]")
    .replace(EMAIL, "[email]")
    .replace(RECOVERY_CODE, "[code]")
    .replace(TOKEN, "[token]")
    .replace(UNIX_PATH, "[path]")
    .replace(WINDOWS_PATH, "[path]");
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
