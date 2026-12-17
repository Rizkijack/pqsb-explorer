import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Tx, Utxo } from "../src/lib/types";
import {
  WATCHLIST_LIMITS,
  WATCHLIST_V1_KEY,
  WATCHLIST_V2_KEY,
  WatchlistValidationError,
  dedupeWatchlist,
  getWatchFromStorage,
  isValidWatchAddress,
  isWatchedInStorage,
  isWatchNetwork,
  mergeWatchlists,
  normalizeWatchEntry,
  readWatchlist,
  removeWatchFromStorage,
  saveWatchlistToStorage,
  toggleWatchInStorage,
  updateWatchEntryInStorage,
  updateWatchInStorage,
  validateWatchEntry,
} from "../src/lib/watchlistCore";
import {
  ADDRESS_TX_CSV_HEADERS,
  ADDRESS_UTXO_CSV_HEADERS,
  WATCHLIST_JSON_MAX_BYTES,
  WATCHLIST_SHARE_MAX_CHARS,
  WatchlistImportError,
  buildTransactionsCsv,
  buildUtxosCsv,
  buildWatchlistShareUrl,
  csvCell,
  decodeWatchlistFragment,
  encodeWatchlistFragment,
  exportAddressCsv,
  importWatchlistJson,
  parseWatchlistExport,
  serializeWatchlist,
  toCsv,
  transactionCsvRow,
  utxoCsvRow,
  type CsvFetcher,
} from "../src/lib/watchlistExport";

const A = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const B = "1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA";
const C = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";

class MemoryStorage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }
  key(index: number): string | null {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
});

afterEach(() => {
  storage.clear();
});

function makeTx(txid: string, patch: Partial<Tx> = {}): Tx {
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
    ...patch,
  };
}

function makeUtxo(txid: string, patch: Partial<Utxo> = {}): Utxo {
  return {
    txid,
    vout: 0,
    value: 1000,
    status: { confirmed: false },
    ...patch,
  };
}

function fetcherFor(handler: (path: string) => unknown): CsvFetcher {
  return async <T,>(path: string): Promise<T> => handler(path) as T;
}

describe("watchlist v1 -> v2 migration", () => {
  it("preserves v1 entries, adds a v2 envelope, and leaves v1 untouched", () => {
    const v1 = [
      { address: A, added: 111 },
      { address: B, added: 222 },
    ];
    storage.setItem(WATCHLIST_V1_KEY, JSON.stringify(v1));

    expect(readWatchlist(storage)).toEqual(v1);
    expect(storage.getItem(WATCHLIST_V1_KEY)).not.toBeNull();

    const v2 = JSON.parse(storage.getItem(WATCHLIST_V2_KEY) as string);
    expect(v2.version).toBe(2);
    expect(v2.entries).toEqual(v1);
  });

  it("keeps old items when v2 storage is damaged and does not overwrite it", () => {
    const v1 = [{ address: A, added: 1 }];
    storage.setItem(WATCHLIST_V1_KEY, JSON.stringify(v1));
    storage.setItem(WATCHLIST_V2_KEY, "{definitely not json");

    expect(readWatchlist(storage)).toEqual(v1);
    expect(storage.getItem(WATCHLIST_V2_KEY)).toBe("{definitely not json");
  });

  it("treats a non-empty v2 blob with no readable entries as damaged", () => {
    const v1 = [{ address: B, added: 7 }];
    storage.setItem(WATCHLIST_V1_KEY, JSON.stringify(v1));
    storage.setItem(WATCHLIST_V2_KEY, JSON.stringify({ version: 2, entries: [{ nope: true }] }));

    expect(readWatchlist(storage)).toEqual(v1);
  });

  it("does not resurrect v1 after v2 was intentionally saved empty", () => {
    storage.setItem(WATCHLIST_V1_KEY, JSON.stringify([{ address: A, added: 1 }]));
    saveWatchlistToStorage(storage, []);

    expect(readWatchlist(storage)).toEqual([]);
    expect(JSON.parse(storage.getItem(WATCHLIST_V2_KEY) as string).entries).toEqual([]);
  });

  it("dedupes by network + address while retaining network variants", () => {
    storage.setItem(
      WATCHLIST_V2_KEY,
      JSON.stringify({
        version: 2,
        entries: [
          { address: A, added: 1, network: "mainnet", label: "first" },
          { address: A, added: 2, network: "mainnet", label: "second" },
          { address: A, added: 3, network: "testnet", label: "test" },
        ],
      }),
    );

    const list = readWatchlist(storage);
    expect(list).toHaveLength(2);
    expect(list.find((entry) => entry.network === "mainnet")?.label).toBe("second");
    expect(list.find((entry) => entry.network === "testnet")?.label).toBe("test");
  });
});

