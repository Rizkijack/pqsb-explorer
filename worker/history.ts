import type { Env, EsploraTx } from "./types";
import {
  consumeFixedWindowQuota,
  normalizeClientKey,
  pruneRateLimitWindows,
} from "./quota";
import {
  HttpError,
  esplora,
  stats,
  upstreamJson,
  type Network,
} from "./upstream";

/** Public, network-scoped mempool/lifecycle data only. Timestamps are unix seconds. */
export type TxLifecycleState =
  | "mempool"
  | "confirmed"
  | "dropped_candidate"
  | "replaced"
  | "unknown";

export type MempoolHistoryRange = "1h" | "6h" | "24h" | "7d" | "30d";

export interface MempoolHistoryOptions {
  range?: unknown;
  limit?: unknown;
  /** Unix seconds or Date.now() milliseconds. */
  now?: number;
}

export interface RecommendedFees {
  fastestFee?: number;
  halfHourFee?: number;
  hourFee?: number;
  economyFee?: number;
  minimumFee?: number;
}

export interface MempoolSnapshot {
  network: Network;
  ts: number;
  count: number;
  vsize: number;
  totalFee: number;
  feeHistogram: [number, number][];
  fees: RecommendedFees;
}

export interface TxInputOutpoint {
  txid: string;
  vout: number;
}

export interface TxLifecycle {
  network: Network;
  txid: string;
  inputOutpoints: TxInputOutpoint[];
  state: TxLifecycleState;
  firstSeen: number;
  lastSeen: number;
  confirmedHeight: number | null;
  replacementTxid: string | null;
  lastError: string | null;
  updatedAt: number;
  /** Failed/missing poll attempts since the last real observation. */
  pollAttempts: number;
  /** Rotation cursor; deliberately separate from retention timestamps. */
  lastPolledAt: number | null;
  /** Latest bounded replacement-search source evidence. */
  replacementEvidence: ReplacementEvidence;
}

export interface ReplacementSourceEvidence {
  /** A request for this source's candidate list was started. */
  attempted: boolean;
  /** The source and all of its candidate details were fully searched. */
  completed: boolean;
  /** The candidate list exceeded the per-source bound. */
  truncated: boolean;
  /** The source was intentionally skipped (usually by the request budget). */
  skipped: boolean;
}

export interface ReplacementEvidence {
  mempool: ReplacementSourceEvidence;
  block: ReplacementSourceEvidence;
  budgetExhausted: boolean;
  candidateCount: number;
  candidatesAttempted: number;
  complete: boolean;
}

export interface TxLifecycleEvent {
  id: number;
  network: Network;
  txid: string;
  ts: number;
  state: TxLifecycleState;
  detail: Record<string, unknown>;
}

export interface TxLifecycleView extends TxLifecycle {
  events: TxLifecycleEvent[];
}

export interface ReplacementCandidate {
  txid: string;
  vin?: readonly {
    txid?: string;
    vout?: number;
    is_coinbase?: boolean;
  }[];
  /** Convenience form for callers that already extracted outpoints. */
  inputs?: readonly TxInputOutpoint[];
}

export interface ReplacementMatch {
  txid: string;
  matchedInputs: TxInputOutpoint[];
}

export interface ProcessOptions {
  /** Maximum logical upstream calls across the whole run. */
  requests?: number;
  /** Unix seconds, injectable for deterministic tests. */
  now?: number;
  /** Optionally rotate only one network's tracked set. */
  network?: Network;
}

export interface ProcessResult {
  checked: number;
  requests: number;
  stateChanges: number;
  skipped: number;
  errors: number;
}

export interface TrackTransactionForClientResult {
  ok: boolean;
  status: number;
  error?: string;
  retryAfter?: number;
  lifecycle?: TxLifecycle;
  clientKey?: string;
}

export interface PruneResult {
  snapshots: number;
  events: number;
  lifecycles: number;
}

export const HISTORY_RANGES: Record<MempoolHistoryRange, number> = {
  "1h": 60 * 60,
  "6h": 6 * 60 * 60,
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
};

export const HISTORY_LIMITS = {
  defaultPoints: 720,
  maxPoints: 2_000,
  defaultEvents: 500,
  maxEvents: 1_000,
  maxTrackedPerRun: 25,
  maxRequestsPerRun: 25,
  maxReplacementRequestsPerTx: 10,
  maxCandidateTxidsPerSource: 500,
  /** Failed/missing polls before a junk lifecycle row stops rotating. */
  maxPollAttempts: 24,
  /** Unknown/dropped rows stop rotating when last_seen is older than this. */
  unseenPollTtlSeconds: 7 * 24 * 60 * 60,
  snapshotRetentionSeconds: 30 * 24 * 60 * 60,
  lifecycleRetentionSeconds: 90 * 24 * 60 * 60,
  /** Unknown/dropped junk is aged by last_seen and kept for a shorter window. */
  junkLifecycleRetentionSeconds: 7 * 24 * 60 * 60,
  eventRetentionSeconds: 90 * 24 * 60 * 60,
  maxLifecycleRows: 5_000,
  maxLifecycleEvents: 20_000,
  maxTrackedPerClient: 100,
  trackingQuotaPerClient: 30,
  trackingQuotaWindowSeconds: 60 * 60,
} as const;

const NETWORKS: readonly Network[] = ["mainnet", "testnet", "testnet4", "signet"];
const FEE_KEYS = [
  "fastestFee",
  "halfHourFee",
  "hourFee",
  "economyFee",
  "minimumFee",
] as const;
/** Avoid a D1 delete/count pass on every public tracking write in one isolate. */
const QUOTA_PRUNE_INTERVAL_SECONDS = 5 * 60;
let lastQuotaPruneAt = 0;

type DbEnv = Pick<Env, "DB">;

export interface MempoolInfo {
  count?: unknown;
  vsize?: unknown;
  total_fee?: unknown;
  fee_histogram?: unknown;
}

interface LifecycleDbRow {
  network: string;
  txid: string;
  input_outpoints: string;
  state: string;
  first_seen: number;
  last_seen: number;
  confirmed_height: number | null;
  replacement_txid: string | null;
  last_error: string | null;
  updated_at: number;
  poll_attempts: number | null;
  last_polled_at: number | null;
  client_key: string | null;
  replacement_evidence: string | null;
}

interface LifecycleEventDbRow {
  id: number;
  network: string;
  txid: string;
  ts: number;
  state: string;
  detail: string;
}

