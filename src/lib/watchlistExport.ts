import type { Tx, Utxo } from "./types";
import {
  WATCHLIST_LIMITS,
  WATCHLIST_VERSION,
  WatchlistValidationError,
  dedupeWatchlist,
  mergeWatchlists,
  normalizeWatchEntry,
  validateWatchEntry,
  type Watched,
  type WatchNetwork,
} from "./watchlistCore";

export const WATCHLIST_JSON_FORMAT = "pqsb-watchlist";
export const WATCHLIST_JSON_MAX_BYTES = 2_000_000;
export const WATCHLIST_SHARE_PREFIX = "watchlist=";
export const WATCHLIST_SHARE_MAX_CHARS = 6000;
export const WATCHLIST_SHARE_MAX_URL_CHARS = 8000;
export const SHARE_PRIVACY_WARNING =
  "Share links contain addresses, labels, notes and groups. Anyone with the link can read them, so only share them somewhere you trust.";

export const CSV_MAX_TX_PAGES = 50;
export const CSV_MAX_TRANSACTIONS = 2000;
export const CSV_MAX_UTXOS = 5000;

export interface WatchlistExportPayload {
  format: typeof WATCHLIST_JSON_FORMAT;
  version: typeof WATCHLIST_VERSION;
  exportedAt: number;
  entries: Watched[];
}

export interface ParsedWatchlistExport {
  payload: WatchlistExportPayload;
  entries: Watched[];
  received: number;
  valid: number;
  errors: string[];
}

export interface WatchlistImportSummary {
  received: number;
  valid: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  errors: string[];
}

export interface WatchlistImportResult {
  entries: Watched[];
  summary: WatchlistImportSummary;
}

export class WatchlistImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchlistImportError";
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function buildWatchlistExport(entries: Watched[], now = Date.now()): WatchlistExportPayload {
  const normalized: Watched[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = normalizeWatchEntry(entries[i], "strict");
    if (!entry) {
      const errors = validateWatchEntry(entries[i]);
      throw new WatchlistValidationError(`Cannot export entry ${i + 1}: ${errors.join("; ") || "invalid entry"}`);
    }
    normalized.push(entry);
  }
  const deduped = dedupeWatchlist(normalized);
  if (deduped.length > WATCHLIST_LIMITS.entries) {
    throw new WatchlistValidationError(
      `This export has ${deduped.length} entries; the limit is ${WATCHLIST_LIMITS.entries}. Remove entries before exporting.`,
    );
  }
  const payload: WatchlistExportPayload = {
    format: WATCHLIST_JSON_FORMAT,
    version: WATCHLIST_VERSION,
    exportedAt: now,
    entries: deduped,
  };
  const bytes = byteLength(JSON.stringify(payload));
  if (bytes > WATCHLIST_JSON_MAX_BYTES) {
    throw new WatchlistValidationError(
      `This export is ${Math.ceil(bytes / 1000)} kB, above the ${Math.round(
        WATCHLIST_JSON_MAX_BYTES / 1000,
      )} kB import limit. Shorten notes/labels or remove entries before exporting.`,
    );
  }
  return payload;
}

export function serializeWatchlist(entries: Watched[], now = Date.now()): string {
  return JSON.stringify(buildWatchlistExport(entries, now));
}

export const exportWatchlistJson = serializeWatchlist;

