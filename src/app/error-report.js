import { beacon, currentPage, shouldStayQuiet } from "./count.js";

/**
 * Sends uncaught errors and unhandled rejections to /api/errors, at most five per page load, with
 * the same privacy rules as counts. The server redacts again; this side drops query strings and
 * hash routes from URLs so share links never leave the page. Returns a function that stops it.
 */

const ERRORS_ENDPOINT = "/api/errors";
const MAX_REPORTS_PER_PAGE = 5;
const MAX_MESSAGE = 1000;
const MAX_STACK = 8000;

const withoutQuery = (url) => (typeof url === "string" ? url.split(/[?#]/)[0] : "");
const clip = (text, max) => (typeof text === "string" ? text.slice(0, max) : "");

function describeReason(reason) {
  if (reason instanceof Error) return { message: `${reason.name}: ${reason.message}`, stack: reason.stack };
  if (typeof reason === "string") return { message: reason, stack: "" };
  // Other values may hold board content; only their kind is reported.
  return { message: `Unhandled rejection: ${Object.prototype.toString.call(reason)}`, stack: "" };
}

export function startErrorReporting({ release = "unknown" } = {}) {
  if (shouldStayQuiet()) return () => {};
  let sent = 0;

  const report = ({ message, stack, source = "", line = null, column = null }) => {
    if (sent >= MAX_REPORTS_PER_PAGE || !message) return;
    sent++;
    beacon(ERRORS_ENDPOINT, {
      message: clip(message, MAX_MESSAGE),
      stack: clip(stack, MAX_STACK),
      source: withoutQuery(source),
      line: Number.isInteger(line) ? line : null,
      column: Number.isInteger(column) ? column : null,
      page: currentPage(),
      release,
    });
  };

  const handleError = (event) => {
    try {
      // "Script error." carries nothing: the browser hides cross-origin details.
      if (!(event instanceof ErrorEvent) || !event.message || event.message === "Script error.") return;
      report({ message: event.message, stack: event.error?.stack, source: event.filename, line: event.lineno, column: event.colno });
    } catch {
      // The reporter must never become the next error.
    }
  };

  const handleRejection = (event) => {
    try {
      report(describeReason(event.reason));
    } catch {
      // Same reason: the reporter must never throw.
    }
  };

  addEventListener("error", handleError);
  addEventListener("unhandledrejection", handleRejection);
  return () => {
    removeEventListener("error", handleError);
    removeEventListener("unhandledrejection", handleRejection);
  };
}
