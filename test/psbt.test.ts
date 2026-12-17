import { describe, expect, it, vi } from "vitest";
import { base64, hex } from "@scure/base";
import { Transaction } from "@scure/btc-signer";
import { p2pkh, p2wpkh } from "@scure/btc-signer/payment.js";
import { NETWORK, TEST_NETWORK, pubECDSA } from "@scure/btc-signer/utils.js";
import {
  combinePsbts,
  derivePsbtFee,
  extractRawTransaction,
  finalizeAndExtract,
  finalizePsbt,
  MAX_PSBT_BYTES,
  MAX_PSBT_TEXT_CHARS,
  PSBT_BROADCAST_HANDOFF_KEY,
  parsePsbt,
  parsePsbtBytes,
  parsePsbtText,
  psbtToBase64,
  psbtToHex,
  readRawTxForBroadcast,
  roundTripPsbt,
  scriptToKnownAddressKey,
  storeRawTxForBroadcast,
  clearRawTxForBroadcast,
} from "../src/lib/psbt";
import {
  buildKnownAddressDerivations,
  ledgerErrorMessage,
  normalizeLedgerAccountPath,
  verifyLedgerSignedPsbt,
} from "../src/lib/ledger";
import * as ledgerLib from "../src/lib/ledger";
import * as psbtLib from "../src/lib/psbt";

// Test-only keys. Never used by the UI or library.
const PRIV_A = hex.decode(`${"00".repeat(31)}01`);
const PRIV_B = hex.decode(`${"00".repeat(31)}02`);
const PUB_A = pubECDSA(PRIV_A);
const PUB_B = pubECDSA(PRIV_B);
const FINGERPRINT = 0xdeadbeef;

function payment(pub: Uint8Array, network: "mainnet" | "testnet" = "mainnet") {
  return p2wpkh(pub, network === "mainnet" ? NETWORK : TEST_NETWORK);
}

function makeUnsigned(
  priv: Uint8Array,
  opts: {
    network?: "mainnet" | "testnet";
    txidByte?: string;
    inputAmount?: bigint;
    outputAmount?: bigint;
    derivation?: boolean;
  } = {},
): Uint8Array {
  const network = opts.network ?? "mainnet";
  const pay = payment(pubECDSA(priv), network);
  const tx = new Transaction();
  tx.addInput({
    txid: (opts.txidByte ?? "11").repeat(32),
    index: 1,
    sequence: 0xfffffffd,
    witnessUtxo: { amount: opts.inputAmount ?? 100_000n, script: pay.script },
    bip32Derivation: opts.derivation
      ? [[pubECDSA(priv), { fingerprint: FINGERPRINT, path: [0x80000054, 0x80000000, 0x80000000, 0, 0] }]]
      : undefined,
  });
  tx.addOutput({ script: pay.script, amount: opts.outputAmount ?? 90_000n });
  return tx.toPSBT();
}

function makeTwoInputUnsigned(): Uint8Array {
  const payA = payment(PUB_A);
  const payB = payment(PUB_B);
  const tx = new Transaction();
  tx.addInput({
    txid: "aa".repeat(32),
    index: 0,
    witnessUtxo: { amount: 60_000n, script: payA.script },
    bip32Derivation: [[PUB_A, { fingerprint: FINGERPRINT, path: [0x80000054, 0x80000000, 0x80000000, 0, 0] }]],
  });
  tx.addInput({
    txid: "bb".repeat(32),
    index: 1,
    witnessUtxo: { amount: 50_000n, script: payB.script },
    bip32Derivation: [[PUB_B, { fingerprint: FINGERPRINT, path: [0x80000054, 0x80000000, 0x80000000, 0, 1] }]],
  });
  tx.addOutput({ script: payA.script, amount: 100_000n });
  return tx.toPSBT();
}

function signInput(psbt: Uint8Array, priv: Uint8Array, index: number): Uint8Array {
  const tx = Transaction.fromPSBT(psbt);
  tx.signIdx(priv, index);
  return tx.toPSBT();
}

function readVarInt(bytes: Uint8Array, offset: number): { value: number; size: number } {
  const first = bytes[offset];
  if (first < 0xfd) return { value: first, size: 1 };
  if (first === 0xfd) return { value: bytes[offset + 1] | (bytes[offset + 2] << 8), size: 3 };
  if (first === 0xfe) {
    return {
      value: (bytes[offset + 1] | (bytes[offset + 2] << 8) | (bytes[offset + 3] << 16) | (bytes[offset + 4] << 24)) >>> 0,
      size: 5,
    };
  }
  throw new Error("Unexpected 64-bit varint in test fixture");
}

