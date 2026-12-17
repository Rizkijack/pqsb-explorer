import { useEffect, useState } from "react";
import { RecentTxRow } from "../components/lists";
import { MempoolHistoryChart } from "../components/MempoolHistoryChart";
import { Badge, Panel, StateView } from "../components/ui";
import { fmtBytes, fmtNum } from "../lib/format";
import type { MempoolHistoryPoint } from "../lib/mempoolHistory";
import type { Fees, MempoolBlock, MempoolInfo, RecentTx } from "../lib/types";
import { useApi } from "../lib/useApi";

const HISTORY_RANGES = ["1h", "6h", "24h", "7d", "30d"] as const;
type HistoryRange = (typeof HISTORY_RANGES)[number];

const HISTORY_LIMIT = 720;
const REFRESH_MS = 60_000;

interface HistoryResponse {
  network: string;
  range: HistoryRange;
  limit: number;
  points: MempoolHistoryPoint[];
}

function historyPoints(data: HistoryResponse | null): MempoolHistoryPoint[] | null {
  if (!data || !Array.isArray(data.points)) return null;
  return data.points;
}

export function Mempool() {
  const [range, setRange] = useState<HistoryRange>("24h");
  const [tick, setTick] = useState(0);

  // One page-level tick keeps the live panels and the history chart in sync.
  useEffect(() => {
    const id = window.setInterval(() => setTick((value) => value + 1), REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);

  const { data: mem, loading, error } = useApi<MempoolInfo>("/mempool", tick);
  const { data: fees } = useApi<Fees>("/mempool/fees", tick);
  const { data: projection } = useApi<MempoolBlock[]>("/mempool/projection", tick);
  const { data: recent } = useApi<RecentTx[]>("/recent", tick);
  const { data: estimates } = useApi<Record<string, number>>("/fee-estimates", tick);
  const history = useApi<HistoryResponse>(
    `/mempool/history?range=${range}&limit=${HISTORY_LIMIT}`,
    tick,
  );

  const points = historyPoints(history.data);

  const feeCards: { label: string; value?: number; hint: string }[] = [
    { label: "Fastest", value: fees?.fastestFee, hint: "next block" },
    { label: "Half hour", value: fees?.halfHourFee, hint: "~3 blocks" },
    { label: "Hour", value: fees?.hourFee, hint: "~6 blocks" },
    { label: "Economy", value: fees?.economyFee, hint: "no rush" },
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Mempool</h1>
          <p>Transactions waiting for a block, the fee ladder and the projected next blocks.</p>
        </div>
      </div>

      <StateView loading={loading && !mem} error={error}>
        <div className="stat-strip" style={{ gridTemplateColumns: "repeat(4, minmax(0,1fr))" }}>
          <div className="stat">
            <label>Transactions</label>
            <div className="value">{mem ? fmtNum(mem.count) : "…"}</div>
            <div className="sub">{mem ? fmtBytes(mem.vsize) : " "}</div>
          </div>
          {feeCards.map((c) => (
            <div className="stat" key={c.label}>
              <label>{c.label} fee</label>
              <div className="value">{c.value !== undefined ? `${c.value} sat/vB` : "…"}</div>
              <div className="sub">{c.hint}</div>
            </div>
          ))}
        </div>

        <Panel
          title="Mempool history"
          action={
            <div className="btn-row" style={{ padding: 0 }} aria-label="History range">
              {HISTORY_RANGES.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`btn${range === value ? " primary" : ""}`}
                  aria-pressed={range === value}
                  onClick={() => setRange(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          }
          style={{ marginBottom: 12 }}
        >
          <div style={{ padding: "14px 16px", minWidth: 0 }}>
            <MempoolHistoryChart
              points={points ?? []}
              loading={history.loading && !history.data}
              error={history.error}
              title={`Fee rates and transaction count · ${range}`}
            />
          </div>
        </Panel>

        <div className="split">
          <Panel title="Projected blocks" action={projection ? <span className="badge">{projection.length} blocks</span> : null}>
            {(projection ?? []).slice(0, 8).map((b, i) => (
              <div className="row" key={i}>
                <div className="row-icon">#{i + 1}</div>
                <div className="row-main">
                  <div className="row-title">
                    {fmtNum(b.nTx)} txs
                    <Badge tone="blue">median {Math.round(b.medianFee)} sat/vB</Badge>
                  </div>
                  <div className="row-sub">
                    {fmtBytes(b.blockVSize)} · fee range {Math.round(Math.min(...b.feeRange))}–
                    {Math.round(Math.max(...b.feeRange))} sat/vB
                  </div>
                </div>
                <div className="row-meta">{(b.totalFees / 1e8).toFixed(4)} BTC</div>
              </div>
            ))}
            {!projection ? <div className="state">Loading projection…</div> : null}
          </Panel>

          <Panel title="Latest mempool transactions">
            {(recent ?? []).slice(0, 8).map((tx) => (
              <RecentTxRow key={tx.txid} tx={tx} />
            ))}
            {!recent ? <div className="state">Loading…</div> : null}
          </Panel>
        </div>

        {mem ? (
          <Panel title="Fee histogram (vsize by fee rate)" style={{ marginTop: 12 }}>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>sat/vB</th>
                    <th>vsize</th>
                    <th>share</th>
                  </tr>
                </thead>
                <tbody>
                  {[...mem.fee_histogram]
                    .reverse()
                    .slice(0, 14)
                    .map(([rate, vsize]) => (
                      <tr key={rate}>
                        <td>{rate.toFixed(1)}</td>
                        <td>{fmtBytes(vsize)}</td>
                        <td>{((vsize / mem.vsize) * 100).toFixed(1)}%</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </Panel>
        ) : null}

        {estimates ? (
          <Panel title="Node fee estimates" style={{ marginTop: 12 }} action={<span className="badge">Esplora estimator</span>}>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Target</th>
                    <th>Fee rate</th>
                  </tr>
                </thead>
                <tbody>
                  {[1, 2, 3, 6, 10, 20, 144, 504, 1008]
                    .filter((t) => estimates[String(t)] !== undefined)
                    .map((t) => (
                      <tr key={t}>
                        <td>{t === 1 ? "next block" : `${t} blocks`}</td>
                        <td className="mono">{estimates[String(t)].toFixed(2)} sat/vB</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div className="panel-pad fine">The confirmation target is blocks, not minutes: 144 ≈ one day, 1008 ≈ one week.</div>
          </Panel>
        ) : null}
      </StateView>
    </>
  );
}