import type {
  Env,
  PqsbRegistryRow,
  PqsbRegistryState,
  PqsbReviewFields,
  PqsbReviewStatus,
  PqsbStats,
  PqsbVerification,
  PqsbVerificationRow,
} from "./types";
import { esplora, HttpError, json, upstreamText } from "./upstream";

export const PQSB_ADMIN_HEADER = "x-pqsb-admin-token";
export const QSB_VERIFIER_TIMEOUT_MS = 10_000;
export const QSB_VERIFIER_MAX_RESPONSE_BYTES = 64 * 1024;

const TXID_RE = /^[0-9a-fA-F]{64}$/;
const REVIEW_STATUSES: PqsbReviewStatus[] = ["candidate", "under_review", "false_positive"];
const REVIEW_FILTERS = [
  "active",
  "all",
  "candidate",
  "under_review",
  "false_positive",
  "paper_verified",
  "externally_verified",
] as const;

export type PqsbReviewFilter = (typeof REVIEW_FILTERS)[number];

const REGISTRY_SELECT = `
  SELECT
    p.*,
    CASE WHEN ev.id IS NULL THEN 0 ELSE 1 END AS external_verified,
    ev.created_at AS external_verified_at,
    ev.verifier_version AS external_verifier_version,
    (SELECT COUNT(*) FROM pqsb_verifications vc WHERE vc.txid = p.txid) AS verification_count
  FROM pqsb_tx p
  LEFT JOIN pqsb_verifications ev ON ev.id = (
    SELECT sv.id
    FROM pqsb_verifications sv
    WHERE sv.txid = p.txid AND sv.method = 'qsb2' AND sv.status = 'verified'
    ORDER BY sv.created_at DESC, sv.id DESC
    LIMIT 1
  )`;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function errorResponse(status: number, error: string, detail: string): Response {
  return json({ error, detail }, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export function normalizeTxid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const txid = value.trim().toLowerCase();
  return TXID_RE.test(txid) ? txid : null;
}

export function normalizeReviewStatus(value: unknown): PqsbReviewStatus | null {
  return typeof value === "string" && (REVIEW_STATUSES as string[]).includes(value)
    ? (value as PqsbReviewStatus)
    : null;
}

export function isPqsbReviewFilter(value: string): value is PqsbReviewFilter {
  return (REVIEW_FILTERS as readonly string[]).includes(value);
}

/**
 * Resolve the primary public state without conflating provenance, external
 * verification, and manual review. The flags remain available independently on
 * every registry row; false_positive takes precedence for active queue counts.
 */
export function derivePqsbState(row: {
  verified?: number;
  review_status?: PqsbReviewStatus;
  paper_verified?: boolean;
  external_verified?: boolean;
}): PqsbRegistryState {
  if (row.review_status === "false_positive") return "false_positive";
  if (row.external_verified) return "externally_verified";
  if (row.paper_verified ?? Boolean(Number(row.verified ?? 0))) return "paper_verified";
  if (row.review_status === "under_review") return "under_review";
  return "candidate";
}

type RawRegistryRow = Omit<
  PqsbRegistryRow,
  | "paper_verified"
  | "external_verified"
  | "state"
  | "external_verified_at"
  | "external_verifier_version"
  | "verification_count"
> & {
  paper_verified?: boolean;
  state?: PqsbRegistryState;
  external_verified?: number | boolean;
  external_verified_at?: number | null;
  external_verifier_version?: string | null;
  verification_count?: number;
};

export function normalizeRegistryRow(raw: RawRegistryRow): PqsbRegistryRow {
  const reviewStatus = normalizeReviewStatus(raw.review_status) ?? "candidate";
  const paperVerified = Boolean(Number(raw.verified));
  const externalVerified = Boolean(Number(raw.external_verified ?? 0));
  const row: PqsbRegistryRow = {
    ...raw,
    review_status: reviewStatus,
    review_note: raw.review_note ?? null,
    reviewer: raw.reviewer ?? null,
    reviewed_at: raw.reviewed_at ?? null,
    review_updated_at: raw.review_updated_at ?? null,
    paper_verified: paperVerified,
    external_verified: externalVerified,
    external_verified_at: raw.external_verified_at ?? null,
    external_verifier_version: raw.external_verifier_version ?? null,
    verification_count: Number(raw.verification_count ?? 0),
    state: "candidate",
  };
  row.state = derivePqsbState(row);
  return row;
}

export async function listPqsbRegistry(env: Env, limit = 500): Promise<PqsbRegistryRow[]> {
  const bounded = Math.max(1, Math.min(1000, Math.floor(limit) || 500));
  const res = await env.DB.prepare(
    `${REGISTRY_SELECT}
     ORDER BY
       CASE WHEN p.review_status = 'false_positive' THEN 1 ELSE 0 END,
       p.verified DESC,
       CASE WHEN p.review_status = 'under_review' THEN 0 ELSE 1 END,
       p.block_height DESC,
       p.created_at DESC
     LIMIT ?`,
  )
    .bind(bounded)
    .all<RawRegistryRow>();
  return (res.results ?? []).map(normalizeRegistryRow);
}

export async function getPqsbRegistryRow(env: Env, txid: string): Promise<PqsbRegistryRow | null> {
  const raw = await env.DB.prepare(`${REGISTRY_SELECT} WHERE p.txid = ?`)
    .bind(txid)
    .first<RawRegistryRow>();
  return raw ? normalizeRegistryRow(raw) : null;
}

export function filterPqsbRegistry(rows: PqsbRegistryRow[], filter: PqsbReviewFilter): PqsbRegistryRow[] {
  switch (filter) {
    case "all":
      return rows;
    case "candidate":
      return rows.filter((row) => row.state === "candidate");
    case "under_review":
      return rows.filter((row) => row.review_status === "under_review" && row.state !== "false_positive");
    case "false_positive":
      return rows.filter((row) => row.state === "false_positive");
    case "paper_verified":
      return rows.filter((row) => row.paper_verified && row.state !== "false_positive");
    case "externally_verified":
      return rows.filter((row) => row.external_verified && row.state !== "false_positive");
    case "active":
    default:
      return rows.filter((row) => row.state !== "false_positive");
  }
}

export function summarizePqsbRegistry(rows: PqsbRegistryRow[]): PqsbStats {
  const active = rows.filter((row) => row.state !== "false_positive");
  // These are independent dimensions: a paper row can also be externally
  // verified, and a paper/external row can be under manual review.
  const paperVerified = active.filter((row) => row.paper_verified).length;
  const externallyVerified = active.filter((row) => row.external_verified).length;
  const candidates = active.filter((row) => row.state === "candidate").length;
  return {
    total: active.length,
    activeTotal: active.length,
    registryTotal: rows.length,
    verified: paperVerified,
    paperVerified,
    externallyVerified,
    candidates,
    underReview: active.filter((row) => row.review_status === "under_review").length,
    falsePositives: rows.length - active.length,
  };
}

export async function getPqsbReviewStats(env: Env): Promise<PqsbStats> {
  return summarizePqsbRegistry(await listPqsbRegistry(env, 1000));
}

/** The one mutation shape used by the admin endpoint; callers bind these values. */
export function buildReviewTransition(
  status: PqsbReviewStatus,
  note: string | null,
  reviewer: string | null,
  now = nowSeconds(),
): PqsbReviewFields {
  return {
    review_status: status,
    review_note: note,
    reviewer,
    reviewed_at: now,
    review_updated_at: now,
  };
}

export interface ReviewMutationInput {
  txid: string;
  status: PqsbReviewStatus;
  note: string | null;
  reviewer: string | null;
}

function validateOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
  multiline: boolean,
): { ok: true; value: string | null } | { ok: false; detail: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, detail: `${field} must be a string` };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > maxLength) {
    return { ok: false, detail: `${field} must be at most ${maxLength} characters` };
  }
  const forbidden = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/ : /[\u0000-\u001f\u007f]/;
  if (forbidden.test(trimmed)) return { ok: false, detail: `${field} contains control characters` };
  return { ok: true, value: trimmed };
}

