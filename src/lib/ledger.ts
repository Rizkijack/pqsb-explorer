// Real Ledger WebHID workflow for PSBT signing.
//
// Ledger libraries are loaded dynamically and only in the browser, so the rest
// of the app (and Node tests) never needs WebHID or a device. No private-key
// material is handled here: the device signs internally.

import { Buffer } from "buffer";
import { bip32Path } from "@scure/btc-signer";
import { formatBip32Path, parsePsbt, parsePsbtText, scriptToKnownAddressKey, type DecodedPsbt } from "./psbt";

export type LedgerAddressFormat = "legacy" | "p2sh" | "bech32" | "bech32m";

export interface LedgerStreamingProgress {
  /** 0..1 completion fraction. */
  progress: number;
  /** Number of device round-trips expected (2 per input). */
  total: number;
  /** Zero-based round-trip index. */
  index: number;
}

export type LedgerProgressPhase =
  | "connecting"
  | "connected"
  | "signing"
  | "signature-requested"
  | "signature-granted"
  | "streaming"
  | "signed"
  | "disconnected"
  | "error";

export interface LedgerProgressEvent {
  phase: LedgerProgressPhase;
  message: string;
  progress?: number;
  total?: number;
  index?: number;
}

export interface LedgerDerivation {
  /** Compressed secp256k1 pubkey (33 bytes), or 32-byte x-only key for taproot. */
  pubkey: string | Uint8Array;
  /** BIP32 path such as "m/84'/0'/0'/0/0" (an "m/" prefix is added if omitted). */
  path: string | readonly number[];
}

export interface LedgerKnownDerivationEntry extends LedgerDerivation {
  /** Key used by Ledger: HASH160 / x-only pubkey embedded in the scriptPubKey. */
  scriptHash?: string;
  /** Alternatively provide the scriptPubKey and the key is derived from it. */
  script?: string | Uint8Array;
}

/**
 * Watch-only wallets can supply known receive/change derivations in any of
 * these shapes. The map key must be Ledger's scriptPubKey hash (hex), not an
 * address; see buildKnownAddressDerivations().
 */
export type KnownAddressDerivationsInput =
  | Map<string, LedgerDerivation>
  | Record<string, LedgerDerivation>
  | LedgerKnownDerivationEntry[];

export interface LedgerPreflightResult {
  /** WebHID and the Ledger libraries can be used in this browser. */
  supported: boolean;
  /** Modules are loaded and Connect can synchronously open the device picker. */
  ready: boolean;
  error: string | null;
}

export interface ConnectLedgerOptions {
  /** Account path used to verify that the Bitcoin app responds, e.g. m/84'/0'/0'. */
  accountPath?: string;
  addressFormat?: LedgerAddressFormat;
  /** Ask the device to confirm the address (normally false for connect). */
  verifyAddress?: boolean;
  onProgress?: (event: LedgerProgressEvent) => void;
}

export interface LedgerSignRequest {
  psbt: string | Uint8Array;
  accountPath: string;
  addressFormat: LedgerAddressFormat;
  /** Finalize on-device and return raw tx hex. Defaults to true. */
  finalizePsbt?: boolean;
  knownAddressDerivations?: KnownAddressDerivationsInput;
  onDeviceSignatureRequested?: () => void;
  onDeviceSignatureGranted?: () => void;
  onDeviceStreaming?: (progress: LedgerStreamingProgress) => void;
  onProgress?: (event: LedgerProgressEvent) => void;
}

export interface LedgerSignResult {
  /** Signed PSBT bytes (finalized when finalizePsbt is true). */
  psbt: Uint8Array;
  /** Raw transaction hex when finalizePsbt is true. */
  tx?: string;
  /** Address/public key reported by the device at connect time, if verified. */
  address?: string;
  publicKey?: string;
}

export interface LedgerSession {
  readonly address?: string;
  readonly publicKey?: string;
  signPsbt(request: LedgerSignRequest): Promise<LedgerSignResult>;
  disconnect(): Promise<void>;
}

