import { describe, expect, it } from "vitest";
import {
  adminTokenMatches,
  buildReviewTransition,
  callQsbVerifier,
  checkPqsbAdmin,
  derivePqsbState,
  filterPqsbRegistry,
  normalizeRegistryRow,
  summarizePqsbRegistry,
  validateQsbVerifierPayload,
  validateQsbVerifierUrl,
  validateReviewMutation,
} from "../worker/pqsbReview";
import type { Env, PqsbRegistryRow, PqsbReviewStatus } from "../worker/types";

const TXID = "ab".repeat(32);
const OTHER_TXID = "cd".repeat(32);

function row(overrides: Partial<PqsbRegistryRow> & { txid: string; review_status?: PqsbReviewStatus }): PqsbRegistryRow {
  const base: PqsbRegistryRow = {
    txid: overrides.txid,
    block_height: 900_000,
    block_hash: null,
    block_time: null,
    kind: "segwit",
    confidence: "strong",
    script_bytes: 2_686,
    ops: 42,
    witness_items: 24,
    level_hint: "~80-bit target",
    note: null,
    source: "cron-block",
    verified: 0,
    created_at: 1,
    has_nonce_output: 1,
    review_status: "candidate",
    review_note: null,
    reviewer: null,
    reviewed_at: null,
    review_updated_at: null,
    paper_verified: false,
    external_verified: false,
    external_verified_at: null,
    external_verifier_version: null,
    verification_count: 0,
    state: "candidate",
  };
  const merged = { ...base, ...overrides };
  merged.state = derivePqsbState(merged);
  return merged;
}

describe("review transitions", () => {
  it("records status, note, reviewer and timestamps without changing paper/external flags", () => {
    const transition = buildReviewTransition("false_positive", "duplicate script", "alice", 1_700_000_000);
    expect(transition).toEqual({
      review_status: "false_positive",
      review_note: "duplicate script",
      reviewer: "alice",
      reviewed_at: 1_700_000_000,
      review_updated_at: 1_700_000_000,
    });

    const candidate = row({ txid: TXID, verified: 1, paper_verified: true, source: "paper" });
    const reviewed = normalizeRegistryRow({ ...candidate, ...transition, external_verified: 0 });
    expect(reviewed.paper_verified).toBe(true);
    expect(reviewed.verified).toBe(1);
    expect(reviewed.external_verified).toBe(false);
    expect(reviewed.state).toBe("false_positive");
  });

  it("restores a false positive to candidate and validates strict mutation input", () => {
    const restored = buildReviewTransition("candidate", "rechecked", "bob", 123);
    expect(restored.review_status).toBe("candidate");
    expect(restored.reviewed_at).toBe(123);

    const valid = validateReviewMutation({ txid: TXID.toUpperCase(), status: "under_review", note: "  check nonce  " });
    expect(valid).toEqual({
      txid: TXID,
      status: "under_review",
      note: "check nonce",
      reviewer: "admin",
    });
    expect(validateReviewMutation({ txid: TXID, status: "verified" })).toEqual({
      error: "status must be candidate, under_review, or false_positive",
    });
    expect(validateReviewMutation({ txid: TXID, status: "candidate", url: "https://evil.example" })).toEqual({
      error: "Unknown field: url",
    });
  });
});

