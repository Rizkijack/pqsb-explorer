/**
 * DOM-free watchlist core. All browser storage access is injected so the same
 * migration/merge/export logic can be tested and reused outside the browser.
 */

export type WatchNetwork = "mainnet" | "testnet" | "testnet4" | "signet";

export interface Watched {
  address: string;
  added: number;
  updated?: number;
  network?: WatchNetwork;
  label?: string;
  note?: string;
  group?: string;
}

export interface WatchMetadataPatch {
  label?: string | null;
  note?: string | null;
  group?: string | null;
  network?: WatchNetwork;
}

export interface WatchlistStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** v1 is intentionally left in place after migration so a downgrade never loses data. */
export const WATCHLIST_V1_KEY = "pqsb.watchlist.v1";
export const WATCHLIST_V2_KEY = "pqsb.watchlist.v2";
export const WATCHLIST_VERSION = 2;
export const WATCHLIST_LIMITS = {
  entries: 1000,
  address: 128,
  label: 80,
  note: 1000,
  group: 60,
} as const;

const NETWORKS = new Set<WatchNetwork>(["mainnet", "testnet", "testnet4", "signet"]);

export class WatchlistValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchlistValidationError";
  }
}

export type WatchlistStorageErrorCode = "unavailable" | "quota-exceeded" | "write-failed" | "limit-exceeded";

/** A persistence failure that callers must surface before reporting success. */
export class WatchlistStorageError extends Error {
  readonly code: WatchlistStorageErrorCode;
  constructor(code: WatchlistStorageErrorCode, message: string) {
    super(message);
    this.name = "WatchlistStorageError";
    this.code = code;
  }
}

/** Result returned by checked batch additions (import/UI callers). */
export interface WatchlistAddResult {
  entries: Watched[];
  added: number;
  alreadyWatched: number;
  invalid: number;
  truncated: number;
}

export function isWatchNetwork(value: unknown): value is WatchNetwork {
  return typeof value === "string" && NETWORKS.has(value as WatchNetwork);
}

/**
 * Address strings are format-agnostic (base58/bech32/future), but must be a
 * single safe URL path segment. This keeps UI links, API paths and imports from
 * being reinterpreted as query/fragment/escaped syntax.
 */
export function isValidWatchAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > WATCHLIST_LIMITS.address) return false;
  if (isDotSegmentAddress(trimmed)) return false;
  return /^[A-Za-z0-9._~-]+$/.test(trimmed);
}

/**
 * True when a value is a URL dot segment, including percent-encoded forms.
 * Browsers normalize "/address/.", "/address/.." and "/address/%2e%2e" before
 * routing, so these values must never be persisted or imported as addresses.
 */
export function isDotSegmentAddress(value: unknown): boolean {
  if (typeof value !== "string") return false;
  let current = value.trim();
  for (let depth = 0; depth < 3; depth++) {
    if (current === "." || current === "..") return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return current === "." || current === "..";
}

/**
 * Build a safe in-app address path. Returns null when the value would be
 * normalized by the URL parser, letting callers skip the link/request.
 */
export function watchAddressPath(address: string): string | null {
  if (typeof address !== "string") return null;
  const trimmed = address.trim();
  if (!trimmed || isDotSegmentAddress(trimmed)) return null;
  return `/address/${encodeURIComponent(address)}`;
}

function validTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}

function validateText(raw: Record<string, unknown>, field: "label" | "note" | "group", errors: string[]): void {
  const value = raw[field];
  if (value === undefined || value === null) return;
  if (typeof value !== "string") {
    errors.push(`${field} must be a string`);
    return;
  }
  if (value.length > WATCHLIST_LIMITS[field]) {
    errors.push(`${field} must be at most ${WATCHLIST_LIMITS[field]} characters`);
  }
}

