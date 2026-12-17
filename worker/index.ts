import type { Env, EsploraBlock, EsploraTx } from "./types";
import { esplora, stats, json, upstreamJson, upstreamText, broadcastRawTx, broadcastPackage, priceHistory, fearGreed, HttpError, parseNetwork, type Network } from "./upstream";
import { classifyQuery } from "./search";
import {
  detectPqsb,
  insertHit,
  listKnown,
  getKnown,
  pqsbStats,
  getCursor,
  saveCursor,
} from "./pqsb";
import { explainTransaction, getCachedExplanation } from "./ai";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(env, url, request);
    } catch (err) {
      if (err instanceof HttpError) {
        const label =
          err.status === 404
            ? "Not Found"
            : err.status === 400
              ? "Bad Request"
              : err.status === 503
                ? "Service Unavailable"
                : "Upstream Error";
        return json({ error: label, detail: err.message }, err.status);
      }
      return json({ error: "Internal Error", detail: String(err) }, 500);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScan(env));
  },
} satisfies ExportedHandler<Env>;

async function handleApi(env: Env, url: URL, request: Request): Promise<Response> {
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const seg = (i: number): string => parts[i] ?? "";
  const param = (name: string): string => url.searchParams.get(name) ?? "";
  const net = parseNetwork(url.searchParams.get("network"));
  const p = (path: string, ttl: number): Promise<Response> => passthrough(path, ttl, net);
  const ps = (path: string, ttl: number): Promise<Response> => passthroughStats(path, ttl, net);

  if (parts.length === 0) {
    return json({
      name: "PQSB Explorer API",
      ok: true,
      endpoints: [
        "GET /api/network",
        "GET /api/blocks?start=<height>",
        "GET /api/block/<height|hash>",
        "GET /api/block/<hash>/txs?start=<n>",
        "GET /api/tx/<txid>",
        "GET /api/tx/<txid>/status",
        "GET /api/tx/<txid>/hex",
        "GET /api/recent",
        "GET /api/mempool",
        "GET /api/mempool/fees",
        "GET /api/mempool/projection",
        "GET /api/address/<address>",
        "GET /api/address/<address>/txs?start=<n>",
        "GET /api/address/<address>/utxo",
        "GET /api/mining",
        "GET /api/lightning/stats",
        "GET /api/lightning/rankings/<connectivity|liquidity>",
        "GET /api/lightning/search?q=<text>",
        "GET /api/lightning/node/<pubkey>",
        "POST /api/tx/broadcast {hex}",
        "GET /api/price",
        "GET /api/search?q=<query>",
        "GET /api/ai/explain?txid=<txid> (cached explanation)",
        "POST /api/ai/explain {txid, refresh} (SubQ Savant)",
        "GET /api/pqsb/known",
        "GET /api/pqsb/stats",
        "GET /api/pqsb/tx/<txid>",
        "GET /api/pqsb/scan?block=<hash>&start=<n>",
      ],
    });
  }

  switch (parts[0]) {
    case "network":
      return network(net);
    case "tip":
      return tip(net);
    case "fee-estimates":
      return p("/fee-estimates", 60);
    case "price":
      if (seg(1) === "history") {
        if (net !== "mainnet") return json({ error: "Not Found", detail: "Price history is mainnet only" }, 404);
        return priceHistory(Number(param("days") ?? "1") || 1);
      }
      return ps("/prices", 120);
    case "fng":
      return fearGreed(Number(param("limit")) || 30);
    case "blocks": {
      const start = param("start");
      return p(`/blocks${start ? `/${start}` : ""}`, 30);
    }
    case "block": {
      if (!seg(1)) break;
      const hash = await resolveBlock(seg(1), net);
      if (seg(2) === "txs") {
        const start = param("start");
        return p(`/block/${hash}/txs${start ? `/${start}` : ""}`, 60);
      }
      if (seg(2) === "status") return p(`/block/${hash}/status`, 10);
      if (seg(2) === "txid") {
        const index = Number(seg(3) ?? "0") || 0;
        return p(`/block/${hash}/txid/${index}`, 86400);
      }
      return p(`/block/${hash}`, 30);
    }
    case "tx": {
      const txid = seg(1);
      if (!txid) break;
      if (txid === "broadcast") {
        if (request.method !== "POST") return json({ error: "Method Not Allowed", detail: "POST a JSON body {hex}" }, 405);
        const body = (await request.json().catch(() => ({}))) as { hex?: string };
        const hex = (body.hex ?? "").replace(/\s+/g, "");
        if (!/^[0-9a-fA-F]{40,4000000}$/.test(hex) || hex.length % 2 !== 0) {
          return json({ error: "Bad Request", detail: "hex must be an even-length hex string of a raw transaction" }, 400);
        }
        const result = await broadcastRawTx(hex, net);
        if (result.ok) return json({ txid: result.txid });
        return json({ error: "Broadcast Failed", detail: result.detail }, result.status === 400 ? 400 : 502);
      }
      if (txid === "package") {
        if (request.method !== "POST") return json({ error: "Method Not Allowed", detail: "POST {hexes: [...]}" }, 405);
        const body = (await request.json().catch(() => ({}))) as { hexes?: string[] };
        const hexes = (body.hexes ?? []).map((h) => h.replace(/\s+/g, ""));
        if (
          !hexes.length ||
          hexes.length > 25 ||
          hexes.some((h) => !/^[0-9a-fA-F]{40,4000000}$/.test(h) || h.length % 2 !== 0)
        ) {
          return json({ error: "Bad Request", detail: "hexes must be 1-25 raw transaction hex strings" }, 400);
        }
        const result = await broadcastPackage(hexes, net);
        if (result.ok) return json({ txid: result.txid });
        return json({ error: "Broadcast Failed", detail: result.detail }, result.status === 400 ? 400 : 502);
      }
      if (seg(2) === "status") return p(`/tx/${txid}/status`, 30);
      if (seg(2) === "outspends") return p(`/tx/${txid}/outspends`, 30);
      if (seg(2) === "hex") return p(`/tx/${txid}/hex`, 3600);
      return p(`/tx/${txid}`, 30);
    }
    case "recent":
      return p("/mempool/recent", 15);
    case "mempool": {
      if (seg(1) === "fees") return ps("/fees/recommended", 60);
      if (seg(1) === "projection") return ps("/fees/mempool-blocks", 60);
      return p("/mempool", 15);
    }
    case "address": {
      const addr = seg(1);
      if (!addr) break;
      if (addr === "prefix") {
        const prefix = seg(2);
        if (!prefix) return json({ error: "Bad Request", detail: "prefix required" }, 400);
        return p(`/address-prefix/${prefix}`, 300);
      }
      if (seg(2) === "txs") {
        const start = param("start");
        return p(`/address/${addr}/txs${start ? `/${start}` : ""}`, 60);
      }
      if (seg(2) === "utxo") return p(`/address/${addr}/utxo`, 60);
      if (seg(2) === "mempool") return p(`/address/${addr}/txs/mempool`, 30);
      return p(`/address/${addr}`, 60);
    }
    case "mining":
      if (seg(1) === "history") return ps("/mining/hashrate/all", 3600);
      return mining(net);
    case "search":
      return search(param("q"), net);
    case "lightning": {
      if (net !== "mainnet") return json({ error: "Not Found", detail: "Lightning data is mainnet only" }, 404);
      const sub = seg(1);
      if (sub === "stats") return ps("/lightning/statistics/latest", 300);
      if (sub === "rankings") {
        const kind = seg(2);
        if (kind !== "connectivity" && kind !== "liquidity") {
          return json({ error: "Not Found", detail: "rankings: connectivity | liquidity" }, 404);
        }
        return ps(`/lightning/nodes/rankings/${kind}`, 300);
      }
      if (sub === "search") {
        return ps(`/lightning/search?searchText=${encodeURIComponent(param("q"))}`, 60);
      }
      if (sub === "node") {
        const pk = seg(2);
        if (!pk) break;
        return ps(`/lightning/nodes/${pk}`, 120);
      }
      break;
    }
    case "ai": {
      if (seg(1) !== "explain") break;
      if (request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { txid?: string; refresh?: boolean };
        if (!body.txid) return json({ error: "Bad Request", detail: "txid required" }, 400);
        return json(await explainTransaction(env, body.txid, Boolean(body.refresh)));
      }
      const txid = param("txid");
      if (!txid) return json({ error: "Bad Request", detail: "txid required" }, 400);
      const cached = await getCachedExplanation(env, txid);
      if (!cached) return json({ error: "Not Found", detail: "No cached explanation for this transaction" }, 404);
      return json({ txid, ...cached, cached: true });
    }
    case "pqsb":
      return pqsbRoutes(env, parts.slice(1), url, net);
    default:
      break;
  }
  return json({ error: "Unknown endpoint", path: url.pathname }, 404);
}