export function validateReviewMutation(input: unknown): ReviewMutationInput | { error: string } {
  if (!isRecord(input)) return { error: "JSON body must be an object" };
  const allowed = new Set(["txid", "status", "review_status", "note", "reviewer"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { error: `Unknown field: ${key}` };
  }
  const txid = normalizeTxid(input.txid);
  if (!txid) return { error: "txid must be a 64-character hexadecimal transaction id" };
  if (input.status !== undefined && input.review_status !== undefined && input.status !== input.review_status) {
    return { error: "status and review_status must match when both are provided" };
  }
  const status = normalizeReviewStatus(input.status ?? input.review_status);
  if (!status) return { error: "status must be candidate, under_review, or false_positive" };
  const note = validateOptionalText(input.note, "note", 2_000, true);
  if (!note.ok) return { error: note.detail };
  const reviewer = validateOptionalText(input.reviewer, "reviewer", 100, false);
  if (!reviewer.ok) return { error: reviewer.detail };
  return {
    txid,
    status,
    note: note.value,
    reviewer: reviewer.value ?? "admin",
  };
}

export function adminTokenMatches(presented: string, expected: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(presented);
  const b = encoder.encode(expected);
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    difference |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
  }
  return difference === 0;
}

export function checkPqsbAdmin(
  request: Request,
  env: Env,
): { ok: true } | { ok: false; response: Response } {
  const expected = env.PQSB_ADMIN_TOKEN;
  if (!expected) {
    return {
      ok: false,
      response: errorResponse(
        503,
        "Admin Not Configured",
        "PQSB_ADMIN_TOKEN is not set; review mutations are disabled.",
      ),
    };
  }
  const presented =
    request.headers.get(PQSB_ADMIN_HEADER) ??
    request.headers.get("pqsb_admin_token") ??
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    null;
  if (!presented) {
    return {
      ok: false,
      response: errorResponse(401, "Unauthorized", `Provide the ${PQSB_ADMIN_HEADER} header.`),
    };
  }
  if (!adminTokenMatches(presented, expected)) {
    return { ok: false, response: errorResponse(403, "Forbidden", "Invalid PQSB admin token.") };
  }
  return { ok: true };
}

