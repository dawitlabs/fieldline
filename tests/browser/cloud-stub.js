import { takeReportedBody } from "./api-stub.js";

/**
 * In-memory stand-in for the cloud board routes of docs/product-plan.md section D (boards, members,
 * invitations, notifications, comments, versions, tickets), layered over api-stub.js: anything it
 * does not handle falls through to that stub. Follows the contract's roles and error codes.
 */
const iso = () => new Date().toISOString();
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RANK = { viewer: 0, commenter: 1, editor: 2, owner: 3 };

export function createCloudState() {
  return { boards: new Map(), invitations: [], notifications: [], comments: [], calls: [], nextId: 100, ticketStatus: 200 };
}

/** Adds a board owned by `owner`; members is {username: role}. */
export function addCloudBoard(state, { owner, title = "Cloud board", document, members = {}, versions = 1 }) {
  const id = uuid(state.nextId++);
  const board = { id, owner, title, document: structuredClone(document), version: versions, members: { ...members }, versions: [], createdAt: iso(), updatedAt: iso(), realtimeClock: 0 };
  for (let v = 1; v <= versions; v++) board.versions.push({ id: uuid(state.nextId++), version: v, document: structuredClone(document), createdAt: iso(), createdBy: owner });
  state.boards.set(id, board);
  return board;
}

/** Changes a board as another person would, so the next save with the old version conflicts. */
export function editElsewhere(state, id, document, by = "bo") {
  const b = state.boards.get(id);
  b.document = structuredClone(document);
  b.version += 1;
  b.versions.unshift({ id: uuid(state.nextId++), version: b.version, document: structuredClone(document), createdAt: iso(), createdBy: by });
}

