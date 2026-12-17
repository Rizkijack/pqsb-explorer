import { Panel } from "../components/ui";

const GROUPS: { title: string; rows: [string, string, string][] }[] = [
  {
    title: "Network and market",
    rows: [
      ["GET", "/api/network", "Tip block, mempool info, recommended fees, difficulty adjustment, BTC price"],
      ["GET", "/api/tip", "Tip height and hash (drives the live refresh)"],
      ["GET", "/api/fee-estimates", "Esplora fee estimator by confirmation target"],
      ["GET", "/api/price", "BTC price in USD, GBP, EUR and more (mempool.space)"],
      ["GET", "/api/fng?limit=<n>", "Fear & Greed index history (alternative.me)"],
      ["GET", "/api/mining", "Difficulty adjustment, 24h pool shares, hashrate estimate"],
    ],
  },
  {
    title: "Blocks",
    rows: [
      ["GET", "/api/blocks", "10 newest blocks"],
      ["GET", "/api/blocks?start=<height>", "10 blocks ending at a height"],
      ["GET", "/api/block/<height|hash>", "Block header and summary"],
      ["GET", "/api/block/<height|hash>/status", "in_best_chain and next_best (reorg check)"],
      ["GET", "/api/block/<hash>/txid/<n>", "Txid at an index (0 = coinbase)"],
      ["GET", "/api/block/<hash>/txs?start=<n>", "25 transactions of a block, paginated"],
    ],
  },
  {
    title: "Transactions and mempool",
    rows: [
      ["GET", "/api/tx/<txid>", "Transaction with inputs, outputs, fee, status"],
      ["GET", "/api/tx/<txid>/status", "Confirmation status only"],
      ["GET", "/api/tx/<txid>/outspends", "Spent status of each output"],
      ["GET", "/api/tx/<txid>/hex", "Raw serialized transaction"],
      [
        "GET",
        "/api/tx/<txid>/lifecycle?events=<1-1000>",
        "Read-only tracked lifecycle and event timeline; 404 with tracked:false when not tracked (never writes)",
      ],
      [
        "POST",
        "/api/tx/<txid>/track",
        "Explicitly start/refresh public lifecycle tracking; returns {tracked, network, txid, lifecycle} and enforces per-IP quota",
      ],
      ["POST", "/api/tx/package {hexes}", "Broadcast a CPFP package (Bitcoin Core 28+)"],
      ["GET", "/api/recent", "Newest mempool transactions"],
      ["GET", "/api/mempool", "Mempool count, vsize, fees and fee histogram"],
      [
        "GET",
        "/api/mempool/history?range=<1h|6h|24h|7d|30d>&limit=<1-2000>",
        "Returns {network, range, limit, points}; default 24h/720, range fallback and limit clamping apply",
      ],
      ["GET", "/api/mempool/fees", "Recommended fees"],
      ["GET", "/api/mempool/projection", "Projected next blocks with fee ranges"],
      ["POST", "/api/tx/broadcast {hex}", "Broadcast a signed raw transaction (irreversible)"],
    ],
  },
  {
    title: "Lightning",
    rows: [
      ["GET", "/api/lightning/stats", "Latest public Lightning Network snapshot"],
      ["GET", "/api/lightning/rankings/connectivity", "Top nodes by channel count"],
      ["GET", "/api/lightning/rankings/liquidity", "Top nodes by capacity"],
      ["GET", "/api/lightning/search?q=<text>", "Search nodes by alias or public key"],
      ["GET", "/api/lightning/node/<pubkey>", "Node details: capacity, channels, sockets, location"],
    ],
  },
  {
    title: "Addresses",
    rows: [
      ["GET", "/api/address/<address>", "Chain and mempool stats for an address"],
      ["GET", "/api/address/<address>/txs?start=<last_seen_txid>", "Address transactions, paginated"],
      ["GET", "/api/address/<address>/utxo", "Unspent outputs"],
      ["GET", "/api/address/prefix/<prefix>", "Address autocomplete by prefix"],
    ],
  },
  {
    title: "Search, AI and PQSB",
    rows: [
      ["GET", "/api/search?q=<query>", "Resolve a height, block hash, txid or address"],
      ["GET", "/api/ai/config", "Whether Savant generation is configured, model name and context version (never the API key)"],
      [
        "GET",
        "/api/ai/evidence?scope=<tx|block|address|pqsb>&subject=<id>",
        "Deterministic evidence and limits; works without SUBQ_API_KEY",
      ],
      [
        "GET",
        "/api/ai/explain?scope=<...>&subject=<id>",
        "Cached Savant explanation (legacy: ?txid=<txid>); 404 if none yet",
      ],
      [
        "POST",
        "/api/ai/explain {scope, subject, refresh}",
        "Generate or regenerate an explanation (legacy: {txid, refresh}); needs SUBQ_API_KEY",
      ],
      [
        "GET",
        "/api/ai/ask?scope=<...>&subject=<id>&question=<text>",
        "Cached answer for the exact normalized question",
      ],
      [
        "POST",
        "/api/ai/ask {scope, subject, question}",
        "Ask a scoped question (1-1000 chars), grounded in the same bounded evidence",
      ],
      ["GET", "/api/pqsb/known", "PQSB registry with paper, review and external-verification states"],
      ["GET", "/api/pqsb/stats", "Active registry counts; false positives excluded and reported separately"],
      ["GET", "/api/pqsb/tx/<txid>", "PQSB fingerprint of one transaction plus its registry row"],
      [
        "GET",
        "/api/pqsb/review?status=<active|candidate|under_review|false_positive|paper_verified|externally_verified|all>",
        "Public read-only review queue with status filter",
      ],
      ["GET", "/api/pqsb/review/config", "Admin/verifier configuration state (never secrets or URLs)"],
      ["GET", "/api/pqsb/review/<txid>", "Review row plus append-only verification history"],
      ["GET", "/api/pqsb/tx/<txid>/verifications", "Append-only qsb2 verification history"],
      [
        "POST",
        "/api/pqsb/admin/review {txid,status,note,reviewer}",
        "Admin-only: candidate | under_review | false_positive; x-pqsb-admin-token header",
      ],
      [
        "POST",
        "/api/pqsb/admin/verify {txid}",
        "Admin-only: ask the configured qsb2 sidecar; 503 when unconfigured",
      ],
      ["GET", "/api/pqsb/scan?block=<hash>&start=<n>", "Scan one 25-tx page of a block for PQSB shapes; records a scan run"],
      [
        "GET",
        "/api/pqsb/scan/state",
        "Scanner cursor, chain tip, block lag, last run and retained totals",
      ],
      [
        "GET",
        "/api/pqsb/scan/runs?limit=<n>&source=<cron|on-demand>&status=<running|ok|partial|error>",
        "Bounded recent scan attempts with status, duration, work counts and errors",
      ],
      [
        "GET",
        "/api/pqsb/scan/blocks?height=<n>&limit=<n>",
        "Per-block scan coverage, hits, first/last scan, error and next tx start",
      ],
    ],
  },
  {
    title: "Alerts",
    rows: [
      ["GET", "/api/alerts/config", "Public booleans only: whether Telegram delivery is configured"],
      [
        "POST",
        "/api/alerts/rules",
        "Create a rule; returns the rule and its management token once (only the SHA-256 hash is stored)",
      ],
      [
        "GET|PATCH|DELETE",
        "/api/alerts/rules/<id>",
        "Read, update, pause/resume or delete a rule; requires Authorization: Bearer <rule token>",
      ],
      [
        "GET",
        "/api/alerts/rules/<id>/events?limit=<1-100>&before=<event id>",
        "Bounded event inbox with delivery status/errors; requires the rule token",
      ],
      [
        "POST",
        "/api/alerts/rules/<id>/test",
        "Record a test event and attempt the configured delivery honestly; requires the rule token",
      ],
    ],
  },
];

