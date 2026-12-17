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
  PQSB mainnet spends from the PQSB paper are seeded in a D1 registry and marked `verified`;
  heuristic hits are marked `candidate`. A block page can scan a block page by page on demand,
  and a cron trigger scans the mempool tip and walks the chain from the stored cursor.
- **PQSB hub**: what PQSB is, the security-level tables of both constructions, what a level does
  and does not mean, the registry and the detection method.
- **Savant explain**: on a transaction page, one click sends the whole transaction (every script
  hex, opcode counts, PQSB fingerprint) to SubQ Savant and shows its explanation. Cached per
  txid in D1. Needs the `SUBQ_API_KEY` secret.

PQSB detections are **heuristic fingerprints**, not the official verifier. The PQSB repository's
`qsb2 scan` needs a Bitcoin Core node and the consensus library; the edge cannot run those, so
this explorer never calls a candidate a quantum-safe spend. Only rows from the paper are
`verified`.

## Stack

| Layer | Choice |
|---|---|
| Frontend | React 19 + TypeScript + Vite, plain CSS (dark explorer theme) |
| API | Cloudflare Worker (TypeScript), same origin `/api/*` |
| Static assets | Workers static assets binding (`dist/`) |
| Database | Cloudflare D1 (PQSB registry + scan cursor) |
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
- `GET /api/mempool[/fees|/projection]`
- `GET /api/lightning/stats`, `/api/lightning/rankings/<connectivity|liquidity>`, `/api/lightning/search?q=`, `/api/lightning/node/<pubkey>`
- `POST /api/tx/broadcast` with `{hex}` (broadcasts a signed transaction)
- `GET /api/address/<address>[/txs?start=|/utxo]`
- `GET /api/search?q=`
- `GET /api/pqsb/known`, `/api/pqsb/stats`, `/api/pqsb/tx/<txid>`, `/api/pqsb/scan?block=<hash>&start=<n>`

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

## Local development

```bash
npm install
npx wrangler d1 migrations apply pqsb-explorer --local
npm run build
npx wrangler dev --port 8788        # serves dist + API + cron locally
# in another terminal, for the frontend dev server with HMR:
npm run dev                         # vite, proxies /api to 127.0.0.1:8788
```

Tests and checks:

```bash
npm test          # vitest: detector + search classifier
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