export interface RequestBudget {
  remaining: number;
  used: number;
}

export type LifecycleObservation =
  | { kind: "mempool"; at: number }
  | { kind: "confirmed"; at: number; height: number | null }
  | {
      kind: "missing";
      at: number;
      hasInputs: boolean;
      /** True only when a bounded candidate search completed without truncation. */
      candidateSearchComplete: boolean;
      replacementTxid: string | null;
    }
  | { kind: "error"; at: number };

function validNetwork(network: string): network is Network {
  return (NETWORKS as readonly string[]).includes(network);
}

function assertNetwork(network: string): Network {
  if (!validNetwork(network)) throw new TypeError(`unsupported network: ${network}`);
  return network;
}

/** Accept either unix seconds (tests/integrations) or Date.now() milliseconds. */
function nowSeconds(now = Date.now()): number {
  if (!Number.isFinite(now)) return 0;
  const value = Math.max(0, Math.floor(now));
  return value > 100_000_000_000 ? Math.floor(value / 1000) : value;
}

function boundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function nonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function nonNegativeNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function validTxid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F]{64}$/.test(value);
}

function assertTxid(txid: string): string {
  if (!validTxid(txid)) throw new TypeError("txid must be 64 hex characters");
  return txid.toLowerCase();
}

export function normalizeHistoryRange(value: unknown): MempoolHistoryRange {
  return typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(HISTORY_RANGES, value)
    ? (value as MempoolHistoryRange)
    : "24h";
}

export function normalizeHistoryLimit(value: unknown): number {
  return boundedInteger(
    value,
    HISTORY_LIMITS.defaultPoints,
    1,
    HISTORY_LIMITS.maxPoints,
  );
}

export function normalizeEventLimit(value: unknown): number {
  return boundedInteger(
    value,
    HISTORY_LIMITS.defaultEvents,
    1,
    HISTORY_LIMITS.maxEvents,
  );
}

function normalizeFees(raw: unknown): RecommendedFees {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const fees: RecommendedFees = {};
  for (const key of FEE_KEYS) {
    const value = nonNegativeNumber(source[key]);
    if (value !== null) fees[key] = value;
  }
  return fees;
}

function normalizeFeeHistogram(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const buckets: [number, number][] = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const rate = nonNegativeNumber(entry[0]);
    const vsize = nonNegativeNumber(entry[1]);
    if (rate !== null && vsize !== null) buckets.push([rate, vsize]);
  }
  return buckets;
}

/** Build the deterministic aggregate stored for a snapshot (no I/O). */
export function buildMempoolSnapshot(
  network: Network,
  mempool: MempoolInfo | null | undefined,
  recommendedFees: unknown,
  now = Date.now(),
): MempoolSnapshot {
  const net = assertNetwork(network);
  const source = mempool ?? {};
  return {
    network: net,
    ts: nowSeconds(now),
    count: nonNegativeInt(source.count),
    vsize: nonNegativeInt(source.vsize),
    totalFee: nonNegativeInt(source.total_fee),
    feeHistogram: normalizeFeeHistogram(source.fee_histogram),
    fees: normalizeFees(recommendedFees),
  };
}

/**
 * Fetch the mempool aggregate and recommended fees, then upsert one row for
 * this network/second. A duplicate cron tick in the same second is deduped by
 * the (network, ts) primary key.
 */
export async function recordMempoolSnapshot(
  env: DbEnv,
  network: Network,
  now = Date.now(),
): Promise<MempoolSnapshot> {
  const net = assertNetwork(network);
  const [mempool, fees] = await Promise.all([
    upstreamJson<MempoolInfo>(await esplora("/mempool", 15, net)),
    upstreamJson<unknown>(await stats("/fees/recommended", 60, net)),
  ]);
  const snapshot = buildMempoolSnapshot(net, mempool, fees, now);
  await env.DB.prepare(
    `INSERT INTO mempool_snapshots
       (network, ts, count, vsize, total_fee, fee_histogram, fees)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(network, ts) DO UPDATE SET
       count = excluded.count,
       vsize = excluded.vsize,
       total_fee = excluded.total_fee,
       fee_histogram = excluded.fee_histogram,
       fees = excluded.fees`,
  )
    .bind(
      snapshot.network,
      snapshot.ts,
      snapshot.count,
      snapshot.vsize,
      snapshot.totalFee,
      JSON.stringify(snapshot.feeHistogram),
      JSON.stringify(snapshot.fees),
    )
    .run();
  return snapshot;
}

function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function snapshotFromRow(row: {
  network: string;
  ts: number;
  count: number;
  vsize: number;
  total_fee: number;
  fee_histogram: string;
  fees: string;
}): MempoolSnapshot {
  return {
    network: row.network as Network,
    ts: Number(row.ts),
    count: Number(row.count),
    vsize: Number(row.vsize),
    totalFee: Number(row.total_fee),
    feeHistogram: normalizeFeeHistogram(parseJsonArray(row.fee_histogram)),
    fees: normalizeFees(parseJsonObject(row.fees)),
  };
}

/**
 * Read at most `limit` snapshots in a fixed allowlisted time window. Rows are
 * returned oldest-first for charting; the query is always network-keyed and
 * uses bound parameters only.
 */
export async function getMempoolHistory(
  env: DbEnv,
  network: Network,
  range: unknown = "24h",
  limit: unknown = HISTORY_LIMITS.defaultPoints,
  now = Date.now(),
): Promise<MempoolSnapshot[]> {
  const net = assertNetwork(network);
  let rangeValue = range;
  let limitValue = limit;
  let nowValue = now;
  if (range && typeof range === "object") {
    const options = range as MempoolHistoryOptions;
    rangeValue = options.range ?? "24h";
    limitValue = options.limit ?? HISTORY_LIMITS.defaultPoints;
    nowValue = options.now ?? now;
  }
  const normalizedRange = normalizeHistoryRange(rangeValue);
  const normalizedLimit = normalizeHistoryLimit(limitValue);
  const nowSec = nowSeconds(nowValue);
  const from = Math.max(0, nowSec - HISTORY_RANGES[normalizedRange]);
  const result = await env.DB.prepare(
    `SELECT network, ts, count, vsize, total_fee, fee_histogram, fees
     FROM mempool_snapshots
     WHERE network = ? AND ts >= ? AND ts <= ?
     ORDER BY ts DESC
     LIMIT ?`,
  )
    .bind(net, from, nowSec, normalizedLimit)
    .all<{
      network: string;
      ts: number;
      count: number;
      vsize: number;
      total_fee: number;
      fee_histogram: string;
      fees: string;
    }>();
  const rows = result.results ?? [];
  return rows.map(snapshotFromRow).reverse();
}

