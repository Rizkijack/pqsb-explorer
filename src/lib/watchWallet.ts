import { HDKey } from "@scure/bip32";
import { base64urlnopad, createBase58check, utf8 } from "@scure/base";
import { p2pkh, p2sh, p2wpkh } from "@scure/btc-signer/payment.js";
import { NETWORK, TEST_NETWORK } from "@scure/btc-signer/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { LedgerAddressFormat, LedgerKnownDerivationEntry } from "./ledger";
import type { AddressStats } from "./types";

/** localStorage is deliberately versioned: this is public wallet metadata only. */
export const WATCH_WALLET_STORAGE_KEY = "pqsb.watchwallet.v1";
export const WATCH_WALLET_STORAGE_VERSION = 1;

export const WATCH_GAP_LIMIT = 20;
export const WATCH_MAX_ADDRESSES_PER_CHAIN = 400;
export const WATCH_SCAN_BATCH_SIZE = 10;
export const WATCH_SCAN_CONCURRENCY = 4;
export const WATCH_SCAN_RETRIES = 2;

export type WatchNetwork = "mainnet" | "testnet";
export type WatchScriptType = "p2pkh" | "p2sh-p2wpkh" | "p2wpkh";
export type WatchKeyFormat = "xpub" | "ypub" | "zpub" | "tpub" | "upub" | "vpub";
export type WatchChain = 0 | 1;

export const WATCH_SCRIPT_LABELS: Record<WatchScriptType, string> = {
  p2pkh: "P2PKH (legacy)",
  "p2sh-p2wpkh": "P2SH-P2WPKH (nested SegWit)",
  p2wpkh: "P2WPKH (native SegWit)",
};

interface VersionInfo {
  format: WatchKeyFormat;
  network: WatchNetwork;
  scriptType: WatchScriptType;
  version: number;
}

const PUBLIC_VERSIONS: readonly VersionInfo[] = [
  { format: "xpub", network: "mainnet", scriptType: "p2pkh", version: 0x0488b21e },
  { format: "ypub", network: "mainnet", scriptType: "p2sh-p2wpkh", version: 0x049d7cb2 },
  { format: "zpub", network: "mainnet", scriptType: "p2wpkh", version: 0x04b24746 },
  { format: "tpub", network: "testnet", scriptType: "p2pkh", version: 0x043587cf },
  { format: "upub", network: "testnet", scriptType: "p2sh-p2wpkh", version: 0x044a5262 },
  { format: "vpub", network: "testnet", scriptType: "p2wpkh", version: 0x045f1cf6 },
];

// Private versions are recognized only so they can be rejected explicitly.
const PRIVATE_VERSIONS = new Set([
  0x0488ade4, // xprv
  0x049d7878, // yprv
  0x04b2430c, // zprv
  0x04358394, // tprv
  0x044a4e28, // uprv
  0x045f18bc, // vprv
]);

const PUBLIC_BY_VERSION = new Map(PUBLIC_VERSIONS.map((info) => [info.version, info]));
const base58check = createBase58check(sha256);

export class WatchKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchKeyError";
  }
}

export interface ParsedWatchKey {
  /** Original normalized public key (trimmed). */
  key: string;
  format: WatchKeyFormat;
  network: WatchNetwork;
  /** Script type encoded by the version, or p2pkh for xpub/tpub. */
  inferredScriptType: WatchScriptType;
  version: number;
  depth: number;
  fingerprint: number;
  accountIndex: number;
  /** Public-only BIP32 node. It is never used for signing. */
  hdKey: HDKey;
}

export interface WatchAddressRecord {
  chain: WatchChain;
  index: number;
  address: string;
  used: boolean;
  confirmed: number;
  pending: number;
  confirmedTxCount: number;
  pendingTxCount: number;
}

/**
 * One locally derived address shaped for Ledger's knownAddressDerivations map.
 * The extended public key never leaves the watch descriptor.
 */
export interface WatchLedgerDerivationEntry extends LedgerKnownDerivationEntry {
  chain: WatchChain;
  index: number;
  address: string;
  accountPath: string;
  addressFormat: LedgerAddressFormat;
}

export interface WatchLedgerDerivationSet {
  accountPath: string;
  addressFormat: LedgerAddressFormat;
  entries: WatchLedgerDerivationEntry[];
}

export interface WatchChainScan {
  /** Next address index to request (resume point). */
  nextIndex: number;
  /** Consecutive unused addresses immediately before nextIndex. */
  unusedGap: number;
  /** The normal gap-limit stopping condition was reached. */
  complete: boolean;
  /** The hard per-chain address bound was reached. */
  limitReached: boolean;
}

export interface WatchScanState {
  receive: WatchChainScan;
  change: WatchChainScan;
}

export interface WatchDescriptor {
  id: string;
  label: string;
  extendedPublicKey: string;
  network: WatchNetwork;
  scriptType: WatchScriptType;
  createdAt: number;
  updatedAt: number;
  addresses: WatchAddressRecord[];
  scan: WatchScanState;
}

export interface WatchStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface WatchScanProgress {
  status: "scanning" | "complete" | "limit" | "error" | "cancelled";
  chain: WatchChain;
  index: number;
  nextIndex: number;
  unusedGap: number;
  discovered: number;
  used: number;
  requests: number;
  message: string;
}

