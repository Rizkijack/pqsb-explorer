import type { Env, EsploraTx, PqsbRegistryRow, PqsbRow, PqsbStats } from "./types";
import { getPqsbReviewStats, listPqsbRegistry } from "./pqsbReview";

export interface OpCounts {
  ops: number;
  checksig: number;
  checkmultisig: number;
  ripemd160: number;
  twodrop: number;
  codeseparator: number;
  roll: number;
  pick: number;
}

export interface PqsbHit {
  isPqsb: boolean;
  confidence: "strong" | "weak" | "none";
  kind: "segwit" | "legacy" | "unknown";
  scriptBytes: number;
  ops: OpCounts;
  witnessItems: number;
  hasNonceOutput: boolean;
  evidence: string[];
}

const EMPTY_OPS: OpCounts = {
  ops: 0,
  checksig: 0,
  checkmultisig: 0,
  ripemd160: 0,
  twodrop: 0,
  codeseparator: 0,
  roll: 0,
  pick: 0,
};

/**
 * Walk a raw script hex string and count the opcodes that characterise a
 * PQSB lock: many OP_CHECKSIG blocks, OP_RIPEMD160 tag checks, OP_2DROP pool
 * clearing, OP_CODESEPARATOR digest contexts and OP_ROLL selections.
 */
export function countOps(hex: string): OpCounts {
  const counts: OpCounts = { ...EMPTY_OPS };
  const clean = hex.trim().toLowerCase();
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i++];
    counts.ops++;
    switch (op) {
      case 0xac:
        counts.checksig++;
        break;
      case 0xae:
        counts.checkmultisig++;
        break;
      case 0xa6:
        counts.ripemd160++;
        break;
      case 0x6d:
        counts.twodrop++;
        break;
      case 0xab:
        counts.codeseparator++;
        break;
      case 0x7a:
        counts.roll++;
        break;
      case 0x79:
        counts.pick++;
        break;
      default:
        break;
    }
    if (op >= 0x01 && op <= 0x4b) i += op;
    else if (op === 0x4c) {
      const n = bytes[i] ?? 0;
      i += 1 + n;
    } else if (op === 0x4d) {
      const n = (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
      i += 2 + n;
    } else if (op === 0x4e) {
      const n =
        ((bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8) | ((bytes[i + 2] ?? 0) << 16) | ((bytes[i + 3] ?? 0) << 24)) >>> 0;
      i += 4 + n;
    }
  }
  return counts;
}

/**
 * Heuristic PQSB fingerprint. The authoritative scanner is `qsb2 scan` in the
 * PQSB repository, which needs a Bitcoin Core node and the consensus library;
 * this detector only looks at the shapes a PQSB spend leaves on chain.
 */
export function detectPqsb(tx: EsploraTx): PqsbHit {
  let best: PqsbHit = {
    isPqsb: false,
    confidence: "none",
    kind: "unknown",
    scriptBytes: 0,
    ops: { ...EMPTY_OPS },
    witnessItems: 0,
    hasNonceOutput: false,
    evidence: [],
  };

  for (const vin of tx.vin) {
    const witness = vin.witness ?? [];
    if (witness.length < 2) continue;
    const scriptHex = witness[witness.length - 1];
    const bytes = Math.floor(scriptHex.length / 2);
    if (bytes < 800) continue;
    const ops = countOps(scriptHex);
    const checksigShape =
      ops.checksig >= 12 && ops.twodrop >= 8 && (ops.ripemd160 >= 2 || ops.codeseparator >= 1);
    const poolShape = ops.twodrop >= 20 && ops.codeseparator >= 3 && witness.length >= 20;
    const strong = bytes >= 1500 && bytes <= 3700 && (checksigShape || poolShape);
    const weak = bytes >= 800 && bytes <= 4200 && witness.length >= 8 && (ops.twodrop >= 10 || ops.checksig >= 8);
    if (!strong && !weak) continue;
    if (bytes <= best.scriptBytes) continue;
    const evidence = [
      `${witness.length} witness items`,
      `${bytes.toLocaleString()} byte witness script`,
      `${ops.checksig} OP_CHECKSIG, ${ops.ripemd160} OP_RIPEMD160, ${ops.twodrop} OP_2DROP`,
    ];
    if (ops.codeseparator) evidence.push(`${ops.codeseparator} OP_CODESEPARATOR`);
    best = {
      isPqsb: true,
      confidence: strong ? "strong" : "weak",
      kind: "segwit",
      scriptBytes: bytes,
      ops,
      witnessItems: witness.length,
      hasNonceOutput: false,
      evidence,
    };
  }

  const bareScripts: { hex: string; where: string }[] = [];
  for (const vin of tx.vin) {
    if (vin.prevout?.scriptpubkey) bareScripts.push({ hex: vin.prevout.scriptpubkey, where: "prevout being spent" });
  }
  for (const vout of tx.vout) bareScripts.push({ hex: vout.scriptpubkey, where: "output" });

  for (const { hex, where } of bareScripts) {
    const bytes = Math.floor(hex.length / 2);
    if (bytes < 4000) continue;
    const ops = countOps(hex);
    const strong =
      bytes >= 9000 && bytes <= 10100 && (ops.codeseparator >= 1 || ops.checkmultisig >= 2 || ops.checksig >= 1);
    if (!strong) continue;
    if (best.isPqsb && best.scriptBytes >= bytes) continue;
    best = {
      isPqsb: true,
      confidence: "strong",
      kind: "legacy",
      scriptBytes: bytes,
      ops,
      witnessItems: 0,
      hasNonceOutput: false,
      evidence: [
        `${bytes.toLocaleString()} byte bare script in the ${where}`,
        `${ops.checkmultisig} OP_CHECKMULTISIG, ${ops.checksig} OP_CHECKSIG, ${ops.codeseparator} OP_CODESEPARATOR`,
      ],
    };
  }

  best.hasNonceOutput = tx.vout.some(
    (v) => v.scriptpubkey_type === "nulldata" && /^6a20[0-9a-f]{64}$/.test(v.scriptpubkey.toLowerCase()),
  );
  if (best.isPqsb && best.hasNonceOutput) best.evidence.push("32-byte OP_RETURN nonce output");
  return best;
}