describe("paper, external and manual states", () => {
  it("derives distinct public states", () => {
    expect(derivePqsbState(row({ txid: TXID, verified: 1, paper_verified: true, source: "paper" }))).toBe(
      "paper_verified",
    );
    expect(
      derivePqsbState(row({ txid: TXID, external_verified: true, external_verifier_version: "qsb2-1.2.0" })),
    ).toBe("externally_verified");
    expect(derivePqsbState(row({ txid: TXID, review_status: "under_review" }))).toBe("under_review");
    expect(derivePqsbState(row({ txid: TXID }))).toBe("candidate");
    expect(
      derivePqsbState(row({ txid: TXID, external_verified: true, review_status: "false_positive" })),
    ).toBe("false_positive");
  });

  it("keeps paper verified and external flags independent on normalized rows", () => {
    const paper = normalizeRegistryRow({ ...row({ txid: TXID, verified: 1, paper_verified: true }), external_verified: 0 });
    expect(paper.paper_verified).toBe(true);
    expect(paper.external_verified).toBe(false);
    expect(paper.state).toBe("paper_verified");

    const external = normalizeRegistryRow({
      ...row({ txid: TXID }),
      external_verified: 1,
      external_verifier_version: "qsb2-1",
    });
    expect(external.paper_verified).toBe(false);
    expect(external.external_verified).toBe(true);
    expect(external.state).toBe("externally_verified");
  });

  it("filters false positives out of active/candidate stats but keeps them auditable", () => {
    const rows = [
      row({ txid: "11".repeat(32), verified: 1, paper_verified: true, source: "paper" }),
      row({ txid: "22".repeat(32), external_verified: true }),
      row({ txid: "33".repeat(32) }),
      row({ txid: "44".repeat(32), review_status: "under_review" }),
      row({ txid: "55".repeat(32), review_status: "false_positive", review_note: "not PQSB", reviewer: "alice" }),
    ];
    const stats = summarizePqsbRegistry(rows);
    expect(stats).toEqual({
      total: 4,
      activeTotal: 4,
      registryTotal: 5,
      verified: 1,
      paperVerified: 1,
      externallyVerified: 1,
      candidates: 1,
      underReview: 1,
      falsePositives: 1,
    });
    expect(filterPqsbRegistry(rows, "active").map((item) => item.txid)).not.toContain("55".repeat(32));
    expect(filterPqsbRegistry(rows, "candidate").map((item) => item.txid)).toEqual(["33".repeat(32)]);
    expect(filterPqsbRegistry(rows, "false_positive").map((item) => item.txid)).toEqual(["55".repeat(32)]);
    expect(filterPqsbRegistry(rows, "all")).toHaveLength(5);
  });
});

describe("admin authentication", () => {
  const envWithToken = { PQSB_ADMIN_TOKEN: "secret-token" } as Env;
  const request = (headers: Record<string, string> = {}) =>
    new Request("https://explorer.example/api/pqsb/admin/review", { method: "POST", headers });

  it("returns 503 when the server token is not configured", async () => {
    const result = checkPqsbAdmin(request(), {} as Env);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(503);
  });

  it("returns 401 for a missing caller token and 403 for a wrong token", async () => {
    const missing = checkPqsbAdmin(request(), envWithToken);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.response.status).toBe(401);

    const wrong = checkPqsbAdmin(request({ "x-pqsb-admin-token": "wrong" }), envWithToken);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.response.status).toBe(403);
  });

  it("accepts the shared header token using the same comparison helper", () => {
    expect(adminTokenMatches("secret-token", "secret-token")).toBe(true);
    expect(adminTokenMatches("secret-token", "secret-tokEn")).toBe(false);
    const ok = checkPqsbAdmin(request({ "x-pqsb-admin-token": "secret-token" }), envWithToken);
    expect(ok.ok).toBe(true);
  });
});

