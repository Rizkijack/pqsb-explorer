# PQSB Explorer

A Bitcoin block explorer with a PQSB lens, deployed on Cloudflare Workers. Built for the
Contextmaxxing Competition (SubQ Savant), using the PQSB research from Espresso Systems as the
subject.

Live: https://pqsb-explorer.0xjustshrimp.workers.dev

## What it does

- **Full explorer**: latest blocks, block detail with paginated transactions, transaction detail
  (inputs, outputs, fee, virtual size, OP_RETURN decode, raw hex), address pages (balance,
  transactions, UTXOs), mempool view (fee ladder, projected blocks, fee histogram), mining view
  (difficulty adjustment, pool shares with bars, hashrate estimate with 3-day sparklines) and a
  unified search box.
- **Lightning explorer**: public-gossip snapshot (nodes, channels, capacity, fee rates),
  top nodes by connectivity and by capacity, node search and node detail pages.
- **Broadcast & preview tool**: paste a signed raw transaction, decode it locally
  (inputs/outputs, addresses, txid/wtxid, weight, fee from prevouts) and only broadcast after
  an explicit confirmation.
- **PQSB lens**: every transaction is fingerprinted against the script shapes of PQSB locks
  (SegWit P2WSH with oversized witness scripts, or bare legacy scripts around 10 kB). Known
  PQSB mainnet spends from the PQSB paper are seeded in a D1 registry and marked `paper verified`;
  heuristic hits are `candidate`. A review queue supports under-review/false-positive states with
  notes/reviewer/timestamps, while active candidate stats exclude false positives. A block page can
  scan a block page by page on demand, and a cron trigger scans the mempool tip and walks the chain
  from the stored cursor. Every attempt records D1 telemetry (run status/duration/work/errors and
  per-block progress), visible on the auto-refreshing `/pqsb/scanner` dashboard.
- **PQSB hub**: what PQSB is, the security-level tables of both constructions, what a level does
  and does not mean, the registry, the detection method and a link to scanner telemetry.
- **Savant explain + scoped Q&A**: transaction, block, address and PQSB-candidate views expose deterministic
  evidence panels and an Ask Savant box. One click sends the scope's bounded long context (script hex, opcode
  counts, block stats, sampled address history or PQSB fingerprint bytes) to SubQ Savant. Evidence works without
  an API key; generation needs `SUBQ_API_KEY`. Explanations and answers are cached in D1 per network, scope,
  subject, context version and (for Q&A) question hash. Address AI is explicit-click only and sends a bounded
  sample, never the full history.

PQSB detections are **heuristic fingerprints**, not the official verifier. The PQSB repository's
`qsb2 scan` needs a Bitcoin Core node and the consensus library; the Worker never executes qsb2.
Paper provenance remains a separate `paper verified` label. External verification is optional and
only appears when an admin invokes the configured qsb2 sidecar and it returns a txid-matched
`verified: true`. Manual false positives remain visible in the review queue with reviewer,
note and timestamps, and do not count as active candidates. External verification attempts are
kept in the append-only audit table.

## Stack

| Layer | Choice |
|---|---|
| Frontend | React 19 + TypeScript + Vite, plain CSS (dark explorer theme) |
| API | Cloudflare Worker (TypeScript), same origin `/api/*` |
| Static assets | Workers static assets binding (`dist/`) |
| Database | Cloudflare D1 (PQSB registry + scan cursor + network/scope-aware Savant cache) |
| Cache | Workers Cache API for upstream responses (no KV write budget) |
| Cron | Worker cron trigger every 10 minutes (`*/10 * * * *`) |
| Upstream | mempool.space Esplora (`/api`), fallback blockstream.info Esplora; mempool.space v1 for fees/mining/price |

One Worker project serves the SPA, the JSON API, the cron and the D1 binding. Layout:

```
worker/          Worker: router, upstream cache, PQSB detector, D1 helpers
src/             React app: pages, components, lib
migrations/      D1 schema + seeded known PQSB spends
test/            vitest: PQSB detector and search classifier
scripts/shots.mjs  Playwright screenshots for design review
```

## API

The full list is in `/api-docs` in the app. Main groups:

- `GET /api/network`, `/api/price`, `/api/mining`
- `GET /api/blocks[?start=]`, `/api/block/<height|hash>`, `/api/block/<hash>/txs?start=`
- `GET /api/tx/<txid>[/status|/hex]`, `/api/recent`
- `GET /api/tx/<txid>/lifecycle` (read-only tracked state/events; 404 with
  `tracked:false` before tracking, never writes)