export type WatchAddressFetcher = (address: string, signal?: AbortSignal) => Promise<AddressStats>;

export interface WatchScanOptions {
  fetcher?: WatchAddressFetcher;
  signal?: AbortSignal;
  onProgress?: (progress: WatchScanProgress) => void;
  /** Restart both chains from index 0 instead of resuming. */
  restart?: boolean;
  /** Re-fetch existing addresses into a temporary descriptor without clearing data. */
  refresh?: boolean;
  gapLimit?: number;
  maxAddressesPerChain?: number;
  batchSize?: number;
  concurrency?: number;
  retries?: number;
  retryDelayMs?: number;
}

export interface WatchScanResult {
  descriptor: WatchDescriptor;
  status: "complete" | "limit" | "error" | "cancelled";
  error?: string;
  requests: number;
}

export interface WatchRefreshProgress {
  completed: number;
  total: number;
  requests: number;
  message: string;
}

export interface WatchRefreshOptions {
  fetcher?: WatchAddressFetcher;
  signal?: AbortSignal;
  onProgress?: (progress: WatchRefreshProgress) => void;
  concurrency?: number;
  retries?: number;
  retryDelayMs?: number;
}

export interface WatchRefreshResult {
  descriptor: WatchDescriptor;
  status: "complete" | "error" | "cancelled";
  error?: string;
  requests: number;
}

function freshChainScan(): WatchChainScan {
  return { nextIndex: 0, unusedGap: 0, complete: false, limitReached: false };
}

export function freshWatchScanState(): WatchScanState {
  return { receive: freshChainScan(), change: freshChainScan() };
}

function chainKey(chain: WatchChain): keyof WatchScanState {
  return chain === 0 ? "receive" : "change";
}

function uint32(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
}

function isSupportedScriptForFormat(format: WatchKeyFormat, scriptType: WatchScriptType): boolean {
  if (format === "xpub" || format === "tpub") return true;
  const info = PUBLIC_VERSIONS.find((entry) => entry.format === format);
  return info?.scriptType === scriptType;
}

/** Resolve an explicitly requested script type against the key-version defaults. */
export function resolveWatchScriptType(
  format: WatchKeyFormat,
  requested?: WatchScriptType,
): WatchScriptType {
  const info = PUBLIC_VERSIONS.find((entry) => entry.format === format);
  if (!info) throw new WatchKeyError("Unsupported extended public key version.");
  if (!requested) return info.scriptType;
  if (!isSupportedScriptForFormat(format, requested)) {
    throw new WatchKeyError(`${format} keys encode ${info.scriptType}; ${requested} was requested.`);
  }
  return requested;
}

/**
 * Parse a BIP32 account-level extended public key.
 *
 * Supported versions are xpub/ypub/zpub (mainnet) and tpub/upub/vpub
 * (testnet). Private versions and structurally invalid Base58Check data are
 * rejected. xpub/tpub default to p2pkh; callers may choose another supported
 * script type when deriving from those two versions.
 */
export function parseWatchKey(input: string): ParsedWatchKey {
  if (typeof input !== "string") throw new WatchKeyError("Extended public key must be text.");
  const key = input.trim();
  if (!key) throw new WatchKeyError("Paste an account-level extended public key.");

  let decoded: Uint8Array;
  try {
    decoded = base58check.decode(key);
  } catch {
    throw new WatchKeyError("Malformed extended key: invalid Base58Check data.");
  }
  if (decoded.length !== 78) {
    throw new WatchKeyError(`Malformed extended key: expected 78 bytes, got ${decoded.length}.`);
  }

  const version = uint32(decoded.subarray(0, 4));
  const keyData = decoded.subarray(45);
  if (PRIVATE_VERSIONS.has(version) || keyData[0] === 0) {
    throw new WatchKeyError(
      "Private extended keys are not accepted. Use only an account-level xpub, ypub, zpub, tpub, upub, or vpub.",
    );
  }

  const info = PUBLIC_BY_VERSION.get(version);
  if (!info) {
    throw new WatchKeyError("Unsupported extended public key version or network.");
  }
  if (keyData.length !== 33 || (keyData[0] !== 0x02 && keyData[0] !== 0x03)) {
    throw new WatchKeyError("Malformed extended public key payload.");
  }

  const depth = decoded[4];
  if (depth !== 3) {
    throw new WatchKeyError(
      "Expected an account-level key at depth 3 (for example m/84'/0'/0'), not a root or child key.",
    );
  }

  let hdKey: HDKey;
  try {
    // The private version is irrelevant for a public-only node; the public
    // version must match the already-validated SLIP-0132 version byte.
    hdKey = HDKey.fromExtendedKey(key, { private: 0, public: version });
  } catch {
    throw new WatchKeyError("Invalid extended public key or derivation data.");
  }
  if (hdKey.privateKey) {
    throw new WatchKeyError("Private extended keys are not accepted.");
  }

  return {
    key,
    format: info.format,
    network: info.network,
    inferredScriptType: info.scriptType,
    version,
    depth,
    fingerprint: uint32(decoded.subarray(5, 9)),
    accountIndex: uint32(decoded.subarray(9, 13)),
    hdKey,
  };
}

