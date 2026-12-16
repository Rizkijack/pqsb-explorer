import { describe, expect, it } from "vitest";
import { countOps, detectPqsb } from "../worker/pqsb";
import type { EsploraTx } from "../worker/types";

function padOps(base: string[], size: number): string {
  const ops = [...base];
  while (ops.length < size) ops.push("61"); // OP_NOP
  return ops.join("");
}

function txWithWitness(scriptHex: string, extraVout: EsploraTx["vout"] = []): EsploraTx {
  return {
    txid: "11".repeat(32),
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: "22".repeat(32),
        vout: 0,
        prevout: null,
        scriptsig: "",
        scriptsig_asm: "",
        witness: ["00".repeat(10), "00", scriptHex],
        is_coinbase: false,
        sequence: 0,
      },
    ],
    vout: extraVout,
    size: 1200,
    weight: 4800,
    fee: 1000,
    status: { confirmed: true, block_height: 900000 },
  };
}

describe("countOps", () => {
  it("counts signature and pool opcodes", () => {
    const c = countOps("acacaca66d6dab7a79");
    expect(c.ops).toBe(9);
    expect(c.checksig).toBe(3);
    expect(c.ripemd160).toBe(1);
    expect(c.twodrop).toBe(2);
    expect(c.codeseparator).toBe(1);
    expect(c.roll).toBe(1);
    expect(c.pick).toBe(1);
  });

  it("skips pushed data", () => {
    // push 3 bytes (01 aa bb cc) then OP_CHECKSIG
    const c = countOps("03aabbccac");
    expect(c.ops).toBe(2);
    expect(c.checksig).toBe(1);
  });
});

describe("detectPqsb", () => {
  it("flags a PQSB-shaped segwit witness script", () => {
    const ops = [...Array(20).fill("ac"), ...Array(5).fill("a6"), ...Array(10).fill("6d")];
    const tx = txWithWitness(padOps(ops, 2686), [
      { scriptpubkey: "6a20" + "ab".repeat(32), scriptpubkey_asm: "OP_RETURN", scriptpubkey_type: "nulldata", value: 0 },
    ]);
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(true);
    expect(hit.kind).toBe("segwit");
    expect(hit.confidence).toBe("strong");
    expect(hit.scriptBytes).toBe(2686);
    expect(hit.hasNonceOutput).toBe(true);
  });

  it("flags a PQSB-shaped legacy output", () => {
    const ops = [...Array(3).fill("ae"), ...Array(2).fill("ab")];
    const script = padOps(ops, 9987);
    const tx = txWithWitness("51", [
      { scriptpubkey: script, scriptpubkey_asm: "", scriptpubkey_type: "nonstandard", value: 100000 },
    ]);
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(true);
    expect(hit.kind).toBe("legacy");
    expect(hit.scriptBytes).toBe(9987);
  });

  it("flags a PQSB-shaped legacy prevout (the script being spent)", () => {
    const script = padOps([...Array(4).fill("ab"), "ac"], 9987);
    const tx = txWithWitness("51", []);
    tx.vin[0].prevout = {
      scriptpubkey: script,
      scriptpubkey_asm: "",
      scriptpubkey_type: "unknown",
      value: 28159,
    };
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(true);
    expect(hit.kind).toBe("legacy");
  });

  it("leaves an ordinary transaction alone", () => {
    const tx = txWithWitness("7c82", [
      { scriptpubkey: "0014" + "cd".repeat(20), scriptpubkey_asm: "", scriptpubkey_type: "v0_p2wpkh", value: 5000 },
    ]);
    const hit = detectPqsb(tx);
    expect(hit.isPqsb).toBe(false);
    expect(hit.confidence).toBe("none");
  });
});
