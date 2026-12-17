import { getPqsbRegistryRow } from "./pqsbReview";
import {
  buildAddressContext,
  buildBlockContext,
  buildPqsbContext,
  buildQuestionPrompt,
  buildSavantCacheKey,
  buildTransactionContext,
  hashSavantQuestion,
  isSavantScope,
  normalizeSavantSubject,
  SAVANT_CONTEXT_VERSION,
  validateSavantQuestion,
  type SavantContext,
  type SavantEvidence,
  type SavantScope,
  type SavantTask,
} from "./savantContext";
import { esplora, HttpError, upstreamJson, upstreamText, type Network } from "./upstream";
import type { Env, EsploraBlock, EsploraTx } from "./types";
import {
  clampQuotaNumber,
  consumeFixedWindowQuota,
  pruneRateLimitWindows,
  quotaSubject,
} from "./quota";

const DEFAULT_MODEL = "subq-savant-1.4";
const DEFAULT_BASE = "https://api.subq.ai/v1";
const MAX_AI_RESPONSE_BYTES = 2_000_000;
const MAX_AI_TEXT_CHARS = 100_000;

export const SAVANT_QUOTA_DEFAULTS = {
  askPerIp: 30,
  askWindowSeconds: 60 * 60,
  generationPerIp: 12,
  generationWindowSeconds: 60 * 60,
  refreshPerIp: 3,
  refreshWindowSeconds: 24 * 60 * 60,
} as const;

export const SAVANT_CACHE_LIMITS = {
  /** Hard cap on all cache rows; oldest rows are pruned first. */
  maxRows: 5_000,
  /** Hard cap on question/answer rows. */
  maxAnswerRows: 2_000,
  /** Hard cap on distinct question rows for one scope/network/subject. */
  maxAnswersPerSubject: 50,
  /** Answer rows expire even when the cache is below its row cap. */
  answerRetentionSeconds: 30 * 24 * 60 * 60,
  /** Maximum work per prune call so a write cannot trigger an unbounded delete. */
  pruneBatchSize: 1_000,
  maxEvidenceJsonChars: 300_000,
} as const;

export interface SavantQuotaOptions {
  /** Caller identity from CF-Connecting-IP (the index passes requestClientIp). */
  clientIp?: string;
  /** Unix seconds, injectable for deterministic tests. */
  now?: number;
}

export interface SavantCacheRow {
  cache_key: string;
  scope: SavantScope;
  network: Network;
  subject: string;
  context_version: number;
  task: SavantTask;
  question_hash: string;
  model: string;
  content: string;
  evidence_json: string | null;
  prompt_chars: number;
  created_at: number;
}

export interface SavantExplainResult {
  scope: SavantScope;
  subject: string;
  network: Network;
  contextVersion: number;
  explanation: string;
  model: string;
  cached: boolean;
  promptChars: number;
  evidence: SavantEvidence | null;
  truncated: boolean;
  createdAt?: number;
}

export interface SavantAnswerResult {
  scope: SavantScope;
  subject: string;
  network: Network;
  contextVersion: number;
  question: string;
  answer: string;
  model: string;
  cached: boolean;
  promptChars: number;
  evidence: SavantEvidence | null;
  truncated: boolean;
}

export interface SavantEvidenceResult {
  scope: SavantScope;
  subject: string;
  network: Network;
  contextVersion: number;
  evidence: SavantEvidence;
  promptChars: number;
  truncated: boolean;
}

export function parseSavantScope(raw: string | null | undefined): SavantScope | null {
  const value = (raw ?? "").trim();
  return isSavantScope(value) ? value : null;
}

function requireSubject(scope: SavantScope, raw: string): string {
  const subject = normalizeSavantSubject(scope, raw);
  if (!subject) {
    const expected =
      scope === "address" ? "a valid address" : scope === "block" ? "a block height or 64-character hash" : "a 64-character txid";
    throw new HttpError(400, `${scope} subject must be ${expected}`);
  }
  return subject;
}

