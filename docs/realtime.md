# Real-time collaboration

Section C of the product plan: live multi-user editing of cloud boards. This document is the contract for the wire protocol, for the two API endpoints the backend must build, and for deployment.

Status (2027-01-01): built and tested locally, **not deployed**. The backend serves the ticket, write-back and revoke contracts below (`server/boards.ts`, `server/writeback.ts`, `server/realtime.ts`), and cloud boards connect through `src/app/cloud.js`. Live editing works once the Worker is deployed with the same secrets and the CSP allows the realtime origin; until then the editor saves cloud boards through the API.

## Parts

| Part | Where | Runs in |
|---|---|---|
| Sync core: registers, merge, repair | `src/engine/sync/replica.js`, `repair.js` | browser and Worker |
| Wire protocol validation | `src/engine/sync/protocol.js` | browser and Worker |
| Board room logic (platform independent) | `realtime/src/room.js` | Worker, tests |
| Worker entry, Durable Object, SQLite storage | `realtime/src/index.js`, `sqlite-storage.js` | Cloudflare |

The Worker entry relays each room socket to the client (`relay()` in `index.js`) instead of returning the Durable Object's socket as is. In workerd a socket passed straight through never delivered the room's close frame to a client that had sent nothing, so a silent client outlived the 4008 join timeout. The relay forwards text and binary messages both ways (including the `ping` the room answers with `pong`) and forwards close codes, turning the reserved 1005 into 1000 and 1006 or 1015 into 1011.
| Tickets and signed internal requests | `realtime/src/hmac.js` | Worker, API (importable from Node 22+) |
| Client adapter, lazy loaded | `src/app/collab.js`, `collab-outbox.js` | browser |
| Engine hooks | `rebaseHistory()` (`src/engine/state/history-rebase.js`, lazy) plus `History.notify()`, and `editor.overlayLayers` | browser |

## Merge semantics

- Every element, every asset record and the board meta (`title`, `background`) is a **last-writer-wins register** `{value, clock, client}`. `value: null` is a tombstone.
- A write wins when its **Lamport clock** is higher, then by **client id** (string order), then by the JSON of the value. Any two replicas that saw the same writes hold the same registers, whatever the order, batching or duplication.
- A local commit is stamped with one new tick above every clock the client has seen, so an edit made after seeing another one always beats it. Only truly concurrent edits of the **same element** race; then one whole version of that element wins on every replica (no field-level merge).
- The document the engine holds is **derived** from the registers by `materialize()`, a pure function evaluated in sorted id order, so every replica derives the same document. It repairs instead of dropping operations:
  - a connector end bound to a missing or unbindable element becomes a free end at its stored point (the binding comes back if the target does);
  - a parent that vanished, is not a container or refuses the child is cleared (the element moves to the root);
  - a parent cycle from two concurrent moves is cut at its smallest id; nesting deeper than 12 is cut;
  - a group with no remaining children is left out;
  - siblings sharing a z key are spread inside the gap above it, keeping the id tie-break order;
  - an element whose own fields are invalid is left out (the room never accepts one).
- Non-structural edits (same type, parent, z and bindings) re-derive only that element; anything else re-derives the whole board. A property test checks the fast path against a full derivation.
- **Tombstones** stay 30 days. Then the room compacts them and raises its `floor`. A write for an unknown key at or below the floor might target a compacted tombstone, so the room re-stamps it with a fresh clock and returns the new stamp in the `ack`. Effect: an edit that was offline for more than 30 days beats a delete made in the meantime.
- **Undo** stays per editor. Remote changes apply with `source: "remote"` and never enter history; `rebaseHistory()` then rewrites the stacks so undo and redo revert only the fields this session changed. An element a collaborator deleted drops out of every entry.

Measured on this machine (`tests/unit/sync.test.js`): a non-structural edit in a 20,000-element room takes under 5 ms, and a structural edit (create, delete, reparent, reorder) takes under 400 ms because it re-derives the whole board. Large rooms with heavy structural editing are the first place to optimize.

## Wire protocol (version 1)

Connect: `wss://realtime.fieldline.dawit.lol/rooms/<boardId>`. The Worker refuses any `Origin` not in `ALLOWED_ORIGINS` (403) and non-WebSocket requests (426). All messages are UTF-8 JSON text, except the keepalive: the client sends the text `ping`, the room answers `pong` without waking the Durable Object.

Every inbound message on both sides is validated: JSON, a known `type`, exactly the documented fields (unknown fields are refused), bounded sizes, and operations whose element values pass the engine's own `elementErrors`.

### Client to room

