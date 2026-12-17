import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { fmtUsd } from "../lib/format";
import { useNetwork } from "../lib/network";
import type { Price } from "../lib/types";
import { CountUp } from "./CountUp";
import { Badge, Panel } from "./ui";

interface Point {
  t: number; // ms
  p: number;
}

const STORE_KEY = "pqsb.price.series.v1";
const CAP = 720;
const RANGES = [
  { id: "1h", label: "1h", sec: 3600 },
  { id: "6h", label: "6h", sec: 6 * 3600 },
  { id: "24h", label: "24h", sec: 86400 },
] as const;

type RangeId = (typeof RANGES)[number]["id"];

function loadStored(): Point[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (x): x is Point =>
        !!x && typeof (x as Point).t === "number" && typeof (x as Point).p === "number" && (x as Point).p > 0,
    );
  } catch {
    return [];
  }
}

function saveStored(points: Point[]): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(points.slice(-CAP)));
  } catch {
    // storage may be full or blocked: the chart still works for this session
  }
}

function merge(a: Point[], b: Point[]): Point[] {
  const map = new Map<number, number>();
  for (const p of [...a, ...b]) map.set(p.t, p.p);
  return [...map.entries()]
    .map(([t, p]) => ({ t, p }))
    .sort((x, y) => x.t - y.t)
    .slice(-CAP);
}

export function PriceChart() {
  const network = useNetwork();
  const mainnet = network === "mainnet";
  const [series, setSeries] = useState<Point[]>(() => loadStored());
  const [range, setRange] = useState<RangeId>("6h");
  const [seedFailed, setSeedFailed] = useState(false);

  // Historical seed (CoinGecko through our worker), once per network visit.
  useEffect(() => {
    if (!mainnet) return;
    let alive = true;
    api<{ prices: [number, number][] }>("/price/history?days=1")
      .then((d) => {
        if (!alive || !Array.isArray(d.prices)) return;
        const pts = d.prices.map(([t, p]) => ({ t, p })).filter((x) => x.p > 0);
        setSeries((prev) => {
          const merged = merge(prev, pts);
          saveStored(merged);
          return merged;
        });
      })
      .catch(() => {
        if (alive) setSeedFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [mainnet]);

  // Live poll every 15 s.
  useEffect(() => {
    if (!mainnet) return;
    let alive = true;
    const poll = async () => {
      try {
        const price = await api<Price>("/price");
        if (!alive || !(price.USD > 0)) return;
        const point = { t: Date.now(), p: price.USD };
        setSeries((prev) => {
          const merged = merge(prev, [point]);
          saveStored(merged);
          return merged;
        });
      } catch {
        // keep the last known series
      }
    };
    void poll();
    const timer = setInterval(poll, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [mainnet]);

  const rangeSec = RANGES.find((r) => r.id === range)?.sec ?? 21600;
  const now = Date.now();
  const shown = series.filter((p) => p.t >= now - rangeSec * 1000);
  const last = series.length ? series[series.length - 1].p : null;
  const first = shown.length ? shown[0].p : null;
  const delta = first && last ? ((last - first) / first) * 100 : null;

  return (
    <Panel
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          BTC price <Badge tone="green">live</Badge>
        </span>
      }
      action={
        <div style={{ display: "flex", gap: 6 }}>
          {RANGES.map((r) => (
            <button
              key={r.id}
              className={`btn${range === r.id ? " primary" : ""}`}
              style={{ height: 24, padding: "0 8px", fontSize: 11 }}
              onClick={() => setRange(r.id)}
            >
              {r.label}
            </button>
          ))}
        </div>
      }
    >
      {!mainnet ? (
        <div className="panel-pad" style={{ color: "var(--muted)", fontSize: 12.5 }}>
          Live BTC price is available on Bitcoin mainnet only. Switch the network in the top bar to see the chart.
        </div>
      ) : (
        <div className="price-wrap">
          <div className="price-head">
            <div className="price-now">
              {last ? <CountUp value={last} format={(n) => fmtUsd(n)} /> : "…"}
            </div>
            <div className="price-sub">
              {delta !== null ? (
                <span style={{ color: delta >= 0 ? "var(--green)" : "var(--red)" }}>
                  {delta >= 0 ? "+" : ""}
                  {delta.toFixed(2)}% · {range}
                </span>
              ) : (
                <span>collecting points…</span>
              )}
              <span style={{ color: "var(--muted)" }}> · refreshed every 15 s</span>
            </div>
          </div>
          <PriceSvg points={shown} range={range} />
          <div className="price-foot">
            Seeded with 5-minute closes from CoinGecko, then a live poll of the mempool.space price. The series is kept
            in this browser ({series.length} points).
            {seedFailed ? " History seed was unavailable, so only live points are shown." : ""}
          </div>
        </div>
      )}
    </Panel>
  );
}

function PriceSvg({ points, range }: { points: Point[]; range: string }) {
  if (points.length < 2) {
    return (
      <div className="state" style={{ padding: "40px 16px" }}>
        Collecting price points… the chart draws itself once there are two.
      </div>
    );
  }
  const W = 960;
  const H = 220;
  const padL = 8;
  const padR = 76;
  const padT = 14;
  const padB = 24;
  const xs = points.map((p) => p.t);
  const ys = points.map((p) => p.p);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const span = yMax - yMin || 1;
  const lo = yMin - span * 0.08;
  const hi = yMax + span * 0.08;
  const sx = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * (W - padL - padR);
  const sy = (y: number) => H - padB - ((y - lo) / (hi - lo || 1)) * (H - padT - padB);
  const line = points.map((p, i) => `${i ? "L" : "M"}${sx(p.t).toFixed(1)},${sy(p.p).toFixed(1)}`).join(" ");
  const area = `${line} L${sx(xMax).toFixed(1)},${H - padB} L${sx(xMin).toFixed(1)},${H - padB} Z`;
  const yTicks = [lo, (lo + hi) / 2, hi];
  const xTicks = [xMin, (xMin + xMax) / 2, xMax];
  const clock = (t: number) =>
    new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const lastPoint = points[points.length - 1];
  const rising = lastPoint.p >= points[0].p;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" aria-label="BTC price chart">
      <defs>
        <linearGradient id="price-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={rising ? "#22c55e" : "#ef4444"} stopOpacity="0.28" />
          <stop offset="100%" stopColor={rising ? "#22c55e" : "#ef4444"} stopOpacity="0" />
        </linearGradient>
      </defs>
      {yTicks.map((t) => (
        <g key={t}>
          <line x1={padL} x2={W - padR} y1={sy(t)} y2={sy(t)} stroke="var(--border-soft)" strokeWidth="1" />
          <text x={W - padR + 6} y={sy(t) + 3} fill="var(--muted)" fontSize="10">
            {fmtUsd(t)}
          </text>
        </g>
      ))}
      {xTicks.map((t) => (
        <text
          key={t}
          x={sx(t)}
          y={H - 8}
          fill="var(--muted)"
          fontSize="10"
          textAnchor={t === xMin ? "start" : t === xMax ? "end" : "middle"}
        >
          {clock(t)} UTC
        </text>
      ))}
      <path d={area} fill="url(#price-area)" />
      <path
        key={range}
        className="price-line"
        d={line}
        pathLength={1}
        fill="none"
        stroke={rising ? "var(--green)" : "var(--red)"}
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
      />
      <circle className="price-dot" cx={sx(lastPoint.t)} cy={sy(lastPoint.p)} r="4" fill={rising ? "var(--green)" : "var(--red)"} />
    </svg>
  );
}
