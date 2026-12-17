import { createBase58check, bech32, bech32m } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import type {
  AlertChannel,
  AlertDeliveryStatus,
  AlertDirection,
  AlertEvent,
  AlertNetwork,
  AlertRule,
  AlertRuleRecord,
  AlertRuleType,
  Env,
  EsploraTx,
} from "./types";
import { esplora, stats } from "./upstream";
import {
  clampQuotaNumber,
  clientKeyForRequest,
  consumeFixedWindowQuota,
  pruneRateLimitWindows,
  quotaSubject,
  requestClientIp,
} from "./quota";
import { adminTokenMatches, PQSB_ADMIN_HEADER } from "./pqsbReview";

const base58check = createBase58check(sha256);

export const ALERT_NETWORKS: AlertNetwork[] = ["mainnet", "testnet", "testnet4", "signet"];
export const ALERT_TYPES: AlertRuleType[] = [
  "address_activity",
  "tx_confirmation",
  "fee_threshold",
  "pqsb_candidate",
];
export const ALERT_CHANNELS: AlertChannel[] = ["in_app", "telegram"];
export const ALERT_DIRECTIONS: AlertDirection[] = ["incoming", "outgoing", "both"];

export const ALERT_BODY_MAX_BYTES = 8 * 1024;
export const ALERT_MAX_RULES = 500;
export const ALERT_MAX_EVENT_LIMIT = 100;
export const ALERT_DEFAULT_EVENT_LIMIT = 50;
export const ALERT_EVENT_RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const ALERT_MAX_EVENTS_PER_RULE = 500;
export const ALERT_MAX_SEEN_TXIDS = 250;
export const TELEGRAM_TIMEOUT_MS = 8_000;
export const ALERT_CREATE_IP_LIMIT = 10;
export const ALERT_CREATE_IP_WINDOW_SECONDS = 60 * 60;
export const ALERT_MAX_ACTIVE_RULES_PER_CLIENT = 10;
export const ALERT_RULE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ALERT_TEST_RULE_LIMIT = 5;
export const ALERT_TEST_RULE_WINDOW_SECONDS = 60 * 60;
export const ALERT_ADMIN_CLEANUP_LIMIT = 100;

/** Small by design: the cron also runs the PQSB scanner and history jobs. */
export const ALERT_CRON_BUDGET: AlertProcessBudget = {
  maxRules: 8,
  maxSubrequests: 24,
  maxEvents: 40,
  maxDurationMs: 8_000,
};

export interface AlertProcessBudget {
  maxRules?: number;
  maxSubrequests?: number;
  maxEvents?: number;
  maxDurationMs?: number;
  /** Unix seconds, injectable for deterministic tests. */
  now?: number;
  /** Injectable for offline Telegram tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export interface AlertProcessResult {
  checkedRules: number;
  eventsCreated: number;
  deliveries: number;
  subrequests: number;
  errors: string[];
}

interface AlertRuleState {
  initialized?: boolean;
  seenTxids?: string[];
  wasAbove?: boolean;
  lastFee?: number | null;
  notified?: boolean;
  pqsbRowId?: number;
  lastError?: string | null;
  [key: string]: unknown;
}

interface AlertEventRow {
  id: number;
  rule_id: string;
  event_key: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  channel: AlertChannel;
  destination: string;
  title: string;
  body: string;
  payload: string;
  delivery_status: AlertDeliveryStatus;
  delivery_error: string | null;
  attempts: number;
  created_at: number;
  delivered_at: number | null;
}

export interface NormalizedAlertRuleInput {
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  threshold: number | null;
  comparator: string | null;
  direction: AlertDirection | null;
  channel: AlertChannel;
  destination: string;
  enabled: boolean;
}

export interface TransactionDirection {
  received: boolean;
  spent: boolean;
  receivedSats: number;
  spentSats: number;
  label: "incoming" | "outgoing" | "incoming+outgoing" | "unknown";
}

interface RunState {
  maxSubrequests: number;
  maxEvents: number;
  subrequests: number;
  events: number;
  deliveries: number;
  errors: string[];
  fetch?: typeof fetch;
}

interface EventDraft {
  eventKey: string;
  title: string;
  body: string;
  payload: unknown;
}

class AlertHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const CREATE_FIELDS = new Set([
  "network",
  "type",
  "target",
  "threshold",
  "comparator",
  "direction",
  "channel",
  "destination",
  "enabled",
]);
const TXID_RE = /^[0-9a-fA-F]{64}$/;
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]+$/;
const TELEGRAM_CHAT_RE = /^-?\d{1,20}$/;
const TELEGRAM_USERNAME_RE = /^@[A-Za-z][A-Za-z0-9_]{4,31}$/;
const BECH32_PREFIX_RE = /^(bc|tb)1/i;
const BECH32_DATA_RE = /^[02-9ac-hj-np-z]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function errorResponse(status: number, error: string, detail: string, headers?: Record<string, string>): Response {
  return alertJson({ error, detail }, status, headers);
}

/** Alert responses never opt into wildcard CORS and are never cacheable. */
export function alertJson(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function methodNotAllowed(allow: string): Response {
  return errorResponse(405, "Method Not Allowed", `Use ${allow}`, { allow });
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 hex. The plaintext management token is never stored or logged. */
export async function hashAlertToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time-ish comparison; length difference is folded into the result. */
export function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let i = 0; i < length; i++) {
    difference |= (left[i % left.length] ?? 0) ^ (right[i % right.length] ?? 0);
  }
  return difference === 0;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([^\s]{1,256})$/.exec(header.trim());
  return match ? match[1] : null;
}

export async function verifyAlertToken(
  request: Request,
  expectedHash: string,
): Promise<"ok" | "missing" | "invalid"> {
  const token = bearerToken(request);
  if (!token) return "missing";
  const presentedHash = await hashAlertToken(token);
  return constantTimeEqual(presentedHash, expectedHash) ? "ok" : "invalid";
}

function normalizeBech32Address(address: string): string | null {
  if (!BECH32_PREFIX_RE.test(address)) return null;
  const lower = address.toLowerCase();
  const upper = address.toUpperCase();
  // BIP173 forbids mixed-case strings.
  if (address !== lower && address !== upper) return null;
  if (!BECH32_DATA_RE.test(lower.slice(3))) return null;
  return lower;
}

/**
 * Validate a base58check or bech32/bech32m address for the selected network.
 * This checks checksums, prefixes and witness program lengths, not just shape.
 */
export function isValidAlertAddress(address: string, network: AlertNetwork): boolean {
  if (typeof address !== "string" || address.length < 14 || address.length > 90) return false;
  if (BECH32_PREFIX_RE.test(address)) {
    const normalized = normalizeBech32Address(address);
    if (!normalized) return false;
    const expectedPrefix = network === "mainnet" ? "bc" : "tb";
    try {
      let decoded: { prefix: string; words: number[] };
      let encoding: "bech32" | "bech32m";
      try {
        decoded = bech32.decode(normalized, 90);
        encoding = "bech32";
      } catch {
        decoded = bech32m.decode(normalized, 90);
        encoding = "bech32m";
      }
      if (decoded.prefix !== expectedPrefix || decoded.words.length < 1) return false;
      const version = decoded.words[0];
      if (version < 0 || version > 16) return false;
      if (version === 0 && encoding !== "bech32") return false;
      if (version !== 0 && encoding !== "bech32m") return false;
      const program = bech32.fromWords(decoded.words.slice(1));
      return program.length === 20 || program.length === 32;
    } catch {
      return false;
    }
  }
  if (!BASE58_RE.test(address) || address.length < 26 || address.length > 35) return false;
  try {
    const decoded = base58check.decode(address);
    if (decoded.length !== 21) return false;
    const version = decoded[0];
    return network === "mainnet" ? version === 0x00 || version === 0x05 : version === 0x6f || version === 0xc4;
  } catch {
    return false;
  }
}

export function isValidTelegramDestination(destination: string): boolean {
  return TELEGRAM_CHAT_RE.test(destination) || TELEGRAM_USERNAME_RE.test(destination);
}

function normalizeTarget(
  type: AlertRuleType,
  rawTarget: unknown,
  network: AlertNetwork,
): { ok: true; target: string } | { ok: false; error: string } {
  if (type === "fee_threshold") {
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== "" && rawTarget !== "fastest") {
      return { ok: false, error: "fee_threshold target must be 'fastest'" };
    }
    return { ok: true, target: "fastest" };
  }
  if (type === "pqsb_candidate") {
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== "" && rawTarget !== "registry") {
      return { ok: false, error: "pqsb_candidate target must be 'registry'" };
    }
    return { ok: true, target: "registry" };
  }
  if (typeof rawTarget !== "string") return { ok: false, error: "target must be a string" };
  const target = rawTarget.trim();
  if (type === "address_activity") {
    const normalized = BECH32_PREFIX_RE.test(target) ? target.toLowerCase() : target;
    if (!isValidAlertAddress(normalized, network)) {
      return { ok: false, error: `target must be a valid ${network} address` };
    }
    return { ok: true, target: normalized };
  }
  if (type === "tx_confirmation") {
    if (!TXID_RE.test(target)) return { ok: false, error: "target must be a 64-character hexadecimal txid" };
    return { ok: true, target: target.toLowerCase() };
  }
  return { ok: false, error: "unsupported rule type" };
}

