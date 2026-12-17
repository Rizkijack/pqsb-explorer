import type {
  Env,
  EsploraBlock,
  EsploraTx,
  PqsbScanBlock,
  PqsbScanCursor,
  PqsbScanRun,
  PqsbScanRunStatus,
  PqsbScanSource,
  PqsbScanState,
  PqsbScanTotals,
} from "./types";
import { detectPqsb, getCursor, insertHit, saveCursor } from "./pqsb";
import type { PqsbHit } from "./pqsb";
import { esplora, HttpError, upstreamJson, upstreamText } from "./upstream";

/** Bounded D1 telemetry: old runs are pruned after each finished run. */
export const SCAN_RUN_RETENTION = 200;
export const DEFAULT_SCAN_RUN_LIMIT = 20;
export const MAX_SCAN_RUN_LIMIT = 100;
export const DEFAULT_SCAN_BLOCK_LIMIT = 50;
export const MAX_SCAN_BLOCK_LIMIT = 200;
/**
 * Maximum number of blocks the cron cursor may lag behind the tip before it is
 * fast-forwarded to the tip. Cron scans one 25-transaction page per 10 minutes,
 * so a cursor farther behind than a handful of blocks cannot catch up while new
 * blocks keep arriving. Catch-up intentionally prioritizes recent blocks;
 * historical blocks remain available through on-demand scans.
 */
export const MAX_CURSOR_LAG_BLOCKS = 6;
const MAX_ERROR_CHARS = 500;

interface ScanRunRow {
  id: number;
  source: PqsbScanSource;
  status: PqsbScanRunStatus;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  blocks_scanned: number;
  txs_scanned: number;
  hits: number;
  error: string | null;
}

interface ScanBlockRow {
  height: number;
  hash: string | null;
  tx_count: number;
  scanned_tx: number;
  hits: number;
  first_scan_at: number;
  last_scan_at: number;
  error: string | null;
  next_start: number | null;
}

export interface ScanRunPart {
  blocks: number;
  txs: number;
  hits: number;
  error?: string | null;
}

export interface ScanRunResult {
  status: Exclude<PqsbScanRunStatus, "running">;
  blocksScanned: number;
  txsScanned: number;
  hits: number;
  error: string | null;
}

export interface BlockScanObservation {
  height: number;
  hash: string | null;
  txCount: number;
  start: number;
  scanned: number;
  hits: number;
  nextStart: number | null;
  error?: string | null;
  /** Unix seconds. */
  at: number;
}

export interface OnDemandScanOutcome {
  block: string;
  height: number;
  txCount: number;
  start: number;
  scanned: number;
  nextStart: number | null;
  hits: ({ txid: string; inserted: boolean } & PqsbHit)[];
  runId: number | null;
  progress: PqsbScanBlock;
}

/**
 * On-demand scans may start at 0 (a safe replay) or exactly at the stored
 * contiguous next_start for this block. Any other start would create a gap
 * that must never be counted as coverage.
 */
export function isContiguousOnDemandStart(
  progress: Pick<PqsbScanBlock, "hash" | "nextStart"> | null,
  hash: string,
  start: number,
): boolean {
  if (start === 0) return true;
  if (!progress || progress.hash === null || progress.hash !== hash) return false;
  return progress.nextStart !== null && progress.nextStart === start;
}

/** Turn thrown values into bounded, single-line telemetry text. */
export function scanErrorMessage(err: unknown, maxChars = MAX_ERROR_CHARS): string {
  const raw = err instanceof Error ? err.message : String(err);
  const prefix = err instanceof HttpError ? `HTTP ${err.status}: ` : "";
  const clean = `${prefix}${raw}`.replace(/\s+/g, " ").trim();
  return (clean || "Unknown scanner error").slice(0, maxChars);
}

/**
 * Cursor lag in whole blocks. Once the cursor has advanced past the tip (the
 * normal caught-up state) the lag is zero; a null cursor/tip is unknown.
 */
export function cursorLag(tipHeight: number | null | undefined, cursor: PqsbScanCursor | null): number | null {
  if (tipHeight === null || tipHeight === undefined || !Number.isFinite(tipHeight) || !cursor) return null;
  return Math.max(0, Math.floor(tipHeight) - cursor.height);
}