- `POST /api/tx/<txid>/track` (explicit tracking; per-IP quota and 429 +
  `Retry-After` when limited)
- `GET /api/mempool[/fees|/projection]`
- `GET /api/mempool/history?range=<1h|6h|24h|7d|30d>&limit=<1-2000>` returns
  `{network, range, limit, points}` (default `24h`/`720`, range fallback and
  limit clamping are enforced by `worker/history.ts`)
- `GET /api/lightning/stats`, `/api/lightning/rankings/<connectivity|liquidity>`, `/api/lightning/search?q=`, `/api/lightning/node/<pubkey>`
- `POST /api/tx/broadcast` with `{hex}` (broadcasts a signed transaction)
- `GET /api/address/<address>[/txs?start=|/utxo]`
- `GET /api/search?q=`
- `GET /api/ai/config`, `GET /api/ai/evidence?scope=...&subject=...`
- `GET|POST /api/ai/explain` and `GET|POST /api/ai/ask` (scoped; legacy `?txid=` / `{txid}` still works)
- `GET /api/pqsb/known`, `/api/pqsb/stats`, `/api/pqsb/tx/<txid>`, `/api/pqsb/scan?block=<hash>&start=<n>`
- Scanner telemetry: `GET /api/pqsb/scan/state`, `/api/pqsb/scan/runs?limit=&source=&status=`,
  `/api/pqsb/scan/blocks?height=&limit=`
- Public read-only review: `GET /api/pqsb/review`, `/api/pqsb/review/config`, `/api/pqsb/review/<txid>`,
  `/api/pqsb/tx/<txid>/verifications`
- Admin review mutations: `POST /api/pqsb/admin/review` and `POST /api/pqsb/admin/verify` with the
  `x-pqsb-admin-token: $PQSB_ADMIN_TOKEN` header
- Alert rules: `POST /api/alerts/rules`, then `GET|PATCH|DELETE /api/alerts/rules/<id>` and
  `.../events` with `Authorization: Bearer <rule token>`. Test delivery is
  `POST /api/alerts/rules/<id>/test`; admin cleanup is
  `POST /api/alerts/admin/cleanup?includeDisabled=1&limit=<n>` with
  `x-pqsb-admin-token` (or `x-alert-admin-token` when `ALERT_ADMIN_TOKEN` is set).
- Anonymous paid/write endpoints return `429` with `Retry-After` when their
  D1-backed fixed-window quota is exhausted.

Responses are pass-through Esplora JSON (plus `x-cache: HIT|MISS|STALE`), or normalized
`{error, detail}` JSON for failures.

## PQSB detection

`worker/pqsb.ts` counts opcodes in scripts and scores two shapes:

- **SegWit**: a witness whose last item is a 1.5-3.7 kB script with either many `OP_CHECKSIG`
  blocks + `OP_2DROP` + `OP_RIPEMD160`/`OP_CODESEPARATOR`, or a pool-clearing shape
  (`OP_2DROP >= 20`, `OP_CODESEPARATOR >= 3`, 20+ witness items).
- **Legacy**: a bare 9,000-10,100 byte script in an output or in the prevout being spent, with
  signature/`OP_CODESEPARATOR` opcodes.

A 32-byte `OP_RETURN` nonce output raises confidence. The detector was checked against the four
PQSB spends published in the paper (three SegWit, one legacy): all four match as `strong`.

## PQSB review and optional qsb2 verification

`/pqsb/review` is the mainnet review queue. It is public for reads; writes require
`x-pqsb-admin-token`. The server-side `PQSB_ADMIN_TOKEN` is required for every mutation: an
unconfigured server returns 503, while a missing/wrong caller token returns 401/403. The browser
keeps the entered token in React memory only (no localStorage, cookies, URL or bundle).

Review state is stored separately from provenance:

- `pqsb_tx.verified` means **paper verified**. Review fields are `review_status`
  (`candidate`, `under_review`, `false_positive`), `review_note`, `reviewer`, `reviewed_at` and
  `review_updated_at`.
- `pqsb_verifications` is append-only (database triggers reject update/delete) and stores qsb2
  method, status, verifier version, evidence/error JSON and timestamp. Only a valid sidecar
  response with `verified: true` creates `externally_verified`.
- False positives remain queryable via `status=false_positive`/`status=all`, but active candidate
  counts and default queue reads exclude them.