/** Parse and validate a versioned JSON export. Structural errors throw; bad rows are reported. */
export function parseWatchlistExport(text: string): ParsedWatchlistExport {
  if (typeof text !== "string" || !text.trim()) throw new WatchlistImportError("The watchlist file is empty.");
  if (byteLength(text) > WATCHLIST_JSON_MAX_BYTES) {
    throw new WatchlistImportError(
      `The watchlist file is too large (limit ${Math.round(WATCHLIST_JSON_MAX_BYTES / 1000)} kB).`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    throw new WatchlistImportError(`Could not parse watchlist JSON: ${detail}`);
  }

  let rawEntries: unknown[];
  let exportedAt = 0;
  if (Array.isArray(parsed)) {
    // Accept a bare array so early/hand-written exports remain importable.
    rawEntries = parsed;
  } else if (parsed && typeof parsed === "object") {
    const envelope = parsed as Record<string, unknown>;
    if (envelope.format !== undefined && envelope.format !== WATCHLIST_JSON_FORMAT) {
      throw new WatchlistImportError("This file is not a PQSB watchlist export.");
    }
    if (envelope.version !== undefined && envelope.version !== WATCHLIST_VERSION) {
      throw new WatchlistImportError(`Unsupported watchlist version: ${String(envelope.version)}.`);
    }
    if (!Array.isArray(envelope.entries)) throw new WatchlistImportError("The export has no entries array.");
    rawEntries = envelope.entries;
    if (typeof envelope.exportedAt === "number" && Number.isFinite(envelope.exportedAt)) {
      exportedAt = envelope.exportedAt;
    }
  } else {
    throw new WatchlistImportError("Expected a versioned watchlist export object.");
  }

  if (rawEntries.length > WATCHLIST_LIMITS.entries) {
    throw new WatchlistImportError(
      `The export has ${rawEntries.length} entries; the limit is ${WATCHLIST_LIMITS.entries}.`,
    );
  }

  const entries: Watched[] = [];
  const errors: string[] = [];
  let valid = 0;
  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    const entryErrors = validateWatchEntry(raw);
    if (entryErrors.length > 0) {
      if (errors.length < 20) errors.push(`Entry ${i + 1}: ${entryErrors.join("; ")}`);
      continue;
    }
    const entry = normalizeWatchEntry(raw, "strict");
    if (!entry) {
      if (errors.length < 20) errors.push(`Entry ${i + 1}: invalid entry`);
      continue;
    }
    valid++;
    entries.push(entry);
  }

  return {
    payload: {
      format: WATCHLIST_JSON_FORMAT,
      version: WATCHLIST_VERSION,
      exportedAt,
      entries: dedupeWatchlist(entries),
    },
    entries: dedupeWatchlist(entries),
    received: rawEntries.length,
    valid,
    errors,
  };
}

