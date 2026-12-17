import { describe, expect, it } from "vitest";
import { classifyScript, decodeTx, hexToBytes } from "../src/lib/txDecode";

const GENESIS_COINBASE =
  "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000";

// version 2, segwit, 1 input, 1 output of 1000 sats, 2 witness items
const SEGWIT_SYNTHETIC =
  "02000000" +
  "0001" +
  "01" +
  "aa".repeat(32) +
  "00000000" +
  "00" +
  "ffffffff" +
  "01" +
  "e803000000000000" +
  "16" +
  "0014" +
  "bb".repeat(20) +
  "02" +
  "01" +
  "cc" +
  "02" +
  "dddd" +
  "00000000";

describe("decodeTx", () => {
  it("decodes the genesis coinbase and reproduces its txid", async () => {
    const tx = await decodeTx(GENESIS_COINBASE);
    expect(tx.txid).toBe("4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b");
    expect(tx.segwit).toBe(false);
    expect(tx.wtxid).toBe(tx.txid);
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0].coinbase).toBe(true);
    expect(tx.outputs).toHaveLength(1);
    expect(tx.outputs[0].value).toBe(5_000_000_000);
    expect(tx.outputs[0].type).toBe("p2pk");
    expect(tx.size).toBe(GENESIS_COINBASE.length / 2);
  });

  it("decodes a segwit transaction and separates txid from wtxid", async () => {
    const tx = await decodeTx(SEGWIT_SYNTHETIC);
    expect(tx.segwit).toBe(true);
    expect(tx.inputs[0].witness).toEqual(["cc", "dddd"]);
    expect(tx.outputs[0].value).toBe(1000);
    expect(tx.outputs[0].address?.startsWith("bc1q")).toBe(true);
    expect(tx.txid).not.toBe(tx.wtxid);
    expect(tx.vsize).toBeLessThan(tx.size);
    expect(tx.totalOut).toBe(1000);
  });

  it("rejects garbage", async () => {
    await expect(decodeTx("zz")).rejects.toThrow();
    await expect(decodeTx("0100")).rejects.toThrow();
    await expect(decodeTx("")).rejects.toThrow();
  });
});

describe("classifyScript", () => {
  it("names the common script types", () => {
    expect(classifyScript(new Uint8Array()).type).toBe("empty");
    expect(classifyScript(hexToBytes("6a0568656c6c6f")).type).toBe("nulldata");
    expect(classifyScript(hexToBytes("6a0568656c6c6f")).data).toBe("hello");
    expect(classifyScript(hexToBytes("0014" + "11".repeat(20))).type).toBe("p2wpkh");
    expect(classifyScript(hexToBytes("0020" + "11".repeat(32))).type).toBe("p2wsh");
    expect(classifyScript(hexToBytes("5120" + "11".repeat(32))).type).toBe("p2tr");
    expect(classifyScript(hexToBytes("76a914" + "11".repeat(20) + "88ac")).type).toBe("p2pkh");
    expect(classifyScript(hexToBytes("a914" + "11".repeat(20) + "87")).type).toBe("p2sh");
  });
});
