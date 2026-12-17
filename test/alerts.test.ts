import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import type { Env, EsploraTx } from "../worker/types";
import worker from "../worker/index";
import {
  ALERT_EVENT_RETENTION_SECONDS,
  ALERT_MAX_EVENTS_PER_RULE,
  cleanupAlertRules,
  constantTimeEqual,
  createAlertRule,
  expireAbandonedAlertRules,
  getAlertRule,
  handleAlertsApi,
  hashAlertToken,
  isValidAlertAddress,
  isValidTelegramDestination,
  pruneAlertEvents,
  processAlerts,
  transactionDirection,
  validateAlertRuleInput,
} from "../worker/alerts";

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

const NOW = 1_700_000_000;
const ADDR = "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh";
const BASE58 = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
const TXID = "ab".repeat(32);
const OTHER_TXID = "cd".repeat(32);

const MIGRATIONS = [
  "0001_init.sql",
  "0003_ai_explain.sql",
  "0004_savant_scopes.sql",
  "0007_mempool_history.sql",
  "0008_alerts.sql",
  "0009_hardening.sql",
];;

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
    env.DB.prepare("DELETE FROM alert_events"),
    env.DB.prepare("DELETE FROM alert_rules"),
    env.DB.prepare("DELETE FROM pqsb_tx"),
    env.DB.prepare("DELETE FROM rate_limit_windows"),
  ]);
  upstreamMocks.esplora.mockReset();
  upstreamMocks.stats.mockReset();
  delete env.TELEGRAM_BOT_TOKEN;
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function tx(txid: string, received: number, spent: number, address = ADDR): EsploraTx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin:
      spent > 0
        ? [
            {
              txid: "11".repeat(32),
              vout: 0,
              prevout: {
                scriptpubkey: "",
                scriptpubkey_asm: "",
                scriptpubkey_type: "v0_p2wpkh",
                scriptpubkey_address: address,
                value: spent,
              },
              scriptsig: "",
              scriptsig_asm: "",
              is_coinbase: false,
              sequence: 0,
            },
          ]
        : [],
    vout:
      received > 0
        ? [
            {
              scriptpubkey: "",
              scriptpubkey_asm: "",
              scriptpubkey_type: "v0_p2wpkh",
              scriptpubkey_address: address,
              value: received,
            },
          ]
        : [],
    size: 100,
    weight: 400,
    fee: 100,
    status: { confirmed: true, block_height: 100 },
  };
}

async function create(
  input: Record<string, unknown>,
): Promise<{ id: string; token: string }> {
  const created = await createAlertRule(env, input, NOW);
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error);
  return { id: created.rule.id, token: created.token };
}

async function callApi(
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers = new Headers({ accept: "application/json", ...(options.headers ?? {}) });
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  let body: string | undefined;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers.set("content-type", "application/json");
  }
  const url = new URL(`https://explorer.example/api${path}`);
  return handleAlertsApi(new Request(url, { method: options.method ?? "GET", headers, body }), env, url, routeParts(path));
}

function routeParts(path: string): string[] {
  return path.split("?")[0].replace(/^\/(?:api\/)?alerts\/?/, "").split("/").filter(Boolean);
}