export interface QsbVerifierConfiguration {
  configured: boolean;
  reason: string | null;
}

export function validateQsbVerifierUrl(
  raw: string | undefined,
): { ok: true; url: string } | { ok: false; reason: string } {
  if (!raw || !raw.trim()) return { ok: false, reason: "QSB_VERIFIER_URL is not configured" };
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "QSB_VERIFIER_URL must be a valid HTTPS URL" };
  }
  if (url.username || url.password || url.hash) {
    return { ok: false, reason: "QSB_VERIFIER_URL must not contain credentials or a fragment" };
  }
  if (url.protocol === "https:") {
    if (!url.hostname) return { ok: false, reason: "QSB_VERIFIER_URL must include a host" };
    return { ok: true, url: url.toString() };
  }
  if (url.protocol === "http:") {
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      return { ok: true, url: url.toString() };
    }
    return { ok: false, reason: "QSB_VERIFIER_URL may use HTTP only for localhost" };
  }
  return { ok: false, reason: "QSB_VERIFIER_URL must use HTTPS (HTTP is allowed only for localhost)" };
}

export function getQsbVerifierConfiguration(env: Env): QsbVerifierConfiguration {
  const parsed = validateQsbVerifierUrl(env.QSB_VERIFIER_URL);
  if (!parsed.ok) return { configured: false, reason: parsed.reason };
  return { configured: true, reason: null };
}

export interface QsbVerifierPayload {
  txid: string;
  verified: boolean;
  version: string | null;
  evidence: unknown;
  message: unknown;
}

