import { Panel, StateView } from "../components/ui";
import { fmtHashrate, fmtNum, fmtPercent } from "../lib/format";
import type { MiningData } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Mining() {
  const { data, loading, error } = useApi<MiningData>("/mining");
  const diff = data?.difficulty;
  const pools = data?.pools?.pools ?? [];
  const hashrate = data?.hashrate?.currentHashrate;
  const hashrateHistory = (data?.hashrate?.hashrates ?? []).map((h) => h.avgHashrate);
  const difficultyHistory = (data?.hashrate?.difficulty ?? []).map((d) => d.difficulty);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Mining</h1>
          <p>Difficulty adjustment, estimated network hashrate and the block share of mining pools over 24 hours.</p>
        </div>
      </div>

      <StateView loading={loading && !data} error={error}>
        <div className="grid-3" style={{ marginBottom: 12 }}>
          <div className="kpi">
            <label>Difficulty</label>
            <div className="value">{fmtNum(data?.hashrate?.currentDifficulty)}</div>
            <div className="sub">
              {diff ? `adjustment ${fmtPercent(diff.difficultyChange)} in ${fmtNum(diff.remainingBlocks)} blocks` : " "}
            </div>
            {diff ? (
              <>
                <div className="progress">
                  <div style={{ width: `${Math.min(100, Math.max(0, diff.progressPercent))}%` }} />
                </div>
                <div className="sub">{diff.progressPercent.toFixed(2)}% of the epoch done</div>
              </>
            ) : null}
            <Sparkline values={difficultyHistory} color="var(--purple)" label="difficulty samples" />
          </div>
          <div className="kpi">
            <label>Network hashrate (estimate)</label>
            <div className="value">{fmtHashrate(hashrate)}</div>
            <div className="sub">mempool.space estimate from difficulty and block times</div>
            <Sparkline values={hashrateHistory} label="hashrate samples, 3 days" />
          </div>
          <div className="kpi">
            <label>Block subsidy</label>
            <div className="value">3.125 BTC</div>
            <div className="sub">halving 4, after block 840,000</div>
          </div>
        </div>

        <Panel title="Mining pools, last 24 hours" action={data?.pools ? <span className="badge">{fmtNum(data.pools.blockCount)} blocks</span> : null}>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Pool</th>
                  <th>Blocks</th>
                  <th>Share</th>
                  <th>Empty blocks</th>
                </tr>
              </thead>
              <tbody>
                {pools.map((p) => (
                  <tr key={p.poolId}>
                    <td>{p.rank}</td>
                    <td>{p.name}</td>
                    <td>{fmtNum(p.blocks)}</td>
                    <td style={{ minWidth: 150 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <div className="progress" style={{ flex: 1, margin: 0, height: 6 }}>
                          <div style={{ width: `${Math.min(100, p.sharePercent)}%` }} />
                        </div>
                        <span style={{ minWidth: 44, textAlign: "right" }}>{fmtPercent(p.sharePercent, 1)}</span>
                      </div>
                    </td>
                    <td>{fmtNum(p.emptyBlocks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pools.length === 0 ? <div className="state">No pool data.</div> : null}
          </div>
        </Panel>
      </StateView>
    </>
  );
}

function Sparkline({ values, color = "var(--accent)", label }: { values: number[]; color?: string; label?: string }) {
  if (values.length < 2) return null;
  const w = 320;
  const h = 44;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <div style={{ marginTop: 10 }}>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" role="img" aria-label={label}>
        <polyline points={points} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
      </svg>
      {label ? <div className="sub">{label}</div> : null}
    </div>
  );
}
