import { fmtBytes, fmtNum, formatBlockTime, fmtPercent, fmtUsd, shortHash } from "../lib/format";
import { Link } from "../lib/router";
import type { Block, Network, PqsbRow, RecentTx } from "../lib/types";
import { useApi } from "../lib/useApi";
import { BlockRow, RecentTxRow } from "../components/lists";
import { Badge, Panel, StatTile, StateView } from "../components/ui";

export function Home() {
  const { data: net, loading, error } = useApi<Network>("/network");
  const { data: blocks } = useApi<Block[]>("/blocks");
  const { data: recent } = useApi<RecentTx[]>("/recent");
  const { data: pqsb } = useApi<{ items: PqsbRow[] }>("/pqsb/known");

  const tip = net?.tip;
  const fees = net?.fees;
  const mem = net?.mempool;
  const diff = net?.difficulty;

  return (
    <>
      <div className="stat-strip">
        <StatTile
          label="Latest block"
          value={loading ? "…" : tip ? `#${fmtNum(tip.height)}` : "—"}
          sub={tip ? shortHash(tip.id, 8, 6) : " "}
        />
        <StatTile
          label="Average block time"
          value={diff?.timeAvg ? formatBlockTime(diff.timeAvg / 1000) : "10m"}
          sub="target 10m"
        />
        <StatTile
          label="Mempool transactions"
          value={mem ? fmtNum(mem.count) : "…"}
          sub={mem ? fmtBytes(mem.vsize) : " "}
        />
        <StatTile
          label="Fastest fee"
          value={fees ? `${fees.fastestFee} sat/vB` : "…"}
          sub={fees ? `30m ${fees.halfHourFee} · 1h ${fees.hourFee} sat/vB` : " "}
        />
        <StatTile
          label="BTC price"
          value={net?.price ? fmtUsd(net.price.USD) : "…"}
          sub="mempool.space"
        />
        <StatTile
          label="Next difficulty"
          value={diff ? fmtPercent(diff.difficultyChange) : "…"}
          sub={diff ? `${fmtNum(diff.remainingBlocks)} blocks left` : " "}
        />
      </div>

      <div className="cards">
        <div className="card">
          <h3>PQSB Explorer API</h3>
          <p>Blocks, transactions, addresses, mempool and PQSB detections over JSON. No key required.</p>
          <Link to="/api-docs">Open API documentation →</Link>
        </div>
        <div className="card">
          <h3>Scan a block for PQSB</h3>
          <p>Run the PQSB fingerprint over a block's transactions and see candidate quantum-safe spends.</p>
          <Link to="/blocks">Pick a block to scan →</Link>
        </div>
        <div className="card">
          <h3>What a PQSB level means</h3>
          <p>From 64 to 140 bits of in-flight forgery work. What the number covers, and what it does not.</p>
          <Link to="/pqsb">Read the PQSB notes →</Link>
        </div>
      </div>

      <StateView loading={loading && !net} error={error}>
        <div className="split">
          <Panel title="Latest blocks" action={<Link to="/blocks">View all blocks →</Link>}>
            {(blocks ?? []).slice(0, 6).map((b) => (
              <BlockRow key={b.id} block={b} />
            ))}
            {!blocks ? <div className="state">Loading blocks…</div> : null}
          </Panel>

          <Panel title="Latest transactions" action={<Link to="/txs">View all transactions →</Link>}>
            {(recent ?? []).slice(0, 6).map((tx) => (
              <RecentTxRow key={tx.txid} tx={tx} />
            ))}
            {!recent ? <div className="state">Loading transactions…</div> : null}
          </Panel>
        </div>
      </StateView>

      <h2 className="section-title">PQSB lens</h2>
      <Panel
        title={
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            Quantum-safe spends tracked <Badge tone="purple">research</Badge>
          </span>
        }
        action={<Link to="/pqsb">PQSB hub →</Link>}
      >
        {(pqsb?.items ?? []).slice(0, 5).map((row) => (
          <div className="row" key={row.txid}>
            <div className="row-icon">{row.kind === "legacy" ? "LGCY" : "SGW"}</div>
            <div className="row-main">
              <div className="row-title">
                <Link className="hash" to={`/tx/${row.txid}`}>
                  {shortHash(row.txid, 12, 8)}
                </Link>
                {row.verified ? <Badge tone="green">verified</Badge> : <Badge tone="amber">candidate</Badge>}
                {row.level_hint ? <Badge tone="blue">{row.level_hint}</Badge> : null}
              </div>
              <div className="row-sub">
                {row.block_height ? (
                  <>
                    in block{" "}
                    <Link to={`/block/${row.block_height}`}>#{fmtNum(row.block_height)}</Link> ·{" "}
                  </>
                ) : (
                  "unconfirmed · "
                )}
                {row.kind} lock · {row.note ?? row.source}
              </div>
            </div>
            <div className="row-meta">{row.script_bytes ? `${fmtNum(row.script_bytes)} B script` : ""}</div>
          </div>
        ))}
        {pqsb && pqsb.items.length === 0 ? <div className="state">No PQSB records yet. The cron scan fills this table.</div> : null}
        {!pqsb ? <div className="state">Loading PQSB registry…</div> : null}
      </Panel>

      <div className="notice blue" style={{ margin: "16px 0 0" }}>
        PQSB is experimental, unaudited research by Espresso Systems. This explorer labels spends from the PQSB paper
        as <strong>verified</strong> and heuristic script fingerprints as <strong>candidate</strong>. A candidate is not proof of a
        quantum-safe spend.
      </div>
    </>
  );
}