/** Strict validation used by imports, exports and metadata edits. */
export function validateWatchEntry(raw: unknown): string[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ["entry must be an object"];
  const r = raw as Record<string, unknown>;
  const errors: string[] = [];
  if (typeof r.address !== "string" || !r.address.trim()) errors.push("address is required");
  else if (!isValidWatchAddress(r.address)) {
      errors.push("address must be non-empty and contain only URL-safe characters (letters, digits, . _ - ~)");
    }
  if (r.network !== undefined && !isWatchNetwork(r.network)) {
    errors.push("network must be mainnet, testnet, testnet4 or signet");
  }
  if (r.added !== undefined && !validTimestamp(r.added)) errors.push("added must be a non-negative timestamp");
  if (r.updated !== undefined && !validTimestamp(r.updated)) errors.push("updated must be a non-negative timestamp");
  validateText(r, "label", errors);
  validateText(r, "note", errors);
  validateText(r, "group", errors);
  return errors;
}

function lenientText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/**
 * Convert stored/exported data to a Watched entry.
 * Strict mode rejects malformed input; lenient mode is for local migration so old items survive.
 */
export function normalizeWatchEntry(raw: unknown, mode: "strict" | "lenient" = "strict"): Watched | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.address !== "string") return null;

  let address: string;
  if (mode === "strict") {
    if (!isValidWatchAddress(r.address)) return null;
    address = r.address.trim();
  } else {
    // Old v1 entries only required a non-empty address; keep them as-is when possible.
    if (!r.address || r.address.length > WATCHLIST_LIMITS.address) return null;
    // Never keep a stored value that browser URL parsing would turn into a
    // dot segment (for example ".." or "%2e%2e").
    if (isDotSegmentAddress(r.address.trim())) return null;
    address = r.address;
  }

  if (mode === "strict" && validateWatchEntry(raw).length > 0) return null;

  const entry: Watched = {
    address,
    added: validTimestamp(r.added) ? r.added : 0,
  };
  if (isWatchNetwork(r.network)) entry.network = r.network;
  if (validTimestamp(r.updated)) entry.updated = r.updated;

  const label = lenientText(r.label, WATCHLIST_LIMITS.label);
  const note = lenientText(r.note, WATCHLIST_LIMITS.note);
  const group = lenientText(r.group, WATCHLIST_LIMITS.group);
  if (label) entry.label = label;
  if (note) entry.note = note;
  if (group) entry.group = group;
  return entry;
}

export function watchKey(entry: Pick<Watched, "address" | "network">): string {
  return `${entry.network ?? ""}\u0000${entry.address}`;
}

function metadataVersion(entry: Watched): number {
  return entry.updated ?? entry.added ?? 0;
}

function mergePair(existing: Watched, incoming: Watched, now?: number): { entry: Watched; changed: boolean } {
  const next: Watched = { ...existing };
  let changed = false;
  const incomingVersion = metadataVersion(incoming);
  const existingVersion = metadataVersion(existing);

  for (const field of ["label", "note", "group"] as const) {
    const value = incoming[field];
    if (value === undefined) continue;
    if (next[field] === undefined) {
      // Filling an empty local field is safe even when the import is older.
      next[field] = value;
      changed = true;
      continue;
    }
    if (value !== existing[field] && incomingVersion > existingVersion) {
      next[field] = value;
      changed = true;
    }
  }
  if (incoming.added > 0 && (next.added <= 0 || incoming.added < next.added)) next.added = incoming.added;
  if (incoming.updated !== undefined && incoming.updated > (next.updated ?? 0)) next.updated = incoming.updated;
  if (changed && now !== undefined) next.updated = Math.max(next.updated ?? 0, now);
  return { entry: next, changed };
}

/**
 * Deduplicate exact network+address rows, then resolve legacy wildcard rows.
 * A legacy row (network undefined) matches every network. It must never remain
 * alongside a network-specific row for the same address, because lookups treat
 * that as an effective duplicate. Wildcard metadata is merged into every
 * matching network row, with newer metadata winning.
 */
