import { describe, expect, it } from "vitest";
import { getPublicKey, hashes, sign } from "@noble/secp256k1";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { verifyBitcoinMessage } from "../src/lib/verifyMessage";
import { base58checkEncode } from "../src/lib/txDecode";

hashes.sha256 = sha256;
hashes.hmacSha256 = (key, msg) => hmac(sha256, key, msg);

function hash160(b: Uint8Array): Uint8Array {
  return ripemd160(sha256(b));
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const MAGIC = "Bitcoin Signed Message:\n";

function bitcoinMessageHash(message: string): Uint8Array {
  const enc = new TextEncoder();
  const magic = enc.encode(MAGIC);
  const msg = enc.encode(message);
  const payload = new Uint8Array([magic.length, ...magic, msg.length, ...msg]);
  return sha256(sha256(payload));
}

describe("verifyBitcoinMessage", () => {
  it("accepts a signature made by a real signer and derives the matching address", async () => {
    const priv = new Uint8Array(32).fill(7);
    const pub = getPublicKey(priv, true);
    const address = await base58checkEncode(0x00, hash160(pub));
    const message = "hello from the pqsb explorer test";
    const hash = bitcoinMessageHash(message);
    // noble's recovered format is the recovery id followed by the compact r||s
    const recovered = sign(hash, priv, { format: "recovered", prehash: false });
    const recid = recovered[0];
    const header = 27 + recid + 4; // compressed key
    const bitcoinSig = new Uint8Array([header, ...recovered.subarray(1)]);

    const result = await verifyBitcoinMessage(address, message, toBase64(bitcoinSig));
    expect(result.addressMatches).toBe(true);
    expect(result.matchedAddress).toBe(address);
    expect(result.compressed).toBe(true);
  });

  it("rejects a signature for a different message", async () => {
    const priv = new Uint8Array(32).fill(9);
    const pub = getPublicKey(priv, true);
    const address = await base58checkEncode(0x00, hash160(pub));
    const hash = bitcoinMessageHash("the real message");
    const recovered = sign(hash, priv, { format: "recovered", prehash: false });
    const bitcoinSig = new Uint8Array([27 + recovered[0] + 4, ...recovered.subarray(1)]);
    const result = await verifyBitcoinMessage(address, "a different message", toBase64(bitcoinSig));
    expect(result.addressMatches).toBe(false);
  });
});
