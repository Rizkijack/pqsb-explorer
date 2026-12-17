import { useState, type FormEvent } from "react";
import { Badge, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { fmtBtcShort, fmtNum, shortHash, timeAgo } from "../lib/format";
import { Link } from "../lib/router";
import type { LightningNodeDetail, LightningNodeRow, LightningSearchNode, LightningStats } from "../lib/types";
import { useApi } from "../lib/useApi";

function localized(obj?: Record<string, string>): string {
  if (!obj) return "";
  return obj.en ?? Object.values(obj)[0] ?? "";
}

function NodeRow({ node, rank }: { node: LightningNodeRow; rank: number }) {
  return (
    <div className="row">
      <div className="row-icon">{rank}</div>
      <div className="row-main">
        <div className="row-title">
          <Link to={`/lightning/node/${node.publicKey}`}>{node.alias}</Link>
        </div>
        <div className="row-sub">
          {shortHash(node.publicKey, 10, 8)} · {[localized(node.city), localized(node.country)].filter(Boolean).join(", ") || "unknown location"}
        </div>
      </div>
      <div className="row-meta">
        <div>{fmtBtcShort(node.capacity)}</div>
        <div>{fmtNum(node.channels)} ch</div>
      </div>
    </div>
  );
}

export function Lightning() {
  const { data: stats } = useApi<{ latest: LightningStats }>("/lightning/stats");
  const { data: connectivity } = useApi<LightningNodeRow[]>("/lightning/rankings/connectivity");
  const { data: liquidity } = useApi<LightningNodeRow[]>("/lightning/rankings/liquidity");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LightningSearchNode[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!q.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ nodes: LightningSearchNode[] }>(`/lightning/search?q=${encodeURIComponent(q.trim())}`);
      setResults(r.nodes ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResults(null);
    } finally {
      setBusy(false);
    }
  }

  const s = stats?.latest;
  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            Lightning Network <Badge tone="purple">gossip data</Badge>
          </h1>
          <p>
            Public Lightning Network snapshot: nodes, channels, capacity and the most connected or most liquid nodes.
            Served from mempool.space's public Lightning API.
          </p>
        </div>
      </div>

      <div className="stat-strip">
        <div className="stat">
          <label>Nodes</label>
          <div className="value">{s ? fmtNum(s.node_count) : "…"}</div>
          <div className="sub">{s ? `${fmtNum(s.clearnet_nodes)} clearnet · ${fmtNum(s.tor_nodes)} tor` : " "}</div>
        </div>
        <div className="stat">
          <label>Channels</label>
          <div className="value">{s ? fmtNum(s.channel_count) : "…"}</div>
          <div className="sub">public channels</div>
        </div>
        <div className="stat">
          <label>Capacity</label>
          <div className="value">{s ? `${(s.total_capacity / 1e8).toFixed(0)} BTC` : "…"}</div>
          <div className="sub">sum of public channels</div>
        </div>
        <div className="stat">
          <label>Average channel</label>
          <div className="value">{s ? fmtBtcShort(s.avg_capacity) : "…"}</div>
          <div className="sub">median {s ? fmtBtcShort(s.med_capacity) : "…"}</div>
        </div>
        <div className="stat">
          <label>Average fee rate</label>
          <div className="value">{s ? `${fmtNum(s.avg_fee_rate)} ppm` : "…"}</div>
          <div className="sub">median {s ? fmtNum(s.med_fee_rate) : "…"} ppm</div>
        </div>
        <div className="stat">
          <label>Snapshot</label>
          <div className="value" style={{ fontSize: 14 }}>{s?.added ? s.added.slice(0, 10) : "…"}</div>
          <div className="sub">mempool.space lightning database</div>
        </div>
      </div>

      <Panel
        title="Find a node"
        action={results ? <button className="btn" onClick={() => { setResults(null); setQ(""); }}>Clear</button> : null}
      >
        <div className="explain-box" style={{ borderTop: 0 }}>
          <form className="explain-form" onSubmit={search}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Node alias or public key (e.g. ACINQ)…" spellCheck={false} />
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? "Searching…" : "Search"}
            </button>
          </form>
          {busy ? <div className="explain-busy"><Spinner /> <span style={{ marginLeft: 6 }}>Querying the Lightning graph…</span></div> : null}
          {error ? <div className="explain-error">{error}</div> : null}
          {results ? (
            <div style={{ marginTop: 10 }}>
              {results.map((n) => (
                <div className="row" key={n.public_key} style={{ paddingLeft: 0, paddingRight: 0 }}>
                  <div className="row-icon">LN</div>
                  <div className="row-main">
                    <div className="row-title">
                      <Link to={`/lightning/node/${n.public_key}`}>{n.alias || "(no alias)"}</Link>
                      {n.status === 1 ? <Badge tone="green">active</Badge> : <Badge>inactive</Badge>}
                    </div>
                    <div className="row-sub">{shortHash(n.public_key, 12, 10)}</div>
                  </div>
                  <div className="row-meta">
                    <div>{n.capacity !== null ? fmtBtcShort(n.capacity) : "—"}</div>
                    <div>{n.channels !== null ? `${fmtNum(n.channels)} ch` : ""}</div>
                  </div>
                </div>
              ))}
              {results.length === 0 ? <div className="state">No node matched.</div> : null}
            </div>
          ) : null}
        </div>
      </Panel>

      <div style={{ height: 12 }} />

      <div className="split">
        <Panel title="Most connected nodes" action={<span className="badge">by channels</span>}>
          {(connectivity ?? []).slice(0, 10).map((n, i) => (
            <NodeRow key={n.publicKey} node={n} rank={i + 1} />
          ))}
          {!connectivity ? <div className="state">Loading…</div> : null}
        </Panel>
        <Panel title="Most liquid nodes" action={<span className="badge">by capacity</span>}>
          {(liquidity ?? []).slice(0, 10).map((n, i) => (
            <NodeRow key={n.publicKey} node={n} rank={i + 1} />
          ))}
          {!liquidity ? <div className="state">Loading…</div> : null}
        </Panel>
      </div>

      <div className="notice blue" style={{ marginTop: 12 }}>
        Lightning data is a public-gossip snapshot, not a wallet view. Balances are off-chain and private; capacity only
        says how much a channel can move in total. Last gossip update seen {s?.added ? timeAgo(Math.floor(Date.parse(s.added) / 1000)) : "…"}.
      </div>
    </>
  );
}