export function dedupeWatchlist(entries: Watched[]): Watched[] {
  const byKey = new Map<string, Watched>();
  const order: string[] = [];
  for (const entry of entries) {
    const key = watchKey(entry);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...entry });
      order.push(key);
      continue;
    }
    const merged = mergePair(existing, entry).entry;
    if (existing.added > 0 && entry.added > 0) merged.added = Math.min(existing.added, entry.added);
    else if (merged.added <= 0) merged.added = Math.max(existing.added, entry.added);
    byKey.set(key, merged);
  }

  const groups = new Map<string, { first: number; entries: Watched[] }>();
  order.forEach((key, index) => {
    const entry = byKey.get(key) as Watched;
    const group = groups.get(entry.address) ?? { first: index, entries: [] };
    group.entries.push(entry);
    groups.set(entry.address, group);
  });

  const result: Watched[] = [];
  for (const group of [...groups.values()].sort((a, b) => a.first - b.first)) {
    const wildcard = group.entries.filter((entry) => entry.network === undefined);
    const specific = group.entries.filter((entry) => entry.network !== undefined);
    if (wildcard.length === 0 || specific.length === 0) {
      result.push(...group.entries);
      continue;
    }
    const mergedSpecific = specific.map((entry) => ({ ...entry }));
    for (const legacy of wildcard) {
      for (let i = 0; i < mergedSpecific.length; i++) {
        const merged = mergePair(mergedSpecific[i], legacy).entry;
        if (mergedSpecific[i].added > 0 && legacy.added > 0) {
          merged.added = Math.min(mergedSpecific[i].added, legacy.added);
        } else if (merged.added <= 0) {
          merged.added = Math.max(mergedSpecific[i].added, legacy.added);
        }
        mergedSpecific[i] = merged;
      }
    }
    result.push(...mergedSpecific);
  }
  return result;
}

export interface WatchlistMergeSummary {
  entries: Watched[];
  added: number;
  updated: number;
  unchanged: number;
}

/** Union merge. Existing entries keep their order; new addresses are appended in incoming order. */
export function mergeWatchlists(
  current: Watched[],
  incoming: Watched[],
  now = Date.now(),
): WatchlistMergeSummary {
  const entries = dedupeWatchlist(current);
  const byKey = new Map(entries.map((entry, index) => [watchKey(entry), index]));
  let added = 0;
  let updated = 0;
  let unchanged = 0;

  const indexOfAddress = (address: string): number[] => {
    const indexes: number[] = [];
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].address === address) indexes.push(i);
    }
    return indexes;
  };

  for (const raw of dedupeWatchlist(incoming)) {
    const key = watchKey(raw);
    let index = byKey.get(key);

    if (raw.network === undefined) {
      // A legacy wildcard must not create a second effective row next to a
      // network-specific entry. Merge it into every matching row instead.
      const matches = indexOfAddress(raw.address);
      if (matches.length === 0) {
        byKey.set(key, entries.length);
        entries.push({ ...raw });
        added++;
        continue;
      }
      let changedAny = false;
      for (const match of matches) {
        const result = mergePair(entries[match], raw, now);
        entries[match] = result.entry;
        if (result.changed) changedAny = true;
      }
      if (changedAny) updated++;
      else unchanged++;
      continue;
    }

    if (index === undefined) {
      // Convert a legacy wildcard into this concrete network rather than
      // keeping both (effective duplicates).
      const legacyIndex = entries.findIndex(
        (entry) => entry.address === raw.address && entry.network === undefined,
      );
      if (legacyIndex >= 0) {
        const legacyKey = watchKey(entries[legacyIndex]);
        const converted = { ...entries[legacyIndex], network: raw.network };
        entries[legacyIndex] = converted;
        byKey.delete(legacyKey);
        byKey.set(key, legacyIndex);
        index = legacyIndex;
      }
    }

    if (index === undefined) {
      byKey.set(key, entries.length);
      entries.push({ ...raw });
      added++;
      continue;
    }
    const result = mergePair(entries[index], raw, now);
    entries[index] = result.entry;
    if (result.changed) updated++;
    else unchanged++;
  }
  return { entries: dedupeWatchlist(entries), added, updated, unchanged };
}