```json
{"type": "join", "v": 1, "ticket": "v1.<payload>.<sig>", "clientId": "c_k3j2..."}
{"type": "ops", "seq": 12, "ops": [{"key": "e:e_abc", "value": {"id": "e_abc", "type": "rect", "...": "..."}, "clock": 57, "client": "c_k3j2..."}]}
{"type": "presence", "cursor": {"x": 120.5, "y": -40}, "selection": ["e_abc"]}
{"type": "leave"}
```

- `clientId`: 8 to 64 of `A-Z a-z 0-9 _ -`, random per tab session. Every operation must carry the sender's own `clientId`.
- Operation keys: `e:<elementId>`, `a:<assetId>` (asset records, not image bytes) or `m` (value `{title, background}`, never null).
- `seq`: per-connection counter the `ack` or `error` refers to.
- `cursor` is in world coordinates or `null`; `selection` holds up to 200 ids.
- Send nothing but `join` until the last `snapshot` part arrives.

### Room to client

```json
{"type": "welcome", "v": 1, "clientId": "c_k3j2...", "userId": "u_1", "name": "Ada", "color": "#1971c2", "role": "editor", "clock": 4180, "floor": 0, "peers": [{"clientId": "...", "userId": "...", "name": "Bo", "color": "#2f9e44", "cursor": null, "selection": []}]}
{"type": "snapshot", "part": 0, "last": false, "registers": [["e:e_abc", {"id": "e_abc", "...": "..."}, 4100, "c_other..."], ["e:e_gone", null, 4120, "c_other..."]]}
{"type": "ops", "ops": [...], "clock": 4181}
{"type": "ack", "seq": 12, "clock": 4181, "restamped": []}
{"type": "presence", "clientId": "...", "userId": "u_2", "name": "Bo", "color": "#2f9e44", "cursor": {"x": 1, "y": 2}, "selection": []}
{"type": "leave", "clientId": "..."}
{"type": "error", "code": "forbidden", "message": "Your role cannot edit this board", "seq": 12}
```

- `snapshot` holds every register including tombstones, in parts of at most 1 MiB; `last: true` ends it. The client replaces its replica with it and re-applies its unacknowledged operations.
- `ops` carries only writes that changed the room (losing writes are not broadcast). The sender does not receive its own writes back; it gets an `ack` with the room clock and any re-stamped writes.
- Identity (`userId`, `name`, `color`) comes from the ticket, never from the client. Names are stripped of control and bidirectional override characters and cut to 80 characters. Colors are one of 8, picked from the user id, never the editor's orange selection color.

### Limits and rate limits (per socket)