function btcNetwork(network: WatchNetwork) {
  return network === "mainnet" ? NETWORK : TEST_NETWORK;
}

/** Encode a compressed public key as one of the supported address types. */
export function encodeWatchAddress(
  publicKey: Uint8Array,
  scriptType: WatchScriptType,
  network: WatchNetwork,
): string {
  const net = btcNetwork(network);
  let address: string | undefined;
  if (scriptType === "p2pkh") {
    address = p2pkh(publicKey, net).address;
  } else if (scriptType === "p2wpkh") {
    address = p2wpkh(publicKey, net).address;
  } else if (scriptType === "p2sh-p2wpkh") {
    address = p2sh(p2wpkh(publicKey, net), net).address;
  } else {
    throw new WatchKeyError("Unsupported address script type.");
  }
  if (!address) throw new WatchKeyError("Could not encode the derived address.");
  return address;
}

export interface WatchDeriver {
  network: WatchNetwork;
  format: WatchKeyFormat;
  scriptType: WatchScriptType;
  derive(chain: WatchChain, index: number, scriptType?: WatchScriptType): string;
}

/** Build a public-only deriver once, then derive m/chain/index children locally. */
export function createWatchDeriver(
  key: string | ParsedWatchKey,
  scriptType?: WatchScriptType,
): WatchDeriver {
  const parsed = typeof key === "string" ? parseWatchKey(key) : key;
  const resolved = resolveWatchScriptType(parsed.format, scriptType ?? parsed.inferredScriptType);
  const chainNodes: [HDKey, HDKey] = [parsed.hdKey.deriveChild(0), parsed.hdKey.deriveChild(1)];

  return {
    network: parsed.network,
    format: parsed.format,
    scriptType: resolved,
    derive(chain: WatchChain, index: number, override?: WatchScriptType): string {
      if (chain !== 0 && chain !== 1) throw new RangeError("Chain must be 0 (receive) or 1 (change).");
      if (!Number.isSafeInteger(index) || index < 0 || index >= WATCH_MAX_ADDRESSES_PER_CHAIN) {
        throw new RangeError(`Address index must be between 0 and ${WATCH_MAX_ADDRESSES_PER_CHAIN - 1}.`);
      }
      const type =
        override === undefined ? resolved : resolveWatchScriptType(parsed.format, override);
      const node = chainNodes[chain].deriveChild(index);
      if (!node.publicKey) throw new WatchKeyError("Could not derive a public child key.");
      return encodeWatchAddress(node.publicKey, type, parsed.network);
    },
  };
}

export function deriveWatchAddress(
  key: string | ParsedWatchKey,
  chain: WatchChain,
  index: number,
  scriptType?: WatchScriptType,
): string {
  return createWatchDeriver(key, scriptType).derive(chain, index);
}

const LEDGER_PURPOSE: Record<WatchScriptType, number> = {
  p2pkh: 44,
  "p2sh-p2wpkh": 49,
  p2wpkh: 84,
};

const LEDGER_ADDRESS_FORMAT: Record<WatchScriptType, LedgerAddressFormat> = {
  p2pkh: "legacy",
  "p2sh-p2wpkh": "p2sh",
  p2wpkh: "bech32",
};

function formatBip32Child(childNumber: number): string {
  if (!Number.isInteger(childNumber) || childNumber < 0 || childNumber > 0xffffffff) {
    throw new WatchKeyError("Invalid BIP32 account child number.");
  }
  const hardened = childNumber >= 0x80000000;
  return `${hardened ? childNumber - 0x80000000 : childNumber}${hardened ? "'" : ""}`;
}

function watchScript(publicKey: Uint8Array, scriptType: WatchScriptType, network: WatchNetwork): Uint8Array {
  const net = btcNetwork(network);
  if (scriptType === "p2pkh") return Uint8Array.from(p2pkh(publicKey, net).script);
  if (scriptType === "p2wpkh") return Uint8Array.from(p2wpkh(publicKey, net).script);
  if (scriptType === "p2sh-p2wpkh") {
    return Uint8Array.from(p2sh(p2wpkh(publicKey, net), net).script);
  }
  throw new WatchKeyError("Unsupported address script type.");
}

interface WatchLedgerContext {
  parsed: ParsedWatchKey;
  scriptType: WatchScriptType;
  accountPath: string;
  addressFormat: LedgerAddressFormat;
  chainNodes: [HDKey, HDKey];
}

function watchLedgerContext(
  descriptor: Pick<WatchDescriptor, "extendedPublicKey" | "network" | "scriptType">,
): WatchLedgerContext {
  const parsed = parseWatchKey(descriptor.extendedPublicKey);
  if (parsed.network !== descriptor.network) {
    throw new WatchKeyError("Watch descriptor network does not match its extended public key.");
  }
  const scriptType = resolveWatchScriptType(parsed.format, descriptor.scriptType);
  const coin = parsed.network === "mainnet" ? 0 : 1;
  const accountPath = `m/${LEDGER_PURPOSE[scriptType]}'/${coin}'/${formatBip32Child(parsed.accountIndex)}`;
  return {
    parsed,
    scriptType,
    accountPath,
    addressFormat: LEDGER_ADDRESS_FORMAT[scriptType],
    chainNodes: [parsed.hdKey.deriveChild(0), parsed.hdKey.deriveChild(1)],
  };
}