interface StoredEnvelope {
  version: number;
  entries: unknown;
}

function readJson(storage: WatchlistStorage, key: string): { present: boolean; parsed: unknown; ok: boolean } {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return { present: false, parsed: null, ok: false };
    return { present: true, parsed: JSON.parse(raw) as unknown, ok: true };
  } catch {
    return { present: true, parsed: null, ok: false };
  }
}

export function normalizeStoredWatchlist(
  value: unknown,
  limit: number = WATCHLIST_LIMITS.entries,
): Watched[] {
  if (!Array.isArray(value)) return [];
  const entries: Watched[] = [];
  for (const raw of value) {
    const entry = normalizeWatchEntry(raw, "lenient");
    if (entry) entries.push(entry);
  }
  return dedupeWatchlist(entries).slice(0, Math.max(0, Math.floor(limit)));
}

function readV2(storage: WatchlistStorage): { status: "missing" | "ok" | "malformed"; entries: Watched[] } {
  const stored = readJson(storage, WATCHLIST_V2_KEY);
  if (!stored.present) return { status: "missing", entries: [] };
  if (!stored.ok) return { status: "malformed", entries: [] };

  let rawEntries: unknown;
  if (Array.isArray(stored.parsed)) {
    rawEntries = stored.parsed;
  } else if (stored.parsed && typeof stored.parsed === "object") {
    const envelope = stored.parsed as Partial<StoredEnvelope>;
    if (envelope.version !== undefined && envelope.version !== WATCHLIST_VERSION) {
      return { status: "malformed", entries: [] };
    }
    rawEntries = envelope.entries;
  } else {
    return { status: "malformed", entries: [] };
  }
  if (!Array.isArray(rawEntries)) return { status: "malformed", entries: [] };
  const entries = normalizeStoredWatchlist(rawEntries);
  // A non-empty v2 blob with no readable entries is treated as damaged, not as an empty list.
  if (rawEntries.length > 0 && entries.length === 0) return { status: "malformed", entries: [] };
  return { status: "ok", entries };
}

function readV1(storage: WatchlistStorage): { present: boolean; entries: Watched[] } {
  const stored = readJson(storage, WATCHLIST_V1_KEY);
  if (!stored.present) return { present: false, entries: [] };
  if (!stored.ok || !Array.isArray(stored.parsed)) return { present: true, entries: [] };
  return { present: true, entries: normalizeStoredWatchlist(stored.parsed) };
}

