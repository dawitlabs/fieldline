/**
 * Anonymous daily counts (docs/operations.md). Sends only an event name and a page path: no
 * cookies are read, nothing identifies the visitor, and nothing is sent when the browser asks not
 * to be tracked or the page runs on this machine. Never blocks and never throws.
 */

const COUNT_ENDPOINT = "/api/count";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

export function shouldStayQuiet() {
  try {
    if (navigator.globalPrivacyControl === true) return true;
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1") return true;
    const host = location.hostname;
    return location.protocol === "file:" || LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
  } catch {
    return true;
  }
}

export function currentPage() {
  const path = location.pathname.replace(/\.html$/, "").replace(/\/+$/, "");
  return path === "/index" || path === "" ? "/" : path;
}

/**
 * The Blob is typed application/json so the request is a same-origin CORS request: that makes the
 * browser send the real Origin (no-cors beacons send "Origin: null" under Referrer-Policy:
 * no-referrer) and lets the server keep its one CSRF rule for every POST.
 */
export function beacon(url, body) {
  let json;
  try {
    json = JSON.stringify(body);
  } catch {
    return;
  }
  if (queueBeacon(url, json)) return;
  try {
    fetch(url, { method: "POST", body: json, headers: { "Content-Type": "application/json" }, credentials: "omit", keepalive: true }).catch(() => {});
  } catch {
    // A failed count is never worth an error in the visitor's console.
  }
}

function queueBeacon(url, json) {
  try {
    return navigator.sendBeacon?.(url, new Blob([json], { type: "application/json" })) === true;
  } catch {
    return false;
  }
}

/** event: "page_view" | "editor_open" | "signup" | "share_created". */
export function count(event, page = currentPage()) {
  if (shouldStayQuiet()) return;
  beacon(COUNT_ENDPOINT, { event, page });
}