function deriveLedgerEntry(
  context: WatchLedgerContext,
  chain: WatchChain,
  index: number,
): WatchLedgerDerivationEntry {
  if (chain !== 0 && chain !== 1) throw new RangeError("Chain must be 0 (receive) or 1 (change).");
  if (!Number.isSafeInteger(index) || index < 0 || index >= WATCH_MAX_ADDRESSES_PER_CHAIN) {
    throw new RangeError(`Address index must be between 0 and ${WATCH_MAX_ADDRESSES_PER_CHAIN - 1}.`);
  }
  const node = context.chainNodes[chain].deriveChild(index);
  if (!node.publicKey) throw new WatchKeyError("Could not derive a public child key.");
  const publicKey = Uint8Array.from(node.publicKey);
  return {
    pubkey: publicKey,
    path: `${context.accountPath}/${chain}/${index}`,
    script: watchScript(publicKey, context.scriptType, context.parsed.network),
    chain,
    index,
    address: encodeWatchAddress(publicKey, context.scriptType, context.parsed.network),
    accountPath: context.accountPath,
    addressFormat: context.addressFormat,
  };
}

/**
 * Derive the account-level Ledger settings for a stored watch descriptor.
 * Purpose follows the script type (44/49/84), coin type follows the network
 * (0 mainnet, 1 testnet), and the account index comes from the depth-3 key.
 */
export function deriveWatchLedgerEntry(
  descriptor: Pick<WatchDescriptor, "extendedPublicKey" | "network" | "scriptType">,
  chain: WatchChain,
  index: number,
): WatchLedgerDerivationEntry {
  return deriveLedgerEntry(watchLedgerContext(descriptor), chain, index);
}

/**
 * Build receive/change known-address entries for a watch descriptor. By
 * default every address already discovered by the wallet scan is included.
 * Callers may pass explicit chain/index targets for a smaller or lookahead set.
 */
export function deriveWatchLedgerDerivations(
  descriptor: WatchDescriptor,
  targets?: readonly { chain: WatchChain; index: number }[],
): WatchLedgerDerivationSet {
  const context = watchLedgerContext(descriptor);
  const requested =
    targets ??
    descriptor.addresses
      .map((entry) => ({ chain: entry.chain, index: entry.index }))
      .sort((a, b) => a.chain - b.chain || a.index - b.index);
  const entries: WatchLedgerDerivationEntry[] = [];
  const seen = new Set<string>();
  for (const target of requested) {
    const id = `${target.chain}:${target.index}`;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(deriveLedgerEntry(context, target.chain, target.index));
  }
  return {
    accountPath: context.accountPath,
    addressFormat: context.addressFormat,
    entries,
  };
}

function descriptorId(
  extendedPublicKey: string,
  network: WatchNetwork,
  scriptType: WatchScriptType,
): string {
  const material = utf8.decode(`pqsb.watchwallet.v1\u0000${network}\u0000${scriptType}\u0000${extendedPublicKey}`);
  return `ww_${base64urlnopad.encode(sha256(material)).slice(0, 24)}`;
}

export function createWatchDescriptor(
  extendedPublicKey: string,
  label: string,
  scriptType?: WatchScriptType,
  now = Date.now(),
): WatchDescriptor {
  const parsed = parseWatchKey(extendedPublicKey);
  const resolved = resolveWatchScriptType(parsed.format, scriptType);
  const cleanLabel = label.trim().slice(0, 120) || `Watch ${parsed.format}`;
  return {
    id: descriptorId(parsed.key, parsed.network, resolved),
    label: cleanLabel,
    extendedPublicKey: parsed.key,
    network: parsed.network,
    scriptType: resolved,
    createdAt: now,
    updatedAt: now,
    addresses: [],
    scan: freshWatchScanState(),
  };
}

export function addressRecordKey(chain: WatchChain, index: number): string {
  return `${chain}:${index}`;
}

export function usedWatchAddresses(descriptor: WatchDescriptor): string[] {
  return descriptor.addresses.filter((entry) => entry.used).map((entry) => entry.address);
}

export function watchAddressApiPath(address: string, network: WatchNetwork): string {
  const path = `/address/${encodeURIComponent(address)}`;
  // api() appends the currently selected site network unless a query already
  // exists. Make the descriptor's network explicit so a mainnet descriptor is
  // never queried against testnet (or vice versa) because of a global switch.
  // Only the derived address is in the path; the extended public key is never
  // sent here.
  return `${path}?network=${network}`;
}

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchWithRetry(
  fetcher: WatchAddressFetcher,
  address: string,
  retries: number,
  retryDelayMs: number,
  signal: AbortSignal | undefined,
  onRequest: () => void,
  onRetry: (attempt: number, error: unknown) => void,
): Promise<AddressStats> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      onRequest();
      return await fetcher(address, signal);
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw new DOMException("Aborted", "AbortError");
      lastError = error;
      if (attempt < retries) {
        onRetry(attempt + 1, error);
        await sleep(retryDelayMs * 2 ** attempt, signal);
      }
    }
  }
  throw lastError;
}

