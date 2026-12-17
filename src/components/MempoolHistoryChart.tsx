import { useMemo, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  formatChartDateTime,
  formatChartTime,
  formatFeeRate,
  formatMempoolCount,
  formatMempoolHistoryData,
  type MempoolHistoryPoint,
} from "../lib/mempoolHistory";

export interface MempoolHistoryChartProps {
  /** Snapshot rows returned by the history API. No fetching happens here. */
  points?: readonly MempoolHistoryPoint[];
  loading?: boolean;
  error?: string | null;
  title?: string;
  /** SVG viewBox height; width always follows the container. */
  height?: number;
}

const WIDTH = 960;
const PAD = { left: 76, right: 72, top: 24, bottom: 42 };

function linePath(
  points: readonly { ts: number; value: number | null }[],
  x: (ts: number) => number,
  y: (value: number) => number,
): string {
  let path = "";
  let drawing = false;
  for (const point of points) {
    if (point.value === null) {
      drawing = false;
      continue;
    }
    path += `${drawing ? "L" : "M"}${x(point.ts).toFixed(2)},${y(point.value).toFixed(2)} `;
    drawing = true;
  }
  return path.trim();
}

function nearestPointIndex(
  event: ReactPointerEvent<SVGSVGElement>,
  xFor: (ts: number) => number,
  timestamps: readonly number[],
): number | null {
  if (timestamps.length === 0) return null;
  let localX: number;
  try {
    const svg = event.currentTarget;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    localX = point.matrixTransform(matrix.inverse()).x;
  } catch {
    return null;
  }
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < timestamps.length; i++) {
    const next = Math.abs(xFor(timestamps[i]) - localX);
    if (next < distance) {
      distance = next;
      best = i;
    }
  }
  return best;
}

/**
 * Responsive, dependency-free mempool history chart. It renders fee-rate
 * series on the left axis and transaction count on the right axis.
 */