External verification is intentionally optional. Set `QSB_VERIFIER_URL` to the sidecar's HTTPS
endpoint (HTTP is allowed only for localhost) and, if required, `QSB_VERIFIER_TOKEN` as its bearer
token. The URL is environment-only; requests cannot supply a URL and redirects are not followed.
The Worker fetches the raw mainnet transaction server-side, POSTs
`{txid, network: "mainnet", rawHex}`, enforces a 10 s timeout and 64 KiB response limit, validates
the JSON shape and txid, and records evidence/errors. If the sidecar is unconfigured or fails, the
heuristic/paper state is unchanged and the API returns an honest 503/502/504. The Worker does not
run qsb2 or Bitcoin Core consensus verification itself.

## Scanner telemetry

`worker/pqsbScanner.ts` records operational state for both scan paths:

- `pqsb_scan_runs` stores source (cron/on-demand), start/finish/duration, status
  (`running`, `ok`, `partial`, `error`), scanned blocks/transactions, candidate hits and a bounded
  error string. Finished runs are pruned to the newest 200.
- `pqsb_scan_blocks` stores one row per height: hash, total/scanned transactions, hits, first/last
  scan, latest error and next transaction start. Re-scanning cannot reduce recorded coverage; a
  different hash starts fresh progress.
- `/api/pqsb/scan/state`, `/api/pqsb/scan/runs` and `/api/pqsb/scan/blocks` expose this telemetry
  with validated/bounded query parameters. `/pqsb/scanner` auto-refreshes the same data and keeps
  loading, empty and error states.
- Telemetry is D1-only and best-effort, so it adds no Esplora subrequests and cannot break the
  free-tier scan budget. A confirmed transaction first seen in the mempool gets its
  block height/hash/time filled in without touching source, paper verification or review fields.
- Empty pages before the block's expected `tx_count` are errors, not end-of-block: the cursor is
  preserved for retry and the block row records the error. On-demand scans only accept `start=0`
  or the exact stored contiguous `next_start`; arbitrary starts return 400 and can never mark an
  unread prefix as scanned.

## Alerts

`/alerts` creates address-activity, transaction-confirmation, fee-threshold and PQSB-candidate rules.
Every rule has its own random management token: creation returns it once and D1 stores only its
SHA-256 hash. Rule reads, updates, deletes, event queries and test notifications require
`Authorization: Bearer <rule token>`. The browser keeps rule ids/tokens in a versioned
`pqsb.alerts.v1` localStorage entry and states plainly that a lost token cannot be recovered.

- **Rules**: address rules use Esplora confirmed+mempool transaction lists, baseline on the first
  poll, then notify only new txids with direction derived from `vin`/`vout`. Confirmation rules fire
  once. Fee rules fire only on the `fastest > threshold` to `fastest <= threshold` edge. PQSB rules
  baseline the registry and dedupe new rows by txid.
- **Delivery**: each event is always written to the in-app inbox. Telegram is optional and only
  configured by the Worker secret `TELEGRAM_BOT_TOKEN`; real Bot API sends record
  `delivered`/`failed` with attempts and errors. Without the secret, Telegram delivery is recorded
  as `skipped`, never fabricated. There are no arbitrary caller-supplied webhooks or Web Push.
- **Security/bounds**: strict network/address/txid/chat-id/threshold validation, bounded 8 KiB
  request bodies, event queries capped at 100, 30-day event retention plus a 500-event per-rule cap,
  no wildcard CORS or token/destination logging, and no-store authenticated responses. Anonymous
  creation has a D1 fixed-window per-IP quota and a per-client active-rule quota keyed only by
  Cloudflare's `CF-Connecting-IP`. Rules expire after 30 days without token-holder activity; the
  cron skips/disables expired rules and admin cleanup deletes expired rules and their events.
  Test delivery is rate-limited per rule, and test/disabled events obey the same per-rule cap.
- **Cron**: `worker/alerts.ts` polls at most 8 enabled, unexpired rules with a
  24-subrequest/40-event budget per run, oldest-checked first, so one invocation cannot exhaust
  the Worker budget. Migration `0008_alerts.sql` adds `alert_rules`, `alert_events`, dedupe and
  retention indexes; `0009_hardening.sql` adds client quotas, expiry columns, rate-limit tables
  and history polling/retention columns.

## Mempool history hardening