async function eventRows(ruleId: string): Promise<Record<string, unknown>[]> {
  const res = await env.DB.prepare("SELECT * FROM alert_events WHERE rule_id = ? ORDER BY id ASC")
    .bind(ruleId)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

function insertEventStatement(ruleId: string, eventKey: string, createdAt: number) {
  return env.DB.prepare(
    `INSERT INTO alert_events (
       rule_id, event_key, network, type, target, channel, destination,
       title, body, payload, delivery_status, delivery_error, attempts, created_at, delivered_at
     ) VALUES (?, ?, 'mainnet', 'tx_confirmation', ?, 'in_app', '', 't', 'b', '{}', 'in_app', NULL, 0, ?, NULL)`,
  ).bind(ruleId, eventKey, TXID, createdAt);
}

function addressMocks(confirmed: EsploraTx[], mempool: EsploraTx[]): void {
  upstreamMocks.esplora.mockImplementation(async (path: string) => {
    if (path === `/address/${ADDR}/txs`) return json(confirmed);
    if (path === `/address/${ADDR}/txs/mempool`) return json(mempool);
    return json({ error: `unexpected ${path}` }, 404);
  });
}

describe("alert tokens and authentication", () => {
  it("hashes tokens with SHA-256 and compares constant-time-ish", async () => {
    const hash = await hashAlertToken("management-token");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe("management-token");
    expect(await hashAlertToken("management-token")).toBe(hash);
    expect(constantTimeEqual(hash, hash)).toBe(true);
    expect(constantTimeEqual(hash, `${hash.slice(0, 63)}0`)).toBe(false);
    expect(constantTimeEqual("short", "longer")).toBe(false);
  });

  it("stores only the token hash and requires bearer auth for every rule operation", async () => {
    const { id, token } = await create({
      network: "mainnet",
      type: "tx_confirmation",
      target: TXID,
      channel: "in_app",
    });
    const stored = await getAlertRule(env, id);
    expect(stored?.token_hash).toBe(await hashAlertToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);

    const missing = await callApi(`/alerts/rules/${id}`);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("access-control-allow-origin")).toBeNull();

    const wrong = await callApi(`/alerts/rules/${id}`, { token: "wrong-token" });
    expect(wrong.status).toBe(403);

    const ok = await callApi(`/alerts/rules/${id}`, { token });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    const body = (await ok.json()) as { rule: Record<string, unknown> };
    expect(body.rule.id).toBe(id);
    expect(body.rule).not.toHaveProperty("token_hash");
    expect(body.rule).not.toHaveProperty("tokenHash");

    const events = await callApi(`/alerts/rules/${id}/events?limit=101`, { token });
    expect(events.status).toBe(400);
    const badBefore = await callApi(`/alerts/rules/${id}/events?before=nope`, { token });
    expect(badBefore.status).toBe(400);

    const paused = await callApi(`/alerts/rules/${id}`, {
      method: "PATCH",
      token,
      body: { enabled: false },
    });
    expect(paused.status).toBe(200);
    expect(((await paused.json()) as { rule: { enabled: boolean } }).rule.enabled).toBe(false);

    const removed = await callApi(`/alerts/rules/${id}`, { method: "DELETE", token });
    expect(removed.status).toBe(200);
    expect((await callApi(`/alerts/rules/${id}`, { token })).status).toBe(404);

    const oversized = await callApi("/alerts/rules", {
      method: "POST",
      body: { type: "tx_confirmation", target: TXID, padding: "x".repeat(9_000) },
    });
    expect(oversized.status).toBe(413);
  });

  it("exposes only booleans from config", async () => {
    const res = await callApi("/alerts/config");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ telegramConfigured: false });
    env.TELEGRAM_BOT_TOKEN = "secret";
    expect(await (await callApi("/alerts/config")).json()).toEqual({ telegramConfigured: true });
  });

  it("creates a rule through the API and returns the token once", async () => {
    const res = await callApi("/alerts/rules", {
      method: "POST",
      body: { network: "mainnet", type: "fee_threshold", threshold: 7, channel: "in_app" },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { rule: { id: string; target: string }; token: string };
    expect(body.rule.target).toBe("fastest");
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{40,50}$/);
    const stored = await getAlertRule(env, body.rule.id);
    expect(stored?.token_hash).toBe(await hashAlertToken(body.token));
    expect(stored?.token_hash).not.toBe(body.token);
  });
});