function canonicalOutpoint(txid: string, vout: number): string {
  return `${txid.toLowerCase()}:${vout}`;
}

/** Normalize, dedupe and sort public spent outpoints. Coinbase inputs are excluded. */
export function normalizeInputOutpoints(
  inputs: readonly {
    txid?: unknown;
    vout?: unknown;
    is_coinbase?: unknown;
  }[],
): TxInputOutpoint[] {
  const byKey = new Map<string, TxInputOutpoint>();
  for (const input of inputs) {
    if (!input || input.is_coinbase === true) continue;
    if (!validTxid(input.txid)) continue;
    const vout = typeof input.vout === "number" ? input.vout : Number(input.vout);
    if (!Number.isSafeInteger(vout) || vout < 0 || vout > 0xffffffff) continue;
    const outpoint = { txid: input.txid.toLowerCase(), vout };
    byKey.set(canonicalOutpoint(outpoint.txid, outpoint.vout), outpoint);
  }
  return [...byKey.values()].sort(
    (a, b) => a.txid.localeCompare(b.txid) || a.vout - b.vout,
  );
}

export function inputOutpointsFromTransaction(
  tx: Pick<EsploraTx, "vin">,
): TxInputOutpoint[] {
  return normalizeInputOutpoints(tx.vin ?? []);
}

/** Stable, non-secret fingerprint of a sorted outpoint set. */
export function fingerprintInputOutpoints(
  inputs: readonly TxInputOutpoint[],
): string {
  return normalizeInputOutpoints(inputs)
    .map((input) => canonicalOutpoint(input.txid, input.vout))
    .join("|");
}

function candidateInputs(candidate: ReplacementCandidate): TxInputOutpoint[] {
  if (Array.isArray(candidate.inputs) && candidate.inputs.length > 0) {
    return normalizeInputOutpoints(candidate.inputs);
  }
  return normalizeInputOutpoints(candidate.vin ?? []);
}

/**
 * A replacement exists only when a different candidate transaction spends at
 * least one identical previous outpoint. Shared outputs, addresses, amounts or
 * timing are deliberately not evidence. Returns the candidate with the most
 * concrete conflicting inputs; ties keep candidate order.
 */
export function findReplacement(
  originalInputs: readonly TxInputOutpoint[],
  candidateTxs: readonly ReplacementCandidate[],
  originalTxid?: string,
): ReplacementMatch | null {
  const original = normalizeInputOutpoints(originalInputs);
  if (original.length === 0) return null;
  const skipTxid = originalTxid && validTxid(originalTxid)
    ? originalTxid.toLowerCase()
    : null;
  let best: ReplacementMatch | null = null;

  for (const candidate of candidateTxs) {
    if (!candidate || !validTxid(candidate.txid)) continue;
    const txid = candidate.txid.toLowerCase();
    if (skipTxid && txid === skipTxid) continue;
    const spent = new Set(
      candidateInputs(candidate).map((input) => canonicalOutpoint(input.txid, input.vout)),
    );
    const matchedInputs = original.filter((input) =>
      spent.has(canonicalOutpoint(input.txid, input.vout)),
    );
    if (matchedInputs.length === 0) continue;
    if (!best || matchedInputs.length > best.matchedInputs.length) {
      best = { txid, matchedInputs };
    }
  }
  return best;
}

/**
 * Pure state transition rules. Missing from the mempool is not proof of a
 * replacement: only a concrete conflicting-input match yields `replaced`.
 */
export function lifecycleTransition(
  previous: TxLifecycleState | null,
  observation: LifecycleObservation,
): { state: TxLifecycleState; changed: boolean } {
  let state: TxLifecycleState;
  switch (observation.kind) {
    case "mempool":
      state = "mempool";
      break;
    case "confirmed":
      state = "confirmed";
      break;
    case "missing":
      if (observation.replacementTxid) state = "replaced";
      else if (observation.hasInputs && observation.candidateSearchComplete) {
        state = "dropped_candidate";
      } else {
        state = "unknown";
      }
      break;
    case "error":
      state = previous ?? "unknown";
      break;
  }
  return { state, changed: previous !== state };
}

function isJunkState(state: TxLifecycleState): boolean {
  return state === "unknown" || state === "dropped_candidate";
}

function emptyReplacementEvidence(): ReplacementEvidence {
  return {
    mempool: { attempted: false, completed: false, truncated: false, skipped: false },
    block: { attempted: false, completed: false, truncated: false, skipped: false },
    budgetExhausted: false,
    candidateCount: 0,
    candidatesAttempted: 0,
    complete: false,
  };
}

function parseReplacementEvidence(raw: string | null): ReplacementEvidence {
  const parsed = parseJsonObject(raw);
  const source = (value: unknown): ReplacementSourceEvidence => {
    const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    return {
      attempted: row.attempted === true,
      completed: row.completed === true,
      truncated: row.truncated === true,
      skipped: row.skipped === true,
    };
  };
  if (!parsed.mempool && !parsed.block) return emptyReplacementEvidence();
  return {
    mempool: source(parsed.mempool),
    block: source(parsed.block),
    budgetExhausted: parsed.budgetExhausted === true,
    candidateCount: nonNegativeInt(parsed.candidateCount),
    candidatesAttempted: nonNegativeInt(parsed.candidatesAttempted),
    complete: parsed.complete === true,
  };
}

function lifecycleFromRow(row: LifecycleDbRow): TxLifecycle {
  const state = ([
    "mempool",
    "confirmed",
    "dropped_candidate",
    "replaced",
    "unknown",
  ] as const).includes(row.state as TxLifecycleState)
    ? (row.state as TxLifecycleState)
    : "unknown";
  return {
    network: row.network as Network,
    txid: row.txid,
    inputOutpoints: normalizeInputOutpoints(
      parseJsonArray(row.input_outpoints) as {
        txid?: unknown;
        vout?: unknown;
      }[],
    ),
    state,
    firstSeen: Number(row.first_seen),
    lastSeen: Number(row.last_seen),
    confirmedHeight:
      row.confirmed_height === null ? null : Number(row.confirmed_height),
    replacementTxid: row.replacement_txid,
    lastError: row.last_error,
    updatedAt: Number(row.updated_at),
    pollAttempts: Math.max(0, nonNegativeInt(row.poll_attempts)),
    lastPolledAt: row.last_polled_at === null ? null : Number(row.last_polled_at),
    replacementEvidence: parseReplacementEvidence(row.replacement_evidence),
  };
}

