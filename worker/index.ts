import type { Env, EsploraBlock, EsploraTx } from "./types";
import { esplora, stats, json, upstreamJson, upstreamText, broadcastRawTx, HttpError } from "./upstream";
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
      return network();
    case "price":
      return passthroughStats("/prices", 120);
    case "blocks": {
      const start = param("start");
      return passthrough(`/blocks${start ? `/${start}` : ""}`, 30);
    }
    case "block": {
      if (!seg(1)) break;
      const hash = await resolveBlock(seg(1));
      if (seg(2) === "txs") {
        const start = param("start");
        return passthrough(`/block/${hash}/txs${start ? `/${start}` : ""}`, 60);
      }
      return passthrough(`/block/${hash}`, 30);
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
        const result = await broadcastRawTx(hex);
        if (result.ok) return json({ txid: result.txid });
        return json({ error: "Broadcast Failed", detail: result.detail }, result.status === 400 ? 400 : 502);
      }
      if (seg(2) === "status") return passthrough(`/tx/${txid}/status`, 30);
      if (seg(2) === "hex") return passthrough(`/tx/${txid}/hex`, 3600);
      return passthrough(`/tx/${txid}`, 30);
    }
    case "recent":
      return passthrough("/mempool/recent", 15);
    case "mempool": {
      if (seg(1) === "fees") return passthroughStats("/fees/recommended", 60);
      if (seg(1) === "projection") return passthroughStats("/fees/mempool-blocks", 60);
      return passthrough("/mempool", 15);
    }
    case "address": {
      const addr = seg(1);
      if (!addr) break;
      if (seg(2) === "txs") {
        const start = param("start");
        return passthrough(`/address/${addr}/txs${start ? `/${start}` : ""}`, 60);
      }
      if (seg(2) === "utxo") return passthrough(`/address/${addr}/utxo`, 60);
      if (seg(2) === "mempool") return passthrough(`/address/${addr}/txs/mempool`, 30);
      return passthrough(`/address/${addr}`, 60);
    }
    case "mining":
      return mining();
    case "search":
      return search(param("q"));
    case "lightning": {
      const sub = seg(1);
      if (sub === "stats") return passthroughStats("/lightning/statistics/latest", 300);
      if (sub === "rankings") {
        const kind = seg(2);
        if (kind !== "connectivity" && kind !== "liquidity") {
          return json({ error: "Not Found", detail: "rankings: connectivity | liquidity" }, 404);
        }
        return passthroughStats(`/lightning/nodes/rankings/${kind}`, 300);
      }
      if (sub === "search") {
        return passthroughStats(`/lightning/search?searchText=${encodeURIComponent(param("q"))}`, 60);
      }
      if (sub === "node") {
        const pk = seg(2);
        if (!pk) break;
        return passthroughStats(`/lightning/nodes/${pk}`, 120);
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
      return pqsbRoutes(env, parts.slice(1), url);
    default:
      break;
  }
  return json({ error: "Unknown endpoint", path: url.pathname }, 404);
}

async function resolveBlock(id: string): Promise<string> {
  if (/^\d+$/.test(id)) return upstreamText(await esplora(`/block-height/${id}`, 3600));
  return id;
}

async function passthrough(path: string, ttl: number): Promise<Response> {
  const res = await esplora(path, ttl);
  if (res.ok) return withCors(res);
  const text = await res.text();
  const status = res.status === 400 ? 404 : res.status;
  return json({ error: status === 404 ? "Not Found" : "Upstream Error", detail: text.slice(0, 300) }, status);
}

async function passthroughStats(path: string, ttl: number): Promise<Response> {
  const res = await stats(path, ttl);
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

async function network(): Promise<Response> {
  const [blocksRes, mempoolRes, feesRes, diffRes, priceRes] = await Promise.all([
    esplora("/blocks", 20),
    esplora("/mempool", 20),
    stats("/fees/recommended", 60),
    stats("/difficulty-adjustment", 300),
    stats("/prices", 300),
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

async function mining(): Promise<Response> {
  const [diffRes, poolsRes, hashRes] = await Promise.all([
    stats("/difficulty-adjustment", 300),
    stats("/mining/pools/24h", 600),
    stats("/mining/hashrate/3d", 300),
  ]);
  const [difficulty, pools, hashrate] = await Promise.all([
    maybeJson<Record<string, number>>(diffRes),
    maybeJson<{ pools: unknown[]; blockCount: number }>(poolsRes),
    maybeJson<Record<string, unknown>>(hashRes),
  ]);
  return json({ difficulty, pools, hashrate });
}

async function search(q: string): Promise<Response> {
  const classified = classifyQuery(q);
  if (!q.trim()) return json({ type: "none", query: q });
  if (classified.kind === "block-height") {
    const res = await esplora(`/block-height/${classified.value}`, 3600);
    if (res.ok) {
      const hash = await res.text();
      return json({ type: "block", id: hash.trim(), height: Number(classified.value) });
    }
    return json({ type: "none", query: q });
  }
  if (classified.kind === "hex") {
    const block = await esplora(`/block/${classified.value}`, 3600);
    if (block.ok) return json({ type: "block", id: classified.value });
    const tx = await esplora(`/tx/${classified.value}`, 30);
    if (tx.ok) return json({ type: "tx", id: classified.value });
    return json({ type: "none", query: q });
  }
  if (classified.kind === "address") {
    const res = await esplora(`/address/${classified.value}`, 60);
    if (res.ok) return json({ type: "address", id: classified.value });
    return json({ type: "none", query: q });
  }
  return json({ type: "none", query: q });
}

async function pqsbRoutes(env: Env, rest: string[], url: URL): Promise<Response> {
  const sub = rest[0] ?? "";
  if (sub === "known") return json({ items: await listKnown(env) });
  if (sub === "stats") return json(await pqsbStats(env));
  if (sub === "tx") {
    const txid = rest[1];
    if (!txid) return json({ error: "txid required" }, 400);
    const known = await getKnown(env, txid);
    const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${txid}`, 30));
    return json({ txid, known, detection: detectPqsb(tx) });
  }
  if (sub === "scan") {
    const hash = url.searchParams.get("block") ?? "";
    const start = Math.max(0, Number(url.searchParams.get("start") ?? "0") || 0);
    if (!hash) return json({ error: "block=<hash> required" }, 400);
    const info = await upstreamJson<EsploraBlock>(await esplora(`/block/${hash}`, 60));
    const txs = await upstreamJson<EsploraTx[]>(await esplora(`/block/${hash}/txs/${start}`, 300));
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
