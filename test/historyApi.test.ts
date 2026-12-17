import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import worker from "../worker/index";
import type { Env, EsploraTx } from "../worker/types";
import { CRON_GLOBAL_BUDGET } from "../worker/budgets";
import { HISTORY_LIMITS } from "../worker/history";
import { quotaSubject } from "../worker/quota";

const upstreamMocks = vi.hoisted(() => ({
  esplora: vi.fn(),
  stats: vi.fn(),
}));

vi.mock("../worker/upstream", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../worker/upstream")>();
  return {
    ...actual,
    esplora: upstreamMocks.esplora,
    stats: upstreamMocks.stats,
  };
});

const MIGRATIONS = [
  "0001_init.sql",
  "0003_ai_explain.sql",
  "0004_savant_scopes.sql",
  "0007_mempool_history.sql",
  "0008_alerts.sql",
  "0009_hardening.sql",
];
const TX_A = "11".repeat(32);
const PARENT_A = "aa".repeat(32);

function migrationStatements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(/;\s*(?=(?:CREATE|ALTER|INSERT|UPDATE|DROP)\b)/i)
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function esploraTx(txid: string): EsploraTx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: PARENT_A,
        vout: 0,
        prevout: null,
        scriptsig: "",
        scriptsig_asm: "",
        is_coinbase: false,
        sequence: 0xfffffffd,
      },
    ],
    vout: [
      {
        scriptpubkey: "0014",
        scriptpubkey_asm: "",
        scriptpubkey_type: "v0_p2wpkh",
        value: 1_000,
      },
    ],
    size: 200,
    weight: 800,
    fee: 100,
    status: { confirmed: false },
  };
}

let mf: Miniflare;
let env: Env;

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: 'export default { fetch() { return new Response("ok"); } }',
      d1Databases: ["DB"],
      compatibilityDate: "2026-12-01",
    }),
  );
  const db = await mf.getD1Database("DB");
  for (const file of MIGRATIONS) {
    const sql = readFileSync(`migrations/${file}`, "utf8");
    for (const statement of migrationStatements(sql)) {
      await db.exec(statement);
    }
  }
  env = { DB: db } as Env;
});

afterAll(async () => {
  await mf.dispose();
});

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tx_lifecycle_events"),
    env.DB.prepare("DELETE FROM tx_lifecycle_clients"),
    env.DB.prepare("DELETE FROM tx_lifecycle"),
    env.DB.prepare("DELETE FROM mempool_snapshots"),
    env.DB.prepare("DELETE FROM rate_limit_windows"),
  ]);
  upstreamMocks.esplora.mockReset();
  upstreamMocks.stats.mockReset();
});

function call(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`https://explorer.test${path}`, init), env);
}

