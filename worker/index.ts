import type { Env, EsploraBlock, EsploraTx } from "./types";
import { esplora, stats, json, upstreamJson, upstreamText, broadcastRawTx, broadcastPackage, priceHistory, fearGreed, HttpError, parseNetwork, type Network } from "./upstream";
import { classifyQuery } from "./search";
import {
  detectPqsb,
  getCursor,
  listKnown,
  pqsbStats,
} from "./pqsb";
import { handlePqsbReviewApi, getPqsbRegistryRow } from "./pqsbReview";
import {
  buildScanState,
  DEFAULT_SCAN_BLOCK_LIMIT,
  DEFAULT_SCAN_RUN_LIMIT,
  getLatestScanRun,
  getScanTotals,
  listScanBlocks,
  listScanRuns,
  MAX_SCAN_BLOCK_LIMIT,
  MAX_SCAN_RUN_LIMIT,
  parseBoundedLimit,
  parseEnumParam,
  parseScanHeight,
  runOnDemandBlockScan,
  runScan,
} from "./pqsbScanner";
import {
  answerSavantQuestion,
  explainSavantScope,
  getCachedSavantAnswer,
  getCachedSavantExplanation,
  getSavantEvidence,
  savantConfigured,
} from "./savant";
import { SAVANT_CONTEXT_VERSION } from "./savantContext";
import {
  ALERT_ADMIN_CLEANUP_LIMIT,
  ALERT_CRON_BUDGET,
  cleanupAlertRules,
  expireAbandonedAlertRules,
  handleAlertsApi,
  processAlerts,
} from "./alerts";
import {
  clientKeyForRequest,
  pruneRateLimitWindows,
  requestClientIp,
} from "./quota";
import { pruneSavantCache } from "./savant";
import { CRON_GLOBAL_BUDGET } from "./budgets";
import {
  getMempoolHistory,
  getTxLifecycle,
  normalizeHistoryLimit,
  normalizeHistoryRange,
  processTrackedTransactions,
  pruneHistory,
  recordMempoolSnapshot,
  trackTransactionForClient,
} from "./history";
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
              : err.status === 413
                ? "Payload Too Large"
                : err.status === 429
                  ? "Too Many Requests"
                  : err.status === 503
                    ? "Service Unavailable"
                    : "Upstream Error";
        return json({ error: label, detail: err.message }, err.status, err.headers);
      }
      return json({ error: "Internal Error", detail: String(err) }, 500);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Shared 50-subrequest plan: scanner 13 + alerts 24 + history 10 +
    // snapshots 2 = 49. D1-only maintenance is intentionally outside that
    // count. Each upstream task is independently best-effort.
    const tasks: Promise<unknown>[] = [
      runScan(env).catch(() => undefined),
      (async () => {
        await processAlerts(env, {
          ...ALERT_CRON_BUDGET,
          maxSubrequests: CRON_GLOBAL_BUDGET.alerts,
        }).catch(() => undefined);
        await expireAbandonedAlertRules(env).catch(() => 0);
        // Cron maintenance is expired-only. Paused (enabled=0) but unexpired
        // rules must survive and stay resumable; includeDisabled is reserved
        // for the authenticated admin cleanup endpoint.
        await cleanupAlertRules(env, {
          limit: ALERT_ADMIN_CLEANUP_LIMIT,
        }).catch(() => null);
      })(),
      processTrackedTransactions(env, CRON_GLOBAL_BUDGET.history).catch(
        () => undefined,
      ),
      // Mainnet is sampled every run (2 subrequests). Add a documented
      // rotation before sampling other networks; do not exceed 2 calls.
      recordMempoolSnapshot(env, "mainnet").catch(() => undefined),
      pruneHistory(env).catch(() => undefined),
      // D1-only maintenance; no upstream subrequests are added to the cron.
      pruneSavantCache(env).catch(() => 0),
      pruneRateLimitWindows(env).catch(() => 0),
    ];
    ctx.waitUntil(Promise.allSettled(tasks).then(() => undefined));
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
        "GET /api/tx/<txid>/lifecycle",
        "POST /api/tx/<txid>/track",
        "GET /api/recent",
        "GET /api/mempool",
        "GET /api/mempool/history?range=<1h|6h|24h|7d|30d>&limit=<1-2000>",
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
        "GET /api/ai/config",
        "GET /api/ai/evidence?scope=<tx|block|address|pqsb>&subject=<id>",
        "GET /api/ai/explain?scope=<...>&subject=<id> (or legacy ?txid=)",
        "POST /api/ai/explain {scope, subject, refresh} (or legacy {txid, refresh})",
        "GET /api/ai/ask?scope=<...>&subject=<id>&question=<text>",
        "POST /api/ai/ask {scope, subject, question}",
        "GET /api/pqsb/known",
        "GET /api/pqsb/stats",
        "GET /api/pqsb/tx/<txid>",
        "GET /api/pqsb/review?status=<active|candidate|under_review|false_positive|paper_verified|externally_verified|all>",
        "GET /api/pqsb/review/config",
        "GET /api/pqsb/review/<txid>",
        "GET /api/pqsb/tx/<txid>/verifications",
        "POST /api/pqsb/admin/review (x-pqsb-admin-token)",
        "POST /api/pqsb/admin/verify (x-pqsb-admin-token)",
        "GET /api/pqsb/scan?block=<hash>&start=<n>",
        "GET /api/pqsb/scan/state",
        "GET /api/pqsb/scan/runs?limit=<n>&source=<cron|on-demand>&status=<running|ok|partial|error>",
        "GET /api/pqsb/scan/blocks?height=<n>&limit=<n>",
        "GET /api/alerts/config",
        "POST /api/alerts/rules",
        "GET|PATCH|DELETE /api/alerts/rules/<id> (Bearer rule token)",
        "GET /api/alerts/rules/<id>/events (Bearer rule token)",
        "POST /api/alerts/rules/<id>/test (Bearer rule token)",
        "POST /api/alerts/admin/cleanup?includeDisabled=1&limit=<n> (admin token)",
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
      if (seg(2) === "lifecycle") {
        if (parts.length !== 3) return json({ error: "Not Found", detail: "Unknown lifecycle endpoint" }, 404);
        if (request.method !== "GET") {
          return json({ error: "Method Not Allowed", detail: "Use GET" }, 405, { allow: "GET" });
        }
        const lifecycleNet = strictNetwork(url);
        if (!lifecycleNet) return invalidNetworkResponse(url);
        const id = normalizeTxidParam(txid);
        if (!id) return invalidTxidResponse();
        const eventLimit = url.searchParams.get("events");
        const lifecycle = await getTxLifecycle(
          env,
          lifecycleNet,
          id,
          eventLimit === null ? undefined : eventLimit,
        );
        if (!lifecycle) {
          return json(
            {
              tracked: false,
              network: lifecycleNet,
              txid: id,
              error: "Not Found",
              detail: `Transaction is not tracked on ${lifecycleNet}; POST /api/tx/${id}/track?network=${lifecycleNet} to start tracking.`,
            },
            404,
            { "cache-control": "no-store" },
          );
        }
        return json(
          { tracked: true, network: lifecycleNet, txid: id, lifecycle },
          200,
          { "cache-control": "no-store" },
        );
      }
      if (seg(2) === "track") {
        if (parts.length !== 3) return json({ error: "Not Found", detail: "Unknown tracking endpoint" }, 404);
        if (request.method !== "POST") {
          return json({ error: "Method Not Allowed", detail: "Use POST" }, 405, { allow: "POST" });
        }
        const trackNet = strictNetwork(url);
        if (!trackNet) return invalidNetworkResponse(url);
        const id = normalizeTxidParam(txid);
        if (!id) return invalidTxidResponse();
        const result = await trackTransactionForClient(
          env,
          trackNet,
          id,
          clientKeyForRequest(request, "history"),
        );
        if (!result.ok) {
          const status = result.status || 500;
          const retryAfter = result.retryAfter;
          return json(
            {
              tracked: false,
              network: trackNet,
              txid: id,
              error: status === 429 ? "Too Many Requests" : "Tracking Failed",
              detail: result.error ?? "Tracking failed",
              ...(retryAfter ? { retryAfter } : {}),
            },
            status,
            {
              "cache-control": "no-store",
              ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}),
            },
          );
        }
        // Return the stored view (including events) so POST and the read-only
        // GET share the same lifecycle envelope.
        const lifecycle = await getTxLifecycle(env, trackNet, id);
        return json(
          {
            tracked: true,
            network: trackNet,
            txid: id,
            lifecycle: lifecycle ?? result.lifecycle,
          },
          200,
          { "cache-control": "no-store" },
        );
      }
      if (seg(2) === "status") return p(`/tx/${txid}/status`, 30);
      if (seg(2) === "outspends") return p(`/tx/${txid}/outspends`, 30);
      if (seg(2) === "hex") return p(`/tx/${txid}/hex`, 3600);
      return p(`/tx/${txid}`, 30);
    }
    case "recent":
      return p("/mempool/recent", 15);
    case "mempool": {
      if (seg(1) === "history") {
        if (parts.length !== 2) return json({ error: "Not Found", detail: "Unknown history endpoint" }, 404);
        if (request.method !== "GET") {
          return json({ error: "Method Not Allowed", detail: "Use GET" }, 405, { allow: "GET" });
        }
        const historyNet = strictNetwork(url);
        if (!historyNet) return invalidNetworkResponse(url);
        const range = normalizeHistoryRange(url.searchParams.get("range") ?? undefined);
        const limit = normalizeHistoryLimit(url.searchParams.get("limit") ?? undefined);
        const points = await getMempoolHistory(env, historyNet, range, limit);
        return json({ network: historyNet, range, limit, points });
      }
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
      const subRoute = seg(1);
      if (subRoute === "config") {
        if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
        return json({
          ...savantConfigured(env),
          contextVersion: SAVANT_CONTEXT_VERSION,
          scopes: ["tx", "block", "address", "pqsb"],
          cache: "D1 keyed by scope, network, subject, context version and question hash",
        });
      }
      if (subRoute === "evidence") {
        if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
        const scope = param("scope") || (param("txid") ? "tx" : "");
        const subject = param("subject") || param("txid");
        if (!scope || !subject) return json({ error: "Bad Request", detail: "scope and subject required" }, 400);
        return json(await getSavantEvidence(env, scope, subject, net));
      }
      if (subRoute === "explain") {
        if (request.method === "POST") {
          const body = (await readJsonBody(request, 16_384)) as {
            scope?: string;
            subject?: string;
            txid?: string;
            refresh?: boolean;
            network?: string;
          };
          const scope = body.scope ?? (body.txid ? "tx" : param("scope") || "tx");
          const subject = body.subject ?? body.txid ?? (param("subject") || param("txid"));
          if (!subject) return json({ error: "Bad Request", detail: "subject required (or legacy txid)" }, 400);
          const network = body.network ? parseNetwork(body.network) : net;
          const result = await explainSavantScope(env, scope, subject, network, Boolean(body.refresh), {
            clientIp: requestClientIp(request),
          });
          return json(scope === "tx" ? { txid: subject, ...result } : result);
        }
        if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
        const scope = param("scope") || "tx";
        const subject = param("subject") || param("txid");
        if (!subject) return json({ error: "Bad Request", detail: "subject required (or legacy txid)" }, 400);
        const cached = await getCachedSavantExplanation(env, scope, subject, net);
        if (!cached) {
          return json(
            { error: "Not Found", detail: `No cached Savant explanation for this ${scope}` },
            404,
          );
        }
        return json(scope === "tx" ? { txid: subject, ...cached } : cached);
      }
      if (subRoute === "ask") {
        if (request.method === "POST") {
          const body = (await readJsonBody(request, 24_576)) as {
            scope?: string;
            subject?: string;
            txid?: string;
            question?: string;
            refresh?: boolean;
            network?: string;
          };
          const scope = body.scope ?? (body.txid ? "tx" : param("scope") || "tx");
          const subject = body.subject ?? body.txid ?? (param("subject") || param("txid"));
          if (!subject) return json({ error: "Bad Request", detail: "subject required (or legacy txid)" }, 400);
          if (!body.question) return json({ error: "Bad Request", detail: "question required" }, 400);
          const network = body.network ? parseNetwork(body.network) : net;
          return json(
            await answerSavantQuestion(env, scope, subject, body.question, network, Boolean(body.refresh), {
              clientIp: requestClientIp(request),
            }),
          );
        }
        if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
        const scope = param("scope") || "tx";
        const subject = param("subject") || param("txid");
        const question = param("question");
        if (!subject || !question) {
          return json({ error: "Bad Request", detail: "subject and question required" }, 400);
        }
        const cached = await getCachedSavantAnswer(env, scope, subject, question, net);
        if (!cached) return json({ error: "Not Found", detail: "No cached answer for this question" }, 404);
        return json(cached);
      }
      break;
    }
    case "pqsb":
      return pqsbRoutes(env, parts.slice(1), url, net, request);
    case "alerts":
      return handleAlertsApi(request, env, url, parts.slice(1));
    default:
      break;
  }
  return json({ error: "Unknown endpoint", path: url.pathname }, 404);
}

