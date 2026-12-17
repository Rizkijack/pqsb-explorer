import type { FngResponse } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Badge, Panel } from "./ui";

const CLASS_COLORS: Record<string, string> = {
  "Extreme Fear": "#ef4444",
  Fear: "#f97316",
  Neutral: "#eab308",
  Greed: "#84cc16",
  "Extreme Greed": "#22c55e",
};

const colorOf = (cls: string): string => CLASS_COLORS[cls] ?? "var(--accent)";

export function FearGreed() {
  const { data } = useApi<FngResponse>("/fng?limit=14");
  const entries = data?.data ?? [];
  const now = entries[0];
  const value = now ? Number(now.value) : null;
  const color = now ? colorOf(now.value_classification) : "var(--accent)";

  return (
    <Panel
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          Fear &amp; Greed Index <Badge tone="blue">alternative.me</Badge>
        </span>
      }
      action={now ? <span className="badge" style={{ color, borderColor: color }}>{now.value_classification}</span> : null}
      style={{ marginBottom: 12 }}
    >
      {value !== null ? (
        <div className="fng-head">
          <div className="fng-now" style={{ color }}>
            {value}
          </div>
          <div className="fng-scale">
            <div className="fng-track">
              <div className="fng-marker" style={{ left: `${value}%`, borderColor: color }} />
            </div>
            <div className="fng-labels">
              <span>0 · extreme fear</span>
              <span>50 · neutral</span>
              <span>100 · extreme greed</span>
            </div>
          </div>
        </div>
      ) : null}

      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Date</th>
              <th>Index</th>
              <th style={{ width: "52%" }}>Bar</th>
              <th>Sentiment</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const v = Number(e.value);
              const c = colorOf(e.value_classification);
              return (
                <tr key={e.timestamp}>
                  <td className="mono">{new Date(Number(e.timestamp) * 1000).toISOString().slice(0, 10)}</td>
                  <td className="mono" style={{ color: c }}>
                    {v}
                  </td>
                  <td>
                    <div className="fng-bar">
                      <div style={{ width: `${v}%`, background: c }} />
                    </div>
                  </td>
                  <td style={{ color: c }}>{e.value_classification}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!data ? <div className="state">Loading index…</div> : null}
      <div className="panel-pad fine">
        Daily sentiment index by alternative.me (volatility, momentum, social media, surveys, dominance, trends). An
        opinion metric, not on-chain data. Ranges: 0-24 extreme fear, 25-49 fear, 50 neutral, 51-74 greed, 75-100
        extreme greed.
      </div>
    </Panel>
  );
}
