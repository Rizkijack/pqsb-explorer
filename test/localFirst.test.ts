import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tx, Utxo } from "../src/lib/types";
import {
  WATCHLIST_LIMITS,
  WATCHLIST_V1_KEY,
  WATCHLIST_V2_KEY,
  WatchlistStorageError,
  WatchlistValidationError,
  addWatchAddressesToStorage,
  dedupeWatchlist,
  isDotSegmentAddress,
  isValidWatchAddress,
  mergeWatchlists,
  normalizeWatchEntry,
  readWatchlist,
  saveWatchlistToStorage,
  toggleWatchInStorage,
  validateWatchEntry,
  watchAddressPath,
  type Watched,
  type WatchlistStorage,
} from "../src/lib/watchlistCore";
import {
  CSV_MAX_TX_PAGES,
  CSV_MAX_UTXOS,
  WATCHLIST_JSON_MAX_BYTES,
  buildWatchlistExport,
  decodeWatchlistFragment,
  encodeWatchlistFragment,
  exportAddressCsv,
  importWatchlistJson,
  serializeWatchlist,
  type CsvFetcher,
} from "../src/lib/watchlistExport";
import { apiWithNetwork } from "../src/lib/api";
import { withExplicitNetwork, withNetwork } from "../src/lib/network";
// @ts-expect-error -- worker test tsconfig has no JSX; the runtime module is still valid.
import { safeDecodeURIComponent, segments } from "../src/lib/router";
import {
  WATCH_GAP_LIMIT,
  createWatchDeriver,
  createWatchDescriptor,
  refreshWatchDescriptor,
  saveWatchDescriptors,
  validateWatchDescriptor,
  watchAddressApiPath,
  type WatchAddressRecord,
  type WatchDescriptor,
} from "../src/lib/watchWallet";

const A = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const B = "1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA";
const C = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";
const D = "bc1q5d2exampleaddressforsecondtab0000000000000000";
const ZPUB =
  "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const YPUB =
  "ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP";
const YPUB_RECEIVE_0 = "37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf";

class MemoryStorage implements WatchlistStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function makeTx(txid: string): Tx {
  return {
    txid,
    version: 2,
    locktime: 0,
    vin: [],
    vout: [],
    size: 100,
    weight: 400,
    fee: 0,
    status: { confirmed: false },
  };
}

function makeUtxo(txid: string): Utxo {
  return { txid, vout: 0, value: 1000, status: { confirmed: false } };
}

function statsFor(address: string, confirmed: number) {
  return {
    address,
    chain_stats: {
      funded_txo_count: 1,
      funded_txo_sum: confirmed,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 1,
    },
    mempool_stats: {
      funded_txo_count: 0,
      funded_txo_sum: 0,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 0,
    },
  };
}

function addressRecord(chain: 0 | 1, index: number, used = false): WatchAddressRecord {
  return {
    chain,
    index,
    address: createWatchDeriver(ZPUB).derive(chain, index),
    used,
    confirmed: 0,
    pending: 0,
    confirmedTxCount: used ? 1 : 0,
    pendingTxCount: 0,
  };
}

