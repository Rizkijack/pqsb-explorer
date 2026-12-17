// Build and sign a P2WPKH spend on signet for the wallet in .secrets/.
// Does NOT broadcast: it writes the signed hex to .secrets/signet-spend.json
// so it can be pushed through the explorer's broadcast tool.
import { readFileSync, writeFileSync } from "node:fs";
import { hashes, sign } from "@noble/secp256k1";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ripemd160 } from "@noble/hashes/legacy.js";

hashes.sha256 = sha256;
hashes.hmacSha256 = (k, m) => hmac(sha256, k, m);

const API = "https://mempool.space/signet/api";
const FEE = Number(process.env.FEE ?? 400);
const OPRETURN = process.env.OPRETURN ?? "PQSB Explorer signet test";

const wallet = JSON.parse(readFileSync(".secrets/signet-wallet.json", "utf8"));
const priv = Uint8Array.from(Buffer.from(wallet.privkey, "hex"));
const pub = Uint8Array.from(Buffer.from(wallet.pubkey, "hex"));
const keyhash = ripemd160(sha256(pub));

const concat = (...arrs) => {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
};
const hex = (b) => Buffer.from(b).toString("hex");
const sha256d = (b) => sha256(sha256(b));
const u32 = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64 = (n) => {
  const b = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) {
    b[i] = Number(v & 255n);
    v >>= 8n;
  }
  return b;
};
const varint = (n) =>
  n < 0xfd
    ? new Uint8Array([n])
    : n <= 0xffff
      ? new Uint8Array([0xfd, n & 255, n >> 8])
      : new Uint8Array([0xfe, n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]);

const utxoRes = await fetch(`${API}/address/${wallet.address}/utxo`);
const utxos = await utxoRes.json();
if (!Array.isArray(utxos) || utxos.length === 0) {
  console.error(`no signet UTXO for ${wallet.address} yet`);
  process.exit(2);
}
utxos.sort((a, b) => b.value - a.value);
const utxo = utxos[0];
const change = utxo.value - FEE;
if (change <= 0) {
  console.error("UTXO too small for the fee");
  process.exit(2);
}

const opretData = new TextEncoder().encode(OPRETURN);
const opretScript = concat(new Uint8Array([0x6a, opretData.length]), opretData);
const changeScript = concat(new Uint8Array([0x00, 0x14]), keyhash);
const outputs = [
  { value: 0, script: opretScript },
  { value: change, script: changeScript },
];
const outputsSerialized = concat(...outputs.map((o) => concat(u64(o.value), varint(o.script.length), o.script)));

const version = u32(2);
const locktime = u32(0);
const sequence = u32(0xfffffffd); // opt-in RBF
const outpoint = concat(Uint8Array.from(Buffer.from(utxo.txid, "hex")).reverse(), u32(utxo.vout));
const scriptCode = concat(new Uint8Array([0x19, 0x76, 0xa9, 0x14]), keyhash, new Uint8Array([0x88, 0xac]));

const preimage = concat(
  version,
  sha256d(outpoint),
  sha256d(sequence),
  outpoint,
  scriptCode,
  u64(utxo.value),
  sequence,
  sha256d(outputsSerialized),
  locktime,
  u32(1), // SIGHASH_ALL
);
const sighash = sha256d(preimage);
const compact = sign(sighash, priv, { lowS: true, prehash: false });

const derInt = (b) => {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let v = b.slice(i);
  if (v[0] & 0x80) v = Uint8Array.from([0, ...v]);
  return Uint8Array.from([0x02, v.length, ...v]);
};
const R = derInt(compact.subarray(0, 32));
const S = derInt(compact.subarray(32));
const der = Uint8Array.from([0x30, R.length + S.length, ...R, ...S]);
const sigWithType = concat(der, new Uint8Array([1]));
const witness = concat(varint(2), varint(sigWithType.length), sigWithType, varint(pub.length), pub);

const legacy = concat(
  version,
  varint(1),
  outpoint,
  varint(0),
  sequence,
  varint(outputs.length),
  outputsSerialized,
  locktime,
);
const full = concat(
  version,
  new Uint8Array([0, 1]),
  varint(1),
  outpoint,
  varint(0),
  sequence,
  varint(outputs.length),
  outputsSerialized,
  witness,
  locktime,
);
const txid = hex(sha256d(legacy).slice().reverse());

const record = {
  created: new Date().toISOString(),
  network: "signet",
  address: wallet.address,
  utxo,
  fee: FEE,
  change,
  txid,
  hex: hex(full),
};
writeFileSync(".secrets/signet-spend.json", JSON.stringify(record, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ txid, vsize: Math.ceil(full.length / 4 + (legacy.length * 3) / 4), fee: FEE, change, file: ".secrets/signet-spend.json" }, null, 2));