describe("alert abuse controls", () => {
  it("rate-limits anonymous creation per IP with Retry-After", async () => {
    env.ALERT_CREATE_IP_LIMIT = "2";
    env.ALERT_CREATE_IP_WINDOW_SECONDS = "3600";
    try {
      const body = { type: "tx_confirmation", target: TXID, channel: "in_app" };
      const headers = { "cf-connecting-ip": "203.0.113.20" };
      expect((await callApi("/alerts/rules", { method: "POST", body, headers })).status).toBe(201);
      expect((await callApi("/alerts/rules", { method: "POST", body, headers })).status).toBe(201);
      const denied = await callApi("/alerts/rules", { method: "POST", body, headers });
      expect(denied.status).toBe(429);
      expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      delete env.ALERT_CREATE_IP_LIMIT;
      delete env.ALERT_CREATE_IP_WINDOW_SECONDS;
    }
  });

  it("limits active rules per client while allowing disabled rules to be replaced", async () => {
    env.ALERT_CREATE_IP_LIMIT = "100";
    env.ALERT_MAX_ACTIVE_RULES_PER_CLIENT = "2";
    try {
      const headers = { "cf-connecting-ip": "203.0.113.21" };
      const body = { type: "tx_confirmation", target: TXID, channel: "in_app" };
      const first = await callApi("/alerts/rules", { method: "POST", body, headers });
      const second = await callApi("/alerts/rules", { method: "POST", body, headers });
      const firstBody = (await first.json()) as { rule: { id: string }; token: string };
      expect(second.status).toBe(201);
      const denied = await callApi("/alerts/rules", { method: "POST", body, headers });
      expect(denied.status).toBe(429);

      const paused = await callApi(`/alerts/rules/${firstBody.rule.id}`, {
        method: "PATCH",
        token: firstBody.token,
        body: { enabled: false },
      });
      expect(paused.status).toBe(200);
      expect((await callApi("/alerts/rules", { method: "POST", body, headers })).status).toBe(201);
    } finally {
      delete env.ALERT_CREATE_IP_LIMIT;
      delete env.ALERT_MAX_ACTIVE_RULES_PER_CLIENT;
    }
  });

  it("expires abandoned rules and removes them through admin cleanup", async () => {
    const expired = await create({ network: "mainnet", type: "tx_confirmation", target: TXID });
    await env.DB.prepare("UPDATE alert_rules SET expires_at = ? WHERE id = ?")
      .bind(NOW - 1, expired.id)
      .run();
    expect(await expireAbandonedAlertRules(env, NOW)).toBe(1);
    expect((await getAlertRule(env, expired.id))?.enabled).toBe(0);

    const disabled = await create({ network: "mainnet", type: "tx_confirmation", target: TXID });
    await env.DB.prepare("UPDATE alert_rules SET enabled = 0 WHERE id = ?").bind(disabled.id).run();
    env.PQSB_ADMIN_TOKEN = "admin-token";
    try {
      const res = await callApi("/alerts/admin/cleanup?includeDisabled=1", {
        method: "POST",
        headers: { "x-pqsb-admin-token": "admin-token" },
      });
      expect(res.status).toBe(200);
      expect(await getAlertRule(env, expired.id)).toBeNull();
      expect(await getAlertRule(env, disabled.id)).toBeNull();
    } finally {
      delete env.PQSB_ADMIN_TOKEN;
    }
  });

  it("keeps paused unexpired rules through the scheduled cleanup and resumable", async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await createAlertRule(
      env,
      { network: "mainnet", type: "tx_confirmation", target: TXID },
      now,
    );
    const paused = await createAlertRule(
      env,
      { network: "mainnet", type: "tx_confirmation", target: OTHER_TXID },
      now,
    );
    expect(expired.ok).toBe(true);
    expect(paused.ok).toBe(true);
    if (!expired.ok || !paused.ok) throw new Error("rule setup failed");

    await env.DB.batch([
      env.DB.prepare("UPDATE alert_rules SET expires_at = ? WHERE id = ?")
        .bind(now - 1, expired.rule.id),
      env.DB.prepare("UPDATE alert_rules SET enabled = 0 WHERE id = ?")
        .bind(paused.rule.id),
    ]);

    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        pending.push(promise);
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;
    await worker.scheduled({} as ScheduledController, env, ctx);
    await Promise.all(pending);

    expect(await getAlertRule(env, expired.rule.id)).toBeNull();
    const surviving = await getAlertRule(env, paused.rule.id);
    expect(surviving).toMatchObject({ enabled: 0 });

    const resumed = await callApi(`/alerts/rules/${paused.rule.id}`, {
      method: "PATCH",
      token: paused.token,
      body: { enabled: true },
    });
    expect(resumed.status).toBe(200);
    expect((await getAlertRule(env, paused.rule.id))?.enabled).toBe(1);
  });
});