interface AddressResult {
  index: number;
  address: string;
  stats?: AddressStats;
  error?: unknown;
}

/**
 * Bounded-concurrency map. Results keep their input order so the scanner can
 * commit only a contiguous successful prefix when one request fails.
 */
async function mapBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (true) {
      const at = cursor++;
      if (at >= items.length) return;
      results[at] = await fn(items[at]);
    }
  });
  await Promise.all(workers);
  return results;
}

function normalizeStat(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function recordFromStats(chain: WatchChain, index: number, address: string, stats: AddressStats): WatchAddressRecord {
  const chainStats = stats.chain_stats;
  const mempoolStats = stats.mempool_stats;
  const confirmedTxCount = normalizeStat(chainStats?.tx_count);
  const pendingTxCount = normalizeStat(mempoolStats?.tx_count);
  return {
    chain,
    index,
    address,
    used: confirmedTxCount + pendingTxCount > 0,
    confirmed:
      normalizeStat(chainStats?.funded_txo_sum) - normalizeStat(chainStats?.spent_txo_sum),
    pending:
      normalizeStat(mempoolStats?.funded_txo_sum) - normalizeStat(mempoolStats?.spent_txo_sum),
    confirmedTxCount,
    pendingTxCount,
  };
}

function cloneDescriptor(descriptor: WatchDescriptor): WatchDescriptor {
  return {
    ...descriptor,
    addresses: descriptor.addresses.map((entry) => ({ ...entry })),
    scan: {
      receive: { ...descriptor.scan.receive },
      change: { ...descriptor.scan.change },
    },
  };
}

function usedCount(descriptor: WatchDescriptor): number {
  return descriptor.addresses.reduce((count, entry) => count + (entry.used ? 1 : 0), 0);
}

function scanStatus(descriptor: WatchDescriptor): "complete" | "limit" {
  return [descriptor.scan.receive, descriptor.scan.change].some((chain) => chain.limitReached)
    ? "limit"
    : "complete";
}

/**
 * Discover both chains with a 20-address gap limit and bounded request
 * concurrency. The caller supplies a fetcher (the page binds it to the
 * existing api helper), and only derived addresses are passed to it; the
 * extended public key stays in the local descriptor.
 *
 * The returned descriptor always contains the last safe resume position, even
 * for cancelled or failed scans. Persist it to make scans resumable.
 */
export async function scanWatchDescriptor(
  input: WatchDescriptor,
  options: WatchScanOptions = {},
): Promise<WatchScanResult> {
  const descriptor = cloneDescriptor(input);
  if (options.refresh) {
    const refreshed = await refreshWatchDescriptor(input, {
      fetcher: options.fetcher,
      signal: options.signal,
      concurrency: options.concurrency,
      retries: options.retries,
      retryDelayMs: options.retryDelayMs,
      onProgress: options.onProgress
        ? (progress) =>
            options.onProgress?.({
              status: "scanning",
              chain: 0,
              index: 0,
              nextIndex: input.scan.receive.nextIndex,
              unusedGap: input.scan.receive.unusedGap,
              discovered: progress.completed,
              used: 0,
              requests: progress.requests,
              message: progress.message,
            })
        : undefined,
    });
    return {
      descriptor: refreshed.descriptor,
      status: refreshed.status === "complete" ? scanStatus(refreshed.descriptor) : refreshed.status,
      error: refreshed.error,
      requests: refreshed.requests,
    };
  }
  const gapLimit = Math.min(
    WATCH_GAP_LIMIT,
    Math.max(1, Math.floor(options.gapLimit ?? WATCH_GAP_LIMIT)),
  );
  const maxAddresses = Math.min(
    WATCH_MAX_ADDRESSES_PER_CHAIN,
    Math.max(1, Math.floor(options.maxAddressesPerChain ?? WATCH_MAX_ADDRESSES_PER_CHAIN)),
  );
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? WATCH_SCAN_BATCH_SIZE));
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? WATCH_SCAN_CONCURRENCY));
  const retries = Math.max(0, Math.floor(options.retries ?? WATCH_SCAN_RETRIES));
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 250);
  const signal = options.signal;
  const fetcher = options.fetcher;
  let requestCount = 0;

  if (!fetcher) {
    return {
      descriptor,
      status: "error",
      error: "No address fetcher configured. Pass the existing api helper when starting a scan.",
      requests: requestCount,
    };
  }

  if (options.restart) {
    descriptor.addresses = [];
    descriptor.scan = freshWatchScanState();
  }

  let deriver: WatchDeriver;
  try {
    deriver = createWatchDeriver(descriptor.extendedPublicKey, descriptor.scriptType);
  } catch (error) {
    return {
      descriptor,
      status: "error",
      error: errorMessage(error),
      requests: requestCount,
    };
  }

  const emit = (
    status: WatchScanProgress["status"],
    chain: WatchChain,
    index: number,
    message: string,
  ) => {
    const chainState = descriptor.scan[chainKey(chain)];
    options.onProgress?.({
      status,
      chain,
      index,
      nextIndex: chainState.nextIndex,
      unusedGap: chainState.unusedGap,
      discovered: descriptor.addresses.length,
      used: usedCount(descriptor),
      requests: requestCount,
      message,
    });
  };

  let activeChain: WatchChain = 0;
  try {
    for (const chain of [0, 1] as const) {
      activeChain = chain;
      const key = chainKey(chain);
      while (!descriptor.scan[key].complete && !descriptor.scan[key].limitReached) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        const state = descriptor.scan[key];
        if (state.nextIndex >= maxAddresses) {
          state.limitReached = true;
          descriptor.updatedAt = Date.now();
          emit("limit", chain, state.nextIndex, "Reached the per-chain address limit.");
          break;
        }

        const remainingGap = Math.max(1, gapLimit - state.unusedGap);
        const count = Math.min(batchSize, remainingGap, maxAddresses - state.nextIndex);
        const indexes = Array.from({ length: count }, (_, offset) => state.nextIndex + offset);
        const addresses = indexes.map((index) => deriver.derive(chain, index));

        const batch: AddressResult[] = await mapBounded(indexes, concurrency, async (index) => {
          const address = addresses[index - state.nextIndex];
          try {
            const stats = await fetchWithRetry(
              fetcher,
              address,
              retries,
              retryDelayMs,
              signal,
              () => {
                requestCount += 1;
              },
              () => {
                emit(
                  "scanning",
                  chain,
                  index,
                  `Retrying ${chain === 0 ? "receive" : "change"} address ${index}…`,
                );
              },
            );
            return { index, address, stats };
          } catch (error) {
            return { index, address, error };
          }
        });

        // Commit only the contiguous successful prefix. Later successes in the
        // batch are intentionally refetched after resume so nextIndex never
        // skips a failed/unknown address.
        for (const item of batch) {
          if (item.error) {
            if (isAbortError(item.error) || signal?.aborted) {
              throw new DOMException("Aborted", "AbortError");
            }
            descriptor.updatedAt = Date.now();
            emit(
              "error",
              chain,
              item.index,
              `Could not fetch ${chain === 0 ? "receive" : "change"} address ${item.index}: ${errorMessage(item.error)}`,
            );
            return {
              descriptor,
              status: "error",
              error: errorMessage(item.error),
              requests: requestCount,
            };
          }
          if (!item.stats) throw new Error("Address request returned no data.");

          const record = recordFromStats(chain, item.index, item.address, item.stats);
          const existing = descriptor.addresses.findIndex(
            (entry) => entry.chain === chain && entry.index === item.index,
          );
          if (existing >= 0) descriptor.addresses[existing] = record;
          else descriptor.addresses.push(record);

          state.nextIndex = item.index + 1;
          state.unusedGap = record.used ? 0 : state.unusedGap + 1;
          descriptor.updatedAt = Date.now();
          emit(
            "scanning",
            chain,
            item.index,
            `Scanned ${chain === 0 ? "receive" : "change"} address ${item.index}.`,
          );

          if (state.unusedGap >= gapLimit) {
            state.complete = true;
            break;
          }
          if (state.nextIndex >= maxAddresses) {
            state.limitReached = true;
            break;
          }
        }

        if (state.complete) {
          emit("complete", chain, state.nextIndex - 1, "Gap limit reached.");
        } else if (state.limitReached) {
          emit("limit", chain, state.nextIndex - 1, "Reached the per-chain address limit.");
        }
      }
      if (descriptor.scan[chainKey(chain)].complete) {
        // Continue with the other chain; this is not an early return.
      }
    }
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      descriptor.updatedAt = Date.now();
      const state = descriptor.scan[chainKey(activeChain)];
      emit(
        "cancelled",
        activeChain,
        Math.max(0, state.nextIndex - 1),
        "Scan cancelled; progress was kept for resume.",
      );
      return { descriptor, status: "cancelled", requests: requestCount };
    }
    return {
      descriptor,
      status: "error",
      error: errorMessage(error),
      requests: requestCount,
    };
  }

  const status = scanStatus(descriptor);
  return { descriptor, status, requests: requestCount };
}

