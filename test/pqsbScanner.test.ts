import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import {
  advanceScanCursor,
  aggregateRunParts,
  buildScanState,
  cursorLag,
  finishScanRun,
  getLatestScanRun,
  getScanBlock,
  getScanTotals,
  isContiguousOnDemandStart,
  listScanBlocks,
  listScanRuns,
  mergeBlockProgress,
  parseBoundedLimit,
  parseScanHeight,
  pruneScanRuns,
  recordBlockScan,
  scanErrorMessage,
  startScanRun,
} from "../worker/pqsbScanner";
import { confirmedBlockFields, insertHit } from "../worker/pqsb";
import type { PqsbHit } from "../worker/pqsb";
import type { Env, EsploraTx } from "../worker/types";

const MIGRATIONS = [
  "0001_init.sql",
  "0002_seed_known.sql",
  "0003_ai_explain.sql",
  "0004_savant_scopes.sql",
  "0005_pqsb_review.sql",
  "0006_pqsb_scanner.sql",
];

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
  await env.DB.prepare("DELETE FROM pqsb_scan_runs").run();
  await env.DB.prepare("DELETE FROM pqsb_scan_blocks").run();
  await env.DB.prepare("DELETE FROM pqsb_tx WHERE txid = ?").bind("11".repeat(32)).run();
});

const OPS = {
  ops: 20,
  checksig: 12,
  checkmultisig: 0,
  ripemd160: 2,
  twodrop: 8,
  codeseparator: 1,
  roll: 0,
  pick: 0,
};

function hit(overrides: Partial<PqsbHit> = {}): PqsbHit {
  return {
    isPqsb: true,
    confidence: "strong",
    kind: "segwit",
    scriptBytes: 2686,
    ops: OPS,
    witnessItems: 24,
    hasNonceOutput: true,
    evidence: [],
    ...overrides,
  };
}

function tx(txid: string, status: EsploraTx["status"]): EsploraTx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: [],
    vout: [],
    size: 1000,
    weight: 4000,
    fee: 1000,
    status,
  };
}

describe("run aggregation", () => {
  it("sums work from mempool and block parts", () => {
    expect(
      aggregateRunParts([
        { blocks: 0, txs: 8, hits: 1 },
        { blocks: 1, txs: 25, hits: 2 },
      ]),
    ).toEqual({ status: "ok", blocksScanned: 1, txsScanned: 33, hits: 3, error: null });
  });

  it("marks partial work and deduplicates errors", () => {
    const partial = aggregateRunParts([
      { blocks: 0, txs: 2, hits: 0, error: "mempool: HTTP 503" },
      { blocks: 1, txs: 25, hits: 1, error: null },
    ]);
    expect(partial.status).toBe("partial");
    expect(partial.error).toBe("mempool: HTTP 503");
    expect(partial.txsScanned).toBe(27);

    const failed = aggregateRunParts([
      { blocks: 0, txs: 0, hits: 0, error: "same" },
      { blocks: 0, txs: 0, hits: 0, error: "same" },
    ]);
    expect(failed.status).toBe("error");
    expect(failed.error).toBe("same");
  });
});

describe("cursor advancement and lag", () => {
  it("advances through pages and then to the next block", () => {
    expect(advanceScanCursor({ height: 100, start: 0 }, 60, 25)).toEqual({
      cursor: { height: 100, start: 25 },
      nextStart: 25,
      complete: false,
      scannedEnd: 25,
      error: null,
    });
    expect(advanceScanCursor({ height: 100, start: 50 }, 60, 10)).toEqual({
      cursor: { height: 101, start: 0 },
      nextStart: null,
      complete: true,
      scannedEnd: 60,
      error: null,
    });
    expect(advanceScanCursor({ height: 100, start: 0 }, 25, 25).complete).toBe(true);
    expect(advanceScanCursor({ height: 100, start: 10 }, 100, 0)).toEqual({
      cursor: { height: 100, start: 10 },
      nextStart: 10,
      complete: false,
      scannedEnd: 10,
      error: expect.stringContaining("empty transaction page"),
    });
    expect(advanceScanCursor({ height: 100, start: 0 }, 0, 0)).toMatchObject({
      complete: true,
      error: null,
    });
  });

  it("computes lag with a caught-up cursor and unknown values", () => {
    expect(cursorLag(100, { height: 99, start: 25 })).toBe(1);
    expect(cursorLag(100, { height: 100, start: 0 })).toBe(0);
    expect(cursorLag(100, { height: 101, start: 0 })).toBe(0);
    expect(cursorLag(null, { height: 99, start: 0 })).toBeNull();
    expect(cursorLag(100, null)).toBeNull();

    const state = buildScanState(
      "mainnet",
      { height: 99, start: 25 },
      { height: 100, hash: "aa" },
      null,
      { runs: 0, blocksScanned: 0, txsScanned: 0, hits: 0 },
    );
    expect(state.lag).toBe(1);
  });
});

