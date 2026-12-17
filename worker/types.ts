export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  /** Secret: `npx wrangler secret put SUBQ_API_KEY`. */
  SUBQ_API_KEY?: string;
  /** Optional var, default subq-savant-1.4. */
  SUBQ_MODEL?: string;
  /** Optional var, default https://api.subq.ai/v1. */
  SUBQ_API_BASE?: string;
}

export interface EsploraVout {
  scriptpubkey: string;
  scriptpubkey_asm: string;
  scriptpubkey_type: string;
  scriptpubkey_address?: string;
  value: number;
}

export interface EsploraVin {
  txid: string;
  vout: number;
  prevout: EsploraVout | null;
  scriptsig: string;
  scriptsig_asm: string;
  witness?: string[];
  is_coinbase: boolean;
  sequence: number;
  inner_witnessscript_asm?: string;
}

export interface EsploraStatus {
  confirmed: boolean;
  block_height?: number;
  block_hash?: string;
  block_time?: number;
}

export interface EsploraTx {
  txid: string;
  version: number;
  locktime: number;
  vin: EsploraVin[];
  vout: EsploraVout[];
  size: number;
  weight: number;
  fee: number;
  status: EsploraStatus;
}

export interface EsploraBlock {
  id: string;
  height: number;
  version: number;
  timestamp: number;
  tx_count: number;
  size: number;
  weight: number;
  merkle_root: string;
  previousblockhash: string | null;
  mediantime: number;
  nonce: number;
  bits: number;
  difficulty: number;
}

export interface PqsbRow {
  txid: string;
  block_height: number | null;
  block_hash: string | null;
  block_time: number | null;
  kind: string;
  confidence: string;
  script_bytes: number | null;
  ops: number | null;
  witness_items: number | null;
  level_hint: string | null;
  note: string | null;
  source: string;
  verified: number;
  created_at: number;
}
