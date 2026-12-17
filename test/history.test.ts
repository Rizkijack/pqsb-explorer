import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { Env, EsploraTx } from "../worker/types";
import {
  buildMempoolSnapshot,
  findReplacement,
  fingerprintInputOutpoints,
  getMempoolHistory,
  getTxLifecycle,
  inputOutpointsFromTransaction,
  lifecycleTransition,
  normalizeHistoryLimit,
  normalizeHistoryRange,
  normalizeInputOutpoints,
  processTrackedTransactions,
  pruneHistory,
  recordMempoolSnapshot,
  trackTransaction,
  trackTransactionForClient,
  HISTORY_LIMITS,
} from "../worker/history";
import {
  formatChartDateTime,
  formatFeeRate,
  formatMempoolCount,
  formatMempoolHistoryData,
} from "../src/lib/mempoolHistory";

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
const NOW = 1_700_000_000; // unix seconds
const TX_A = "11".repeat(32);
const TX_B = "22".repeat(32);
const TX_C = "33".repeat(32);
const PARENT_A = "aa".repeat(32);
const PARENT_B = "bb".repeat(32);
const TIP_HASH = "cc".repeat(32);

function migrationStatements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(/;\s*(?=(?:CREATE|ALTER|INSERT|DROP)\b)/i)
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter(Boolean);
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

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function tx(
  txid: string,
  inputs: { txid: string; vout: number }[],
  status: EsploraTx["status"] = { confirmed: false },
): EsploraTx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: inputs.map((input) => ({
      txid: input.txid,
      vout: input.vout,
      prevout: null,
      scriptsig: "",
      scriptsig_asm: "",
      is_coinbase: false,
      sequence: 0xfffffffd,
    })),
    vout: [
      {
        scriptpubkey: "0014",
        scriptpubkey_asm: "",
        scriptpubkey_type: "v0_p2wpkh",
        value: 1000,
      },
    ],
    size: 200,
    weight: 800,
    fee: 100,
    status,
  };
}

function mockUpstream(handlers: {
  esplora?: (path: string) => Response | Promise<Response>;
  stats?: (path: string) => Response | Promise<Response>;
}): void {
  upstreamMocks.esplora.mockImplementation(async (path: string) => {
    if (!handlers.esplora) return json({ error: `unexpected ${path}` }, 500);
    return handlers.esplora(path);
  });
  upstreamMocks.stats.mockImplementation(async (path: string) => {
    if (!handlers.stats) return json({ error: `unexpected ${path}` }, 500);
    return handlers.stats(path);
  });
}

function snapshotRows() {
  return env.DB.prepare(
    "SELECT network, ts, count, vsize, total_fee, fee_histogram, fees FROM mempool_snapshots ORDER BY ts",
  ).all();
}