describe("qsb2 verifier response validation", () => {
  it("accepts only explicit boolean verification with a matching txid", () => {
    const valid = validateQsbVerifierPayload(
      { txid: TXID, verified: true, version: "qsb2-1.2.0", evidence: { checks: 128 } },
      TXID,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.verified).toBe(true);
      expect(valid.value.version).toBe("qsb2-1.2.0");
      expect(valid.value.evidence).toEqual({ checks: 128 });
    }

    const notVerified = validateQsbVerifierPayload({ txid: TXID, verified: false }, TXID);
    expect(notVerified.ok).toBe(true);
    if (notVerified.ok) expect(notVerified.value.verified).toBe(false);
  });

  it("rejects txid mismatches and non-strict payloads", () => {
    const mismatch = validateQsbVerifierPayload({ txid: OTHER_TXID, verified: true }, TXID);
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.kind).toBe("txid_mismatch");

    for (const payload of [
      null,
      [],
      { txid: TXID },
      { txid: TXID, verified: "true" },
      { txid: TXID, verified: true, error: "conflicting failure" },
      { txid: TXID, verified: true, version: 7 },
    ]) {
      const result = validateQsbVerifierPayload(payload, TXID);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.kind).toBe("invalid_response");
    }
  });

  it("restricts QSB_VERIFIER_URL to HTTPS except localhost HTTP", () => {
    expect(validateQsbVerifierUrl("https://verifier.example.com/qsb2").ok).toBe(true);
    expect(validateQsbVerifierUrl("http://127.0.0.1:8787/verify").ok).toBe(true);
    expect(validateQsbVerifierUrl("http://[::1]:8787/verify").ok).toBe(true);
    expect(validateQsbVerifierUrl("http://verifier.example.com/verify").ok).toBe(false);
    expect(validateQsbVerifierUrl("https://user:pass@verifier.example.com/verify").ok).toBe(false);
    expect(validateQsbVerifierUrl("ftp://verifier.example.com/verify").ok).toBe(false);
    expect(validateQsbVerifierUrl(undefined).ok).toBe(false);
  });
});

describe("qsb2 sidecar calls", () => {
  it("posts rawHex and network to the configured endpoint with bearer auth and no redirects", async () => {
    let calledUrl = "";
    let calledInit: RequestInit | undefined;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calledUrl = String(input);
      calledInit = init;
      return new Response(
        JSON.stringify({ txid: TXID, verified: true, version: "qsb2-test", evidence: { consensus: true } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await callQsbVerifier(
      "https://verifier.example.com/verify",
      "verifier-secret",
      { txid: TXID, rawHex: "020000000001" },
      { fetchImpl },
    );
    expect(result.ok).toBe(true);
    expect(calledUrl).toBe("https://verifier.example.com/verify");
    expect(calledInit?.redirect).toBe("error");
    const headers = calledInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer verifier-secret");
    expect(JSON.parse(String(calledInit?.body))).toEqual({
      txid: TXID,
      network: "mainnet",
      rawHex: "020000000001",
    });
  });

  it("rejects a mismatched txid response from the sidecar", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ txid: OTHER_TXID, verified: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const result = await callQsbVerifier(
      "https://verifier.example.com/verify",
      undefined,
      { txid: TXID, rawHex: "00" },
      { fetchImpl },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe("txid_mismatch");
  });

  it("surfaces HTTP errors, oversized responses and network failures", async () => {
    const httpResult = await callQsbVerifier(
      "https://verifier.example.com/verify",
      undefined,
      { txid: TXID, rawHex: "00" },
      { fetchImpl: (async () => new Response("unavailable", { status: 503 })) as typeof fetch },
    );
    expect(httpResult.ok).toBe(false);
    if (!httpResult.ok) {
      expect(httpResult.kind).toBe("http");
      expect(httpResult.error.status).toBe(503);
    }

    const oversized = await callQsbVerifier(
      "https://verifier.example.com/verify",
      undefined,
      { txid: TXID, rawHex: "00" },
      {
        fetchImpl: (async () => new Response("x".repeat(2_000), { status: 200 })) as typeof fetch,
        maxResponseBytes: 1_024,
      },
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.kind).toBe("invalid_response");

    const network = await callQsbVerifier(
      "https://verifier.example.com/verify",
      undefined,
      { txid: TXID, rawHex: "00" },
      {
        fetchImpl: (async () => {
          throw new Error("connection refused");
        }) as typeof fetch,
      },
    );
    expect(network.ok).toBe(false);
    if (!network.ok) expect(network.kind).toBe("network");
  });

  it("times out a verifier that never responds", async () => {
    const fetchImpl = (() => new Promise<Response>(() => undefined)) as typeof fetch;

    const result = await callQsbVerifier(
      "https://verifier.example.com/verify",
      undefined,
      { txid: TXID, rawHex: "00" },
      { fetchImpl, timeoutMs: 5 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("timeout");
      expect(result.error.kind).toBe("timeout");
    }
  });
});