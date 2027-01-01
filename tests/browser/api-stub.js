/**
 * In-memory stand-in for Fieldline's server API (docs/product-plan.md, "API contract"), installed
 * with Playwright routing so browser tests run without a database. One state can be shared by
 * several browser contexts (a sharer and a viewer); each context has its own session.
 */
export function createApiState() {
  return {
    users: new Map(),
    shares: new Map(),
    calls: [],
    failures: [],
    nextId: 1,
  };
}

/** Makes the next matching request fail once: failNext(state, "POST", "shares", 413, "body_too_large"). */
export function failNext(state, method, path, status, code = `http_${status}`, message = "") {
  state.failures.push({ method, path, status, code, message });
}

export function addUser(state, username, password) {
  const user = { username, password, createdAt: "2026-12-01T10:00:00.000Z", codes: codesFor(username), sessions: [] };
  state.users.set(username, user);
  return user;
}

const codesFor = (username) => Array.from({ length: 10 }, (_, i) => `${username.slice(0, 4).padEnd(4, "x")}-${String(1000 + i)}-code`);
const iso = () => new Date().toISOString();

const reportedBodies = new WeakMap();

/** The body the page reported for the oldest unanswered `method path` API request, for stubs layered over this one. */
export function takeReportedBody(context, method, path) {
  const bodies = reportedBodies.get(context) ?? [];
  const i = bodies.findIndex((b) => b.method === method && b.path === path);
  return i < 0 ? null : bodies.splice(i, 1)[0].body;
}

