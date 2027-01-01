# Operations

How Fieldline is watched, measured, backed up and rolled back. Server and API details: [server.md](server.md). Deploys: [deploy.md](deploy.md).

| Piece | Where | Runs |
|---|---|---|
| Anonymous daily counts | `POST /api/count`, `server/ops.ts`, client `src/app/count.js`, `site/count.js` | On page loads and a few product events |
| Client error reports | `POST /api/errors`, `server/ops.ts`, `server/redact.ts`, client `src/app/error-report.js` | On uncaught errors in the browser |
| Reading both | `pnpm counts`, `pnpm counts --errors` (`scripts/counts.js`) | By hand |
| Uptime checks | `.github/workflows/uptime.yml` | Every 15 minutes |
| Backups | Cloudflare Worker `fieldline-backup` in `backup/` | Nightly, 03:15 UTC |
| Restore drill | `scripts/backup-restore.js` | Monthly, by hand |
| Load test | `ops/k6/api.js` against `ops/k6/serve-test-app.ts` | By hand, local only |
| Visual regression | `scripts/visual-check.js`, baselines in `tests/visual/`, `.github/workflows/visual.yml` | On every push and pull request |

## Service level objectives

| Objective | Target | Measured by |
|---|---|---|
| Site availability (`/`, `/app`, `/pricing`, `/api/health`, `/api/auth/session`) | 99.5% per calendar month | The uptime workflow. One failed check counts as 15 minutes down. |
| API latency | p95 under 500 ms per route, per day | `durationMs` in the request log lines (Vercel runtime logs), grouped by `route` |
| Client errors | No fingerprint above 100 occurrences a day | `pnpm counts --errors` |

**Error budget.** 0.5% of a 30-day month is 216 minutes, about 14 failed uptime checks. While more than half the month's budget is left, ship normally. Once half is spent, every deploy needs a preview verified on a phone and a desktop first. Once it is all spent, ship only fixes for reliability until the month ends. A week where API p95 breaks 500 ms on any route gets the same treatment as a spent budget for that route.

## What is logged and kept

| Data | Where | Contents | Kept for |
|---|---|---|---|
| Request log | Vercel runtime logs (stdout) | `requestId`, method, route pattern, status, `durationMs`, category, `userId` (null for counts and error reports) | As long as the Vercel plan keeps runtime logs; no copy is made |
| Unexpected server errors | Vercel runtime logs | Same `requestId`, error name, SQLSTATE or system code, 7 stack frames, never the message | As above |
| `security_event` | Postgres | Category, user id, keyed hash of the IP | 90 days |
| `daily_count` | Postgres | UTC day, event, page, count. Nothing else. | Indefinitely (anonymous totals) |
| `client_error` | Postgres | First seen, UTC day, release, page, redacted message and stack, count, fingerprint | 30 days |
| Count and error rate limits | Postgres `rate_limit`, key `ops:count:<hmac>` / `ops:error:<hmac>` | Keyed hash of the IP, window start, count | Deleted by the first cleanup run more than 10 minutes after the window started |
| Backups | R2 bucket `fieldline-backups` | Encrypted export and its manifest | 30 days (bucket lifecycle rule) |

Cleanup (`server/maintenance.ts`) has no scheduler: about one request in a hundred to sign-in, `/api/count` and `/api/errors` runs it. On a site with visitors that is every few minutes; on an idle site rows wait until the next visit.

Every log line of a failed request carries the `requestId` returned to the client in `X-Request-Id` and in the error body, so a user's report of a request id finds both lines (tested in `tests/api/ops-units.test.ts`).

## Anonymous counts

`POST /api/count {event, page}` with `event` one of `page_view`, `editor_open`, `signup`, `share_created` and `page` one of the site's routes or `/app` (`COUNT_PAGES` in `server/ops.ts`; a test fails if it drifts from the pages in `site/`). It increments one `daily_count` row per UTC day, event and page.