export function ApiDocs() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>API</h1>
          <p>
            JSON over HTTPS from the same origin, no key required. Upstream data comes from public Esplora providers
            (mempool.space, fallback blockstream.info) and is edge-cached, so heavy use may hit provider rate limits.
            Every endpoint accepts <span className="mono">?network=mainnet|testnet|testnet4|signet</span> (default
            mainnet); the PQSB registry and Lightning data are mainnet only.
          </p>
        </div>
      </div>

      <Panel title="Quick start">
        <div className="hexbox" style={{ margin: "14px 16px" }}>
          {`curl -s https://<your-domain>/api/network | jq
curl -s https://<your-domain>/api/block/978456 | jq
curl -s https://<your-domain>/api/tx/aa73b4816285c47069c989753a756c0afe24924a7140fd4456d8c1459e3bc8b7 | jq
curl -s "https://<your-domain>/api/search?q=978456" | jq
curl -s "https://<your-domain>/api/pqsb/scan?block=<block-hash>&start=0" | jq`}
        </div>
      </Panel>

      <div style={{ height: 12 }} />

      {GROUPS.map((g) => (
        <Panel key={g.title} title={g.title} style={{ marginBottom: 12 }}>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Path</th>
                  <th>Returns</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map(([method, path, desc]) => (
                  <tr key={path}>
                    <td>
                      <span className="badge green">{method}</span>
                    </td>
                    <td className="mono">{path}</td>
                    <td style={{ whiteSpace: "normal" }}>{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}

      <Panel title="Mempool history, explicit tracking and limits" style={{ marginBottom: 12 }}>
        <div className="panel-pad" style={{ color: "var(--text-dim)", fontSize: 13, lineHeight: 1.65 }}>
          <p style={{ marginTop: 0 }}>
            <code>GET /api/mempool/history</code> returns network-scoped snapshots as{" "}
            <code>{`{network, range, limit, points}`}</code>. Each point contains unix-second{" "}
            <code>ts</code>, <code>count</code>, <code>vsize</code>, <code>totalFee</code>,{" "}
            <code>feeHistogram</code> and <code>fees</code>. Ranges are allowlisted; an unknown
            range falls back to <code>24h</code>, and <code>limit</code> is clamped to 1–2000
            (default 720). Snapshots are retained for 30 days.
          </p>
          <p>
            <code>GET /api/tx/&lt;txid&gt;/lifecycle</code> is a read-only D1 lookup and never
            creates a tracking row. An untracked transaction returns 404 with{" "}
            <code>{`{tracked:false, network, txid}`}</code>. Tracking is explicit:{""}
            <code>POST /api/tx/&lt;txid&gt;/track</code> performs the upstream lookup, stores the
            txid and spent outpoints, and returns the lifecycle envelope. GET after POST is safe
            for refreshes; GET is never used as a write. Both routes reject malformed txids and
            unknown <code>network</code> values with 400.
          </p>
          <p>
            Tracking is quota-limited to <strong>30 requests per client per hour</strong> and at
            most <strong>100 distinct tracked transactions per client</strong>. Client keys are
            derived only from Cloudflare's <code>CF-Connecting-IP</code>, never
            <code>X-Forwarded-For</code>; raw IPs and lifecycle ownership keys are not returned.
            A limited request receives 429 with <code>Retry-After</code>. Lifecycle and event
            rows are retained for 90 days; unknown/dropped candidates are pruned after 7 days
            without a real observation or 24 unsuccessful polls, with bounded row caps.
          </p>
          <p>
            A missing transaction is <strong>not</strong> proof of replacement. The poller only
            labels <code>replaced</code> when a different candidate is found spending an
            identical previous outpoint. Its bounded search covers the recent-mempool list and
            latest-block candidates; skipped, truncated, failed or budget-exhausted sources leave
            the state <code>unknown</code> rather than manufacturing replacement evidence.
          </p>
          <p style={{ marginBottom: 0 }}>
            The shared 10-minute cron budget is scanner 13 + alerts 24 + history 10 + mempool
            snapshots 2 = <strong>49 subrequests</strong> (one below the free-tier ceiling).
            History runs at the exported 10-request budget, not its standalone 25-request maximum;
            the snapshot job samples mainnet once per run (2 calls). Savant-cache, alert and
            history retention cleanup is D1-only and adds no upstream subrequests. Schema
            migrations run through <code>0009_hardening.sql</code>: 0007 adds history/lifecycle,
            0008 adds alerts, and 0009 adds quotas, lifecycle ownership and hardening indexes.
          </p>
        </div>
      </Panel>

      <div className="notice blue" style={{ margin: "12px 0 0" }}>
        Errors return JSON: <span className="mono">{`{"error":"Not Found","detail":"..."}`}</span>. Upstream 400s are
        normalized to 404. PQSB detections are heuristic fingerprints, not a built-in verifier.
        <br />
        <br />
        Review mutations require the <span className="mono">x-pqsb-admin-token</span> header and a server-side{" "}
        <span className="mono">PQSB_ADMIN_TOKEN</span>. Missing server configuration returns 503; missing/wrong caller
        tokens return 401/403. Public review reads need no token. External verification is optional: the Worker calls
        only the configured <span className="mono">QSB_VERIFIER_URL</span> (HTTPS, localhost HTTP only), never a
        caller-supplied URL, and requires a txid-matched <span className="mono">verified: true</span> response.
        <br />
        <br />
        Savant evidence is deterministic and available without a key. Explanations and Q&amp;A need{" "}
        <span className="mono">SUBQ_API_KEY</span> and are cached in D1 by scope, network, subject, context version and
        (for Q&amp;A) normalized question hash. Block and address contexts include bounded samples with counts; address
        AI runs only after an explicit click and sends at most 10 transaction summaries to SubQ.
        <br />
        <br />
        Alert rule creation returns a random management token once; only its SHA-256 hash is stored. Rule reads,
        updates, deletes, event queries and test notifications require{" "}
        <span className="mono">Authorization: Bearer &lt;rule token&gt;</span>. Alert responses are no-store and never
        use wildcard CORS. Telegram delivery requires <span className="mono">TELEGRAM_BOT_TOKEN</span>; the API never
        accepts arbitrary webhook URLs.
      </div>
    </>
  );
}
