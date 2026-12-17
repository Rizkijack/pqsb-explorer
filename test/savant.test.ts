import { describe, expect, it } from "vitest";
import {
  buildAddressContext,
  buildBlockContext,
  buildPqsbContext,
  buildQuestionPrompt,
  buildSavantCacheKey,
  buildTransactionContext,
  hashSavantQuestion,
  MAX_SAVANT_CONTEXT_CHARS,
  normalizeSavantQuestion,
  normalizeSavantSubject,
  registryState,
  savantRegistryDimensions,
  validateSavantQuestion,
  type AddressStatsInput,
} from "../worker/savantContext";
import { detectPqsb } from "../worker/pqsb";
import type { EsploraBlock, EsploraTx, PqsbRegistryRow, PqsbRow } from "../worker/types";

function padOps(base: string[], size: number): string {
  const ops = [...base];
  while (ops.length < size) ops.push("61"); // OP_NOP
  return ops.join("");
}

function txAt(i: number): EsploraTx {
  return {
    txid: i.toString(16).padStart(64, "0"),
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: "cd".repeat(32),
        vout: 1,
        prevout: {
          scriptpubkey: "0014" + "ef".repeat(20),
          scriptpubkey_asm: "",
          scriptpubkey_type: "v0_p2wpkh",
          value: 50_000,
        },
        scriptsig: "",
        scriptsig_asm: "",
        witness: ["00"],
        is_coinbase: false,
        sequence: 0xfffffffd,
      },
    ],
    vout: [
      {
        scriptpubkey: "0014" + "34".repeat(20),
        scriptpubkey_asm: "",
        scriptpubkey_type: "v0_p2wpkh",
        value: 49_000,
      },
    ],
    size: 200,
    weight: 800,
    fee: 1_000,
    status: i % 2 === 0 ? { confirmed: true, block_height: 900_000 + i, block_time: 1_700_000_000 + i } : { confirmed: false },
  };
}

function pqsbTx(): EsploraTx {
  const script = padOps([...Array(20).fill("ac"), ...Array(5).fill("a6"), ...Array(10).fill("6d")], 2_686);
  const tx = txAt(1);
  tx.vin[0].witness = [...Array(22).fill("00"), "00", script];
  tx.vout.push({
    scriptpubkey: "6a20" + "12".repeat(32),
    scriptpubkey_asm: "",
    scriptpubkey_type: "nulldata",
    value: 0,
  });
  return tx;
}

const BLOCK: EsploraBlock = {
  id: "ab".repeat(32),
  height: 900_000,
  version: 0x20000000,
  timestamp: 1_700_000_000,
  tx_count: 100,
  size: 1_200_000,
  weight: 3_900_000,
  merkle_root: "cd".repeat(32),
  previousblockhash: "ef".repeat(32),
  mediantime: _toggleTime(1_700_000_000),
  nonce: 12345,
  bits: 0x17034219,
  difficulty: 123.456,
};

function _toggleTime(value: number): number {
  return value - 600;
}

const ADDRESS_STATS: AddressStatsInput = {
  chain_stats: {
    funded_txo_count: 120,
    funded_txo_sum: 9_000_000,
    spent_txo_count: 100,
    spent_txo_sum: 8_000_000,
    tx_count: 100,
  },
  mempool_stats: {
    funded_txo_count: 3,
    funded_txo_sum: 50_000,
    spent_txo_count: 1,
    spent_txo_sum: 10_000,
    tx_count: 5,
  },
};

function paperRow(txid: string): PqsbRow {
  return {
    txid,
    block_height: 900_000,
    block_hash: null,
    block_time: null,
    kind: "segwit",
    confidence: "strong",
    script_bytes: 2_686,
    ops: 40,
    witness_items: 24,
    level_hint: "~80-bit target",
    note: "Published in the paper",
    source: "paper",
    verified: 1,
    created_at: 1,
  };
}