export function validateQsbVerifierPayload(
  payload: unknown,
  expectedTxid: string,
):
  | { ok: true; value: QsbVerifierPayload }
  | { ok: false; kind: "txid_mismatch" | "invalid_response"; detail: string } {
  if (!isRecord(payload)) return { ok: false, kind: "invalid_response", detail: "verifier response must be a JSON object" };
  const txid = normalizeTxid(payload.txid);
  if (!txid) return { ok: false, kind: "invalid_response", detail: "verifier response txid is missing or invalid" };
  if (txid !== expectedTxid.toLowerCase()) {
    return { ok: false, kind: "txid_mismatch", detail: "verifier response txid does not match the request" };
  }
  if (typeof payload.verified !== "boolean") {
    return { ok: false, kind: "invalid_response", detail: "verifier response verified must be a boolean" };
  }

  const hasVersion = Object.prototype.hasOwnProperty.call(payload, "version");
  const hasVerifierVersion = Object.prototype.hasOwnProperty.call(payload, "verifierVersion");
  if (hasVersion && hasVerifierVersion && payload.version !== payload.verifierVersion) {
    return { ok: false, kind: "invalid_response", detail: "verifier returned conflicting version fields" };
  }
  const rawVersion = hasVersion ? payload.version : hasVerifierVersion ? payload.verifierVersion : null;
  if (rawVersion !== null && rawVersion !== undefined) {
    if (typeof rawVersion !== "string" || !rawVersion.trim() || rawVersion.length > 200) {
      return { ok: false, kind: "invalid_response", detail: "verifier version must be a short string" };
    }
  }
  const version = typeof rawVersion === "string" ? rawVersion.trim() : null;

  const hasError = Object.prototype.hasOwnProperty.call(payload, "error") && payload.error !== null;
  if (payload.verified === true && hasError) {
    return { ok: false, kind: "invalid_response", detail: "verified response unexpectedly contains an error" };
  }
  const message = Object.prototype.hasOwnProperty.call(payload, "error")
    ? payload.error
    : Object.prototype.hasOwnProperty.call(payload, "message")
      ? payload.message
      : null;

  return {
    ok: true,
    value: {
      txid,
      verified: payload.verified,
      version,
      evidence: Object.prototype.hasOwnProperty.call(payload, "evidence") ? payload.evidence : null,
      message,
    },
  };
}

export type QsbVerifierCallResult =
  | { ok: true; value: QsbVerifierPayload }
  | {
      ok: false;
      kind: "timeout" | "http" | "network" | "invalid_response" | "txid_mismatch";
      error: Record<string, unknown>;
    };