/**
 * Advance a block cursor after scanning one Esplora page.
 *
 * A block is complete only when the returned page reaches txCount. An empty
 * page before the expected end is an upstream error, not end-of-block: keep the
 * cursor at the same start so the next cron invocation retries it.
 */
export function advanceScanCursor(
  cursor: PqsbScanCursor,
  blockTxCount: number,
  pageLength: number,
): {
  cursor: PqsbScanCursor;
  nextStart: number | null;
  complete: boolean;
  scannedEnd: number;
  error: string | null;
} {
  const start = Math.max(0, Math.floor(cursor.start));
  const length = Math.max(0, Math.floor(pageLength));
  const txCount = Math.max(0, Math.floor(blockTxCount));
  const scannedEnd = start + length;
  const emptyBeforeEnd = length === 0 && start < txCount;
  const complete = !emptyBeforeEnd && scannedEnd >= txCount;
  const error = emptyBeforeEnd
    ? `Esplora returned an empty transaction page at start ${start} before block tx_count ${txCount}`
    : null;
  return {
    cursor: complete ? { height: cursor.height + 1, start: 0 } : { height: cursor.height, start: scannedEnd },
    nextStart: complete ? null : scannedEnd,
    complete,
    scannedEnd,
    error,
  };
}

/**
 * Merge one scan attempt into a block's progress. Re-scanning pages never
 * decreases coverage; a different block hash starts fresh progress because it
 * is a different chain view.
 */
export function mergeBlockProgress(
  existing: PqsbScanBlock | null,
  observation: BlockScanObservation,
): PqsbScanBlock {
  const txCount = Math.max(0, Math.floor(observation.txCount));
  const start = Math.max(0, Math.floor(observation.start));
  const scanned = Math.max(0, Math.floor(observation.scanned));
  const reached = txCount > 0 ? Math.min(txCount, start + scanned) : start + scanned;
  const hits = Math.max(0, Math.floor(observation.hits));
  const error = observation.error ?? null;

  if (!existing || (observation.hash !== null && existing.hash !== null && observation.hash !== existing.hash)) {
    // A non-zero start without prior contiguous coverage is a disjoint page.
    // Keep its hits but never count the unread prefix as scanned.
    const contiguous = start === 0;
    return {
      height: observation.height,
      hash: observation.hash,
      txCount,
      scannedTx: contiguous ? reached : 0,
      hits,
      firstScanAt: observation.at,
      lastScanAt: observation.at,
      error,
      nextStart: contiguous ? observation.nextStart : 0,
    };
  }

  const mergedTxCount = txCount > 0 ? txCount : existing.txCount;
  const contiguous = start <= existing.scannedTx;
  const scannedTx = !contiguous
    ? existing.scannedTx
    : mergedTxCount > 0
      ? Math.min(mergedTxCount, Math.max(existing.scannedTx, reached))
      : Math.max(existing.scannedTx, reached);
  let nextStart: number | null;
  if (error || !contiguous) nextStart = existing.nextStart;
  else if (existing.nextStart === null) nextStart = null;
  else if (mergedTxCount > 0 && scannedTx >= mergedTxCount) nextStart = null;
  else if (observation.nextStart === null) nextStart = existing.nextStart;
  else nextStart = Math.max(existing.nextStart, observation.nextStart);
  return {
    height: existing.height,
    hash: observation.hash ?? existing.hash,
    txCount: mergedTxCount,
    scannedTx,
    hits: existing.hits + hits,
    firstScanAt: Math.min(existing.firstScanAt, observation.at),
    lastScanAt: Math.max(existing.lastScanAt, observation.at),
    error,
    nextStart,
  };
}

/** Aggregate cron/on-demand work into one run row (and its final status). */
export function aggregateRunParts(parts: ScanRunPart[]): ScanRunResult {
  const totals = parts.reduce(
    (acc, part) => ({
      blocksScanned: acc.blocksScanned + Math.max(0, Math.floor(part.blocks)),
      txsScanned: acc.txsScanned + Math.max(0, Math.floor(part.txs)),
      hits: acc.hits + Math.max(0, Math.floor(part.hits)),
    }),
    { blocksScanned: 0, txsScanned: 0, hits: 0 },
  );
  const errors = [...new Set(parts.map((part) => part.error).filter((e): e is string => Boolean(e)))];
  const error = errors.length ? errors.join("; ").slice(0, MAX_ERROR_CHARS) : null;
  const didWork = totals.blocksScanned > 0 || totals.txsScanned > 0;
  return {
    status: error ? (didWork ? "partial" : "error") : "ok",
    ...totals,
    error,
  };
}