function cacheKeyFor(
  scope: SavantScope,
  subject: string,
  network: Network,
  task: SavantTask,
  questionHash = "",
): string {
  return buildSavantCacheKey({
    scope,
    network,
    subject,
    contextVersion: SAVANT_CONTEXT_VERSION,
    task,
    questionHash,
  });
}

function parseEvidence(raw: string | null): SavantEvidence | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SavantEvidence;
    return parsed && typeof parsed === "object" && parsed.scope ? parsed : null;
  } catch {
    return null;
  }
}

async function readCacheRow(env: Env, cacheKey: string): Promise<SavantCacheRow | null> {
  return await env.DB.prepare(
    `SELECT cache_key, scope, network, subject, context_version, task, question_hash,
            model, content, evidence_json, prompt_chars, created_at
     FROM ai_savant_cache
     WHERE cache_key = ? AND context_version = ?`,
  )
    .bind(cacheKey, SAVANT_CONTEXT_VERSION)
    .first<SavantCacheRow>();
}

export interface SavantCachePruneOptions {
  answerRetentionSeconds?: number;
  maxRows?: number;
  maxAnswerRows?: number;
  maxAnswersPerSubject?: number;
  batchSize?: number;
}

function quotaConfig(env: Env) {
  return {
    askLimit: clampQuotaNumber(env.SAVANT_ASK_IP_LIMIT, SAVANT_QUOTA_DEFAULTS.askPerIp, 1_000),
    askWindow: clampQuotaNumber(
      env.SAVANT_ASK_IP_WINDOW_SECONDS,
      SAVANT_QUOTA_DEFAULTS.askWindowSeconds,
      7 * 24 * 60 * 60,
    ),
    generationLimit: clampQuotaNumber(
      env.SAVANT_GENERATION_IP_LIMIT,
      SAVANT_QUOTA_DEFAULTS.generationPerIp,
      1_000,
    ),
    generationWindow: clampQuotaNumber(
      env.SAVANT_GENERATION_IP_WINDOW_SECONDS,
      SAVANT_QUOTA_DEFAULTS.generationWindowSeconds,
      7 * 24 * 60 * 60,
    ),
    refreshLimit: clampQuotaNumber(
      env.SAVANT_REFRESH_IP_LIMIT,
      SAVANT_QUOTA_DEFAULTS.refreshPerIp,
      1_000,
    ),
    refreshWindow: clampQuotaNumber(
      env.SAVANT_REFRESH_IP_WINDOW_SECONDS,
      SAVANT_QUOTA_DEFAULTS.refreshWindowSeconds,
      7 * 24 * 60 * 60,
    ),
  };
}

async function enforceSavantQuota(
  env: Env,
  action: "explain" | "ask",
  refresh: boolean,
  options: SavantQuotaOptions,
): Promise<void> {
  const config = quotaConfig(env);
  const now = Math.max(0, Math.floor(options.now ?? Date.now() / 1000));
  const ip = options.clientIp?.trim() || "unknown";
  const checks: { bucket: string; limit: number; windowSeconds: number; label: string }[] = [];
  // The strictest/most explicit quota is checked first so a denied refresh
  // does not consume the broader ask/generation allowance.
  if (refresh) {
    checks.push({
      bucket: "savant-refresh",
      limit: config.refreshLimit,
      windowSeconds: config.refreshWindow,
      label: "refresh",
    });
  }
  if (action === "ask") {
    checks.push({
      bucket: "savant-ask",
      limit: config.askLimit,
      windowSeconds: config.askWindow,
      label: "question",
    });
  }
  checks.push({
    bucket: "savant-generation",
    limit: config.generationLimit,
    windowSeconds: config.generationWindow,
    label: "generation",
  });
  for (const check of checks) {
    const result = await consumeFixedWindowQuota(env, {
      bucket: check.bucket,
      subject: quotaSubject(check.bucket, ip),
      limit: check.limit,
      windowSeconds: check.windowSeconds,
      now,
    });
    if (!result.allowed) {
      throw new HttpError(
        429,
        `Anonymous Savant ${check.label} quota exceeded; retry in ${result.retryAfter} seconds`,
        { "Retry-After": String(result.retryAfter) },
      );
    }
  }
  await pruneRateLimitWindows(env, now).catch(() => 0);
}

