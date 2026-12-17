import { describe, expect, it } from "vitest";
import { buildExplanationPrompt } from "../worker/ai";
import { detectPqsb } from "../worker/pqsb";
import type { EsploraTx } from "../worker/types";

function padOps(base: string[], size: number): string {
  const ops = [...base];
  while (ops.length < size) ops.push("61"); // OP_NOP
  return ops.join("");
}

function pqsbShapeTx(): EsploraTx {
  const script = padOps([...Array(40).fill("6d"), ...Array(10).fill("ab"), "ac"], 2205);
  return {
    txid: "ab".repeat(32),
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: "cd".repeat(32),
        vout: 1,
        prevout: { scriptpubkey: "0020" + "ef".repeat(32), scriptpubkey_asm: "", scriptpubkey_type: "v0_p2wsh", value: 28770 },
        scriptsig: "",
        scriptsig_asm: "",
        witness: [...Array(22).fill("00"), "00", script],
        is_coinbase: false,
        sequence: 0,
      },
    ],
    vout: [
      { scriptpubkey: "6a20" + "12".repeat(32), scriptpubkey_asm: "", scriptpubkey_type: "nulldata", value: 0 },
      { scriptpubkey: "0014" + "34".repeat(20), scriptpubkey_asm: "", scriptpubkey_type: "v0_p2wpkh", value: 20000 },
    ],
    size: 4000,
    weight: 9000,
    fee: 8000,
    status: { confirmed: true, block_height: 978456, block_time: 1796206312 },
  };
}

describe("buildExplanationPrompt", () => {
  it("feeds the full witness script and the PQSB fingerprint to the model", () => {
    const tx = pqsbShapeTx();
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(true);
    const prompt = buildExplanationPrompt(tx, hit, null);
    expect(prompt.user).toContain("strong segwit");
    expect(prompt.user).toContain("PQSB FINGERPRINT");
    expect(prompt.user).toContain(tx.vin[0].witness![2].slice(0, 200));
    expect(prompt.user).toContain("32-byte OP_RETURN nonce output: true");
    expect(prompt.user).toContain("REGISTRY: no row for this txid.");
    expect(prompt.system).toContain("per-try classical forgery bound");
    expect(prompt.promptChars).toBe(prompt.user.length + prompt.system.length);
  });

  it("says so when the transaction is not PQSB", () => {
    const tx = pqsbShapeTx();
    tx.vin[0].witness = ["00".repeat(10), "00", "51"];
    tx.vout = [{ scriptpubkey: "0014" + "34".repeat(20), scriptpubkey_asm: "", scriptpubkey_type: "v0_p2wpkh", value: 20000 }];
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(false);
    const prompt = buildExplanationPrompt(tx, hit, null);
    expect(prompt.user).toContain("none: no PQSB-shaped lock");
  });

  it("caps the context and marks the truncated script", () => {
    const tx = pqsbShapeTx();
    // a 200 kB witness script blows past the 120 k context budget
    tx.vin[0].witness = ["00".repeat(10), "00", "6d".repeat(200_000)];
    const hit = detectPqsb(tx);
    const prompt = buildExplanationPrompt(tx, hit, null);
    expect(prompt.promptChars).toBeLessThan(130_000);
    expect(prompt.user).toContain("truncated");
  });
});