export interface QsbVerifierCallOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("response_too_large");
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("response_too_large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let used = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    used += chunk.byteLength;
    if (used > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("response_too_large");
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(used);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

class VerifierTimeoutError extends Error {}

export async function callQsbVerifier(
  endpoint: string,
  token: string | undefined,
  payload: { txid: string; rawHex: string },
  options: QsbVerifierCallOptions = {},
): Promise<QsbVerifierCallResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1, options.timeoutMs ?? QSB_VERIFIER_TIMEOUT_MS);
  const maxBytes = Math.max(1024, options.maxResponseBytes ?? QSB_VERIFIER_MAX_RESPONSE_BYTES);
  const controller = new AbortController();
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "user-agent": "pqsb-explorer/0.1 (qsb2 verification client)",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  // Race the whole request, not just fetch(), so a stalled body read or a
  // non-compliant fetch implementation still gets a bounded wait.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new VerifierTimeoutError(`qsb2 verifier timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });

  const operation = (async (): Promise<QsbVerifierCallResult> => {
    try {
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({ txid: payload.txid, network: "mainnet", rawHex: payload.rawHex }),
          redirect: "error",
          signal: controller.signal,
        });
      } catch (err) {
        const timedOut = controller.signal.aborted || (err instanceof Error && err.name === "AbortError");
        return {
          ok: false,
          kind: timedOut ? "timeout" : "network",
          error: {
            kind: timedOut ? "timeout" : "network",
            detail: timedOut ? `qsb2 verifier timed out after ${timeoutMs} ms` : String(err),
          },
        };
      }

      if (!response.ok) {
        let detail = "";
        try {
          detail = (await readBoundedResponseText(response, Math.min(maxBytes, 8192))).slice(0, 500);
        } catch (err) {
          if (err instanceof VerifierTimeoutError) throw err;
          detail = "response body unavailable or too large";
        }
        return {
          ok: false,
          kind: "http",
          error: { kind: "http", status: response.status, detail: detail || response.statusText },
        };
      }

      let text: string;
      try {
        text = await readBoundedResponseText(response, maxBytes);
      } catch (err) {
        if (err instanceof VerifierTimeoutError) throw err;
        return {
          ok: false,
          kind: "invalid_response",
          error: {
            kind: "invalid_response",
            detail: `verifier response exceeds ${maxBytes} bytes or could not be read`,
          },
        };
      }
      let payloadJson: unknown;
      try {
        payloadJson = JSON.parse(text) as unknown;
      } catch {
        return {
          ok: false,
          kind: "invalid_response",
          error: { kind: "invalid_response", detail: "verifier response is not valid JSON" },
        };
      }
      const validated = validateQsbVerifierPayload(payloadJson, payload.txid);
      if (!validated.ok) {
        return { ok: false, kind: validated.kind, error: { kind: validated.kind, detail: validated.detail } };
      }
      return { ok: true, value: validated.value };
    } catch (err) {
      const timedOut =
        err instanceof VerifierTimeoutError ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError");
      return {
        ok: false,
        kind: timedOut ? "timeout" : "network",
        error: {
          kind: timedOut ? "timeout" : "network",
          detail: timedOut ? `qsb2 verifier timed out after ${timeoutMs} ms` : String(err),
        },
      };
    }
  })();

  try {
    return await Promise.race([operation, timeoutPromise]);
  } catch (err) {
    const timedOut = err instanceof VerifierTimeoutError;
    return {
      ok: false,
      kind: timedOut ? "timeout" : "network",
      error: { kind: timedOut ? "timeout" : "network", detail: String(err) },
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function insertVerification(
  env: Env,
  txid: string,
  status: "verified" | "not_verified" | "error" | "timeout",
  verifierVersion: string | null,
  evidence: unknown,
  error: unknown,
  createdAt = nowSeconds(),
): Promise<number> {
  const result = await env.DB.prepare(
    `INSERT INTO pqsb_verifications
       (txid, method, status, verifier_version, evidence_json, error_json, created_at)
     VALUES (?, 'qsb2', ?, ?, ?, ?, ?)`,
  )
    .bind(
      txid,
      status,
      verifierVersion,
      evidence === null || evidence === undefined ? null : JSON.stringify(evidence),
      error === null || error === undefined ? null : JSON.stringify(error),
      createdAt,
    )
    .run();
  return Number(result.meta?.last_row_id ?? 0);
}

async function verificationHistory(env: Env, txid: string): Promise<PqsbVerification[]> {
  const res = await env.DB.prepare(
    `SELECT id, txid, method, status, verifier_version, evidence_json, error_json, created_at
     FROM pqsb_verifications
     WHERE txid = ?
     ORDER BY created_at DESC, id DESC`,
  )
    .bind(txid)
    .all<PqsbVerificationRow>();
  return (res.results ?? []).map((row) => ({
    id: row.id,
    txid: row.txid,
    method: row.method,
    status: row.status,
    verifier_version: row.verifier_version,
    evidence: parseJson(row.evidence_json),
    error: parseJson(row.error_json),
    created_at: row.created_at,
  }));
}

async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, `JSON body exceeds ${maxBytes} bytes`);
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes + 1);
  let used = 0;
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
  const text = new TextDecoder().decode(bytes.subarray(0, used));
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

