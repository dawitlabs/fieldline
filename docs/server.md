# Server, API and database

The editor needs no server. This server exists only for optional accounts, hosted share links and cloud boards (members, invitations, comments, cloud history, and the realtime room's tickets and write-back). Contract: [product-plan.md](product-plan.md). Everything here is TypeScript with erasable syntax only, run by Node's built-in type stripping with no build step.

## Layout

| Path | What it is |
|---|---|
| `api/index.ts` (every `/api/*` path is rewritten to it in vercel.json) | Vercel Function entry (Node runtime). Builds the services from env and exports the Hono app, whose `fetch` Vercel calls. |
| `server/app.ts` | `createApp(services)`: middleware order, routes, the global error handler. |
| `server/auth.ts`, `server/sessions.ts` | Accounts, sessions, recovery codes. No auth library: Better Auth needs an email on every user and Fieldline collects none. |
| `server/shares.ts`, `server/board.ts` | Hosted share links; board validation reuses `validateBoard` from `src/formats/native.js`. |
| `server/access.ts` | Board roles (`viewer` < `commenter` < `editor` < owner) and the one access check every board route uses. |
| `server/boards.ts`, `server/members.ts`, `server/comments.ts`, `server/notifications.ts` | Cloud boards, versions and room tickets; members and invitations; comments; in-app notifications. |
| `server/writeback.ts`, `server/realtime.ts` | The realtime Worker's signed load and write-back endpoint; ticket signing and room revocation (`realtime/src/hmac.js`). |
| `server/http.ts` | Error type and JSON shape, request id, security headers, CSRF check, structured request log. |
| `server/rate-limit.ts` | Fixed-window counters in the `rate_limit` table, one atomic upsert per check. |
| `server/crypto.ts`, `server/breach.ts` | scrypt, tokens, recovery codes, the Have I Been Pwned range check. |
| `server/db/` | Drizzle schema, pg pool, migrations (`migrations/`, generated) and the migrate script. |
| `tests/api/` | node:test suites: `units` and `http` need no database; `auth`, `shares`, `boards` and `collab` need Postgres. |

Server packages (`hono`, `drizzle-orm`, `pg`, `@vercel/functions`) are imported only from `server/` and `api/`; `scripts/check-deps.js` fails if a browser file imports a package or server code.

## Environment

| Name | Used for |
|---|---|
| `DATABASE_URL` | Neon pooled URL, used by the API at runtime. |
| `DATABASE_URL_UNPOOLED` | Neon direct URL, used by migrations and the tests (the pooled endpoint does not keep a per-connection `search_path`). |
| `FIELDLINE_SECRET` | 32+ random characters. Keys the HMAC of IP addresses (in `security_event` and rate-limit keys) and usernames in rate-limit keys, so neither is stored in the clear. Rotating it only resets rate-limit windows. |
| `APP_URL` | Origin the app is served from (`https://fieldline.dawit.lol`). Share links point here and the CSRF check accepts it. Preview deployments without it fall back to their `VERCEL_BRANCH_URL` / `VERCEL_URL`. |
| `ROOM_TICKET_SECRET` | 32+ random characters, shared with the realtime Worker. Signs room tickets. Missing: `POST /api/boards/:id/ticket` answers `503 realtime_unavailable` and the editor saves through the API only. |
| `WRITEBACK_SECRET` | 32+ random characters, different from the ticket secret, shared with the Worker. Verifies the Worker's write-back requests and signs revoke calls to it. Missing: write-back answers 401 and no revoke is sent. |
| `REALTIME_URL` | Worker base URL for revoke calls. Default `https://realtime.fieldline.dawit.lol`. |

The function refuses to start when `DATABASE_URL` or `FIELDLINE_SECRET` is missing, and the error names only the missing variables. Placeholders are in `.env.example`.

## Database

Tables (`server/db/schema.ts`): `app_user`, `session`, `recovery_code`, `rate_limit`, `security_event`, `share` (migration `0000_init`), and `board`, `board_member`, `invitation`, `notification`, `comment`, `board_version` (migration `0001_cloud_boards`), plus `daily_count` and `client_error` (`server/db/ops-schema.ts`, migration `0002_ops`; see [operations.md](operations.md)). Every user-owned row cascades on account deletion: owned boards with their members, invitations, comments and versions, the user's memberships, invitations, notifications and comments. `security_event.user_id` and `board_version.created_by` are set to null instead, so the audit trail and other people's history keep no link to a deleted account.

`board.realtime_clock` is the realtime room's Lamport clock at its last write-back (docs/realtime.md). Deleting a cloud board keeps its row with `deleted_at` set and the document cleared, so the write-back endpoint can answer 410; its members, invitations, comments and versions are deleted at once.

```sh
pnpm db:generate          # after editing schema.ts: writes server/db/migrations/NNNN_*.sql
pnpm db:check             # drizzle-kit consistency check; run before merging a migration
pnpm db:migrate           # applies pending migrations (reads DATABASE_URL_UNPOOLED, else DATABASE_URL, from the environment or .env.local)
```

Rolling back `0001_cloud_boards`: `drop table board_version, comment, notification, invitation, board_member, board cascade; delete from drizzle.__drizzle_migrations where created_at = 1798791053811;`. Rolling back `0000_init` (only before any real data exists): `drop table share, security_event, recovery_code, session, rate_limit, app_user cascade; drop table drizzle.__drizzle_migrations;`.

## API

All responses are JSON and carry `X-Request-Id`. Errors are `{ "error": { "code", "message", "requestId" } }`; the message is safe to show. Every `POST`, `PUT`, `PATCH` and `DELETE` must send `Origin` equal to the app's origin and `Content-Type: application/json` (an empty body is fine), otherwise `403 forbidden_origin` or `415 unsupported_media_type`. Bodies over 4,500,000 bytes, Vercel's own 4.5 MB cut-off (16 KB under `/api/auth`), get `413 body_too_large`. The realtime routes under `/api/internal/` need no `Origin`: they verify an HMAC signature instead.

| Route | Success | Errors |
|---|---|---|
| `POST /api/auth/signup {username, password}` | `201 {username, recoveryCodes}` + session cookie | `invalid_username`, `invalid_password`, `password_breached` (400); `username_taken` (409, also for reserved names); `rate_limited` (429) |
| `POST /api/auth/signin {username, password}` | `200 {username, createdAt}` + new session cookie | `invalid_credentials` (401, identical for unknown users); 429 |
| `POST /api/auth/signout` | `204`, cookie cleared | |
| `GET /api/auth/session` | `200 {user: {username, createdAt}}` signed in, `200 {user: null}` signed out (a signed-out visitor is not an error, so the browser logs nothing) | none |
| `POST /api/auth/recover {username, recoveryCode, newPassword}` | `200 {username, createdAt, recoveryCodesRemaining}` + session; every other session revoked | `invalid_recovery` (401, identical for unknown users and wrong codes); password errors (400); 429 |
| `POST /api/auth/password {currentPassword, newPassword}` | `200 {username, createdAt}`; all sessions revoked, this one re-issued | `wrong_password` (403); password errors; 429 |
| `POST /api/auth/recovery-codes {password}` | `200 {recoveryCodes}`; old codes invalid | `wrong_password` (403); 429 |
| `GET /api/auth/sessions` | `200 {sessions: [{id, createdAt, lastSeenAt, userAgent, current}]}` | 401 |
| `DELETE /api/auth/sessions/:id` | `204` | `not_found` (404, also for other users' sessions) |
| `POST /api/auth/sessions/revoke-others` | `200 {revoked}` | 401 |
| `DELETE /api/auth/account {password}` | `204`; user, sessions, codes and shares deleted | `wrong_password` (403); 429 |
| `POST /api/shares {title?, document, expiresAt?}` | `201 {id, token, url, expiresAt}` | `invalid_document` (422), `document_too_large` (413), `share_limit_reached` / `storage_limit_reached` (409), `invalid_expiry`, `invalid_field` (400), 401, 429 |
| `GET /api/shares` | `200 {shares: [...]}` (owner's only) | 401 |
| `PUT /api/shares/:id {title?, document?, expiresAt?}` | `200` share summary | 404 for others' shares and revoked ones; as POST |
| `DELETE /api/shares/:id` | `204` (idempotent for the owner) | 404 for others' shares |
| `POST /api/shares/view {token}` | `200 {title, document, updatedAt}` | `not_found` (404, identical for unknown, revoked and expired); 429 |
| `GET /api/health` | `200 {ok: true}` | |
| `GET /api/boards` | `200 {boards: [{id, title, role, owner, version, elementCount, bytes, createdAt, updatedAt}]}`, owned and member boards | 401 |
| `POST /api/boards {title?, document}` | `201` board summary, version 1 | as `POST /api/shares`; `board_limit_reached` / `storage_limit_reached` (409) |
| `GET /api/boards/:id` | `200` summary plus `realtimeClock` and `document` | `not_found` (404) for boards the user cannot see |
| `PUT /api/boards/:id {document, baseVersion}` | `200` summary with the new version (editor or owner) | `version_conflict` (409, with `currentVersion` in the error); `insufficient_role` (403); 404; as POST |
| `DELETE /api/boards/:id` | `204` (owner); closes the room | 403, 404 |
| `GET /api/boards/:id/versions` | `200 {versions: [{id, version, createdAt, createdBy}]}`, newest 50 | 404 |
| `GET /api/boards/:id/versions/:versionId` | `200 {id, version, createdAt, document}` | 404 |
| `GET /api/boards/:id/members` | `200 {role, owner: {userId, username}, members: [{userId, username, role, createdAt}]}` | 404 |
| `POST /api/boards/:id/invitations {username, role}` | `202 {accepted: true}` for every well-formed request, known username or not (owner) | `invalid_role`, `invalid_field` (400), 403, 404, 429 |
| `PATCH /api/boards/:id/members/:userId {role}` | `200 {userId, role, createdAt}` (owner); revokes the user's room connection | 400, 403, 404 |
| `DELETE /api/boards/:id/members/:userId` | `204` (owner, or the member leaving); revokes the room connection | 403, 404 |
| `GET /api/invitations` | `200 {invitations: [{id, boardId, boardTitle, role, invitedBy, createdAt, expiresAt}]}`, the caller's pending ones | 401 |
| `POST /api/invitations/:id/accept` / `decline` | `200 {boardId, role}` / `204`; marks the notification read | 404 (not yours, answered, expired, or board deleted) |
| `GET /api/notifications` | `200 {unread, notifications: [{id, kind, payload, createdAt, readAt}]}`, newest 100 | 401 |
| `POST /api/notifications/read {ids}` | `200 {updated}`, only the caller's | `invalid_field` (400) |
| `GET /api/boards/:id/comments` | `200 {comments: [{id, elementId, author, mine, body, createdAt, editedAt, resolvedAt}]}` | 404 |
| `POST /api/boards/:id/comments {elementId?, body}` | `201` comment (commenter or above) | `invalid_field` (400), 403, 404, 429 |
| `PATCH /api/comments/:id {body?, resolved?}` | `200` comment; body by the author, resolved by any commenter or above | `not_author`, `insufficient_role` (403), 404 |
| `DELETE /api/comments/:id` | `204` (author or board owner) | `not_author` (403), 404 |
| `POST /api/boards/:id/ticket` | `200 {ticket}`, 60-second room ticket; owners get role `editor` | 404, 429, `realtime_unavailable` (503) |
| `GET`/`PUT /api/internal/realtime/boards/:boardId` | Worker only, signed with `WRITEBACK_SECRET` (docs/realtime.md) | 401 bad signature, 404 missing, 410 deleted |
| `POST /api/count {event, page}` | `204`; also `204` and nothing stored for `Sec-GPC: 1` / `DNT: 1` | `invalid_field` (400), 413 over 1 KB, 429 |
| `POST /api/errors {message, source?, line?, column?, stack?, page?, release?}` | `204`, redacted and deduplicated ([operations.md](operations.md)) | `invalid_field` (400), 413 over 48 KB, 429 |

Other failures: `503 service_unavailable` when the database cannot be reached, `500 internal_error` for anything unexpected. Neither includes a stack, query, path, address or version; the details go only to the private log under the same request id.

Cloud board rules: a non-member gets the same 404 as a missing board on every route. Every accepted write (a client `PUT`, a create, a realtime write-back) stores a `board_version` row and keeps the newest 50. Restoring a version is a normal `PUT` of its document, so it becomes a new version. A comment reply is a new comment in the same thread (the board, or one element): earlier participants who can still see the board get a `comment_reply` notification. Invitations expire after 14 days; pending ones are never listed back to the inviter, because such a list would show which usernames exist (the 202 alone would not). A write-back whose `clock` is not greater than `board.realtime_clock` changes nothing.

Notes for the client: `title` on create defaults to the board's own title. `expiresAt` is an ISO date within a year, or `null` for no expiry. Revoking clears the stored document and keeps the row so the list can show it as revoked.

### Limits

| Limit | Value |
|---|---|
| Board JSON (shares and cloud boards), measured after canonical validation | 4 MiB, the realtime room's `MAX_DOCUMENT_BYTES`. Validation writes every element's full style, about 540 bytes for a plain rectangle, so roughly 7,700 plain shapes fit; the 20,000-element limit is checked first but cannot be reached with plain shapes within 4 MiB. |
| Cloud boards per account | 100 boards and 100 MB of current documents (versions not counted) |
| Active shares / stored bytes per account | 50 / 20 MB (revoked and expired shares do not count) |
| Sign-in | 20 per IP per 10 minutes; 10 per username per 15 minutes, across all IPs |
| Sign-up | 5 per IP per hour |
| Recovery | 10 per IP per 15 minutes; 5 per username per hour |
| Password confirmation (change, new codes, delete) | 5 per account per 15 minutes |
| Share writes | 30 per account per minute |
| Share views | 60 per IP per minute |
| Cloud board writes / comment writes | 120 / 30 per account per minute |
| Invitations | 60 per account per hour |
| Room tickets | 30 per account per minute |
| Counts / error reports | 120 / 20 per IP per minute |

## Security model

- **Passwords**: 15 to 128 characters, no composition rules, checked against Have I Been Pwned by the first five hex characters of their SHA-1 with response padding. If the service cannot be reached within 3 seconds the password is allowed and a `breach_check_unavailable` security event is recorded. Stored as scrypt (N=2^17, r=8, p=1, 16-byte salt, 64-byte key), parameters in the stored string, compared with `timingSafeEqual`.
- **Enumeration**: sign-in and recovery return the same error for an unknown username, and sign-in verifies against a dummy hash so both take the same time (tested). Sign-up must say when a username is taken, or nobody could pick one; that answer is rate limited per IP, and reserved names look the same as taken ones.
- **Sessions**: a random 32-byte token in `__Host-fieldline_session` (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain); the database holds only its SHA-256. 30 days absolute, 7 days idle, a fresh token at every sign-in, all revoked by a password change or a recovery.
- **Recovery codes**: 10 codes of 80 bits, shown once, stored as SHA-256 (they are random, so a slow hash adds nothing), each usable once.
- **CSRF**: same-origin `Origin` plus `Content-Type: application/json` on every state-changing request, on top of SameSite=Lax.
- **Authorization**: every share query filters by the session's user id; another user's share is indistinguishable from a missing one.
- **Headers on every API response**: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, HSTS, `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-store`; no `X-Powered-By`.

## Logging

One JSON line per request on stdout: `requestId`, `method`, `route` (the route pattern, never the URL or query), `status`, `durationMs`, `category` (for example `signin_failure`, `csrf_rejected`, `rate_limited`, `not_found`), `userId`. Unexpected errors add a line with the error name, its SQLSTATE or system code and stack frames, without the message (driver messages can quote row values). Never logged: passwords, session or share tokens, recovery codes, usernames, IP addresses, board contents, request bodies. Security events also go to the `security_event` table with the keyed IP hash only, and are kept 90 days. About one sign-in in a hundred also deletes finished rate-limit windows, dead sessions and events past retention (`server/maintenance.ts`), because there is no scheduler.

## Tests

```sh
pnpm check:types      # tsc over server/, api/, tests/api/
pnpm test:api         # all six suites; the database suites skip with a reason when no URL is set
```

`pnpm test:api` reads `.env.test.local` if it exists (git-ignored). Create it from the main checkout, which holds the `.vercel` link: `vercel env pull <path>/.env.test.local --environment=development`. The development environment points at the same Neon database as production, so each database suite creates its own schema `fieldline_test_<random>`, sets it as the connection's `search_path` at connection startup (the public schema is not on the path at all), applies the real migrations into it with foreign keys re-pointed from `"public"` to that schema, and drops it with `CASCADE` in `after()`, also when tests fail. A run killed with SIGKILL can leave a `fieldline_test_*` schema behind; drop it by name.

`scripts/check-deps.js` scans every tracked file for credential-like strings. A test that needs an obviously fake credential (to prove it never leaks) ends that line with the comment `secret-scan: fake`; nothing else skips the scan.

CI runs `pnpm check:types` and `pnpm test:api` without a database, so the `units` and `http` suites run there (including the write-back signature checks) and `auth`, `shares`, `boards` and `collab` are reported as skipped. CI has no database secret on purpose; run the full suite locally, or against a Neon branch, before merging server changes.