function normalizeScanStateAfterRefresh(descriptor: WatchDescriptor): void {
  for (const chain of [0, 1] as const) {
    const state = descriptor.scan[chainKey(chain)];
    let trailingUnused = 0;
    for (let index = state.nextIndex - 1; index >= 0; index--) {
      const record = descriptor.addresses.find((entry) => entry.chain === chain && entry.index === index);
      if (!record || record.used) break;
      trailingUnused++;
    }
    state.unusedGap = trailingUnused;
    // A balance refresh can change the used/unused flags. Keep the persisted
    // scan state consistent with the newly merged balances.
    if (state.complete && trailingUnused < WATCH_GAP_LIMIT) state.complete = false;
    if (!state.complete && !state.limitReached && trailingUnused >= WATCH_GAP_LIMIT) state.complete = true;
    if (state.complete && trailingUnused === 0) state.complete = false;
  }
}
  export async function refreshWatchDescriptor(
  input: WatchDescriptor,
  options: WatchRefreshOptions = {},
): Promise<WatchRefreshResult> {
  const descriptor = cloneDescriptor(input);
  const fetcher = options.fetcher;
  if (!fetcher) {
    return {
      descriptor,
      status: "error",
      error: "No address fetcher configured. Pass the existing api helper when refreshing balances.",
      requests: 0,
    };
  }

  const targets = descriptor.addresses
    .map((entry) => ({ ...entry }))
    .sort((a, b) => a.chain - b.chain || a.index - b.index);
  if (targets.length === 0) return { descriptor, status: "complete", requests: 0 };

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? WATCH_SCAN_CONCURRENCY));
  const retries = Math.max(0, Math.floor(options.retries ?? WATCH_SCAN_RETRIES));
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 250);
  const signal = options.signal;
  let requestCount = 0;
  let completed = 0;

  const results = await mapBounded(targets, concurrency, async (entry) => {
    try {
      const stats = await fetchWithRetry(
        fetcher,
        entry.address,
        retries,
        retryDelayMs,
        signal,
        () => {
          requestCount += 1;
        },
        () => undefined,
      );
      completed++;
      options.onProgress?.({
        completed,
        total: targets.length,
        requests: requestCount,
        message: `Refreshed ${completed}/${targets.length} addresses…`,
      });
      return { entry, stats };
    } catch (error) {
      completed++;
      options.onProgress?.({
        completed,
        total: targets.length,
        requests: requestCount,
        message: `Refresh failed for ${entry.chain === 0 ? "receive" : "change"} address ${entry.index}.`,
      });
      return { entry, error };
    }
  });

  if (signal?.aborted || results.some((result) => "error" in result && isAbortError(result.error))) {
    return { descriptor, status: "cancelled", requests: requestCount };
  }
  const failed = results.find((result) => "error" in result);
  if (failed && "error" in failed) {
    return {
      descriptor,
      status: "error",
      error: errorMessage(failed.error),
      requests: requestCount,
    };
  }

  // Commit only after every request succeeded. Callers can discard the
  // temporary descriptor on failure/cancel and keep the previous balances.
  for (const result of results) {
    if (!("stats" in result) || !result.stats) continue;
    const record = recordFromStats(result.entry.chain, result.entry.index, result.entry.address, result.stats);
    const index = descriptor.addresses.findIndex(
      (entry) => entry.chain === result.entry.chain && entry.index === result.entry.index,
    );
    if (index >= 0) descriptor.addresses[index] = record;
  }
  normalizeScanStateAfterRefresh(descriptor);
  descriptor.updatedAt = Date.now();
  return { descriptor, status: "complete", requests: requestCount };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function validIndex(value: unknown, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < max;
}