describe("mempool snapshots", () => {
  it("aggregates mempool and recommended fees deterministically", async () => {
    let count = 1200;
    mockUpstream({
      esplora: (path) => {
        expect(path).toBe("/mempool");
        return json({
          count,
          vsize: 2_500_000,
          total_fee: 12_345_678,
          fee_histogram: [
            [1, 100],
            [2, 200],
          ],
        });
      },
      stats: (path) => {
        expect(path).toBe("/fees/recommended");
        return json({
          fastestFee: 25,
          halfHourFee: 18,
          hourFee: 12,
          economyFee: 5,
          minimumFee: 1,
          ignored: "not copied",
        });
      },
    });

    const first = await recordMempoolSnapshot(env, "mainnet", NOW * 1000);
    expect(first).toMatchObject({
      network: "mainnet",
      ts: NOW,
      count: 1200,
      vsize: 2_500_000,
      totalFee: 12_345_678,
      feeHistogram: [
        [1, 100],
        [2, 200],
      ],
      fees: {
        fastestFee: 25,
        halfHourFee: 18,
        hourFee: 12,
        economyFee: 5,
        minimumFee: 1,
      },
    });
    expect(first.fees).not.toHaveProperty("ignored");

    // Same network/second is an upsert, not a duplicate row.
    count = 1300;
    await recordMempoolSnapshot(env, "mainnet", NOW);
    const rows = await snapshotRows();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({ count: 1300, ts: NOW });
  });

  it("enforces allowlisted ranges, limits and network isolation", async () => {
    for (const [network, ts, count] of [
      ["mainnet", NOW - 30 * 60, 1],
      ["mainnet", NOW - 2 * 3600, 2],
      ["mainnet", NOW - 2 * 86400, 3],
      ["mainnet", NOW - 10 * 86400, 4],
      ["testnet", NOW - 30 * 60, 99],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO mempool_snapshots
           (network, ts, count, vsize, total_fee, fee_histogram, fees)
         VALUES (?, ?, ?, 1, 1, '[]', '{}')`,
      )
        .bind(network, ts, count)
        .run();
    }

    const oneHour = await getMempoolHistory(env, "mainnet", "1h", 100, NOW);
    expect(oneHour.map((point) => point.count)).toEqual([1]);

    const fallback = await getMempoolHistory(env, "mainnet", "not-a-range", 100, NOW);
    expect(fallback.map((point) => point.count)).toEqual([2, 1]);

    const limited = await getMempoolHistory(env, "mainnet", "30d", 2, NOW);
    expect(limited.map((point) => point.count)).toEqual([2, 1]);

    expect(normalizeHistoryRange("7d")).toBe("7d");
    expect(normalizeHistoryRange("1y")).toBe("24h");
    expect(normalizeHistoryRange("toString")).toBe("24h");
    expect(normalizeHistoryLimit(999999)).toBe(HISTORY_LIMITS.maxPoints);
    expect(normalizeHistoryLimit(-1)).toBe(1);
    const options = await getMempoolHistory(env, "mainnet", {
      range: "1h",
      limit: 1,
      now: NOW,
    });
    expect(options.map((point) => point.count)).toEqual([1]);
  });

  it("builds snapshots without relying on a live upstream", () => {
    const snapshot = buildMempoolSnapshot(
      "signet",
      { count: 4, vsize: 5, total_fee: 6, fee_histogram: [[3, 7]] },
      { fastestFee: 8 },
      NOW,
    );
    expect(snapshot).toEqual({
      network: "signet",
      ts: NOW,
      count: 4,
      vsize: 5,
      totalFee: 6,
      feeHistogram: [[3, 7]],
      fees: { fastestFee: 8 },
    });
  });
});

describe("input fingerprints and replacement evidence", () => {
  it("normalizes, dedupes, sorts and excludes coinbase inputs", () => {
    const original = [
      { txid: PARENT_B, vout: 1 },
      { txid: PARENT_A, vout: 0 },
      { txid: PARENT_A, vout: 0 },
    ];
    const reordered = [original[1], original[0]];
    expect(normalizeInputOutpoints(original)).toEqual([
      { txid: PARENT_A, vout: 0 },
      { txid: PARENT_B, vout: 1 },
    ]);
    expect(fingerprintInputOutpoints(original)).toBe(fingerprintInputOutpoints(reordered));

    const extracted = inputOutpointsFromTransaction(
      tx(TX_A, [
        { txid: PARENT_A, vout: 0 },
        { txid: PARENT_B, vout: 2 },
      ]),
    );
    expect(extracted).toEqual([
      { txid: PARENT_A, vout: 0 },
      { txid: PARENT_B, vout: 2 },
    ]);
    const coinbase = tx(TX_A, []);
    coinbase.vin = [
      {
        txid: "00".repeat(32),
        vout: 0xffffffff,
        prevout: null,
        scriptsig: "",
        scriptsig_asm: "",
        is_coinbase: true,
        sequence: 0xffffffff,
      },
    ];
    expect(inputOutpointsFromTransaction(coinbase)).toEqual([]);
  });

  it("requires a concrete conflicting input and never invents one", () => {
    const original = [
      { txid: PARENT_A, vout: 0 },
      { txid: PARENT_B, vout: 1 },
    ];
    const unrelated = tx(TX_B, [{ txid: "dd".repeat(32), vout: 0 }]);
    expect(findReplacement(original, [{ txid: unrelated.txid, vin: unrelated.vin }])).toBeNull();

    const wrongOutput = tx(TX_B, [{ txid: PARENT_A, vout: 1 }]);
    expect(findReplacement(original, [{ txid: wrongOutput.txid, vin: wrongOutput.vin }])).toBeNull();

    const replacement = tx(TX_C, [
      { txid: PARENT_A, vout: 0 },
      { txid: "ee".repeat(32), vout: 3 },
    ]);
    expect(
      findReplacement(original, [{ txid: replacement.txid, vin: replacement.vin }], TX_A),
    ).toEqual({
      txid: TX_C,
      matchedInputs: [{ txid: PARENT_A, vout: 0 }],
    });

    expect(
      findReplacement(
        original,
        [{ txid: TX_A, vin: original.map((input) => ({ ...input })) }],
        TX_A,
      ),
    ).toBeNull();
  });
});

describe("lifecycle state transitions and event history", () => {
  it("transitions observed, confirmed, missing and errored states explicitly", () => {
    expect(lifecycleTransition(null, { kind: "mempool", at: 1 })).toEqual({
      state: "mempool",
      changed: true,
    });
    expect(lifecycleTransition("mempool", { kind: "confirmed", at: 2, height: 100 })).toEqual({
      state: "confirmed",
      changed: true,
    });
    expect(
      lifecycleTransition("mempool", {
        kind: "missing",
        at: 3,
        hasInputs: true,
        candidateSearchComplete: false,
        replacementTxid: null,
      }),
    ).toEqual({ state: "unknown", changed: true });
    expect(
      lifecycleTransition("unknown", {
        kind: "missing",
        at: 4,
        hasInputs: true,
        candidateSearchComplete: true,
        replacementTxid: null,
      }),
    ).toEqual({ state: "dropped_candidate", changed: true });
    expect(
      lifecycleTransition("mempool", {
        kind: "missing",
        at: 5,
        hasInputs: true,
        candidateSearchComplete: true,
        replacementTxid: TX_B,
      }),
    ).toEqual({ state: "replaced", changed: true });
    expect(lifecycleTransition("mempool", { kind: "error", at: 6 })).toEqual({
      state: "mempool",
      changed: false,
    });
  });

  it("records confirmation height and keeps first-seen time", async () => {
    let confirmed = false;
    mockUpstream({
      esplora: (path) => {
        if (path !== `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        return json(
          tx(
            TX_A,
            [{ txid: PARENT_A, vout: 0 }],
            confirmed ? { confirmed: true, block_height: 840_000 } : { confirmed: false },
          ),
        );
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);
    confirmed = true;
    await trackTransaction(env, "mainnet", TX_A, NOW + 30);

    const lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle).toMatchObject({
      state: "confirmed",
      confirmedHeight: 840_000,
      firstSeen: NOW,
      lastSeen: NOW + 30,
    });
    expect(lifecycle?.events.map((event) => event.state)).toEqual(["mempool", "confirmed"]);
  });

  it("marks a previously seen transaction unknown on a 404 without inventing a replacement", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path !== `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);
    mockUpstream({
      esplora: () => json({ error: "not found" }, 404),
    });
    const missing = await trackTransaction(env, "mainnet", TX_A, NOW + 10);
    expect(missing).toMatchObject({
      state: "unknown",
      replacementTxid: null,
      lastSeen: NOW,
      lastError: "transaction not found",
    });
    const lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle?.events.map((event) => event.state)).toEqual(["mempool", "unknown"]);
  });

  it("tracks first/last seen and dedupes state events", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);
    await trackTransaction(env, "mainnet", TX_A, NOW);
    await trackTransaction(env, "mainnet", TX_A, NOW + 10);

    const tracked = await getTxLifecycle(env, "mainnet", TX_A);
    expect(tracked).toMatchObject({
      txid: TX_A,
      state: "mempool",
      firstSeen: NOW,
      lastSeen: NOW + 10,
      inputOutpoints: [{ txid: PARENT_A, vout: 0 }],
    });
    expect(tracked?.events).toHaveLength(1);
    expect(tracked?.events[0]).toMatchObject({ state: "mempool", ts: NOW });

    // No replacement candidate: missing becomes a dropped *candidate*, not replaced.
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        if (path === "/mempool/recent") return json([]);
        if (path === "/blocks/tip/hash") return new Response(TIP_HASH);
        if (path === `/block/${TIP_HASH}/txids`) return json([]);
        return json({ error: path }, 500);
      },
    });
    const processed = await processTrackedTransactions(env, 5, NOW + 20);
    expect(processed).toMatchObject({ checked: 1, requests: 4, stateChanges: 1, errors: 0 });
    const missing = await getTxLifecycle(env, "mainnet", TX_A);
    expect(missing).toMatchObject({ state: "dropped_candidate", replacementTxid: null });
    expect(missing?.events.map((event) => event.state)).toEqual([
      "mempool",
      "dropped_candidate",
    ]);

    // Same missing observation does not append a duplicate event.
    await processTrackedTransactions(env, 5, NOW + 30);
    const afterRepeat = await getTxLifecycle(env, "mainnet", TX_A);
    expect(afterRepeat?.events).toHaveLength(2);

    // Reappearance is a new state event, and the unique key permits it.
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW + 40);
    const reappeared = await getTxLifecycle(env, "mainnet", TX_A);
    expect(reappeared?.events.map((event) => event.state)).toEqual([
      "mempool",
      "dropped_candidate",
      "mempool",
    ]);
  });

  it("records a replacement only from a conflicting candidate", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);

    const replacement = tx(TX_B, [
      { txid: PARENT_A, vout: 0 },
      { txid: PARENT_B, vout: 1 },
    ]);
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        if (path === "/mempool/recent") return json([TX_B]);
        if (path === `/tx/${TX_B}`) return json(replacement);
        if (path === "/blocks/tip/hash") return new Response(TIP_HASH);
        if (path === `/block/${TIP_HASH}/txids`) return json([]);
        return json({ error: path }, 500);
      },
    });

    const result = await processTrackedTransactions(env, 6, NOW + 5);
    expect(result.requests).toBeLessThanOrEqual(6);
    const lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle).toMatchObject({
      state: "replaced",
      replacementTxid: TX_B,
      lastSeen: NOW,
    });
    expect(lifecycle?.events.at(-1)?.detail).toMatchObject({
      reason: "replaced",
      replacementTxid: TX_B,
      matchedInputs: [{ txid: PARENT_A, vout: 0 }],
    });
  });

  it("keeps replacement unknown when a bounded search is incomplete", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);

    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        if (path === "/mempool/recent") return json([TX_B, TX_C]);
        return json({ error: path }, 500);
      },
    });
    const result = await processTrackedTransactions(env, 2, NOW + 5);
    expect(result.requests).toBe(1);
    const lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle?.state).toBe("unknown");
    expect(lifecycle?.replacementTxid).toBeNull();
  });

  it("does not produce dropped_candidate when the budget skips an intended source", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);

    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) return json({ error: "not found" }, 404);
        if (path === "/mempool/recent") return json([TX_B]);
        if (path === `/tx/${TX_B}`) {
          return json(tx(TX_B, [{ txid: "dd".repeat(32), vout: 0 }]));
        }
        return json({ error: path }, 500);
      },
    });
    // 1 tx lookup + 1 mempool list + 1 candidate detail. The block source is
    // intentionally skipped because no budget remains for it.
    const result = await processTrackedTransactions(env, 3, NOW + 5);
    expect(result.requests).toBe(3);
    const lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle?.state).toBe("unknown");
    expect(lifecycle?.replacementTxid).toBeNull();
    expect(lifecycle?.replacementEvidence).toMatchObject({
      complete: false,
      budgetExhausted: true,
      mempool: { attempted: true },
      block: { attempted: false, skipped: true, completed: false },
    });
  });

  it("keeps mempool rows eligible after 24 transient errors and confirms on recovery", async () => {
    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(tx(TX_A, [{ txid: PARENT_A, vout: 0 }]));
        }
        return json({ error: "not found" }, 404);
      },
    });
    await trackTransaction(env, "mainnet", TX_A, NOW);
    // Mempool rotation is exempt from both junk limits: attempts and TTL.
    const staleMempoolSeen = NOW - HISTORY_LIMITS.unseenPollTtlSeconds - 1;
    await env.DB.prepare("UPDATE tx_lifecycle SET last_seen = ? WHERE txid = ?")
      .bind(staleMempoolSeen, TX_A)
      .run();

    mockUpstream({
      esplora: () => json({ error: "upstream unavailable" }, 500),
    });
    for (let i = 0; i < HISTORY_LIMITS.maxPollAttempts; i++) {
      const result = await processTrackedTransactions(env, 1, NOW + i + 1);
      expect(result.checked).toBe(1);
    }
    let lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle).toMatchObject({
      state: "mempool",
      lastSeen: staleMempoolSeen,
      pollAttempts: 0,
    });

    mockUpstream({
      esplora: (path) => {
        if (path === `/tx/${TX_A}`) {
          return json(
            tx(TX_A, [{ txid: PARENT_A, vout: 0 }], {
              confirmed: true,
              block_height: 321,
            }),
          );
        }
        return json({ error: "not found" }, 404);
      },
    });
    const recovered = await processTrackedTransactions(env, 1, NOW + 100);
    expect(recovered.checked).toBe(1);
    lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle).toMatchObject({
      state: "confirmed",
      confirmedHeight: 321,
      pollAttempts: 0,
    });
  });

  it("stops and prunes unknown junk after the bounded attempt budget", async () => {
    await env.DB.prepare(
      `INSERT INTO tx_lifecycle
         (network, txid, input_outpoints, state, first_seen, last_seen,
          confirmed_height, replacement_txid, last_error, updated_at,
          poll_attempts, last_polled_at)
       VALUES ('mainnet', ?, '[]', 'unknown', ?, ?, NULL, NULL, NULL, ?, 0, NULL)`,
    )
      .bind(TX_A, NOW - 100, NOW - 100, NOW - 100)
      .run();
    mockUpstream({
      esplora: () => json({ error: "not found" }, 404),
    });

    for (let i = 0; i < HISTORY_LIMITS.maxPollAttempts; i++) {
      const result = await processTrackedTransactions(env, 1, NOW + i + 1);
      expect(result.checked).toBe(1);
    }
    const stopped = await processTrackedTransactions(env, 1, NOW + 100);
    expect(stopped.checked).toBe(0);
    expect((await getTxLifecycle(env, "mainnet", TX_A))?.pollAttempts).toBe(
      HISTORY_LIMITS.maxPollAttempts,
    );

    const pruned = await pruneHistory(env, NOW + 101, { junkRetentionSeconds: 10 });
    expect(pruned.lifecycles).toBe(1);
    expect(await getTxLifecycle(env, "mainnet", TX_A)).toBeNull();
  });

  it("stops polling junk after bounded attempts/TTL without using retention as rotation", async () => {
    await env.DB.prepare(
      `INSERT INTO tx_lifecycle
         (network, txid, input_outpoints, state, first_seen, last_seen,
          confirmed_height, replacement_txid, last_error, updated_at,
          poll_attempts, last_polled_at)
       VALUES ('mainnet', ?, '[]', 'unknown', ?, ?, NULL, NULL, NULL, ?, 0, NULL)`,
    )
      .bind(TX_A, NOW - 100, NOW - 100, NOW - 100)
      .run();
    mockUpstream({
      esplora: () => json({ error: "not found" }, 404),
    });

    const first = await processTrackedTransactions(env, 1, NOW + 10);
    expect(first.checked).toBe(1);
    let lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle).toMatchObject({
      state: "unknown",
      lastSeen: NOW - 100,
      updatedAt: NOW - 100,
      pollAttempts: 1,
      lastPolledAt: NOW + 10,
    });

    await env.DB.prepare("UPDATE tx_lifecycle SET poll_attempts = ? WHERE txid = ?")
      .bind(HISTORY_LIMITS.maxPollAttempts, TX_A)
      .run();
    const exhausted = await processTrackedTransactions(env, 1, NOW + 20);
    expect(exhausted.checked).toBe(0);

    await env.DB.prepare(
      "UPDATE tx_lifecycle SET poll_attempts = 0, last_seen = ? WHERE txid = ?",
    )
      .bind(NOW - HISTORY_LIMITS.unseenPollTtlSeconds - 1, TX_A)
      .run();
    const expired = await processTrackedTransactions(env, 1, NOW + 30);
    expect(expired.checked).toBe(0);

    lifecycle = await getTxLifecycle(env, "mainnet", TX_A);
    expect(lifecycle?.pollAttempts).toBe(0);
  });

  it("rotates through tracked rows without exceeding the request budget", async () => {
    for (const [index, id] of [TX_A, TX_B, TX_C].entries()) {
      await env.DB.prepare(
        `INSERT INTO tx_lifecycle
           (network, txid, input_outpoints, state, first_seen, last_seen,
            confirmed_height, replacement_txid, last_error, updated_at)
         VALUES ('mainnet', ?, '[]', 'mempool', ?, ?, NULL, NULL, NULL, ?)`,
      )
        .bind(id, NOW, NOW, NOW + index)
        .run();
    }
    const calls: string[] = [];
    mockUpstream({
      esplora: (path) => {
        calls.push(path);
        const id = path.slice("/tx/".length);
        return json(tx(id, []));
      },
    });

    const first = await processTrackedTransactions(env, 2, NOW + 10);
    expect(first.requests).toBe(2);
    expect(first.checked).toBe(2);
    expect(calls).toHaveLength(2);

    const second = await processTrackedTransactions(env, 2, NOW + 10);
    expect(second.requests).toBe(2);
    expect(second.checked).toBe(2);
    const checkedIds = new Set(calls.map((path) => path.slice("/tx/".length)));
    expect(checkedIds.has(TX_C)).toBe(true);
  });
});

describe("retention", () => {
  it("caps lifecycle rows and prunes oldest junk first", async () => {
    for (let i = 0; i < 6; i++) {
      await env.DB.prepare(
        `INSERT INTO tx_lifecycle
           (network, txid, input_outpoints, state, first_seen, last_seen,
            confirmed_height, replacement_txid, last_error, updated_at)
         VALUES ('mainnet', ?, '[]', 'unknown', ?, ?, NULL, NULL, NULL, ?)`,
      )
        .bind(i.toString(16).padStart(64, "0"), NOW - i, NOW - i, NOW - i)
        .run();
    }
    const pruned = await pruneHistory(env, NOW, {
      maxLifecycleRows: 3,
      junkRetentionSeconds: 100_000,
    });
    expect(pruned.lifecycles).toBe(3);
    const rows = await env.DB.prepare(
      "SELECT txid, last_seen FROM tx_lifecycle ORDER BY last_seen DESC",
    ).all<{ txid: string; last_seen: number }>();
    expect(rows.results).toHaveLength(3);
    expect(rows.results?.map((row) => row.last_seen)).toEqual([NOW, NOW - 1, NOW - 2]);
  });

  it("exposes a quota-aware client tracking path with bounded retries", async () => {
    mockUpstream({
      esplora: () => json({ error: "not found" }, 404),
    });
    let last: Awaited<ReturnType<typeof trackTransactionForClient>> | null = null;
    for (let i = 0; i < HISTORY_LIMITS.trackingQuotaPerClient; i++) {
      last = await trackTransactionForClient(env, "mainnet", TX_A, "client-a", NOW);
      expect(last.ok).toBe(true);
    }
    const denied = await trackTransactionForClient(env, "mainnet", TX_A, "client-a", NOW);
    expect(denied).toMatchObject({ ok: false, status: 429, retryAfter: expect.any(Number) });
    const associations = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM tx_lifecycle_clients WHERE client_key = ?",
    )
      .bind(last?.clientKey ?? "")
      .first<{ n: number }>();
    expect(Number(associations?.n)).toBe(1);
  }, 20_000);

  it("prunes old snapshots/events/terminal lifecycles but keeps active rows", async () => {
    const oldSnapshot = NOW - HISTORY_LIMITS.snapshotRetentionSeconds - 1;
    const oldEvent = NOW - HISTORY_LIMITS.eventRetentionSeconds - 1;
    const oldLifecycle = NOW - HISTORY_LIMITS.lifecycleRetentionSeconds - 1;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO mempool_snapshots
           (network, ts, count, vsize, total_fee, fee_histogram, fees)
         VALUES ('mainnet', ?, 1, 1, 1, '[]', '{}')`,
      ).bind(oldSnapshot),
      env.DB.prepare(
        `INSERT INTO mempool_snapshots
           (network, ts, count, vsize, total_fee, fee_histogram, fees)
         VALUES ('mainnet', ?, 2, 1, 1, '[]', '{}')`,
      ).bind(NOW - 60),
      env.DB.prepare(
        `INSERT INTO tx_lifecycle
           (network, txid, input_outpoints, state, first_seen, last_seen,
            confirmed_height, replacement_txid, last_error, updated_at)
         VALUES ('mainnet', ?, '[]', 'confirmed', ?, ?, 1, NULL, NULL, ?)`,
      ).bind(TX_A, oldLifecycle, oldLifecycle, oldLifecycle),
      env.DB.prepare(
        `INSERT INTO tx_lifecycle
           (network, txid, input_outpoints, state, first_seen, last_seen,
            confirmed_height, replacement_txid, last_error, updated_at)
         VALUES ('mainnet', ?, '[]', 'mempool', ?, ?, NULL, NULL, NULL, ?)`,
      ).bind(TX_B, oldLifecycle, oldLifecycle, oldLifecycle),
    ]);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tx_lifecycle_events (network, txid, ts, state, detail)
         VALUES ('mainnet', ?, ?, 'confirmed', '{}')
         ON CONFLICT(network, txid, ts, state) DO NOTHING`,
      ).bind(TX_A, oldEvent),
      env.DB.prepare(
        `INSERT INTO tx_lifecycle_events (network, txid, ts, state, detail)
         VALUES ('mainnet', ?, ?, 'mempool', '{}')
         ON CONFLICT(network, txid, ts, state) DO NOTHING`,
      ).bind(TX_A, NOW - 60),
    ]);

    const pruned = await pruneHistory(env, NOW);
    expect(pruned).toEqual({ snapshots: 1, events: 1, lifecycles: 1 });
    expect((await snapshotRows()).results).toHaveLength(1);
    expect(await getTxLifecycle(env, "mainnet", TX_A)).toBeNull();
    expect(await getTxLifecycle(env, "mainnet", TX_B)).not.toBeNull();
  });
});

describe("chart data formatting", () => {
  it("sorts/dedupes points, handles missing fees and derives bounded domains", () => {
    const data = formatMempoolHistoryData([
      { ts: NOW + 60, count: 20, fees: { fastestFee: 12 } },
      { ts: NOW, count: 10, fees: { fastestFee: 5, hourFee: 2 } },
      { ts: NOW + 60, count: 25, fees: { fastestFee: 15, hourFee: 3 } },
      { ts: NOW + 30, count: 15, fees: { fastestFee: Number.NaN } },
      { ts: Number.NaN, count: 999 },
    ]);

    expect(data.points.map((point) => point.ts)).toEqual([NOW, NOW + 30, NOW + 60]);
    expect(data.points.map((point) => point.count)).toEqual([10, 15, 25]);
    expect(data.feeSeries.find((series) => series.key === "fastestFee")?.points).toEqual([
      { ts: NOW, value: 5 },
      { ts: NOW + 30, value: null },
      { ts: NOW + 60, value: 15 },
    ]);
    expect(data.feeDomain).toEqual([0, 20]);
    expect(data.countDomain).toEqual([0, 50]);
    expect(data.xDomain).toEqual([NOW, NOW + 60]);
    expect(formatFeeRate(15)).toBe("15.0 sat/vB");
    expect(formatMempoolCount(12345)).toBe("12,345");
    expect(formatChartDateTime(NOW)).toContain("Nov");
  });
});