async function readLifecycle(
  env: DbEnv,
  network: Network,
  txid: string,
): Promise<TxLifecycle | null> {
  const row = await env.DB.prepare(
    `SELECT network, txid, input_outpoints, state, first_seen, last_seen,
            confirmed_height, replacement_txid, last_error, updated_at,
             poll_attempts, last_polled_at, client_key, replacement_evidence
     FROM tx_lifecycle
     WHERE network = ? AND txid = ?`,
  )
    .bind(network, txid)
    .first<LifecycleDbRow>();
  return row ? lifecycleFromRow(row) : null;
}

function eventFromRow(row: LifecycleEventDbRow): TxLifecycleEvent {
  return {
    id: Number(row.id),
    network: row.network as Network,
    txid: row.txid,
    ts: Number(row.ts),
    state: row.state as TxLifecycleState,
    detail: parseJsonObject(row.detail),
  };
}

async function writeLifecycle(
  env: DbEnv,
  next: TxLifecycle,
  event: { ts: number; detail: Record<string, unknown> } | null,
  clientKey = "legacy",
): Promise<void> {
  const upsert = env.DB.prepare(
    `INSERT INTO tx_lifecycle
       (network, txid, input_outpoints, state, first_seen, last_seen,
        confirmed_height, replacement_txid, last_error, updated_at,
        poll_attempts, last_polled_at, client_key, replacement_evidence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(network, txid) DO UPDATE SET
       input_outpoints = excluded.input_outpoints,
       state = excluded.state,
       first_seen = MIN(tx_lifecycle.first_seen, excluded.first_seen),
       last_seen = MAX(tx_lifecycle.last_seen, excluded.last_seen),
       confirmed_height = excluded.confirmed_height,
       replacement_txid = excluded.replacement_txid,
       last_error = excluded.last_error,
       updated_at = excluded.updated_at,
       poll_attempts = excluded.poll_attempts,
       last_polled_at = excluded.last_polled_at,
       client_key = tx_lifecycle.client_key,
       replacement_evidence = excluded.replacement_evidence`,
  ).bind(
    next.network,
    next.txid,
    JSON.stringify(next.inputOutpoints),
    next.state,
    next.firstSeen,
    next.lastSeen,
    next.confirmedHeight,
    next.replacementTxid,
    next.lastError,
    next.updatedAt,
    next.pollAttempts,
    next.lastPolledAt,
    clientKey,
    JSON.stringify(next.replacementEvidence ?? emptyReplacementEvidence()),
  );

  if (!event) {
    await upsert.run();
    return;
  }
  const insertEvent = env.DB.prepare(
    `INSERT INTO tx_lifecycle_events (network, txid, ts, state, detail)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(network, txid, ts, state) DO NOTHING`,
  ).bind(next.network, next.txid, event.ts, next.state, JSON.stringify(event.detail));
  await env.DB.batch([upsert, insertEvent]);
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 300);
}

function errorStatus(error: unknown): number | null {
  if (error instanceof HttpError) return error.status;
  if (error && typeof error === "object" && "status" in error) {
    const status = Number((error as { status?: unknown }).status);
    return Number.isFinite(status) ? status : null;
  }
  return null;
}

function observedState(tx: EsploraTx): {
  state: "mempool" | "confirmed";
  confirmedHeight: number | null;
} {
  const height = tx.status?.block_height;
  const confirmed = tx.status?.confirmed === true;
  return {
    state: confirmed ? "confirmed" : "mempool",
    confirmedHeight:
      confirmed && typeof height === "number" && Number.isSafeInteger(height) && height >= 0
        ? height
        : null,
  };
}

/**
 * Start tracking a public transaction. The initial fetch stores its spent
 * outpoints so a later disappearance can be checked for a real RBF conflict.
 * Upstream 404/5xx is represented in lifecycle state rather than thrown; D1
 * errors and invalid txids still throw.
 */
export async function trackTransaction(
  env: DbEnv,
  network: Network,
  txid: string,
  now = Date.now(),
  clientKey = "legacy",
): Promise<TxLifecycle> {
  const net = assertNetwork(network);
  const id = assertTxid(txid);
  const at = nowSeconds(now);
  const previous = await readLifecycle(env, net, id);

  let tx: EsploraTx | null = null;
  let fetchError: unknown = null;
  try {
    tx = await upstreamJson<EsploraTx>(await esplora(`/tx/${id}`, 15, net));
  } catch (error) {
    fetchError = error;
  }

  if (tx) {
    const observed = observedState(tx);
    const inputs = inputOutpointsFromTransaction(tx);
    const state = observed.state;
    const transition = lifecycleTransition(previous?.state ?? null, {
      kind: state === "confirmed" ? "confirmed" : "mempool",
      at,
      height: observed.confirmedHeight,
    } as LifecycleObservation);
    const next: TxLifecycle = {
      network: net,
      txid: id,
      inputOutpoints: inputs.length > 0 ? inputs : (previous?.inputOutpoints ?? []),
      state,
      firstSeen: previous?.firstSeen ?? at,
      lastSeen: at,
      confirmedHeight: observed.confirmedHeight,
      replacementTxid: null,
      lastError: null,
      updatedAt: at,
      pollAttempts: 0,
      lastPolledAt: previous?.lastPolledAt ?? null,
      replacementEvidence: emptyReplacementEvidence(),
    };
    await writeLifecycle(
      env,
      next,
      transition.changed || !previous
        ? {
            ts: at,
            detail: {
              reason: state === "confirmed" ? "confirmed" : "observed_in_mempool",
              blockHeight: observed.confirmedHeight,
              inputFingerprint: fingerprintInputOutpoints(next.inputOutpoints),
            },
          }
        : null,
      clientKey,
    );
    return next;
  }

  const status = errorStatus(fetchError);
  const missing = status === 404;
  const transition = lifecycleTransition(
    previous?.state ?? null,
    missing
      ? {
          kind: "missing",
          at,
          hasInputs: (previous?.inputOutpoints.length ?? 0) > 0,
          candidateSearchComplete: false,
          replacementTxid:
            previous?.state === "replaced" ? previous.replacementTxid : null,
        }
      : { kind: "error", at },
  );
  const next: TxLifecycle = {
    network: net,
    txid: id,
    inputOutpoints: previous?.inputOutpoints ?? [],
    state: transition.state,
    firstSeen: previous?.firstSeen ?? at,
    // A failed/missing lookup is not an observation of the transaction.
    lastSeen: previous?.lastSeen ?? at,
    confirmedHeight:
      transition.state === "confirmed" ? (previous?.confirmedHeight ?? null) : null,
    replacementTxid:
      transition.state === "replaced"
        ? (previous?.replacementTxid ?? null)
        : null,
    lastError: missing ? "transaction not found" : safeError(fetchError),
    updatedAt: at,
    pollAttempts: previous?.pollAttempts ?? 0,
    lastPolledAt: previous?.lastPolledAt ?? null,
    replacementEvidence: previous?.replacementEvidence ?? emptyReplacementEvidence(),
  };
  await writeLifecycle(
    env,
    next,
    transition.changed || !previous
      ? {
          ts: at,
          detail: {
            reason: missing ? "not_found_at_track_time" : "upstream_error",
            status,
          },
        }
      : null,
    clientKey,
  );
  return next;
}