describe("block progress", () => {
  const first = {
    height: 100,
    hash: "aa",
    txCount: 100,
    start: 0,
    scanned: 25,
    hits: 1,
    nextStart: 25,
    at: 10,
  };

  it("advances coverage without moving next start backwards", () => {
    const one = mergeBlockProgress(null, first);
    expect(one).toMatchObject({ scannedTx: 25, hits: 1, firstScanAt: 10, lastScanAt: 10, nextStart: 25 });

    const two = mergeBlockProgress(one, { ...first, start: 25, scanned: 25, hits: 2, nextStart: 50, at: 20 });
    expect(two).toMatchObject({ scannedTx: 50, hits: 3, firstScanAt: 10, lastScanAt: 20, nextStart: 50 });

    const replay = mergeBlockProgress(two, { ...first, start: 0, scanned: 25, hits: 1, nextStart: 25, at: 30 });
    expect(replay.scannedTx).toBe(50);
    expect(replay.nextStart).toBe(50);
    expect(replay.hits).toBe(4);
    expect(replay.lastScanAt).toBe(30);
  });

  it("marks completion and resets progress on a different block hash", () => {
    const one = mergeBlockProgress(null, first);
    const done = mergeBlockProgress(one, {
      ...first,
      start: 25,
      scanned: 75,
      hits: 0,
      nextStart: null,
      at: 20,
    });
    expect(done.scannedTx).toBe(100);
    expect(done.nextStart).toBeNull();

    const reorg = mergeBlockProgress(done, { ...first, hash: "bb", at: 30 });
    expect(reorg.hash).toBe("bb");
    expect(reorg.scannedTx).toBe(25);
    expect(reorg.hits).toBe(1);
    expect(reorg.firstScanAt).toBe(30);
  });

  it("never counts an unread prefix for disjoint on-demand pages", () => {
    expect(isContiguousOnDemandStart(null, "aa", 0)).toBe(true);
    expect(isContiguousOnDemandStart(null, "aa", 25)).toBe(false);
    expect(isContiguousOnDemandStart({ hash: "aa", nextStart: 25 }, "aa", 25)).toBe(true);
    expect(isContiguousOnDemandStart({ hash: "aa", nextStart: 25 }, "aa", 50)).toBe(false);
    expect(isContiguousOnDemandStart({ hash: "bb", nextStart: 25 }, "aa", 25)).toBe(false);

    const disjoint = mergeBlockProgress(null, {
      ...first,
      start: 50,
      scanned: 25,
      nextStart: 75,
    });
    expect(disjoint).toMatchObject({ scannedTx: 0, nextStart: 0 });

    const afterPrefix = mergeBlockProgress(
      mergeBlockProgress(null, first),
      { ...first, start: 75, scanned: 25, nextStart: null, at: 20 },
    );
    expect(afterPrefix).toMatchObject({ scannedTx: 25, nextStart: 25 });
  });

  it("keeps the last successful next start when a later attempt errors", () => {
    const one = mergeBlockProgress(null, first);
    const failed = mergeBlockProgress(one, {
      ...first,
      start: 25,
      scanned: 0,
      hits: 0,
      nextStart: null,
      error: "HTTP 502",
      at: 20,
    });
    expect(failed.error).toBe("HTTP 502");
    expect(failed.nextStart).toBe(25);
    expect(failed.scannedTx).toBe(25);
  });

  it("persists and reads per-block rows", async () => {
    await recordBlockScan(env, first);
    await recordBlockScan(env, { ...first, start: 25, scanned: 25, hits: 2, nextStart: 50, at: 20 });
    expect(await getScanBlock(env, 100)).toMatchObject({ scannedTx: 50, hits: 3, nextStart: 50 });
    expect((await listScanBlocks(env, { height: 100, limit: 10 })).map((b) => b.height)).toEqual([100]);
    expect(await listScanBlocks(env, { height: 999, limit: 10 })).toEqual([]);
    expect((await listScanBlocks(env, { limit: 1 })).length).toBe(1);
  });
});