describe("scoped Savant evidence", () => {
  it("builds network-aware transaction evidence with real fingerprint facts", () => {
    const tx = pqsbTx();
    const context = buildTransactionContext(tx, null, "signet");
    expect(context.scope).toBe("tx");
    expect(context.evidence.network).toBe("signet");
    expect(context.evidence.summary).toContain("Heuristic PQSB fingerprint");
    expect(context.evidence.facts).toContainEqual({ label: "Network", value: "signet" });
    expect(context.dataText).toContain(tx.vin[0].witness![23].slice(0, 200));
    expect(context.prompt.promptChars).toBe(context.prompt.user.length + context.prompt.system.length);
  });

  it("caps a transaction with many inputs at the total context budget", () => {
    const tx = txAt(2);
    tx.vin = Array.from({ length: 4_000 }, () => tx.vin[0]);
    const context = buildTransactionContext(tx, null, "mainnet");
    expect(context.prompt.promptChars).toBeLessThanOrEqual(MAX_SAVANT_CONTEXT_CHARS);
    expect(context.prompt.user).toContain("transaction context truncated");
    expect(context.evidence.truncated).toBe(true);
  });

  it("builds deterministic block evidence with an explicit sample limit", () => {
    const txs = Array.from({ length: 25 }, (_, i) => txAt(i));
    const a = buildBlockContext(BLOCK, txs, "mainnet", "900000");
    const b = buildBlockContext(BLOCK, txs, "mainnet", "900000");
    expect(a.dataText).toBe(b.dataText);
    expect(a.evidence.limits).toMatchObject({ sampled: 25, total: 100, unit: "transactions" });
    expect(a.evidence.truncated).toBe(true);
    expect(a.dataText).toContain(txs[24].txid);
    expect(a.evidence.summary).toContain("100 transactions");
    expect(a.prompt.promptChars).toBeLessThanOrEqual(MAX_SAVANT_CONTEXT_CHARS);
  });

  it("bounds address history to ten detailed transactions while keeping full counts", () => {
    const txs = Array.from({ length: 25 }, (_, i) => txAt(i));
    const context = buildAddressContext("bc1qexampleaddress", ADDRESS_STATS, txs, "mainnet");
    expect(context.evidence.limits).toMatchObject({ sampled: 10, total: 105, unit: "transactions" });
    expect(context.evidence.truncated).toBe(true);
    expect(context.dataText).toContain(txs[0].txid);
    expect(context.dataText).toContain(txs[9].txid);
    expect(context.dataText).not.toContain(txs[10].txid);
    expect(context.dataText).toContain("full counts, not a sample");
    expect(context.evidence.warnings.join(" ")).toContain("full chain and mempool counts");
  });

  it("exposes actual PQSB script bytes, witness items and nonce without calling a candidate verified", () => {
    const tx = pqsbTx();
    const context = buildPqsbContext(tx, null, "mainnet");
    const script = tx.vin[0].witness![23];
    const lines = context.evidence.sections.flatMap((section) => section.lines).join("\n");
    expect(context.evidence.summary).toContain("External verification is not recorded");
    expect(lines).toContain(script);
    expect(lines).toContain("6a20" + "12".repeat(32));
    expect(context.dataText).toContain("OP_CHECKSIG");
    expect(context.dataText).toContain("WITNESS[0]");
    expect(context.dataText).toContain("location: input 0 witness[23]");
    expect(context.evidence.facts).toContainEqual({ label: "Registry state", value: "not in registry" });
  });

  it("keeps paper verification distinct from heuristic detection", () => {
    const tx = pqsbTx();
    const context = buildPqsbContext(tx, paperRow(tx.txid), "mainnet");
    expect(registryState(paperRow(tx.txid))).toBe("paper verified");
    expect(context.evidence.summary).toContain("paper verified");
    expect(context.evidence.summary).toContain("still heuristic evidence");
    expect(context.evidence.summary).not.toContain("externally verified");
    expect(detectPqsb(tx).isPqsb).toBe(true);
  });

  it("keeps paper, manual review, and external verification dimensions independent", () => {
    const tx = pqsbTx();
    const enriched: PqsbRegistryRow = {
      ...paperRow(tx.txid),
      verified: 0,
      review_status: "under_review",
      review_note: "checking script",
      reviewer: "alice",
      reviewed_at: 123,
      review_updated_at: 124,
      paper_verified: false,
      external_verified: true,
      external_verified_at: 456,
      external_verifier_version: "qsb2-test",
      verification_count: 2,
      state: "externally_verified",
    };
    const dimensions = savantRegistryDimensions(enriched);
    expect(dimensions).toMatchObject({
      paperVerified: false,
      manualStatus: "under_review",
      externalVerified: true,
      externalVerifierVersion: "qsb2-test",
    });
    const context = buildPqsbContext(tx, enriched, "mainnet");
    expect(context.evidence.summary).toContain("external qsb2 verification");
    expect(context.evidence.summary).not.toContain("External verification is not recorded");
    expect(context.evidence.facts).toContainEqual({
      label: "Paper verification",
      value: "not paper verified",
    });
    expect(context.evidence.facts).toContainEqual({ label: "Manual review", value: "under_review" });
    expect(context.evidence.facts).toContainEqual({
      label: "External verification",
      value: "externally verified (qsb2-test)",
    });
    expect(context.dataText).toContain("external verification: externally verified");
    expect(context.dataText).not.toContain("external verification: not externally verified");
    expect(registryState(enriched)).toBe("externally verified");
  });

  it("includes the actual legacy output script and its opcode counts", () => {
    const tx = txAt(3);
    const script = padOps([...Array(3).fill("ae"), ...Array(2).fill("ab")], 9_987);
    tx.vout = [
      {
        scriptpubkey: script,
        scriptpubkey_asm: "",
        scriptpubkey_type: "nonstandard",
        value: 100_000,
      },
    ];
    const context = buildPqsbContext(tx, null, "mainnet");
    const lines = context.evidence.sections.flatMap((section) => section.lines).join("\n");
    expect(lines).toContain("location: output 0 scriptPubKey");
    expect(lines).toContain(script);
    expect(context.evidence.summary).toContain("Heuristic PQSB candidate");
    expect(context.dataText).toContain("3 OP_CHECKMULTISIG");
  });
});