function strictNetwork(url: URL): Network | null {
  const raw = url.searchParams.get("network");
  if (raw === null) return "mainnet";
  return raw === "mainnet" || raw === "testnet" || raw === "testnet4" || raw === "signet"
    ? raw
    : null;
}

function invalidNetworkResponse(url: URL): Response {
  return json(
    {
      error: "Bad Request",
      detail: `network must be mainnet, testnet, testnet4 or signet (received ${url.searchParams.get("network") ?? ""})`,
    },
    400,
  );
}

function normalizeTxidParam(txid: string): string | null {
  return /^[0-9a-fA-F]{64}$/.test(txid) ? txid.toLowerCase() : null;
}

function invalidTxidResponse(): Response {
  return json(
    { error: "Bad Request", detail: "txid must be exactly 64 hexadecimal characters" },
    400,
  );
}

async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, `JSON body exceeds ${maxBytes} bytes`);
  }
  const bytes = new Uint8Array(maxBytes + 1);
  let used = 0;
  if (request.body) {
    const reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      used += chunk.byteLength;
      if (used > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, `JSON body exceeds ${maxBytes} bytes`);
      }
      bytes.set(chunk, used - chunk.byteLength);
    }
  }
  const text = new TextDecoder().decode(bytes.subarray(0, used));
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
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