async function countRows(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

describe("mempool history API integration", () => {
  it("returns the documented network-scoped {points} shape with module-clamped query values", async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const [network, ts, count] of [
      ["mainnet", now - 30, 1],
      ["mainnet", now - 20, 2],
      ["mainnet", now - 10, 3],
      ["testnet", now - 10, 99],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO mempool_snapshots
           (network, ts, count, vsize, total_fee, fee_histogram, fees)
         VALUES (?, ?, ?, 1, 1, '[]', '{}')`,
      )
        .bind(network, ts, count)
        .run();
    }

    const response = await call("/api/mempool/history?network=mainnet&range=1h&limit=2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      network: string;
      range: string;
      limit: number;
      points: { network: string; count: number }[];
    };
    expect(body).toMatchObject({ network: "mainnet", range: "1h", limit: 2 });
    expect(body.points.map((point) => point.count)).toEqual([2, 3]);
    expect(body.points.every((point) => point.network === "mainnet")).toBe(true);

    const fallback = await call(
      "/api/mempool/history?network=mainnet&range=not-a-range&limit=999999",
    );
    const fallbackBody = (await fallback.json()) as {
      range: string;
      limit: number;
      points: unknown[];
    };
    expect(fallbackBody.range).toBe("24h");
    expect(fallbackBody.limit).toBe(HISTORY_LIMITS.maxPoints);
    expect(fallbackBody.points).toHaveLength(3);

    const empty = await call("/api/mempool/history?network=mainnet&range=&limit=");
    const emptyBody = (await empty.json()) as { range: string; limit: number };
    expect(emptyBody).toMatchObject({
      range: "24h",
      limit: HISTORY_LIMITS.defaultPoints,
    });
  });

  it("rejects an invalid network and non-GET methods", async () => {
    const response = await call("/api/mempool/history?network=regtest");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Bad Request" });

    const method = await call("/api/mempool/history", { method: "POST" });
    expect(method.status).toBe(405);
    expect(method.headers.get("allow")).toBe("GET");
  });
});

describe("transaction lifecycle API integration", () => {
  it("keeps GET lifecycle read-only and reports an untracked txid", async () => {
    const response = await call(`/api/tx/${TX_A}/lifecycle?network=mainnet`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      tracked: false,
      network: "mainnet",
      txid: TX_A,
    });
    expect(upstreamMocks.esplora).not.toHaveBeenCalled();
    expect(await countRows("tx_lifecycle")).toBe(0);
    expect(await countRows("tx_lifecycle_events")).toBe(0);
    expect(await countRows("tx_lifecycle_clients")).toBe(0);
    expect(await countRows("rate_limit_windows")).toBe(0);
  });

  it("rejects malformed txids/networks before writes or quota use", async () => {
    for (const path of [
      "/api/tx/not-a-txid/lifecycle",
      `/api/tx/${TX_A}/lifecycle?network=regtest`,
      `/api/tx/${TX_A}/track?network=regtest`,
    ]) {
      const response = await call(path, path.endsWith("/track?network=regtest") ? { method: "POST" } : undefined);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "Bad Request" });
    }
    const wrongMethod = await call(`/api/tx/${TX_A}/track`);
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");
    expect(upstreamMocks.esplora).not.toHaveBeenCalled();
    expect(await countRows("rate_limit_windows")).toBe(0);
  });

  it("uses POST with a CF-Connecting-IP-derived quota key, then refreshes by GET", async () => {
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      if (path === `/tx/${TX_A}`) return json(esploraTx(TX_A));
      return json({ error: "not found" }, 404);
    });
    const clientIp = "203.0.113.7";
    const trackResponse = await call(`/api/tx/${TX_A}/track?network=mainnet`, {
      method: "POST",
      headers: { "CF-Connecting-IP": clientIp, "content-type": "application/json" },
      body: "{}",
    });
    expect(trackResponse.status).toBe(200);
    const tracked = (await trackResponse.json()) as {
      tracked: boolean;
      network: string;
      txid: string;
      lifecycle: { state: string; events: { state: string }[] };
    };
    expect(tracked).toMatchObject({
      tracked: true,
      network: "mainnet",
      txid: TX_A,
      lifecycle: { state: "mempool" },
    });
    expect(tracked.lifecycle.events.map((event) => event.state)).toEqual(["mempool"]);

    const quota = await env.DB.prepare(
      "SELECT bucket, subject, count FROM rate_limit_windows",
    ).first<{ bucket: string; subject: string; count: number }>();
    expect(quota).toMatchObject({
      bucket: "history-track",
      subject: quotaSubject("history", clientIp),
      count: 1,
    });

    const callsAfterTrack = upstreamMocks.esplora.mock.calls.length;
    const getResponse = await call(`/api/tx/${TX_A}/lifecycle?network=mainnet`);
    expect(getResponse.status).toBe(200);
    const refreshed = (await getResponse.json()) as {
      tracked: boolean;
      lifecycle: { state: string; events: { state: string }[] };
    };
    expect(refreshed.tracked).toBe(true);
    expect(refreshed.lifecycle.state).toBe("mempool");
    expect(refreshed.lifecycle.events).toHaveLength(1);
    // Read-only refresh must not call upstream or consume another quota window.
    expect(upstreamMocks.esplora.mock.calls.length).toBe(callsAfterTrack);
    const quotaAfterGet = await env.DB.prepare(
      "SELECT count FROM rate_limit_windows",
    ).first<{ count: number }>();
    expect(Number(quotaAfterGet?.count)).toBe(1);
  });

  it("returns 429 with Retry-After and does not write lifecycle rows when quota is exhausted", async () => {
    const clientIp = "203.0.113.8";
    const now = Math.floor(Date.now() / 1000);
    const windowStart = Math.floor(now / HISTORY_LIMITS.trackingQuotaWindowSeconds) *
      HISTORY_LIMITS.trackingQuotaWindowSeconds;
    await env.DB.prepare(
      `INSERT INTO rate_limit_windows (bucket, subject, window_start, count, updated_at)
       VALUES ('history-track', ?, ?, ?, ?)`,
    )
      .bind(
        quotaSubject("history", clientIp),
        windowStart,
        HISTORY_LIMITS.trackingQuotaPerClient,
        now,
      )
      .run();

    const response = await call(`/api/tx/${TX_A}/track?network=mainnet`, {
      method: "POST",
      headers: { "CF-Connecting-IP": clientIp },
    });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({
      tracked: false,
      network: "mainnet",
      txid: TX_A,
      error: "Too Many Requests",
      retryAfter: expect.any(Number),
    });
    expect(upstreamMocks.esplora).not.toHaveBeenCalled();
    expect(await countRows("tx_lifecycle")).toBe(0);
    expect(await countRows("tx_lifecycle_clients")).toBe(0);
  });
});

describe("cron budget integration", () => {
  it("keeps the shared cron within the 50-subrequest free-tier plan", () => {
    expect(CRON_GLOBAL_BUDGET).toMatchObject({
      maxSubrequests: 50,
      scanner: 13,
      alerts: 24,
      history: 10,
      historySnapshots: 2,
    });
    expect(CRON_GLOBAL_BUDGET.total).toBe(49);
    expect(CRON_GLOBAL_BUDGET.total).toBeLessThanOrEqual(CRON_GLOBAL_BUDGET.maxSubrequests);
    expect(CRON_GLOBAL_BUDGET.history).toBeLessThan(HISTORY_LIMITS.maxRequestsPerRun);
  });
});