function varInt(value: number): Uint8Array {
  if (value < 0xfd) return Uint8Array.of(value);
  if (value <= 0xffff) return Uint8Array.of(0xfd, value & 0xff, value >> 8);
  return Uint8Array.of(0xfe, value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Insert an unknown global key-value row before the global separator. */
function injectGlobalUnknown(psbt: Uint8Array, keyType: number, value: Uint8Array): Uint8Array {
  let offset = 5;
  const globalRows: Uint8Array[] = [psbt.slice(0, 5)];
  for (;;) {
    const rowStart = offset;
    const keyLen = readVarInt(psbt, offset);
    offset += keyLen.size;
    if (keyLen.value === 0) {
      const key = concat(varInt(1), Uint8Array.of(keyType));
      const row = concat(key, varInt(value.length), value);
      return concat(...globalRows, row, psbt.slice(rowStart));
    }
    offset += keyLen.value;
    const valueLen = readVarInt(psbt, offset);
    offset += valueLen.size + valueLen.value;
    globalRows.push(psbt.slice(rowStart, offset));
  }
}

describe("PSBT parsing and round-trip", () => {
  it("decodes a valid PSBT, amounts, status and BIP32 derivations", () => {
    const bytes = makeUnsigned(PRIV_A, { derivation: true });
    const decoded = parsePsbt(bytes);
    expect(decoded.psbtVersion).toBe(0);
    expect(decoded.inputs).toHaveLength(1);
    expect(decoded.outputs).toHaveLength(1);
    expect(decoded.inputs[0].amountSats).toBe(100_000n);
    expect(decoded.outputs[0].amountSats).toBe(90_000n);
    expect(decoded.inputs[0].address?.startsWith("bc1q")).toBe(true);
    expect(decoded.outputs[0].address?.startsWith("bc1q")).toBe(true);
    expect(decoded.fee.feeSats).toBe(10_000n);
    expect(decoded.fee.reason).toBeNull();
    expect(decoded.status).toBe("unsigned");
    expect(decoded.hasBip32Derivation).toBe(true);
    expect(decoded.inputs[0].derivations[0]).toMatchObject({
      kind: "bip32",
      fingerprint: "deadbeef",
      path: "m/84'/0'/0'/0/0",
    });
    expect(decoded.rawTxHex).toBeNull();
    expect(psbtToBase64(bytes)).toBe(base64.encode(bytes));
    expect(psbtToHex(bytes)).toBe(hex.encode(bytes));
  });

  it("accepts base64 and hex text, with whitespace", () => {
    const bytes = makeUnsigned(PRIV_A);
    const b64 = base64.encode(bytes);
    const wrapped = `\n  ${b64.replace(/(.{24})/g, "$1\n")}  `;
    expect(parsePsbtText(wrapped)).toEqual(bytes);
    expect(parsePsbtText(hex.encode(bytes).toUpperCase())).toEqual(bytes);
    expect(parsePsbt(b64).hex).toBe(hex.encode(bytes));
  });

  it("round-trips PSBTs and preserves unknown global fields", () => {
    const bytes = makeUnsigned(PRIV_A, { derivation: true });
    expect(roundTripPsbt(bytes)).toEqual(bytes);

    const withUnknown = injectGlobalUnknown(bytes, 0xef, Uint8Array.of(1, 2, 3));
    const decoded = parsePsbt(withUnknown);
    const roundTripped = roundTripPsbt(withUnknown);
    expect(roundTripped).toEqual(withUnknown);
    expect(decoded.base64).toBe(base64.encode(withUnknown));
  });

  it("handles PSBTv2 transactions", () => {
    const pay = payment(PUB_A);
    const tx = new Transaction({ PSBTVersion: 2 });
    tx.addInput({ txid: "11".repeat(32), index: 0, witnessUtxo: { amount: 10_000n, script: pay.script } });
    tx.addOutput({ script: pay.script, amount: 9_000n });
    const bytes = tx.toPSBT(2);
    const decoded = parsePsbt(bytes);
    expect(decoded.psbtVersion).toBe(2);
    expect(decoded.inputs).toHaveLength(1);
    expect(decoded.outputs).toHaveLength(1);
    expect(decoded.fee.feeSats).toBe(1_000n);
    expect(roundTripPsbt(bytes)).toEqual(bytes);
  });

  it("rejects malformed and oversized input", () => {
    expect(() => parsePsbtText("")).toThrow(/paste/i);
    expect(() => parsePsbtText("this is not a psbt!")).toThrow();
    expect(() => parsePsbtText("cHNidP8=")).toThrow();
    expect(() => parsePsbtBytes(Uint8Array.of(1, 2, 3))).toThrow(/magic/i);
    expect(() => parsePsbtBytes(new Uint8Array(MAX_PSBT_BYTES + 1))).toThrow(/too large/i);
    expect(() => parsePsbtText("a".repeat(MAX_PSBT_TEXT_CHARS + 1))).toThrow(/too large/i);
  });
});

describe("fee and network handling", () => {
  it("derives fees from verified prevouts", () => {
    const prev = new Transaction();
    const pay = payment(PUB_A);
    prev.addInput({ txid: "00".repeat(32), index: 0 });
    prev.addOutput({ script: pay.script, amount: 50_000n });
    const rawPrev = prev.toBytes();

    const tx = new Transaction();
    tx.addInput({ txid: prev.id, index: 0, nonWitnessUtxo: rawPrev });
    tx.addOutput({ script: pay.script, amount: 40_000n });

    const decoded = parsePsbt(tx.toPSBT());
    expect(decoded.inputs[0].amountSats).toBe(50_000n);
    expect(decoded.fee).toMatchObject({ inputTotalSats: 50_000n, outputTotalSats: 40_000n, feeSats: 10_000n });
    expect(decoded.inputs[0].amountSource).toBe("nonWitnessUtxo");
    expect(decoded.inputs[0].verified).toBe(true);
    expect(decoded.fee.amountSource).toBe("nonWitnessUtxo");
    expect(decoded.fee.verified).toBe(true);
    expect(decoded.fee.warnings).toEqual([]);
  });

  it("does not invent a fee when a prevout is unavailable", () => {
    const pay = payment(PUB_A);
    const tx = new Transaction();
    tx.addInput({ txid: "22".repeat(32), index: 0 });
    tx.addOutput({ script: pay.script, amount: 1_000n });
    const decoded = parsePsbt(tx.toPSBT());
    expect(decoded.inputs[0].amountSats).toBeNull();
    expect(decoded.fee.feeSats).toBeNull();
    expect(decoded.fee.reason).toMatch(/cannot be calculated safely/i);
    expect(derivePsbtFee([tx.getInput(0)], [tx.getOutput(0)]).feeSats).toBeNull();
  });

  it("marks witness-only fee amounts as unverified with a warning", () => {
    const bytes = makeUnsigned(PRIV_A);
    const decoded = parsePsbt(bytes);
    expect(decoded.inputs[0].amountSource).toBe("witnessUtxo");
    expect(decoded.inputs[0].verified).toBe(false);
    expect(decoded.fee.feeSats).toBe(10_000n);
    expect(decoded.fee.amountSource).toBe("witnessUtxo");
    expect(decoded.fee.verified).toBe(false);
    expect(decoded.fee.warnings.join(" ")).toMatch(/unverified|not matched/i);
  });

  it("rejects legacy inputs that only provide witnessUtxo", () => {
    const legacy = p2pkh(PUB_A);
    const tx = new Transaction();
    tx.addInput({
      txid: "44".repeat(32),
      index: 0,
      witnessUtxo: { amount: 50_000n, script: legacy.script },
    });
    tx.addOutput({ script: legacy.script, amount: 40_000n });
    const decoded = parsePsbt(tx.toPSBT());
    expect(decoded.inputs[0].amountSats).toBeNull();
    expect(decoded.inputs[0].amountSource).toBeNull();
    expect(decoded.inputs[0].verified).toBe(false);
    expect(decoded.fee.feeSats).toBeNull();
    expect(decoded.fee.reason).toMatch(/legacy|nonWitnessUtxo/i);
    expect(derivePsbtFee([tx.getInput(0)], [tx.getOutput(0)]).feeSats).toBeNull();
  });

  it("rejects a nonWitnessUtxo whose txid or index does not match the outpoint", () => {
    const pay = payment(PUB_A);
    const prevA = new Transaction();
    prevA.addInput({ txid: "00".repeat(32), index: 0 });
    prevA.addOutput({ script: pay.script, amount: 50_000n });
    const prevB = new Transaction();
    prevB.addInput({ txid: "01".repeat(32), index: 0 });
    prevB.addOutput({ script: pay.script, amount: 99_000n });

    const wrongTx = new Transaction();
    wrongTx.addInput({ txid: prevA.id, index: 0, nonWitnessUtxo: prevA.toBytes() });
    wrongTx.addOutput({ script: pay.script, amount: 40_000n });
    const prevBInput = new Transaction();
    prevBInput.addInput({ txid: prevB.id, index: 0, nonWitnessUtxo: prevB.toBytes() });
    const mismatched = {
      ...prevBInput.getInput(0),
      txid: wrongTx.getInput(0).txid,
      index: 0,
    };
    const wrongFee = derivePsbtFee([mismatched], [wrongTx.getOutput(0)]);
    expect(wrongFee.feeSats).toBeNull();
    expect(wrongFee.reason).toMatch(/does not match/i);

    const badIndex = { ...wrongTx.getInput(0), index: 7 };
    const indexFee = derivePsbtFee([badIndex], [wrongTx.getOutput(0)]);
    expect(indexFee.feeSats).toBeNull();
    expect(indexFee.reason).toMatch(/index|does not contain/i);
  });

  it("rejects negative or absurd implied fees", () => {
    const pay = payment(PUB_A);
    const tx = new Transaction();
    tx.addInput({ txid: "33".repeat(32), index: 0, witnessUtxo: { amount: 1_000n, script: pay.script } });
    tx.addOutput({ script: pay.script, amount: 2_000n });
    const decoded = parsePsbt(tx.toPSBT());
    expect(decoded.fee.feeSats).toBeNull();
    expect(decoded.fee.reason).toMatch(/negative/i);
  });

  it("renders addresses for the selected network", () => {
    const bytes = makeUnsigned(PRIV_A, { network: "testnet" });
    expect(parsePsbt(bytes, { network: "mainnet" }).outputs[0].address?.startsWith("bc1q")).toBe(true);
    expect(parsePsbt(bytes, { network: "testnet" }).outputs[0].address?.startsWith("tb1q")).toBe(true);
    expect(parsePsbt(bytes, { network: "signet" }).outputs[0].address?.startsWith("tb1q")).toBe(true);
    expect(parsePsbt(bytes, { network: "testnet4" }).outputs[0].address?.startsWith("tb1q")).toBe(true);
  });

  it("produces Ledger-compatible script hash keys", () => {
    const pay = payment(PUB_A);
    expect(scriptToKnownAddressKey(pay.script)).toBe(hex.encode(pay.script.slice(2, 22)));
    const legacy = p2pkh(PUB_A);
    expect(scriptToKnownAddressKey(legacy.script)).toBe(hex.encode(legacy.script.slice(3, 23)));
    expect(scriptToKnownAddressKey(Uint8Array.of(0x6a, 0x01, 0x00))).toBeNull();
  });
});

describe("combine, finalize and extract", () => {
  it("combines independent signatures, finalizes and extracts a raw transaction", () => {
    const unsigned = makeTwoInputUnsigned();
    const signedA = signInput(unsigned, PRIV_A, 0);
    const signedB = signInput(unsigned, PRIV_B, 1);

    const combined = combinePsbts([signedA, signedB]);
    const combinedInfo = parsePsbt(combined);
    expect(combinedInfo.status).toBe("signed");
    expect(combinedInfo.inputs.every((i) => i.status === "signed")).toBe(true);

    const finalized = finalizePsbt(combined);
    const finalInfo = parsePsbt(finalized);
    expect(finalInfo.status).toBe("finalized");
    expect(finalInfo.rawTxHex).toBeTruthy();
    expect(finalInfo.inputs.every((i) => i.status === "finalized")).toBe(true);

    const extracted = extractRawTransaction(finalized);
    expect(extracted.hex).toBe(finalInfo.rawTxHex);
    expect(extracted.txid).toHaveLength(64);
    expect(Transaction.fromRaw(extracted.bytes).id).toBe(extracted.txid);

    const both = finalizeAndExtract(combined);
    expect(both.transaction.hex).toBe(extracted.hex);

    const partiallyFinalized = Transaction.fromPSBT(combined);
    partiallyFinalized.finalizeIdx(0);
    const fromPartial = finalizePsbt(partiallyFinalized.toPSBT());
    expect(parsePsbt(fromPartial).status).toBe("finalized");
  });

  it("refuses incompatible PSBTs and extraction before finalization", () => {
    const a = makeUnsigned(PRIV_A, { txidByte: "11" });
    const b = makeUnsigned(PRIV_A, { txidByte: "44" });
    expect(() => combinePsbts([a, b])).toThrow();
    expect(() => extractRawTransaction(a)).toThrow(/unfinalized|not finalized/i);
    expect(() => finalizePsbt(a)).toThrow();
    expect(() => combinePsbts([])).toThrow(/at least one/i);
  });
});

describe("Broadcast handoff", () => {
  it("stores extracted hex under the documented key and validates it", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
    try {
      const clean = storeRawTxForBroadcast(" 0200AABB\n");
      expect(clean).toBe("0200aabb");
      expect(store.get(PSBT_BROADCAST_HANDOFF_KEY)).toBe("0200aabb");
      expect(readRawTxForBroadcast()).toBe("0200aabb");
      clearRawTxForBroadcast();
      expect(readRawTxForBroadcast()).toBeNull();
      expect(() => storeRawTxForBroadcast("not hex")).toThrow(/hex/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Ledger integration helpers", () => {
  it("normalizes account paths and builds Ledger-shaped known derivations", () => {
    expect(normalizeLedgerAccountPath("84'/0'/0'")).toBe("m/84'/0'/0'");
    expect(normalizeLedgerAccountPath("m/49'/0'/1'")).toBe("m/49'/0'/1'");
    expect(() => normalizeLedgerAccountPath("")).toThrow(/account path/i);

    const pay = payment(PUB_A);
    const map = buildKnownAddressDerivations([
      { script: pay.script, pubkey: PUB_A, path: "m/84'/0'/0'/0/0" },
    ]);
    const key = hex.encode(pay.script.slice(2, 22));
    expect([...map.keys()]).toEqual([key]);
    expect(map.get(key)?.path).toEqual([0x80000054, 0x80000000, 0x80000000, 0, 0]);
    expect(Uint8Array.from(map.get(key)!.pubkey)).toEqual(PUB_A);

    expect(ledgerErrorMessage(Object.assign(new Error("denied"), { statusCode: 0x6985 }))).toMatch(/rejected/i);
    expect(ledgerErrorMessage(new Error("navigator.hid is not supported"))).toMatch(/WebHID/i);
  });

  it("rejects a no-op Ledger result when finalization is off", () => {
    const unsigned = makeUnsigned(PRIV_A, { derivation: true });
    const before = parsePsbt(unsigned);
    expect(() => verifyLedgerSignedPsbt(before, unsigned, false)).toThrow(/without adding a new signature/i);

    const signed = signInput(unsigned, PRIV_A, 0);
    expect(verifyLedgerSignedPsbt(before, signed, false).inputs[0].signatureCount).toBeGreaterThan(0);
  });

  it("requires finalized PSBT and matching raw tx when finalization is on", () => {
    const unsigned = makeUnsigned(PRIV_A, { derivation: true });
    const before = parsePsbt(unsigned);
    expect(() => verifyLedgerSignedPsbt(before, unsigned, true, "00")).toThrow(/not fully finalized/i);

    const signed = signInput(unsigned, PRIV_A, 0);
    const finalized = finalizePsbt(signed);
    const extracted = extractRawTransaction(finalized);
    const verified = verifyLedgerSignedPsbt(before, finalized, true, extracted.hex);
    expect(verified.finalized).toBe(true);
    expect(verified.rawTxHex).toBe(extracted.hex);

    expect(() => verifyLedgerSignedPsbt(before, finalized, true, "00")).toThrow(/does not match/i);
    expect(() => verifyLedgerSignedPsbt(before, finalized, true, undefined)).toThrow(/did not return/i);
  });

  it("keeps preflight safe outside a browser", async () => {
    const result = await ledgerLib.preflightLedger(true);
    expect(result.ready).toBe(false);
    expect(result.supported).toBe(false);
  });
});

describe("private-key surface", () => {
  it("exposes no private-key or recovery-phrase entry points", () => {
    for (const api of [psbtLib, ledgerLib]) {
      const names = Object.keys(api);
      expect(names.some((name) => /seed|xprv|wif|private.?key/i.test(name))).toBe(false);
    }
    // A WIF-looking string is not a PSBT and must never be accepted as one.
    expect(() => parsePsbtText("5HueCGU8rMjxEXxiPuD5BDuRaPq8W2g7Y7oH5C6q8u8Y5F4W4J1K")).toThrow();
  });
});