export function validateAlertRuleInput(
  input: unknown,
  base?: AlertRuleRecord,
): { ok: true; value: NormalizedAlertRuleInput } | { ok: false; error: string } {
  if (!isRecord(input)) return { ok: false, error: "JSON body must be an object" };
  for (const key of Object.keys(input)) {
    if (!CREATE_FIELDS.has(key)) return { ok: false, error: `Unknown field: ${key}` };
  }

  const rawType = input.type !== undefined ? input.type : base?.type;
  if (typeof rawType !== "string" || !(ALERT_TYPES as string[]).includes(rawType)) {
    return { ok: false, error: `type must be one of ${ALERT_TYPES.join(", ")}` };
  }
  const type = rawType as AlertRuleType;

  const rawNetwork = input.network !== undefined ? input.network : (base?.network ?? "mainnet");
  if (typeof rawNetwork !== "string" || !(ALERT_NETWORKS as string[]).includes(rawNetwork)) {
    return { ok: false, error: `network must be one of ${ALERT_NETWORKS.join(", ")}` };
  }
  const network = rawNetwork as AlertNetwork;
  if (type === "pqsb_candidate" && network !== "mainnet") {
    return { ok: false, error: "pqsb_candidate alerts are mainnet only because the registry is mainnet only" };
  }

  const targetResult = normalizeTarget(
    type,
    input.target !== undefined ? input.target : base?.type === type ? base.target : undefined,
    network,
  );
  if (!targetResult.ok) return targetResult;

  let threshold: number | null = null;
  let comparator: string | null = null;
  if (type === "fee_threshold") {
    const rawThreshold =
      input.threshold !== undefined ? input.threshold : base?.type === type ? base.threshold : undefined;
    if (
      typeof rawThreshold !== "number" ||
      !Number.isFinite(rawThreshold) ||
      rawThreshold <= 0 ||
      rawThreshold > 1_000_000
    ) {
      return { ok: false, error: "threshold must be a finite sat/vB value between 0 and 1000000" };
    }
    threshold = rawThreshold;
    const rawComparator =
      input.comparator !== undefined
        ? input.comparator
        : (base?.type === type ? base.comparator : undefined) ?? "<=";
    if (rawComparator !== "<=") return { ok: false, error: "fee_threshold only supports the <= comparator" };
    comparator = "<=";
  } else if (type === "tx_confirmation") {
    const rawThreshold =
      input.threshold !== undefined
        ? input.threshold
        : (base?.type === type ? base.threshold : undefined) ?? 1;
    if (rawThreshold !== 1) {
      return { ok: false, error: "tx_confirmation notifies on the first confirmation (threshold must be 1)" };
    }
    threshold = 1;
    const rawComparator =
      input.comparator !== undefined
        ? input.comparator
        : (base?.type === type ? base.comparator : undefined) ?? ">=";
    if (rawComparator !== ">=") return { ok: false, error: "tx_confirmation only supports the >= comparator" };
    comparator = ">=";
  } else {
    if (input.threshold !== undefined && input.threshold !== null) {
      return { ok: false, error: `threshold is not valid for ${type}` };
    }
    if (input.comparator !== undefined && input.comparator !== null) {
      return { ok: false, error: `comparator is not valid for ${type}` };
    }
  }

  let direction: AlertDirection | null = null;
  if (type === "address_activity") {
    const rawDirection =
      input.direction !== undefined
        ? input.direction
        : (base?.type === type ? base.direction : undefined) ?? "incoming";
    if (typeof rawDirection !== "string" || !(ALERT_DIRECTIONS as string[]).includes(rawDirection)) {
      return { ok: false, error: `direction must be one of ${ALERT_DIRECTIONS.join(", ")}` };
    }
    direction = rawDirection as AlertDirection;
  } else if (input.direction !== undefined && input.direction !== null) {
    return { ok: false, error: `direction is not valid for ${type}` };
  }

  const rawChannel = input.channel !== undefined ? input.channel : (base?.channel ?? "in_app");
  if (typeof rawChannel !== "string" || !(ALERT_CHANNELS as string[]).includes(rawChannel)) {
    return { ok: false, error: "channel must be in_app or telegram" };
  }
  const channel = rawChannel as AlertChannel;

  let destination = "";
  if (channel === "telegram") {
    const rawDestination =
      input.destination !== undefined ? input.destination : (base?.destination ?? "");
    if (typeof rawDestination !== "string") return { ok: false, error: "destination must be a string" };
    destination = rawDestination.trim();
    if (!isValidTelegramDestination(destination)) {
      return {
        ok: false,
        error: "destination must be a Telegram chat id (integer) or @channelusername",
      };
    }
  } else if (input.destination !== undefined && input.destination !== null) {
    if (typeof input.destination !== "string") return { ok: false, error: "destination must be a string" };
    if (input.destination.trim() !== "") {
      return { ok: false, error: "destination is only valid for the telegram channel" };
    }
  }

  const rawEnabled = input.enabled !== undefined ? input.enabled : base ? Boolean(base.enabled) : true;
  if (typeof rawEnabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };

  return {
    ok: true,
    value: {
      network,
      type,
      target: targetResult.target,
      threshold,
      comparator,
      direction,
      channel,
      destination,
      enabled: rawEnabled,
    },
  };
}

