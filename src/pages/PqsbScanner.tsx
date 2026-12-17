import { useEffect, useState } from "react";
import { Badge, Panel, StateView } from "../components/ui";
import { fmtNum, shortHash, timeAgo } from "../lib/format";
import { useNetwork } from "../lib/network";
import { Link } from "../lib/router";
import { useApi } from "../lib/useApi";

const REFRESH_MS = 15_000;

type PqsbScanRunStatus = "running" | "ok" | "partial" | "error";

interface PqsbScanRun {
  id: number;
  source: "cron" | "on-demand";
  status: PqsbScanRunStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  blocksScanned: number;
  txsScanned: number;
  hits: number;
  error: string | null;
}

interface PqsbScanBlock {
  height: number;
  hash: string | null;
  txCount: number;
  scannedTx: number;
  hits: number;
  firstScanAt: number;
  lastScanAt: number;
  error: string | null;
  nextStart: number | null;
}

interface PqsbScanState {
  network: string;
  cursor: { height: number; start: number } | null;
  tip: { height: number; hash: string | null } | null;
  lag: number | null;
  lastRun: PqsbScanRun | null;
  totals: {
    runs: number;
    blocksScanned: number;
    txsScanned: number;
    hits: number;
  };
}

function statusTone(status: PqsbScanRunStatus): "green" | "amber" | "red" | "blue" {
  if (status === "ok") return "green";
  if (status === "partial") return "amber";
  if (status === "error") return "red";
  return "blue";
}

function runDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

function blockPercent(block: PqsbScanBlock): number {
  if (block.txCount <= 0) return block.nextStart === null && block.scannedTx > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, (block.scannedTx / block.txCount) * 100));
}

