import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { Env } from "./types";

/** D1 fixed-window quota primitives shared by anonymous/public write paths. */
/**
 * Fixed-window rows must outlive the longest configurable window (7 days for
 * Savant/alert quotas). Retain 8 days so a 7-day window cannot be reset by
 * cleanup partway through, with one day of safety before pruning.
 */
export const QUOTA_WINDOW_RETENTION_SECONDS = 8 * 24 * 60 * 60;
export const QUOTA_WINDOW_MAX_ROWS = 10_000;

export interface FixedWindowQuotaOptions {
  /** Logical quota name, e.g. "savant-ask". */
  bucket: string;
  /** Opaque subject (normally a hash of the CF-Connecting-IP). */
  subject: string;
  limit: number;
  windowSeconds: number;
  /** Unix seconds. */
  now: number;
}

export interface FixedWindowQuotaResult {
  allowed: boolean;
  limit: number;
  count: number;
  remaining: number;
  retryAfter: number;
  resetAt: number;
  windowStart: number;
}

export function clampQuotaNumber(value: unknown, fallback: number, max: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

/**
 * Cloudflare is the only trusted source of client identity. Missing/invalid
 * headers share the conservative "unknown" bucket; X-Forwarded-For and other
 * caller-supplied headers are deliberately ignored.
 */
export function requestClientIp(request: Request): string {
  const raw = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (!raw || raw.length > 128 || /[\r\n]/.test(raw)) return "unknown";
  return raw;
}

/** Hash an identity into a bounded D1 key. Raw IPs never need to be stored. */
export function quotaSubject(namespace: string, value: string): string {
  const bytes = new TextEncoder().encode(`${namespace}\u0000${value}`);
  return bytesToHex(sha256(bytes));
}

/** Convenience: per-request, per-feature key derived only from CF-Connecting-IP. */
export function clientKeyForRequest(request: Request, namespace: string): string {
  return quotaSubject(namespace, requestClientIp(request));
}

/** Accept a caller-supplied test/direct key without storing arbitrary text. */
export function normalizeClientKey(namespace: string, raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return quotaSubject(namespace, "direct");
  if (/^[0-9a-f]{64}$/.test(value)) return value;
  return quotaSubject(namespace, value.slice(0, 128));
}

/**
 * Atomically increment a D1 fixed-window counter. The increment happens even
 * when the request is denied, so a hot abusive window cannot wrap/reset.
 */
export async function consumeFixedWindowQuota(
  env: Pick<Env, "DB">,
  options: FixedWindowQuotaOptions,
): Promise<FixedWindowQuotaResult> {
  const limit = Math.max(1, Math.floor(options.limit));
  const windowSeconds = Math.max(1, Math.floor(options.windowSeconds));
  const now = Math.max(0, Math.floor(options.now));
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  const resetAt = windowStart + windowSeconds;
  const retryAfter = Math.max(1, resetAt - now);
  const bucket = options.bucket.slice(0, 64);
  const subject = options.subject.slice(0, 128);

  await env.DB.prepare(
    `INSERT INTO rate_limit_windows (bucket, subject, window_start, count, updated_at)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(bucket, subject, window_start) DO UPDATE SET
       count = rate_limit_windows.count + 1,
       updated_at = excluded.updated_at`,
  )
    .bind(bucket, subject, windowStart, now)
    .run();
  const row = await env.DB.prepare(
    `SELECT count FROM rate_limit_windows
     WHERE bucket = ? AND subject = ? AND window_start = ?`,
  )
    .bind(bucket, subject, windowStart)
    .first<{ count: number }>();
  const count = Math.max(1, Number(row?.count ?? 1));
  return {
    allowed: count <= limit,
    limit,
    count,
    remaining: Math.max(0, limit - count),
    retryAfter,
    resetAt,
    windowStart,
  };
}

/** Bounded retention for the quota table. Returns deleted rows. */
export async function pruneRateLimitWindows(
  env: Pick<Env, "DB">,
  now = Math.floor(Date.now() / 1000),
  retentionSeconds = QUOTA_WINDOW_RETENTION_SECONDS,
  maxRows = QUOTA_WINDOW_MAX_ROWS,
): Promise<number> {
  const at = Math.max(0, Math.floor(now));
  const cutoff = at - Math.max(0, Math.floor(retentionSeconds));
  let deleted = 0;
  const aged = await env.DB.prepare("DELETE FROM rate_limit_windows WHERE window_start < ?")
    .bind(cutoff)
    .run();
  deleted += Number(aged.meta?.changes ?? 0);

  const boundedMax = Math.max(0, Math.floor(maxRows));
  const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limit_windows").first<{ n: number }>();
  const excess = Math.max(0, Number(countRow?.n ?? 0) - boundedMax);
  if (excess > 0) {
    const capped = await env.DB.prepare(
      `DELETE FROM rate_limit_windows WHERE rowid IN (
         SELECT rowid FROM rate_limit_windows
         ORDER BY window_start ASC, updated_at ASC, rowid ASC
         LIMIT ?
       )`,
    )
      .bind(excess)
      .run();
    deleted += Number(capped.meta?.changes ?? 0);
  }
  return deleted;
}