describe("Savant cache keys and questions", () => {
  const base = {
    scope: "tx" as const,
    network: "mainnet" as const,
    subject: "ab".repeat(32),
    task: "explain" as const,
  };

  it("keys cache entries by scope, network, subject, context version and task", () => {
    const key = buildSavantCacheKey(base);
    expect(key).toContain("savant:v2:mainnet:tx:");
    expect(buildSavantCacheKey({ ...base, network: "testnet" })).not.toBe(key);
    expect(buildSavantCacheKey({ ...base, subject: "cd".repeat(32) })).not.toBe(key);
    expect(buildSavantCacheKey({ ...base, contextVersion: 3 })).not.toBe(key);
    expect(buildSavantCacheKey({ ...base, scope: "pqsb" })).not.toBe(key);
  });

  it("hashes normalized questions instead of putting their text in the cache key", () => {
    const a = hashSavantQuestion("  What   is this?  ");
    const b = hashSavantQuestion("What is this?");
    const c = hashSavantQuestion("Who received the output?");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(normalizeSavantQuestion("  What   is this?  ")).toBe("What is this?");
    const key = buildSavantCacheKey({ ...base, task: "answer", questionHash: a });
    expect(key).not.toContain("What is this");
    expect(buildSavantCacheKey({ ...base, task: "answer", questionHash: c })).not.toBe(key);
  });

  it("validates question length and control characters", () => {
    expect(validateSavantQuestion("  hello\nworld  ")).toBe("hello\nworld");
    expect(() => validateSavantQuestion("   ")).toThrow("question is required");
    expect(() => validateSavantQuestion("x".repeat(1001))).toThrow("1-1000");
    expect(() => validateSavantQuestion("bad\u0000question")).toThrow("control characters");
  });

  it("normalizes and validates scope subjects", () => {
    expect(normalizeSavantSubject("tx", "AB".repeat(32))).toBe("ab".repeat(32));
    expect(normalizeSavantSubject("tx", "not-a-txid")).toBeNull();
    expect(normalizeSavantSubject("block", "000900000")).toBe("900000");
    expect(normalizeSavantSubject("address", "../../etc/passwd")).toBeNull();
  });

  it("clips Q&A prompts to the long-context budget with a visible label", () => {
    const tx = txAt(1);
    const context = {
      ...buildTransactionContext(tx, null, "mainnet"),
      dataText: "x".repeat(200_000),
    };
    const prompt = buildQuestionPrompt(context, "What is in this context?");
    expect(prompt.promptChars).toBeLessThanOrEqual(MAX_SAVANT_CONTEXT_CHARS);
    expect(prompt.user).toContain("context for question truncated");
    expect(prompt.user).toContain("What is in this context?");
  });
});