export function MempoolHistoryChart({
  points = [],
  loading = false,
  error = null,
  title = "Mempool history",
  height = 320,
}: MempoolHistoryChartProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const data = useMemo(() => formatMempoolHistoryData(points), [points]);

  if (loading) {
    return (
      <div role="status" style={{ padding: 24, color: "var(--muted)", fontSize: 13 }}>
        Loading mempool history…
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" style={{ padding: 24, color: "var(--red)", fontSize: 13 }}>
        Could not load mempool history: {error}
      </div>
    );
  }
  if (data.points.length === 0) {
    return (
      <div style={{ padding: 24, color: "var(--muted)", fontSize: 13 }}>
        No mempool snapshots yet. The chart will appear after the first history sample.
      </div>
    );
  }

  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = height - PAD.top - PAD.bottom;
  const [xMin, xMax] = data.xDomain;
  const [feeMin, feeMax] = data.feeDomain;
  const [countMin, countMax] = data.countDomain;
  const xFor = (ts: number) =>
    xMin === xMax
      ? PAD.left + plotWidth / 2
      : PAD.left + ((ts - xMin) / (xMax - xMin)) * plotWidth;
  const feeFor = (value: number) =>
    PAD.top + (1 - (value - feeMin) / (feeMax - feeMin || 1)) * plotHeight;
  const countFor = (value: number) =>
    PAD.top + (1 - (value - countMin) / (countMax - countMin || 1)) * plotHeight;
  const timestamps = data.points.map((point) => point.ts);
  const xTicks = [...new Set([xMin, Math.round((xMin + xMax) / 2), xMax])];
  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const hovered = hoverIndex === null ? null : data.points[hoverIndex];
  const hoveredX = hovered ? xFor(hovered.ts) : null;
  const tooltipWidth = 212;
  const tooltipX =
    hoveredX === null
      ? 0
      : hoveredX + 14 + tooltipWidth > WIDTH - PAD.right
        ? Math.max(PAD.left, hoveredX - tooltipWidth - 14)
        : hoveredX + 14;

  return (
    <div style={{ width: "100%", minWidth: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          marginBottom: 8,
        }}
      >
        <strong style={{ fontSize: 13 }}>{title}</strong>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11 }}>
          {data.feeSeries.map((series) => (
            <span key={series.key} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span
                aria-hidden="true"
                style={{ width: 14, height: 2, background: series.color, display: "inline-block" }}
              />
              {series.label}
            </span>
          ))}
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <span
              aria-hidden="true"
              style={{
                width: 14,
                height: 3,
                background: data.countSeries.color,
                display: "inline-block",
              }}
            />
            {data.countSeries.label} (right)
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${WIDTH} ${height}`}
        width="100%"
        role="img"
        aria-label={`${title}: fee rates and mempool transaction count`}
        style={{ display: "block", width: "100%", height: "auto", overflow: "visible" }}
        onPointerMove={(event) => {
          const index = nearestPointIndex(event, xFor, timestamps);
          if (index !== null) setHoverIndex(index);
        }}
        onPointerLeave={() => setHoverIndex(null)}
      >
        {yTicks.map((ratio) => {
          const feeValue = feeMin + (feeMax - feeMin) * ratio;
          const countValue = countMin + (countMax - countMin) * ratio;
          const y = PAD.top + (1 - ratio) * plotHeight;
          return (
            <g key={ratio}>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y}
                y2={y}
                stroke="var(--border-soft)"
                strokeWidth="1"
              />
              <text x={PAD.left - 8} y={y + 3} textAnchor="end" fontSize="10" fill="var(--muted)">
                {formatFeeRate(feeValue)}
              </text>
              <text
                x={WIDTH - PAD.right + 8}
                y={y + 3}
                textAnchor="start"
                fontSize="10"
                fill="var(--muted)"
              >
                {formatMempoolCount(countValue)}
              </text>
            </g>
          );
        })}

        {xTicks.map((ts, index) => (
          <text
            key={`${ts}-${index}`}
            x={xFor(ts)}
            y={height - 12}
            textAnchor={index === 0 ? "start" : index === xTicks.length - 1 ? "end" : "middle"}
            fontSize="10"
            fill="var(--muted)"
          >
            {formatChartTime(ts)} UTC
          </text>
        ))}

        {data.feeSeries.map((series) => (
          <path
            key={series.key}
            d={linePath(series.points, xFor, feeFor)}
            fill="none"
            stroke={series.color}
            strokeWidth="1.7"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path
          d={linePath(data.countSeries.points, xFor, countFor)}
          fill="none"
          stroke={data.countSeries.color}
          strokeWidth="2"
          strokeDasharray="5 3"
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />

        {data.points.length === 1
          ? [
              ...data.feeSeries.map((series) => ({
                key: series.key,
                point: series.points[0],
                y: feeFor,
                color: series.color,
              })),
              {
                key: "count",
                point: data.countSeries.points[0],
                y: countFor,
                color: data.countSeries.color,
              },
            ].map((series) =>
              series.point.value === null ? null : (
                <circle
                  key={series.key}
                  cx={xFor(series.point.ts)}
                  cy={series.y(series.point.value)}
                  r="3.5"
                  fill={series.color}
                />
              ),
            )
          : null}

        {hovered && hoveredX !== null ? (
          <g pointerEvents="none">
            <line
              x1={hoveredX}
              x2={hoveredX}
              y1={PAD.top}
              y2={height - PAD.bottom}
              stroke="var(--muted)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <rect
              x={tooltipX}
              y={PAD.top}
              width={tooltipWidth}
              height={126}
              rx={6}
              fill="var(--panel)"
              stroke="var(--border)"
            />
            <text x={tooltipX + 10} y={PAD.top + 18} fontSize="11" fill="var(--text)">
              {formatChartDateTime(hovered.ts)} UTC
            </text>
            <text x={tooltipX + 10} y={PAD.top + 37} fontSize="11" fill={data.countSeries.color}>
              Mempool count: {formatMempoolCount(hovered.count)} txs
            </text>
            {data.feeSeries.map((series, index) => {
              const value = hovered.fees[series.key as keyof typeof hovered.fees];
              return (
                <text
                  key={series.key}
                  x={tooltipX + 10}
                  y={PAD.top + 55 + index * 16}
                  fontSize="11"
                  fill={series.color}
                >
                  {series.label}: {typeof value === "number" ? formatFeeRate(value) : "—"}
                </text>
              );
            })}
          </g>
        ) : null}
      </svg>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: 12,
          color: "var(--muted)",
          fontSize: 11,
          marginTop: 4,
        }}
      >
        <span>Left axis: recommended fee rate (sat/vB)</span>
        <span>Right axis: unconfirmed transaction count</span>
      </div>
    </div>
  );
}

export default MempoolHistoryChart;