`worker/history.ts` keeps public mempool snapshots and transaction lifecycle/replacement evidence.
Lifecycle rotation uses `last_polled_at`, while retention uses `last_seen`, so polling never keeps
junk alive. Unknown/dropped rows stop polling after 24 failed/missing attempts or 7 days without a
real observation, are aged by `last_seen`, and are pruned before terminal/active rows when the
5,000-row lifecycle cap is exceeded. Snapshots are retained for 30 days, lifecycle/event rows for
90 days, and unknown/dropped candidates for 7 days.

- **History API**: `GET /api/mempool/history` returns
  `{network, range, limit, points}` with chart-ready snapshot rows. An unknown range falls back to
  `24h`; `limit` is clamped to 1–2000 (default 720). The route is read-only and network-scoped.
- **Explicit lifecycle tracking**: `GET /api/tx/<txid>/lifecycle` only reads D1 and returns 404
  with `tracked:false` for an unknown txid. `POST /api/tx/<txid>/track` is the only public way to
  create the record. It uses `trackTransactionForClient`, derives its opaque client key with
  `clientKeyForRequest(request, "history")`, and returns the stored lifecycle envelope. Invalid
  txids and unknown networks are rejected before quota or upstream work. GET after POST is safe
  for refreshes and is never used as a write.
- **Quotas and retention**: tracking allows 30 requests per client per hour and 100 distinct
  tracked transactions per client, returning 429 + `Retry-After` when exhausted. Only
  `CF-Connecting-IP` is trusted; raw IPs and ownership keys are never returned. Lifecycle data
  stores txids and spent outpoints, not wallet keys, addresses or xpubs.
- **Replacement evidence limits**: disappearance from the transaction API is never enough to
  call a transaction replaced. A `replaced` state requires a different candidate spending at
  least one identical previous outpoint. Replacement searches record mempool/block
  attempted/completed/truncated/skipped state plus budget/candidate counts. A skipped source,
  truncated candidate list, failed candidate lookup or exhausted request budget leaves the
  lifecycle `unknown`; only a complete bounded search without a conflicting candidate can yield
  `dropped_candidate`. Shared outputs, addresses, amounts or timing are not evidence.
- **Cron**: the scheduler passes `CRON_GLOBAL_BUDGET.history` (10) to
  `processTrackedTransactions`, records one mainnet snapshot per run (2 calls), then runs
  `pruneHistory`. Savant cache pruning, quota pruning and bounded alert expiry/cleanup are
  D1-only maintenance.

Migrations through `0009_hardening.sql` are required: `0007_mempool_history.sql` creates
snapshots/lifecycle/events, `0008_alerts.sql` creates alert rules/events, and `0009_hardening.sql`
adds fixed-window quotas, alert expiry, lifecycle polling/evidence columns, per-client tracking
associations and retention indexes. Apply them with
`npx wrangler d1 migrations apply pqsb-explorer --local` (or `--remote` in deploy).

## Savant

`worker/savantContext.ts` builds deterministic context from real Esplora/registry data and
`worker/savant.ts` handles bounded SubQ calls, Q&A and the D1 cache. A context version is part of every
cache key; bump `SAVANT_CONTEXT_VERSION` when the evidence shape changes to invalidate old model output
without deleting it.

- **Scopes**: transaction, block (header + first 25-transaction page), address (aggregate stats + at most
  10 transaction summaries from the first page) and PQSB candidate (matched script bytes, witness items,
  opcode counts, nonce and registry state). All context is capped at roughly 120k characters with visible
  truncation labels.
- **Cache**: `ai_savant_cache` is keyed by `scope/network/subject/context version/task/question hash`.
  Migration `0004_savant_scopes.sql` copies existing `ai_explain` rows into the mainnet transaction
  scope. The runtime no longer reads unversioned `ai_explain` rows as current Savant output; it is
  only a compatibility mirror. Bumping `SAVANT_CONTEXT_VERSION` (currently 2) invalidates stale
  model output. Answer rows have age, per-subject and global caps and are pruned in bounded batches.
- **Anonymous quotas**: cache hits and evidence GETs do not consume paid-call quota. Paid cache
  misses consume per-IP ask/generation windows, and `refresh=true` additionally consumes a stricter
  refresh window. Limits and windows are configurable through `SAVANT_*_IP_LIMIT` and
  `SAVANT_*_IP_WINDOW_SECONDS`; only `CF-Connecting-IP` is trusted, never `X-Forwarded-For`.
- **Privacy**: block/transaction/PQSB evidence can load automatically. Address evidence and AI are
  explicit-click only; the panel discloses that a bounded sample is sent to SubQ. No full address history,
  xpub, labels or notes are sent by this feature.