/**
 * Quota-aware entry point for the future history route. The caller supplies a
 * per-client key (normally clientKeyForRequest(request, "history")); raw IPs
 * never need to be stored. It returns 429 + Retry-After rather than throwing.
 */
export async function trackTransactionForClient(
  env: DbEnv,
  network: Network,
  txid: string,
  clientKey: string,
  now = Date.now(),
): Promise<TrackTransactionForClientResult> {
  const net = assertNetwork(network);
  const id = assertTxid(txid);
  const client = normalizeClientKey("history-track", clientKey);
  const at = nowSeconds(now);
  const quota = await consumeFixedWindowQuota(env, {
    bucket: "history-track",
    subject: client,
    limit: HISTORY_LIMITS.trackingQuotaPerClient,
    windowSeconds: HISTORY_LIMITS.trackingQuotaWindowSeconds,
    now: at,
  });
  if (at < lastQuotaPruneAt) lastQuotaPruneAt = 0;
  if (at - lastQuotaPruneAt >= QUOTA_PRUNE_INTERVAL_SECONDS) {
    lastQuotaPruneAt = at;
    await pruneRateLimitWindows(env, at).catch(() => 0);
  }
  if (!quota.allowed) {
    return {
      ok: false,
      status: 429,
      error: "Tracking quota exceeded",
      retryAfter: quota.retryAfter,
    };
  }

  const existing = await env.DB.prepare(
    `SELECT 1 AS present FROM tx_lifecycle_clients
     WHERE network = ? AND txid = ? AND client_key = ?`,
  )
    .bind(net, id, client)
    .first<{ present: number }>();
  if (!existing) {
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM tx_lifecycle_clients WHERE client_key = ?",
    )
      .bind(client)
      .first<{ n: number }>();
    if (Number(count?.n ?? 0) >= HISTORY_LIMITS.maxTrackedPerClient) {
      return {
        ok: false,
        status: 429,
        error: `At most ${HISTORY_LIMITS.maxTrackedPerClient} tracked transactions per client`,
        retryAfter: HISTORY_LIMITS.trackingQuotaWindowSeconds,
      };
    }
  }

  const lifecycle = await trackTransaction(env, net, id, now, client);
  await env.DB.prepare(
    `INSERT INTO tx_lifecycle_clients
       (network, txid, client_key, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(network, txid, client_key) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  )
    .bind(net, id, client, at, at)
    .run();
  return { ok: true, status: 200, lifecycle, clientKey: client };
}

export async function getTxLifecycle(
  env: DbEnv,
  network: Network,
  txid: string,
  eventLimit: unknown = HISTORY_LIMITS.defaultEvents,
): Promise<TxLifecycleView | null> {
  const net = assertNetwork(network);
  const id = assertTxid(txid);
  const current = await readLifecycle(env, net, id);
  if (!current) return null;
  const limit = normalizeEventLimit(eventLimit);
  const result = await env.DB.prepare(
    `SELECT id, network, txid, ts, state, detail
     FROM tx_lifecycle_events
     WHERE network = ? AND txid = ?
     ORDER BY ts ASC, id ASC
     LIMIT ?`,
  )
    .bind(net, id, limit)
    .all<LifecycleEventDbRow>();
  return {
    ...current,
    events: (result.results ?? []).map(eventFromRow),
  };
}

export interface ReplacementSearch {
  match: ReplacementMatch | null;
  complete: boolean;
  errors: string[];
  evidence: ReplacementEvidence;
}

function takeRequest(budget: RequestBudget, allowance: { remaining: number }): boolean {
  if (budget.remaining <= 0 || allowance.remaining <= 0) return false;
  budget.remaining -= 1;
  budget.used += 1;
  allowance.remaining -= 1;
  return true;
}

function parseTxidList(raw: unknown): { txids: string[]; truncated: boolean; valid: boolean } {
  if (!Array.isArray(raw)) return { txids: [], truncated: false, valid: false };
  const txids: string[] = [];
  const seen = new Set<string>();
  const truncated = raw.length > HISTORY_LIMITS.maxCandidateTxidsPerSource;
  for (const entry of raw.slice(0, HISTORY_LIMITS.maxCandidateTxidsPerSource)) {
    const value =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && "txid" in entry
          ? (entry as { txid?: unknown }).txid
          : null;
    if (!validTxid(value)) continue;
    const id = value.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    txids.push(id);
  }
  return { txids, truncated, valid: true };
}

/**
 * Search a bounded sample of recent mempool and latest-block transactions.
 * Every upstream call consumes the caller's request budget. A replacement or
 * dropped-candidate claim requires both intended sources to have completed;
 * skipped/truncated/budget-exhausted sources stay `unknown`.
 */
export async function searchReplacement(
  network: Network,
  originalTxid: string,
  originalInputs: readonly TxInputOutpoint[],
  budget: RequestBudget,
): Promise<ReplacementSearch> {
  const errors: string[] = [];
  const evidence: ReplacementEvidence = {
    mempool: { attempted: false, completed: false, truncated: false, skipped: false },
    block: { attempted: false, completed: false, truncated: false, skipped: false },
    budgetExhausted: false,
    candidateCount: 0,
    candidatesAttempted: 0,
    complete: false,
  };
  if (originalInputs.length === 0) {
    return { match: null, complete: false, errors, evidence };
  }
  const allowance = {
    remaining: Math.min(
      budget.remaining,
      HISTORY_LIMITS.maxReplacementRequestsPerTx,
    ),
  };
  const mempoolTxids: string[] = [];
  const blockTxids: string[] = [];
  let mempoolListed = false;
  let blockListed = false;

  // Reserve one request for a candidate detail whenever possible.
  if (allowance.remaining >= 2 && takeRequest(budget, allowance)) {
    evidence.mempool.attempted = true;
    try {
      const raw = await upstreamJson<unknown>(
        await esplora("/mempool/recent", 5, network),
      );
      const parsed = parseTxidList(raw);
      if (!parsed.valid) {
        errors.push("mempool candidates: invalid response shape");
      } else {
        mempoolTxids.push(...parsed.txids);
        evidence.mempool.truncated = parsed.truncated;
        mempoolListed = true;
      }
    } catch (error) {
      errors.push(`mempool candidates: ${safeError(error)}`);
    }
  } else {
    evidence.mempool.skipped = true;
    evidence.budgetExhausted = true;
  }

  if (allowance.remaining >= 3 && takeRequest(budget, allowance)) {
    evidence.block.attempted = true;
    try {
      const tipResponse = await esplora("/blocks/tip/hash", 5, network);
      if (!tipResponse.ok) throw new Error(`tip hash HTTP ${tipResponse.status}`);
      const tipHash = (await tipResponse.text()).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(tipHash)) throw new Error("invalid tip hash");
      if (!takeRequest(budget, allowance)) {
        evidence.budgetExhausted = true;
      } else {
        const raw = await upstreamJson<unknown>(
          await esplora(`/block/${tipHash}/txids`, 5, network),
        );
        const parsed = parseTxidList(raw);
        if (!parsed.valid) {
          errors.push("block candidates: invalid response shape");
        } else {
          blockTxids.push(...parsed.txids);
          evidence.block.truncated = parsed.truncated;
          blockListed = true;
        }
      }
    } catch (error) {
      errors.push(`block candidates: ${safeError(error)}`);
    }
  } else {
    evidence.block.skipped = true;
    evidence.budgetExhausted = true;
  }

  // Interleave the two sources so a small budget does not starve one of them.
  const candidates: string[] = [];
  const candidateSources = new Map<string, { mempool: boolean; block: boolean }>();
  const addCandidate = (id: string | undefined, source: "mempool" | "block") => {
    if (!id || id === originalTxid) return;
    const existing = candidateSources.get(id) ?? { mempool: false, block: false };
    existing[source] = true;
    candidateSources.set(id, existing);
  };
  const max = Math.max(mempoolTxids.length, blockTxids.length);
  for (let i = 0; i < max; i++) {
    for (const [id, source] of [
      [mempoolTxids[i], "mempool"],
      [blockTxids[i], "block"],
    ] as const) {
      if (!id || id === originalTxid) continue;
      addCandidate(id, source);
      if (!candidates.includes(id)) candidates.push(id);
    }
  }
  evidence.candidateCount = candidates.length;

  const attemptedIds = new Set<string>();
  const failedIds = new Set<string>();
  for (const candidateTxid of candidates) {
    if (!takeRequest(budget, allowance)) {
      evidence.budgetExhausted = true;
      break;
    }
    attemptedIds.add(candidateTxid);
    evidence.candidatesAttempted += 1;
    let candidate: EsploraTx;
    try {
      candidate = await upstreamJson<EsploraTx>(
        await esplora(`/tx/${candidateTxid}`, 5, network),
      );
    } catch {
      failedIds.add(candidateTxid);
      continue;
    }
    if (
      !candidate ||
      typeof candidate.txid !== "string" ||
      candidate.txid.toLowerCase() !== candidateTxid ||
      !Array.isArray(candidate.vin)
    ) {
      failedIds.add(candidateTxid);
      continue;
    }
    const match = findReplacement(
      originalInputs,
      [
        {
          txid: candidateTxid,
          vin: candidate.vin,
        },
      ],
      originalTxid,
    );
    if (match) {
      const complete =
        mempoolListed &&
        blockListed &&
        evidence.mempool.attempted &&
        evidence.block.attempted &&
        !evidence.mempool.skipped &&
        !evidence.block.skipped &&
        !evidence.mempool.truncated &&
        !evidence.block.truncated &&
        !evidence.budgetExhausted &&
        failedIds.size === 0 &&
        errors.length === 0;
      evidence.complete = complete;
      return { match, complete, errors, evidence };
    }
  }

  const sourceComplete = (source: "mempool" | "block"): boolean => {
    const sourceEvidence = evidence[source];
    if (!sourceEvidence.attempted || sourceEvidence.skipped || sourceEvidence.truncated) return false;
    if (source === "mempool" ? !mempoolListed : !blockListed) return false;
    for (const [txid, origins] of candidateSources) {
      if (!origins[source]) continue;
      if (!attemptedIds.has(txid) || failedIds.has(txid)) return false;
    }
    return true;
  };
  evidence.mempool.completed = sourceComplete("mempool");
  evidence.block.completed = sourceComplete("block");
  const complete =
    evidence.mempool.completed &&
    evidence.block.completed &&
    !evidence.budgetExhausted &&
    failedIds.size === 0 &&
    errors.length === 0;
  evidence.complete = complete;
  return { match: null, complete, errors, evidence };
}
function consume(budget: RequestBudget): boolean {
  if (budget.remaining <= 0) return false;
  budget.remaining -= 1;
  budget.used += 1;
  return true;
}

/**
 * Keep rotation moving even when several runs share the same wall-clock
 * second. A processed row moves behind untouched rows with the same timestamp.
 */
function nextUpdatedAt(previous: number, at: number): number {
  return at > previous ? at : previous + 1;
}

function nextPolledAt(previous: number | null, at: number): number {
  if (previous === null) return at;
  return at > previous ? at : previous + 1;
}

async function processOne(
  env: DbEnv,
  row: TxLifecycle,
  budget: RequestBudget,
  at: number,
): Promise<{ changed: boolean; error: boolean }> {
  if (!consume(budget)) return { changed: false, error: false };
  const polledAt = nextPolledAt(row.lastPolledAt, at);
  let tx: EsploraTx | null = null;
  let fetchError: unknown = null;
  try {
    tx = await upstreamJson<EsploraTx>(
      await esplora(`/tx/${row.txid}`, 15, row.network),
    );
  } catch (error) {
    fetchError = error;
  }

  if (tx) {
    const observed = observedState(tx);
    const inputs = inputOutpointsFromTransaction(tx);
    const transition = lifecycleTransition(row.state, {
      kind: observed.state === "confirmed" ? "confirmed" : "mempool",
      at,
      height: observed.confirmedHeight,
    } as LifecycleObservation);
    const next: TxLifecycle = {
      ...row,
      inputOutpoints: inputs.length > 0 ? inputs : row.inputOutpoints,
      state: transition.state,
      lastSeen: at,
      confirmedHeight:
        transition.state === "confirmed" ? observed.confirmedHeight : null,
      replacementTxid: null,
      lastError: null,
      updatedAt: nextUpdatedAt(row.updatedAt, at),
      pollAttempts: 0,
      lastPolledAt: polledAt,
      replacementEvidence: emptyReplacementEvidence(),
    };
    await writeLifecycle(
      env,
      next,
      transition.changed
        ? {
            ts: at,
            detail: {
              reason:
                transition.state === "confirmed"
                  ? "confirmed"
                  : "observed_in_mempool",
              blockHeight: observed.confirmedHeight,
            },
          }
        : null,
    );
    return { changed: transition.changed, error: false };
  }

  const status = errorStatus(fetchError);
  if (status !== 404) {
    const transition = lifecycleTransition(row.state, { kind: "error", at });
    const next: TxLifecycle = {
      ...row,
      state: transition.state,
      lastError: safeError(fetchError),
      updatedAt: row.updatedAt,
      // A transient upstream failure is not junk evidence. Mempool rows keep
      // their rotation eligibility and must not consume the bounded junk
      // budget; only rows already in a junk state accumulate poll attempts.
      pollAttempts: isJunkState(row.state) ? row.pollAttempts + 1 : 0,
      lastPolledAt: polledAt,
    };
    await writeLifecycle(env, next, null);
    return { changed: false, error: true };
  }

  const search = await searchReplacement(
    row.network,
    row.txid,
    row.inputOutpoints,
    budget,
  );
  const transition = lifecycleTransition(row.state, {
    kind: "missing",
    at,
    hasInputs: row.inputOutpoints.length > 0,
    candidateSearchComplete: search.complete,
    replacementTxid: search.match?.txid ?? null,
  });
  const wasJunk = isJunkState(row.state);
  const isJunk = isJunkState(transition.state);
  const next: TxLifecycle = {
    ...row,
    state: transition.state,
    confirmedHeight: transition.state === "confirmed" ? row.confirmedHeight : null,
    replacementTxid:
      transition.state === "replaced" ? (search.match?.txid ?? null) : null,
    lastError:
      transition.state === "replaced"
        ? null
        : (search.errors[0] ?? (search.complete ? null : "replacement search incomplete")),
    updatedAt: transition.changed ? nextUpdatedAt(row.updatedAt, at) : row.updatedAt,
    // The bounded attempt/TTL budget belongs to junk states only. Entering
    // junk starts a fresh budget; a mempool row's transient error history is
    // not carried over. Staying within junk keeps consuming the same budget
    // so alternating unknown/dropped_candidate cannot extend it forever.
    pollAttempts: isJunk ? (wasJunk ? row.pollAttempts + 1 : 1) : 0,
    lastPolledAt: polledAt,
    replacementEvidence: search.evidence,
  };
  await writeLifecycle(
    env,
    next,
    transition.changed
      ? {
          ts: at,
          detail: {
            reason: transition.state,
            candidateSearchComplete: search.complete,
            replacementTxid: search.match?.txid ?? null,
            matchedInputs: search.match?.matchedInputs ?? [],
            candidateSources: search.evidence,
          },
        }
      : null,
  );
  return {
    changed: transition.changed,
    error: search.errors.length > 0 && !search.match,
  };
}

/**
 * Poll a bounded, rotating set of live/junk lifecycles. Rotation uses
 * last_polled_at (not retention's updated_at/last_seen). Mempool rows are
 * always eligible: a transient upstream error must not permanently strand a
 * real transaction. Only unknown/dropped junk stops rotating after
 * maxPollAttempts or after last_seen falls outside the junk TTL, so arbitrary
 * unknown txids cannot starve real mempool rows.
 */
export async function processTrackedTransactions(
  env: DbEnv,
  budget: number | ProcessOptions = HISTORY_LIMITS.maxRequestsPerRun,
  now = Date.now(),
): Promise<ProcessResult> {
  const options: ProcessOptions =
    typeof budget === "number" ? { requests: budget, now } : budget;
  const at = nowSeconds(options.now ?? now);
  const maxRequests = boundedInteger(
    options.requests,
    HISTORY_LIMITS.maxRequestsPerRun,
    0,
    HISTORY_LIMITS.maxRequestsPerRun,
  );
  const requestBudget: RequestBudget = { remaining: maxRequests, used: 0 };
  if (maxRequests === 0) {
    return { checked: 0, requests: 0, stateChanges: 0, skipped: 0, errors: 0 };
  }

  const perRun = Math.min(maxRequests, HISTORY_LIMITS.maxTrackedPerRun);
  const network = options.network ? assertNetwork(options.network) : null;
  const cutoff = at - HISTORY_LIMITS.unseenPollTtlSeconds;
  const baseSelect = `SELECT network, txid, input_outpoints, state, first_seen, last_seen,
              confirmed_height, replacement_txid, last_error, updated_at,
              poll_attempts, last_polled_at, client_key, replacement_evidence
       FROM tx_lifecycle
       WHERE (
         state = 'mempool'
         OR (
           state IN ('unknown', 'dropped_candidate')
           AND poll_attempts < ?
           AND last_seen >= ?
         )
       )`;
  const sql = network
    ? `${baseSelect} AND network = ?
       ORDER BY COALESCE(last_polled_at, 0) ASC, updated_at ASC, network ASC, txid ASC
       LIMIT ?`
    : `${baseSelect}
       ORDER BY COALESCE(last_polled_at, 0) ASC, updated_at ASC, network ASC, txid ASC
       LIMIT ?`;
  const statement = network
    ? env.DB.prepare(sql).bind(
        HISTORY_LIMITS.maxPollAttempts,
        cutoff,
        network,
        perRun,
      )
    : env.DB.prepare(sql).bind(HISTORY_LIMITS.maxPollAttempts, cutoff, perRun);
  const result = await statement.all<LifecycleDbRow>();
  const rows = (result.results ?? []).map(lifecycleFromRow);

  let checked = 0;
  let stateChanges = 0;
  let skipped = 0;
  let errors = 0;
  for (const row of rows) {
    if (requestBudget.remaining <= 0) {
      skipped += 1;
      continue;
    }
    const outcome = await processOne(env, row, requestBudget, at);
    checked += 1;
    if (outcome.changed) stateChanges += 1;
    if (outcome.error) errors += 1;
  }
  return {
    checked,
    requests: requestBudget.used,
    stateChanges,
    skipped,
    errors,
  };
}

function changeCount(result: D1Result): number {
  const meta = result.meta as { changes?: unknown } | undefined;
  return typeof meta?.changes === "number" ? meta.changes : 0;
}

/**
 * Enforce bounded retention and hard row caps.
 *
 * Rotation timestamps never drive retention: unknown/dropped junk is aged by
 * last_seen, and terminal confirmed/replaced rows are aged by last_seen too.
 * If the table is still over its cap, oldest junk/terminal rows are removed
 * first, then oldest active rows only as a final bounded safety valve.
 */
export interface PruneHistoryOptions {
  snapshotRetentionSeconds?: number;
  lifecycleRetentionSeconds?: number;
  junkRetentionSeconds?: number;
  eventRetentionSeconds?: number;
  maxLifecycleRows?: number;
  maxLifecycleEvents?: number;
}

export async function pruneHistory(
  env: DbEnv,
  now = Date.now(),
  options: PruneHistoryOptions = {},
): Promise<PruneResult> {
  const at = nowSeconds(now);
  const snapshotCutoff =
    at - Math.max(0, Math.floor(options.snapshotRetentionSeconds ?? HISTORY_LIMITS.snapshotRetentionSeconds));
  const eventCutoff =
    at - Math.max(0, Math.floor(options.eventRetentionSeconds ?? HISTORY_LIMITS.eventRetentionSeconds));
  const lifecycleCutoff =
    at - Math.max(0, Math.floor(options.lifecycleRetentionSeconds ?? HISTORY_LIMITS.lifecycleRetentionSeconds));
  const junkCutoff =
    at - Math.max(0, Math.floor(options.junkRetentionSeconds ?? HISTORY_LIMITS.junkLifecycleRetentionSeconds));
  const maxLifecycleRows = Math.max(
    0,
    Math.floor(options.maxLifecycleRows ?? HISTORY_LIMITS.maxLifecycleRows),
  );
  const maxLifecycleEvents = Math.max(
    0,
    Math.floor(options.maxLifecycleEvents ?? HISTORY_LIMITS.maxLifecycleEvents),
  );
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM mempool_snapshots WHERE ts < ?").bind(snapshotCutoff),
    env.DB.prepare("DELETE FROM tx_lifecycle_events WHERE ts < ?").bind(eventCutoff),
    env.DB.prepare(
      `DELETE FROM tx_lifecycle
       WHERE state IN ('confirmed', 'replaced') AND last_seen < ?`,
    ).bind(lifecycleCutoff),
    env.DB.prepare(
      `DELETE FROM tx_lifecycle
       WHERE state IN ('unknown', 'dropped_candidate') AND last_seen < ?`,
    ).bind(junkCutoff),
  ]);
  let snapshots = changeCount(results[0]);
  let events = changeCount(results[1]);
  let lifecycles = changeCount(results[2]) + changeCount(results[3]);

  const lifecycleCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM tx_lifecycle").first<{
    n: number;
  }>();
  const lifecycleExcess = Math.max(
    0,
    Number(lifecycleCount?.n ?? 0) - maxLifecycleRows,
  );
  if (lifecycleExcess > 0) {
    const capped = await env.DB.prepare(
      `DELETE FROM tx_lifecycle WHERE rowid IN (
         SELECT rowid FROM tx_lifecycle
         ORDER BY
           CASE
             WHEN state IN ('unknown', 'dropped_candidate') THEN 0
             WHEN state = 'mempool' THEN 2
             ELSE 1
           END ASC,
           last_seen ASC,
           updated_at ASC,
           rowid ASC
         LIMIT ?
       )`,
    )
      .bind(lifecycleExcess)
      .run();
    lifecycles += changeCount(capped);
  }

  const eventCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM tx_lifecycle_events").first<{
    n: number;
  }>();
  const eventExcess = Math.max(
    0,
    Number(eventCount?.n ?? 0) - maxLifecycleEvents,
  );
  if (eventExcess > 0) {
    const capped = await env.DB.prepare(
      `DELETE FROM tx_lifecycle_events WHERE id IN (
         SELECT id FROM tx_lifecycle_events
         ORDER BY ts ASC, id ASC LIMIT ?
       )`,
    )
      .bind(eventExcess)
      .run();
    events += changeCount(capped);
  }

  // Remove tracking ownership rows whose lifecycle row was pruned, and cap
  // this join table independently of the public lifecycle retention.
  await env.DB.prepare(
    `DELETE FROM tx_lifecycle_clients WHERE rowid IN (
       SELECT rowid FROM tx_lifecycle_clients
       WHERE NOT EXISTS (
         SELECT 1 FROM tx_lifecycle l
         WHERE l.network = tx_lifecycle_clients.network
           AND l.txid = tx_lifecycle_clients.txid
       )
       LIMIT 5000
     )`,
  ).run();
  const associationCount = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM tx_lifecycle_clients",
  ).first<{ n: number }>();
  const associationCap = maxLifecycleRows * 2;
  const associationExcess = Math.max(0, Number(associationCount?.n ?? 0) - associationCap);
  if (associationExcess > 0) {
    await env.DB.prepare(
      `DELETE FROM tx_lifecycle_clients WHERE rowid IN (
         SELECT rowid FROM tx_lifecycle_clients
         ORDER BY last_seen_at ASC, rowid ASC LIMIT ?
       )`,
    )
      .bind(associationExcess)
      .run();
  }

  return { snapshots, events, lifecycles };
}