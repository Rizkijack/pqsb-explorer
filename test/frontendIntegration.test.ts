import { afterEach, describe, expect, it, vi } from "vitest";
import { hex } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { p2wpkh } from "@scure/btc-signer/payment.js";
import { buildKnownAddressDerivations } from "../src/lib/ledger";
import {
  PSBT_BROADCAST_HANDOFF_KEY,
  scriptToKnownAddressKey,
  storeRawTxForBroadcast,
} from "../src/lib/psbt";
import {
  consumePsbtBroadcastHandoff,
  PSBT_HANDOFF_NOTICE,
} from "../src/lib/broadcastHandoff";
import {
  createWatchDescriptor,
  deriveWatchLedgerDerivations,
  deriveWatchLedgerEntry,
  type WatchDescriptor,
} from "../src/lib/watchWallet";

// Published BIP-0084 / BIP-0049 / SLIP-0132 vectors (same as watchWallet tests).
const BIP84_ZPUB =
  "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const BIP84_RECEIVE_0 = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const BIP84_CHANGE_0 = "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el";
const BIP49_TESTNET_UPUB =
  "upub5EFU65HtV5TeiSHmZZm7FUffBGy8UKeqp7vw43jYbvZPpoVsgU93oac7Wk3u6moKegAEWtGNF8DehrnHtv21XXEMYRUocHqguyjknFHYfgY";
const BIP49_TESTNET_RECEIVE_0 = "2Mww8dCYPUpKHofjgcXcBCEGmniw9CoaiD2";
const BIP44_XPUB =
  "xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj";
const BIP44_RECEIVE_0 = "1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA";

function descriptor(key: string, scriptType?: "p2pkh" | "p2sh-p2wpkh" | "p2wpkh"): WatchDescriptor {
  return createWatchDescriptor(key, "test wallet", scriptType, 0);
}