function validateAddressRecord(value: unknown): WatchAddressRecord | null {
  if (!isObject(value)) return null;
  if (value.chain !== 0 && value.chain !== 1) return null;
  if (!validIndex(value.index, WATCH_MAX_ADDRESSES_PER_CHAIN)) return null;
  if (typeof value.address !== "string" || !value.address) return null;
  if (typeof value.used !== "boolean") return null;
  if (typeof value.confirmed !== "number" || !Number.isFinite(value.confirmed)) return null;
  if (typeof value.pending !== "number" || !Number.isFinite(value.pending)) return null;
  if (!validNonNegativeNumber(value.confirmedTxCount)) return null;
  if (!validNonNegativeNumber(value.pendingTxCount)) return null;
  return {
    chain: value.chain,
    index: value.index,
    address: value.address,
    used: value.used,
    confirmed: value.confirmed,
    pending: value.pending,
    confirmedTxCount: value.confirmedTxCount,
    pendingTxCount: value.pendingTxCount,
  };
}

function validateChainScan(value: unknown): WatchChainScan | null {
  if (!isObject(value)) return null;
  if (!validIndex(value.nextIndex, WATCH_MAX_ADDRESSES_PER_CHAIN + 1)) return null;
  if (typeof value.unusedGap !== "number" || !Number.isSafeInteger(value.unusedGap) || value.unusedGap < 0) {
    return null;
  }
  if (value.unusedGap > WATCH_GAP_LIMIT) return null;
  if (typeof value.complete !== "boolean" || typeof value.limitReached !== "boolean") return null;
  return {
    nextIndex: value.nextIndex,
    unusedGap: value.unusedGap,
    complete: value.complete,
    limitReached: value.limitReached,
  };
}

function validateScanAgainstAddresses(
  scan: WatchChainScan,
  addresses: readonly WatchAddressRecord[],
  chain: WatchChain,
): boolean {
  const chainAddresses = addresses.filter((entry) => entry.chain === chain);
  if (chainAddresses.length !== scan.nextIndex) return false;
  for (let index = 0; index < scan.nextIndex; index++) {
    if (chainAddresses[index]?.index !== index) return false;
  }

  let trailingUnused = 0;
  for (let index = scan.nextIndex - 1; index >= 0; index--) {
    if (chainAddresses[index].used) break;
    trailingUnused++;
  }
  if (scan.unusedGap !== trailingUnused) return false;
  if (scan.unusedGap > scan.nextIndex) return false;
  if (scan.complete && scan.limitReached) return false;
  if (scan.complete && (scan.nextIndex === 0 || scan.unusedGap === 0)) return false;
  if (!scan.complete && !scan.limitReached && scan.unusedGap >= WATCH_GAP_LIMIT) return false;
  if (scan.limitReached && scan.nextIndex === 0) return false;
  return true;
}