describe("watchlist validation and metadata", () => {
  it("validates address strings, lengths and network values", () => {
    expect(isValidWatchAddress(A)).toBe(true);
    expect(isValidWatchAddress("")).toBe(false);
    expect(isValidWatchAddress("has space")).toBe(false);
    expect(isValidWatchAddress("x".repeat(WATCHLIST_LIMITS.address + 1))).toBe(false);
    expect(isWatchNetwork("mainnet")).toBe(true);
    expect(isWatchNetwork("regtest")).toBe(false);

    expect(validateWatchEntry({ address: A, added: 1, network: "mainnet" })).toEqual([]);
    expect(validateWatchEntry({ address: A, added: 1, network: "regtest" }).length).toBeGreaterThan(0);
    expect(
      validateWatchEntry({ address: A, added: 1, label: "x".repeat(WATCHLIST_LIMITS.label + 1) }).length,
    ).toBeGreaterThan(0);
    expect(validateWatchEntry({ address: "bad address", added: 1 }).length).toBeGreaterThan(0);
    expect(normalizeWatchEntry({ address: A, added: 1 }, "strict")).toEqual({ address: A, added: 1 });
  });

  it("supports toggle, metadata edits, exact-network updates and removal", () => {
    expect(toggleWatchInStorage(storage, A)).toBe(true);
    expect(toggleWatchInStorage(storage, A)).toBe(false);
    expect(toggleWatchInStorage(storage, A, "testnet")).toBe(true);

    const testnet = readWatchlist(storage).find((entry) => entry.network === "testnet");
    expect(testnet?.address).toBe(A);

    expect(updateWatchInStorage(storage, A, { label: "Cold", note: "private note", group: "vault" })).toBe(true);
    expect(getWatchFromStorage(storage, A, "testnet")?.label).toBe("Cold");
    expect(getWatchFromStorage(storage, A, "testnet")?.note).toBe("private note");

    expect(updateWatchEntryInStorage(storage, A, "testnet", { label: "", group: "spending" })).toBe(true);
    const edited = getWatchFromStorage(storage, A, "testnet");
    expect(edited?.label).toBeUndefined();
    expect(edited?.group).toBe("spending");
    expect(edited?.note).toBe("private note");
    expect(edited?.updated).toEqual(expect.any(Number));

    expect(() => updateWatchInStorage(storage, A, { note: "x".repeat(WATCHLIST_LIMITS.note + 1) })).toThrow(
      WatchlistValidationError,
    );

    removeWatchFromStorage(storage, A);
    expect(readWatchlist(storage)).toEqual([]);
  });

  it("keeps legacy entries visible across networks until they are re-toggled", () => {
    storage.setItem(WATCHLIST_V1_KEY, JSON.stringify([{ address: A, added: 1 }]));
    expect(isWatchedInStorage(storage, A, "mainnet")).toBe(true);
    expect(isWatchedInStorage(storage, A, "signet")).toBe(true);

    expect(toggleWatchInStorage(storage, A, "signet")).toBe(false);
    expect(readWatchlist(storage)).toEqual([]);
    expect(toggleWatchInStorage(storage, A, "signet")).toBe(true);
    expect(readWatchlist(storage)[0].network).toBe("signet");
    expect(isWatchedInStorage(storage, A, "mainnet")).toBe(false);
  });

  it("merges lists without duplicates and keeps the newest metadata", () => {
    const current = [
      { address: A, added: 1, network: "mainnet" as const, label: "old", note: "keep" },
    ];
    const incoming = [
      { address: A, added: 2, network: "mainnet" as const, label: "new" },
      { address: A, added: 3, network: "testnet" as const, label: "test" },
    ];
    const merged = mergeWatchlists(current, incoming, 1000);

    expect(merged.entries).toHaveLength(2);
    expect(merged.added).toBe(1);
    expect(merged.updated).toBe(1);
    expect(merged.entries[0]).toMatchObject({ label: "new", note: "keep", updated: 1000 });
    expect(merged.entries[1]).toMatchObject({ network: "testnet", label: "test" });
    expect(dedupeWatchlist([...current, ...incoming])).toHaveLength(2);
  });
});