export function LightningNode({ pubkey }: { pubkey: string }) {
  const { data: node, loading, error } = useApi<LightningNodeDetail>(`/lightning/node/${pubkey}`);
  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1 style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            {node?.alias ?? "Lightning node"} <Badge tone="blue">lightning</Badge>
          </h1>
          <p className="mono" style={{ color: "var(--muted)", wordBreak: "break-all" }}>{pubkey}</p>
        </div>
      </div>
      {loading && !node ? <div className="state"><Spinner /> Loading node…</div> : null}
      {error ? <div className="state error">Could not load node: {error}</div> : null}
      {node ? (
        <Panel title="Node details">
          <div className="grid-3" style={{ padding: 16 }}>
            <div className="kpi">
              <label>Capacity</label>
              <div className="value">{node.capacity !== undefined ? fmtBtcShort(node.capacity) : "—"}</div>
            </div>
            <div className="kpi">
              <label>Active channels</label>
              <div className="value">{fmtNum(node.active_channel_count ?? 0)}</div>
              <div className="sub">{fmtNum(node.opened_channel_count ?? 0)} opened · {fmtNum(node.closed_channel_count ?? 0)} closed</div>
            </div>
            <div className="kpi">
              <label>First seen</label>
              <div className="value" style={{ fontSize: 15 }}>{node.first_seen ? new Date(node.first_seen * 1000).toISOString().slice(0, 10) : "—"}</div>
              <div className="sub">updated {node.updated_at ? timeAgo(node.updated_at) : "—"}</div>
            </div>
          </div>
          <dl className="kv">
            <dt>Public key</dt>
            <dd className="hash">{node.public_key}</dd>
            <dt>Sockets</dt>
            <dd className="mono">{node.sockets ?? "not announced"}</dd>
            <dt>Autonomous system</dt>
            <dd>{node.as_organization ?? "unknown"} {node.as_number ? `(AS${node.as_number})` : ""}</dd>
            <dt>Location</dt>
            <dd>{[localized(node.city), localized(node.country), node.iso_code].filter(Boolean).join(", ") || "unknown"}</dd>
            <dt>Coordinates</dt>
            <dd className="mono">{node.latitude !== undefined && node.longitude !== undefined ? `${node.latitude.toFixed(4)}, ${node.longitude.toFixed(4)}` : "—"}</dd>
          </dl>
        </Panel>
      ) : null}
    </>
  );
}