export async function stubApi(context, state, { signedInAs = null } = {}) {
  const me = { username: signedInAs, sessionId: null };
  if (signedInAs) startSession(state.users.get(signedInAs));

  function startSession(user) {
    me.username = user.username;
    me.sessionId = `s${state.nextId++}`;
    user.sessions = [
      { id: me.sessionId, createdAt: iso(), lastSeenAt: iso(), userAgent: "Chromium on Linux" },
      ...user.sessions.filter((s) => s.id !== me.sessionId),
    ];
    if (user.sessions.length === 1) user.sessions.push({ id: `s${state.nextId++}`, createdAt: "2026-12-20T08:00:00.000Z", lastSeenAt: "2026-12-30T08:00:00.000Z", userAgent: "Firefox on Android" });
  }
  // Firefox over WebDriver BiDi gives routed requests no body, so the page reports each API body
  // through a binding before the request leaves; Chromium's own postData is used when present.
  const bodies = [];
  reportedBodies.set(context, bodies);
  await context.exposeBinding("__flApiBody", (_, method, path, body) => bodies.push({ method, path, body }));
  await context.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
      if (/\/api\//.test(target.pathname)) await window.__flApiBody(init.method ?? "GET", target.pathname.replace(/^.*?\/api\//, ""), typeof init.body === "string" ? init.body : null);
      return send(input, init);
    };
  });
  const takeBody = (method, path) => takeReportedBody(context, method, path);

  const current = () => (me.username && state.users.get(me.username)?.sessions.some((s) => s.id === me.sessionId) ? state.users.get(me.username) : null);

  await context.route(/\/api\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*?\/api\//, "");
    const method = req.method();
    const reported = takeBody(method, path);
    const raw = req.postData() ?? reported;
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = "invalid";
    }
    state.calls.push({ method, path, body });
    const requestId = `req_${state.calls.length}`;
    const send = (status, json) =>
      route.fulfill({ status, headers: { "Content-Type": "application/json", "X-Request-Id": requestId }, body: json === undefined ? "" : JSON.stringify(json) });
    const fail = (status, code, message) => send(status, { error: { code, message, requestId } });

    const i = state.failures.findIndex((f) => f.method === method && f.path === path);
    if (i >= 0) {
      const [f] = state.failures.splice(i, 1);
      return fail(f.status, f.code, f.message || "Stubbed failure.");
    }
    if (method !== "GET" && !/^application\/json/.test(req.headers()["content-type"] ?? "")) return fail(415, "unsupported_media_type", "Send the request as application/json.");
    if (raw && raw.length > 4_500_000) return fail(413, "body_too_large", "The request is too large.");
    const user = current();
    const needUser = () => (user ? null : fail(401, "unauthorized", "Sign in to continue."));
    const validPassword = (p) => typeof p === "string" && p.length >= 15 && p.length <= 128;

    if (method === "POST" && path === "auth/signup") {
      if (!/^[a-z0-9_-]{3,32}$/.test(body?.username ?? "")) return fail(400, "invalid_username", "Usernames are 3 to 32 characters: lowercase letters, digits, - and _.");
      if (!validPassword(body?.password)) return fail(400, "invalid_password", "Use a password of 15 to 128 characters.");
      if (state.users.has(body.username)) return fail(409, "username_taken", "That username is taken. Choose another.");
      const created = addUser(state, body.username, body.password);
      startSession(created);
      return send(201, { username: created.username, recoveryCodes: created.codes });
    }
    if (method === "POST" && path === "auth/signin") {
      const u = state.users.get(body?.username);
      if (!u || u.password !== body?.password) return fail(401, "invalid_credentials", "Username or password is incorrect.");
      startSession(u);
      return send(200, { username: u.username, createdAt: u.createdAt });
    }
    if (method === "POST" && path === "auth/recover") {
      const u = state.users.get(body?.username);
      const code = u?.codes.indexOf(body?.recoveryCode);
      if (!u || code === undefined || code < 0) return fail(401, "invalid_recovery", "Username or recovery code is incorrect.");
      if (!validPassword(body?.newPassword)) return fail(400, "invalid_password", "Use a password of 15 to 128 characters.");
      u.codes.splice(code, 1);
      u.password = body.newPassword;
      u.sessions = [];
      startSession(u);
      return send(200, { username: u.username, createdAt: u.createdAt, recoveryCodesRemaining: u.codes.length });
    }
    if (method === "GET" && path === "auth/session") return send(200, { user: user ? { username: user.username, createdAt: user.createdAt } : null });
    if (method === "POST" && path === "auth/signout") {
      if (user) user.sessions = user.sessions.filter((s) => s.id !== me.sessionId);
      me.username = null;
      return send(204);
    }
    if (method === "POST" && path === "auth/password") {
      if (needUser()) return;
      if (body?.currentPassword !== user.password) return fail(403, "wrong_password", "The password is incorrect.");
      if (!validPassword(body?.newPassword)) return fail(400, "invalid_password", "Use a password of 15 to 128 characters.");
      user.password = body.newPassword;
      user.sessions = [];
      startSession(user);
      return send(200, { username: user.username, createdAt: user.createdAt });
    }
    if (method === "POST" && path === "auth/recovery-codes") {
      if (needUser()) return;
      if (body?.password !== user.password) return fail(403, "wrong_password", "The password is incorrect.");
      user.codes = codesFor(`${user.username}n`);
      return send(200, { recoveryCodes: user.codes });
    }
    if (method === "GET" && path === "auth/sessions") return needUser() ?? send(200, { sessions: user.sessions.map((s) => ({ ...s, current: s.id === me.sessionId })) });
    if (method === "POST" && path === "auth/sessions/revoke-others") {
      if (needUser()) return;
      const before = user.sessions.length;
      user.sessions = user.sessions.filter((s) => s.id === me.sessionId);
      return send(200, { revoked: before - user.sessions.length });
    }
    if (method === "DELETE" && path.startsWith("auth/sessions/")) {
      if (needUser()) return;
      const id = decodeURIComponent(path.slice("auth/sessions/".length));
      if (!user.sessions.some((s) => s.id === id)) return fail(404, "not_found", "Not found.");
      user.sessions = user.sessions.filter((s) => s.id !== id);
      return send(204);
    }
    if (method === "DELETE" && path === "auth/account") {
      if (needUser()) return;
      if (body?.password !== user.password) return fail(403, "wrong_password", "The password is incorrect.");
      state.users.delete(user.username);
      for (const [id, s] of state.shares) if (s.owner === user.username) state.shares.delete(id);
      me.username = null;
      return send(204);
    }

    const summary = (s) => ({ id: s.id, title: s.title, elementCount: s.document.elements.length, bytes: JSON.stringify(s.document).length, createdAt: s.createdAt, updatedAt: s.updatedAt, expiresAt: s.expiresAt, revoked: s.revoked });
    if (method === "POST" && path === "shares/view") {
      const s = [...state.shares.values()].find((x) => x.token === body?.token && !x.revoked && (!x.expiresAt || Date.parse(x.expiresAt) > Date.now()));
      return s ? send(200, { title: s.title, document: s.document, updatedAt: s.updatedAt }) : fail(404, "not_found", "Not found.");
    }
    if (method === "POST" && path === "shares") {
      if (needUser()) return;
      if (!body?.document || !Array.isArray(body.document.elements)) return fail(400, "invalid_document", "The board is not valid.");
      if (body.document.elements.length > 20_000 || JSON.stringify(body.document).length > 4 * 1024 * 1024) return fail(413, "document_too_large", "The board is larger than 4 MB or 20,000 elements.");
      const id = `00000000-0000-4000-8000-${String(state.nextId++).padStart(12, "0")}`;
      const token = `tok${String(state.nextId++).padStart(6, "0")}${"x".repeat(34)}`;
      const s = { id, token, owner: user.username, title: body.title, document: body.document, createdAt: iso(), updatedAt: iso(), expiresAt: null, revoked: false };
      state.shares.set(id, s);
      return send(201, { id, token, url: `${url.origin}/app#/s/${token}`, expiresAt: null });
    }
    if (method === "GET" && path === "shares") return needUser() ?? send(200, { shares: [...state.shares.values()].filter((s) => s.owner === user.username).map(summary) });
    const one = /^shares\/([^/]+)$/.exec(path);
    if (one && (method === "PUT" || method === "DELETE")) {
      if (needUser()) return;
      const s = state.shares.get(decodeURIComponent(one[1]));
      if (!s || s.owner !== user.username || s.revoked) return fail(404, "not_found", "Not found.");
      if (method === "DELETE") {
        s.revoked = true;
        return send(204);
      }
      if (body.document) s.document = body.document;
      if (typeof body.title === "string") s.title = body.title;
      if ("expiresAt" in body) s.expiresAt = body.expiresAt;
      s.updatedAt = iso();
      return send(200, summary(s));
    }
    return fail(404, "not_found", "Not found.");
  });
  return me;
}

/** Console errors a test expects: the browser logs every non-2xx response it receives. */
export const unexpectedErrors = (errors) => errors.filter((e) => !/Failed to load resource: the server responded with a status of (401|403|404|409|413|415|429|503)/.test(e));
