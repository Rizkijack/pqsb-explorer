// Bitcoin "sign message" verification (BIP-137 style headers, legacy magic).
// No network: recover the public key from the compact signature, derive the
// candidate addresses and compare with the claimed one.

import { recoverPublicKey } from "@noble/secp256k1";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { base58checkEncode, bech32Encode, bytesToHex, convertBits } from "./txDecode";

const MAGIC = "Bitcoin Signed Message:\n";

export interface VerifyResult {
  pubkey: string;
  compressed: boolean;
  addresses: string[];
  matchedAddress?: string;
  addressMatches: boolean;
}

export function hash160(b: Uint8Array): Uint8Array {
  return ripemd160(sha256(b));
}

function varint(n: number): Uint8Array {
  if (n < 0xfd) return new Uint8Array([n]);
  if (n <= 0xffff) return new Uint8Array([0xfd, n & 0xff, n >> 8]);
  return new Uint8Array([0xfe, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function messageHash(message: string): Uint8Array {
  const enc = new TextEncoder();
  const magic = enc.encode(MAGIC);
  const msg = enc.encode(message);
  const payload = concat(varint(magic.length), magic, varint(msg.length), msg);
  return sha256(sha256(payload));
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function verifyBitcoinMessage(
  address: string,
  message: string,
  signatureB64: string,
): Promise<VerifyResult> {
  const sig = base64ToBytes(signatureB64.trim());
  if (sig.length !== 65) throw new Error("A message signature must be 65 bytes in base64");
  const header = sig[0];
  if (header < 27 || header > 42) throw new Error("Unsupported signature header byte");
  const recid = (header - 27) & 3;
  const compressed = ((header - 27) & 4) !== 0;

  const recovered = new Uint8Array(65);
  recovered[0] = recid;
  recovered.set(sig.subarray(1), 1);

  const msgHash = messageHash(message);
  const pub = recoverPublicKey(recovered, msgHash, { prehash: false, isCompressed: compressed });
  const h160 = hash160(pub);
  const hrp = address.startsWith("tb1") ? "tb" : "bc";
  const p2pkh = await base58checkEncode(0x00, h160);
  const p2wpkh = bech32Encode(hrp, [0, ...convertBits(h160, 8, 5)]);
  const redeem = concat(new Uint8Array([0x00, 0x14]), h160);
  const p2shP2wpkh = await base58checkEncode(0x05, hash160(redeem));
  const addresses = [p2pkh, p2wpkh, p2shP2wpkh];
  const matchedAddress = addresses.find((a) => a === address.trim());
  return {
    pubkey: bytesToHex(pub),
    compressed,
    addresses,
    matchedAddress,
    addressMatches: Boolean(matchedAddress),
  };
}