async function handleReviewMutation(request: Request, env: Env): Promise<Response> {
  const auth = checkPqsbAdmin(request, env);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await readJsonBody(request, 16_384);
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err.status, "Bad Request", err.message);
    throw err;
  }
  const input = validateReviewMutation(body);
  if ("error" in input) return errorResponse(400, "Bad Request", input.error);

  const existing = await getPqsbRegistryRow(env, input.txid);
  if (!existing) return errorResponse(404, "Not Found", "Transaction is not in the PQSB registry.");

  const transition = buildReviewTransition(input.status, input.note, input.reviewer);
  await env.DB.prepare(
    `UPDATE pqsb_tx
     SET review_status = ?, review_note = ?, reviewer = ?, reviewed_at = ?, review_updated_at = ?
     WHERE txid = ?`,
  )
    .bind(
      transition.review_status,
      transition.review_note,
      transition.reviewer,
      transition.reviewed_at,
      transition.review_updated_at,
      input.txid,
    )
    .run();

  const item = await getPqsbRegistryRow(env, input.txid);
  return json({ ok: true, item, state: item?.state ?? input.status });
}

async function handleExternalVerify(request: Request, env: Env): Promise<Response> {
  const auth = checkPqsbAdmin(request, env);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await readJsonBody(request, 4_096);
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err.status, "Bad Request", err.message);
    throw err;
  }
  if (!isRecord(body)) return errorResponse(400, "Bad Request", "JSON body must be an object");
  const allowed = new Set(["txid"]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      return errorResponse(
        400,
        "Bad Request",
        key === "url" ? "The verifier URL is configured server-side and cannot be supplied." : `Unknown field: ${key}`,
      );
    }
  }
  const txid = normalizeTxid(body.txid);
  if (!txid) return errorResponse(400, "Bad Request", "txid must be a 64-character hexadecimal transaction id");

  const config = validateQsbVerifierUrl(env.QSB_VERIFIER_URL);
  if (!config.ok) {
    return json(
      {
        error: "Verifier Not Configured",
        detail: `${config.reason}; the heuristic/paper status is unchanged.`,
        configured: false,
      },
      503,
    );
  }

  const existing = await getPqsbRegistryRow(env, txid);
  if (!existing) return errorResponse(404, "Not Found", "Transaction is not in the PQSB registry.");

  let rawHex: string;
  try {
    const rawResponse = await esplora(`/tx/${txid}/hex`, 3600, "mainnet");
    rawHex = (await upstreamText(rawResponse)).trim().toLowerCase();
    if (!/^[0-9a-f]+$/.test(rawHex) || rawHex.length % 2 !== 0 || rawHex.length < 20 || rawHex.length > 8_000_000) {
      throw new HttpError(502, "Esplora returned an invalid raw transaction");
    }
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 502;
    const error = {
      kind: "raw_tx",
      detail: err instanceof Error ? err.message : String(err),
    };
    await insertVerification(env, txid, "error", null, null, error);
    return errorResponse(status, "Raw Transaction Unavailable", error.detail);
  }

  const result = await callQsbVerifier(config.url, env.QSB_VERIFIER_TOKEN, { txid, rawHex });

  if (!result.ok) {
    const status = result.kind === "timeout" ? "timeout" : "error";
    const id = await insertVerification(env, txid, status, null, null, result.error);
    return json(
      {
        error: result.kind === "timeout" ? "Verifier Timeout" : "Verifier Error",
        detail:
          result.error.detail ??
          "The qsb2 verifier did not return a usable result; heuristic status is unchanged.",
        verificationId: id || null,
        kind: result.kind,
      },
      result.kind === "timeout" ? 504 : 502,
    );
  }

  const verificationStatus = result.value.verified ? "verified" : "not_verified";
  const id = await insertVerification(
    env,
    txid,
    verificationStatus,
    result.value.version,
    result.value.evidence,
    result.value.message,
  );
  const item = await getPqsbRegistryRow(env, txid);
  return json({
    ok: true,
    externalVerified: item?.external_verified === true,
    currentResult: result.value.verified ? "verified" : "not_verified",
    state: item?.state ?? existing.state,
    verification: {
      id: id || null,
      txid,
      method: "qsb2",
      status: verificationStatus,
      verifier_version: result.value.version,
      evidence: result.value.evidence,
      error: result.value.message,
      created_at: nowSeconds(),
    },
    item,
  });
}