export async function insertHit(
  env: Env,
  tx: EsploraTx,
  hit: PqsbHit,
  source: string,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO pqsb_tx
      (txid, block_height, block_hash, block_time, kind, confidence, script_bytes, ops, witness_items,
       level_hint, note, source, verified, has_nonce_output, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, ?)`,
  )
    .bind(
      tx.txid,
      tx.status.block_height ?? null,
      tx.status.block_hash ?? null,
      tx.status.block_time ?? null,
      hit.kind,
      hit.confidence,
      hit.scriptBytes,
      hit.ops.ops,
      hit.witnessItems,
      source,
      hit.hasNonceOutput ? 1 : 0,
      now,
    )
    .run();
  const inserted = (res.meta?.changes ?? 0) > 0;
  if (!inserted) {
    // A candidate first seen in the mempool has no block data. When a later
    // confirmed observation arrives, fill only the confirmation fields; keep
    // source, paper verification, review state and all audit fields intact.
    const confirmation = confirmedBlockFields(tx);
    if (confirmation) {
      await env.DB.prepare(
        `UPDATE pqsb_tx
         SET block_height = ?, block_hash = ?, block_time = ?
         WHERE txid = ? AND block_height IS NULL`,
      )
        .bind(confirmation.block_height, confirmation.block_hash, confirmation.block_time, tx.txid)
        .run();
    }
  }
  return inserted;
}

/** Confirmation fields to merge into an existing candidate, or null for mempool txs. */
export function confirmedBlockFields(
  tx: EsploraTx,
): { block_height: number; block_hash: string | null; block_time: number | null } | null {
  if (!tx.status.confirmed || tx.status.block_height === undefined || tx.status.block_height === null) return null;
  return {
    block_height: tx.status.block_height,
    block_hash: tx.status.block_hash ?? null,
    block_time: tx.status.block_time ?? null,
  };
}

export async function listKnown(env: Env, limit = 100): Promise<PqsbRegistryRow[]> {
  return listPqsbRegistry(env, limit);
}

export async function getKnown(env: Env, txid: string): Promise<PqsbRow | null> {
  return await env.DB.prepare(`SELECT * FROM pqsb_tx WHERE txid = ?`).bind(txid).first<PqsbRow>();
}

export async function pqsbStats(env: Env): Promise<PqsbStats> {
  return getPqsbReviewStats(env);
}

export async function getCursor(env: Env): Promise<{ height: number; start: number } | null> {
  const row = await env.DB.prepare(`SELECT value FROM scan_state WHERE key = 'cursor'`).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as { height: number; start: number };
  } catch {
    return null;
  }
}

export async function saveCursor(env: Env, cursor: { height: number; start: number }): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO scan_state (key, value) VALUES ('cursor', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  )
    .bind(JSON.stringify(cursor))
    .run();
}