type BufferGlobal = typeof globalThis & { Buffer?: typeof Buffer };
type BrowserGlobals = typeof globalThis & { window?: unknown; navigator?: { hid?: unknown } };
type WebHidTransportModule = typeof import("@ledgerhq/hw-transport-webhid");
type BitcoinAppModule = typeof import("@ledgerhq/hw-app-btc");
type WebHidTransport = Awaited<ReturnType<WebHidTransportModule["default"]["request"]>>;

interface PreparedLedgerModules {
  TransportWebHID: WebHidTransportModule["default"];
  Btc: BitcoinAppModule["default"];
}

let preparedModules: PreparedLedgerModules | null = null;
let preflightPromise: Promise<LedgerPreflightResult> | null = null;

function ensureBufferGlobal(): void {
  const scope = globalThis as BufferGlobal;
  if (!scope.Buffer) scope.Buffer = Buffer;
}

function assertBrowser(): void {
  const scope = globalThis as BrowserGlobals;
  if (typeof scope.window === "undefined" || typeof scope.navigator === "undefined") {
    throw new Error("Ledger WebHID is only available in a browser");
  }
}

export function isLedgerWebHidAvailable(): boolean {
  const scope = globalThis as BrowserGlobals;
  if (typeof scope.window === "undefined" || typeof scope.navigator === "undefined") return false;
  return Boolean(scope.navigator.hid);
}

/** True once preflight has loaded the modules needed for a gesture-safe connect. */
export function isLedgerPrepared(): boolean {
  return preparedModules !== null;
}

/**
 * Load Ledger modules and check WebHID before the user clicks Connect. This
 * must run during page load so connectLedger can call request() synchronously
 * from the click gesture. It is safe to call during SSR/tests: it resolves to
 * an unsupported result without touching WebHID.
 */
export async function preflightLedger(force = false): Promise<LedgerPreflightResult> {
  if (force) {
    preparedModules = null;
    preflightPromise = null;
  }
  if (preparedModules) return { supported: true, ready: true, error: null };
  if (preflightPromise) return preflightPromise;

  preflightPromise = (async (): Promise<LedgerPreflightResult> => {
    if (!isLedgerWebHidAvailable()) return { supported: false, ready: false, error: null };
    try {
      ensureBufferGlobal();
      const [transportMod, btcMod] = await Promise.all([
        import("@ledgerhq/hw-transport-webhid"),
        import("@ledgerhq/hw-app-btc"),
      ]);
      const supported = await transportMod.default.isSupported();
      if (!supported) {
        return {
          supported: false,
          ready: false,
          error: "WebHID is not supported by this browser. Use Chrome, Edge, or another Chromium browser.",
        };
      }
      preparedModules = { TransportWebHID: transportMod.default, Btc: btcMod.default };
      return { supported: true, ready: true, error: null };
    } catch (error) {
      return {
        supported: false,
        ready: false,
        error: `Could not load Ledger libraries: ${ledgerErrorMessage(error)}`,
      };
    }
  })();
  return preflightPromise;
}

/** Dynamic-import based support check; never touches WebHID during SSR/tests. */
export async function isLedgerWebHidSupported(): Promise<boolean> {
  return (await preflightLedger()).supported;
}

export function normalizeLedgerAccountPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) throw new Error("Enter a Ledger account path, for example m/84'/0'/0'");
  const withPrefix = /^[mM](?:\/|$)/.test(trimmed) ? `m${trimmed.slice(1)}` : `m/${trimmed}`;
  const parsed = bip32Path(withPrefix);
  if (!parsed.length) throw new Error("Ledger account path must include at least one child");
  return formatBip32Path(parsed);
}

function assertAddressFormat(format: string): LedgerAddressFormat {
  if (format === "legacy" || format === "p2sh" || format === "bech32" || format === "bech32m") {
    return format;
  }
  throw new Error(`Unsupported Ledger address format: ${format}`);
}