function record(chain: 0 | 1, index: number, address: string) {
  return {
    chain,
    index,
    address,
    used: false,
    confirmed: 0,
    pending: 0,
    confirmedTxCount: 0,
    pendingTxCount: 0,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("watch descriptor to Ledger known derivations", () => {
  it("maps p2wpkh to purpose 84, coin 0, bech32 and receive/change paths", () => {
    const watch = descriptor(BIP84_ZPUB);
    const receive = deriveWatchLedgerEntry(watch, 0, 0);
    const change = deriveWatchLedgerEntry(watch, 1, 0);

    expect(receive.accountPath).toBe("m/84'/0'/0'");
    expect(receive.addressFormat).toBe("bech32");
    expect(receive.path).toBe("m/84'/0'/0'/0/0");
    expect(receive.address).toBe(BIP84_RECEIVE_0);
    expect(receive.script).toEqual(p2wpkh(Uint8Array.from(receive.pubkey as Uint8Array)).script);
    expect(change.path).toBe("m/84'/0'/0'/1/0");
    expect(change.address).toBe(BIP84_CHANGE_0);

    const parsedKey = HDKey.fromMasterSeed(new Uint8Array(32).fill(7)).derive("m/84'/0'/7'");
    const account7 = deriveWatchLedgerEntry(descriptor(parsedKey.publicExtendedKey, "p2wpkh"), 0, 0);
    expect(account7.accountPath).toBe("m/84'/0'/7'");
    expect(account7.path).toBe("m/84'/0'/7'/0/0");
  });

  it("maps p2sh-p2wpkh to purpose 49, coin 1 and p2sh", () => {
    const entry = deriveWatchLedgerEntry(descriptor(BIP49_TESTNET_UPUB), 0, 0);
    expect(entry.accountPath).toBe("m/49'/1'/0'");
    expect(entry.addressFormat).toBe("p2sh");
    expect(entry.path).toBe("m/49'/1'/0'/0/0");
    expect(entry.address).toBe(BIP49_TESTNET_RECEIVE_0);
    const script = Uint8Array.from(entry.script as Uint8Array);
    expect(hex.encode(script.slice(0, 2))).toBe("a914");
    expect(scriptToKnownAddressKey(script)).toBe(hex.encode(script.slice(2, 22)));
  });

  it("maps p2pkh to purpose 44 and legacy", () => {
    const entry = deriveWatchLedgerEntry(descriptor(BIP44_XPUB), 0, 0);
    expect(entry.accountPath).toBe("m/44'/0'/0'");
    expect(entry.addressFormat).toBe("legacy");
    expect(entry.path).toBe("m/44'/0'/0'/0/0");
    expect(entry.address).toBe(BIP44_RECEIVE_0);
    expect(scriptToKnownAddressKey(Uint8Array.from(entry.script as Uint8Array))).toBe(
      hex.encode(Uint8Array.from(entry.script as Uint8Array).slice(3, 23)),
    );
  });

  it("builds a Ledger map from stored receive/change addresses without exposing the xpub", () => {
    const watch = descriptor(BIP84_ZPUB);
    watch.addresses = [record(0, 0, BIP84_RECEIVE_0), record(1, 0, BIP84_CHANGE_0)];

    const set = deriveWatchLedgerDerivations(watch);
    expect(set.accountPath).toBe("m/84'/0'/0'");
    expect(set.addressFormat).toBe("bech32");
    expect(set.entries.map((entry) => entry.path)).toEqual([
      "m/84'/0'/0'/0/0",
      "m/84'/0'/0'/1/0",
    ]);
    expect(JSON.stringify(set.entries)).not.toMatch(/xpub|zpub|tpub|vpub|upub|ypub/i);

    const map = buildKnownAddressDerivations(set.entries);
    expect(map.size).toBe(2);
    for (const entry of set.entries) {
      const key = scriptToKnownAddressKey(Uint8Array.from(entry.script as Uint8Array));
      expect(key).not.toBeNull();
      const known = map.get(key!);
      expect(known).toBeDefined();
      expect(known?.path).toEqual(
        entry.path === "m/84'/0'/0'/0/0"
          ? [0x80000054, 0x80000000, 0x80000000, 0, 0]
          : [0x80000054, 0x80000000, 0x80000000, 1, 0],
      );
      expect(Uint8Array.from(known!.pubkey)).toEqual(Uint8Array.from(entry.pubkey as Uint8Array));
    }
  });

  it("derives only the explicitly requested chain/index targets", () => {
    const watch = descriptor(BIP84_ZPUB);
    const set = deriveWatchLedgerDerivations(watch, [
      { chain: 1, index: 3 },
      { chain: 0, index: 1 },
      { chain: 1, index: 3 },
    ]);
    expect(set.entries.map((entry) => `${entry.chain}/${entry.index}`)).toEqual(["1/3", "0/1"]);
  });
});

describe("PSBT to Broadcast handoff", () => {
  it("consumes the stored raw transaction once and clears the key", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    });
    storeRawTxForBroadcast(" 0200AABB\n");
    expect(consumePsbtBroadcastHandoff()).toBe("0200aabb");
    expect(values.has(PSBT_BROADCAST_HANDOFF_KEY)).toBe(false);
    expect(consumePsbtBroadcastHandoff()).toBeNull();
  });

  it("starts empty and does not throw when sessionStorage is unavailable or blocked", () => {
    vi.stubGlobal("sessionStorage", undefined);
    expect(consumePsbtBroadcastHandoff()).toBeNull();

    const removeItem = vi.fn(() => {
      throw new Error("storage blocked");
    });
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => undefined,
      removeItem,
    });
    expect(consumePsbtBroadcastHandoff()).toBeNull();
    expect(removeItem).toHaveBeenCalledWith(PSBT_BROADCAST_HANDOFF_KEY);
  });

  it("makes clear the handoff is not a preview or broadcast", () => {
    expect(PSBT_HANDOFF_NOTICE).toMatch(/PSBT/);
    expect(PSBT_HANDOFF_NOTICE).toMatch(/Preview \/ decode/);
    expect(PSBT_HANDOFF_NOTICE).toMatch(/confirm before broadcasting/i);
    expect(PSBT_HANDOFF_NOTICE).toMatch(/nothing has been previewed or broadcast/i);
    expect(PSBT_HANDOFF_NOTICE).toMatch(/will not sign it/i);
  });
});