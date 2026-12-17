// PSBT parsing, inspection, combination, finalization and extraction.
//
// Design goals:
// - Browser + Node safe (no Buffer dependency, no DOM access in the pure helpers).
// - Bounded input: oversized or malformed PSBTs are rejected before decoding.
// - Unknown/proprietary PSBT fields are preserved on round-trip via @scure/btc-signer.
// Fees are only reported when every prevout amount is available and, for
// legacy inputs, matched to the referenced outpoint.
// - No private-key material is ever accepted by this module.

import { base64, hex } from "@scure/base";
import { Address, OutScript, RawTx, Transaction } from "@scure/btc-signer";
import type { TransactionInput, TransactionOutput } from "@scure/btc-signer/psbt.js";
import { NETWORK, TEST_NETWORK, type BTC_NETWORK } from "@scure/btc-signer/utils.js";
import { classifyScript } from "./txDecode";

export const MAX_PSBT_BYTES = 1_000_000;
export const MAX_PSBT_TEXT_CHARS = MAX_PSBT_BYTES * 2 + 1024;

/** sessionStorage key used by the PSBT -> Broadcast handoff. */
export const PSBT_BROADCAST_HANDOFF_KEY = "pqsb.psbt.rawTxHex";

const MAX_MONEY_SATS = 21_000_000n * 100_000_000n;
const PSBT_MAGIC = [0x70, 0x73, 0x62, 0x74, 0xff] as const;

/** Unknown and proprietary PSBT rows are retained by default. */
const TX_OPTS = {
  unknown: "ignore",
  proprietary: "ignore",
  allowUnknownOutputs: true,
} as const;

export type PsbtNetwork = "mainnet" | "testnet" | "testnet4" | "signet";

export interface PsbtParseOptions {
  network?: PsbtNetwork;
  maxBytes?: number;
}

export type PsbtInputStatus = "unsigned" | "signed" | "finalized";
export type PsbtSigningStatus = "empty" | "unsigned" | "partially-signed" | "signed" | "finalized";
export type PsbtAmountSource = "nonWitnessUtxo" | "witnessUtxo";
export type PsbtFeeAmountSource = PsbtAmountSource | "mixed";

export interface PsbtDerivation {
  kind: "bip32" | "taproot";
  pubkey: string;
  fingerprint: string;
  path: string;
  leafHashes?: string[];
}

export interface PsbtInputSummary {
  index: number;
  txid: string;
  vout: number;
  sequence: number;
  amountSats: bigint | null;
  /** Where amountSats came from; null when no usable prevout data exists. */
  amountSource: PsbtAmountSource | null;
  /** True only when the amount is backed by a matched nonWitnessUtxo. */
  verified: boolean;
  scriptHex: string | null;
  scriptType: string | null;
  address: string | null;
  status: PsbtInputStatus;
  hasSignature: boolean;
  /** Number of partial/taproot signatures present (used to detect no-op signers). */
  signatureCount: number;
  hasFinalScript: boolean;
  hasBip32Derivation: boolean;
  derivations: PsbtDerivation[];
}

export interface PsbtOutputSummary {
  index: number;
  amountSats: bigint | null;
  scriptHex: string;
  scriptType: string;
  address: string | null;
  data?: string;
}

export interface PsbtFeeInfo {
  inputTotalSats: bigint | null;
  outputTotalSats: bigint | null;
  feeSats: bigint | null;
  /** Why the fee is unavailable; null when feeSats is known. */
  reason: string | null;
  /** Provenance of the input amounts used for the fee. */
  amountSource: PsbtFeeAmountSource | null;
  /** False for witness-only/mixed fees: the amounts are not matched to prev txs. */
  verified: boolean;
  /** Prominent caveats even when a numeric fee can be displayed. */
  warnings: string[];
}

export interface DecodedPsbt {
  bytes: Uint8Array;
  base64: string;
  hex: string;
  psbtVersion: number;
  txVersion: number;
  lockTime: number;
  network: PsbtNetwork;
  inputs: PsbtInputSummary[];
  outputs: PsbtOutputSummary[];
  fee: PsbtFeeInfo;
  status: PsbtSigningStatus;
  finalized: boolean;
  hasBip32Derivation: boolean;
  rawTxHex: string | null;
  extractionError: string | null;
}

