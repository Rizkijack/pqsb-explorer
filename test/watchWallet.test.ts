import { afterEach, describe, expect, it, vi } from "vitest";
import { bech32, createBase58check } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { AddressStats } from "../src/lib/types";
import {
  WATCH_GAP_LIMIT,
  WATCH_MAX_ADDRESSES_PER_CHAIN,
  WATCH_WALLET_STORAGE_KEY,
  WatchKeyError,
  aggregateWatchBalances,
  createWatchDescriptor,
  deleteWatchDescriptor,
  deriveWatchAddress,
  exportWatchDescriptor,
  loadWatchDescriptors,
  parseWatchKey,
  renameWatchDescriptor,
  saveWatchDescriptors,
  scanWatchDescriptor,
  usedWatchAddresses,
  validateWatchDescriptor,
  watchAddressApiPath,
  type WatchDescriptor,
  type WatchScriptType,
  type WatchStorage,
} from "../src/lib/watchWallet";

// Official BIP-0084 test vector (https://github.com/bitcoin/bips/blob/master/bip-0084.mediawiki):
// mnemonic "abandon ... about", account m/84'/0'/0'.
const BIP84_ACCOUNT_ZPUB =
  "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const BIP84_ROOT_ZPUB =
  "zpub6jftahH18ngZxLmXaKw3GSZzZsszmt9WqedkyZdezFtWRFBZqsQH5hyUmb4pCEeZGmVfQuP5bedXTB8is6fTv19U1GQRyQUKQGUTzyHACMF";
const BIP84_RECEIVE_0 = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const BIP84_RECEIVE_1 = "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g";
const BIP84_CHANGE_0 = "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el";

// Official BIP-0049 test vector (https://github.com/bitcoin/bips/blob/master/bip-0049.mediawiki):
// account m/49'/1'/0' and first receive key m/49'/1'/0'/0/0.
const BIP49_ACCOUNT_UPUB =
  "upub5EFU65HtV5TeiSHmZZm7FUffBGy8UKeqp7vw43jYbvZPpoVsgU93oac7Wk3u6moKegAEWtGNF8DehrnHtv21XXEMYRUocHqguyjknFHYfgY";
const BIP49_ACCOUNT_UPRV =
  "uprv91G7gZkzehuMVxDJTYE6tLivdF8e4rvzSu1LFfKw3b2Qx1Aj8vpoFnHdfUZ3hmi9jsvPifmZ24RTN2KhwB8BfMLTVqaBReibyaFFcTP1s9n";
const BIP49_RECEIVE_PUBKEY = "03a1af804ac108a8a51782198c2d034b28bf90c8803f5a53f76276fa69a4eae77f";
const BIP49_TESTNET_RECEIVE_0 = "2Mww8dCYPUpKHofjgcXcBCEGmniw9CoaiD2";

// Official SLIP-0132 test vectors for the same published mnemonic:
// https://github.com/satoshilabs/slips/blob/master/slip-0132.md
const SLIP132_BIP44_XPUB =
  "xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj";
const SLIP132_BIP44_RECEIVE_0 = "1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA";
const SLIP132_BIP49_YPUB =
  "ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP";
const SLIP132_BIP49_RECEIVE_0 = "37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf";

const VERSIONS = {
  xpub: 0x0488b21e,
  ypub: 0x049d7cb2,
  zpub: 0x04b24746,
  tpub: 0x043587cf,
  upub: 0x044a5262,
  vpub: 0x045f1cf6,
  xprv: 0x0488ade4,
  yprv: 0x049d7878,
  zprv: 0x04b2430c,
  tprv: 0x04358394,
  uprv: 0x044a4e28,
  vprv: 0x045f18bc,
} as const;

const base58check = createBase58check(sha256);

function withVersion(key: string, version: number): string {
  const decoded = Uint8Array.from(base58check.decode(key));
  new DataView(decoded.buffer).setUint32(0, version, false);
  return base58check.encode(decoded);
}

function hash160(bytes: Uint8Array): Uint8Array {
  return ripemd160(sha256(bytes));
}

