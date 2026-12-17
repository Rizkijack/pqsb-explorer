import { useState } from "react";
import { Panel, StateView } from "../components/ui";
import { CountUp } from "../components/CountUp";
import { fmtHashrate, fmtNum, fmtPercent } from "../lib/format";
import type { MiningData, MiningHistory } from "../lib/types";
import { useApi } from "../lib/useApi";

export function Mining() {
  const { data, loading, error } = useApi<MiningData>("/mining");
  const { data: history } = useApi<MiningHistory>("/mining/history");
  const diff = data?.difficulty;
  const pools = data?.pools?.pools ?? [];
  const hashrate = data?.hashrate?.currentHashrate;
  const hashrateHistory = (data?.hashrate?.hashrates ?? []).map((h) => h.avgHashrate);
  const difficultyHistory = (data?.hashrate?.difficulty ?? []).map((d) => d.difficulty);
  const [range, setRange] = useState<"all" | "1y" | "90d">("all");

  const diffPoints = (history?.difficulty ?? []).map((d) => ({ x: d.time, y: d.difficulty }));
  const maxX = diffPoints.length ? diffPoints[diffPoints.length - 1].x : 0;
  const windowSec = range === "1y" ? 365 * 86400 : range === "90d" ? 90 * 86400 : Infinity;
  const shownPoints = windowSec === Infinity ? diffPoints : diffPoints.filter((p) => p.x >= maxX - windowSec);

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
            <div className="value">
              <CountUp value={data?.hashrate?.currentDifficulty ?? 0} format={(n) => fmtNum(Math.round(n))} />
            </div>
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
            <div className="value">
              <CountUp value={hashrate ?? 0} format={(n) => fmtHashrate(n)} />
            </div>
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
                {pools.map((pool) => {
                  const total = data?.pools?.blockCount ?? 0;
                  const share = total ? (pool.blockCount / total) * 100 : 0;
                  return (
                    <tr key={pool.poolId}>
                      <td>{pool.rank}</td>
                      <td>{pool.name}</td>
                      <td>{fmtNum(pool.blockCount)}</td>
                      <td style={{ minWidth: 150 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <div className="progress" style={{ flex: 1, margin: 0, height: 6 }}>
                            <div style={{ width: `${Math.min(100, share)}%` }} />
                          </div>
                          <span style={{ minWidth: 44, textAlign: "right" }}>{fmtPercent(share, 1)}</span>
                        </div>
                      </td>
                      <td>{fmtNum(pool.emptyBlocks)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pools.length === 0 ? <div className="state">No pool data.</div> : null}
          </div>
        </Panel>

        <div style={{ height: 12 }} />

        <Panel
          title="Difficulty history, full chain"
          action={
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className="badge">{fmtNum(shownPoints.length)} epochs</span>
              {(["all", "1y", "90d"] as const).map((r) => (
                <button
                  key={r}
                  className={`btn${range === r ? " primary" : ""}`}
                  style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                  onClick={() => setRange(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          }
        >
          <div style={{ padding: 16 }}>
            <BigChart points={shownPoints} color="var(--accent)" formatY={fmtNum} />
            <div className="sub" style={{ marginTop: 6 }}>
              Every difficulty adjustment since block 0 (mempool.space). The flat start is the early era; the curve is
              the exponential growth of the network. Switch the range to zoom in.
            </div>
          </div>
        </Panel>
      </StateView>
    </>
  );
}

function BigChart({
  points,
  color,
  formatY,
}: {
  points: { x: number; y: number }[];
  color: string;
  formatY: (n: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return <div className="state">No history yet.</div>;
  const w = 960;
  const h = 240;
  const padL = 8;
  const padR = 64;
  const padT = 12;
  const padB = 26;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * (w - padL - padR);
  const sy = (y: number) => h - padB - ((y - yMin) / (yMax - yMin || 1)) * (h - padT - padB);
  const line = points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");
  const area = `${line} L${sx(xMax).toFixed(1)},${(h - padB).toFixed(1)} L${sx(xMin).toFixed(1)},${(h - padB).toFixed(1)} Z`;
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + f * (yMax - yMin));
  const xTicks = [0, 0.5, 1].map((f) => xMin + f * (xMax - xMin));
  const date = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width="100%"
      height={h}
      role="img"
      aria-label="Difficulty history"
      style={{ cursor: "crosshair" }}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * w;
        let best = 0;
        let bestD = Infinity;
        points.forEach((p, i) => {
          const dist = Math.abs(sx(p.x) - x);
          if (dist < bestD) {
            bestD = dist;
            best = i;
          }
        });
        setHover(best);
      }}
      onMouseLeave={() => setHover(null)}
    >
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={w - padR} y1={sy(t)} y2={sy(t)} stroke="var(--border-soft)" strokeWidth="1" />
          <text x={w - padR + 6} y={sy(t) + 3} fill="var(--muted)" fontSize="10">
            {formatY(t)}
          </text>
        </g>
      ))}
      {xTicks.map((t) => (
        <text key={t} x={sx(t)} y={h - 8} fill="var(--muted)" fontSize="10" textAnchor={t === xMin ? "start" : t === xMax ? "end" : "middle"}>
          {date(t)}
        </text>
      ))}
      <path d={area} fill={color} opacity="0.08" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      {hover !== null ? (
        <g pointerEvents="none">
          <line
            x1={sx(points[hover].x)}
            x2={sx(points[hover].x)}
            y1={padT}
            y2={h - padB}
            stroke={color}
            strokeDasharray="3 3"
            opacity="0.6"
          />
          <circle cx={sx(points[hover].x)} cy={sy(points[hover].y)} r="3.2" fill={color} />
          <text
            x={Math.min(sx(points[hover].x) + 8, w - padR - 96)}
            y={padT + 12}
            fill="var(--text)"
            fontSize="11"
            fontFamily="var(--mono)"
          >
            {date(points[hover].x)}
          </text>
          <text
            x={Math.min(sx(points[hover].x) + 8, w - padR - 96)}
            y={padT + 26}
            fill="var(--muted)"
            fontSize="11"
            fontFamily="var(--mono)"
          >
            {formatY(points[hover].y)}
          </text>
        </g>
      ) : null}
    </svg>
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