export function PqsbScanner() {
  const network = useNetwork();
  const enabled = network === "mainnet";
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => setTick((t) => t + 1), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [enabled]);

  const state = useApi<PqsbScanState>(enabled ? "/pqsb/scan/state" : null, tick);
  const runs = useApi<{ items: PqsbScanRun[] }>(enabled ? "/pqsb/scan/runs?limit=20" : null, tick);
  const blocks = useApi<{ items: PqsbScanBlock[] }>(enabled ? "/pqsb/scan/blocks?limit=25" : null, tick);

  function refresh() {
    setRefreshing(true);
    setTick((t) => t + 1);
    window.setTimeout(() => setRefreshing(false), 500);
  }

  const runItems = runs.data?.items ?? [];
  const blockItems = blocks.data?.items ?? [];
  const last = state.data?.lastRun ?? null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1 style={{ display: "flex", alignItems: "center", gap: 10 }}>
            PQSB scanner <Badge tone="purple">telemetry</Badge>
          </h1>
          <p>
            Operational view of the cron walker and on-demand block scans: cursor, tip lag, run history and per-block
            coverage. Detection remains heuristic; review and paper/external verification are unchanged.
          </p>
        </div>
        <div className="btn-row" style={{ padding: 0 }}>
          <Link className="btn" to="/pqsb">
            ← PQSB
          </Link>
          <button className="btn" onClick={refresh} disabled={!enabled || refreshing}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {!enabled ? (
        <div className="notice blue" style={{ margin: "0 0 12px" }}>
          Scanner telemetry is mainnet only. Switch the network selector to mainnet to inspect cron and on-demand scan
          progress.
        </div>
      ) : (
        <>
          <div className="scanner-refresh-note">
            Auto-refresh every {REFRESH_MS / 1000}s · <Link to="/pqsb/review">review queue</Link>
          </div>

          <StateView loading={state.loading && !state.data} error={state.error}>
            {state.data ? (
              <>
                <div className="grid-3">
                  <div className="kpi">
                    <label>Cursor</label>
                    <div className="value">
                      {state.data.cursor ? `#${fmtNum(state.data.cursor.height)}` : "not started"}
                    </div>
                    <div className="sub">
                      {state.data.cursor ? `next tx start ${fmtNum(state.data.cursor.start)}` : "no cursor saved yet"}
                    </div>
                  </div>
                  <div className="kpi">
                    <label>Chain tip</label>
                    <div className="value">{state.data.tip ? `#${fmtNum(state.data.tip.height)}` : "—"}</div>
                    <div className="sub mono">{shortHash(state.data.tip?.hash, 10, 8)}</div>
                  </div>
                  <div className="kpi">
                    <label>Tip lag</label>
                    <div className="value">
                      {state.data.lag === null ? "—" : `${fmtNum(state.data.lag)} block${state.data.lag === 1 ? "" : "s"}`}
                    </div>
                    <div className="sub">
                      {state.data.lag === 0 ? "caught up" : "waiting for cron to advance"}
                    </div>
                  </div>
                </div>

                <div style={{ height: 12 }} />

                <div className="grid-3">
                  <div className="kpi">
                    <label>Last run</label>
                    <div className="value" style={{ fontSize: 18 }}>
                      {last ? <Badge tone={statusTone(last.status)}>{last.status}</Badge> : "none"}
                    </div>
                    <div className="sub">
                      {last ? `${last.source} · ${timeAgo(last.startedAt)}` : "no attempts recorded"}
                    </div>
                  </div>
                  <div className="kpi">
                    <label>Retained scan work</label>
                    <div className="value">{fmtNum(state.data.totals.blocksScanned)} blocks</div>
                    <div className="sub">{fmtNum(state.data.totals.txsScanned)} transactions scanned</div>
                  </div>
                  <div className="kpi">
                    <label>Candidate hits</label>
                    <div className="value">{fmtNum(state.data.totals.hits)}</div>
                    <div className="sub">{fmtNum(state.data.totals.runs)} retained runs</div>
                  </div>
                </div>

                <div style={{ height: 12 }} />

                <Panel
                  title="Last run"
                  action={last ? <Badge tone={statusTone(last.status)}>{last.status}</Badge> : null}
                >
                  {last ? (
                    <div className="scanner-run-summary">
                      <div>
                        <span>Source</span>
                        <strong>{last.source}</strong>
                      </div>
                      <div>
                        <span>Started</span>
                        <strong>{timeAgo(last.startedAt)}</strong>
                      </div>
                      <div>
                        <span>Duration</span>
                        <strong>{runDuration(last.durationMs)}</strong>
                      </div>
                      <div>
                        <span>Blocks / txs / hits</span>
                        <strong>
                          {fmtNum(last.blocksScanned)} / {fmtNum(last.txsScanned)} / {fmtNum(last.hits)}
                        </strong>
                      </div>
                      {last.error ? <div className="scanner-error">Last error: {last.error}</div> : null}
                    </div>
                  ) : (
                    <div className="state">No scan runs have been recorded yet.</div>
                  )}
                </Panel>
              </>
            ) : null}
          </StateView>

          <div style={{ height: 12 }} />

          <Panel title="Per-block progress">
            <StateView
              loading={blocks.loading && !blocks.data}
              error={blocks.error}
              empty={!!blocks.data && blockItems.length === 0}
              emptyText="No blocks have been scanned yet."
            >
              {blocks.data && blockItems.length > 0 ? (
                <div className="scanner-blocks">
                  {blockItems.map((block) => {
                    const pct = blockPercent(block);
                    return (
                      <div className="scanner-block" key={block.height}>
                        <div className="scanner-block-head">
                          <div>
                            <Link to={`/block/${block.height}`}>#{fmtNum(block.height)}</Link>
                            <span className="mono dim"> {shortHash(block.hash, 10, 8)}</span>
                          </div>
                          <div className="scanner-block-meta">
                            {fmtNum(block.scannedTx)} / {fmtNum(block.txCount)} txs · {fmtNum(block.hits)} hits
                          </div>
                        </div>
                        <div
                          className="progress"
                          role="progressbar"
                          aria-label={`Block ${block.height} scan progress`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(pct)}
                        >
                          <div style={{ width: `${pct}%` }} />
                        </div>
                        <div className="scanner-block-sub">
                          <span>
                            {block.nextStart === null
                              ? block.txCount > 0 && block.scannedTx >= block.txCount
                                ? "complete"
                                : "next start unknown"
                              : `next tx ${fmtNum(block.nextStart)}`}
                            {block.firstScanAt !== block.lastScanAt ? ` · first ${timeAgo(block.firstScanAt)}` : ""}
                          </span>
                          <span>last {timeAgo(block.lastScanAt)}</span>
                        </div>
                        {block.error ? <div className="scanner-error">{block.error}</div> : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </StateView>
          </Panel>

          <div style={{ height: 12 }} />

          <Panel title="Recent runs">
            <StateView
              loading={runs.loading && !runs.data}
              error={runs.error}
              empty={!!runs.data && runItems.length === 0}
              emptyText="No scan runs have been recorded yet."
            >
              {runs.data && runItems.length > 0 ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Run</th>
                        <th>Source</th>
                        <th>Status</th>
                        <th>Started</th>
                        <th>Duration</th>
                        <th>Blocks</th>
                        <th>Txs</th>
                        <th>Hits</th>
                        <th>Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runItems.map((run) => (
                        <tr key={run.id}>
                          <td className="mono">#{run.id}</td>
                          <td>{run.source}</td>
                          <td>
                            <Badge tone={statusTone(run.status)}>{run.status}</Badge>
                          </td>
                          <td>{timeAgo(run.startedAt)}</td>
                          <td className="mono">{runDuration(run.durationMs)}</td>
                          <td>{fmtNum(run.blocksScanned)}</td>
                          <td>{fmtNum(run.txsScanned)}</td>
                          <td>{fmtNum(run.hits)}</td>
                          <td className="scanner-run-error" title={run.error ?? undefined}>
                            {run.error ?? "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </StateView>
          </Panel>
        </>
      )}
    </>
  );
}