describe("alert validation", () => {
  it("accepts valid network-specific addresses and rejects bad shapes", () => {
    expect(isValidAlertAddress(ADDR, "mainnet")).toBe(true);
    expect(isValidAlertAddress(BASE58, "mainnet")).toBe(true);
    expect(
      isValidAlertAddress(
        "bc1pqurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurssvw8hu",
        "mainnet",
      ),
    ).toBe(true);
    expect(isValidAlertAddress("mrCDrCybB6J1vRfbwM5hemdJz73FwDBC8r", "testnet")).toBe(true);
    expect(isValidAlertAddress(ADDR, "testnet")).toBe(false);
    expect(isValidAlertAddress(`${ADDR.slice(0, -1)}x`, "mainnet")).toBe(false);
    expect(isValidAlertAddress("bc1qmixedCASE", "mainnet")).toBe(false);
    expect(isValidAlertAddress("1BoatSLRHtKNngkdXEeobR76b53LETtpyT", "testnet")).toBe(false);
  });

  it("validates Telegram destinations", () => {
    expect(isValidTelegramDestination("123456789")).toBe(true);
    expect(isValidTelegramDestination("-1001234567890")).toBe(true);
    expect(isValidTelegramDestination("@channel_name")).toBe(true);
    expect(isValidTelegramDestination("not a chat")).toBe(false);
    expect(isValidTelegramDestination("123 456")).toBe(false);
  });

  it("rejects invalid rule shapes and unsupported fields", () => {
    expect(validateAlertRuleInput({ type: "tx_confirmation", target: "ab" }).ok).toBe(false);
    expect(validateAlertRuleInput({ type: "address_activity", target: ADDR, network: "nope" }).ok).toBe(false);
    expect(
      validateAlertRuleInput({ type: "fee_threshold", threshold: 10, comparator: "<" }).ok,
    ).toBe(false);
    expect(validateAlertRuleInput({ type: "fee_threshold", threshold: 0 }).ok).toBe(false);
    expect(
      validateAlertRuleInput({ type: "pqsb_candidate", network: "testnet" }).ok,
    ).toBe(false);
    expect(
      validateAlertRuleInput({ type: "tx_confirmation", target: TXID, webhook: "https://evil.example" }).ok,
    ).toBe(false);
    expect(
      validateAlertRuleInput({ type: "tx_confirmation", target: TXID, channel: "telegram" }).ok,
    ).toBe(false);

    const valid = validateAlertRuleInput({ type: "fee_threshold", threshold: 12.5 });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.target).toBe("fastest");
      expect(valid.value.comparator).toBe("<=");
      expect(valid.value.network).toBe("mainnet");
    }
  });
});

describe("address activity alerts", () => {
  it("baselines first, then emits only new txids with vin/vout direction", async () => {
    const baseline = tx("11".repeat(32), 10_000, 0);
    let confirmed = [baseline];
    let mempool: EsploraTx[] = [];
    addressMocks(confirmed, mempool);

    const { id } = await create({
      network: "mainnet",
      type: "address_activity",
      target: ADDR,
      direction: "incoming",
      channel: "in_app",
    });

    const first = await processAlerts(env, { now: NOW, maxRules: 5, maxSubrequests: 20 });
    expect(first.eventsCreated).toBe(0);
    expect(await eventRows(id)).toHaveLength(0);

    const second = await processAlerts(env, { now: NOW + 1, maxRules: 5, maxSubrequests: 20 });
    expect(second.eventsCreated).toBe(0);

    const incoming = tx("22".repeat(32), 25_000, 0);
    mempool = [incoming];
    addressMocks(confirmed, mempool);
    const third = await processAlerts(env, { now: NOW + 2, maxRules: 5, maxSubrequests: 20 });
    expect(third.eventsCreated).toBe(1);
    const events = await eventRows(id);
    expect(events).toHaveLength(1);
    expect(events[0].event_key).toBe("22".repeat(32));
    expect(JSON.parse(String(events[0].payload)).direction).toBe("incoming");

    const duplicate = await processAlerts(env, { now: NOW + 3, maxRules: 5, maxSubrequests: 20 });
    expect(duplicate.eventsCreated).toBe(0);
    expect(await eventRows(id)).toHaveLength(1);

    const outgoing = tx("33".repeat(32), 0, 12_000);
    const outgoingRule = await create({
      network: "mainnet",
      type: "address_activity",
      target: ADDR,
      direction: "outgoing",
      channel: "in_app",
    });
    // Baseline includes both existing txs; no historical notification.
    await processAlerts(env, { now: NOW + 4, maxRules: 5, maxSubrequests: 20 });
    confirmed = [baseline, incoming];
    mempool = [outgoing];
    addressMocks(confirmed, mempool);
    const outgoingRun = await processAlerts(env, { now: NOW + 5, maxRules: 5, maxSubrequests: 20 });
    expect(outgoingRun.eventsCreated).toBe(1);
    const outgoingEvents = await eventRows(outgoingRule.id);
    expect(outgoingEvents).toHaveLength(1);
    expect(outgoingEvents[0].event_key).toBe("33".repeat(32));
    expect(JSON.parse(String(outgoingEvents[0].payload)).direction).toBe("outgoing");
    expect(await eventRows(id)).toHaveLength(1);
  });

  it("labels self-transfers from both vin and vout", () => {
    const both = tx("44".repeat(32), 5_000, 5_000);
    expect(transactionDirection(both, ADDR)).toMatchObject({
      received: true,
      spent: true,
      receivedSats: 5_000,
      spentSats: 5_000,
      label: "incoming+outgoing",
    });

    const zeroValue = tx("66".repeat(32), 0, 0);
    zeroValue.vout = [
      {
        scriptpubkey: "",
        scriptpubkey_asm: "",
        scriptpubkey_type: "v0_p2wpkh",
        scriptpubkey_address: ADDR,
        value: 0,
      },
    ];
    expect(transactionDirection(zeroValue, ADDR)).toMatchObject({ received: true, label: "incoming" });
  });
});