describe("run telemetry", () => {
  it("records start, finish, duration and aggregate counts", async () => {
    const startedMs = 1_700_000_000_123;
    const runId = await startScanRun(env, "cron", startedMs);
    expect(runId).not.toBeNull();
    await finishScanRun(
      env,
      runId,
      { status: "ok", blocksScanned: 1, txsScanned: 33, hits: 2, error: null },
      startedMs + 1250,
      startedMs,
    );

    const run = await getLatestScanRun(env);
    expect(run).toMatchObject({
      id: runId,
      source: "cron",
      status: "ok",
      startedAt: Math.floor(startedMs / 1000),
      finishedAt: Math.floor((startedMs + 1250) / 1000),
      durationMs: 1250,
      blocksScanned: 1,
      txsScanned: 33,
      hits: 2,
      error: null,
    });
  });

  it("records errors and exposes filtered run lists", async () => {
    const failed = await startScanRun(env, "on-demand", 1_700_000_000_000);
    await finishScanRun(
      env,
      failed,
      { status: "error", blocksScanned: 0, txsScanned: 0, hits: 0, error: "HTTP 502: upstream down" },
      1_700_000_001_000,
      1_700_000_000_000,
    );
    const ok = await startScanRun(env, "cron", 1_700_000_002_000);
    await finishScanRun(
      env,
      ok,
      { status: "ok", blocksScanned: 1, txsScanned: 25, hits: 0, error: null },
      1_700_000_003_000,
      1_700_000_002_000,
    );

    const latest = await getLatestScanRun(env);
    expect(latest).toMatchObject({ source: "cron", status: "ok" });
    expect((await listScanRuns(env, { limit: 10, status: "error" })).map((r) => r.id)).toEqual([failed]);
    expect((await listScanRuns(env, { limit: 10, source: "on-demand" })).map((r) => r.id)).toEqual([failed]);
    expect((await listScanRuns(env, { limit: 1 })).length).toBe(1);
    expect(await getScanTotals(env)).toMatchObject({ runs: 2, txsScanned: 25 });
  });

  it("prunes old runs to the bounded retention", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await startScanRun(env, "cron", 1_700_000_000_000 + i * 1000);
      await finishScanRun(
        env,
        id,
        { status: "ok", blocksScanned: 0, txsScanned: i, hits: 0, error: null },
        1_700_000_000_500 + i * 1000,
        1_700_000_000_000 + i * 1000,
      );
    }
    expect((await listScanRuns(env, { limit: 100 })).length).toBe(5);
    expect(await pruneScanRuns(env, 2)).toBe(3);
    const remaining = await listScanRuns(env, { limit: 100 });
    expect(remaining.map((r) => r.txsScanned)).toEqual([4, 3]);
  });

  it("bounds error text and validates query helpers", () => {
    expect(scanErrorMessage(new Error("  line one\nline two  "))).toBe("line one line two");
    expect(scanErrorMessage(new Error("x".repeat(900))).length).toBe(500);
    expect(parseBoundedLimit(null, 20, 100)).toBe(20);
    expect(parseBoundedLimit("500", 20, 100)).toBe(100);
    expect(parseBoundedLimit("0", 20, 100)).toBeNull();
    expect(parseBoundedLimit("abc", 20, 100)).toBeNull();
    expect(parseScanHeight(null)).toBeUndefined();
    expect(parseScanHeight("978456")).toBe(978456);
    expect(parseScanHeight("-1")).toBeNull();
    expect(parseScanHeight("1.5")).toBeNull();
  });
});

describe("candidate confirmation updates", () => {
  const txid = "11".repeat(32);

  it("returns confirmation fields only for confirmed transactions", () => {
    expect(confirmedBlockFields(tx(txid, { confirmed: false }))).toBeNull();
    expect(
      confirmedBlockFields(tx(txid, { confirmed: true, block_height: 900_001, block_hash: "bb", block_time: 123 })),
    ).toEqual({ block_height: 900_001, block_hash: "bb", block_time: 123 });
  });

  it("fills block fields for a mempool candidate without touching paper/review/audit state", async () => {
    const mempoolTx = tx(txid, { confirmed: false });
    expect(await insertHit(env, mempoolTx, hit(), "cron-mempool")).toBe(true);

    await env.DB.prepare(
      `UPDATE pqsb_tx
       SET verified = 1, review_status = 'under_review', review_note = 'keep this', reviewer = 'alice', reviewed_at = 55
       WHERE txid = ?`,
    )
      .bind(txid)
      .run();

    const confirmed = tx(txid, {
      confirmed: true,
      block_height: 900_001,
      block_hash: "cc".repeat(32),
      block_time: 1_700_000_123,
    });
    expect(await insertHit(env, confirmed, hit({ hasNonceOutput: false }), "cron-block")).toBe(false);

    const row = await env.DB.prepare("SELECT * FROM pqsb_tx WHERE txid = ?").bind(txid).first<{
      block_height: number;
      block_hash: string;
      block_time: number;
      source: string;
      verified: number;
      has_nonce_output: number;
      review_status: string;
      review_note: string;
      reviewer: string;
      reviewed_at: number;
    }>();
    expect(row).toMatchObject({
      block_height: 900_001,
      block_hash: "cc".repeat(32),
      block_time: 1_700_000_123,
      source: "cron-mempool",
      verified: 1,
      has_nonce_output: 1,
      review_status: "under_review",
      review_note: "keep this",
      reviewer: "alice",
      reviewed_at: 55,
    });
  });

  it("does not rewrite an already confirmed paper row", async () => {
    const paper = tx(txid, { confirmed: true, block_height: 978_456 });
    expect(await insertHit(env, paper, hit(), "on-demand")).toBe(true);
    await env.DB.prepare("UPDATE pqsb_tx SET verified = 1, source = 'paper' WHERE txid = ?").bind(txid).run();

    const conflicting = tx(txid, { confirmed: true, block_height: 999_999, block_hash: "dd", block_time: 9 });
    expect(await insertHit(env, conflicting, hit(), "cron-block")).toBe(false);
    const row = await env.DB.prepare("SELECT block_height, source, verified FROM pqsb_tx WHERE txid = ?")
      .bind(txid)
      .first<{ block_height: number; source: string; verified: number }>();
    expect(row).toEqual({ block_height: 978_456, source: "paper", verified: 1 });
  });
});