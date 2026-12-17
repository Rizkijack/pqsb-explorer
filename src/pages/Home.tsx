import { useState } from "react";
import { fmtBytes, fmtNum, formatBlockTime, fmtPercent, fmtUsd, shortHash } from "../lib/format";
import { Link } from "../lib/router";
import type { Block, ExplainResult, Network, PqsbRow, RecentTx } from "../lib/types";
import { useApi } from "../lib/useApi";
import { api, apiPost, ApiError } from "../lib/api";
import { BlockRow, RecentTxRow } from "../components/lists";
import { CountUp } from "../components/CountUp";
import { FearGreed } from "../components/FearGreed";
import { PriceChart } from "../components/PriceChart";
import { Badge, Panel, Spinner, StatTile, StateView } from "../components/ui";

export function Home() {
  const { data: net, loading, error } = useApi<Network>("/network");
  const { data: blocks } = useApi<Block[]>("/blocks");
  const { data: recent } = useApi<RecentTx[]>("/recent");
  const { data: pqsb } = useApi<{ items: PqsbRow[] }>("/pqsb/known");

  const [hashInput, setHashInput] = useState("");
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  async function explainTx(raw: string) {
    const txid = raw.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txid)) {
      setExplainError("That is not a transaction hash: paste the 64-character hex txid.");
      return;
    }
    setExplainBusy(true);
    setExplainError(null);
    setExplain(null);
    setHashInput(txid);
    try {
      let result: ExplainResult | null = null;
      try {
        result = await api<ExplainResult>(`/ai/explain?txid=${txid}`);
      } catch {
        // not cached yet, generate below
      }
      if (!result) result = await apiPost<ExplainResult>("/ai/explain", { txid });
      setExplain(result);
    } catch (err) {
      const base = err instanceof Error ? err.message : String(err);
      const detail =
        err instanceof ApiError && err.data && typeof err.data === "object" && "detail" in err.data
          ? String((err.data as { detail: unknown }).detail)
          : "";
      setExplainError(detail && detail !== base ? `${base}: ${detail}` : base);
    } finally {
      setExplainBusy(false);
    }
  }

  const tip = net?.tip;
  const fees = net?.fees;
  const mem = net?.mempool;
  const diff = net?.difficulty;
  const HALVING = 210_000;
  const nextHalving = tip ? (Math.floor(tip.height / HALVING) + 1) * HALVING : null;
  const blocksToHalving = tip && nextHalving ? nextHalving - tip.height : null;
  const daysToHalving = blocksToHalving !== null ? (blocksToHalving * 10) / 60 / 24 : null;
  const subsidy = tip ? Math.floor(5_000_000_000 / 2 ** Math.floor(tip.height / HALVING)) : null;

  return (
    <>
      <section className="poster">
        <div className="poster-head">
          <span className="poster-kicker">PQSB EXPLORER // BITCOIN</span>
          <span className="pill accent">
            <span className="dot pulse" /> live
          </span>
        </div>
        <h1 className="poster-title">
          <span>Every block.</span>
          <span>Every spend.</span>
          <span className="outline">Quantum lens.</span>
        </h1>
        <div className="poster-foot">
          <div className="poster-stat">
            <b>
              <CountUp value={tip?.height ?? 0} format={(n) => `#${Math.round(n).toLocaleString("en-US")}`} />
            </b>
            <span>latest block</span>
          </div>
          <div className="poster-stat">
            <b>{mem ? fmtNum(mem.count) : "…"}</b>
            <span>mempool txs</span>
          </div>
          <div className="poster-stat">
            <b>{fees ? `${fees.fastestFee}` : "…"}</b>
            <span>sat/vB fastest</span>
          </div>
          <div className="poster-stat">
            <b>{net?.price && net.price.USD > 0 ? fmtUsd(net.price.USD) : "…"}</b>
            <span>BTC price</span>
          </div>
        </div>
      </section>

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
          value={mem ? <CountUp value={mem.count} format={(n) => fmtNum(Math.round(n))} /> : "…"}
          sub={mem ? fmtBytes(mem.vsize) : " "}
        />
        <StatTile
          label="Fastest fee"
          value={fees ? `${fees.fastestFee} sat/vB` : "…"}
          sub={fees ? `30m ${fees.halfHourFee} · 1h ${fees.hourFee} sat/vB` : " "}
        />
        <StatTile
          label="BTC price"
          value={
            net?.price && net.price.USD > 0 ? (
              <CountUp value={net.price.USD} format={(n) => fmtUsd(Math.round(n))} />
            ) : (
              "…"
            )
          }
          sub="mempool.space"
        />
        <StatTile
          label="Next difficulty"
          value={diff ? fmtPercent(diff.difficultyChange) : "…"}
          sub={diff ? `${fmtNum(diff.remainingBlocks)} blocks left` : " "}
        />
      </div>

      <div className="market-line">
        <span>
          HALVING #{nextHalving ? nextHalving / HALVING : "…"} in{" "}
          <b>{blocksToHalving !== null ? fmtNum(blocksToHalving) : "…"}</b> blocks · ~
          <b>{daysToHalving !== null ? Math.round(daysToHalving) : "…"}</b> days
        </span>
        <span>
          SUBSIDY <b>{subsidy !== null ? `${(subsidy / 1e8).toFixed(3)} BTC` : "…"}</b>
        </span>
        <span>
          NEXT DIFFICULTY <b>{diff ? fmtPercent(diff.difficultyChange) : "…"}</b>
        </span>
        <span>
          MEMPOOL <b>{mem ? fmtNum(mem.count) : "…"}</b> txs
        </span>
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
        <div className="card">
          <h3>Broadcast &amp; preview</h3>
          <p>Decode a raw transaction locally, check its outputs and fee, then push it to the network.</p>
          <Link to="/tools/broadcast">Open the transaction tool →</Link>
        </div>
      </div>

      <PriceChart />

      <FearGreed />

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
              <RecentTxRow key={tx.txid} tx={tx} onExplain={explainTx} />
            ))}
            {!recent ? <div className="state">Loading transactions…</div> : null}
            <div className="explain-box">
              <div className="explain-head">
                Explain with Savant <Badge tone="blue">long context</Badge>
              </div>
              <form
                className="explain-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void explainTx(hashInput);
                }}
              >
                <input
                  value={hashInput}
                  onChange={(e) => setHashInput(e.target.value)}
                  placeholder="Paste a transaction hash…"
                  spellCheck={false}
                  aria-label="Transaction hash to explain"
                />
                <button className="btn primary" type="submit" disabled={explainBusy}>
                  {explainBusy ? "Reading…" : "Explain"}
                </button>
              </form>
              {explainError ? <div className="explain-error">{explainError}</div> : null}
              {explainBusy ? (
                <div className="explain-busy">
                  <Spinner /> <span style={{ marginLeft: 6 }}>Savant is reading the transaction…</span>
                </div>
              ) : null}
              {explain ? (
                <div className="explain-result">
                  <div className="explain-text">
                    {explain.explanation.length > 900 ? `${explain.explanation.slice(0, 900)}…` : explain.explanation}
                  </div>
                  <div className="explain-meta">
                    <span>
                      {explain.model} · {explain.cached ? "cached" : "fresh"}
                    </span>
                    <Link to={`/tx/${explain.txid}`}>Open the full transaction →</Link>
                  </div>
                </div>
              ) : null}
            </div>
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