async function resolveBlock(id: string, net: Network): Promise<string> {
  if (/^\d+$/.test(id)) return upstreamText(await esplora(`/block-height/${id}`, 3600, net));
  return id;
}

async function maybeText(res: Response): Promise<string | null> {
  return res.ok ? (await res.text()).trim() : null;
}

async function tip(net: Network): Promise<Response> {
  const [heightRes, hashRes] = await Promise.all([
    esplora("/blocks/tip/height", 5, net),
    esplora("/blocks/tip/hash", 5, net),
  ]);
  const [heightText, hash] = await Promise.all([maybeText(heightRes), maybeText(hashRes)]);
  const height = heightText !== null ? Number(heightText) : null;
  return json({ height: Number.isFinite(height) ? height : null, hash, network: net });
}

async function passthrough(path: string, ttl: number, net: Network): Promise<Response> {
  const res = await esplora(path, ttl, net);
  if (res.ok) return withCors(res);
  const text = await res.text();
  const status = res.status === 400 ? 404 : res.status;
  return json({ error: status === 404 ? "Not Found" : "Upstream Error", detail: text.slice(0, 300) }, status);
}

async function passthroughStats(path: string, ttl: number, net: Network): Promise<Response> {
  const res = await stats(path, ttl, net);
  if (res.ok) return withCors(res);
  const text = await res.text();
  return json({ error: "Upstream Error", detail: text.slice(0, 300) }, res.status >= 400 ? res.status : 502);
}

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("access-control-allow-origin", "*");
  return new Response(res.body, { status: res.status, headers });
}

