/**
 * Client for Fieldline's own server at api/ on the same origin (so the session cookie travels and
 * the CSP's connect-src 'self' holds). Only called after a user action: nothing here runs at startup.
 */
export class ApiError extends Error {
  constructor(status, code, message, requestId = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(new URL(`api/${path}`, document.baseURI), {
      method,
      credentials: "same-origin",
      cache: "no-store",
      // The server accepts state changes only as JSON from this origin; the browser adds Origin.
      headers: method === "GET" ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", "Could not reach Fieldline. Check your connection and try again.");
  }
  let data = null;
  if (res.status !== 204) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const e = data?.error;
    throw new ApiError(res.status, typeof e?.code === "string" ? e.code : `http_${res.status}`, typeof e?.message === "string" ? e.message.slice(0, 300) : "", res.headers.get("X-Request-Id") ?? (typeof e?.requestId === "string" ? e.requestId : null));
  }
  return data;
}

/** The signed-in account ({username, createdAt}), or null when nobody is signed in. */
export async function currentUser() {
  const data = await api("auth/session");
  return data?.user ?? null;
}

/**
 * Text to show for a failed request. Validation and limit errors carry the server's own safe
 * message; everything else gets a fixed sentence so no internal detail can reach the page.
 */
export function errorText(error, overrides = {}) {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  if (overrides[error.code]) return overrides[error.code];
  if (overrides[error.status]) return overrides[error.status];
  if (error.status === 0) return error.message;
  if (error.status === 401) return "You are signed out. Sign in again to continue.";
  if (error.status === 429) return "Too many attempts. Wait a minute, then try again.";
  if (error.status === 413) return "This board is too large to host. The limit is 4 MB of board data and 20,000 elements.";
  if (error.status === 503 || error.status === 502 || error.status === 504) return "Fieldline's server is not available right now. Try again in a few minutes.";
  if ((error.status === 400 || error.status === 409 || error.status === 422) && error.message) return error.message;
  return `Something went wrong. Try again.${error.requestId ? ` Reference: ${error.requestId}.` : ""}`;
}