/**
 * Bound the Q&A cache by age, per-subject count, task count and total rows.
 * Every delete is limited so a public write cannot trigger an unbounded prune.
 */
export async function pruneSavantCache(
  env: Env,
  now = Math.floor(Date.now() / 1000),
  options: SavantCachePruneOptions = {},
): Promise<number> {
  const at = Math.max(0, Math.floor(now));
  const batch = Math.max(
    1,
    Math.min(SAVANT_CACHE_LIMITS.pruneBatchSize, Math.floor(options.batchSize ?? 1_000)),
  );
  const answerRetention = Math.max(
    0,
    Math.floor(options.answerRetentionSeconds ?? SAVANT_CACHE_LIMITS.answerRetentionSeconds),
  );
  const maxRows = Math.max(0, Math.floor(options.maxRows ?? SAVANT_CACHE_LIMITS.maxRows));
  const maxAnswerRows = Math.max(
    0,
    Math.floor(options.maxAnswerRows ?? SAVANT_CACHE_LIMITS.maxAnswerRows),
  );
  const maxPerSubject = Math.max(
    0,
    Math.floor(options.maxAnswersPerSubject ?? SAVANT_CACHE_LIMITS.maxAnswersPerSubject),
  );
  let deleted = 0;
  const capDeleteLimit = 50_000;

  const oldAnswers = await env.DB.prepare(
    `DELETE FROM ai_savant_cache WHERE cache_key IN (
       SELECT cache_key FROM ai_savant_cache
       WHERE task = 'answer' AND created_at < ?
       ORDER BY created_at ASC, cache_key ASC LIMIT ?
     )`,
  )
    .bind(at - answerRetention, batch)
    .run();
  deleted += Number(oldAnswers.meta?.changes ?? 0);

  // A context-version bump is the cache invalidation boundary. Remove old
  // versions in bounded batches; they are never read as current.
  const staleVersions = await env.DB.prepare(
    `DELETE FROM ai_savant_cache WHERE cache_key IN (
       SELECT cache_key FROM ai_savant_cache
       WHERE context_version <> ?
       ORDER BY created_at ASC, cache_key ASC LIMIT ?
     )`,
  )
    .bind(SAVANT_CONTEXT_VERSION, batch)
    .run();
  deleted += Number(staleVersions.meta?.changes ?? 0);

  const perSubject = await env.DB.prepare(
    `DELETE FROM ai_savant_cache WHERE cache_key IN (
       SELECT cache_key FROM (
         SELECT cache_key,
                ROW_NUMBER() OVER (
                  PARTITION BY scope, network, subject, task
                  ORDER BY created_at DESC, cache_key DESC
                ) AS rn
         FROM ai_savant_cache
         WHERE task = 'answer'
       ) ranked
       WHERE rn > ? LIMIT ?
     )`,
  )
    .bind(maxPerSubject, capDeleteLimit)
    .run();
  deleted += Number(perSubject.meta?.changes ?? 0);

  const answerCount = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM ai_savant_cache WHERE task = 'answer'",
  ).first<{ n: number }>();
  const answerExcess = Math.max(0, Number(answerCount?.n ?? 0) - maxAnswerRows);
  if (answerExcess > 0) {
    const answerCap = await env.DB.prepare(
      `DELETE FROM ai_savant_cache WHERE cache_key IN (
         SELECT cache_key FROM ai_savant_cache
         WHERE task = 'answer'
         ORDER BY created_at DESC, cache_key DESC
         LIMIT ? OFFSET ?
       )`,
    )
      .bind(answerExcess, maxAnswerRows)
      .run();
    deleted += Number(answerCap.meta?.changes ?? 0);
  }

  const totalCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_savant_cache").first<{
    n: number;
  }>();
  const totalExcess = Math.max(0, Number(totalCount?.n ?? 0) - maxRows);
  if (totalExcess > 0) {
    const totalCap = await env.DB.prepare(
      `DELETE FROM ai_savant_cache WHERE cache_key IN (
         SELECT cache_key FROM ai_savant_cache
         ORDER BY created_at DESC, cache_key DESC
         LIMIT ? OFFSET ?
       )`,
    )
      .bind(totalExcess, maxRows)
      .run();
    deleted += Number(totalCap.meta?.changes ?? 0);
  }
  return deleted;
}