function descriptor(): WatchDescriptor {
  return createWatchDescriptor(ZPUB, "test", undefined, 1_700_000_000_000);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("watchlist combined limits and persistence honesty", () => {
  it("rejects a 1,000 + 1,000 import before reporting or saving entries", () => {
    const current: Watched[] = Array.from({ length: 1000 }, (_, i) => ({
      address: `bc1qexisting${i}`,
      added: i + 1,
      network: "mainnet",
    }));
    const incoming = Array.from({ length: 1000 }, (_, i) => ({
      address: `bc1qincoming${i}`,
      added: i + 1,
      network: "mainnet",
    }));
    const json = JSON.stringify({ format: "pqsb-watchlist", version: 2, entries: incoming });

    expect(() => importWatchlistJson(json, current, 5)).toThrow(/limit|Nothing was saved/i);

    const storage = new MemoryStorage();
    expect(() => saveWatchlistToStorage(storage, [...current, { address: A, added: 1 }])).toThrow(
      WatchlistValidationError,
    );
    expect(readWatchlist(storage)).toEqual([]);
  });

  it("reports truncation for checked batch additions instead of dropping rows silently", () => {
    const storage = new MemoryStorage();
    const current: Watched[] = Array.from({ length: 999 }, (_, i) => ({
      address: `bc1qexisting${i}`,
      added: i + 1,
      network: "mainnet",
    }));
    saveWatchlistToStorage(storage, current);

    const result = addWatchAddressesToStorage(
      storage,
      ["bc1qnew0", "bc1qnew1", "bc1qnew0"],
      "mainnet",
      123,
    );
    expect(result.added).toBe(1);
    expect(result.truncated).toBe(1);
    expect(readWatchlist(storage)).toHaveLength(WATCHLIST_LIMITS.entries);

    const full = addWatchAddressesToStorage(storage, ["bc1qother"], "mainnet", 124);
    expect(full.added).toBe(0);
    expect(full.truncated).toBe(1);
    expect(readWatchlist(storage)).toHaveLength(WATCHLIST_LIMITS.entries);
  });

  it("returns false when descriptor persistence hits quota", () => {
    const failing = {
      getItem: () => null,
      setItem: () => {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      },
      removeItem: () => undefined,
    };
    expect(saveWatchDescriptors([descriptor()], failing)).toBe(false);
  });
    it("throws typed errors on quota failures, including toggle", () => {
    const failing: WatchlistStorage = {
      getItem: () => null,
      setItem: () => {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      },
    };

    let saveError: unknown;
    try {
      saveWatchlistToStorage(failing, [{ address: A, added: 1 }]);
    } catch (error) {
      saveError = error;
    }
    expect(saveError).toBeInstanceOf(WatchlistStorageError);
    expect((saveError as WatchlistStorageError).code).toBe("quota-exceeded");
    expect(() => toggleWatchInStorage(failing, A)).toThrow(/full|quota/i);
  });
});

describe("watchlist merge semantics", () => {
  it("does not let older imports overwrite newer local metadata or timestamps", () => {
    const current: Watched[] = [{ address: A, added: 10, updated: 100, label: "local", note: "keep" }];
    const older = mergeWatchlists(
      current,
      [{ address: A, added: 20, updated: 50, label: "older" }],
      200,
    );
    expect(older.entries[0]).toMatchObject({ label: "local", note: "keep", updated: 100 });
    expect(older.updated).toBe(0);
    expect(older.unchanged).toBe(1);

    const newer = mergeWatchlists(
      current,
      [{ address: A, added: 30, updated: 150, label: "newer" }],
      200,
    );
    expect(newer.entries[0]).toMatchObject({ label: "newer", updated: 200 });
    expect(newer.updated).toBe(1);
  });

  it("collapses legacy wildcards with network rows instead of effective duplicates", () => {
    const legacy: Watched = { address: A, added: 1, label: "legacy" };
    const mainnet: Watched = { address: A, added: 2, network: "mainnet", label: "main" };

    const deduped = dedupeWatchlist([legacy, mainnet]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].network).toBe("mainnet");

    const first = mergeWatchlists([legacy], [mainnet], 10);
    expect(first.entries).toHaveLength(1);
    expect(first.entries[0].network).toBe("mainnet");

    const second = mergeWatchlists([mainnet], [legacy], 10);
    expect(second.entries).toHaveLength(1);
    expect(second.entries[0].network).toBe("mainnet");

    const both = mergeWatchlists(
      [
        { address: A, added: 1, network: "mainnet" },
        { address: A, added: 2, network: "testnet" },
      ],
      [legacy],
      10,
    );
    expect(both.entries).toHaveLength(2);
    expect(both.entries.every((entry) => entry.network !== undefined)).toBe(true);
  });

  it("rejects reserved URL characters for newly toggled addresses", () => {
    for (const bad of ["a/b", "a?b", "a#b", "a%20b", "a b", "%", "?", "#", "a\\b", ""]) {
      expect(isValidWatchAddress(bad)).toBe(false);
    }
    expect(isValidWatchAddress(A)).toBe(true);

    const storage = new MemoryStorage();
    expect(toggleWatchInStorage(storage, "a/b")).toBe(false);
    expect(readWatchlist(storage)).toEqual([]);
  });
});

