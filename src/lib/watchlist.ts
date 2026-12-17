import { useEffect, useState } from "react";
import {
  addWatchAddressesToStorage,
  getWatchFromStorage,
  isWatchedInStorage,
  readWatchlist,
  removeWatchEntryFromStorage,
  removeWatchFromStorage,
  saveWatchlistToStorage,
  toggleWatchInStorage,
  updateWatchEntryInStorage,
  updateWatchInStorage,
  WatchlistStorageError,
  type Watched,
  type WatchlistStorage,
  type WatchMetadataPatch,
  type WatchNetwork,
  type WatchlistAddResult,
} from "./watchlistCore";

export * from "./watchlistCore";

const EVENT = "pqsb:watchlist";

interface BrowserWindow {
  localStorage?: WatchlistStorage;
  dispatchEvent(event: unknown): boolean;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

function browserWindow(): BrowserWindow | null {
  try {
    return (globalThis as { window?: BrowserWindow }).window ?? null;
  } catch {
    return null;
  }
}

function browserStorage(): WatchlistStorage | null {
  try {
    const g = globalThis as { localStorage?: WatchlistStorage; window?: BrowserWindow };
    return g.localStorage ?? g.window?.localStorage ?? null;
  } catch {
    return null;
  }
}

function notify(): void {
  const win = browserWindow();
  if (!win) return;
  try {
    const EventCtor = (globalThis as { Event?: new (type: string) => unknown }).Event;
    if (EventCtor) win.dispatchEvent(new EventCtor(EVENT));
  } catch {
    // non-browser/test environment: no listeners to notify
  }
}

export function getWatchlist(): Watched[] {
  const storage = browserStorage();
  return storage ? readWatchlist(storage) : [];
}

export function saveWatchlist(entries: Watched[]): Watched[] {
  const storage = browserStorage();
  if (!storage) {
    throw new WatchlistStorageError(
      "unavailable",
      "Browser storage is unavailable. The watchlist cannot be saved in this context.",
    );
  }
  const saved = saveWatchlistToStorage(storage, entries);
  notify();
  return saved;
}

/** Add addresses to the watchlist for an explicit network, reporting real persistence. */
export function addWatchAddresses(addresses: readonly string[], network?: WatchNetwork): WatchlistAddResult {
  const storage = browserStorage();
  if (!storage) {
    throw new WatchlistStorageError(
      "unavailable",
      "Browser storage is unavailable. The watchlist cannot be saved in this context.",
    );
  }
  const result = addWatchAddressesToStorage(storage, addresses, network);
  if (result.added > 0) notify();
  return result;
}

function requireStorage(): WatchlistStorage {
  const storage = browserStorage();
  if (!storage) {
    throw new WatchlistStorageError(
      "unavailable",
      "Browser storage is unavailable. The change cannot be saved in this context.",
    );
  }
  return storage;
}

export function isWatched(address: string, network?: WatchNetwork): boolean {
  const storage = browserStorage();
  return storage ? isWatchedInStorage(storage, address, network) : false;
}

export function getWatch(address: string, network?: WatchNetwork): Watched | undefined {
  const storage = browserStorage();
  return storage ? getWatchFromStorage(storage, address, network) : undefined;
}

export function toggleWatch(address: string, network?: WatchNetwork): boolean {
  const added = toggleWatchInStorage(requireStorage(), address, network);
  notify();
  return added;
}

export function removeWatch(address: string): void {
  removeWatchFromStorage(requireStorage(), address);
  notify();
}

/** Remove one network-specific row. Passing undefined removes only legacy rows. */
export function removeWatchEntry(address: string, network: WatchNetwork | undefined): void {
  removeWatchEntryFromStorage(requireStorage(), address, network);
  notify();
}

/** Update all rows for an address, or one network when supplied. */
export function updateWatch(address: string, patch: WatchMetadataPatch, network?: WatchNetwork): boolean {
  const changed = updateWatchInStorage(requireStorage(), address, patch, network);
  if (changed) notify();
  return changed;
}

/** Update exactly one row (network undefined means a legacy row). */
export function updateWatchEntry(
  address: string,
  network: WatchNetwork | undefined,
  patch: WatchMetadataPatch,
): boolean {
  const changed = updateWatchEntryInStorage(requireStorage(), address, network, patch);
  if (changed) notify();
  return changed;
}

export function useWatchlist(): Watched[] {
  const [list, setList] = useState<Watched[]>(getWatchlist);
  useEffect(() => {
    const win = browserWindow();
    if (!win) return;
    const on = () => setList(getWatchlist());
    win.addEventListener(EVENT, on);
    win.addEventListener("storage", on);
    return () => {
      win.removeEventListener(EVENT, on);
      win.removeEventListener("storage", on);
    };
  }, []);
  return list;
}