function normalizeRuleRow(row: AlertRuleRecord): AlertRuleRecord {
  return {
    ...row,
    threshold: row.threshold === null ? null : Number(row.threshold),
    enabled: Number(row.enabled),
    client_key: typeof row.client_key === "string" && row.client_key ? row.client_key : "legacy",
    expires_at: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
    last_client_seen_at:
      row.last_client_seen_at === null || row.last_client_seen_at === undefined
        ? null
        : Number(row.last_client_seen_at),
  };
}

export function toPublicAlertRule(record: AlertRuleRecord): AlertRule {
  let state: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(record.state) as unknown;
    if (isRecord(parsed)) state = parsed;
  } catch {
    state = {};
  }
  return {
    id: record.id,
    network: record.network,
    type: record.type,
    target: record.target,
    threshold: record.threshold,
    comparator: record.comparator,
    direction: record.direction,
    channel: record.channel,
    destination: record.destination,
    state,
    enabled: Boolean(record.enabled),
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    lastCheckedAt: record.last_checked_at,
    lastTriggeredAt: record.last_triggered_at,
    expiresAt: record.expires_at ?? null,
    lastClientSeenAt: record.last_client_seen_at ?? null,
  };
}

function toPublicEvent(row: AlertEventRow): AlertEvent {
  let payload: unknown = {};
  try {
    payload = JSON.parse(row.payload) as unknown;
  } catch {
    payload = {};
  }
  return {
    id: Number(row.id),
    ruleId: row.rule_id,
    eventKey: row.event_key,
    network: row.network,
    type: row.type,
    target: row.target,
    channel: row.channel,
    destination: row.destination,
    title: row.title,
    body: row.body,
    payload,
    deliveryStatus: row.delivery_status,
    deliveryError: row.delivery_error,
    attempts: Number(row.attempts),
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
  };
}

export async function getAlertRule(env: Env, id: string): Promise<AlertRuleRecord | null> {
  const row = await env.DB.prepare("SELECT * FROM alert_rules WHERE id = ?").bind(id).first<AlertRuleRecord>();
  return row ? normalizeRuleRow(row) : null;
}

async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AlertHttpError(413, `JSON body exceeds ${maxBytes} bytes`);
  }
  let used = 0;
  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      used += chunk.byteLength;
      if (used > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AlertHttpError(413, `JSON body exceeds ${maxBytes} bytes`);
      }
      chunks.push(chunk);
    }
  }
  const bytes = new Uint8Array(used);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AlertHttpError(400, "Invalid JSON body");
  }
}

function alertRuleTtl(env: Env): number {
  return clampQuotaNumber(env.ALERT_RULE_TTL_SECONDS, ALERT_RULE_TTL_SECONDS, 365 * 24 * 60 * 60);
}

function alertCreateLimit(env: Env): number {
  return clampQuotaNumber(env.ALERT_CREATE_IP_LIMIT, ALERT_CREATE_IP_LIMIT, 1_000);
}

function alertCreateWindow(env: Env): number {
  return clampQuotaNumber(
    env.ALERT_CREATE_IP_WINDOW_SECONDS,
    ALERT_CREATE_IP_WINDOW_SECONDS,
    7 * 24 * 60 * 60,
  );
}

function alertActiveClientLimit(env: Env): number {
  return clampQuotaNumber(
    env.ALERT_MAX_ACTIVE_RULES_PER_CLIENT,
    ALERT_MAX_ACTIVE_RULES_PER_CLIENT,
    1_000,
  );
}

function alertTestLimit(env: Env): number {
  return clampQuotaNumber(env.ALERT_TEST_RULE_LIMIT, ALERT_TEST_RULE_LIMIT, 1_000);
}

function alertTestWindow(env: Env): number {
  return clampQuotaNumber(
    env.ALERT_TEST_RULE_WINDOW_SECONDS,
    ALERT_TEST_RULE_WINDOW_SECONDS,
    7 * 24 * 60 * 60,
  );
}

function alertClientKey(request: Request | undefined): { clientKey: string; ip: string } {
  if (!request) {
    return { clientKey: quotaSubject("alert-client", "direct"), ip: "direct" };
  }
  return { clientKey: clientKeyForRequest(request, "alert-client"), ip: requestClientIp(request) };
}