async function maybeJson<T>(res: Response): Promise<T | null> {
  if (!res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface MempoolInfo {
  count: number;
  vsize: number;
  total_fee: number;
  fee_histogram: [number, number][];
}

interface FeesRecommended {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee: number;
  minimumFee: number;
}

async function network(net: Network): Promise<Response> {
  const [blocksRes, mempoolRes, feesRes, diffRes, priceRes] = await Promise.all([
    esplora("/blocks", 20, net),
    esplora("/mempool", 20, net),
    stats("/fees/recommended", 60, net),
    stats("/difficulty-adjustment", 300, net),
    stats("/prices", 300, net),
  ]);
  const [blocks, mempool, fees, difficulty, price] = await Promise.all([
    maybeJson<EsploraBlock[]>(blocksRes),
    maybeJson<MempoolInfo>(mempoolRes),
    maybeJson<FeesRecommended>(feesRes),
    maybeJson<Record<string, number>>(diffRes),
    maybeJson<Record<string, number>>(priceRes),
  ]);
  return json({
    tip: blocks?.[0] ?? null,
    mempool,
    fees,
    difficulty,
    price,
  });
}

async function mining(net: Network): Promise<Response> {
  const [diffRes, poolsRes, hashRes] = await Promise.all([
    stats("/difficulty-adjustment", 300, net),
    stats("/mining/pools/24h", 600, net),
    stats("/mining/hashrate/3d", 300, net),
  ]);
  const [difficulty, pools, hashrate] = await Promise.all([
    maybeJson<Record<string, number>>(diffRes),
    maybeJson<{ pools: unknown[]; blockCount: number }>(poolsRes),
    maybeJson<Record<string, unknown>>(hashRes),
  ]);
  return json({ difficulty, pools, hashrate });
}

async function search(q: string, net: Network): Promise<Response> {
  const classified = classifyQuery(q);
  if (!q.trim()) return json({ type: "none", query: q });
  if (classified.kind === "block-height") {
    const res = await esplora(`/block-height/${classified.value}`, 3600, net);
    if (res.ok) {
      const hash = await res.text();
      return json({ type: "block", id: hash.trim(), height: Number(classified.value) });
    }
    return json({ type: "none", query: q });
  }
  if (classified.kind === "hex") {
    const block = await esplora(`/block/${classified.value}`, 3600, net);
    if (block.ok) return json({ type: "block", id: classified.value });
    const tx = await esplora(`/tx/${classified.value}`, 30, net);
    if (tx.ok) return json({ type: "tx", id: classified.value });
    return json({ type: "none", query: q });
  }
  if (classified.kind === "address") {
    const res = await esplora(`/address/${classified.value}`, 60, net);
    if (res.ok) return json({ type: "address", id: classified.value });
    return json({ type: "none", query: q });
  }
  return json({ type: "none", query: q });
}

async function pqsbRoutes(env: Env, rest: string[], url: URL, net: Network): Promise<Response> {
  const sub = rest[0] ?? "";
  if (sub === "known") return json({ items: await listKnown(env), network: net });
  if (sub === "stats") return json(await pqsbStats(env));
  if (sub === "tx") {
    const txid = rest[1];
    if (!txid) return json({ error: "txid required" }, 400);
    const known = net === "mainnet" ? await getKnown(env, txid) : null;
    const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${txid}`, 30, net));
    return json({ txid, known, detection: detectPqsb(tx), network: net });
  }
  if (sub === "scan") {
    if (net !== "mainnet") {
      return json({ error: "Bad Request", detail: "The PQSB registry scan is mainnet only in this build." }, 400);
    }
    const hash = url.searchParams.get("block") ?? "";
    const start = Math.max(0, Number(url.searchParams.get("start") ?? "0") || 0);
    if (!hash) return json({ error: "block=<hash> required" }, 400);
    const info = await upstreamJson<EsploraBlock>(await esplora(`/block/${hash}`, 60, net));
    const txs = await upstreamJson<EsploraTx[]>(await esplora(`/block/${hash}/txs/${start}`, 300, net));
    const hits: unknown[] = [];
    for (const tx of txs) {
      const hit = detectPqsb(tx);
      if (hit.isPqsb) {
        const inserted = await insertHit(env, tx, hit, "on-demand");
        hits.push({ txid: tx.txid, inserted, ...hit });
      }
    }
    return json({
      block: hash,
      height: info.height,
      txCount: info.tx_count,
      start,
      scanned: txs.length,
      nextStart: start + txs.length < info.tx_count ? start + txs.length : null,
      hits,
    });
  }
  return json({ error: "Unknown PQSB endpoint" }, 404);
}

/**
 * Cron scan, budgeted for the Workers free tier (<50 subrequests):
 *  - 8 recent mempool transactions,
 *  - one 25-tx page of the next block from the stored cursor.
 */
async function runScan(env: Env): Promise<void> {
  try {
    const recent = await upstreamJson<{ txid: string }[]>(await esplora("/mempool/recent", 0));
    for (const item of recent.slice(0, 8)) {
      const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${item.txid}`, 0));
      const hit = detectPqsb(tx);
      if (hit.isPqsb) await insertHit(env, tx, hit, "cron-mempool");
    }
  } catch {
    // best effort: keep going with the block scan
  }
  try {
    const tip = (await upstreamJson<EsploraBlock[]>(await esplora("/blocks", 60)))[0];
    let cursor = await getCursor(env);
    if (!cursor || cursor.height > tip.height) cursor = { height: tip.height, start: 0 };
    const hash = await upstreamText(await esplora(`/block-height/${cursor.height}`, 3600));
    const info = await upstreamJson<EsploraBlock>(await esplora(`/block/${hash}`, 60));
    const txs = await upstreamJson<EsploraTx[]>(await esplora(`/block/${hash}/txs/${cursor.start}`, 300));
    for (const tx of txs) {
      const hit = detectPqsb(tx);
      if (hit.isPqsb) await insertHit(env, tx, hit, "cron-block");
    }
    cursor.start += txs.length;
    if (txs.length === 0 || cursor.start >= info.tx_count) {
      cursor.height += 1;
      cursor.start = 0;
    }
    await saveCursor(env, cursor);
  } catch {
    // best effort cron
  }
}