function explainFromRow(row: SavantCacheRow, cached: boolean): SavantExplainResult {
  const evidence = parseEvidence(row.evidence_json);
  return {
    scope: row.scope,
    subject: row.subject,
    network: row.network,
    contextVersion: row.context_version,
    explanation: row.content,
    model: row.model,
    cached,
    promptChars: row.prompt_chars,
    evidence,
    truncated: Boolean(evidence?.truncated),
    createdAt: row.created_at,
  };
}

function answerFromRow(row: SavantCacheRow, question: string, cached: boolean): SavantAnswerResult {
  const evidence = parseEvidence(row.evidence_json);
  return {
    scope: row.scope,
    subject: row.subject,
    network: row.network,
    contextVersion: row.context_version,
    question,
    answer: row.content,
    model: row.model,
    cached,
    promptChars: row.prompt_chars,
    evidence,
    truncated: Boolean(evidence?.truncated),
  };
}

async function writeCacheRow(env: Env, row: SavantCacheRow): Promise<void> {
  const evidenceJson =
    row.evidence_json !== null && row.evidence_json.length <= SAVANT_CACHE_LIMITS.maxEvidenceJsonChars
      ? row.evidence_json
      : null;
  await env.DB.prepare(
    `INSERT INTO ai_savant_cache
       (cache_key, scope, network, subject, context_version, task, question_hash,
        model, content, evidence_json, prompt_chars, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET
       scope = excluded.scope,
       network = excluded.network,
       subject = excluded.subject,
       context_version = excluded.context_version,
       task = excluded.task,
       question_hash = excluded.question_hash,
       model = excluded.model,
       content = excluded.content,
       evidence_json = excluded.evidence_json,
       prompt_chars = excluded.prompt_chars,
       created_at = excluded.created_at`,
  )
    .bind(
      row.cache_key,
      row.scope,
      row.network,
      row.subject,
      row.context_version,
      row.task,
      row.question_hash,
      row.model,
      row.content.slice(0, MAX_AI_TEXT_CHARS),
      evidenceJson,
      row.prompt_chars,
      row.created_at,
    )
    .run();
  await pruneSavantCache(env, row.created_at).catch(() => 0);
}