/** Merge a JSON export into the current (or supplied) watchlist without duplicates. */
export function importWatchlistJson(
  text: string,
  current: Watched[] = [],
  now = Date.now(),
): WatchlistImportResult {
  const parsed = parseWatchlistExport(text);
  if (parsed.received > 0 && parsed.valid === 0) {
    throw new WatchlistImportError(`No valid entries found. ${parsed.errors[0] ?? ""}`.trim());
  }
  const merged = mergeWatchlists(current, parsed.entries, now);
  if (merged.entries.length > WATCHLIST_LIMITS.entries) {
    throw new WatchlistImportError(
      `This import would produce ${merged.entries.length} entries, above the ${WATCHLIST_LIMITS.entries}-entry limit. ` +
        `Remove or export existing entries first, or import a smaller file. Nothing was saved.`,
    );
  }
  return {
    entries: merged.entries,
    summary: {
      received: parsed.received,
      valid: parsed.valid,
      added: merged.added,
      updated: merged.updated,
      unchanged: merged.unchanged,
      skipped: parsed.received - parsed.valid,
      errors: parsed.errors,
    },
  };
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(encoded: string): string {
  const clean = encoded.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(clean)) throw new Error("invalid base64url");
  const base64 = clean.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** URL-safe fragment body: `watchlist=<base64url(versioned JSON)>`. */
export function encodeWatchlistFragment(entries: Watched[], now = Date.now()): string {
  return `${WATCHLIST_SHARE_PREFIX}${base64UrlEncode(serializeWatchlist(entries, now))}`;
}

export function decodeWatchlistFragment(
  fragment: string,
  current: Watched[] = [],
  now = Date.now(),
): WatchlistImportResult {
  let body = (fragment || "").trim();
  const hashAt = body.indexOf("#");
  if (hashAt >= 0) body = body.slice(hashAt + 1);
  if (body.startsWith("#")) body = body.slice(1);
  const match = /(?:^|&)watchlist=([^&]*)/.exec(body);
  let encoded: string;
  if (match) {
    try {
      encoded = decodeURIComponent(match[1]);
    } catch {
      throw new WatchlistImportError("The shared watchlist link is corrupted or incomplete.");
    }
  } else if (/^[A-Za-z0-9_-]+={0,2}$/.test(body)) {
    // Also accept a bare base64url payload for copy/paste integrations.
    encoded = body;
  } else {
    throw new WatchlistImportError("No shared watchlist was found in this link.");
  }
  if (encoded.length > WATCHLIST_SHARE_MAX_CHARS) {
    throw new WatchlistImportError("This shared watchlist is too large for a link. Ask for the JSON export instead.");
  }
  let json: string;
  try {
    json = base64UrlDecode(encoded);
  } catch {
    throw new WatchlistImportError("The shared watchlist link is corrupted or incomplete.");
  }
  return importWatchlistJson(json, current, now);
}

export interface WatchlistShareResult {
  ok: boolean;
  url: string | null;
  fragment: string;
  json: string;
  reason: string | null;
}

/** Build a share URL, or return the JSON fallback when a link would be too long. */
export function buildWatchlistShareUrl(
  entries: Watched[],
  baseUrl: string,
  now = Date.now(),
): WatchlistShareResult {
  const json = serializeWatchlist(entries, now);
  const fragment = `${WATCHLIST_SHARE_PREFIX}${base64UrlEncode(json)}`;
  const url = `${baseUrl.split("#")[0]}#${fragment}`;
  if (fragment.length > WATCHLIST_SHARE_MAX_CHARS || url.length > WATCHLIST_SHARE_MAX_URL_CHARS) {
    return {
      ok: false,
      url: null,
      fragment,
      json,
      reason: "This watchlist is too large for a share link. A JSON export was prepared instead.",
    };
  }
  return { ok: true, url, fragment, json, reason: null };
}

export type CsvValue = string | number | null | undefined;

/** Quote CSV and neutralize spreadsheet formulas (including after leading whitespace). */
export function csvCell(value: CsvValue): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(rows: CsvValue[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

export const ADDRESS_TX_CSV_HEADERS = [
  "address",
  "network",
  "txid",
  "time_utc",
  "time_unix",
  "block_height",
  "direction",
  "value_sats",
  "value_btc",
  "received_sats",
  "sent_sats",
  "fee_sats",
  "fee_rate_sat_vb",
  "status",
  "size",
  "weight",
  "vsize",
] as const;

export const ADDRESS_UTXO_CSV_HEADERS = [
  "address",
  "network",
  "txid",
  "vout",
  "value_sats",
  "value_btc",
  "status",
  "block_height",
  "block_time_utc",
] as const;

function btc(sats: number): string {
  return (sats / 1e8).toFixed(8);
}

function txVsize(tx: Tx): number {
  if (typeof tx.weight === "number" && tx.weight > 0) return Math.ceil(tx.weight / 4);
  return typeof tx.size === "number" && tx.size > 0 ? tx.size : 0;
}

function txFlow(tx: Tx, address: string): {
  direction: "in" | "out" | "self" | "unknown";
  received: number;
  sent: number;
  value: number;
} {
  let received = 0;
  let sent = 0;
  for (const output of tx.vout ?? []) {
    if (output.scriptpubkey_address === address) received += output.value;
  }
  for (const input of tx.vin ?? []) {
    if (input.prevout?.scriptpubkey_address === address) sent += input.prevout.value;
  }
  const direction = received > 0 && sent > 0 ? "self" : received > 0 ? "in" : sent > 0 ? "out" : "unknown";
  return { direction, received, sent, value: Math.abs(received - sent) };
}

export function transactionCsvRow(tx: Tx, address: string, network: WatchNetwork): CsvValue[] {
  const flow = txFlow(tx, address);
  const vsize = txVsize(tx);
  const blockTime = tx.status?.block_time;
  const fee = typeof tx.fee === "number" && Number.isFinite(tx.fee) ? tx.fee : null;
  return [
    address,
    network,
    tx.txid,
    blockTime ? new Date(blockTime * 1000).toISOString() : "",
    blockTime ?? "",
    tx.status?.block_height ?? "",
    flow.direction,
    flow.value,
    btc(flow.value),
    flow.received,
    flow.sent,
    fee ?? "",
    fee !== null && vsize > 0 ? (fee / vsize).toFixed(2) : "",
    tx.status?.confirmed ? "confirmed" : "unconfirmed",
    tx.size ?? "",
    tx.weight ?? "",
    vsize || "",
  ];
}

export function utxoCsvRow(utxo: Utxo, address: string, network: WatchNetwork): CsvValue[] {
  const blockTime = utxo.status?.block_time;
  return [
    address,
    network,
    utxo.txid,
    utxo.vout,
    utxo.value,
    btc(utxo.value),
    utxo.status?.confirmed ? "confirmed" : "unconfirmed",
    utxo.status?.block_height ?? "",
    blockTime ? new Date(blockTime * 1000).toISOString() : "",
  ];
}

export function buildTransactionsCsv(txs: Tx[], address: string, network: WatchNetwork): string {
  return toCsv([
    [...ADDRESS_TX_CSV_HEADERS],
    ...txs.map((tx) => transactionCsvRow(tx, address, network)),
  ]);
}

export function buildUtxosCsv(utxos: Utxo[], address: string, network: WatchNetwork): string {
  return toCsv([
    [...ADDRESS_UTXO_CSV_HEADERS],
    ...utxos.map((utxo) => utxoCsvRow(utxo, address, network)),
  ]);
}

export const transactionsToCsv = buildTransactionsCsv;
export const utxosToCsv = buildUtxosCsv;

export type CsvFetcher = <T>(path: string, signal?: AbortSignal) => Promise<T>;

export interface CsvExportProgress {
  phase: "transactions" | "utxos" | "done";
  pages: number;
  rows: number;
  done: boolean;
  message: string;
  error?: string;
}

export interface AddressCsvExportOptions {
  address: string;
  kind: "transactions" | "utxos";
  network?: WatchNetwork;
  signal?: AbortSignal;
  onProgress?: (progress: CsvExportProgress) => void;
  fetcher?: CsvFetcher;
  maxPages?: number;
  maxTransactions?: number;
  maxUtxos?: number;
}

export interface AddressCsvExportResult {
  kind: "transactions" | "utxos";
  csv: string;
  rowCount: number;
  pages: number;
  truncated: boolean;
}

function abortError(): Error {
  const error = new Error("Export cancelled");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export class CsvExportHttpError extends Error {
  status: number;
  data?: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.name = "CsvExportHttpError";
    this.status = status;
    this.data = data;
  }
}

function apiUrl(path: string, network: WatchNetwork): string {
  if (network === "mainnet") return `/api${path}`;
  return `/api${path}${path.includes("?") ? "&" : "?"}network=${network}`;
}

function makeDefaultFetcher(network: WatchNetwork): CsvFetcher {
  return async <T,>(path: string, signal?: AbortSignal): Promise<T> => {
    const res = await fetch(apiUrl(path, network), { signal, headers: { accept: "application/json" } });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const message =
        data && typeof data === "object" && "error" in data
          ? String((data as { error: unknown }).error)
          : res.statusText || `HTTP ${res.status}`;
      throw new CsvExportHttpError(message, res.status, data);
    }
    return data as T;
  };
}

function clampBound(value: number | undefined, hardMax: number): number {
  if (value === undefined || !Number.isFinite(value)) return hardMax;
  return Math.min(hardMax, Math.max(1, Math.floor(value)));
}

async function fetchTransactionPages(
  options: AddressCsvExportOptions,
  fetcher: CsvFetcher,
): Promise<{ txs: Tx[]; pages: number; truncated: boolean }> {
  const maxPages = clampBound(options.maxPages, CSV_MAX_TX_PAGES);
  const maxTransactions = clampBound(options.maxTransactions, CSV_MAX_TRANSACTIONS);
  const txs: Tx[] = [];
  const seen = new Set<string>();
  let start: string | undefined;
  let pages = 0;
  let truncated = false;

  while (true) {
    throwIfAborted(options.signal);
    if (pages >= maxPages || txs.length >= maxTransactions) {
      truncated = true;
      break;
    }
    const path = `/address/${encodeURIComponent(options.address)}/txs${
      start ? `?start=${encodeURIComponent(start)}` : ""
    }`;
    options.onProgress?.({
      phase: "transactions",
      pages,
      rows: txs.length,
      done: false,
      message: `Fetching transactions page ${pages + 1}…`,
    });
    const page = await fetcher<Tx[]>(path, options.signal);
    throwIfAborted(options.signal);
    if (!Array.isArray(page)) throw new Error("Unexpected transaction response from the API.");
    pages++;

    let added = 0;
    for (const tx of page) {
      if (txs.length >= maxTransactions) {
        truncated = true;
        break;
      }
      if (!tx || typeof tx.txid !== "string" || seen.has(tx.txid)) continue;
      seen.add(tx.txid);
      txs.push(tx);
      added++;
    }
    options.onProgress?.({
      phase: "transactions",
      pages,
      rows: txs.length,
      done: false,
      message: `Fetched ${txs.length} transaction${txs.length === 1 ? "" : "s"} (${pages} page${
        pages === 1 ? "" : "s"
      })…`,
    });
    if (truncated) break;
    if (page.length === 0) break;
    if (added === 0) {
      // A repeated/non-advancing page means the export cannot make progress.
      // Surface that as truncation rather than silently pretending it ended.
      truncated = true;
      break;
    }
    const last = page[page.length - 1]?.txid;
    if (!last) {
      truncated = true;
      break;
    }
    start = last;
  }
  return { txs, pages, truncated };
}

async function fetchUtxos(
  options: AddressCsvExportOptions,
  fetcher: CsvFetcher,
): Promise<{ utxos: Utxo[]; pages: number; truncated: boolean }> {
  const maxUtxos = clampBound(options.maxUtxos, CSV_MAX_UTXOS);
  throwIfAborted(options.signal);
  options.onProgress?.({
    phase: "utxos",
    pages: 0,
    rows: 0,
    done: false,
    message: "Fetching unspent outputs…",
  });
  const list = await fetcher<Utxo[]>(
    `/address/${encodeURIComponent(options.address)}/utxo`,
    options.signal,
  );
  throwIfAborted(options.signal);
  if (!Array.isArray(list)) throw new Error("Unexpected UTXO response from the API.");
  const truncated = list.length > maxUtxos;
  return { utxos: list.slice(0, maxUtxos), pages: 1, truncated };
}

/** Fetch bounded address data and return a CSV plus a truncation/progress summary. */
export async function exportAddressCsv(options: AddressCsvExportOptions): Promise<AddressCsvExportResult> {
  const network = options.network ?? "mainnet";
  const fetcher = options.fetcher ?? makeDefaultFetcher(network);
  try {
    if (options.kind === "utxos") {
      const { utxos, pages, truncated } = await fetchUtxos(options, fetcher);
      const csv = buildUtxosCsv(utxos, options.address, network);
      options.onProgress?.({
        phase: "done",
        pages,
        rows: utxos.length,
        done: true,
        message: `Prepared ${utxos.length} UTXO${utxos.length === 1 ? "" : "s"}${truncated ? " (truncated)" : ""}.`,
      });
      return { kind: "utxos", csv, rowCount: utxos.length, pages, truncated };
    }

    const { txs, pages, truncated } = await fetchTransactionPages(options, fetcher);
    const csv = buildTransactionsCsv(txs, options.address, network);
    options.onProgress?.({
      phase: "done",
      pages,
      rows: txs.length,
      done: true,
      message: `Prepared ${txs.length} transaction${txs.length === 1 ? "" : "s"}${
        truncated ? " (truncated to the export limit)" : ""
      }.`,
    });
    return { kind: "transactions", csv, rowCount: txs.length, pages, truncated };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Export failed";
    options.onProgress?.({
      phase: options.kind,
      pages: 0,
      rows: 0,
      done: false,
      message,
      error: message,
    });
    throw error;
  }
}