- No cookies read, no IP, user agent or identifier stored or logged. The route is registered before the session middleware, so even a signed-in visitor's count is not linked to the account.
- `Sec-GPC: 1` or `DNT: 1`: answered `204` and dropped before anything is stored, including the rate-limit key.
- Rate limit: 120 per IP per minute. The key is an HMAC of the IP with `FIELDLINE_SECRET`.
- Anything outside the allow-list gets `400 invalid_field`; bodies over 1 KB get `413`.
- Sent from: every website page (`page_view`, `site/count.js`, added by the page template in `scripts/build-site.js`), `src/main.js` (`editor_open` once per editor load), the sign-up form (`signup` after the account is created) and the share dialog (`share_created` after a hosted link is created). `src/main.js` also starts the error reporter with the `sw-manifest.js` version as the release; `app.html` loads `sw-manifest.js` for that. All of it is checked end to end in `tests/api/ops-client.test.ts`.
- The client sends with `navigator.sendBeacon` and a Blob typed `application/json`. That type makes it a same-origin CORS request, so the browser sends the real `Origin` and the server keeps one CSRF rule for every POST (see gotchas). It skips localhost, `file:` pages, Do Not Track and Global Privacy Control, never throws and never logs to the console. Verified in Chromium (`tests/api/ops-client.test.ts`) and by hand in Firefox.

`pnpm counts` prints the last 14 days (`--days 30` for more) from `DATABASE_URL_UNPOOLED` or `DATABASE_URL`, read-only. Use the development environment file: `vercel env pull .env.local --environment=development --scope dawit7` in the main checkout.

## Client error reports

`POST /api/errors {message, source, line, column, stack, page, release}`. Before storing, the server:

