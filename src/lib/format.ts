export function shortHash(hash: string | null | undefined, head = 8, tail = 6): string {
  if (!hash) return "—";
  if (hash.length <= head + tail + 1) return hash;
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

export function fmtNum(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

const SATS = 1e8;

export function fmtBtc(sats: number | null | undefined, dp = 8): string {
  if (sats === null || sats === undefined) return "—";
  const btc = sats / SATS;
  const fixed = btc.toFixed(dp);
  return `${dp > 4 ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed} BTC`;
}

export function fmtBtcShort(sats: number | null | undefined): string {
  if (sats === null || sats === undefined) return "—";
  if (sats === 0) return "0 BTC";
  if (Math.abs(sats) < 10_000) return `${fmtNum(sats)} sats`;
  return fmtBtc(sats, 4);
}

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n >= 100 ? 0 : 2 });
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`;
  return `${(n / 1_000_000).toFixed(2)} MB`;
}

export function fmtVsize(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : `${fmtNum(n)} vB`;
}

export function satVb(fee: number | null | undefined, vsize: number | null | undefined): string {
  if (!fee || !vsize) return "—";
  return `${(fee / vsize).toFixed(2)} sat/vB`;
}

export function timeAgo(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return "—";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  if (diff < 5) return "just now";
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return fmtDate(unixSeconds);
}

export function fmtDate(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return "—";
  return new Date(unixSeconds * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export function formatBlockTime(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}m ${s}s`;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (!ms || ms < 0) return "—";
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function fmtHashrate(h: number | null | undefined): string {
  if (!h) return "—";
  const units = ["H/s", "kH/s", "MH/s", "GH/s", "TH/s", "PH/s", "EH/s", "ZH/s"];
  let v = h;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(2)} ${units[i]}`;
}

export function fmtPercent(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return "—";
  return `${n.toFixed(digits)}%`;
}

export function decodeOpReturn(hex: string): string | null {
  // OP_RETURN push: 6a <len> <data...>
  const h = hex.toLowerCase();
  if (!h.startsWith("6a")) return null;
  let i = 2;
  const head = h.slice(i, i + 2);
  let len = parseInt(head, 16);
  i += 2;
  if (head === "4c") {
    len = parseInt(h.slice(i, i + 2), 16);
    i += 2;
  }
  const data = h.slice(i, i + len * 2);
  if (!data) return "";
  const ascii = data.replace(/(..)/g, (_m, pair: string) => {
    const c = parseInt(pair, 16);
    return c >= 32 && c < 127 ? String.fromCharCode(c) : ".";
  });
  return ascii;
}