| Limit | Value |
|---|---|
| Message size | 2 MiB (larger closes the socket with 1009) |
| Client batch size | 1 MiB, at most 2,000 operations per message |
| Messages | 60 per second, burst 120 |
| Bytes | 2 MiB per second, burst 8 MiB |
| Presence | 20 per second; extra updates are dropped silently |
| Rejected messages | 20 strikes (malformed, refused or over the rate) close the socket with 1008 |
| Operation clock | at most 1,000,000 ahead of the room clock |
| Board | `MAX_ELEMENTS` (20,000) live elements and `MAX_DOCUMENT_BYTES` (4 MiB) of JSON, so a write-back fits the API's request limit |
| Connections | 64 per room; a socket that has not completed a valid join 10 seconds after it opened is closed with 4008 and error `join_timeout`, whether it stayed silent or sent only other messages (the room's alarm enforces it) |
| Tickets | single use, valid 60 seconds |

### Error codes

`malformed`, `too_large`, `rate_limited`, `not_joined`, `already_joined`, `bad_ticket`, `ticket_expired`, `ticket_reused`, `wrong_board`, `client_in_use`, `forbidden` (viewer or commenter sent ops), `invalid_op`, `clock_invalid`, `board_full`, `room_full`, `join_timeout`, `load_failed`, `revoked`, `board_deleted`, `server_error`.

### Close codes

| Code | Meaning | Client adapter |
|---|---|---|
| 1000 | normal | reconnects unless disposed |
| 1008 | policy (too many rejected messages) | reconnects with backoff |
| 1009 | message too large | reconnects with backoff |
| 1011 | server error or board could not be loaded | reconnects with backoff |
| 4001 | ticket refused | new ticket and retry; gives up after 5 in a row |
| 4002 | replaced by a newer connection with the same client id | stops |
| 4003 | access revoked | stops, status `closed` |
| 4004 | board deleted | stops, status `closed` |
| 4008 | join timeout | reconnects |
| 4010 | room full | reconnects with backoff |

## Contracts the backend must implement

Both secrets are random strings of at least 32 characters, shared between Vercel and the Worker: `ROOM_TICKET_SECRET` (tickets) and `WRITEBACK_SECRET` (signed requests in both directions). They must differ.

### 1. Ticket: `POST /api/boards/:id/ticket`

- Session required. 404 when the user cannot see the board (same rule as `GET /api/boards/:id`). Rate limited per user.
- Response `200 {"ticket": "<ticket>"}` with `Cache-Control: no-store`. Never log the ticket.
- Role in the ticket: `viewer`, `commenter` or `editor`. **The owner gets `editor`**; the room accepts no other value.
- Format: `v1.<base64url(JSON claims)>.<base64url(HMAC-SHA256(ROOM_TICKET_SECRET, "v1." + payload))>`, claims:

```json
{"board": "<board id, 1 to 64 of A-Z a-z 0-9 _ ->", "sub": "<user id, up to 128 chars>", "name": "<display name, up to 200 chars>", "role": "editor", "iat": 1767258000, "exp": 1767258060, "jti": "<16 to 64 of A-Z a-z 0-9 _ ->"}
```

  `iat` and `exp` are Unix seconds and `exp - iat` is at most 60. The simplest correct implementation imports the same code the Worker verifies with:

```ts
import { signTicket } from "../realtime/src/hmac.js";
const ticket = await signTicket(process.env.ROOM_TICKET_SECRET, { board: board.id, sub: user.id, name: user.name, role });
```

### 2. Write-back: `WRITEBACK_URL`

Default `https://fieldline.dawit.lol/api/internal/realtime/boards/{boardId}` (the Worker replaces `{boardId}`). No session; every request carries

```
X-Fieldline-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(WRITEBACK_SECRET, t + "." + METHOD + "." + path + "." + body)>
```

where `path` is the URL path plus query string and `body` is the raw request body (empty for GET). Verify with `verifyRequest` from `realtime/src/hmac.js` (constant time, refuses timestamps more than 300 seconds away) before reading anything else; answer 401 otherwise. Never log the body.

**GET: load.** The room calls it when it wakes with nobody connected.
- `200 {"version": <number or string>, "document": {"meta": {...}, "elements": [...], "assets": [...]}}`: the stored board (the same `version` the board's `PUT /api/boards/:id` uses).
- **`410` when the board was deleted**: the room closes every connection (4004) and wipes its storage. Any other status, **404 included**, is treated as a temporary failure: a room that already has state keeps it, an empty room refuses the join (`load_failed`) and clients retry.
- If `version` differs from the version this room last wrote or loaded, the stored document replaces the room's state (a version restored through the API wins).

**PUT: write-back.** At most every 10 seconds while edits arrive, and when the last client disconnects.
- Body: `{"boardId": "<id>", "clock": <room Lamport clock>, "document": {"meta": {"title", "background"}, "elements": [...], "assets": [...]}}`. Elements and assets are sorted by id; meta carries only `title` and `background` (keep the stored `id`, `createdAt`, and set `updatedAt` yourself).
- Validate `document` with the same native-format rules as `PUT /api/boards/:id` (it is already valid, but it crossed a network). Store it, bump `version`, add a `board_version` row, and store `clock` in a `realtime_clock` column.
- **Idempotent**: if `clock` is not greater than the stored `realtime_clock`, change nothing and answer 200 with the current version.
- Response `200 {"version": <new version>}`. `410` means deleted (as above). Any other status is retried with backoff (20 s, 40 s, up to 5 minutes).
- Body size: up to `MAX_DOCUMENT_BYTES` (4 MiB) of document JSON plus a small envelope, under Vercel's 4.5 MB request limit. Keep the room limit and the API limit in step.
- While a room is live, `PUT /api/boards/:id` from a client that is not connected can still succeed; the room does not see it until it next wakes empty. Recommended: the client adapter is the only writer of cloud boards that are open in a room.

### 3. Revoke: `POST https://realtime.fieldline.dawit.lol/internal/rooms/:boardId/revoke`

Call it when a member is removed or their role changes (`{"userId": "<id>"}`, closes their connections with 4003 so they reconnect with a new ticket and role), or when a board is deleted (`{"deleted": true}`, closes everyone with 4004 and wipes the room). `{"all": true}` closes everyone with 4003. Sign it exactly like the write-back (`WRITEBACK_SECRET`, method `POST`, path `/internal/rooms/<boardId>/revoke`) with `signRequest` from `realtime/src/hmac.js`. Response `200 {"closed": <count>}`; 401 for a bad signature.

## Client adapter

```js
const { connectCollab } = await import("./collab.js");
const session = connectCollab(editor, { boardId, baseClock: board.realtimeClock ?? 0 });
session.on("status", (s) => {});   // idle, connecting, syncing, online, offline, closed
session.on("peers", (peers) => {});
session.on("error", ({ code, message }) => {});
await session.dispose();           // before loading another board into the editor
```

- Local commits (any source but `remote`) become operations, coalesced per element and sent at most every 50 ms. Remote operations apply through `store.transact(..., { source: "remote" })`.
- Viewers and commenters get a read-only editor while connected; it is restored on dispose.
- Unacknowledged operations persist in IndexedDB (`fieldline-collab` / `outbox`, one record per board and tab). A tab holds a Web Lock on its record; the next session on the same board adopts records of closed tabs, so offline edits survive a reload.
- Reconnects use exponential backoff with jitter (0.5 s doubling to 30 s), immediately on the browser's `online` event, and after 75 seconds of silence.
- `baseClock`: pass the `realtime_clock` stored with the board, so edits made before the first snapshot are stamped after the stored state. Without it they can lose to the room's registers.
- Remote cursors and selections draw through `editor.overlayLayers`, the one engine hook added for this.
- Wired into cloud boards by `src/app/cloud.js`: it connects when a member opens a cloud board, shows the status and the people present, and saves through `PUT /api/boards/:id` until the room has answered once (after that the room is the only writer). A `503 realtime_unavailable` ticket answer or a CSP refusal of the socket stops the session instead of retrying. `connect-src` allows exactly `wss://realtime.fieldline.dawit.lol` in `vercel.json` (which `scripts/serve.js` reads), `app.html` and the website pages; `tests/unit/static-build.test.js` checks all of them.

## Tests

| Command | What | Result (2027-01-01) |
|---|---|---|
| `node --test "tests/unit/*.test.js"` | whole unit suite, including sync (36), room core (18), collab adapter (7), history rebase (5) | 141 of 141 pass |
| `PORT=4177 node --test --test-concurrency=1 tests/browser/collab.test.js` | two real editors on one page, memory room, real IndexedDB | 2 of 2 pass |
| `cd realtime && pnpm install && pnpm test` | builds the deploy bundle, runs it in workerd (Miniflare) with SQLite Durable Objects | 11 of 11 pass |

The randomized convergence tests use 20 seeds of 3 simulated clients with random interleavings, batching and duplicate delivery. A deliberately broken tie-break and a stamp-based cycle cut both make them fail, so the gate catches what it claims to.

## Deploy (after review; nothing here has been run)

Prerequisites: the `dawit.lol` zone is active on the Cloudflare account (required for a Worker custom domain), no DNS record exists for `realtime.fieldline.dawit.lol`, and the backend endpoints above are live.

```sh
cd realtime
pnpm install --frozen-lockfile
pnpm exec wrangler login

# Secrets: already in Vercel (production, preview and development, 2027-01-01). The production
# values are Sensitive, so Vercel cannot show them again; the same values were saved, readable only
# by the owner, in ~/.config/fieldline-secrets/ on the machine that created them. Put them in the Worker:
pnpm exec wrangler secret put ROOM_TICKET_SECRET < ~/.config/fieldline-secrets/ROOM_TICKET_SECRET.production
pnpm exec wrangler secret put WRITEBACK_SECRET < ~/.config/fieldline-secrets/WRITEBACK_SECRET.production
# Preview and development hold different random values, so they never reach the production Worker.

pnpm run build          # dry run: prints the bindings, writes dist/
pnpm run deploy         # creates the Worker, the BoardRoom SQLite class (migration v1) and the custom domain

curl https://realtime.fieldline.dawit.lol/health   # {"ok":true}
```

- `wrangler deploy` creates the custom domain's DNS record and certificate itself (`routes` in `wrangler.toml`, `custom_domain = true`). It fails if a record for that hostname already exists.
- `[vars]` in `wrangler.toml` hold the non-secret settings: `ALLOWED_ORIGINS`, `WRITEBACK_URL`, `MAX_ELEMENTS`, `MAX_DOCUMENT_BYTES`. `workers_dev` and preview URLs are off.
- The CSP already allows the socket's origin, so the site needs no change for the Worker to go live.
- Cloudflare now also documents an `exports` field as the newer way to declare Durable Object classes; `migrations` (used here) stays supported, but a Worker cannot switch back after adopting `exports`.
- Rollback: `pnpm exec wrangler rollback`. Room state lives in the Durable Objects and survives a rollback; every board is also written back to Neon.

## Not verified

- Nothing has run on Cloudflare itself: behaviour under real hibernation, alarm timing and production limits is verified only in workerd through Miniflare. That includes the join timeout close reaching a silent client, which failed without the Worker relay locally; whether production passes sockets straight through the same way was not checked.
- Whether `dawit.lol` is on Cloudflare (a custom domain requires it) was not checked.
- The backend endpoints are tested with `tests/api/boards.test.ts` against the real `hmac.js`, but the Worker and the API have not yet talked to each other over the network.
- Safari and Firefox were not run for the browser collaboration test (Chromium only).
- Image bytes are not synced: an image added by one collaborator shows as missing for others until image storage exists.
- Element types from extensions that the Worker does not register are refused by the room (`invalid_op`).