- **Honesty**: heuristic candidates are never described as verified. Paper provenance, manual review
  and external qsb2 verification are separate dimensions in evidence and prompts; a row can be
  paper-verified, externally verified, or both without one claim contradicting another. The Worker
  does not run `qsb2` or Bitcoin Core consensus verification.
- **Configuration**: `SUBQ_API_KEY` is a Worker secret. `SUBQ_MODEL` (default `subq-savant-1.4`) and
  `SUBQ_API_BASE` (default `https://api.subq.ai/v1`) are optional vars. Without the key, evidence endpoints
  and panels still work and generation returns an honest 503.

## Local development

```bash
npm install
npx wrangler d1 migrations apply pqsb-explorer --local
npm run build
npx wrangler dev --port 8788        # serves dist + API + cron locally
# in another terminal, for the frontend dev server with HMR:
npm run dev                         # vite, proxies /api to 127.0.0.1:8788
```

For local Savant generation, copy `.dev.vars.example` to `.dev.vars` and fill in your own
`SUBQ_API_KEY`; never commit `.dev.vars`. Evidence endpoints work without it. For review mutations
set `PQSB_ADMIN_TOKEN`; the optional qsb2 sidecar uses `QSB_VERIFIER_URL` (and optionally
`QSB_VERIFIER_TOKEN`). In-app alerts work with no secrets; set `TELEGRAM_BOT_TOKEN` to enable real
Telegram delivery.

Tests and checks:

```bash
npm test          # vitest: detector, review/auth/verifier rules, Savant and search
npm run typecheck # tsc for frontend and worker
```

## Deploy

```bash
npx wrangler login
npx wrangler d1 create pqsb-explorer          # once, put database_id in wrangler.jsonc
npx wrangler d1 migrations apply pqsb-explorer --remote
npm run deploy                                # vite build + wrangler deploy
```

The worker name is `pqsb-explorer`; the first deploy creates `pqsb-explorer.<account>.workers.dev`.

## Global cron subrequest budget

The Worker is on the 50-subrequest free-tier ceiling. `worker/budgets.ts` exports the shared plan:
scanner 13 + alerts 24 + history 10 + history snapshots 2 = 49, leaving one request of headroom.
Do not run scanner (~13), alerts (24), and history at its 25-request maximum plus snapshots in the
same invocation. The scheduler passes `CRON_GLOBAL_BUDGET.history` to
`processTrackedTransactions`, records one mainnet snapshot per run (two calls: `/mempool` and
`/fees/recommended`), and uses `Promise.allSettled` plus per-task catches so one failed job does
not cancel the others. History polling and snapshot recording share the 10 + 2 allocation; no
additional network rotation is enabled. D1 quota/cache/alert cleanup does not consume upstream
subrequests. Extra history work belongs in a separate invocation or requires lowering another
allowance first.

## Notes and limits

- Upstream providers are public and rate limited; responses are edge-cached (15-3600 s by route).
- Network switch: mainnet, testnet3, testnet4 and signet via `?network=` on every API call (the UI keeps the
  choice in localStorage). The PQSB registry and the Lightning explorer stay on mainnet.
- The chain scan is budgeted for the Workers free tier (50 subrequests per invocation): one
  25-transaction block page and the mempool tip per run.
- PQSB levels are in-flight, per-try classical forgery bounds in the random-oracle model. See the
  PQSB hub for the caveats (nonce model, Grover, unaudited scripts).
- Not affiliated with Espresso Systems, Subquadratic or Blockstream.

## Competition

Entry for **The Contextmaxxing Competition** (Subquadratic, SubQ Savant).

- Deadline: **18 December 2026, 11:59 PM PT** (19 Dec 2026, 14:59 WIB)
- Prize pool: $40,000 (half cash, half SubQ API credits)
- Full criteria, categories and submission rules: vault note `Knowledge/Coding Project/SUBQHACKATHON.md`
- Official rules: https://subq.ai/contextmax/rules · Entry form: https://subq.ai/contextmax

Judged on: use of long context, technical execution, usefulness, originality.

Submission needs all three: a project built with SubQ Savant, a public X post with repo + demo +
`@subquadratic` + `#BuiltWithSavant` `#contest`, and the entry form.

Status:

- [x] Project built: PQSB Explorer (this repo)
- [x] Runs locally against live Bitcoin data
- [ ] Deployed on Cloudflare
- [ ] Demo (video or screenshots)
- [ ] X post
- [ ] Entry form