/** Validate and normalize one untrusted localStorage/import value. */
export function validateWatchDescriptor(value: unknown): WatchDescriptor | null {
  try {
    if (!isObject(value)) return null;
    if (typeof value.extendedPublicKey !== "string") return null;
    const parsed = parseWatchKey(value.extendedPublicKey);
    if (value.network !== parsed.network) return null;
    if (value.scriptType !== "p2pkh" && value.scriptType !== "p2sh-p2wpkh" && value.scriptType !== "p2wpkh") {
      return null;
    }
    if (!isSupportedScriptForFormat(parsed.format, value.scriptType)) return null;
    if (typeof value.id !== "string" || !value.id) return null;
    if (typeof value.label !== "string") return null;
    if (!validNonNegativeNumber(value.createdAt) || !validNonNegativeNumber(value.updatedAt)) return null;
    if (!Array.isArray(value.addresses) || value.addresses.length > WATCH_MAX_ADDRESSES_PER_CHAIN * 2) {
      return null;
    }
    if (!isObject(value.scan)) return null;
    const receive = validateChainScan(value.scan.receive);
    const change = validateChainScan(value.scan.change);
    if (!receive || !change) return null;

    const seen = new Set<string>();
    const addresses: WatchAddressRecord[] = [];
    const deriver = createWatchDeriver(parsed, value.scriptType);
    for (const raw of value.addresses) {
      const entry = validateAddressRecord(raw);
      if (!entry) return null;
      const id = addressRecordKey(entry.chain, entry.index);
      if (seen.has(id)) return null;
      seen.add(id);
      const position = entry.chain === 0 ? receive : change;
      if (entry.index >= position.nextIndex) return null;
      // Reject address-injection/corruption in persisted metadata.
      if (entry.address !== deriver.derive(entry.chain, entry.index, value.scriptType)) return null;
      addresses.push(entry);
    }
    addresses.sort((a, b) => a.chain - b.chain || a.index - b.index);
    if (!validateScanAgainstAddresses(receive, addresses, 0)) return null;
    if (!validateScanAgainstAddresses(change, addresses, 1)) return null;

    return {
      id: value.id,
      label: value.label.slice(0, 120),
      extendedPublicKey: parsed.key,
      network: parsed.network,
      scriptType: value.scriptType,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      addresses,
      scan: { receive, change },
    };
  } catch {
    return null;
  }
}

function resolveStorage(storage?: WatchStorage | null): WatchStorage | null {
  if (storage !== undefined) return storage;
  try {
    const scope = globalThis as unknown as { localStorage?: WatchStorage };
    return scope.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadWatchDescriptors(storage?: WatchStorage | null): WatchDescriptor[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(WATCH_WALLET_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || parsed.version !== WATCH_WALLET_STORAGE_VERSION) return [];
    if (!Array.isArray(parsed.descriptors)) return [];
    const byId = new Map<string, WatchDescriptor>();
    for (const value of parsed.descriptors) {
      const descriptor = validateWatchDescriptor(value);
      if (descriptor) byId.set(descriptor.id, descriptor);
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}

export function saveWatchDescriptors(
  descriptors: readonly WatchDescriptor[],
  storage?: WatchStorage | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const clean = descriptors.map((descriptor) => validateWatchDescriptor(descriptor));
    if (clean.some((descriptor) => descriptor === null)) return false;
    const envelope = {
      version: WATCH_WALLET_STORAGE_VERSION,
      descriptors: clean,
    };
    target.setItem(WATCH_WALLET_STORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function deleteWatchDescriptor(
  id: string,
  storage?: WatchStorage | null,
): WatchDescriptor[] {
  const target = resolveStorage(storage);
  const next = loadWatchDescriptors(target).filter((descriptor) => descriptor.id !== id);
  saveWatchDescriptors(next, target);
  return next;
}

export function renameWatchDescriptor(
  id: string,
  label: string,
  storage?: WatchStorage | null,
): WatchDescriptor[] {
  const target = resolveStorage(storage);
  const next = loadWatchDescriptors(target).map((descriptor) =>
    descriptor.id === id
      ? { ...descriptor, label: label.trim().slice(0, 120) || descriptor.label, updatedAt: Date.now() }
      : descriptor,
  );
  saveWatchDescriptors(next, target);
  return next;
}

/** Export one public descriptor as portable JSON (never private key material). */
export function exportWatchDescriptor(
  id: string,
  storage?: WatchStorage | null,
): string | null {
  const descriptor = loadWatchDescriptors(storage).find((entry) => entry.id === id);
  if (!descriptor) return null;
  return JSON.stringify(
    {
      version: WATCH_WALLET_STORAGE_VERSION,
      kind: "pqsb-watch-descriptor",
      descriptor,
    },
    null,
    2,
  );
}

export function aggregateWatchBalances(descriptor: WatchDescriptor): {
  confirmed: number;
  pending: number;
  used: number;
  addresses: number;
} {
  return descriptor.addresses.reduce(
    (totals, entry) => ({
      confirmed: totals.confirmed + entry.confirmed,
      pending: totals.pending + entry.pending,
      used: totals.used + (entry.used ? 1 : 0),
      addresses: totals.addresses + 1,
    }),
    { confirmed: 0, pending: 0, used: 0, addresses: 0 },
  );
}