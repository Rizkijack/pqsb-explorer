// Minimal Bitcoin transaction decoder for the preview/broadcast tool.
// Consensus serialization, txid/wtxid (double SHA-256 via WebCrypto), script
// classification and address encoding (base58check, bech32, bech32m).
// No external dependencies.

const HEX = "0123456789abcdef";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

export interface DecodedInput {
  txid: string;
  vout: number;
  scriptSig: string;
  sequence: number;
  witness: string[];
  coinbase: boolean;
}

export interface DecodedOutput {
  value: number;
  script: string;
  type: string;
  address?: string;
  data?: string;
}

export interface DecodedTx {
  txid: string;
  wtxid: string;
  version: number;
  locktime: number;
  segwit: boolean;
  inputs: DecodedInput[];
  outputs: DecodedOutput[];
  size: number;
  weight: number;
  vsize: number;
  totalOut: number;
}

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += HEX[x >> 4] + HEX[x & 15];
  return s;
}

export function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function sha256(b: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", b as unknown as ArrayBuffer);
  return new Uint8Array(digest);
}

async function sha256d(b: Uint8Array): Promise<Uint8Array> {
  return sha256(await sha256(b));
}

class Reader {
  pos = 0;
  constructor(private readonly b: Uint8Array) {}
  get remaining(): number {
    return this.b.length - this.pos;
  }
  peek(off = 0): number | undefined {
    return this.b[this.pos + off];
  }
  u8(): number {
    if (this.pos >= this.b.length) throw new Error("Unexpected end of transaction");
    return this.b[this.pos++];
  }
  u32(): number {
    const v =
      (this.b[this.pos] | (this.b[this.pos + 1] << 8) | (this.b[this.pos + 2] << 16) | (this.b[this.pos + 3] << 24)) >>> 0;
    this.pos += 4;
    return v;
  }
  u64(): bigint {
    let v = 0n;
    for (let i = 0; i < 8; i++) v |= BigInt(this.u8()) << BigInt(8 * i);
    return v;
  }
  take(n: number): Uint8Array {
    if (n > this.remaining) throw new Error("Unexpected end of transaction");
    const s = this.b.slice(this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
  varint(): number {
    const first = this.u8();
    if (first < 0xfd) return first;
    if (first === 0xfd) return this.u8() | (this.u8() << 8);
    if (first === 0xfe) return this.u32();
    const big = this.u64();
    if (big > 0xffffffffn) throw new Error("varint too large");
    return Number(big);
  }
}

export async function decodeTx(rawHex: string): Promise<DecodedTx> {
  const hex = rawHex.replace(/\s+/g, "").toLowerCase();
  if (!hex || hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) throw new Error("Not valid hex");
  const bytes = hexToBytes(hex);
  const r = new Reader(bytes);

  const version = r.u32() | 0;
  let segwit = false;
  if (r.peek() === 0x00 && r.peek(1) === 0x01) {
    r.u8();
    r.u8();
    segwit = true;
  }

  const vinStart = r.pos;
  const vinCount = r.varint();
  if (vinCount === 0 || vinCount > 100_000) throw new Error("Invalid input count");
  const inputs: DecodedInput[] = [];
  for (let i = 0; i < vinCount; i++) {
    const prev = r.take(32);
    const txid = bytesToHex(prev.slice().reverse());
    const vout = r.u32();
    const scriptLen = r.varint();
    const scriptSig = bytesToHex(r.take(scriptLen));
    const sequence = r.u32();
    inputs.push({
      txid,
      vout,
      scriptSig,
      sequence,
      witness: [],
      coinbase: /^0+$/.test(txid) && vout === 0xffffffff,
    });
  }

  const voutCount = r.varint();
  if (voutCount === 0 || voutCount > 100_000) throw new Error("Invalid output count");
  const outputs: DecodedOutput[] = [];
  for (let i = 0; i < voutCount; i++) {
    const value = Number(r.u64());
    if (!Number.isSafeInteger(value)) throw new Error("Output value out of range");
    const scriptLen = r.varint();
    const script = r.take(scriptLen);
    const cls = classifyScript(script);
    outputs.push({
      value,
      script: bytesToHex(script),
      type: cls.type,
      data: cls.data,
      address: await addressOf(script, cls.type),
    });
  }
  const voutEnd = r.pos;

  if (segwit) {
    for (const input of inputs) {
      const n = r.varint();
      if (n > 10_000) throw new Error("Invalid witness item count");
      for (let j = 0; j < n; j++) {
        const len = r.varint();
        input.witness.push(bytesToHex(r.take(len)));
      }
    }
  }

  const locktimeStart = r.pos;
  const locktime = r.u32();
  if (r.remaining !== 0) throw new Error("Trailing bytes after the transaction");

  const legacy = concat(bytes.subarray(0, 4), bytes.subarray(vinStart, voutEnd), bytes.subarray(locktimeStart, locktimeStart + 4));
  const txid = bytesToHex((await sha256d(legacy)).slice().reverse());
  const wtxid = bytesToHex((await sha256d(bytes)).slice().reverse());
  const weight = legacy.length * 4 + (bytes.length - legacy.length);

  return {
    txid,
    wtxid,
    version,
    locktime,
    segwit,
    inputs,
    outputs,
    size: bytes.length,
    weight,
    vsize: Math.ceil(weight / 4),
    totalOut: outputs.reduce((s, o) => s + o.value, 0),
  };
}

export function classifyScript(script: Uint8Array): { type: string; data?: string } {
  const h = bytesToHex(script);
  if (script.length === 0) return { type: "empty" };
  if (script[0] === 0x6a) return { type: "nulldata", data: opReturnData(script) };
  if (script.length === 25 && h.startsWith("76a914") && h.endsWith("88ac")) return { type: "p2pkh" };
  if (script.length === 23 && h.startsWith("a914") && h.endsWith("87")) return { type: "p2sh" };
  if (script.length === 35 && script[0] === 0x21 && script[34] === 0xac) return { type: "p2pk" };
  if (script.length === 67 && script[0] === 0x41 && script[66] === 0xac) return { type: "p2pk" };
  if (script.length >= 4 && (script[0] === 0x00 || (script[0] >= 0x51 && script[0] <= 0x60))) {
    const ver = script[0] === 0x00 ? 0 : script[0] - 0x50;
    const len = script[1];
    if (len >= 2 && len <= 40 && script.length === len + 2) {
      if (ver === 0 && len === 20) return { type: "p2wpkh" };
      if (ver === 0 && len === 32) return { type: "p2wsh" };
      if (ver === 1 && len === 32) return { type: "p2tr" };
      return { type: `witness_v${ver}` };
    }
  }
  return { type: "nonstandard" };
}

function opReturnData(s: Uint8Array): string {
  const chunks: Uint8Array[] = [];
  let i = 1;
  while (i < s.length) {
    const op = s[i++];
    let len = 0;
    if (op >= 1 && op <= 0x4b) len = op;
    else if (op === 0x4c && i < s.length) len = s[i++];
    else if (op === 0x4d && i + 1 < s.length) {
      len = s[i] | (s[i + 1] << 8);
      i += 2;
    } else break;
    if (i + len > s.length) break;
    chunks.push(s.subarray(i, i + len));
    i += len;
  }
  const all = concat(...chunks);
  let text = "";
  for (const b of all) text += b >= 32 && b < 127 ? String.fromCharCode(b) : ".";
  return text;
}

async function addressOf(script: Uint8Array, type: string): Promise<string | undefined> {
  try {
    if (type === "p2pkh") return await base58checkEncode(0x00, script.subarray(3, 23));
    if (type === "p2sh") return await base58checkEncode(0x05, script.subarray(2, 22));
    if (type === "p2wpkh" || type === "p2wsh") return bech32Encode("bc", [0, ...convertBits(script.subarray(2), 8, 5)]);
    if (type === "p2tr") return bech32mEncode("bc", [1, ...convertBits(script.subarray(2), 8, 5)]);
    if (type.startsWith("witness_v")) {
      const ver = Number(type.slice(9));
      const words = [ver, ...convertBits(script.subarray(2), 8, 5)];
      return ver === 0 ? bech32Encode("bc", words) : bech32mEncode("bc", words);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function base58checkEncode(prefix: number, payload: Uint8Array): Promise<string> {
  const data = concat(new Uint8Array([prefix]), payload);
  const full = concat(data, (await sha256d(data)).subarray(0, 4));
  let zeros = 0;
  while (zeros < full.length && full[zeros] === 0) zeros++;
  let num = 0n;
  for (const b of full) num = (num << 8n) | BigInt(b);
  let out = "";
  while (num > 0n) {
    out = B58[Number(num % 58n)] + out;
    num /= 58n;
  }
  return "1".repeat(zeros) + out;
}

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}

function encodeWith(hrp: string, data: number[], constant: number): string {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ constant;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => BECH32[d]).join("")}`;
}

export function bech32Encode(hrp: string, data: number[]): string {
  return encodeWith(hrp, data, 1);
}

export function bech32mEncode(hrp: string, data: number[]): string {
  return encodeWith(hrp, data, 0x2bc830a3);
}

export function convertBits(data: Uint8Array, from: number, to: number): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}