export async function stubCloud(context, state, me) {
  await context.route(/\/api\/(boards|invitations|notifications|comments)(\/|$)/, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*?\/api\//, "");
    const method = req.method();
    const reported = takeReportedBody(context, method, path);
    const raw = req.postData() ?? reported;
    const body = raw ? JSON.parse(raw) : null;
    state.calls.push({ method, path, body });
    const send = (status, json) => route.fulfill({ status, headers: { "Content-Type": "application/json", "X-Request-Id": `cloud_${state.calls.length}` }, body: json === undefined ? "" : JSON.stringify(json) });
    const fail = (status, code, message = "Stubbed error.", extra = {}) => send(status, { error: { ...extra, code, message, requestId: `cloud_${state.calls.length}` } });
    const user = me.username;
    if (!user) return fail(401, "unauthorized", "Sign in to continue.");
    const roleOf = (b) => (!b ? null : b.owner === user ? "owner" : (b.members[user] ?? null));
    const summary = (b) => ({ id: b.id, title: b.title, role: roleOf(b), owner: b.owner, version: b.version, elementCount: b.document.elements.length, bytes: JSON.stringify(b.document).length, createdAt: b.createdAt, updatedAt: b.updatedAt });
    const visible = (id, min) => {
      const b = state.boards.get(id);
      const role = roleOf(b);
      if (!role) return [null, fail(404, "not_found", "Not found.")];
      if (RANK[role] < RANK[min]) return [null, fail(403, "insufficient_role", "Your role on this board does not allow that.")];
      return [b, null];
    };
    const commentView = (c) => ({ id: c.id, elementId: c.elementId, author: c.author, mine: c.author === user, body: c.body, createdAt: c.createdAt, editedAt: c.editedAt, resolvedAt: c.resolvedAt });
    let m;

    if (path === "boards" && method === "GET") return send(200, { boards: [...state.boards.values()].filter((b) => roleOf(b)).map(summary) });
    if (path === "boards" && method === "POST") {
      if (!body?.document || !Array.isArray(body.document.elements)) return fail(422, "invalid_document", "The board could not be read.");
      const b = addCloudBoard(state, { owner: user, title: body.title, document: { ...body.document, meta: { ...body.document.meta, title: body.title } } });
      return send(201, summary(b));
    }
    if ((m = /^boards\/([^/]+)$/.exec(path))) {
      const [b, denied] = visible(m[1], method === "GET" ? "viewer" : method === "PUT" ? "editor" : "owner");
      if (denied) return denied;
      if (method === "GET") return send(200, { ...summary(b), realtimeClock: b.realtimeClock, document: b.document });
      if (method === "DELETE") {
        state.boards.delete(b.id);
        return send(204);
      }
      if (!Number.isInteger(body?.baseVersion) || body.baseVersion < 1) return fail(400, "invalid_field", "baseVersion must be the version you loaded.");
      if (body.baseVersion !== b.version) return fail(409, "version_conflict", "This board was changed by someone else after you loaded it.", { currentVersion: b.version });
      b.document = body.document;
      b.title = body.document.meta?.title ?? b.title;
      b.version += 1;
      b.updatedAt = iso();
      b.versions.unshift({ id: uuid(state.nextId++), version: b.version, document: structuredClone(body.document), createdAt: iso(), createdBy: user });
      b.versions = b.versions.slice(0, 50);
      return send(200, summary(b));
    }
    if ((m = /^boards\/([^/]+)\/ticket$/.exec(path))) {
      const [, denied] = visible(m[1], "viewer");
      if (denied) return denied;
      if (state.ticketStatus !== 200) return fail(state.ticketStatus, "realtime_unavailable", "Live collaboration is not available right now.");
      return send(200, { ticket: `v1.${btoa(JSON.stringify({ board: m[1], sub: user })).replaceAll("=", "")}.sig` });
    }
    if ((m = /^boards\/([^/]+)\/versions$/.exec(path))) {
      const [b, denied] = visible(m[1], "viewer");
      return denied ?? send(200, { versions: b.versions.map(({ id, version, createdAt, createdBy }) => ({ id, version, createdAt, createdBy })) });
    }
    if ((m = /^boards\/([^/]+)\/versions\/([^/]+)$/.exec(path))) {
      const [b, denied] = visible(m[1], "viewer");
      if (denied) return denied;
      const v = b.versions.find((x) => x.id === m[2]);
      return v ? send(200, { id: v.id, version: v.version, createdAt: v.createdAt, document: v.document }) : fail(404, "not_found", "Not found.");
    }
    if ((m = /^boards\/([^/]+)\/members$/.exec(path))) {
      const [b, denied] = visible(m[1], "viewer");
      if (denied) return denied;
      return send(200, {
        role: roleOf(b),
        owner: { userId: `u_${b.owner}`, username: b.owner },
        members: Object.entries(b.members).map(([username, role]) => ({ userId: `u_${username}`, username, role, createdAt: iso() })),
      });
    }
    if ((m = /^boards\/([^/]+)\/invitations$/.exec(path)) && method === "POST") {
      const [b, denied] = visible(m[1], "owner");
      if (denied) return denied;
      if (!["viewer", "commenter", "editor"].includes(body?.role)) return fail(400, "invalid_role", "role must be viewer, commenter or editor.");
      const invitation = { id: uuid(state.nextId++), boardId: b.id, boardTitle: b.title, invitee: body.username, role: body.role, invitedBy: user, createdAt: iso(), state: "pending" };
      state.invitations.push(invitation);
      state.notifications.push({ id: uuid(state.nextId++), user: body.username, kind: "invitation", payload: { invitationId: invitation.id, boardId: b.id, boardTitle: b.title, role: body.role, from: user }, createdAt: iso(), readAt: null });
      return send(202, { accepted: true });
    }
    if ((m = /^boards\/([^/]+)\/members\/([^/]+)$/.exec(path))) {
      const target = m[2].replace(/^u_/, "");
      const leaving = target === user && method === "DELETE";
      const [b, denied] = visible(m[1], leaving ? "viewer" : "owner");
      if (denied) return denied;
      if (!b.members[target]) return fail(404, "not_found", "Not found.");
      if (method === "DELETE") delete b.members[target];
      else b.members[target] = body.role;
      return method === "DELETE" ? send(204) : send(200, { userId: m[2], role: body.role, createdAt: iso() });
    }
    if ((m = /^boards\/([^/]+)\/comments$/.exec(path))) {
      const [b, denied] = visible(m[1], method === "GET" ? "viewer" : "commenter");
      if (denied) return denied;
      if (method === "GET") return send(200, { comments: state.comments.filter((c) => c.boardId === b.id && !c.deleted).map(commentView) });
      if (typeof body?.body !== "string" || !body.body.trim() || body.body.length > 5000) return fail(400, "invalid_field", "A comment is 1 to 5,000 characters.");
      const c = { id: uuid(state.nextId++), boardId: b.id, elementId: body.elementId ?? null, author: user, body: body.body.trim(), createdAt: iso(), editedAt: null, resolvedAt: null, deleted: false };
      state.comments.push(c);
      return send(201, commentView(c));
    }
    if ((m = /^comments\/([^/]+)$/.exec(path))) {
      const c = state.comments.find((x) => x.id === m[1] && !x.deleted);
      const b = c && state.boards.get(c.boardId);
      const role = roleOf(b);
      if (!c || !role) return fail(404, "not_found", "Not found.");
      if (method === "DELETE") {
        if (c.author !== user && role !== "owner") return fail(403, "not_author", "Only the author or the board owner can delete a comment.");
        c.deleted = true;
        return send(204);
      }
      if (RANK[role] < RANK.commenter) return fail(403, "insufficient_role", "Your role on this board does not allow that.");
      if (body.body !== undefined) {
        if (c.author !== user) return fail(403, "not_author", "Only the author can edit a comment.");
        c.body = body.body;
        c.editedAt = iso();
      }
      if (body.resolved !== undefined) c.resolvedAt = body.resolved ? iso() : null;
      return send(200, commentView(c));
    }
    if (path === "invitations" && method === "GET") {
      return send(200, { invitations: state.invitations.filter((i) => i.invitee === user && i.state === "pending").map((i) => ({ id: i.id, boardId: i.boardId, boardTitle: i.boardTitle, role: i.role, invitedBy: i.invitedBy, createdAt: i.createdAt, expiresAt: i.createdAt })) });
    }
    if ((m = /^invitations\/([^/]+)\/(accept|decline)$/.exec(path))) {
      const i = state.invitations.find((x) => x.id === m[1] && x.invitee === user && x.state === "pending");
      if (!i) return fail(404, "not_found", "Not found.");
      i.state = m[2] === "accept" ? "accepted" : "declined";
      for (const n of state.notifications) if (n.payload.invitationId === i.id) n.readAt ??= iso();
      if (m[2] === "decline") return send(204);
      state.boards.get(i.boardId).members[user] = i.role;
      return send(200, { boardId: i.boardId, role: i.role });
    }
    if (path === "notifications" && method === "GET") {
      const mine = state.notifications.filter((n) => n.user === user).reverse();
      return send(200, { unread: mine.filter((n) => !n.readAt).length, notifications: mine.map(({ id, kind, payload, createdAt, readAt }) => ({ id, kind, payload, createdAt, readAt })) });
    }
    if (path === "notifications/read" && method === "POST") {
      let updated = 0;
      for (const n of state.notifications) if (n.user === user && body.ids.includes(n.id) && !n.readAt) {
        n.readAt = iso();
        updated++;
      }
      return send(200, { updated });
    }
    return fail(404, "not_found", "Not found.");
  });
}

/** The room's side of the wire protocol, enough for the adapter to reach "online" (docs/realtime.md). */
export function roomMessages(board, { clientId, name = "ada" }) {
  const registers = [...board.document.elements.map((el) => [`e:${el.id}`, el, 1, "c_seed0000"]), ["m", { title: board.document.meta.title, background: board.document.meta.background ?? "#ffffff" }, 1, "c_seed0000"]];
  return [
    { type: "welcome", v: 1, clientId, userId: `u_${name}`, name, color: "#1971c2", role: "editor", clock: 1, floor: 0, peers: [{ clientId: "c_peer0001", userId: "u_bo", name: "Bo", color: "#2f9e44", cursor: null, selection: [] }] },
    { type: "snapshot", part: 0, last: true, registers },
  ];
}