async function countActiveRulesForClient(
  env: Env,
  clientKey: string,
  now: number,
): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM alert_rules
     WHERE client_key = ? AND enabled = 1
       AND (expires_at IS NULL OR expires_at > ?)`,
  )
    .bind(clientKey, now)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Extend abandonment expiry only when the token holder actually uses a rule. */
async function touchAlertRule(env: Env, id: string, now: number): Promise<void> {
  await env.DB.prepare(
    `UPDATE alert_rules
     SET last_client_seen_at = ?, expires_at = ?
     WHERE id = ?`,
  )
    .bind(now, now + alertRuleTtl(env), id)
    .run();
}

/** Disable expired rules so they stop consuming rotation immediately. */
export async function expireAbandonedAlertRules(
  env: Env,
  now = nowSeconds(),
  limit = ALERT_ADMIN_CLEANUP_LIMIT,
): Promise<number> {
  const bounded = Math.max(1, Math.min(1_000, Math.floor(limit)));
  const res = await env.DB.prepare(
    `UPDATE alert_rules SET enabled = 0, updated_at = ?
     WHERE id IN (
       SELECT id FROM alert_rules
       WHERE enabled = 1 AND expires_at IS NOT NULL AND expires_at <= ?
       ORDER BY expires_at ASC, id ASC LIMIT ?
     )`,
  )
    .bind(now, now, bounded)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export interface AlertCleanupResult {
  expired: number;
  disabled: number;
  events: number;
}

/**
 * Admin-only bounded cleanup. Expired rules are always eligible; disabled
 * rules are only removed when explicitly requested.
 */
export async function cleanupAlertRules(
  env: Env,
  options: { now?: number; limit?: number; includeDisabled?: boolean } = {},
): Promise<AlertCleanupResult> {
  const now = options.now ?? nowSeconds();
  const limit = Math.max(1, Math.min(1_000, Math.floor(options.limit ?? ALERT_ADMIN_CLEANUP_LIMIT)));
  const where = options.includeDisabled
    ? "(expires_at IS NOT NULL AND expires_at <= ?) OR enabled = 0"
    : "expires_at IS NOT NULL AND expires_at <= ?";
  const rows = await env.DB.prepare(
    `SELECT id FROM alert_rules WHERE ${where} ORDER BY updated_at ASC, id ASC LIMIT ?`,
  )
    .bind(now, limit)
    .all<{ id: string }>();
  const ids = (rows.results ?? []).map((row) => row.id);
  if (ids.length === 0) return { expired: 0, disabled: 0, events: 0 };
  const statements: D1PreparedStatement[] = [];
  for (const id of ids) {
    statements.push(env.DB.prepare("DELETE FROM alert_events WHERE rule_id = ?").bind(id));
  }
  for (const id of ids) {
    statements.push(env.DB.prepare("DELETE FROM alert_rules WHERE id = ?").bind(id));
  }
  const results = await env.DB.batch(statements);
  const events = results
    .slice(0, ids.length)
    .reduce((sum, result) => sum + Number(result.meta?.changes ?? 0), 0);
  return {
    expired: options.includeDisabled ? 0 : ids.length,
    disabled: options.includeDisabled ? ids.length : 0,
    events,
  };
}

export async function createAlertRule(
  env: Env,
  input: unknown,
  now = nowSeconds(),
  request?: Request,
): Promise<
  | { ok: true; rule: AlertRule; token: string }
  | { ok: false; status: number; error: string; retryAfter?: number }
> {
  const validated = validateAlertRuleInput(input);
  if (!validated.ok) return { ok: false, status: 400, error: validated.error };
  const { clientKey, ip } = alertClientKey(request);
  const creationQuota = await consumeFixedWindowQuota(env, {
    bucket: "alert-create",
    subject: quotaSubject("alert-create", ip),
    limit: alertCreateLimit(env),
    windowSeconds: alertCreateWindow(env),
    now,
  });
  await pruneRateLimitWindows(env, now).catch(() => 0);
  if (!creationQuota.allowed) {
    return {
      ok: false,
      status: 429,
      error: `Alert creation quota exceeded; retry in ${creationQuota.retryAfter} seconds`,
      retryAfter: creationQuota.retryAfter,
    };
  }
  await expireAbandonedAlertRules(env, now).catch(() => 0);
  let count = await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_rules").first<{ n: number }>();
  if (Number(count?.n ?? 0) >= ALERT_MAX_RULES) {
    await cleanupAlertRules(env, { now, limit: ALERT_ADMIN_CLEANUP_LIMIT }).catch(() => null);
    count = await env.DB.prepare("SELECT COUNT(*) AS n FROM alert_rules").first<{ n: number }>();
  }
  if (Number(count?.n ?? 0) >= ALERT_MAX_RULES) {
    return { ok: false, status: 429, error: `At most ${ALERT_MAX_RULES} alert rules can be stored` };
  }
  const activeForClient = await countActiveRulesForClient(env, clientKey, now);
  if (activeForClient >= alertActiveClientLimit(env)) {
    return {
      ok: false,
      status: 429,
      error: `At most ${alertActiveClientLimit(env)} active alert rules per client`,
      retryAfter: alertCreateWindow(env),
    };
  }
  const value = validated.value;
  const id = randomId();
  const token = randomToken();
  const tokenHash = await hashAlertToken(token);
  const record: AlertRuleRecord = {
    id,
    network: value.network,
    type: value.type,
    target: value.target,
    threshold: value.threshold,
    comparator: value.comparator,
    direction: value.direction,
    channel: value.channel,
    destination: value.destination,
    token_hash: tokenHash,
    state: "{}",
    enabled: value.enabled ? 1 : 0,
    created_at: now,
    updated_at: now,
    last_checked_at: null,
    last_triggered_at: null,
    client_key: clientKey,
    expires_at: now + alertRuleTtl(env),
    last_client_seen_at: now,
  };
  await env.DB.prepare(
    `INSERT INTO alert_rules (
      id, network, type, target, threshold, comparator, direction, channel,
      destination, token_hash, state, enabled, created_at, updated_at,
      last_checked_at, last_triggered_at, client_key, expires_at, last_client_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      record.id,
      record.network,
      record.type,
      record.target,
      record.threshold,
      record.comparator,
      record.direction,
      record.channel,
      record.destination,
      record.token_hash,
      record.state,
      record.enabled,
      record.created_at,
      record.updated_at,
      record.last_checked_at,
      record.last_triggered_at,
      record.client_key,
      record.expires_at,
      record.last_client_seen_at,
    )
    .run();
  return { ok: true, rule: toPublicAlertRule(record), token };
}

function authError(status: "missing" | "invalid"): Response {
  if (status === "missing") {
    return errorResponse(401, "Unauthorized", "Authorization: Bearer <rule management token> required", {
      "www-authenticate": 'Bearer realm="alerts"',
    });
  }
  return errorResponse(403, "Forbidden", "The management token is invalid for this rule");
}

async function requireRuleAuth(request: Request, rule: AlertRuleRecord): Promise<Response | null> {
  const status = await verifyAlertToken(request, rule.token_hash);
  if (status === "missing") return authError("missing");
  if (status === "invalid") return authError("invalid");
  return null;
}

function eventLimit(raw: string | null): number | null {
  if (raw === null) return ALERT_DEFAULT_EVENT_LIMIT;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 && value <= ALERT_MAX_EVENT_LIMIT ? value : null;
}

function beforeId(raw: string | null): number | null | "invalid" {
  if (raw === null) return null;
  if (!/^\d{1,15}$/.test(raw)) return "invalid";
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : "invalid";
}

export async function listAlertEvents(
  env: Env,
  ruleId: string,
  limit = ALERT_DEFAULT_EVENT_LIMIT,
  before: number | null = null,
): Promise<AlertEvent[]> {
  const bounded = Math.max(1, Math.min(ALERT_MAX_EVENT_LIMIT, Math.floor(limit)));
  const sql = before
    ? "SELECT * FROM alert_events WHERE rule_id = ? AND id < ? ORDER BY id DESC LIMIT ?"
    : "SELECT * FROM alert_events WHERE rule_id = ? ORDER BY id DESC LIMIT ?";
  const stmt = before
    ? env.DB.prepare(sql).bind(ruleId, before, bounded)
    : env.DB.prepare(sql).bind(ruleId, bounded);
  const res = await stmt.all<AlertEventRow>();
  return (res.results ?? []).map(toPublicEvent);
}