describe("watchlist dot-segment URL safety", () => {
  it("rejects exact and percent-decoded dot segments in strict and lenient paths", () => {
    for (const bad of [".", "..", " . ", " .. ", "%2e", "%2e%2e", "%2E%2E", ".%2e", "%2e.", "%252e%252e"]) {
      expect(isValidWatchAddress(bad)).toBe(false);
      expect(isDotSegmentAddress(bad)).toBe(true);
      expect(validateWatchEntry({ address: bad, added: 1 }).length).toBeGreaterThan(0);
      expect(normalizeWatchEntry({ address: bad, added: 1 }, "strict")).toBeNull();
      expect(normalizeWatchEntry({ address: bad, added: 1 }, "lenient")).toBeNull();
    }
    expect(isValidWatchAddress(A)).toBe(true);
    expect(isDotSegmentAddress(A)).toBe(false);
    expect(normalizeWatchEntry({ address: A, added: 1 }, "lenient")).toMatchObject({ address: A });
  });

  it("filters dot segments from stored migration data and checked additions", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      WATCHLIST_V2_KEY,
      JSON.stringify({ version: 2, entries: [{ address: "..", added: 1 }, { address: A, added: 2 }] }),
    );
    expect(readWatchlist(storage)).toEqual([expect.objectContaining({ address: A })]);

    const legacy = new MemoryStorage();
    legacy.setItem(
      WATCHLIST_V1_KEY,
      JSON.stringify([{ address: "." }, { address: "%2e%2e" }, { address: B, added: 1 }]),
    );
    expect(readWatchlist(legacy)).toEqual([expect.objectContaining({ address: B })]);

    const added = addWatchAddressesToStorage(storage, [".", "..", "%2e%2e", C], "testnet", 10);
    expect(added.invalid).toBe(3);
    expect(added.added).toBe(1);
    expect(readWatchlist(storage).some((entry) => entry.address === C)).toBe(true);

    const imported = importWatchlistJson(
      JSON.stringify({
        format: "pqsb-watchlist",
        version: 2,
        entries: [{ address: "..", added: 1 }, { address: B, added: 2 }],
      }),
      [],
      1,
    );
    expect(imported.entries.map((entry) => entry.address)).toEqual([B]);
    expect(imported.summary.skipped).toBe(1);
  });

  it("never constructs watchlist or balance URLs that normalize to dot paths or API roots", () => {
    const base = "https://explorer.test";
    for (const bad of [".", "..", " . ", "%2e%2e", "%2E.", "%252e%252e"]) {
      expect(watchAddressPath(bad)).toBeNull();
    }

    const path = watchAddressPath(A);
    expect(path).toBe(`/address/${A}`);
    expect(new URL(path as string, base).pathname).toBe(`/address/${A}`);
    const balance = new URL(`/api${path}`, base).pathname;
    expect(balance).toBe(`/api/address/${A}`);
    expect(balance).not.toBe("/api/");
    expect(balance).not.toBe("/api/address/");
  });
});

describe("shared watchlist confirmation", () => {
  it("re-decodes the raw fragment against current storage so removals are not resurrected", () => {
    const storage = new MemoryStorage();
    saveWatchlistToStorage(storage, [
      { address: A, added: 1, network: "mainnet" },
      { address: B, added: 2, network: "mainnet" },
    ]);
    const raw = encodeWatchlistFragment(
      [
        { address: B, added: 2, network: "mainnet" },
        { address: C, added: 3, network: "testnet" },
      ],
      10,
    );

    // Opening the share link captures a preview against the then-current list.
    const preview = decodeWatchlistFragment(raw, readWatchlist(storage), 20);
    expect(preview.entries.map((entry) => entry.address)).toEqual(expect.arrayContaining([A, B, C]));

    // The user removes A after opening the link. Saving the stale preview would
    // bring A back; re-decoding the raw fragment against current storage must not.
    saveWatchlistToStorage(
      storage,
      readWatchlist(storage).filter((entry) => entry.address !== A),
    );
    const confirmed = decodeWatchlistFragment(raw, readWatchlist(storage), 30);
    saveWatchlistToStorage(storage, confirmed.entries);
    const finalAddresses = readWatchlist(storage).map((entry) => entry.address);
    expect(finalAddresses).not.toContain(A);
    expect(finalAddresses).toEqual(expect.arrayContaining([B, C]));

    // A second tab adding D between opening and confirming is also preserved.
    saveWatchlistToStorage(storage, [
      ...readWatchlist(storage),
      { address: D, added: 4, network: "mainnet" },
    ]);
    const afterOtherTab = decodeWatchlistFragment(raw, readWatchlist(storage), 40);
    saveWatchlistToStorage(storage, afterOtherTab.entries);
    const withOtherTab = readWatchlist(storage).map((entry) => entry.address);
    expect(withOtherTab).toEqual(expect.arrayContaining([B, C, D]));
    expect(withOtherTab).not.toContain(A);
  });
});

