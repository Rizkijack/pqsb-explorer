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
      ["POST", "/api/tx/package {hexes}", "Broadcast a CPFP package (Bitcoin Core 28+)"],
      ["GET", "/api/recent", "Newest mempool transactions"],
      ["GET", "/api/mempool", "Mempool count, vsize, fees and fee histogram"],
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
      ["GET", "/api/ai/explain?txid=<txid>", "Cached SubQ Savant explanation of a transaction (404 if none yet)"],
      ["POST", "/api/ai/explain {txid, refresh}", "Generate (or regenerate) a Savant explanation; needs the SUBQ_API_KEY secret"],
      ["GET", "/api/pqsb/known", "PQSB registry (verified paper spends and heuristic candidates)"],
      ["GET", "/api/pqsb/stats", "Registry counts"],
      ["GET", "/api/pqsb/tx/<txid>", "PQSB fingerprint of one transaction plus its registry row"],
      ["GET", "/api/pqsb/scan?block=<hash>&start=<n>", "Scan one 25-tx page of a block for PQSB shapes"],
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

      <div className="notice blue" style={{ margin: "12px 0 0" }}>
        Errors return JSON: <span className="mono">{`{"error":"Not Found","detail":"..."}`}</span>. Upstream 400s are
        normalized to 404. PQSB endpoints are best-effort heuristics, not a verifier.
      </div>
    </>
  );
}
