export type Network = "mainnet" | "testnet" | "testnet4" | "signet";

const NETWORKS: Record<Network, { esplora: string[]; stats: string }> = {
  mainnet: {
    esplora: ["https://mempool.space/api", "https://blockstream.info/api"],
    stats: "https://mempool.space/api/v1",
  },
  testnet: {
    esplora: ["https://mempool.space/testnet/api", "https://blockstream.info/testnet/api"],
    stats: "https://mempool.space/testnet/api/v1",
  },
  testnet4: {
    esplora: ["https://mempool.space/testnet4/api"],
    stats: "https://mempool.space/testnet4/api/v1",
  },
  signet: {
    esplora: ["https://mempool.space/signet/api"],
    stats: "https://mempool.space/signet/api/v1",
  },
};

export function parseNetwork(raw: string | null | undefined): Network {
  return raw === "testnet" || raw === "testnet4" || raw === "signet" ? raw : "mainnet";
}

const UA = "pqsb-explorer/0.1 (Bitcoin explorer with a PQSB lens)";

interface CacheOptions {
  ttl: number;
  stats?: boolean;
  network?: Network;
  /** Fetch from this base instead of the Bitcoin providers (e.g. CoinGecko). */
  base?: string;
}

/**
 * Fetch an upstream path with a two-tier strategy:
 *  - Cloudflare edge cache (caches.default) keyed by internal URL,
 *  - fallback across Esplora providers, then a stale cache copy.
 */
export async function cachedUpstream(path: string, opts: CacheOptions): Promise<Response> {
  const network = opts.network ?? "mainnet";
  const cache = caches.default;
  const tag = opts.base ? "ext" : opts.stats ? "v1" : "esplora";
  const key = new Request(`https://pqsb-cache.internal/${network}/${tag}${path}`);
  const cached = await cache.match(key);
  const now = Date.now();

  if (cached) {
    const fetchedAt = Number(cached.headers.get("x-fetched-at") ?? 0);
    if (now - fetchedAt < opts.ttl * 1000) return withHeaders(cached, { "x-cache": "HIT" });
  }

  try {
    const bases = opts.base
      ? [opts.base]
      : opts.stats
        ? [NETWORKS[network].stats]
        : NETWORKS[network].esplora;
    const res = await fetchFromBases(path, bases);
    const text = await res.text();
    const headers = new Headers({
      "content-type": res.headers.get("content-type") ?? "application/json",
      "x-fetched-at": String(now),
      "x-cache": "MISS",
      "cache-control": `public, max-age=${opts.ttl}`,
    });
    const out = new Response(text, { status: res.status, headers });
    if (res.ok && opts.ttl > 0) {
      await cache.put(key, new Response(text, { status: 200, headers: new Headers(headers) }));
    }
    return out;
  } catch (err) {
    if (cached) return withHeaders(cached, { "x-cache": "STALE" });
    return json({ error: "Upstream Unavailable", detail: String(err) }, 502);
  }
}

async function fetchFromBases(path: string, bases: string[]): Promise<Response> {
  let lastErr: unknown = null;
  for (const base of bases) {
    try {
      const res = await fetch(base + path, {
        headers: { "user-agent": UA, accept: "application/json,text/plain,*/*" },
        signal: AbortSignal.timeout(25000),
      });
      // 4xx is authoritative (bad address, unknown txid): don't try the next base.
      if (res.ok || (res.status >= 400 && res.status < 500)) return res;
      lastErr = new Error(`upstream ${base} returned ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("no upstream reachable");
}

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export function json(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

/** Esplora (mempool.space, fallback blockstream.info). */
export function esplora(path: string, ttl = 30, network: Network = "mainnet"): Promise<Response> {
  return cachedUpstream(path, { ttl, network });
}

/** mempool.space v1 stats endpoints (no fallback provider). */
export function stats(path: string, ttl = 120, network: Network = "mainnet"): Promise<Response> {
  return cachedUpstream(path, { ttl, stats: true, network });
}

/** BTC price history (CoinGecko market chart), edge-cached, with a Coinbase fallback. */
export async function priceHistory(days = 1): Promise<Response> {
  const d = [1, 7, 30, 90, 365].includes(days) ? days : 1;
  const cg = await cachedUpstream(`/coins/bitcoin/market_chart?vs_currency=usd&days=${d}`, {
    ttl: 120,
    base: "https://api.coingecko.com/api/v3",
  });
  if (cg.ok) return cg;
  // CoinGecko rate-limits shared egress often: normalize Coinbase candles to its shape.
  const cb = await cachedUpstream(`/products/BTC-USD/candles?granularity=${d <= 1 ? 300 : 3600}`, {
    ttl: 120,
    base: "https://api.exchange.coinbase.com",
  });
  if (!cb.ok) return cg;
  const rows = (await cb.json()) as number[][];
  const prices = rows.map((r) => [r[0] * 1000, r[4]]).reverse();
  return new Response(JSON.stringify({ prices, source: "coinbase" }), {
    status: 200,
    headers: { "content-type": "application/json", "x-cache": "FALLBACK" },
  });
}

/** Fear & Greed index history (alternative.me), edge-cached for 30 minutes. */
export function fearGreed(limit = 30): Promise<Response> {
  const n = Math.min(365, Math.max(1, Math.round(limit) || 30));
  return cachedUpstream(`/fng/?limit=${n}&format=json`, { ttl: 1800, base: "https://api.alternative.me" });
}

/** Read an upstream response as JSON, or throw an HttpError carrying the upstream status. */
export class HttpError extends Error {
  status: number;
  headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export async function upstreamJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text();
    throw new HttpError(res.status === 400 ? 404 : res.status, text.slice(0, 300));
  }
  return (await res.json()) as T;
}

export async function upstreamText(res: Response): Promise<string> {
  if (!res.ok) throw new HttpError(res.status === 400 ? 404 : res.status, (await res.text()).slice(0, 300));
  return (await res.text()).trim();
}

/** Broadcast a raw transaction through the first Esplora provider that accepts it. */
export async function broadcastRawTx(
  hex: string,
  network: Network = "mainnet",
): Promise<{ ok: true; txid: string } | { ok: false; status: number; detail: string }> {
  return postTx("/tx", hex, network);
}

/** Broadcast a package (e.g. parent + CPFP child): JSON array of raw hex. */
export async function broadcastPackage(
  hexes: string[],
  network: Network = "mainnet",
): Promise<{ ok: true; txid: string } | { ok: false; status: number; detail: string }> {
  return postTx("/txs/package", JSON.stringify(hexes), network, "application/json");
}

async function postTx(
  path: string,
  body: string,
  network: Network,
  contentType = "text/plain",
): Promise<{ ok: true; txid: string } | { ok: false; status: number; detail: string }> {
  let last: { ok: false; status: number; detail: string } = {
    ok: false,
    status: 502,
    detail: "no upstream reachable",
  };
  for (const base of NETWORKS[network].esplora) {
    try {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "user-agent": UA, "content-type": contentType },
        body,
      });
      const text = (await res.text()).trim();
      if (res.ok) return { ok: true, txid: text };
      last = { ok: false, status: res.status, detail: text.slice(0, 400) };
      // 400 means the transaction itself is invalid: the next provider will say the same.
      if (res.status >= 400 && res.status < 500) break;
    } catch (err) {
      last = { ok: false, status: 502, detail: String(err) };
    }
  }
  return last;
}