export interface ExtractedTransaction {
  bytes: Uint8Array;
  hex: string;
  txid: string;
}

function networkParams(network: PsbtNetwork): BTC_NETWORK {
  return network === "mainnet" ? NETWORK : TEST_NETWORK;
}

function byteLimit(options?: PsbtParseOptions): number {
  const requested = options?.maxBytes ?? MAX_PSBT_BYTES;
  if (!Number.isSafeInteger(requested) || requested <= 0) return MAX_PSBT_BYTES;
  return Math.min(requested, MAX_PSBT_BYTES);
}

function boundedBytes(input: Uint8Array, options?: PsbtParseOptions): Uint8Array {
  if (!(input instanceof Uint8Array)) throw new Error("PSBT data must be a Uint8Array");
  const limit = byteLimit(options);
  if (input.length === 0) throw new Error("PSBT is empty");
  if (input.length > limit) throw new Error(`PSBT is too large (${input.length} bytes; limit ${limit})`);
  for (let i = 0; i < PSBT_MAGIC.length; i++) {
    if (input[i] !== PSBT_MAGIC[i]) throw new Error("Not a PSBT: missing PSBT magic bytes");
  }
  return Uint8Array.from(input);
}

/**
 * Decode a PSBT from base64 or hex text. Whitespace around/inside the payload is
 * ignored for copy/paste convenience; all other malformed input is rejected.
 */
function decodePsbtText(text: string, options?: PsbtParseOptions): Uint8Array {
  if (typeof text !== "string") throw new Error("PSBT input must be text");
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Paste a PSBT in base64 or hex");
  if (trimmed.length > MAX_PSBT_TEXT_CHARS) {
    throw new Error(`PSBT text is too large (limit ${MAX_PSBT_TEXT_CHARS} characters)`);
  }
  const compact = trimmed.replace(/\s+/g, "");
  if (!compact) throw new Error("Paste a PSBT in base64 or hex");

  let bytes: Uint8Array;
  if (/^[0-9a-fA-F]+$/.test(compact)) {
    if (compact.length % 2 !== 0) throw new Error("Hex PSBT must have an even number of characters");
    bytes = hex.decode(compact);
  } else {
    bytes = base64.decode(compact);
  }
  return boundedBytes(bytes, options);
}

function decodePsbtInput(input: string | Uint8Array, options?: PsbtParseOptions): Uint8Array {
  return typeof input === "string" ? decodePsbtText(input, options) : boundedBytes(input, options);
}