describe("versioned JSON and share fragments", () => {
  const entries = [
    { address: A, added: 10, network: "mainnet" as const, label: "One", note: "note", group: "g" },
    { address: B, added: 20, network: "testnet" as const },
  ];

  it("round-trips JSON and merges idempotently", () => {
    const json = serializeWatchlist(entries, 1234);
    const parsed = parseWatchlistExport(json);
    expect(parsed.received).toBe(2);
    expect(parsed.valid).toBe(2);
    expect(parsed.payload.exportedAt).toBe(1234);

    const first = importWatchlistJson(json, [], 9999);
    expect(first.entries).toHaveLength(2);
    expect(first.summary).toMatchObject({ added: 2, updated: 0, unchanged: 0, skipped: 0 });

    const second = importWatchlistJson(json, first.entries, 9999);
    expect(second.entries).toHaveLength(2);
    expect(second.summary).toMatchObject({ added: 0, updated: 0, unchanged: 2 });
  });

  it("updates matching metadata on import without creating duplicates", () => {
    const current = [{ address: A, added: 1, network: "mainnet" as const, label: "Keep", note: "old" }];
    const incoming = [
      { address: A, added: 2, network: "mainnet" as const, label: "New" },
      { address: A, added: 3, network: "testnet" as const, label: "Other" },
    ];
    const result = importWatchlistJson(serializeWatchlist(incoming, 500), current, 1000);

    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({ label: "New", note: "old", updated: 1000 });
    expect(result.summary).toMatchObject({ added: 1, updated: 1, unchanged: 0 });
  });

  it("reports structural errors and skips invalid entries with a summary", () => {
    expect(() => parseWatchlistExport("{")).toThrow(WatchlistImportError);
    expect(() =>
      parseWatchlistExport(JSON.stringify({ format: "other", version: 2, entries: [] })),
    ).toThrow(WatchlistImportError);
    expect(() =>
      parseWatchlistExport(JSON.stringify({ format: "pqsb-watchlist", version: 99, entries: [] })),
    ).toThrow(WatchlistImportError);
    expect(() => parseWatchlistExport("x".repeat(WATCHLIST_JSON_MAX_BYTES + 1))).toThrow(/too large/);

    const result = importWatchlistJson(
      JSON.stringify({
        version: 2,
        entries: [
          { address: A, added: 1 },
          { address: "bad address", added: 2 },
        ],
      }),
      [],
    );
    expect(result.entries).toHaveLength(1);
    expect(result.summary.skipped).toBe(1);
    expect(result.summary.errors[0]).toContain("Entry 2");

    expect(() =>
      importWatchlistJson(JSON.stringify({ version: 2, entries: [{ address: "bad address" }] }), []),
    ).toThrow(/No valid entries/);
  });

  it("round-trips a URL-safe share fragment", () => {
    const fragment = encodeWatchlistFragment(entries, 123);
    expect(fragment.startsWith("watchlist=")).toBe(true);
    const encoded = fragment.slice("watchlist=".length);
    expect(encoded).not.toMatch(/[+/=]/);

    const result = decodeWatchlistFragment(`#${fragment}`, [], 999);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({ label: "One", note: "note", group: "g" });

    const share = buildWatchlistShareUrl(entries, "https://example.test/watchlist", 123);
    expect(share.ok).toBe(true);
    expect(share.url?.startsWith("https://example.test/watchlist#watchlist=")).toBe(true);
    expect(decodeWatchlistFragment(share.url as string, [], 999).entries).toHaveLength(2);
  });

  it("rejects oversized fragments and returns JSON as the share fallback", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      address: `bc1qshare${i}${"x".repeat(20)}`,
      added: i,
      note: "n".repeat(WATCHLIST_LIMITS.note),
    }));
    const share = buildWatchlistShareUrl(many, "https://example.test/watchlist", 1);
    expect(share.ok).toBe(false);
    expect(share.url).toBeNull();
    expect(share.reason).toMatch(/too large/i);
    expect(share.json.length).toBeGreaterThan(0);

    const oversized = `watchlist=${"A".repeat(WATCHLIST_SHARE_MAX_CHARS + 1)}`;
    expect(() => decodeWatchlistFragment(oversized, [])).toThrow(/too large/i);
    expect(() => decodeWatchlistFragment("#watchlist=***", [])).toThrow(/corrupted/i);
  });
});

