import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { Env } from "../worker/types";
import {
  consumeFixedWindowQuota,
  pruneRateLimitWindows,
  requestClientIp,
} from "../worker/quota";
import {
  answerSavantQuestion,
  explainSavantScope,
  getCachedSavantExplanation,
  pruneSavantCache,
} from "../worker/savant";
import { buildSavantCacheKey, SAVANT_CONTEXT_VERSION } from "../worker/savantContext";
import worker from "../worker/index";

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
  "0007_mempool_history.sql",
  "0008_alerts.sql",
  "0009_hardening.sql",
];
const TXID = "ab".repeat(32);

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
    env.DB.prepare("DELETE FROM ai_savant_cache"),
    env.DB.prepare("DELETE FROM ai_explain"),
    env.DB.prepare("DELETE FROM rate_limit_windows"),
  ]);
  upstreamMocks.esplora.mockReset();
  delete env.SAVANT_ASK_IP_LIMIT;
  delete env.SAVANT_GENERATION_IP_LIMIT;
  delete env.SAVANT_REFRESH_IP_LIMIT;
  delete env.SUBQ_API_KEY;
});

function answerKey(subject: string, questionHash: string): string {
  return buildSavantCacheKey({
    scope: "tx",
    network: "mainnet",
    subject,
    contextVersion: SAVANT_CONTEXT_VERSION,
    task: "answer",
    questionHash,
  });
}