/** Handle review/admin/verification routes; null means the caller should 404. */
export async function handlePqsbReviewApi(
  env: Env,
  rest: string[],
  url: URL,
  request: Request,
): Promise<Response | null> {
  const sub = rest[0] ?? "";

  if (sub === "review") {
    const arg = rest[1] ?? "";
    const extra = rest[2] ?? "";

    if (arg === "config") {
      if (rest.length > 2) return errorResponse(404, "Not Found", "Unknown review endpoint");
      if (request.method !== "GET") return errorResponse(405, "Method Not Allowed", "GET required");
      return json({
        network: "mainnet",
        adminConfigured: Boolean(env.PQSB_ADMIN_TOKEN),
        verifier: getQsbVerifierConfiguration(env),
        adminHeader: PQSB_ADMIN_HEADER,
        paperVerification: "paper-verified is a source label and never implies qsb2 execution",
        externalVerification: "only a valid qsb2 sidecar response with verified:true is externally verified",
      });
    }

    if (!arg) {
      if (request.method !== "GET") return errorResponse(405, "Method Not Allowed", "GET required");
      const rawFilter = url.searchParams.get("status") ?? "active";
      if (!isPqsbReviewFilter(rawFilter)) {
        return errorResponse(400, "Bad Request", `status must be one of: ${REVIEW_FILTERS.join(", ")}`);
      }
      const rawLimit = url.searchParams.get("limit");
      if (rawLimit !== null && !/^\d+$/.test(rawLimit)) {
        return errorResponse(400, "Bad Request", "limit must be an integer from 1 to 250");
      }
      const limit = rawLimit === null ? 100 : Number(rawLimit);
      if (limit < 1 || limit > 250) {
        return errorResponse(400, "Bad Request", "limit must be an integer from 1 to 250");
      }
      const all = await listPqsbRegistry(env, 1000);
      const items = filterPqsbRegistry(all, rawFilter).slice(0, limit);
      return json({
        network: "mainnet",
        filter: rawFilter,
        count: items.length,
        items,
      });
    }

    const txid = normalizeTxid(arg);
    if (!txid) return errorResponse(400, "Bad Request", "txid must be a 64-character hexadecimal transaction id");
    if (request.method !== "GET") return errorResponse(405, "Method Not Allowed", "GET required");
    const item = await getPqsbRegistryRow(env, txid);
    if (!item) return errorResponse(404, "Not Found", "Transaction is not in the PQSB registry.");
    const history = await verificationHistory(env, txid);
    if (extra === "verifications") return json({ txid, items: history });
    if (extra) return errorResponse(404, "Not Found", "Unknown review endpoint");
    return json({ txid, item, state: item.state, verifications: history });
  }

  if (sub === "admin") {
    if (rest[1] === "review") {
      if (rest.length > 2) return errorResponse(404, "Not Found", "Unknown admin endpoint");
      if (request.method !== "POST") return errorResponse(405, "Method Not Allowed", "POST required");
      return handleReviewMutation(request, env);
    }
    if (rest[1] === "verify") {
      if (rest.length > 2) return errorResponse(404, "Not Found", "Unknown admin endpoint");
      if (request.method !== "POST") return errorResponse(405, "Method Not Allowed", "POST required");
      return handleExternalVerify(request, env);
    }
    return errorResponse(404, "Not Found", "Unknown admin endpoint");
  }

  if (sub === "tx" && rest[2] === "verifications") {
    if (rest.length > 3) return errorResponse(404, "Not Found", "Unknown verification endpoint");
    if (request.method !== "GET") return errorResponse(405, "Method Not Allowed", "GET required");
    const txid = normalizeTxid(rest[1]);
    if (!txid) return errorResponse(400, "Bad Request", "txid must be a 64-character hexadecimal transaction id");
    const item = await getPqsbRegistryRow(env, txid);
    if (!item) return errorResponse(404, "Not Found", "Transaction is not in the PQSB registry.");
    return json({ txid, items: await verificationHistory(env, txid) });
  }

  return null;
}