describe("CSV formatting", () => {
  it("quotes CSV and neutralizes formula-like cells, including after whitespace", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("  =1+1")).toBe("'  =1+1");
    expect(csvCell("\t-2")).toBe("'\t-2");
    expect(csvCell("normal - text")).toBe("normal - text");
    expect(toCsv([["a", "b"], ["c", "d"]])).toBe("a,b\r\nc,d");
  });

  it("formats UTXO rows with status and values", () => {
    const utxo = makeUtxo("ab", {
      vout: 2,
      value: 150_000_000,
      status: { confirmed: true, block_height: 100, block_time: 1_700_000_000 },
    });
    const row = utxoCsvRow(utxo, A, "mainnet");
    expect(row).toEqual([
      A,
      "mainnet",
      "ab",
      2,
      150_000_000,
      "1.50000000",
      "confirmed",
      100,
      new Date(1_700_000_000 * 1000).toISOString(),
    ]);
    const csv = buildUtxosCsv([utxo], A, "mainnet");
    expect(csv.split("\r\n")[0]).toBe(ADDRESS_UTXO_CSV_HEADERS.join(","));
    expect(csv).toContain("1.50000000");
  });

  it("derives direction, net value, fee and fee rate for transactions", () => {
    const incoming = makeTx("tx1", {
      size: 200,
      weight: 800,
      fee: 400,
      vin: [
        {
          txid: "prev",
          vout: 0,
          prevout: {
            scriptpubkey: "",
            scriptpubkey_asm: "",
            scriptpubkey_type: "v0_p2wpkh",
            scriptpubkey_address: B,
            value: 10_000,
          },
          scriptsig: "",
          scriptsig_asm: "",
          is_coinbase: false,
          sequence: 0,
        },
      ],
      vout: [
        {
          scriptpubkey: "",
          scriptpubkey_asm: "",
          scriptpubkey_type: "v0_p2wpkh",
          scriptpubkey_address: A,
          value: 6000,
        },
        {
          scriptpubkey: "",
          scriptpubkey_asm: "",
          scriptpubkey_type: "v0_p2wpkh",
          scriptpubkey_address: B,
          value: 3600,
        },
      ],
      status: { confirmed: true, block_height: 50, block_time: 1_700_000_000 },
    });
    const row = transactionCsvRow(incoming, A, "mainnet");
    expect(row.slice(6, 14)).toEqual([
      "in",
      6000,
      "0.00006000",
      6000,
      0,
      400,
      "2.00",
      "confirmed",
    ]);
    expect(row[5]).toBe(50);

    const outgoing = makeTx("tx2", {
      fee: 1000,
      vin: [
        {
          txid: "prev2",
          vout: 1,
          prevout: {
            scriptpubkey: "",
            scriptpubkey_asm: "",
            scriptpubkey_type: "v0_p2wpkh",
            scriptpubkey_address: A,
            value: 10_000,
          },
          scriptsig: "",
          scriptsig_asm: "",
          is_coinbase: false,
          sequence: 0,
        },
      ],
      vout: [
        {
          scriptpubkey: "",
          scriptpubkey_asm: "",
          scriptpubkey_type: "v0_p2wpkh",
          scriptpubkey_address: B,
          value: 9000,
        },
      ],
    });
    const outRow = transactionCsvRow(outgoing, A, "mainnet");
    expect(outRow[6]).toBe("out");
    expect(outRow[7]).toBe(10_000);
    expect(outRow[9]).toBe(0);
    expect(outRow[10]).toBe(10_000);

    const csv = buildTransactionsCsv([incoming], A, "mainnet");
    expect(csv.split("\r\n")[0]).toBe(ADDRESS_TX_CSV_HEADERS.join(","));
    expect(csv).toContain("tx1");
  });

  it("fetches bounded transaction pages with progress and reports truncation", async () => {
    const pages: Record<string, Tx[]> = {
      "/address/x/txs": [makeTx("tx1"), makeTx("tx2")],
      "/address/x/txs?start=tx2": [makeTx("tx3")],
      "/address/x/txs?start=tx3": [],
    };
    const calls: string[] = [];
    const progress: string[] = [];
    const result = await exportAddressCsv({
      address: "x",
      kind: "transactions",
      fetcher: fetcherFor((path) => {
        calls.push(path);
        return pages[path] ?? [];
      }),
      onProgress: (p) => progress.push(p.message),
    });

    expect(result.rowCount).toBe(3);
    expect(result.pages).toBe(3);
    expect(result.truncated).toBe(false);
    expect(calls).toEqual([
      "/address/x/txs",
      "/address/x/txs?start=tx2",
      "/address/x/txs?start=tx3",
    ]);
    expect(progress.some((message) => message.includes("Prepared 3 transactions"))).toBe(true);

    const capped = await exportAddressCsv({
      address: "x",
      kind: "transactions",
      maxPages: 1,
      fetcher: fetcherFor(() => [makeTx("tx1")]),
    });
    expect(capped.pages).toBe(1);
    expect(capped.truncated).toBe(true);
  });

  it("exports UTXOs and supports cancellation", async () => {
    const result = await exportAddressCsv({
      address: "x",
      kind: "utxos",
      fetcher: fetcherFor(() => [makeUtxo("u1", { value: 42 })]),
    });
    expect(result.rowCount).toBe(1);
    expect(result.csv).toContain("u1");

    const controller = new AbortController();
    controller.abort();
    await expect(
      exportAddressCsv({
        address: "x",
        kind: "transactions",
        signal: controller.signal,
        fetcher: fetcherFor(() => []),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});