function base58Address(version: number, hash: Uint8Array): string {
  const payload = new Uint8Array(21);
  payload[0] = version;
  payload.set(hash, 1);
  return base58check.encode(payload);
}

/** Independent address construction from the published child pubkey, not via watchWallet. */
function expectedAddress(
  publicKeyHex: string,
  scriptType: WatchScriptType,
  network: "mainnet" | "testnet",
): string {
  const publicKey = Uint8Array.from(Buffer.from(publicKeyHex, "hex"));
  const keyHash = hash160(publicKey);
  if (scriptType === "p2pkh") {
    return base58Address(network === "mainnet" ? 0x00 : 0x6f, keyHash);
  }
  if (scriptType === "p2sh-p2wpkh") {
    const redeem = new Uint8Array(22);
    redeem[0] = 0x00;
    redeem[1] = 0x14;
    redeem.set(keyHash, 2);
    return base58Address(network === "mainnet" ? 0x05 : 0xc4, hash160(redeem));
  }
  return bech32.encode(network === "mainnet" ? "bc" : "tb", [0, ...bech32.toWords(keyHash)]);
}

function emptyStats(address: string): AddressStats {
  return {
    address,
    chain_stats: {
      funded_txo_count: 0,
      funded_txo_sum: 0,
      spent_txo_count: 0,
      spent_txo_sum: 0,
      tx_count: 0,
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

function fundedStats(
  address: string,
  values: { confirmed?: number; confirmedSpent?: number; pending?: number; pendingSpent?: number },
): AddressStats {
  const stats = emptyStats(address);
  stats.chain_stats.tx_count = 1;
  stats.chain_stats.funded_txo_count = 1;
  stats.chain_stats.funded_txo_sum = values.confirmed ?? 0;
  stats.chain_stats.spent_txo_sum = values.confirmedSpent ?? 0;
  stats.chain_stats.spent_txo_count = values.confirmedSpent ? 1 : 0;
  stats.mempool_stats.tx_count = values.pending || values.pendingSpent ? 1 : 0;
  stats.mempool_stats.funded_txo_count = values.pending ? 1 : 0;
  stats.mempool_stats.funded_txo_sum = values.pending ?? 0;
  stats.mempool_stats.spent_txo_sum = values.pendingSpent ?? 0;
  stats.mempool_stats.spent_txo_count = values.pendingSpent ? 1 : 0;
  return stats;
}

function memoryStorage(): WatchStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function descriptorAt(key: string, label = "test", scriptType?: WatchScriptType): WatchDescriptor {
  return createWatchDescriptor(key, label, scriptType, 1_700_000_000_000);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extended public key parsing and version/script inference", () => {
  it("recognizes every supported public version and network", () => {
    const cases = [
      ["xpub", "mainnet", "p2pkh"],
      ["ypub", "mainnet", "p2sh-p2wpkh"],
      ["zpub", "mainnet", "p2wpkh"],
      ["tpub", "testnet", "p2pkh"],
      ["upub", "testnet", "p2sh-p2wpkh"],
      ["vpub", "testnet", "p2wpkh"],
    ] as const;

    for (const [format, network, scriptType] of cases) {
      const key = withVersion(BIP49_ACCOUNT_UPUB, VERSIONS[format]);
      expect(key.startsWith(format)).toBe(true);
      const parsed = parseWatchKey(key);
      expect(parsed.format).toBe(format);
      expect(parsed.network).toBe(network);
      expect(parsed.inferredScriptType).toBe(scriptType);
      expect(parsed.depth).toBe(3);
      expect(parsed.hdKey.privateKey).toBeNull();
    }
  });

  it("defaults xpub/tpub to p2pkh while allowing an explicit script choice", () => {
    const xpub = withVersion(BIP49_ACCOUNT_UPUB, VERSIONS.xpub);
    const tpub = withVersion(BIP49_ACCOUNT_UPUB, VERSIONS.tpub);
    expect(parseWatchKey(xpub).inferredScriptType).toBe("p2pkh");
    expect(parseWatchKey(tpub).inferredScriptType).toBe("p2pkh");

    for (const scriptType of ["p2pkh", "p2sh-p2wpkh", "p2wpkh"] as const) {
      expect(deriveWatchAddress(xpub, 0, 0, scriptType)).toBe(
        expectedAddress(BIP49_RECEIVE_PUBKEY, scriptType, "mainnet"),
      );
      expect(deriveWatchAddress(tpub, 0, 0, scriptType)).toBe(
        expectedAddress(BIP49_RECEIVE_PUBKEY, scriptType, "testnet"),
      );
    }
  });

  it("rejects xprv/yprv/zprv/tprv/uprv/vprv explicitly", () => {
    for (const format of ["xprv", "yprv", "zprv", "tprv", "uprv", "vprv"] as const) {
      const privateKey = withVersion(BIP49_ACCOUNT_UPRV, VERSIONS[format]);
      expect(privateKey.startsWith(format)).toBe(true);
      expect(() => parseWatchKey(privateKey)).toThrow(WatchKeyError);
      expect(() => parseWatchKey(privateKey)).toThrow(/Private extended keys/);
    }
  });

  it("rejects malformed, unsupported-version, and non-account keys", () => {
    expect(() => parseWatchKey("")).toThrow(/Paste/);
    expect(() => parseWatchKey("not-a-key")).toThrow(/Malformed/);
    expect(() => parseWatchKey(`${BIP84_ACCOUNT_ZPUB.slice(0, -1)}x`)).toThrow(WatchKeyError);
    expect(() => parseWatchKey(BIP84_ROOT_ZPUB)).toThrow(/account-level/);

    const multisigZpub = withVersion(BIP49_ACCOUNT_UPUB, 0x02aa7ed3); // uppercase Zpub, not zpub
    expect(multisigZpub.startsWith("Zpub")).toBe(true);
    expect(() => parseWatchKey(multisigZpub)).toThrow(/Unsupported/);
  });
});

describe("address derivation from published BIP32/BIP49/BIP84 vectors", () => {
  it("matches the official BIP-0084 receive and change addresses", () => {
    const parsed = parseWatchKey(BIP84_ACCOUNT_ZPUB);
    expect(parsed.format).toBe("zpub");
    expect(parsed.network).toBe("mainnet");
    expect(parsed.inferredScriptType).toBe("p2wpkh");
    expect(deriveWatchAddress(parsed, 0, 0)).toBe(BIP84_RECEIVE_0);
    expect(deriveWatchAddress(parsed, 0, 1)).toBe(BIP84_RECEIVE_1);
    expect(deriveWatchAddress(parsed, 1, 0)).toBe(BIP84_CHANGE_0);
  });

  it("matches the official SLIP-0132 xpub and ypub addresses", () => {
    expect(parseWatchKey(SLIP132_BIP44_XPUB).inferredScriptType).toBe("p2pkh");
    expect(deriveWatchAddress(SLIP132_BIP44_XPUB, 0, 0)).toBe(SLIP132_BIP44_RECEIVE_0);
    expect(parseWatchKey(SLIP132_BIP49_YPUB).inferredScriptType).toBe("p2sh-p2wpkh");
    expect(deriveWatchAddress(SLIP132_BIP49_YPUB, 0, 0)).toBe(SLIP132_BIP49_RECEIVE_0);
  });

  it("matches the official BIP-0049 testnet upub address", () => {
    const parsed = parseWatchKey(BIP49_ACCOUNT_UPUB);
    expect(parsed.network).toBe("testnet");
    expect(parsed.inferredScriptType).toBe("p2sh-p2wpkh");
    expect(deriveWatchAddress(parsed, 0, 0)).toBe(BIP49_TESTNET_RECEIVE_0);
  });

  it("derives all script types and both networks from all six version bytes", () => {
    const cases = [
      ["xpub", "mainnet", undefined],
      ["xpub", "mainnet", "p2sh-p2wpkh"],
      ["xpub", "mainnet", "p2wpkh"],
      ["ypub", "mainnet", "p2sh-p2wpkh"],
      ["zpub", "mainnet", "p2wpkh"],
      ["tpub", "testnet", undefined],
      ["tpub", "testnet", "p2sh-p2wpkh"],
      ["tpub", "testnet", "p2wpkh"],
      ["upub", "testnet", "p2sh-p2wpkh"],
      ["vpub", "testnet", "p2wpkh"],
    ] as const;

    for (const [format, network, requested] of cases) {
      const key = withVersion(BIP49_ACCOUNT_UPUB, VERSIONS[format]);
      const parsed = parseWatchKey(key);
      const scriptType = requested ?? parsed.inferredScriptType;
      const expected = expectedAddress(BIP49_RECEIVE_PUBKEY, scriptType, network);
      expect(deriveWatchAddress(parsed, 0, 0, requested)).toBe(expected);

      // Independently derive the change child pubkey, then build the expected
      // address from raw hash/bech32 primitives rather than watchWallet.
      const account = HDKey.fromExtendedKey(key, { private: 0, public: VERSIONS[format] });
      const changePub = account.deriveChild(1).deriveChild(0).publicKey;
      expect(changePub).not.toBeNull();
      const changeHex = Buffer.from(changePub as Uint8Array).toString("hex");
      expect(deriveWatchAddress(parsed, 1, 0, requested)).toBe(
        expectedAddress(changeHex, scriptType, network),
      );
    }
  });
});

describe("gap-limit scanning and resume", () => {
  it("stops each chain after 20 consecutive unused addresses", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    const requested: string[] = [];
    const result = await scanWatchDescriptor(descriptor, {
      fetcher: async (address) => {
        requested.push(address);
        return emptyStats(address);
      },
    });

    expect(result.status).toBe("complete");
    expect(result.requests).toBe(WATCH_GAP_LIMIT * 2);
    expect(requested).toHaveLength(WATCH_GAP_LIMIT * 2);
    expect(result.descriptor.scan.receive.complete).toBe(true);
    expect(result.descriptor.scan.change.complete).toBe(true);
    expect(result.descriptor.scan.receive.nextIndex).toBe(WATCH_GAP_LIMIT);
    expect(result.descriptor.scan.change.nextIndex).toBe(WATCH_GAP_LIMIT);
    expect(result.descriptor.scan.receive.unusedGap).toBe(WATCH_GAP_LIMIT);
    expect(result.descriptor.scan.change.unusedGap).toBe(WATCH_GAP_LIMIT);
    expect(result.descriptor.addresses).toHaveLength(WATCH_GAP_LIMIT * 2);
    expect(result.descriptor.addresses.every((entry) => !entry.used)).toBe(true);
  });

  it("resets the gap on used addresses and stores confirmed/pending balances", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    const usedReceive = deriveWatchAddress(BIP84_ACCOUNT_ZPUB, 0, 0);
    const usedChange = deriveWatchAddress(BIP84_ACCOUNT_ZPUB, 1, 1);
    const result = await scanWatchDescriptor(descriptor, {
      fetcher: async (address) => {
        if (address === usedReceive) {
          return fundedStats(address, { confirmed: 100_000, confirmedSpent: 30_000, pending: 5_000 });
        }
        if (address === usedChange) {
          return fundedStats(address, { pending: 7_000, pendingSpent: 1_000 });
        }
        return emptyStats(address);
      },
    });

    expect(result.status).toBe("complete");
    expect(result.descriptor.scan.receive.nextIndex).toBe(WATCH_GAP_LIMIT + 1);
    expect(result.descriptor.scan.change.nextIndex).toBe(WATCH_GAP_LIMIT + 2);
    const receive = result.descriptor.addresses.find((entry) => entry.chain === 0 && entry.index === 0);
    const change = result.descriptor.addresses.find((entry) => entry.chain === 1 && entry.index === 1);
    expect(receive).toMatchObject({ used: true, confirmed: 70_000, pending: 5_000, confirmedTxCount: 1 });
    expect(change).toMatchObject({ used: true, confirmed: 0, pending: 6_000, pendingTxCount: 1 });
    expect(usedWatchAddresses(result.descriptor)).toEqual([usedReceive, usedChange]);
    expect(aggregateWatchBalances(result.descriptor)).toMatchObject({
      confirmed: 70_000,
      pending: 11_000,
      used: 2,
      addresses: WATCH_GAP_LIMIT * 2 + 3,
    });
  });

  it("persists a contiguous resume point and never skips a failed address", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    descriptor.scan.change.complete = true;

    const failedAddress = deriveWatchAddress(BIP84_ACCOUNT_ZPUB, 0, 5);
    let shouldFail = true;
    const firstCalls: string[] = [];
    const first = await scanWatchDescriptor(descriptor, {
      retries: 0,
      batchSize: 10,
      fetcher: async (address) => {
        firstCalls.push(address);
        if (address === failedAddress && shouldFail) {
          shouldFail = false;
          throw new Error("temporary upstream failure");
        }
        return emptyStats(address);
      },
    });

    expect(first.status).toBe("error");
    expect(first.error).toMatch(/temporary upstream failure/);
    expect(first.descriptor.scan.receive.nextIndex).toBe(5);
    expect(first.descriptor.scan.receive.unusedGap).toBe(5);
    expect(first.descriptor.addresses).toHaveLength(5);

    const resumeCalls: string[] = [];
    const resumed = await scanWatchDescriptor(first.descriptor, {
      retries: 0,
      fetcher: async (address) => {
        resumeCalls.push(address);
        return emptyStats(address);
      },
    });

    expect(resumed.status).toBe("complete");
    expect(resumeCalls).toHaveLength(15);
    expect(resumeCalls[0]).toBe(failedAddress);
    for (let index = 0; index < 5; index++) {
      expect(resumeCalls).not.toContain(deriveWatchAddress(BIP84_ACCOUNT_ZPUB, 0, index));
    }
    expect(resumed.descriptor.scan.receive.nextIndex).toBe(WATCH_GAP_LIMIT);
    expect(resumed.descriptor.scan.receive.complete).toBe(true);
    expect(resumed.descriptor.addresses).toHaveLength(WATCH_GAP_LIMIT);
  });

  it("enforces the hard per-chain address bound", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    descriptor.scan.change.complete = true;
    let calls = 0;
    const result = await scanWatchDescriptor(descriptor, {
      maxAddressesPerChain: 7,
      batchSize: 3,
      fetcher: async (address) => {
        calls += 1;
        return fundedStats(address, { confirmed: 1 });
      },
    });

    expect(result.status).toBe("limit");
    expect(calls).toBe(7);
    expect(result.descriptor.scan.receive.nextIndex).toBe(7);
    expect(result.descriptor.scan.receive.limitReached).toBe(true);
    expect(result.descriptor.scan.receive.complete).toBe(false);
    expect(WATCH_MAX_ADDRESSES_PER_CHAIN).toBe(400);
  });

  it("supports cancellation before any request", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async (address: string) => emptyStats(address));
    const result = await scanWatchDescriptor(descriptor, { fetcher, signal: controller.signal });
    expect(result.status).toBe("cancelled");
    expect(result.requests).toBe(0);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("versioned storage and public descriptor export", () => {
  it("round-trips public descriptors under the versioned key", () => {
    const storage = memoryStorage();
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB, "cold account");
    descriptor.scan.receive = { nextIndex: 1, unusedGap: 1, complete: false, limitReached: false };
    descriptor.addresses = [
      {
        chain: 0,
        index: 0,
        address: deriveWatchAddress(BIP84_ACCOUNT_ZPUB, 0, 0),
        used: false,
        confirmed: 0,
        pending: 0,
        confirmedTxCount: 0,
        pendingTxCount: 0,
      },
    ];
    expect(saveWatchDescriptors([descriptor], storage)).toBe(true);
    expect([...storage.values.keys()]).toEqual([WATCH_WALLET_STORAGE_KEY]);

    const envelope = JSON.parse(storage.values.get(WATCH_WALLET_STORAGE_KEY) ?? "null");
    expect(envelope.version).toBe(1);
    expect(envelope.descriptors).toHaveLength(1);
    expect(envelope.descriptors[0].addresses[0].address).toBe(BIP84_RECEIVE_0);
    expect(loadWatchDescriptors(storage)).toEqual([descriptor]);
  });

  it("rejects malformed JSON, wrong versions, private keys, and corrupted addresses", () => {
    const storage = memoryStorage();
    storage.setItem(WATCH_WALLET_STORAGE_KEY, "{broken");
    expect(loadWatchDescriptors(storage)).toEqual([]);

    storage.setItem(WATCH_WALLET_STORAGE_KEY, JSON.stringify({ version: 99, descriptors: [] }));
    expect(loadWatchDescriptors(storage)).toEqual([]);

    const valid = descriptorAt(BIP84_ACCOUNT_ZPUB);
    const privateEntry = {
      ...valid,
      extendedPublicKey: withVersion(BIP49_ACCOUNT_UPRV, VERSIONS.zprv),
    };
    storage.setItem(
      WATCH_WALLET_STORAGE_KEY,
      JSON.stringify({ version: 1, descriptors: [privateEntry] }),
    );
    expect(loadWatchDescriptors(storage)).toEqual([]);
    expect(validateWatchDescriptor(privateEntry)).toBeNull();

    const corrupt = {
      ...valid,
      scan: {
        receive: { nextIndex: 1, unusedGap: 1, complete: false, limitReached: false },
        change: { nextIndex: 0, unusedGap: 0, complete: false, limitReached: false },
      },
      addresses: [
        {
          chain: 0,
          index: 0,
          address: "bc1qattackercontrolledaddress",
          used: false,
          confirmed: 0,
          pending: 0,
          confirmedTxCount: 0,
          pendingTxCount: 0,
        },
      ],
    };
    storage.setItem(WATCH_WALLET_STORAGE_KEY, JSON.stringify({ version: 1, descriptors: [corrupt] }));
    expect(loadWatchDescriptors(storage)).toEqual([]);
  });

  it("renames, deletes, and exports only the public descriptor", () => {
    const storage = memoryStorage();
    const first = descriptorAt(BIP84_ACCOUNT_ZPUB, "first");
    const second = descriptorAt(BIP49_ACCOUNT_UPUB, "second");
    saveWatchDescriptors([first, second], storage);

    const renamed = renameWatchDescriptor(first.id, "renamed", storage);
    expect(renamed.find((entry) => entry.id === first.id)?.label).toBe("renamed");
    expect(loadWatchDescriptors(storage).find((entry) => entry.id === first.id)?.label).toBe("renamed");

    const json = exportWatchDescriptor(first.id, storage);
    expect(json).not.toBeNull();
    expect(json).toContain("pqsb-watch-descriptor");
    expect(json).toContain(first.extendedPublicKey);
    expect(json).not.toMatch(/xprv|yprv|zprv|tprv|uprv|vprv/);

    const remaining = deleteWatchDescriptor(first.id, storage);
    expect(remaining.map((entry) => entry.id)).toEqual([second.id]);
  });

  it("derives API paths containing only addresses and the descriptor network", () => {
    expect(watchAddressApiPath("bc1qexample", "mainnet")).toBe("/address/bc1qexample?network=mainnet");
    expect(watchAddressApiPath("tb1qexample", "testnet")).toBe("/address/tb1qexample?network=testnet");
    expect(watchAddressApiPath("tb1qexample", "testnet")).not.toContain("pub");
  });
});

describe("xpub non-disclosure", () => {
  it("passes only derived addresses to the scan request function", async () => {
    const descriptor = descriptorAt(BIP84_ACCOUNT_ZPUB);
    const requested: string[] = [];
    const result = await scanWatchDescriptor(descriptor, {
      fetcher: async (address) => {
        requested.push(address);
        return emptyStats(address);
      },
    });
    expect(result.status).toBe("complete");
    expect(requested).toHaveLength(WATCH_GAP_LIMIT * 2);

    for (const address of requested) {
      expect(address).toMatch(/^bc1[02-9ac-hj-np-z]+$/);
      expect(address).not.toContain(descriptor.extendedPublicKey);
      expect(address).not.toContain("zpub");
      expect(result.descriptor.addresses.some((entry) => entry.address === address)).toBe(true);

      const path = watchAddressApiPath(address, descriptor.network);
      expect(path).toBe(`/address/${address}?network=mainnet`);
      expect(path).not.toContain(descriptor.extendedPublicKey);
    }
  });
});