async function insertCache(row: {
  key: string;
  task: "answer" | "explain";
  questionHash?: string;
  content?: string;
  createdAt: number;
  contextVersion?: number;
  subject?: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ai_savant_cache (
       cache_key, scope, network, subject, context_version, task, question_hash,
       model, content, evidence_json, prompt_chars, created_at
     ) VALUES (?, 'tx', 'mainnet', ?, ?, ?, ?, 'test', ?, NULL, 0, ?)`,
  )
    .bind(
      row.key,
      row.subject ?? TXID,
      row.contextVersion ?? SAVANT_CONTEXT_VERSION,
      row.task,
      row.questionHash ?? "",
      row.content ?? "cached",
      row.createdAt,
    )
    .run();
}

describe("D1 fixed-window quotas", () => {
  it("uses only CF-Connecting-IP and enforces a fixed-window boundary", async () => {
    const request = new Request("https://explorer.example", {
      headers: {
        "cf-connecting-ip": "203.0.113.7",
        "x-forwarded-for": "198.51.100.1",
      },
    });
    expect(requestClientIp(request)).toBe("203.0.113.7");
    expect(requestClientIp(new Request("https://explorer.example", {
      headers: { "x-forwarded-for": "198.51.100.1" },
    }))).toBe("unknown");

    const options = {
      bucket: "test-quota",
      subject: "client-a",
      limit: 2,
      windowSeconds: 60,
      now: 100,
    };
    expect((await consumeFixedWindowQuota(env, options)).allowed).toBe(true);
    expect((await consumeFixedWindowQuota(env, options)).allowed).toBe(true);
    const denied = await consumeFixedWindowQuota(env, options);
    expect(denied).toMatchObject({ allowed: false, count: 3, retryAfter: 20, resetAt: 120 });
    expect(await pruneRateLimitWindows(env, 100)).toBeGreaterThanOrEqual(0);
  });

  it("retains a 7-day fixed window past 2 days and prunes it after expiry", async () => {
    const windowSeconds = 7 * 24 * 60 * 60;
    const windowStart = windowSeconds * 10;
    const options = {
      bucket: "quota-7d",
      subject: "client-a",
      limit: 2,
      windowSeconds,
      now: windowStart,
    };
    expect((await consumeFixedWindowQuota(env, options)).count).toBe(1);

    const twoDaysLater = windowStart + 2 * 24 * 60 * 60 + 60;
    await pruneRateLimitWindows(env, twoDaysLater);
    const second = await consumeFixedWindowQuota(env, { ...options, now: twoDaysLater });
    expect(second).toMatchObject({
      allowed: true,
      count: 2,
      windowStart,
      resetAt: windowStart + windowSeconds,
    });
    const third = await consumeFixedWindowQuota(env, {
      ...options,
      now: twoDaysLater + 1,
    });
    expect(third).toMatchObject({ allowed: false, count: 3 });

    const afterRetention = windowStart + 8 * 24 * 60 * 60 + 1;
    expect(await pruneRateLimitWindows(env, afterRetention)).toBe(1);
    const fresh = await consumeFixedWindowQuota(env, {
      ...options,
      now: afterRetention,
    });
    expect(fresh).toMatchObject({ allowed: true, count: 1 });
  });
});

describe("Savant cache bounds and legacy invalidation", () => {
  it("prunes old, stale-version, per-subject and excess answer rows", async () => {
    const subject = TXID;
    for (let i = 0; i < 6; i++) {
      await insertCache({
        key: answerKey(subject, `q${i}`),
        task: "answer",
        questionHash: `q${i}`,
        createdAt: 5_000 + i,
      });
    }
    await insertCache({
      key: answerKey(subject, "old"),
      task: "answer",
      questionHash: "old",
      createdAt: 100,
    });
    await insertCache({
      key: answerKey(subject, "stale"),
      task: "answer",
      questionHash: "stale",
      createdAt: 9_000,
      contextVersion: SAVANT_CONTEXT_VERSION - 1,
    });

    await pruneSavantCache(env, 10_000, {
      answerRetentionSeconds: 1_000,
      maxAnswersPerSubject: 2,
      maxAnswerRows: 3,
      maxRows: 4,
      batchSize: 100,
    });
    const rows = await env.DB.prepare(
      "SELECT cache_key, context_version, created_at FROM ai_savant_cache",
    ).all<{ cache_key: string; context_version: number; created_at: number }>();
    expect(rows.results?.every((row) => row.context_version === SAVANT_CONTEXT_VERSION)).toBe(true);
    expect(rows.results?.some((row) => row.created_at === 100)).toBe(false);
    const perSubject = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM ai_savant_cache WHERE subject = ? AND task = 'answer'",
    )
      .bind(subject)
      .first<{ n: number }>();
    expect(Number(perSubject?.n)).toBeLessThanOrEqual(2);
    expect(rows.results?.length ?? 0).toBeLessThanOrEqual(4);
  });

  it("never treats unversioned ai_explain or stale-version cache rows as current", async () => {
    await env.DB.prepare(
      "INSERT INTO ai_explain (txid, model, explanation, created_at) VALUES (?, 'legacy', 'old', 1)",
    )
      .bind(TXID)
      .run();
    expect(await getCachedSavantExplanation(env, "tx", TXID, "mainnet")).toBeNull();

    await insertCache({
      key: buildSavantCacheKey({
        scope: "tx",
        network: "mainnet",
        subject: TXID,
        contextVersion: SAVANT_CONTEXT_VERSION - 1,
        task: "explain",
      }),
      task: "explain",
      createdAt: 2,
      contextVersion: SAVANT_CONTEXT_VERSION - 1,
    });
    expect(await getCachedSavantExplanation(env, "tx", TXID, "mainnet")).toBeNull();

    await insertCache({
      key: buildSavantCacheKey({
        scope: "tx",
        network: "mainnet",
        subject: TXID,
        task: "explain",
      }),
      task: "explain",
      createdAt: 3,
    });
    const current = await getCachedSavantExplanation(env, "tx", TXID, "mainnet");
    expect(current).toMatchObject({ explanation: "cached", contextVersion: SAVANT_CONTEXT_VERSION });
  });
});

describe("Savant anonymous paid-call quotas", () => {
  it("allows cache hits without consuming quota", async () => {
    await insertCache({
      key: buildSavantCacheKey({ scope: "tx", network: "mainnet", subject: TXID, task: "explain" }),
      task: "explain",
      createdAt: 10,
    });
    const result = await explainSavantScope(env, "tx", TXID, "mainnet", false, {
      clientIp: "203.0.113.9",
      now: 100,
    });
    expect(result.cached).toBe(true);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limit_windows").first<{ n: number }>();
    expect(Number(count?.n)).toBe(0);
  });

  it("enforces the stricter refresh quota with 429 and Retry-After", async () => {
    env.SAVANT_REFRESH_IP_LIMIT = "1";
    upstreamMocks.esplora.mockResolvedValue(json({ error: "not found" }, 404));
    const call = () =>
      explainSavantScope(env, "tx", TXID, "mainnet", true, {
        clientIp: "203.0.113.10",
        now: 100,
      });
    await expect(call()).rejects.toMatchObject({ status: 404 });
    await expect(call()).rejects.toMatchObject({
      status: 429,
      headers: { "Retry-After": expect.any(String) },
    });
  });

  it("enforces ask quota on paid cache misses", async () => {
    env.SAVANT_ASK_IP_LIMIT = "1";
    env.SAVANT_GENERATION_IP_LIMIT = "100";
    upstreamMocks.esplora.mockResolvedValue(json({ error: "not found" }, 404));
    const call = (question: string) =>
      answerSavantQuestion(env, "tx", TXID, question, "mainnet", false, {
        clientIp: "203.0.113.11",
        now: 100,
      });
    await expect(call("first question?")).rejects.toMatchObject({ status: 404 });
    await expect(call("second question?")).rejects.toMatchObject({
      status: 429,
      headers: { "Retry-After": expect.any(String) },
    });
  });

  it("returns route-level 429 responses with Retry-After", async () => {
    env.SAVANT_REFRESH_IP_LIMIT = "1";
    upstreamMocks.esplora.mockResolvedValue(json({ error: "not found" }, 404));
    const request = () =>
      new Request("https://explorer.example/api/ai/explain", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.12",
        },
        body: JSON.stringify({ scope: "tx", subject: TXID, refresh: true }),
      });
    const first = await worker.fetch(request(), env);
    expect(first.status).toBe(404);
    const denied = await worker.fetch(request(), env);
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await denied.json()).toMatchObject({ error: "Too Many Requests" });
  });
});