function hexToBytes(value: string): Uint8Array {
  const compact = value.trim().replace(/^0x/i, "");
  if (!compact || compact.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(compact)) {
    throw new Error("Expected an even-length hex string");
  }
  const out = new Uint8Array(compact.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesFrom(value: string | Uint8Array): Uint8Array {
  return typeof value === "string" ? hexToBytes(value) : Uint8Array.from(value);
}

function normalizeKnownKey(key: string): string {
  const compact = key.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(compact) || (compact.length !== 40 && compact.length !== 64)) {
    throw new Error("Known-address key must be a 20-byte HASH160 or 32-byte x-only pubkey in hex");
  }
  return compact;
}

function normalizeDerivation(key: string, derivation: LedgerDerivation): { pubkey: Buffer; path: number[] } {
  const normalizedKey = normalizeKnownKey(key);
  let pubkey = bytesFrom(derivation.pubkey);
  if (pubkey.length === 32 && normalizedKey.length === 64) {
    // Ledger's p2tr path strips the first byte (x-only key), so prepend a
    // valid compressed-key prefix to keep the layout it expects.
    pubkey = Uint8Array.from([0x02, ...pubkey]);
  }
  if (pubkey.length !== 33 || (pubkey[0] !== 0x02 && pubkey[0] !== 0x03)) {
    throw new Error("Known derivation pubkey must be a compressed 33-byte public key");
  }
  const path = typeof derivation.path === "string" ? bip32Path(normalizeLedgerAccountPath(derivation.path)) : [...derivation.path];
  for (const element of path) {
    if (!Number.isInteger(element) || element < 0 || element > 0xffffffff) {
      throw new Error(`Invalid BIP32 path element: ${element}`);
    }
  }
  if (!path.length) throw new Error("Known derivation path cannot be empty");
  return { pubkey: Buffer.from(pubkey), path };
}

/**
 * Build the exact map shape required by Ledger's knownAddressDerivations API.
 * Keys are lower-case scriptPubKey hashes (HASH160 or x-only output key).
 */
export function buildKnownAddressDerivations(
  input?: KnownAddressDerivationsInput,
): Map<string, { pubkey: Buffer; path: number[] }> {
  const out = new Map<string, { pubkey: Buffer; path: number[] }>();
  if (!input) return out;

  const add = (key: string, derivation: LedgerDerivation) => {
    out.set(normalizeKnownKey(key), normalizeDerivation(key, derivation));
  };

  if (input instanceof Map) {
    for (const [key, derivation] of input) add(key, derivation);
  } else if (Array.isArray(input)) {
    for (const entry of input) {
      const key =
        entry.scriptHash ??
        (entry.script !== undefined ? scriptToKnownAddressKey(bytesFrom(entry.script)) ?? undefined : undefined);
      if (!key) throw new Error("Known derivation entry needs a scriptHash or a standard scriptPubKey");
      add(key, entry);
    }
  } else {
    for (const [key, derivation] of Object.entries(input)) add(key, derivation);
  }
  return out;
}

function toLedgerError(error: unknown): Error {
  return new Error(ledgerErrorMessage(error));
}

export function ledgerErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const e = error as Error & { statusCode?: number; name?: string };
    const message = e.message || String(error);
    if (e.name === "TransportOpenUserCancelled" || /user cancelled|no device selected/i.test(message)) {
      return "No Ledger device was selected. Connect the device, unlock it, and open the Bitcoin app.";
    }
    if (e.statusCode === 0x6985 || /0x6985|denied by user|conditions of use not satisfied/i.test(message)) {
      return "The request was rejected on the Ledger device.";
    }
    if (e.statusCode === 0x6d00 || e.statusCode === 0x6e00 || /0x6d00|0x6e00|cla not supported|ins not supported/i.test(message)) {
      return "Open the Bitcoin app on the Ledger (the device may be on the dashboard or locked).";
    }
    if (e.statusCode === 0x6a82 || /0x6a82|not found/i.test(message)) {
      return "The Bitcoin app was not found. Unlock the Ledger and open the Bitcoin app.";
    }
    if (/hidnotsupported|navigator\.hid|webhid is not available/i.test(message)) {
      return "WebHID is not available. Use a Chromium-based browser with WebHID support.";
    }
    if (/disconnected|device.*closed|NotFoundError/i.test(message)) {
      return "The Ledger was disconnected. Reconnect it, unlock it, and open the Bitcoin app.";
    }
    return message;
  }
  return String(error);
}