describe("export self-compatibility", () => {
  it("throws on exports above the byte limit before a download can start", () => {
    const entries: Watched[] = Array.from({ length: 1000 }, (_, i) => ({
      address: `bc1qnote${i}`,
      added: 1,
      network: "mainnet",
      note: '"'.repeat(WATCHLIST_LIMITS.note),
    }));
    expect(() => serializeWatchlist(entries, 1)).toThrow(/kB|limit|Shorten/i);
    expect(() => buildWatchlistExport(entries, 1)).toThrow(/kB|limit|Shorten/i);
  });

  it("rejects more than the supported entry count in an export", () => {
    const entries: Watched[] = Array.from({ length: WATCHLIST_LIMITS.entries + 1 }, (_, i) => ({
      address: `bc1qmany${i}`,
      added: 1,
    }));
    expect(() => serializeWatchlist(entries, 1)).toThrow(/limit/i);
  });

  it("uses UTF-8 byte length (escaped characters count)", () => {
    const entries: Watched[] = [{ address: A, added: 1, note: "😀".repeat(10) }];
    const json = serializeWatchlist(entries, 1);
    expect(new TextEncoder().encode(json).length).toBeGreaterThan(json.length);
    expect(new TextEncoder().encode(json).length).toBeLessThanOrEqual(WATCHLIST_JSON_MAX_BYTES);
  });
});

describe("CSV bounds and termination", () => {
  it("clamps caller bounds to exported hard maxima", async () => {
    let calls = 0;
    const fetcher: CsvFetcher = async <T,>(): Promise<T> => {
      calls++;
      return [makeTx(`tx${calls}`)] as T;
    };
    const result = await exportAddressCsv({
      address: "x",
      kind: "transactions",
      maxPages: Number.MAX_SAFE_INTEGER,
      maxTransactions: Number.MAX_SAFE_INTEGER,
      fetcher,
    });
    expect(result.pages).toBe(CSV_MAX_TX_PAGES);
    expect(calls).toBe(CSV_MAX_TX_PAGES);
    expect(result.truncated).toBe(true);

    const utxos = await exportAddressCsv({
      address: "x",
      kind: "utxos",
      maxUtxos: Number.MAX_SAFE_INTEGER,
      fetcher: async <T,>(): Promise<T> =>
        Array.from({ length: CSV_MAX_UTXOS + 5 }, (_, i) => makeUtxo(`u${i}`)) as T,
    });
    expect(utxos.rowCount).toBe(CSV_MAX_UTXOS);
    expect(utxos.truncated).toBe(true);
  });

  it("marks duplicate/no-progress pages as truncated", async () => {
    const result = await exportAddressCsv({
      address: "x",
      kind: "transactions",
      fetcher: async <T,>(): Promise<T> => [makeTx("duplicate")] as T,
    });
    expect(result.pages).toBe(2);
    expect(result.rowCount).toBe(1);
    expect(result.truncated).toBe(true);
  });
});