- keeps only the origin and path of URLs (query strings and fragments go, including `#/s/<token>` and `#/v/<data>` share links), and replaces `file://` and extension URLs;
- replaces share and session tokens (long mixed letter and digit runs), recovery codes (`xxxx-xxxx-xxxx-xxxx`, with or without dashes), email addresses and absolute local paths (`/home`, `/Users`, `C:\`, `~/`);
- caps the message at 500 characters, the stack at 20 lines and 4,000 characters, the source at 300; maps unknown pages to `other` and odd release names to `unknown`; rejects bodies over 48 KB;
- fingerprints release, message (digits ignored) and the top three frames; the same fingerprint on the same UTC day increments `count` instead of adding a row. At 1,000 distinct fingerprints in a day new ones stop being added; known ones still count.

Rate limit: 20 per IP per minute. The client reports at most 5 errors per page load, skips cross-origin `Script error.`, reports only the kind of non-Error rejection values (they could hold board content), and strips query strings and hashes before sending.

`pnpm counts --errors` lists the top 25 fingerprints of the last 7 days.

## Uptime checks

Every 15 minutes (and on demand from the Actions tab) the workflow fetches:

| Path | Expected |
|---|---|
| `/` | 200 with `<title>Fieldline:` |
| `/app` | 200 with `src/main.js` |
| `/pricing` | 200 with `<title>Pricing` |
| `/api/health` | 200 with `"ok":true` |
| `/api/auth/session` | 401 with `"code":"unauthorized"` (a multi-segment API path: that routing broke once while `/api/health` worked) |

Each path gets a second try 20 seconds after a failure. If any still fails, the run fails and an issue labelled `outage` is opened, or the open one has its body updated (no comment per run, so no notification storm). The first healthy run comments and closes it. It needs no secrets: it uses the workflow's own token with `issues: write`.

GitHub runs scheduled workflows only from the default branch, can delay them by several minutes under load, and disables them after 60 days without repository activity. Treat the 15 minutes as approximate.

## Incident steps

1. **Confirm.** Open the failing URL yourself. Check the `outage` issue for which paths fail and since when.
2. **Scope.** `vercel ls fieldline --scope dawit7` shows what deployed last. Runtime errors: Vercel dashboard, or filter the logs for `unhandled_error` and read the `requestId`, `name` and `code`. Database: the Neon console status and the 503 `service_unavailable` rate.
3. **Mitigate first.** If the last deploy caused it, roll back (below), then investigate. If Neon is down, the editor still works offline; only accounts and hosted shares fail with 503.
4. **Fix** on a branch, verify the preview URL, promote.
5. **Write down** the cause in `docs/gotchas.md` if it is a trap someone could fall into again.

## Rollback

```sh
vercel ls fieldline --scope dawit7                  # find the last good deployment URL
vercel rollback <deployment-url-or-id> --scope dawit7
vercel promote <deployment-url-or-id> --scope dawit7  # undo the rollback once fixed
```

Rollback changes only code. A migration that already ran stays; every migration must work with the previous deployment's code for that reason. Data problems are restored from backups (below), only with Dawit's confirmation.

## Backups

### How it works

The Worker `fieldline-backup` (`backup/`) runs at 03:15 UTC:

1. Connects to Neon with `@neondatabase/serverless` over WebSocket (a `Client`, created and closed inside the run, as the driver requires on Workers).
2. Exports every table of the `public` schema in **one `REPEATABLE READ, READ ONLY` transaction**, so all tables come from one snapshot, as JSON Lines: one `{"t": "<table>", "r": <row>}` per row, rows produced by Postgres `row_to_json`. It also reads the latest row of `drizzle.__drizzle_migrations`.
3. Compresses with gzip and encrypts with WebCrypto only (verified in workerd 1.20261217.1, which the tests run on): a fresh X25519 key pair per backup, ECDH with the recipient public key, HKDF-SHA256 to a 256-bit key, AES-256-GCM. The Worker holds no key that can decrypt any backup.
4. Uploads `nightly/<YYYY-MM-DDTHHMMSSZ>.flbk` (R2 also checks the SHA-256 on upload), reads it back and compares size and SHA-256. On a mismatch it deletes the object and fails.
5. Writes `nightly/<same>.manifest.json` unencrypted, then the same manifest as `latest.manifest.json` (wrangler cannot list a bucket, so the drill starts there). A backup without a manifest is incomplete.

Envelope (`backup/src/envelope.js`):

| Offset | Bytes | Field |
|---|---|---|
| 0 | 8 | `FLBACKUP` |
| 8 | 1 | version, `1` |
| 9 | 32 | ephemeral X25519 public key, raw |
| 41 | 16 | HKDF salt |
| 57 | 12 | AES-GCM IV |
| 69 | rest | ciphertext, then the 16-byte GCM tag |

HKDF info is `fieldline-backup/v1` followed by the ephemeral and recipient raw public keys. The 69 header bytes are the GCM additional data, so a changed header fails decryption.

Manifest fields: `format`, `version`, `createdAt`, `object`, `migration` (`{hash, createdAt}` of the last applied migration), `tables` (`[{name, rows}]`), `plaintextBytes`, `plaintextSha256`, `ciphertextBytes`, `ciphertextSha256`, `recipientKeySha256`. No row data.

Limits: the export is built in memory, and Workers get 128 MB. Past roughly 30 MB of table data, switch the export to cursor batches and a streaming upload. Failures are logged as `backup.failed` with the stage and error class, never the connection string; with observability enabled they show in the Cloudflare dashboard, and the cron run shows as failed.

### Setup and deploy (the coordinator deploys after review)

Already done: R2 bucket `fieldline-backups` with a 30-day expiry rule, and the recipient key pair. The public half is baked into `backup/wrangler.toml` as `RECIPIENT_PUBLIC_KEY`, and belongs in `backup/recipient.pub.pem` too (the commit guard refuses `.pem` files, so Dawit commits that file himself).

```sh
cd backup
pnpm install --frozen-lockfile
pnpm test                                    # builds the bundle, runs the workerd tests (the Postgres one needs ../.env.test.local)
pnpm exec wrangler secret put DATABASE_URL   # paste the Neon direct (unpooled) URL
pnpm run deploy                              # wrangler deploy: the Worker, its cron and the R2 binding
```

After the first night: `pnpm exec wrangler r2 object get fieldline-backups/latest.manifest.json --file latest.manifest.json --remote` and check the date, table list and row counts.

Changing the recipient key: replace `backup/recipient.pub.pem`, paste the same PEM into `RECIPIENT_PUBLIC_KEY` in `wrangler.toml` (a test checks they match), deploy. Older backups still need the older private key until they expire after 30 days.

### Key custody

- The private key lives at `~/Documents/secrets/fieldline/backup-x25519.pem` on Dawit's machine, nowhere else online: not in the repository, not in Cloudflare, not in Vercel.
- Keep a second copy offline (an encrypted USB drive or a printed copy of the PEM in a safe place). Losing the only copy makes every backup unreadable.
- Check the copy during the monthly drill: run the drill with the offline copy every few months.

### Monthly restore drill

```sh
cd backup
pnpm exec wrangler r2 object get fieldline-backups/latest.manifest.json --file ../drill.manifest.json --remote
node -p 'require("../drill.manifest.json").object'                                  # nightly/<stamp>.flbk
pnpm exec wrangler r2 object get fieldline-backups/nightly/<stamp>.flbk --file ../drill.flbk --remote
cd ..
node --env-file=.env.local scripts/backup-restore.js drill.flbk --key ~/Documents/secrets/fieldline/backup-x25519.pem --drop
rm drill.flbk drill.manifest.json
```

The script decrypts, checks both hashes and every table's row count against the manifest, creates `fieldline_restore_<random>`, applies the migrations up to the backup's migration into it, loads every table (parents before children, identity sequences reset), compares row counts again, and with `--drop` removes the schema. It all runs in one transaction, so a failure leaves nothing behind. It never prints key material. Exit code 0 means every count matched. It reads the private key only from the path given.

The drill writes a temporary schema into the production database (development shares it) and never touches `public`. Without `--drop` the schema stays for inspection; drop it by name afterwards.

A real recovery (restoring into `public`, or into a new Neon database) is a production data change: restore into a schema as above, inspect it, and switch over only with Dawit's confirmation.

## Load test

`ops/k6/api.js` runs four scenarios for 60 seconds: health (20/s), counts (10/s, spread over 250 IPs), unknown share views (5/s, expects 404), and sign-in failures from one IP (2/s, expects 401 until the per-IP limit, then 429). It refuses any host that is not local.

```sh
node --experimental-strip-types --env-file=.env.test.local ops/k6/serve-test-app.ts   # port 4181, fresh test schema, dropped on Ctrl-C
k6 run ops/k6/api.js                       # or -e SCALE=0.4 -e DURATION=30s -e BASE_URL=http://127.0.0.1:4182
```

Results on 2027-01-01 (k6 2.4.0, the app on this laptop, Neon in us-east-1 about 220 ms away per query, test pool of 4 connections, test scrypt cost):

| Run | Requests | Checks | Health p95 | Count p95 | Share 404 p95 | Sign-in p95 | Sign-in 401 / 429 | Dropped |
|---|---|---|---|---|---|---|---|---|
| Full rate (`SCALE=1`) | 1,743 | 100% | 7.0 ms | saturated | saturated | saturated | 20 / 76 | 480 |
| `SCALE=0.4` | 898 | 100% | 7.4 ms | 1.76 s | 1.55 s | 2.31 s | 20 / 39 | 3 |

What this shows:

- **Rate limiting works under load.** Exactly 20 sign-in failures got 401 from one IP, every later one 429, no other status, no 5xx anywhere.
- **The app adds almost nothing**: health, which skips the database, stays under 8 ms at p95.
- **The database numbers measure distance, not the app.** A count is two round trips (rate limit, then upsert), so about 440 ms from here before any queueing; at full rate four connections at 220 ms each cannot carry the load and requests queue (p95 over 9 s overall). On Vercel (`iad1`, next to Neon's `us-east-1`) a round trip is a few milliseconds. The 500 ms p95 objective has to be checked from production logs (`durationMs`), not from this laptop.

## Visual regression

`node scripts/visual-check.js` serves the site with `scripts/serve.js` on port 4182 and screenshots, in Chromium at 390×844 and 1440×900, light scheme, reduced motion, animations off: the landing page (full page), a new empty board in `/app`, the library with one board, and `/templates/flowchart` (full page). Each is compared pixel by pixel with `tests/visual/<platform>/` using the dependency-free PNG decoder in `scripts/png.js`: a pixel counts as changed when any channel moves by more than 32, and a screen fails when more than 0.1% of its pixels change or its size changes. Diffs (changed pixels in red) go to `test-results/visual/`.

Baselines are per platform (`<os id>-<browser binary>`), because system fonts render differently per OS. Committed: `tests/visual/arch-chromium/` (8 screens, from feat/v1 at 10472d4 plus this branch's unwired scripts). Two runs on an unchanged build differ by 0.000%; a 0.02em letter-spacing change on the landing headline fails at 0.28% and 0.36%.

After an intended UI change: `node scripts/visual-check.js --update`, look at the new PNGs, commit them with the change.

The CI job runs on `ubuntu-google-chrome`, which has no baselines yet. Until they exist the job only reports (a warning) and uploads its screenshots as the `visual-results` artifact. To turn the gate on: download that artifact from a run on `main`, review the 8 PNGs, commit them to `tests/visual/ubuntu-google-chrome/`.