function signatureCount(parsed: DecodedPsbt): number {
  return parsed.inputs.reduce((total, input) => total + input.signatureCount, 0);
}

function normalizedHex(value: string): string {
  return value.trim().replace(/\s+/g, "").toLowerCase();
}

/**
 * Validate a PSBT returned by Ledger before the UI reports success.
 * - finalize off: at least one new signature must be present.
 * - finalize on: every input must be finalized and the raw tx returned by
 *   Ledger must match the transaction extracted from the returned PSBT.
 */
export function verifyLedgerSignedPsbt(
  before: DecodedPsbt,
  signedPsbt: Uint8Array,
  finalize: boolean,
  ledgerTx?: string,
): DecodedPsbt {
  const parsed = parsePsbt(signedPsbt);
  if (!finalize) {
    const beforeCount = signatureCount(before);
    const afterCount = signatureCount(parsed);
    if (afterCount <= beforeCount) {
      throw new Error(
        "Ledger returned the PSBT without adding a new signature. Nothing was signed; check the device and try again.",
      );
    }
    return parsed;
  }

  if (!parsed.finalized) {
    throw new Error("Ledger returned a PSBT that is not fully finalized.");
  }
  if (!parsed.rawTxHex) {
    throw new Error("Ledger finalized the PSBT but no raw transaction could be extracted.");
  }
  if (!ledgerTx) {
    throw new Error("Ledger finalized the PSBT but did not return a raw transaction.");
  }
  if (normalizedHex(ledgerTx) !== parsed.rawTxHex.toLowerCase()) {
    throw new Error("Ledger returned a raw transaction that does not match the finalized PSBT.");
  }
  return parsed;
}

async function openLedgerSession(
  transport: WebHidTransport,
  Btc: PreparedLedgerModules["Btc"],
  options: ConnectLedgerOptions,
): Promise<LedgerSession> {
  const report = (event: LedgerProgressEvent) => options.onProgress?.(event);
  const btc = new Btc({ transport, currency: "bitcoin" });
  let deviceAddress: string | undefined;
  let devicePublicKey: string | undefined;

  if (options.accountPath) {
    let accountPath: string;
    let format: LedgerAddressFormat;
    try {
      accountPath = normalizeLedgerAccountPath(options.accountPath);
      format = assertAddressFormat(options.addressFormat ?? "bech32");
    } catch (error) {
      await transport.close().catch(() => undefined);
      throw error;
    }
    try {
      const info = await btc.getWalletPublicKey(accountPath, { verify: options.verifyAddress ?? false, format });
      deviceAddress = info.bitcoinAddress;
      devicePublicKey = info.publicKey;
    } catch (error) {
      await transport.close().catch(() => undefined);
      const mapped = new Error(
        `Ledger connected, but the Bitcoin app did not respond for ${accountPath}: ${ledgerErrorMessage(error)}`,
      );
      report({ phase: "error", message: mapped.message });
      throw mapped;
    }
  }

  let closed = false;

  const session: LedgerSession = {
    address: deviceAddress,
    publicKey: devicePublicKey,
    async signPsbt(request: LedgerSignRequest): Promise<LedgerSignResult> {
      if (closed) throw new Error("Ledger session is disconnected. Connect the device again.");
      const finalize = request.finalizePsbt ?? true;
      const accountPath = normalizeLedgerAccountPath(request.accountPath);
      const addressFormat = assertAddressFormat(request.addressFormat);
      const knownAddressDerivations = buildKnownAddressDerivations(request.knownAddressDerivations);
      const psbtBytes =
        typeof request.psbt === "string" ? parsePsbtText(request.psbt) : Uint8Array.from(request.psbt);
      const before = parsePsbt(psbtBytes);

      const reportSign = (event: LedgerProgressEvent) => request.onProgress?.(event);
      reportSign({ phase: "signing", message: "Preparing the PSBT for the Ledger…" });

      let result: { psbt: Buffer; tx?: string };
      try {
        result = await btc.signPsbtBuffer(Buffer.from(psbtBytes), {
          finalizePsbt: finalize,
          accountPath,
          addressFormat,
          knownAddressDerivations,
          onDeviceSignatureRequested: () => {
            reportSign({ phase: "signature-requested", message: "Confirm the transaction on your Ledger…" });
            request.onDeviceSignatureRequested?.();
          },
          onDeviceSignatureGranted: () => {
            reportSign({ phase: "signature-granted", message: "Signature approved on the Ledger." });
            request.onDeviceSignatureGranted?.();
          },
          onDeviceStreaming: ({ progress, total, index }) => {
            reportSign({
              phase: "streaming",
              message: `Signing: step ${Math.min(index + 1, total)}/${total} (${Math.round(progress * 100)}%)`,
              progress,
              total,
              index,
            });
            request.onDeviceStreaming?.({ progress, total, index });
          },
        });
      } catch (error) {
        const mapped = toLedgerError(error);
        reportSign({ phase: "error", message: mapped.message });
        throw mapped;
      }

      if (!result?.psbt?.length) {
        const message = "Ledger returned an empty signed PSBT";
        reportSign({ phase: "error", message });
        throw new Error(message);
      }

      const signed = Uint8Array.from(result.psbt);
      let parsed: DecodedPsbt;
      try {
        parsed = verifyLedgerSignedPsbt(before, signed, finalize, result.tx);
      } catch (error) {
        const mapped = toLedgerError(error);
        reportSign({ phase: "error", message: mapped.message });
        throw mapped;
      }
      const rawTx = finalize ? parsed.rawTxHex ?? result.tx : result.tx;
      reportSign({ phase: "signed", message: finalize ? "PSBT signed and finalized." : "PSBT signed." });
      return { psbt: signed, tx: rawTx, address: deviceAddress, publicKey: devicePublicKey };
    },
    async disconnect(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await transport.close();
      } catch {
        // Closing an already-disconnected transport is harmless.
      }
      options.onProgress?.({ phase: "disconnected", message: "Ledger disconnected." });
    },
  };

  report({ phase: "connected", message: deviceAddress ? `Ledger ready: ${deviceAddress}` : "Ledger connected." });
  return session;
}