describe("watch-only derivation, validation and refresh", () => {
  it("validates script overrides against the key version", () => {
    const deriver = createWatchDeriver(YPUB);
    expect(deriver.derive(0, 0)).toBe(YPUB_RECEIVE_0);
    expect(() => deriver.derive(0, 0, "p2pkh")).toThrow(/ypub/);
    expect(() => deriver.derive(0, 0, "p2wpkh")).toThrow(/ypub/);
  });

  it("requires contiguous indices and consistent gap/complete state", () => {
    const sparse = descriptor();
    sparse.scan.receive = { nextIndex: 3, unusedGap: 2, complete: false, limitReached: false };
    sparse.addresses = [addressRecord(0, 0), addressRecord(0, 2)];
    expect(validateWatchDescriptor(sparse)).toBeNull();

    const completeZero = descriptor();
    completeZero.scan.receive = { nextIndex: 1, unusedGap: 0, complete: true, limitReached: false };
    completeZero.addresses = [addressRecord(0, 0, true)];
    expect(validateWatchDescriptor(completeZero)).toBeNull();

    const fractional = descriptor();
    fractional.scan.receive = {
      nextIndex: 1,
      unusedGap: 0.5,
      complete: false,
      limitReached: false,
    };
    fractional.addresses = [addressRecord(0, 0)];
    expect(validateWatchDescriptor(fractional)).toBeNull();
  });

  it("refreshes balances into a temporary descriptor and preserves old data on failure", async () => {
    const current = descriptor();
    current.scan.receive = { nextIndex: 2, unusedGap: 1, complete: false, limitReached: false };
    current.addresses = [addressRecord(0, 0, true), addressRecord(0, 1)];
    const original = JSON.parse(JSON.stringify(current)) as WatchDescriptor;

    const failed = await refreshWatchDescriptor(current, {
      retries: 0,
      fetcher: async () => {
        throw new Error("upstream down");
      },
    });
    expect(failed.status).toBe("error");
    expect(failed.descriptor).toEqual(original);

    const refreshed = await refreshWatchDescriptor(current, {
      retries: 0,
      fetcher: async (address) => statsFor(address, 1234),
    });
    expect(refreshed.status).toBe("complete");
    expect(refreshed.descriptor.addresses).toHaveLength(2);
    expect(refreshed.descriptor.addresses.every((entry) => entry.confirmed === 1234)).toBe(true);
    expect(refreshed.descriptor.scan.receive.nextIndex).toBe(2);
    expect(validateWatchDescriptor(refreshed.descriptor)).not.toBeNull();
  });

  it("queries an explicit descriptor network exactly once", async () => {
    const path = watchAddressApiPath("tb1qexample", "testnet");
    expect(withExplicitNetwork(path, "testnet")).toBe("/address/tb1qexample?network=testnet");
    expect(withExplicitNetwork("/address/x", "mainnet")).toBe("/address/x?network=mainnet");
    expect(withExplicitNetwork("/address/x?network=mainnet&foo=1", "testnet")).toBe(
      "/address/x?foo=1&network=testnet",
    );

    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "pqsb.network" ? "testnet" : null),
    });
    const explicit = watchAddressApiPath("bc1qexample", "mainnet");
    expect(withNetwork(explicit)).toBe(explicit);
    expect(withNetwork(explicit).match(/network=/g)).toHaveLength(1);

    let requested = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        requested = String(url);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    await apiWithNetwork(explicit, "mainnet");
    expect(requested).toBe("/api/address/bc1qexample?network=mainnet");
    expect(requested.match(/network=/g)).toHaveLength(1);
  });
});
describe("router malformed escape handling", () => {
  it("decodes encoded reserved characters in a path segment", () => {
    expect(segments("/address/a%2Fb%3Fc%23d%25")).toEqual(["address", "a/b?c#d%"]);
  });

  it("fails safely on malformed percent escapes", () => {
    expect(() => segments("/address/%E0%A4%A")).not.toThrow();
    expect(segments("/address/%E0%A4%A")[1]).toBe("%E0%A4%A");
    expect(safeDecodeURIComponent("%")).toBe("%");
  });

  it("drops decoded dot segments so address and API routes cannot normalize away", () => {
    expect(segments("/address/.")).toEqual(["address"]);
    expect(segments("/address/..")).toEqual(["address"]);
    expect(segments("/address/%2e%2e")).toEqual(["address"]);
    expect(segments("/address/%2E.")).toEqual(["address"]);
    expect(segments("/address/.%2e")).toEqual(["address"]);
    expect(segments("/api/address/%2e%2e")).toEqual(["api", "address"]);
    expect(segments(`/address/${A}`)).toEqual(["address", A]);
  });
});