async function writeLegacyTx(env: Env, txid: string, model: string, explanation: string, createdAt: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ai_explain (txid, model, explanation, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(txid) DO UPDATE SET model = excluded.model, explanation = excluded.explanation, created_at = excluded.created_at`,
  )
    .bind(txid, model, explanation, createdAt)
    .run();
}

async function loadKnown(env: Env, txid: string, network: Network) {
  // The seeded registry is mainnet-only; never attach a mainnet row to another network.
  // Use the enriched row so paper, manual review and external qsb2 verification
  // remain separate dimensions in Savant evidence.
  return network === "mainnet" ? getPqsbRegistryRow(env, txid) : null;
}

export async function loadSavantContext(
  env: Env,
  scope: SavantScope,
  rawSubject: string,
  network: Network,
): Promise<SavantContext> {
  const subject = requireSubject(scope, rawSubject);
  if (scope === "tx") {
    const [tx, known] = await Promise.all([
      upstreamJson<EsploraTx>(await esploraTx(subject, network)),
      loadKnown(env, subject, network),
    ]);
    return buildTransactionContext(tx, known, network);
  }
  if (scope === "block") {
    const hash = /^\d+$/.test(subject)
      ? await upstreamText(await esploraBlockHeight(subject, network))
      : subject;
    const [block, txs] = await Promise.all([
      upstreamJson<EsploraBlock>(await esploraBlock(hash, network)),
      upstreamJson<EsploraTx[]>(await esploraBlockTxs(hash, network)),
    ]);
    return buildBlockContext(block, txs, network, subject);
  }
  if (scope === "address") {
    const encoded = encodeURIComponent(subject);
    const [stats, txs] = await Promise.all([
      upstreamJson<Parameters<typeof buildAddressContext>[1]>(await esploraAddress(encoded, network)),
      upstreamJson<EsploraTx[]>(await esploraAddressTxs(encoded, network)),
    ]);
    return buildAddressContext(subject, stats, txs, network);
  }
  const [tx, known] = await Promise.all([
    upstreamJson<EsploraTx>(await esploraTx(subject, network)),
    loadKnown(env, subject, network),
  ]);
  return buildPqsbContext(tx, known, network);
}

// Small wrappers keep all Esplora paths in one place and make the network
// argument explicit at every call site.
function esploraTx(txid: string, network: Network): Promise<Response> {
  return esplora(`/tx/${txid}`, 30, network);
}
function esploraBlockHeight(height: string, network: Network): Promise<Response> {
  return esplora(`/block-height/${height}`, 3600, network);
}
function esploraBlock(hash: string, network: Network): Promise<Response> {
  return esplora(`/block/${hash}`, 60, network);
}
function esploraBlockTxs(hash: string, network: Network): Promise<Response> {
  return esplora(`/block/${hash}/txs`, 300, network);
}
function esploraAddress(address: string, network: Network): Promise<Response> {
  return esplora(`/address/${address}`, 60, network);
}
function esploraAddressTxs(address: string, network: Network): Promise<Response> {
  return esplora(`/address/${address}/txs`, 60, network);
}

export async function getSavantEvidence(
  env: Env,
  rawScope: string,
  rawSubject: string,
  network: Network,
): Promise<SavantEvidenceResult> {
  const scope = parseSavantScope(rawScope);
  if (!scope) throw new HttpError(400, "scope must be tx, block, address or pqsb");
  const context = await loadSavantContext(env, scope, rawSubject, network);
  return {
    scope,
    subject: context.subject,
    network,
    contextVersion: SAVANT_CONTEXT_VERSION,
    evidence: context.evidence,
    promptChars: context.prompt.promptChars,
    truncated: context.evidence.truncated,
  };
}

export async function getCachedSavantExplanation(
  env: Env,
  rawScope: string,
  rawSubject: string,
  network: Network,
): Promise<SavantExplainResult | null> {
  const scope = parseSavantScope(rawScope);
  if (!scope) throw new HttpError(400, "scope must be tx, block, address or pqsb");
  const subject = requireSubject(scope, rawSubject);
  const row = await readCacheRow(env, cacheKeyFor(scope, subject, network, "explain"));
  return row ? explainFromRow(row, true) : null;
}

export async function getCachedSavantAnswer(
  env: Env,
  rawScope: string,
  rawSubject: string,
  rawQuestion: string,
  network: Network,
): Promise<SavantAnswerResult | null> {
  const scope = parseSavantScope(rawScope);
  if (!scope) throw new HttpError(400, "scope must be tx, block, address or pqsb");
  const subject = requireSubject(scope, rawSubject);
  let question: string;
  try {
    question = validateSavantQuestion(rawQuestion);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const questionHash = hashSavantQuestion(question);
  const row = await readCacheRow(env, cacheKeyFor(scope, subject, network, "answer", questionHash));
  return row ? answerFromRow(row, question, true) : null;
}

async function readCappedResponse(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    total += chunk.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(502, "SubQ API response exceeded the size limit");
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function callSavant(
  env: Env,
  prompt: { system: string; user: string },
  maxTokens: number,
): Promise<string> {
  if (!env.SUBQ_API_KEY) {
    throw new HttpError(
      503,
      "AI is not configured. Set the SUBQ_API_KEY secret (`npx wrangler secret put SUBQ_API_KEY`) and redeploy.",
    );
  }
  const model = env.SUBQ_MODEL ?? DEFAULT_MODEL;
  const base = (env.SUBQ_API_BASE ?? DEFAULT_BASE).replace(/\/$/, "");
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.SUBQ_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      max_tokens: maxTokens,
      reasoning_effort: "low",
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const raw = await readCappedResponse(res, MAX_AI_RESPONSE_BYTES);
  if (!res.ok) {
    throw new HttpError(502, `SubQ API returned ${res.status}: ${raw.slice(0, 300)}`);
  }
  let data: { choices?: { message?: { content?: unknown } }[] };
  try {
    data = JSON.parse(raw) as { choices?: { message?: { content?: unknown } }[] };
  } catch {
    throw new HttpError(502, "SubQ API returned invalid JSON");
  }
  const content = data.choices?.[0]?.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part) => (part as { text?: string }).text ?? "").join("")
        : "";
  if (!text.trim()) throw new HttpError(502, "SubQ API returned no text");
  if (text.length > MAX_AI_TEXT_CHARS) {
    throw new HttpError(502, "SubQ API answer exceeded the text size limit");
  }
  return text;
}

export async function explainSavantScope(
  env: Env,
  rawScope: string,
  rawSubject: string,
  network: Network,
  refresh: boolean,
  options: SavantQuotaOptions = {},
): Promise<SavantExplainResult> {
  const scope = parseSavantScope(rawScope);
  if (!scope) throw new HttpError(400, "scope must be tx, block, address or pqsb");
  const subject = requireSubject(scope, rawSubject);
  const cacheKey = cacheKeyFor(scope, subject, network, "explain");
  if (!refresh) {
    const cached = await readCacheRow(env, cacheKey);
    if (cached) return explainFromRow(cached, true);
  }

  await enforceSavantQuota(env, "explain", refresh, options);
  const context = await loadSavantContext(env, scope, subject, network);
  const model = env.SUBQ_MODEL ?? DEFAULT_MODEL;
  const explanation = await callSavant(env, context.prompt, 2_000);
  const now = Math.max(0, Math.floor(options.now ?? Date.now() / 1000));
  const row: SavantCacheRow = {
    cache_key: cacheKey,
    scope,
    network,
    subject,
    context_version: SAVANT_CONTEXT_VERSION,
    task: "explain",
    question_hash: "",
    model,
    content: explanation,
    evidence_json: JSON.stringify(context.evidence),
    prompt_chars: context.prompt.promptChars,
    created_at: now,
  };
  await writeCacheRow(env, row);
  // Keep the original tx cache table warm for older clients. It is never read
  // as a current Savant result because it has no context-version column.
  if (scope === "tx" && network === "mainnet") {
    await writeLegacyTx(env, subject, model, explanation, now);
  }
  return explainFromRow(row, false);
}

export async function answerSavantQuestion(
  env: Env,
  rawScope: string,
  rawSubject: string,
  rawQuestion: string,
  network: Network,
  refresh = false,
  options: SavantQuotaOptions = {},
): Promise<SavantAnswerResult> {
  const scope = parseSavantScope(rawScope);
  if (!scope) throw new HttpError(400, "scope must be tx, block, address or pqsb");
  const subject = requireSubject(scope, rawSubject);
  let question: string;
  try {
    question = validateSavantQuestion(rawQuestion);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const questionHash = hashSavantQuestion(question);
  const cacheKey = cacheKeyFor(scope, subject, network, "answer", questionHash);
  if (!refresh) {
    const cached = await readCacheRow(env, cacheKey);
    if (cached) return answerFromRow(cached, question, true);
  }

  await enforceSavantQuota(env, "ask", refresh, options);
  const context = await loadSavantContext(env, scope, subject, network);
  const prompt = buildQuestionPrompt(context, question);
  const model = env.SUBQ_MODEL ?? DEFAULT_MODEL;
  const answer = await callSavant(env, prompt, 1_400);
  const now = Math.max(0, Math.floor(options.now ?? Date.now() / 1000));
  const row: SavantCacheRow = {
    cache_key: cacheKey,
    scope,
    network,
    subject,
    context_version: SAVANT_CONTEXT_VERSION,
    task: "answer",
    question_hash: questionHash,
    model,
    content: answer,
    evidence_json: JSON.stringify(context.evidence),
    prompt_chars: prompt.promptChars,
    created_at: now,
  };
  await writeCacheRow(env, row);
  return answerFromRow(row, question, false);
}

export function savantConfigured(env: Env): { configured: boolean; model: string } {
  return { configured: Boolean(env.SUBQ_API_KEY), model: env.SUBQ_MODEL ?? DEFAULT_MODEL };
}