export async function connectLedger(options: ConnectLedgerOptions = {}): Promise<LedgerSession> {
  assertBrowser();
  const report = (event: LedgerProgressEvent) => options.onProgress?.(event);
  if (!isLedgerWebHidAvailable()) {
    throw new Error("WebHID is not available in this browser. Use a Chromium-based browser with WebHID support.");
  }
  const prepared = preparedModules;
  if (!prepared) {
    // Do not await here: a request after await would lose the click's user
    // activation and the browser would reject the device picker. Start
    // preflight and ask the user to retry once it completes.
    void preflightLedger();
    throw new Error(
      "Ledger is still preparing WebHID support. Wait a moment, then click Connect Ledger again.",
    );
  }
  report({ phase: "connecting", message: "Requesting access to your Ledger…" });

  let transportPromise: Promise<WebHidTransport>;
  try {
    // IMPORTANT: this is the first async-looking operation and it is invoked
    // synchronously from the click handler (no await before it).
    transportPromise = prepared.TransportWebHID.request();
  } catch (error) {
    const mapped = toLedgerError(error);
    report({ phase: "error", message: mapped.message });
    throw mapped;
  }

  let transport: WebHidTransport;
  try {
    transport = await transportPromise;
  } catch (error) {
    const mapped = toLedgerError(error);
    report({ phase: "error", message: mapped.message });
    throw mapped;
  }
  return openLedgerSession(transport, prepared.Btc, options);
}

/**
 * Convenience signer for callers that do not want to manage a session.
 * The transport is always closed before returning or throwing.
 */
export async function signPsbtWithLedger(
  request: LedgerSignRequest & { onProgress?: (event: LedgerProgressEvent) => void },
): Promise<LedgerSignResult> {
  const session = await connectLedger({
    accountPath: request.accountPath,
    addressFormat: request.addressFormat,
    onProgress: request.onProgress,
  });
  try {
    return await session.signPsbt(request);
  } finally {
    await session.disconnect();
  }
}