describe("transaction confirmation alerts", () => {
  it("retries a transient event-insert failure before marking notified", async () => {
    const status = { confirmed: true, block_height: 840_000, block_hash: "55".repeat(32), block_time: NOW };
    upstreamMocks.esplora.mockImplementation(async (path: string) => {
      if (path === `/tx/${TXID}/status`) return json(status);
      return json({}, 404);
    });
    const { id } = await create({
      network: "mainnet",
      type: "tx_confirmation",
      target: TXID,
      channel: "in_app",
    });
    const trigger = `
      CREATE TRIGGER fail_confirmed_event BEFORE INSERT ON alert_events
      WHEN NEW.event_key = 'confirmed'
      BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END;
    `;
    for (const statement of migrationStatements(trigger)) {
      await env.DB.exec(statement);
    }
    try {
      const failed = await processAlerts(env, { now: NOW });
      expect(failed.eventsCreated).toBe(0);
      expect(failed.errors).toHaveLength(1);
      expect(await eventRows(id)).toHaveLength(0);
      const afterFailure = await getAlertRule(env, id);
      expect(JSON.parse(afterFailure?.state ?? "{}").notified).not.toBe(true);

      await env.DB.exec("DROP TRIGGER fail_confirmed_event");
      const retried = await processAlerts(env, { now: NOW + 1 });
      expect(retried.eventsCreated).toBe(1);
      expect(await eventRows(id)).toHaveLength(1);
      const afterRetry = await getAlertRule(env, id);
      expect(JSON.parse(afterRetry?.state ?? "{}").notified).toBe(true);
      expect((await processAlerts(env, { now: NOW + 2 })).eventsCreated).toBe(0);
    } finally {
      await env.DB.exec("DROP TRIGGER IF EXISTS fail_confirmed_event");
    }
  });
});

describe("fee threshold alerts", () => {
  it("notifies only on the above-to-at/below edge", async () => {
    let fastest = 20;
    upstreamMocks.stats.mockImplementation(async () => json({ fastestFee: fastest }));
    const { id } = await create({
      network: "mainnet",
      type: "fee_threshold",
      threshold: 10,
      channel: "in_app",
    });

    expect((await processAlerts(env, { now: NOW })).eventsCreated).toBe(0);
    fastest = 15;
    expect((await processAlerts(env, { now: NOW + 1 })).eventsCreated).toBe(0);
    fastest = 10;
    expect((await processAlerts(env, { now: NOW + 2 })).eventsCreated).toBe(1);
    fastest = 8;
    expect((await processAlerts(env, { now: NOW + 3 })).eventsCreated).toBe(0);
    fastest = 20;
    expect((await processAlerts(env, { now: NOW + 4 })).eventsCreated).toBe(0);
    fastest = 9;
    expect((await processAlerts(env, { now: NOW + 5 })).eventsCreated).toBe(1);
    expect(await eventRows(id)).toHaveLength(2);
  });
});