/** Parse a positive integer query param, capping above-max values. */
export function parseBoundedLimit(
  raw: string | null | undefined,
  fallback: number,
  max: number,
): number | null {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return Math.min(value, max);
}

/** Parse `?height=`. Undefined means absent; null means invalid. */
export function parseScanHeight(raw: string | null | undefined): number | null | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  if (!/^\d{1,10}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null;
  return value;
}

export function parseEnumParam<T extends string>(
  raw: string | null | undefined,
  allowed: readonly T[],
): T | null | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : null;
}

function runFromRow(row: ScanRunRow): PqsbScanRun {
  return {
    id: row.id,
    source: row.source,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    blocksScanned: row.blocks_scanned,
    txsScanned: row.txs_scanned,
    hits: row.hits,
    error: row.error,
  };
}

function blockFromRow(row: ScanBlockRow): PqsbScanBlock {
  return {
    height: row.height,
    hash: row.hash,
    txCount: row.tx_count,
    scannedTx: row.scanned_tx,
    hits: row.hits,
    firstScanAt: row.first_scan_at,
    lastScanAt: row.last_scan_at,
    error: row.error,
    nextStart: row.next_start,
  };
}

/** Start a run; telemetry failures are non-fatal to the actual scan. */
export async function startScanRun(
  env: Env,
  source: PqsbScanSource,
  nowMs: number = Date.now(),
): Promise<number | null> {
  try {
    const res = await env.DB.prepare(
      `INSERT INTO pqsb_scan_runs (source, status, started_at)
       VALUES (?, 'running', ?)`,
    )
      .bind(source, Math.floor(nowMs / 1000))
      .run();
    const id = Number(res.meta?.last_row_id ?? 0);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/** Finish a run and prune old telemetry. Never throws into the scan path. */
export async function finishScanRun(
  env: Env,
  runId: number | null,
  result: ScanRunResult,
  nowMs: number = Date.now(),
  startedMs?: number,
): Promise<void> {
  if (runId !== null) {
    try {
      const finishedAt = Math.floor(nowMs / 1000);
      const started = await env.DB.prepare(`SELECT started_at FROM pqsb_scan_runs WHERE id = ?`)
        .bind(runId)
        .first<{ started_at: number }>();
      const startedAt = started?.started_at ?? finishedAt;
      const durationMs =
        startedMs !== undefined ? Math.max(0, nowMs - startedMs) : Math.max(0, nowMs - startedAt * 1000);
      await env.DB.prepare(
        `UPDATE pqsb_scan_runs
         SET status = ?, finished_at = ?, duration_ms = ?, blocks_scanned = ?,
             txs_scanned = ?, hits = ?, error = ?
         WHERE id = ?`,
      )
        .bind(
          result.status,
          finishedAt,
          durationMs,
          Math.max(0, result.blocksScanned),
          Math.max(0, result.txsScanned),
          Math.max(0, result.hits),
          result.error,
          runId,
        )
        .run();
    } catch {
      // Telemetry is best effort; scanning must keep its original behavior.
    }
  }
  try {
    await pruneScanRuns(env, SCAN_RUN_RETENTION);
  } catch {
    // Ignore retention failures.
  }
}

/** Delete all but the newest `keep` runs. Returns the number of deleted rows. */
export async function pruneScanRuns(env: Env, keep = SCAN_RUN_RETENTION): Promise<number> {
  const boundedKeep = Math.max(0, Math.floor(keep));
  const res = await env.DB.prepare(
    `DELETE FROM pqsb_scan_runs
     WHERE id NOT IN (
       SELECT id FROM pqsb_scan_runs ORDER BY id DESC LIMIT ?
     )`,
  )
    .bind(boundedKeep)
    .run();
  return res.meta?.changes ?? 0;
}

/** Persist merged block progress. Returns the merged view even if D1 fails. */
export async function recordBlockScan(env: Env, observation: BlockScanObservation): Promise<PqsbScanBlock> {
  const existing = await getScanBlock(env, observation.height).catch(() => null);
  const merged = mergeBlockProgress(existing, observation);
  try {
    await env.DB.prepare(
      `INSERT INTO pqsb_scan_blocks
         (height, hash, tx_count, scanned_tx, hits, first_scan_at, last_scan_at, error, next_start)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(height) DO UPDATE SET
         hash = excluded.hash,
         tx_count = excluded.tx_count,
         scanned_tx = excluded.scanned_tx,
         hits = excluded.hits,
         first_scan_at = excluded.first_scan_at,
         last_scan_at = excluded.last_scan_at,
         error = excluded.error,
         next_start = excluded.next_start`,
    )
      .bind(
        merged.height,
        merged.hash,
        merged.txCount,
        merged.scannedTx,
        merged.hits,
        merged.firstScanAt,
        merged.lastScanAt,
        merged.error,
        merged.nextStart,
      )
      .run();
  } catch {
    // Best-effort telemetry.
  }
  return merged;
}

export async function getScanBlock(env: Env, height: number): Promise<PqsbScanBlock | null> {
  const row = await env.DB.prepare(
    `SELECT height, hash, tx_count, scanned_tx, hits, first_scan_at, last_scan_at, error, next_start
     FROM pqsb_scan_blocks WHERE height = ?`,
  )
    .bind(height)
    .first<ScanBlockRow>();
  return row ? blockFromRow(row) : null;
}

export async function listScanBlocks(
  env: Env,
  opts: { height?: number; limit: number },
): Promise<PqsbScanBlock[]> {
  if (opts.height !== undefined) {
    const row = await getScanBlock(env, opts.height);
    return row ? [row] : [];
  }
  const res = await env.DB.prepare(
    `SELECT height, hash, tx_count, scanned_tx, hits, first_scan_at, last_scan_at, error, next_start
     FROM pqsb_scan_blocks
     ORDER BY last_scan_at DESC, height DESC
     LIMIT ?`,
  )
    .bind(opts.limit)
    .all<ScanBlockRow>();
  return (res.results ?? []).map(blockFromRow);
}

export async function getLatestScanRun(env: Env): Promise<PqsbScanRun | null> {
  const row = await env.DB.prepare(
    `SELECT id, source, status, started_at, finished_at, duration_ms,
            blocks_scanned, txs_scanned, hits, error
     FROM pqsb_scan_runs ORDER BY id DESC LIMIT 1`,
  ).first<ScanRunRow>();
  return row ? runFromRow(row) : null;
}

export async function listScanRuns(
  env: Env,
  opts: {
    limit: number;
    source?: PqsbScanSource;
    status?: PqsbScanRunStatus;
  },
): Promise<PqsbScanRun[]> {
  const where: string[] = [];
  const binds: unknown[] = [];
  if (opts.source) {
    where.push("source = ?");
    binds.push(opts.source);
  }
  if (opts.status) {
    where.push("status = ?");
    binds.push(opts.status);
  }
  binds.push(opts.limit);
  const res = await env.DB.prepare(
    `SELECT id, source, status, started_at, finished_at, duration_ms,
            blocks_scanned, txs_scanned, hits, error
     FROM pqsb_scan_runs
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY id DESC
     LIMIT ?`,
  )
    .bind(...binds)
    .all<ScanRunRow>();
  return (res.results ?? []).map(runFromRow);
}

export async function getScanTotals(env: Env): Promise<PqsbScanTotals> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS runs,
            COALESCE(SUM(blocks_scanned), 0) AS blocks_scanned,
            COALESCE(SUM(txs_scanned), 0) AS txs_scanned,
            COALESCE(SUM(hits), 0) AS hits
     FROM pqsb_scan_runs`,
  ).first<{ runs: number; blocks_scanned: number; txs_scanned: number; hits: number }>();
  return {
    runs: row?.runs ?? 0,
    blocksScanned: row?.blocks_scanned ?? 0,
    txsScanned: row?.txs_scanned ?? 0,
    hits: row?.hits ?? 0,
  };
}

export function buildScanState(
  network: string,
  cursor: PqsbScanCursor | null,
  tip: { height: number; hash: string | null } | null,
  lastRun: PqsbScanRun | null,
  totals: PqsbScanTotals,
): PqsbScanState {
  return {
    network,
    cursor,
    tip,
    lag: cursorLag(tip?.height, cursor),
    lastRun,
    totals,
  };
}

/** On-demand scan of one page, with the same response fields as before plus telemetry. */
export async function runOnDemandBlockScan(
  env: Env,
  hash: string,
  start: number,
  now: () => number = Date.now,
): Promise<OnDemandScanOutcome> {
  const startedMs = now();
  const runId = await startScanRun(env, "on-demand", startedMs);
  const hits: ({ txid: string; inserted: boolean } & PqsbHit)[] = [];
  let height: number | null = null;
  let txCount = 0;
  let scanned = 0;
  let pageFetched = false;
  let invalidStart = false;

  try {
    const info = await upstreamJson<EsploraBlock>(await esplora(`/block/${hash}`, 60, "mainnet"));
    height = info.height;
    txCount = info.tx_count;
    const stored = await getScanBlock(env, height).catch(() => null);
    if (start > txCount || !isContiguousOnDemandStart(stored, hash, start)) {
      invalidStart = true;
      throw new HttpError(
        400,
        `start must be 0 or the stored contiguous nextStart (${stored?.nextStart ?? 0}) for this block`,
      );
    }
    const txs = await upstreamJson<EsploraTx[]>(await esplora(`/block/${hash}/txs/${start}`, 300, "mainnet"));
    pageFetched = true;
    if (txs.length === 0 && start < txCount) {
      throw new HttpError(
        502,
        `Esplora returned an empty transaction page at start ${start} before block tx_count ${txCount}`,
      );
    }
    for (const tx of txs) {
      const hit = detectPqsb(tx);
      scanned += 1;
      if (hit.isPqsb) {
        const inserted = await insertHit(env, tx, hit, "on-demand");
        hits.push({ txid: tx.txid, inserted, ...hit });
      }
    }
    const nextStart = start + txs.length < txCount ? start + txs.length : null;
    const at = Math.floor(now() / 1000);
    const progress = await recordBlockScan(env, {
      height,
      hash: info.id || hash,
      txCount,
      start,
      scanned: txs.length,
      hits: hits.length,
      nextStart,
      at,
    });
    await finishScanRun(
      env,
      runId,
      { status: "ok", blocksScanned: 1, txsScanned: scanned, hits: hits.length, error: null },
      now(),
      startedMs,
    );
    return {
      block: hash,
      height,
      txCount,
      start,
      scanned: txs.length,
      nextStart,
      hits,
      runId,
      progress,
    };
  } catch (err) {
    const error = scanErrorMessage(err);
    const at = Math.floor(now() / 1000);
    if (invalidStart) {
      await finishScanRun(
        env,
        runId,
        { status: "error", blocksScanned: 0, txsScanned: 0, hits: 0, error },
        now(),
        startedMs,
      );
      throw err;
    }
    if (height !== null) {
      const partialNextStart =
        pageFetched && txCount > 0 ? (start + scanned < txCount ? start + scanned : null) : start;
      await recordBlockScan(env, {
        height,
        hash,
        txCount,
        start,
        scanned: pageFetched ? scanned : 0,
        hits: hits.length,
        nextStart: partialNextStart,
        error,
        at,
      });
    }
    await finishScanRun(
      env,
      runId,
      {
        status: "error",
        blocksScanned: pageFetched ? 1 : 0,
        txsScanned: scanned,
        hits: hits.length,
        error,
      },
      now(),
      startedMs,
    );
    throw err;
  }
}

/**
 * Cron scan, budgeted for the Workers free tier (<50 subrequests):
 *  - 8 recent mempool transactions,
 *  - one 25-tx page of the next block from the stored cursor, restarting at the
 *    tip when that cursor is more than MAX_CURSOR_LAG_BLOCKS behind.
 *
 * Telemetry uses D1 only; no upstream calls are added. Errors stay best-effort
 * and are now recorded on the run and per-block rows.
 */
export async function runScan(env: Env, now: () => number = Date.now): Promise<void> {
  const startedMs = now();
  const runId = await startScanRun(env, "cron", startedMs);

  let mempoolTxs = 0;
  let mempoolHits = 0;
  let mempoolError: string | null = null;
  try {
    const recent = await upstreamJson<{ txid: string }[]>(await esplora("/mempool/recent", 0));
    for (const item of recent.slice(0, 8)) {
      const tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${item.txid}`, 0));
      const hit = detectPqsb(tx);
      mempoolTxs += 1;
      if (hit.isPqsb) {
        await insertHit(env, tx, hit, "cron-mempool");
        mempoolHits += 1;
      }
    }
  } catch (err) {
    mempoolError = scanErrorMessage(err);
  }

  let blockTxs = 0;
  let blockHits = 0;
  let blockScanned = false;
  let blockError: string | null = null;
  let blockObservation: BlockScanObservation | null = null;
  let blockHeight: number | null = null;
  let blockHash: string | null = null;
  let blockStart = 0;
  let blockTxCount = 0;

  try {
    const tip = (await upstreamJson<EsploraBlock[]>(await esplora("/blocks", 60)))[0];
    let cursor = await getCursor(env);
    // A cursor far behind the tip cannot catch up one page per cron run. Reset
    // it so recent blocks are prioritized; historical blocks stay available
    // through on-demand scans. A cursor within the threshold keeps its page,
    // and one beyond the tip is left untouched so the wait below still applies.
    if (!cursor || tip.height - cursor.height > MAX_CURSOR_LAG_BLOCKS) {
      cursor = { height: tip.height, start: 0 };
    }

    // A cursor beyond the tip is the normal caught-up state; wait for the next
    // block instead of re-scanning the same tip page every cron invocation.
    if (cursor.height <= tip.height) {
      const height = cursor.height;
      blockHeight = height;
      blockStart = cursor.start;
      const hash = await upstreamText(await esplora(`/block-height/${height}`, 3600));
      blockHash = hash;
      const info = await upstreamJson<EsploraBlock>(await esplora(`/block/${hash}`, 60));
      blockTxCount = info.tx_count;
      const txs = await upstreamJson<EsploraTx[]>(await esplora(`/block/${hash}/txs/${cursor.start}`, 300));
      blockScanned = txs.length > 0 || info.tx_count === 0;
      for (const tx of txs) {
        const hit = detectPqsb(tx);
        blockTxs += 1;
        if (hit.isPqsb) {
          await insertHit(env, tx, hit, "cron-block");
          blockHits += 1;
        }
      }
      const advance = advanceScanCursor(cursor, info.tx_count, txs.length);
      blockObservation = {
        height,
        hash,
        txCount: info.tx_count,
        start: cursor.start,
        scanned: txs.length,
        hits: blockHits,
        nextStart: advance.nextStart,
        error: advance.error,
        at: Math.floor(now() / 1000),
      };
      if (advance.error) {
        blockError = advance.error;
      } else {
        await saveCursor(env, advance.cursor);
      }
    }
  } catch (err) {
    blockError = scanErrorMessage(err);
    if (!blockObservation && blockHeight !== null) {
      const partialNextStart =
        blockTxCount > 0 ? (blockStart + blockTxs < blockTxCount ? blockStart + blockTxs : null) : blockStart;
      blockObservation = {
        height: blockHeight,
        hash: blockHash,
        txCount: blockTxCount,
        start: blockStart,
        scanned: blockTxs,
        hits: blockHits,
        nextStart: partialNextStart,
        at: Math.floor(now() / 1000),
      };
    }
  }

  if (blockObservation) {
    if (blockError) blockObservation = { ...blockObservation, error: blockError };
    await recordBlockScan(env, blockObservation);
  }

  const aggregate = aggregateRunParts([
    { blocks: 0, txs: mempoolTxs, hits: mempoolHits, error: mempoolError },
    { blocks: blockScanned ? 1 : 0, txs: blockTxs, hits: blockHits, error: blockError },
  ]);
  await finishScanRun(env, runId, aggregate, now(), startedMs);
}