async function pqsbRoutes(
  env: Env,
  rest: string[],
  url: URL,
  net: Network,
  request: Request,
): Promise<Response> {
  const sub = rest[0] ?? "";
  if (sub === "review" || sub === "admin" || (sub === "tx" && rest[2] === "verifications")) {
    const reviewResponse = await handlePqsbReviewApi(env, rest, url, request);
    if (reviewResponse) return reviewResponse;
  }
  if (sub === "known") {
    if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
    return json({ items: await listKnown(env), network: net });
  }
  if (sub === "stats") {
    if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
    return json(await pqsbStats(env));
  }
  if (sub === "tx") {
    const txid = rest[1];
    if (!txid) return json({ error: "txid required" }, 400);
    if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);
    const known = net === "mainnet" ? await getPqsbRegistryRow(env, txid) : null;
    const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${txid}`, 30, net));
    return json({ txid, known, detection: detectPqsb(tx), network: net });
  }
  if (sub === "scan") {
    if (net !== "mainnet") {
      return json({ error: "Bad Request", detail: "The PQSB registry scan is mainnet only in this build." }, 400);
    }
    if (request.method !== "GET") return json({ error: "Method Not Allowed" }, 405);

    const view = rest[1] ?? "";
    if (view === "state") {
      const [cursor, lastRun, totals, scanTip] = await Promise.all([
        getCursor(env).catch(() => null),
        getLatestScanRun(env),
        getScanTotals(env),
        scannerTip(net),
      ]);
      return json(buildScanState(net, cursor, scanTip, lastRun, totals));
    }
    if (view === "runs") {
      const limit = parseBoundedLimit(url.searchParams.get("limit"), DEFAULT_SCAN_RUN_LIMIT, MAX_SCAN_RUN_LIMIT);
      if (limit === null) return json({ error: "Bad Request", detail: "limit must be a positive integer" }, 400);
      const source = parseEnumParam(url.searchParams.get("source"), ["cron", "on-demand"] as const);
      if (source === null) {
        return json({ error: "Bad Request", detail: "source must be cron or on-demand" }, 400);
      }
      const status = parseEnumParam(url.searchParams.get("status"), [
        "running",
        "ok",
        "partial",
        "error",
      ] as const);
      if (status === null) {
        return json({ error: "Bad Request", detail: "status must be running, ok, partial or error" }, 400);
      }
      const items = await listScanRuns(env, { limit, source, status });
      return json({ network: net, items, limit, source: source ?? null, status: status ?? null });
    }
    if (view === "blocks") {
      const height = parseScanHeight(url.searchParams.get("height"));
      if (height === null) {
        return json({ error: "Bad Request", detail: "height must be a non-negative integer" }, 400);
      }
      const limit = parseBoundedLimit(
        url.searchParams.get("limit"),
        DEFAULT_SCAN_BLOCK_LIMIT,
        MAX_SCAN_BLOCK_LIMIT,
      );
      if (limit === null) return json({ error: "Bad Request", detail: "limit must be a positive integer" }, 400);
      const items = await listScanBlocks(env, { height, limit });
      return json({ network: net, items, height: height ?? null, limit });
    }

    const hash = (url.searchParams.get("block") ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      return json({ error: "Bad Request", detail: "block=<64-character block hash> required" }, 400);
    }
    const startRaw = url.searchParams.get("start") ?? "0";
    if (!/^\d{1,10}$/.test(startRaw)) {
      return json({ error: "Bad Request", detail: "start must be a non-negative integer" }, 400);
    }
    const start = Number(startRaw);
    if (!Number.isSafeInteger(start)) {
      return json({ error: "Bad Request", detail: "start is out of range" }, 400);
    }
    const result = await runOnDemandBlockScan(env, hash, start);
    return json(result);
  }
  return json({ error: "Unknown PQSB endpoint" }, 404);
}

async function scannerTip(net: Network): Promise<{ height: number; hash: string | null } | null> {
  try {
    const [heightRes, hashRes] = await Promise.all([
      esplora("/blocks/tip/height", 5, net),
      esplora("/blocks/tip/hash", 5, net),
    ]);
    const [heightText, hash] = await Promise.all([maybeText(heightRes), maybeText(hashRes)]);
    const height = heightText !== null ? Number(heightText) : NaN;
    if (!Number.isFinite(height)) return null;
    return { height, hash: hash || null };
  } catch {
    return null;
  }
}