describe("PQSB candidate alerts", () => {
  it("baselines and dedupes new registry rows by txid", async () => {
    const insert = (txid: string, createdAt: number) =>
      env.DB.prepare(
        `INSERT INTO pqsb_tx (
          txid, block_height, block_hash, block_time, kind, confidence,
          script_bytes, ops, witness_items, level_hint, note, source, verified, created_at
        ) VALUES (?, 1, NULL, NULL, 'segwit', 'strong', 1, 1, 1, NULL, NULL, 'cron-block', 0, ?)`,
      ).bind(txid, createdAt);

    await insert("11".repeat(32), NOW).run();
    const { id } = await create({ network: "mainnet", type: "pqsb_candidate", channel: "in_app" });
    expect((await processAlerts(env, { now: NOW })).eventsCreated).toBe(0);

    await insert(OTHER_TXID, NOW + 1).run();
    expect((await processAlerts(env, { now: NOW + 2 })).eventsCreated).toBe(1);
    expect((await processAlerts(env, { now: NOW + 3 })).eventsCreated).toBe(0);
    const events = await eventRows(id);
    expect(events).toHaveLength(1);
    expect(events[0].event_key).toBe(OTHER_TXID);
  });
});

describe("Telegram delivery", () => {
  it("records real failures and successes without fabricating delivery", async () => {
    let fastest = 10;
    upstreamMocks.stats.mockImplementation(async () => json({ fastestFee: fastest }));
    const { id } = await create({
      network: "mainnet",
      type: "fee_threshold",
      threshold: 5,
      channel: "telegram",
      destination: "-1001234567890",
    });
    env.TELEGRAM_BOT_TOKEN = "secret-bot-token";
    const failingFetch = vi.fn(async () => json({ ok: false, description: "chat not found" }, 400));

    await processAlerts(env, { now: NOW, fetchImpl: failingFetch });
    fastest = 4;
    await processAlerts(env, { now: NOW + 1, fetchImpl: failingFetch });

    let events = await eventRows(id);
    expect(events).toHaveLength(1);
    expect(events[0].delivery_status).toBe("failed");
    expect(events[0].attempts).toBe(1);
    expect(String(events[0].delivery_error)).toContain("chat not found");
    expect(String(events[0].delivery_error)).not.toContain("secret-bot-token");
    expect(failingFetch).toHaveBeenCalledTimes(1);
    const [url, init] = failingFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/botsecret-bot-token/sendMessage");
    expect(JSON.parse(String(init.body)).chat_id).toBe("-1001234567890");

    const successFetch = vi.fn(async () => json({ ok: true, result: { message_id: 1 } }));
    fastest = 10;
    await processAlerts(env, { now: NOW + 2, fetchImpl: successFetch });
    fastest = 4;
    const success = await processAlerts(env, { now: NOW + 3, fetchImpl: successFetch });
    expect(success.deliveries).toBe(1);
    events = await eventRows(id);
    expect(events[1].delivery_status).toBe("delivered");
    expect(events[1].attempts).toBe(1);

    delete env.TELEGRAM_BOT_TOKEN;
    fastest = 10;
    await processAlerts(env, { now: NOW + 4 });
    fastest = 4;
    await processAlerts(env, { now: NOW + 5 });
    events = await eventRows(id);
    expect(events[2].delivery_status).toBe("skipped");
    expect(events[2].attempts).toBe(0);
    expect(String(events[2].delivery_error)).toContain("not configured");
  });
});

describe("fair rotation and bounded budgets", () => {
  it("checks oldest-first and never exceeds the subrequest budget", async () => {
    upstreamMocks.stats.mockImplementation(async () => json({ fastestFee: 5 }));
    await create({ network: "mainnet", type: "fee_threshold", threshold: 10, channel: "in_app" });
    await create({ network: "mainnet", type: "fee_threshold", threshold: 11, channel: "in_app" });
    await create({ network: "mainnet", type: "fee_threshold", threshold: 12, channel: "in_app" });

    for (let i = 0; i < 3; i++) {
      const result = await processAlerts(env, { now: NOW + i, maxRules: 1, maxSubrequests: 1 });
      expect(result.checkedRules).toBe(1);
      expect(result.subrequests).toBe(1);
    }
    const checked = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM alert_rules WHERE last_checked_at IS NOT NULL",
    ).first<{ n: number }>();
    expect(Number(checked?.n)).toBe(3);

    const addressRule = await create({
      network: "mainnet",
      type: "address_activity",
      target: ADDR,
      direction: "incoming",
      channel: "in_app",
    });
    addressMocks([], []);
    const bounded = await processAlerts(env, {
      now: NOW + 10,
      maxRules: 5,
      maxSubrequests: 2,
    });
    expect(bounded.checkedRules).toBe(1);
    const addressRow = await getAlertRule(env, addressRule.id);
    expect(addressRow?.last_checked_at).toBe(NOW + 10);
  });
});

