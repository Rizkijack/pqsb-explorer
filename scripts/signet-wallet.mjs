// Generate (once) a signet wallet and keep it in .secrets/ (gitignored).
// Prints only the public address; the private key never leaves the file.
import { getPublicKey, utils } from "@noble/secp256k1";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIR = ".secrets";
const FILE = join(DIR, "signet-wallet.json");
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

const hash160 = (b) => ripemd160(sha256(b));

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
const hrpExpand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
function bech32(hrp, data, constant = 1) {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ constant;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join("")}`;
}
function convertBits(data, from, to) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}
const p2wpkh = (pub) => bech32("tb", [0, ...convertBits(hash160(pub), 8, 5)]);

if (existsSync(FILE)) {
  const w = JSON.parse(readFileSync(FILE, "utf8"));
  console.log("wallet exists:", w.address);
} else {
  const priv = utils.randomSecretKey();
  const pub = getPublicKey(priv, true);
  const address = p2wpkh(pub);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    FILE,
    JSON.stringify(
      {
        network: "signet",
        created: new Date().toISOString(),
        address,
        pubkey: Buffer.from(pub).toString("hex"),
        privkey: Buffer.from(priv).toString("hex"),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log("wallet created:", address);
}