function transactionFromBytes(bytes: Uint8Array): Transaction {
  try {
    return Transaction.fromPSBT(bytes, TX_OPTS);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid PSBT: ${message}`);
  }
}

/**
 * Decode and validate a PSBT from base64 or hex text. Whitespace around/inside
 * the payload is ignored for copy/paste convenience; malformed PSBTs throw.
 */
export function parsePsbtText(text: string, options?: PsbtParseOptions): Uint8Array {
  const bytes = decodePsbtText(text, options);
  transactionFromBytes(bytes);
  return bytes;
}

/** Validate, bound and decode a binary PSBT. */
export function parsePsbtBytes(input: Uint8Array, options?: PsbtParseOptions): Uint8Array {
  const bytes = boundedBytes(input, options);
  transactionFromBytes(bytes);
  return bytes;
}

function parseTransaction(input: string | Uint8Array, options?: PsbtParseOptions): Transaction {
  return transactionFromBytes(decodePsbtInput(input, options));
}

export function formatBip32Path(path: readonly number[]): string {
  let out = "m";
  for (const element of path) {
    if (!Number.isInteger(element) || element < 0 || element > 0xffffffff) {
      throw new Error(`Invalid BIP32 path element: ${element}`);
    }
    const hardened = element >= 0x80000000;
    const index = hardened ? element - 0x80000000 : element;
    out += `/${index}${hardened ? "'" : ""}`;
  }
  return out;
}

function fingerprintHex(fingerprint: number): string {
  return (fingerprint >>> 0).toString(16).padStart(8, "0");
}

function inputDerivations(input: TransactionInput): PsbtDerivation[] {
  const out: PsbtDerivation[] = [];
  for (const [pubkey, der] of input.bip32Derivation ?? []) {
    out.push({
      kind: "bip32",
      pubkey: hex.encode(pubkey),
      fingerprint: fingerprintHex(der.fingerprint),
      path: formatBip32Path(der.path),
    });
  }
  for (const [pubkey, der] of input.tapBip32Derivation ?? []) {
    out.push({
      kind: "taproot",
      pubkey: hex.encode(pubkey),
      fingerprint: fingerprintHex(der.der.fingerprint),
      path: formatBip32Path(der.der.path),
      leafHashes: der.hashes.map((h) => hex.encode(h)),
    });
  }
  return out;
}

interface PrevoutInfo {
  amount: bigint;
  script: Uint8Array;
  source: PsbtAmountSource;
  verified: boolean;
}

interface PrevoutResolution {
  info: PrevoutInfo | null;
  reason: string | null;
}

function requiresNonWitnessUtxo(input: TransactionInput, script: Uint8Array): boolean {
  const type = classifyScript(script).type;
  if (type === "p2pkh" || type === "p2pk") return true;
  if (type === "p2sh") {
    // A nested witness redeemScript can safely use witnessUtxo; a legacy or
    // unknown redeemScript still requires the full previous transaction.
    if (!input.redeemScript) return true;
    const redeemType = classifyScript(input.redeemScript).type;
    return !(
      redeemType === "p2wpkh" ||
      redeemType === "p2wsh" ||
      redeemType === "p2tr" ||
      redeemType.startsWith("witness_")
    );
  }
  return false;
}

function nonWitnessTxid(nonWitnessUtxo: NonNullable<TransactionInput["nonWitnessUtxo"]>): string {
  const raw = RawTx.encode(nonWitnessUtxo);
  return Transaction.fromRaw(raw).id.toLowerCase();
}

/**
 * Resolve an input's previous output. A nonWitnessUtxo is trusted only when its
 * transaction id matches the outpoint and the referenced index exists. Legacy
 * inputs require that full transaction; witness-only data is accepted only for
 * scripts that can spend it, and remains explicitly unverified.
 */
function resolvePrevout(input: TransactionInput): PrevoutResolution {
  if (input.nonWitnessUtxo) {
    if (!input.txid || input.txid.length !== 32) {
      return { info: null, reason: "the input has no valid outpoint transaction id" };
    }
    let actualTxid: string;
    try {
      actualTxid = nonWitnessTxid(input.nonWitnessUtxo);
    } catch {
      return { info: null, reason: "the nonWitnessUtxo could not be decoded" };
    }
    if (actualTxid !== hex.encode(input.txid).toLowerCase()) {
      return { info: null, reason: "the nonWitnessUtxo transaction id does not match the input outpoint" };
    }
    const index = input.index;
    if (!Number.isSafeInteger(index) || (index as number) < 0) {
      return { info: null, reason: "the input has an invalid previous-output index" };
    }
    const outputIndex = index as number;
    if (outputIndex >= input.nonWitnessUtxo.outputs.length) {
      return { info: null, reason: "the nonWitnessUtxo does not contain the referenced output index" };
    }
    const output = input.nonWitnessUtxo.outputs[outputIndex];
    if (!output || typeof output.amount !== "bigint" || output.amount < 0n || !output.script) {
      return { info: null, reason: "the referenced previous output is invalid" };
    }
    return {
      info: {
        amount: output.amount,
        script: Uint8Array.from(output.script),
        source: "nonWitnessUtxo",
        verified: true,
      },
      reason: null,
    };
  }
  if (input.witnessUtxo) {
    const amount = input.witnessUtxo.amount;
    if (typeof amount !== "bigint" || amount < 0n || !input.witnessUtxo.script) {
      return { info: null, reason: "the witnessUtxo is invalid" };
    }
    const script = Uint8Array.from(input.witnessUtxo.script);
    if (requiresNonWitnessUtxo(input, script)) {
      return {
        info: null,
        reason: "a legacy input has only witnessUtxo data; nonWitnessUtxo is required",
      };
    }
    return {
      info: { amount, script, source: "witnessUtxo", verified: false },
      reason: null,
    };
  }
  return { info: null, reason: "no previous output data was provided" };
}

function scriptTypeAndData(script: Uint8Array): { type: string; data?: string } {
  return classifyScript(script);
}

function addressForScript(script: Uint8Array, network: PsbtNetwork): string | null {
  try {
    const decoded = OutScript.decode(script);
    return Address(networkParams(network)).encode(decoded);
  } catch {
    return null;
  }
}

export function derivePsbtFee(inputs: readonly TransactionInput[], outputs: readonly TransactionOutput[]): PsbtFeeInfo {
  let outputTotal: bigint | null = 0n;
  let outputFailure: string | null = null;
  for (const output of outputs) {
    if (typeof output.amount !== "bigint" || output.amount < 0n) {
      outputFailure = "One or more output amounts are missing or invalid.";
      outputTotal = null;
      break;
    }
    outputTotal += output.amount;
  }
  if (outputTotal !== null && outputTotal > MAX_MONEY_SATS) {
    outputFailure = "Output total exceeds Bitcoin's maximum money supply.";
    outputTotal = null;
  }

  let inputTotal = 0n;
  let missingReason: string | null = null;
  const sources = new Set<PsbtAmountSource>();
  let verified = inputs.length > 0;
  for (let i = 0; i < inputs.length; i++) {
    const resolution = resolvePrevout(inputs[i]);
    if (!resolution.info) {
      missingReason = `Input ${i + 1}: ${
        resolution.reason ?? "no previous output data was provided"
      }; the fee cannot be calculated safely.`;
      verified = false;
      break;
    }
    inputTotal += resolution.info.amount;
    sources.add(resolution.info.source);
    if (!resolution.info.verified) verified = false;
  }

  if (outputTotal === null) {
    const reason = outputFailure ?? "One or more output amounts are missing or invalid.";
    return {
      inputTotalSats: null,
      outputTotalSats: null,
      feeSats: null,
      reason,
      amountSource: null,
      verified: false,
      warnings: [reason],
    };
  }
  if (missingReason) {
    return {
      inputTotalSats: null,
      outputTotalSats: outputTotal,
      feeSats: null,
      reason: missingReason,
      amountSource: null,
      verified: false,
      warnings: [missingReason],
    };
  }

  const amountSource: PsbtFeeAmountSource | null =
    sources.size === 0 ? null : sources.size === 1 ? [...sources][0] : "mixed";
  const warnings: string[] = [];
  if (!verified && amountSource !== null) {
    warnings.push(
      amountSource === "witnessUtxo"
        ? "The fee is calculated from witness UTXO amounts that are not matched to the previous transactions. Treat it as unverified."
        : "Some input amounts come from witness UTXOs and are not matched to the previous transactions. Treat the fee as unverified.",
    );
  }

  if (inputTotal > MAX_MONEY_SATS) {
    const reason = "Input total exceeds Bitcoin's maximum money supply.";
    return {
      inputTotalSats: null,
      outputTotalSats: outputTotal,
      feeSats: null,
      reason,
      amountSource,
      verified: false,
      warnings: [reason, ...warnings],
    };
  }
  const fee = inputTotal - outputTotal;
  if (fee < 0n) {
    const reason = "Outputs spend more than the inputs; the implied fee is negative.";
    return {
      inputTotalSats: inputTotal,
      outputTotalSats: outputTotal,
      feeSats: null,
      reason,
      amountSource,
      verified: false,
      warnings: [reason, ...warnings],
    };
  }
  if (fee > MAX_MONEY_SATS) {
    const reason = "The implied fee exceeds Bitcoin's maximum money supply.";
    return {
      inputTotalSats: inputTotal,
      outputTotalSats: outputTotal,
      feeSats: null,
      reason,
      amountSource,
      verified: false,
      warnings: [reason, ...warnings],
    };
  }
  return {
    inputTotalSats: inputTotal,
    outputTotalSats: outputTotal,
    feeSats: fee,
    reason: null,
    amountSource,
    verified,
    warnings,
  };
}

function inputSignatureCount(input: TransactionInput): number {
  let count = input.partialSig?.length ?? 0;
  if (input.tapKeySig && input.tapKeySig.length > 0) count += 1;
  count += input.tapScriptSig?.length ?? 0;
  return count;
}

function inputStatus(input: TransactionInput): PsbtInputStatus {
  if ((input.finalScriptSig?.length ?? 0) > 0 || (input.finalScriptWitness?.length ?? 0) > 0) return "finalized";
  if (
    (input.partialSig?.length ?? 0) > 0 ||
    (input.tapKeySig?.length ?? 0) > 0 ||
    (input.tapScriptSig?.length ?? 0) > 0
  ) {
    return "signed";
  }
  return "unsigned";
}

function overallStatus(inputs: readonly PsbtInputSummary[]): PsbtSigningStatus {
  if (inputs.length === 0) return "empty";
  const finalized = inputs.filter((i) => i.status === "finalized").length;
  const signed = inputs.filter((i) => i.status !== "unsigned").length;
  if (finalized === inputs.length) return "finalized";
  if (signed === inputs.length) return "signed";
  if (signed > 0) return "partially-signed";
  return "unsigned";
}

/** Parse and fully inspect a PSBT. */
export function parsePsbt(input: string | Uint8Array, options: PsbtParseOptions = {}): DecodedPsbt {
  const network = options.network ?? "mainnet";
  const bytes = decodePsbtInput(input, options);
  const tx = transactionFromBytes(bytes);

  const inputs: PsbtInputSummary[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const raw = tx.getInput(i);
    const prevout = resolvePrevout(raw).info;
    const script = prevout?.script ?? null;
    const scriptInfo = script ? scriptTypeAndData(script) : null;
    const derivations = inputDerivations(raw);
    inputs.push({
      index: i,
      txid: raw.txid ? hex.encode(raw.txid) : "",
      vout: raw.index ?? 0,
      sequence: raw.sequence ?? 0xffffffff,
      amountSats: prevout?.amount ?? null,
      amountSource: prevout?.source ?? null,
      verified: prevout?.verified ?? false,
      scriptHex: script ? hex.encode(script) : null,
      scriptType: scriptInfo?.type ?? null,
      address: script ? addressForScript(script, network) : null,
      status: inputStatus(raw),
      hasSignature: inputStatus(raw) !== "unsigned",
      signatureCount: inputSignatureCount(raw),
      hasFinalScript:
        (raw.finalScriptSig?.length ?? 0) > 0 || (raw.finalScriptWitness?.length ?? 0) > 0,
      hasBip32Derivation: derivations.length > 0,
      derivations,
    });
  }

  const outputs: PsbtOutputSummary[] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    const raw = tx.getOutput(i);
    const script = raw.script ?? new Uint8Array();
    const scriptInfo = scriptTypeAndData(script);
    outputs.push({
      index: i,
      amountSats: typeof raw.amount === "bigint" ? raw.amount : null,
      scriptHex: hex.encode(script),
      scriptType: scriptInfo.type,
      address: script.length ? addressForScript(script, network) : null,
      data: scriptInfo.data,
    });
  }

  const fee = derivePsbtFee(
    inputs.map((_, i) => tx.getInput(i)),
    outputs.map((_, i) => tx.getOutput(i)),
  );
  const status = overallStatus(inputs);
  let rawTxHex: string | null = null;
  let extractionError: string | null = null;
  if (status === "finalized" && tx.outputsLength > 0) {
    try {
      rawTxHex = hex.encode(tx.extract());
    } catch (err) {
      extractionError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    bytes,
    base64: base64.encode(bytes),
    hex: hex.encode(bytes),
    psbtVersion: tx.opts.PSBTVersion ?? 0,
    txVersion: tx.version,
    lockTime: tx.lockTime,
    network,
    inputs,
    outputs,
    fee,
    status,
    finalized: status === "finalized",
    hasBip32Derivation: inputs.some((i) => i.hasBip32Derivation),
    rawTxHex,
    extractionError,
  };
}

/** Re-serialize a PSBT, preserving unknown/proprietary fields. */
export function roundTripPsbt(input: string | Uint8Array, options?: PsbtParseOptions): Uint8Array {
  return parseTransaction(input, options).toPSBT();
}

/** Combine compatible PSBTs for the same unsigned transaction. */
export function combinePsbts(
  psbts: readonly (string | Uint8Array)[],
  options?: PsbtParseOptions,
): Uint8Array {
  if (!psbts.length) throw new Error("Provide at least one PSBT to combine");
  const transactions = psbts.map((p) => parseTransaction(p, options));
  const combined = transactions[0];
  for (let i = 1; i < transactions.length; i++) combined.combine(transactions[i]);
  return combined.toPSBT();
}

/** Finalize all inputs that have enough signature data. Already-final inputs are left alone. */
export function finalizePsbt(input: string | Uint8Array, options?: PsbtParseOptions): Uint8Array {
  const tx = parseTransaction(input, options);
  for (let i = 0; i < tx.inputsLength; i++) {
    if (inputStatus(tx.getInput(i)) !== "finalized") tx.finalizeIdx(i);
  }
  return tx.toPSBT();
}

/** Extract the broadcastable raw transaction from a fully finalized PSBT. */
export function extractRawTransaction(
  input: string | Uint8Array,
  options?: PsbtParseOptions,
): ExtractedTransaction {
  const tx = parseTransaction(input, options);
  const bytes = tx.extract();
  return { bytes, hex: hex.encode(bytes), txid: tx.id };
}

/** Convenience helper: finalize then extract. */
export function finalizeAndExtract(
  input: string | Uint8Array,
  options?: PsbtParseOptions,
): { psbt: Uint8Array; transaction: ExtractedTransaction } {
  const psbt = finalizePsbt(input, options);
  return { psbt, transaction: extractRawTransaction(psbt, options) };
}

export function psbtToBase64(input: string | Uint8Array, options?: PsbtParseOptions): string {
  return base64.encode(typeof input === "string" ? parsePsbtText(input, options) : parsePsbtBytes(input, options));
}

export function psbtToHex(input: string | Uint8Array, options?: PsbtParseOptions): string {
  return hex.encode(typeof input === "string" ? parsePsbtText(input, options) : parsePsbtBytes(input, options));
}

/**
 * The key Ledger's knownAddressDerivations map expects for a scriptPubKey:
 * HASH160 for p2pkh/p2sh/p2wpkh, x-only key for p2tr.
 */
export function scriptToKnownAddressKey(script: Uint8Array): string | null {
  const { type } = scriptTypeAndData(script);
  if (type === "p2wpkh" || type === "p2sh") return hex.encode(script.slice(2, 22));
  if (type === "p2pkh") return hex.encode(script.slice(3, 23));
  if (type === "p2tr") return hex.encode(script.slice(2, 34));
  return null;
}

function normalizeRawTxHex(rawTxHex: string): string {
  const compact = rawTxHex.trim().replace(/\s+/g, "");
  if (!compact) throw new Error("No raw transaction to hand off");
  if (compact.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(compact)) {
    throw new Error("Raw transaction must be an even-length hex string");
  }
  return compact.toLowerCase();
}

interface SessionStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function sessionStorageOrNull(): SessionStorageLike | null {
  const scope = globalThis as typeof globalThis & { sessionStorage?: SessionStorageLike };
  return scope.sessionStorage ?? null;
}

/**
 * Store extracted raw transaction hex for a later Broadcast page integration.
 * Key: `pqsb.psbt.rawTxHex` (sessionStorage, per-tab).
 */
export function storeRawTxForBroadcast(rawTxHex: string): string {
  const storage = sessionStorageOrNull();
  if (!storage) throw new Error("sessionStorage is unavailable in this context");
  const clean = normalizeRawTxHex(rawTxHex);
  storage.setItem(PSBT_BROADCAST_HANDOFF_KEY, clean);
  return clean;
}

export function readRawTxForBroadcast(): string | null {
  return sessionStorageOrNull()?.getItem(PSBT_BROADCAST_HANDOFF_KEY) ?? null;
}

export function clearRawTxForBroadcast(): void {
  sessionStorageOrNull()?.removeItem(PSBT_BROADCAST_HANDOFF_KEY);
}