describe("test delivery bounds", () => {
  it("caps test-event insertion and prunes disabled rules", async () => {
    const { id, token } = await create({
      network: "mainnet",
      type: "tx_confirmation",
      target: TXID,
      channel: "in_app",
    });
    const realNow = Math.floor(Date.now() / 1000);
    const statements = [];
    for (let i = 0; i < ALERT_MAX_EVENTS_PER_RULE + 5; i++) {
      statements.push(insertEventStatement(id, `bulk-${i}`, realNow - i));
    }
    await env.DB.batch(statements);

    const tested = await callApi(`/alerts/rules/${id}/test`, { method: "POST", token });
    expect(tested.status).toBe(200);
    const testedBody = (await tested.json()) as { event: { eventKey: string } };
    let rows = await eventRows(id);
    expect(rows.length).toBe(ALERT_MAX_EVENTS_PER_RULE);
    expect(rows.some((row) => row.event_key === testedBody.event.eventKey)).toBe(true);
    expect(rows.some((row) => row.event_key === "bulk-0")).toBe(false);

    const disabled = await create({
      network: "mainnet",
      type: "tx_confirmation",
      target: TXID,
      channel: "in_app",
      enabled: false,
    });
    const disabledStatements = [];
    for (let i = 0; i < ALERT_MAX_EVENTS_PER_RULE + 5; i++) {
      disabledStatements.push(insertEventStatement(disabled.id, `disabled-${i}`, realNow - i));
    }
    await env.DB.batch(disabledStatements);
    await pruneAlertEvents(env, realNow);
    rows = await eventRows(disabled.id);
    expect(rows.length).toBe(ALERT_MAX_EVENTS_PER_RULE);
  }, 30_000);

  it("rate-limits test delivery per rule", async () => {
    env.ALERT_TEST_RULE_LIMIT = "2";
    env.ALERT_TEST_RULE_WINDOW_SECONDS = "3600";
    try {
      const { id, token } = await create({
        network: "mainnet",
        type: "tx_confirmation",
        target: TXID,
        channel: "in_app",
      });
      expect((await callApi(`/alerts/rules/${id}/test`, { method: "POST", token })).status).toBe(200);
      expect((await callApi(`/alerts/rules/${id}/test`, { method: "POST", token })).status).toBe(200);
      const denied = await callApi(`/alerts/rules/${id}/test`, { method: "POST", token });
      expect(denied.status).toBe(429);
      expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      delete env.ALERT_TEST_RULE_LIMIT;
      delete env.ALERT_TEST_RULE_WINDOW_SECONDS;
    }
  });
});

describe("event retention", () => {
  it("prunes by age and keeps a bounded per-rule history", async () => {
    const { id } = await create({ network: "mainnet", type: "tx_confirmation", target: TXID });
    const insert = env.DB.prepare(
      `INSERT INTO alert_events (
        rule_id, event_key, network, type, target, channel, destination,
        title, body, payload, delivery_status, delivery_error, attempts, created_at, delivered_at
      ) VALUES (?, ?, 'mainnet', 'tx_confirmation', ?, 'in_app', '', 't', 'b', '{}', 'in_app', NULL, 0, ?, NULL)`,
    );
    await insert.bind(id, "old", TXID, NOW - ALERT_EVENT_RETENTION_SECONDS - 1).run();
    await insert.bind(id, "recent", TXID, NOW - 10).run();
    const deleted = await pruneAlertEvents(env, NOW);
    expect(deleted).toBeGreaterThanOrEqual(1);
    let rows = await eventRows(id);
    expect(rows.map((row) => row.event_key)).toEqual(["recent"]);

    const statements = [];
    for (let i = 0; i < 505; i++) {
      statements.push(insert.bind(id, `bulk-${i}`, TXID, NOW - i));
    }
    await env.DB.batch(statements);
    await pruneAlertEvents(env, NOW);
    rows = await eventRows(id);
    expect(rows.length).toBe(500);
    expect(rows.some((row) => row.event_key === "bulk-504")).toBe(true);
    expect(rows.some((row) => row.event_key === "bulk-0")).toBe(false);
  });
});