function writeV2(storage: WatchlistStorage, list: Watched[]): void {
  try {
    const envelope: StoredEnvelope = { version: WATCHLIST_VERSION, entries: list };
    storage.setItem(WATCHLIST_V2_KEY, JSON.stringify(envelope));
  } catch {
    // Migration writes are best-effort; explicit saves use writeV2Checked.
  }
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

function writeV2Checked(storage: WatchlistStorage, list: Watched[]): void {
  const envelope: StoredEnvelope = { version: WATCHLIST_VERSION, entries: list };
  try {
    storage.setItem(WATCHLIST_V2_KEY, JSON.stringify(envelope));
  } catch (error) {
    if (isQuotaError(error)) {
      throw new WatchlistStorageError(
        "quota-exceeded",
        "Browser storage is full. The watchlist was not saved. Remove old entries or export a backup first.",
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new WatchlistStorageError("write-failed", `Could not persist the watchlist: ${detail}`);
  }
}

/** Read v2, or migrate v1 in place while keeping the v1 key untouched. */
export function readWatchlist(storage: WatchlistStorage): Watched[] {
  const v2 = readV2(storage);
  if (v2.status === "ok") return v2.entries;
  if (v2.status === "missing") {
    const legacy = readV1(storage);
    if (!legacy.present) return [];
    // Keep the v1 key untouched: migration is additive and reversible.
    writeV2(storage, legacy.entries);
    return legacy.entries;
  }
  // Damaged v2 storage must not erase the last good copy.
  const legacy = readV1(storage);
  if (legacy.present) return legacy.entries;
  return [];
}

export const getWatchlistFromStorage = readWatchlist;

/**
 * Persist a complete watchlist. Throws when the combined list exceeds the
 * supported bound or when the browser cannot store it; callers must not report
 * success unless this returns.
 */
export function saveWatchlistToStorage(storage: WatchlistStorage, entries: Watched[]): Watched[] {
  const normalized = normalizeStoredWatchlist(entries, Number.MAX_SAFE_INTEGER);
  if (normalized.length > WATCHLIST_LIMITS.entries) {
    throw new WatchlistValidationError(
      `The watchlist has ${normalized.length} entries; the limit is ${WATCHLIST_LIMITS.entries}. Remove entries before saving.`,
    );
  }
  writeV2Checked(storage, normalized);
  return normalized;
}

/**
 * Checked batch add used by watch-only imports. It never exceeds the combined
 * entry limit and reports how many addresses were actually persisted.
 */
export function addWatchAddressesToStorage(
  storage: WatchlistStorage,
  addresses: readonly string[],
  network?: WatchNetwork,
  now = Date.now(),
): WatchlistAddResult {
  const net = network ?? currentWatchNetwork(storage);
  const list = readWatchlist(storage);
  let invalid = 0;
  let alreadyWatched = 0;
  let truncated = 0;
  const seen = new Set<string>();
  const additions: Watched[] = [];

  for (const raw of addresses) {
    const address = typeof raw === "string" ? raw.trim() : "";
    if (!isValidWatchAddress(address)) {
      invalid++;
      continue;
    }
    if (seen.has(address)) continue;
    seen.add(address);
    const exists = list.some(
      (entry) => entry.address === address && (entry.network === undefined || entry.network === net),
    );
    if (exists) {
      alreadyWatched++;
      continue;
    }
    additions.push({ address, added: now, network: net });
  }

  const capacity = Math.max(0, WATCHLIST_LIMITS.entries - list.length);
  const kept = additions.slice(0, capacity);
  truncated = additions.length - kept.length;
  const entries = [...kept, ...list];
  if (kept.length > 0) saveWatchlistToStorage(storage, entries);
  return {
    entries: kept.length > 0 ? entries : list,
    added: kept.length,
    alreadyWatched,
    invalid,
    truncated,
  };
}

export function currentWatchNetwork(storage: WatchlistStorage): WatchNetwork {
  try {
    const value = storage.getItem("pqsb.network");
    return isWatchNetwork(value) ? value : "mainnet";
  } catch {
    return "mainnet";
  }
}

function strictAddress(value: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isValidWatchAddress(trimmed) ? trimmed : null;
}

export function isWatchedInStorage(
  storage: WatchlistStorage,
  address: string,
  network?: WatchNetwork,
): boolean {
  const net = network ?? currentWatchNetwork(storage);
  return readWatchlist(storage).some(
    (entry) => entry.address === address && (entry.network === undefined || entry.network === net),
  );
}

export function getWatchFromStorage(
  storage: WatchlistStorage,
  address: string,
  network?: WatchNetwork,
): Watched | undefined {
  const net = network ?? currentWatchNetwork(storage);
  const list = readWatchlist(storage);
  return (
    list.find((entry) => entry.address === address && entry.network === net) ??
    list.find((entry) => entry.address === address && entry.network === undefined)
  );
}

export function toggleWatchInStorage(
  storage: WatchlistStorage,
  address: string,
  network?: WatchNetwork,
  now = Date.now(),
): boolean {
  const addr = strictAddress(address);
  if (!addr) return false;
  const net = network ?? currentWatchNetwork(storage);
  const list = readWatchlist(storage);
  const matches = (entry: Watched) =>
    entry.address === addr && (entry.network === undefined || entry.network === net);
  const exists = list.some(matches);
  if (exists) saveWatchlistToStorage(storage, list.filter((entry) => !matches(entry)));
  else saveWatchlistToStorage(storage, [{ address: addr, added: now, network: net }, ...list]);
  return !exists;
}

export function removeWatchFromStorage(storage: WatchlistStorage, address: string): void {
  saveWatchlistToStorage(
    storage,
    readWatchlist(storage).filter((entry) => entry.address !== address),
  );
}

/** Remove one network-specific row. Passing undefined removes only legacy rows. */
export function removeWatchEntryFromStorage(
  storage: WatchlistStorage,
  address: string,
  network: WatchNetwork | undefined,
): void {
  saveWatchlistToStorage(
    storage,
    readWatchlist(storage).filter((entry) => !(entry.address === address && entry.network === network)),
  );
}

function cleanPatch(patch: WatchMetadataPatch): WatchMetadataPatch {
  const clean: WatchMetadataPatch = {};
  for (const field of ["label", "note", "group"] as const) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === undefined || value === null) {
      clean[field] = null;
      continue;
    }
    if (typeof value !== "string") throw new WatchlistValidationError(`${field} must be a string`);
    if (value.length > WATCHLIST_LIMITS[field]) {
      throw new WatchlistValidationError(`${field} must be at most ${WATCHLIST_LIMITS[field]} characters`);
    }
    clean[field] = value.trim() ? value.trim() : null;
  }
  if (patch.network !== undefined) {
    if (!isWatchNetwork(patch.network)) throw new WatchlistValidationError("invalid network");
    clean.network = patch.network;
  }
  return clean;
}

function applyPatch(entry: Watched, patch: WatchMetadataPatch, now: number): { entry: Watched; changed: boolean } {
  const next: Watched = { ...entry };
  let changed = false;
  for (const field of ["label", "note", "group"] as const) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null || value === undefined) {
      if (next[field] !== undefined) {
        delete next[field];
        changed = true;
      }
    } else if (next[field] !== value) {
      next[field] = value;
      changed = true;
    }
  }
  if (patch.network !== undefined && next.network !== patch.network) {
    next.network = patch.network;
    changed = true;
  }
  if (changed) next.updated = now;
  return { entry: next, changed };
}

