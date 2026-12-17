import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { Env, EsploraBlock, EsploraTx } from "../worker/types";
import {
  getLatestScanRun,
  getScanBlock,
  MAX_CURSOR_LAG_BLOCKS,
  recordBlockScan,
  runOnDemandBlockScan,
  runScan,
} from "../worker/pqsbScanner";
import { getCursor, saveCursor } from "../worker/pqsb";

const upstreamMocks = vi.hoisted(() => ({
  esplora: vi.fn(),
}));

vi.mock("../worker/upstream", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../worker/upstream")>();
  return { ...actual, esplora: upstreamMocks.esplora };
});

const MIGRATIONS = [
  "0001_init.sql",
  "0002_seed_known.sql",
  "0003_ai_explain.sql",
  "0004_savant_scopes.sql",
  "0005_pqsb_review.sql",
  "0006_pqsb_scanner.sql",
];
const NOW = 1_700_000_000;
const HASH = "aa".repeat(32);
const BLOCK: EsploraBlock = {
  id: HASH,
  height: 100,
  version: 1,
  timestamp: NOW,
  tx_count: 60,
  size: 1000,
  weight: 4000,
  merkle_root: "bb".repeat(32),
  previousblockhash: "cc".repeat(32),
  mediantime: NOW - 600,
  nonce: 1,
  bits: 1,
  difficulty: 1,
};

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

function scanTx(txid: string): EsploraTx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: [],
    vout: [],
    size: 100,
    weight: 400,
    fee: 1,
    status: { confirmed: true, block_height: 100, block_hash: HASH },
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
    env.DB.prepare("DELETE FROM pqsb_scan_runs"),
    env.DB.prepare("DELETE FROM pqsb_scan_blocks"),
    env.DB.prepare("DELETE FROM scan_state"),
  ]);
  upstreamMocks.esplora.mockReset();
});

describe("scanner empty-page handling", () => {
  it("records an error and preserves the cursor instead of completing the block", async () => {
    await saveCursor(env, { height: 100, start: 0 });
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      if (path === "/mempool/recent") return json([]);
      if (path === "/blocks") return json([BLOCK]);
      if (path === "/block-height/100") return new Response(HASH);
      if (path === `/block/${HASH}`) return json(BLOCK);
      if (path === `/block/${HASH}/txs/0`) return json([]);
      return json({ error: path }, 500);
    });

    await runScan(env, () => NOW * 1000);
    expect(await getCursor(env)).toEqual({ height: 100, start: 0 });
    expect(await getScanBlock(env, 100)).toMatchObject({
      height: 100,
      txCount: 60,
      scannedTx: 0,
      nextStart: 0,
      error: expect.stringContaining("empty transaction page"),
    });
    expect(await getLatestScanRun(env)).toMatchObject({ status: "error" });
  });
});

describe("on-demand contiguous starts", () => {
  it("rejects an arbitrary start without changing recorded coverage", async () => {
    await recordBlockScan(env, {
      height: 100,
      hash: HASH,
      txCount: 60,
      start: 0,
      scanned: 25,
      hits: 0,
      nextStart: 25,
      at: NOW,
    });
    const calls: string[] = [];
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path === `/block/${HASH}`) return json(BLOCK);
      return json({ error: path }, 500);
    });

    await expect(runOnDemandBlockScan(env, HASH, 50, () => NOW * 1000)).rejects.toMatchObject({
      status: 400,
    });
    expect(calls).not.toContain(`/block/${HASH}/txs/50`);
    expect(await getScanBlock(env, 100)).toMatchObject({
      scannedTx: 25,
      nextStart: 25,
      error: null,
    });
  });
});

describe("cursor catch-up", () => {
  const OLD_HASH = "dd".repeat(32);
  const TIP_TXS = [scanTx("01".repeat(32)), scanTx("02".repeat(32))];

  it("fast-forwards a far-behind cursor to the tip and scans it", async () => {
    expect(MAX_CURSOR_LAG_BLOCKS).toBe(6);
    await saveCursor(env, { height: 90, start: 5 });
    const calls: string[] = [];
    const tipBlock = { ...BLOCK, height: 100, tx_count: TIP_TXS.length };
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path === "/mempool/recent") return json([]);
      if (path === "/blocks") return json([tipBlock]);
      if (path === "/block-height/100") return new Response(HASH);
      if (path === `/block/${HASH}`) return json(tipBlock);
      if (path === `/block/${HASH}/txs/0`) return json(TIP_TXS);
      return json({ error: path }, 500);
    });

    await runScan(env, () => NOW * 1000);

    expect(calls).toContain("/block-height/100");
    expect(calls).not.toContain("/block-height/90");
    expect(calls).toContain(`/block/${HASH}/txs/0`);
    expect(await getCursor(env)).toEqual({ height: 101, start: 0 });
    expect(await getScanBlock(env, 100)).toMatchObject({
      height: 100,
      hash: HASH,
      txCount: 2,
      scannedTx: 2,
      nextStart: null,
    });
    expect(await getLatestScanRun(env)).toMatchObject({
      status: "ok",
      blocksScanned: 1,
      txsScanned: 2,
    });
  });

  it("continues the stored page when the cursor is within the lag threshold", async () => {
    const oldBlock = { ...BLOCK, height: 94, tx_count: 100 };
    const page = Array.from({ length: 25 }, (_, i) => scanTx(String(i).padStart(64, "0")));
    await saveCursor(env, { height: 94, start: 25 });
    await recordBlockScan(env, {
      height: 94,
      hash: OLD_HASH,
      txCount: 100,
      start: 0,
      scanned: 25,
      hits: 0,
      nextStart: 25,
      at: NOW - 60,
    });
    const calls: string[] = [];
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path === "/mempool/recent") return json([]);
      if (path === "/blocks") return json([{ ...BLOCK, height: 100 }]);
      if (path === "/block-height/94") return new Response(OLD_HASH);
      if (path === `/block/${OLD_HASH}`) return json(oldBlock);
      if (path === `/block/${OLD_HASH}/txs/25`) return json(page);
      return json({ error: path }, 500);
    });

    await runScan(env, () => NOW * 1000);

    expect(calls).toContain("/block-height/94");
    expect(calls).toContain(`/block/${OLD_HASH}/txs/25`);
    expect(calls).not.toContain("/block-height/100");
    expect(await getCursor(env)).toEqual({ height: 94, start: 50 });
    expect(await getScanBlock(env, 94)).toMatchObject({
      hash: OLD_HASH,
      txCount: 100,
      scannedTx: 50,
      nextStart: 50,
    });
  });

  it("waits without scanning when the cursor is beyond the tip", async () => {
    await saveCursor(env, { height: 101, start: 0 });
    const calls: string[] = [];
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path === "/mempool/recent") return json([]);
      if (path === "/blocks") return json([{ ...BLOCK, height: 100 }]);
      return json({ error: path }, 500);
    });

    await runScan(env, () => NOW * 1000);

    expect(calls).toEqual(["/mempool/recent", "/blocks"]);
    expect(await getCursor(env)).toEqual({ height: 101, start: 0 });
    expect(await getScanBlock(env, 100)).toBeNull();
    expect(await getLatestScanRun(env)).toMatchObject({
      status: "ok",
      blocksScanned: 0,
      txsScanned: 0,
    });
  });
});
