export type MempoolFeeKey =
  | "fastestFee"
  | "halfHourFee"
  | "hourFee"
  | "economyFee"
  | "minimumFee";

export interface MempoolHistoryPoint {
  /** Unix seconds. */
  ts: number;
  count: number;
  vsize?: number;
  totalFee?: number;
  feeHistogram?: [number, number][];
  fees?: Partial<Record<MempoolFeeKey, number>>;
}

export interface ChartPoint {
  ts: number;
  value: number | null;
}

export interface MempoolChartSeries {
  key: string;
  label: string;
  color: string;
  axis: "fee" | "count";
  points: ChartPoint[];
}

export interface NormalizedMempoolPoint {
  ts: number;
  count: number;
  fees: Partial<Record<MempoolFeeKey, number>>;
}

export interface MempoolChartData {
  points: NormalizedMempoolPoint[];
  feeSeries: MempoolChartSeries[];
  countSeries: MempoolChartSeries;
  xDomain: [number, number];
  feeDomain: [number, number];
  countDomain: [number, number];
}

export const FEE_SERIES = [
  { key: "fastestFee", label: "Fastest", color: "#f97316" },
  { key: "halfHourFee", label: "Half hour", color: "#eab308" },
  { key: "hourFee", label: "Hour", color: "#22c55e" },
  { key: "economyFee", label: "Economy", color: "#38bdf8" },
] as const;

export const COUNT_SERIES = {
  key: "count",
  label: "Mempool txs",
  color: "#a78bfa",
} as const;

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function sortedUniquePoints(
  points: readonly MempoolHistoryPoint[],
): NormalizedMempoolPoint[] {
  const byTimestamp = new Map<number, NormalizedMempoolPoint>();
  for (const point of points) {
    if (!point || !Number.isFinite(point.ts) || point.ts <= 0) continue;
    const count = finiteNonNegative(point.count);
    if (count === null) continue;
    const fees: Partial<Record<MempoolFeeKey, number>> = {};
    for (const key of [
      "fastestFee",
      "halfHourFee",
      "hourFee",
      "economyFee",
      "minimumFee",
    ] as const) {
      const value = finiteNonNegative(point.fees?.[key]);
      if (value !== null) fees[key] = value;
    }
    byTimestamp.set(Math.floor(point.ts), { ts: Math.floor(point.ts), count, fees });
  }
  return [...byTimestamp.values()].sort((a, b) => a.ts - b.ts);
}

function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return nice * magnitude;
}

/**
 * Normalize API/DB snapshots into chart-ready series. This is intentionally
 * pure so the presentational component never has to fetch or validate data.
 */
export function formatMempoolHistoryData(
  input: readonly MempoolHistoryPoint[],
): MempoolChartData {
  const points = sortedUniquePoints(input);
  const feeSeries: MempoolChartSeries[] = FEE_SERIES.map((series) => ({
    ...series,
    axis: "fee",
    points: points.map((point) => ({
      ts: point.ts,
      value: point.fees[series.key] ?? null,
    })),
  }));
  const countSeries: MempoolChartSeries = {
    ...COUNT_SERIES,
    axis: "count",
    points: points.map((point) => ({ ts: point.ts, value: point.count })),
  };

  const feeValues = feeSeries.flatMap((series) =>
    series.points.flatMap((point) => (point.value === null ? [] : [point.value])),
  );
  const counts = points.map((point) => point.count);
  const maxFee = feeValues.reduce((max, value) => Math.max(max, value), 1);
  const maxCount = counts.reduce((max, value) => Math.max(max, value), 1);
  const first = points[0]?.ts ?? 0;
  const last = points[points.length - 1]?.ts ?? first;

  return {
    points,
    feeSeries,
    countSeries,
    xDomain: [first, last],
    feeDomain: [0, niceCeil(maxFee)],
    countDomain: [0, niceCeil(maxCount)],
  };
}

export function formatChartTime(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

export function formatChartDateTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString("en-GB", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

export function formatFeeRate(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} sat/vB`;
}

export function formatMempoolCount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}