/** Update all rows for an address, or one network when supplied. */
export function updateWatchInStorage(
  storage: WatchlistStorage,
  address: string,
  patch: WatchMetadataPatch,
  network?: WatchNetwork,
  now = Date.now(),
): boolean {
  const clean = cleanPatch(patch);
  const list = readWatchlist(storage);
  let changed = false;
  const next = list.map((entry) => {
    const matches = entry.address === address && (network === undefined || entry.network === network);
    if (!matches) return entry;
    const result = applyPatch(entry, clean, now);
    if (result.changed) changed = true;
    return result.entry;
  });
  if (changed) saveWatchlistToStorage(storage, next);
  return changed;
}

/** Update exactly one row (network undefined means a legacy row). */
export function updateWatchEntryInStorage(
  storage: WatchlistStorage,
  address: string,
  network: WatchNetwork | undefined,
  patch: WatchMetadataPatch,
  now = Date.now(),
): boolean {
  const clean = cleanPatch(patch);
  const list = readWatchlist(storage);
  let changed = false;
  const next = list.map((entry) => {
    if (entry.address !== address || entry.network !== network) return entry;
    const result = applyPatch(entry, clean, now);
    if (result.changed) changed = true;
    return result.entry;
  });
  if (changed) saveWatchlistToStorage(storage, next);
  return changed;
}