function safeError(value: unknown, secrets: string[] = []): string {
  let text = value instanceof Error ? value.message : String(value);
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300);
}

function parseState(raw: string): AlertRuleState {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (isRecord(parsed)) return parsed as AlertRuleState;
  } catch {
    // fall through to a fresh checkpoint
  }
  return {};
}

function boundedState(state: AlertRuleState): string {
  const copy: AlertRuleState = { ...state };
  if (Array.isArray(copy.seenTxids)) copy.seenTxids = copy.seenTxids.slice(0, ALERT_MAX_SEEN_TXIDS);
  if (typeof copy.lastError === "string") copy.lastError = copy.lastError.slice(0, 300);
  const text = JSON.stringify(copy);
  if (text.length <= 32_000) return text;
  copy.seenTxids = Array.isArray(copy.seenTxids) ? copy.seenTxids.slice(0, 50) : undefined;
  return JSON.stringify(copy).slice(0, 32_000);
}

function spend(run: RunState, count = 1): boolean {
  if (run.subrequests + count > run.maxSubrequests) return false;
  run.subrequests += count;
  return true;
}

async function fetchEsploraJson(path: string, network: AlertNetwork, run: RunState): Promise<unknown> {
  if (!spend(run)) throw new Error("subrequest budget exhausted");
  const res = await esplora(path, 30, network);
  if (!res.ok) throw new Error(`Esplora returned HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

async function fetchFeeJson(network: AlertNetwork, run: RunState): Promise<unknown> {
  if (!spend(run)) throw new Error("subrequest budget exhausted");
  const res = await stats("/fees/recommended", 30, network);
  if (!res.ok) throw new Error(`fee provider returned HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

export function transactionDirection(tx: EsploraTx, address: string): TransactionDirection {
  let received = false;
  let spent = false;
  let receivedSats = 0;
  let spentSats = 0;
  for (const output of tx.vout ?? []) {
    if (output.scriptpubkey_address === address) {
      received = true;
      if (Number.isFinite(output.value)) receivedSats += Math.max(0, output.value);
    }
  }
  for (const input of tx.vin ?? []) {
    if (input.prevout?.scriptpubkey_address === address) {
      spent = true;
      if (Number.isFinite(input.prevout.value)) spentSats += Math.max(0, input.prevout.value);
    }
  }
  return {
    received,
    spent,
    receivedSats,
    spentSats,
    label: received && spent ? "incoming+outgoing" : received ? "incoming" : spent ? "outgoing" : "unknown",
  };
}

function formatSats(value: number): string {
  const btc = value / 1e8;
  if (btc >= 0.001) return `${btc.toFixed(8).replace(/0+$/, "").replace(/\.$/, "")} BTC`;
  return `${Math.round(value).toLocaleString("en-US")} sats`;
}

function txFromUnknown(value: unknown): EsploraTx | null {
  if (!isRecord(value) || typeof value.txid !== "string" || !TXID_RE.test(value.txid)) return null;
  if (!Array.isArray(value.vin) || !Array.isArray(value.vout)) return null;
  return value as unknown as EsploraTx;
}

async function processAddressRule(
  env: Env,
  rule: AlertRuleRecord,
  state: AlertRuleState,
  now: number,
  run: RunState,
): Promise<void> {
  const [confirmedRaw, mempoolRaw] = await Promise.all([
    fetchEsploraJson(`/address/${encodeURIComponent(rule.target)}/txs`, rule.network, run),
    fetchEsploraJson(`/address/${encodeURIComponent(rule.target)}/txs/mempool`, rule.network, run),
  ]);
  if (!Array.isArray(confirmedRaw) || !Array.isArray(mempoolRaw)) {
    throw new Error("Esplora address transaction response was not an array");
  }
  const txs = new Map<string, EsploraTx>();
  for (const item of [...confirmedRaw, ...mempoolRaw].slice(0, 200)) {
    const tx = txFromUnknown(item);
    if (tx) txs.set(tx.txid, tx);
  }
  const txids = Array.from(txs.keys());

  if (!state.initialized) {
    state.initialized = true;
    state.seenTxids = txids.slice(0, ALERT_MAX_SEEN_TXIDS);
    return;
  }

  const seen = new Set(Array.isArray(state.seenTxids) ? state.seenTxids : []);
  const newTxids = txids.filter((txid) => !seen.has(txid));
  const processed: string[] = [];
  for (const txid of newTxids) {
    if (run.events >= run.maxEvents) break;
    const tx = txs.get(txid);
    if (!tx) continue;
    processed.push(txid);
    const direction = transactionDirection(tx, rule.target);
    if (rule.direction === "incoming" && !direction.received) continue;
    if (rule.direction === "outgoing" && !direction.spent) continue;
    const sats = direction.label === "outgoing" ? direction.spentSats : direction.receivedSats;
    const title = `Address ${direction.label === "unknown" ? "activity" : direction.label}`;
    const body = `${formatSats(sats)} ${direction.label === "outgoing" ? "spent from" : "received at"} ${rule.target} (${rule.network})`;
    await emitEvent(
      env,
      rule,
      {
        eventKey: txid,
        title,
        body,
        payload: {
          txid,
          direction: direction.label,
          receivedSats: direction.receivedSats,
          spentSats: direction.spentSats,
          confirmed: Boolean(tx.status?.confirmed),
          blockHeight: tx.status?.block_height ?? null,
        },
      },
      now,
      run,
    );
  }
  state.seenTxids = [...processed, ...Array.from(seen)].slice(0, ALERT_MAX_SEEN_TXIDS);
}

async function processTxConfirmationRule(
  env: Env,
  rule: AlertRuleRecord,
  state: AlertRuleState,
  now: number,
  run: RunState,
): Promise<void> {
  if (state.notified) return;
  const status = await fetchEsploraJson(`/tx/${rule.target}/status`, rule.network, run);
  if (!isRecord(status) || status.confirmed !== true) return;
  const blockHeight = typeof status.block_height === "number" ? status.block_height : null;
  const recorded = await emitEvent(
    env,
    rule,
    {
      eventKey: "confirmed",
      title: "Transaction confirmed",
      body: `${rule.target} confirmed${blockHeight !== null ? ` at height ${blockHeight}` : ""} on ${rule.network}`,
      payload: {
        txid: rule.target,
        blockHeight,
        blockHash: typeof status.block_hash === "string" ? status.block_hash : null,
        blockTime: typeof status.block_time === "number" ? status.block_time : null,
      },
    },
    now,
    run,
  );
  // Set the checkpoint only after the event is durably recorded. A transient
  // D1 failure leaves notified=false so the next poll retries.
  if (recorded) state.notified = true;
}

async function processFeeRule(
  env: Env,
  rule: AlertRuleRecord,
  state: AlertRuleState,
  now: number,
  run: RunState,
): Promise<void> {
  const raw = await fetchFeeJson(rule.network, run);
  if (!isRecord(raw) || typeof raw.fastestFee !== "number" || !Number.isFinite(raw.fastestFee)) {
    throw new Error("fee provider response did not include fastestFee");
  }
  const fastest = raw.fastestFee;
  const threshold = rule.threshold;
  if (threshold === null) throw new Error("fee rule is missing its threshold");
  const above = fastest > threshold;
  if (state.wasAbove === undefined) {
    state.wasAbove = above;
    state.lastFee = fastest;
    return;
  }
  if (state.wasAbove === true && !above) {
    await emitEvent(
      env,
      rule,
      {
        eventKey: `fee-cross:${now}`,
        title: "Fee threshold crossed",
        body: `Fastest fee dropped to ${fastest} sat/vB (at or below ${threshold} sat/vB) on ${rule.network}`,
        payload: { fastestFee: fastest, threshold, comparator: "<=", network: rule.network },
      },
      now,
      run,
    );
  }
  state.wasAbove = above;
  state.lastFee = fastest;
}

interface PqsbRegistryRow {
  rid: number;
  txid: string;
  kind: string;
  confidence: string;
  block_height: number | null;
  block_time: number | null;
  created_at: number;
  source: string;
}

async function processPqsbCandidateRule(
  env: Env,
  rule: AlertRuleRecord,
  state: AlertRuleState,
  now: number,
  run: RunState,
): Promise<void> {
  if (rule.network !== "mainnet") return;
  if (!state.initialized) {
    const row = await env.DB.prepare("SELECT COALESCE(MAX(rowid), 0) AS rid FROM pqsb_tx").first<{ rid: number }>();
    state.pqsbRowId = Number(row?.rid ?? 0);
    state.initialized = true;
    return;
  }
  const since = Number(state.pqsbRowId ?? 0);
  const res = await env.DB.prepare(
    `SELECT rowid AS rid, txid, kind, confidence, block_height, block_time, created_at, source
     FROM pqsb_tx WHERE rowid > ? ORDER BY rowid ASC LIMIT 50`,
  )
    .bind(since)
    .all<PqsbRegistryRow>();
  let lastRowId = since;
  for (const row of res.results ?? []) {
    if (run.events >= run.maxEvents) break;
    const rowId = Number(row.rid);
    lastRowId = Math.max(lastRowId, rowId);
    const txid = typeof row.txid === "string" ? row.txid.toLowerCase() : "";
    if (!TXID_RE.test(txid)) continue;
    await emitEvent(
      env,
      rule,
      {
        eventKey: txid,
        title: "New PQSB registry candidate",
        body: `${txid} entered the PQSB registry (${row.confidence} ${row.kind}, source ${row.source})`,
        payload: {
          txid,
          kind: row.kind,
          confidence: row.confidence,
          blockHeight: row.block_height,
          blockTime: row.block_time,
          registryCreatedAt: row.created_at,
          source: row.source,
        },
      },
      now,
      run,
    );
  }
  state.pqsbRowId = lastRowId;
}

async function sendTelegram(
  token: string,
  destination: string,
  text: string,
  fetchImpl: typeof fetch,
): Promise<{ delivered: boolean; error: string | null }> {
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: destination,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (res.ok && data?.ok === true) return { delivered: true, error: null };
    const detail = typeof data?.description === "string" ? data.description : `HTTP ${res.status}`;
    return { delivered: false, error: safeError(detail, [token, destination]) };
  } catch (err) {
    return { delivered: false, error: safeError(err, [token, destination]) };
  }
}

async function capAlertRuleEvents(
  env: Env,
  ruleId: string,
  keep = ALERT_MAX_EVENTS_PER_RULE,
): Promise<number> {
  const bounded = Math.max(0, Math.floor(keep));
  const res = await env.DB.prepare(
    `DELETE FROM alert_events WHERE id IN (
       SELECT id FROM alert_events WHERE rule_id = ?
       ORDER BY id DESC LIMIT -1 OFFSET ?
     )`,
  )
    .bind(ruleId, bounded)
    .run();
  return Number(res.meta?.changes ?? 0);
}

async function emitEvent(
  env: Env,
  rule: AlertRuleRecord,
  draft: EventDraft,
  now: number,
  run: RunState,
): Promise<boolean> {
  if (run.events >= run.maxEvents) return false;
  const initialStatus: AlertDeliveryStatus = rule.channel === "telegram" ? "pending" : "in_app";
  const destination = rule.channel === "telegram" ? rule.destination : "";
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO alert_events (
      rule_id, event_key, network, type, target, channel, destination,
      title, body, payload, delivery_status, delivery_error, attempts,
      created_at, delivered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      rule.id,
      draft.eventKey,
      rule.network,
      rule.type,
      rule.target,
      rule.channel,
      destination,
      draft.title.slice(0, 200),
      draft.body.slice(0, 1000),
      JSON.stringify(draft.payload ?? {}),
      initialStatus,
      null,
      0,
      now,
      null,
    )
    .run();
  if (Number(inserted.meta?.changes ?? 0) === 0) return true;
  run.events += 1;
  // Enforce the per-rule cap on every insert, including test events and
  // disabled rules. Age pruning remains a separate background task.
  await capAlertRuleEvents(env, rule.id).catch(() => 0);

  if (rule.channel === "telegram") {
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    if (!token) {
      await env.DB.prepare(
        `UPDATE alert_events SET delivery_status = 'skipped', delivery_error = ?, attempts = 0
         WHERE rule_id = ? AND event_key = ?`,
      )
        .bind("Telegram is not configured on this Worker", rule.id, draft.eventKey)
        .run();
    } else if (!spend(run)) {
      await env.DB.prepare(
        `UPDATE alert_events SET delivery_status = 'skipped', delivery_error = ?, attempts = 0
         WHERE rule_id = ? AND event_key = ?`,
      )
        .bind("Delivery subrequest budget exhausted for this run", rule.id, draft.eventKey)
        .run();
    } else {
      const result = await sendTelegram(
        token,
        rule.destination,
        `${draft.title}\n${draft.body}`,
        run.fetch ?? fetch,
      );
      const status: AlertDeliveryStatus = result.delivered ? "delivered" : "failed";
      if (result.delivered) run.deliveries += 1;
      await env.DB.prepare(
        `UPDATE alert_events SET delivery_status = ?, delivery_error = ?, attempts = 1, delivered_at = ?
         WHERE rule_id = ? AND event_key = ?`,
      )
        .bind(status, result.error, result.delivered ? now : null, rule.id, draft.eventKey)
        .run();
    }
  }

  await env.DB.prepare("UPDATE alert_rules SET last_triggered_at = ? WHERE id = ?")
    .bind(now, rule.id)
    .run();
  return true;
}

async function processRule(
  env: Env,
  rule: AlertRuleRecord,
  state: AlertRuleState,
  now: number,
  run: RunState,
): Promise<void> {
  switch (rule.type) {
    case "address_activity":
      await processAddressRule(env, rule, state, now, run);
      break;
    case "tx_confirmation":
      await processTxConfirmationRule(env, rule, state, now, run);
      break;
    case "fee_threshold":
      await processFeeRule(env, rule, state, now, run);
      break;
    case "pqsb_candidate":
      await processPqsbCandidateRule(env, rule, state, now, run);
      break;
  }
}

function requiredSubrequests(type: AlertRuleType): number {
  if (type === "address_activity") return 2;
  if (type === "pqsb_candidate") return 0;
  return 1;
}

/**
 * Fair-rotation alert poll. Rules are checked oldest-first; unprocessed rules
 * keep their old last_checked_at and therefore run first next time.
 */
export async function processAlerts(
  env: Env,
  budget: AlertProcessBudget = {},
): Promise<AlertProcessResult> {
  const now = budget.now ?? nowSeconds();
  const maxRules = clampInt(budget.maxRules, 1, 100, 8);
  const maxSubrequests = clampInt(budget.maxSubrequests, 0, 100, 24);
  const maxEvents = clampInt(budget.maxEvents, 0, 500, 40);
  const maxDurationMs = clampInt(budget.maxDurationMs, 100, 60_000, 8_000);
  const startedAt = Date.now();
  const run: RunState = {
    maxSubrequests,
    maxEvents,
    subrequests: 0,
    events: 0,
    deliveries: 0,
    errors: [],
    fetch: budget.fetchImpl,
  };

  await expireAbandonedAlertRules(env, now).catch(() => 0);

  let checkedRules = 0;
  const rows = await env.DB.prepare(
    `SELECT * FROM alert_rules
     WHERE enabled = 1 AND (expires_at IS NULL OR expires_at > ?)
     ORDER BY COALESCE(last_checked_at, 0) ASC, created_at ASC, id ASC LIMIT ?`,
  )
    .bind(now, maxRules)
    .all<AlertRuleRecord>();
  for (const raw of rows.results ?? []) {
    if (checkedRules >= maxRules) break;
    if (run.events >= maxEvents) break;
    if (Date.now() - startedAt >= maxDurationMs) break;
    const rule = normalizeRuleRow(raw);
    const required = requiredSubrequests(rule.type);
    if (run.subrequests + required > maxSubrequests) break;
    const state = parseState(rule.state);
    try {
      await processRule(env, rule, state, now, run);
      state.lastError = null;
    } catch (err) {
      state.lastError = safeError(err, [rule.destination, env.TELEGRAM_BOT_TOKEN ?? ""]);
      run.errors.push(state.lastError);
    }
    await env.DB.prepare("UPDATE alert_rules SET state = ?, last_checked_at = ? WHERE id = ?")
      .bind(boundedState(state), now, rule.id)
      .run();
    checkedRules += 1;
  }

  // Include disabled rules in the per-rule cap pass; age retention is global.
  await pruneAlertEvents(env, now).catch(() => 0);
  return {
    checkedRules,
    eventsCreated: run.events,
    deliveries: run.deliveries,
    subrequests: run.subrequests,
    errors: run.errors,
  };
}

/** Age-based retention plus a per-rule cap, including disabled rules. */
export async function pruneAlertEvents(
  env: Env,
  now = nowSeconds(),
  retentionSeconds = ALERT_EVENT_RETENTION_SECONDS,
  ruleIds?: string[],
): Promise<number> {
  const cutoff = now - Math.max(0, Math.floor(retentionSeconds));
  let deleted = 0;
  const aged = await env.DB.prepare(
    `DELETE FROM alert_events WHERE id IN (
       SELECT id FROM alert_events WHERE created_at < ? ORDER BY id ASC LIMIT 5000
     )`,
  )
    .bind(cutoff)
    .run();
  deleted += Number(aged.meta?.changes ?? 0);
  const rules = ruleIds
    ? { results: [...new Set(ruleIds)].slice(0, 1_000).map((rule_id) => ({ rule_id })) }
    : await env.DB.prepare(
        `SELECT DISTINCT rule_id FROM alert_events ORDER BY rule_id ASC LIMIT 1000`,
      ).all<{ rule_id: string }>();
  for (const row of rules.results ?? []) {
    deleted += await capAlertRuleEvents(env, row.rule_id);
  }
  return deleted;
}

function publicEventByKey(env: Env, ruleId: string, eventKey: string): Promise<AlertEvent | null> {
  return env.DB.prepare("SELECT * FROM alert_events WHERE rule_id = ? AND event_key = ?")
    .bind(ruleId, eventKey)
    .first<AlertEventRow>()
    .then((row) => (row ? toPublicEvent(row) : null));
}

async function handleTest(env: Env, rule: AlertRuleRecord): Promise<Response> {
  const now = nowSeconds();
  const quota = await consumeFixedWindowQuota(env, {
    bucket: "alert-test",
    subject: rule.id,
    limit: alertTestLimit(env),
    windowSeconds: alertTestWindow(env),
    now,
  });
  await pruneRateLimitWindows(env, now).catch(() => 0);
  if (!quota.allowed) {
    return errorResponse(
      429,
      "Too Many Test Deliveries",
      `Test delivery quota exceeded; retry in ${quota.retryAfter} seconds`,
      { "Retry-After": String(quota.retryAfter) },
    );
  }
  const run: RunState = {
    maxSubrequests: 2,
    maxEvents: 1,
    subrequests: 0,
    events: 0,
    deliveries: 0,
    errors: [],
  };
  const eventKey = `test:${randomId()}`;
  await emitEvent(
    env,
    rule,
    {
      eventKey,
      title: "Test notification",
      body: `Test alert for ${rule.type} on ${rule.network}. Delivery status is recorded honestly below.`,
      payload: { test: true },
    },
    now,
    run,
  );
  const event = await publicEventByKey(env, rule.id, eventKey);
  if (!event) return errorResponse(500, "Internal Error", "The test event could not be recorded");
  await pruneAlertEvents(env, now, ALERT_EVENT_RETENTION_SECONDS, [rule.id]).catch(() => 0);
  await touchAlertRule(env, rule.id, now).catch(() => undefined);
  return alertJson({ event });
}

function alertAdminConfigured(env: Env): string | null {
  return env.ALERT_ADMIN_TOKEN?.trim() || env.PQSB_ADMIN_TOKEN?.trim() || null;
}

function requireAlertAdmin(request: Request, env: Env): Response | null {
  const expected = alertAdminConfigured(env);
  if (!expected) {
    return errorResponse(
      503,
      "Admin Not Configured",
      "Set ALERT_ADMIN_TOKEN or PQSB_ADMIN_TOKEN to enable alert cleanup.",
    );
  }
  const presented =
    request.headers.get("x-alert-admin-token") ??
    request.headers.get(PQSB_ADMIN_HEADER) ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    null;
  if (!presented) return errorResponse(401, "Unauthorized", "Provide an alert admin token header");
  if (!adminTokenMatches(presented, expected)) {
    return errorResponse(403, "Forbidden", "Invalid alert admin token");
  }
  return null;
}

/**
 * Route /api/alerts/*. Returns only non-CORS, no-store JSON. Public config is
 * the sole unauthenticated read; every rule and event operation is token-gated.
 */
export async function handleAlertsApi(
  request: Request,
  env: Env,
  url: URL,
  rest: string[],
): Promise<Response> {
  try {
    if (rest[0] === "config") {
      if (rest.length !== 1) return errorResponse(404, "Not Found", "Unknown alerts endpoint");
      if (request.method !== "GET") return methodNotAllowed("GET");
      return alertJson({ telegramConfigured: Boolean(env.TELEGRAM_BOT_TOKEN?.trim()) });
    }
    if (rest[0] === "admin") {
      if (rest.length !== 2 || rest[1] !== "cleanup") {
        return errorResponse(404, "Not Found", "Unknown alerts admin endpoint");
      }
      if (request.method !== "POST") return methodNotAllowed("POST");
      const denied = requireAlertAdmin(request, env);
      if (denied) return denied;
      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit === null ? ALERT_ADMIN_CLEANUP_LIMIT : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
        return errorResponse(400, "Bad Request", "limit must be an integer from 1 to 1000");
      }
      const includeDisabled = url.searchParams.get("includeDisabled") === "1";
      const result = await cleanupAlertRules(env, { limit, includeDisabled });
      return alertJson(result);
    }
    if (rest[0] !== "rules") return errorResponse(404, "Not Found", "Unknown alerts endpoint");

    if (rest.length === 1) {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const body = await readJsonBody(request, ALERT_BODY_MAX_BYTES);
      const created = await createAlertRule(env, body, nowSeconds(), request);
      if (!created.ok) {
        return errorResponse(
          created.status,
          created.status === 429 ? "Too Many Rules" : "Bad Request",
          created.error,
          created.retryAfter ? { "Retry-After": String(created.retryAfter) } : {},
        );
      }
      return alertJson({ rule: created.rule, token: created.token }, 201);
    }

    const id = rest[1];
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      return errorResponse(404, "Not Found", "Alert rule not found");
    }
    const rule = await getAlertRule(env, id);
    if (!rule) return errorResponse(404, "Not Found", "Alert rule not found");

    if (rest.length === 2) {
      if (request.method !== "GET" && request.method !== "PATCH" && request.method !== "DELETE") {
        return methodNotAllowed("GET, PATCH, DELETE");
      }
      const denied = await requireRuleAuth(request, rule);
      if (denied) return denied;
      if (request.method === "GET") {
        const now = nowSeconds();
        await touchAlertRule(env, rule.id, now).catch(() => undefined);
        const refreshed = await getAlertRule(env, rule.id);
        return alertJson({ rule: toPublicAlertRule(refreshed ?? rule) });
      }
      if (request.method === "DELETE") {
        await env.DB.batch([
          env.DB.prepare("DELETE FROM alert_events WHERE rule_id = ?").bind(rule.id),
          env.DB.prepare("DELETE FROM alert_rules WHERE id = ?").bind(rule.id),
        ]);
        return alertJson({ deleted: true, id: rule.id });
      }
      const body = await readJsonBody(request, ALERT_BODY_MAX_BYTES);
      const validated = validateAlertRuleInput(body, rule);
      if (!validated.ok) return errorResponse(400, "Bad Request", validated.error);
      const value = validated.value;
      const now = nowSeconds();
      if (value.enabled && !rule.enabled) {
        const active = await countActiveRulesForClient(
          env,
          rule.client_key ?? "legacy",
          now,
        );
        if (active >= alertActiveClientLimit(env)) {
          return errorResponse(
            429,
            "Too Many Rules",
            `At most ${alertActiveClientLimit(env)} active alert rules per client`,
            { "Retry-After": String(alertCreateWindow(env)) },
          );
        }
      }
      const structural =
        value.network !== rule.network ||
        value.type !== rule.type ||
        value.target !== rule.target ||
        value.threshold !== rule.threshold ||
        value.comparator !== rule.comparator ||
        value.direction !== rule.direction;
      const nextState = structural ? "{}" : rule.state;
      await env.DB.prepare(
        `UPDATE alert_rules SET network = ?, type = ?, target = ?, threshold = ?,
          comparator = ?, direction = ?, channel = ?, destination = ?,
          state = ?, enabled = ?, updated_at = ?, expires_at = ?,
          last_client_seen_at = ? WHERE id = ?`,
      )
        .bind(
          value.network,
          value.type,
          value.target,
          value.threshold,
          value.comparator,
          value.direction,
          value.channel,
          value.destination,
          nextState,
          value.enabled ? 1 : 0,
          now,
          now + alertRuleTtl(env),
          now,
          rule.id,
        )
        .run();
      const updated = await getAlertRule(env, rule.id);
      if (!updated) return errorResponse(404, "Not Found", "Alert rule not found");
      return alertJson({ rule: toPublicAlertRule(updated) });
    }

    if (rest.length === 3 && rest[2] === "events") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      const denied = await requireRuleAuth(request, rule);
      if (denied) return denied;
      const limit = eventLimit(url.searchParams.get("limit"));
      if (limit === null) {
        return errorResponse(400, "Bad Request", `limit must be an integer from 1 to ${ALERT_MAX_EVENT_LIMIT}`);
      }
      const before = beforeId(url.searchParams.get("before"));
      if (before === "invalid") return errorResponse(400, "Bad Request", "before must be a positive event id");
      const items = await listAlertEvents(env, rule.id, limit, before);
      await touchAlertRule(env, rule.id, nowSeconds()).catch(() => undefined);
      return alertJson({
        items,
        nextBefore: items.length === limit ? items[items.length - 1]?.id ?? null : null,
      });
    }

    if (rest.length === 3 && rest[2] === "test") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      const denied = await requireRuleAuth(request, rule);
      if (denied) return denied;
      if (request.body) await readJsonBody(request, 1024);
      return handleTest(env, rule);
    }

    return errorResponse(404, "Not Found", "Unknown alerts endpoint");
  } catch (err) {
    if (err instanceof AlertHttpError) {
      return errorResponse(err.status, err.status === 413 ? "Payload Too Large" : "Bad Request", err.message);
    }
    throw err;
  }
}