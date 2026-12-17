export interface Vout {
  scriptpubkey: string;
  scriptpubkey_asm: string;
  scriptpubkey_type: string;
  scriptpubkey_address?: string;
  value: number;
}

export interface Vin {
  txid: string;
  vout: number;
  prevout: Vout | null;
  scriptsig: string;
  scriptsig_asm: string;
  witness?: string[];
  is_coinbase: boolean;
  sequence: number;
  inner_witnessscript_asm?: string;
}

export interface TxStatus {
  confirmed: boolean;
  block_height?: number;
  block_hash?: string;
  block_time?: number;
}

export interface TxOutspend {
  spent: boolean;
  txid?: string;
  vin?: number;
  status?: TxStatus;
}

export interface Tx {
  txid: string;
  version: number;
  locktime: number;
  vin: Vin[];
  vout: Vout[];
  size: number;
  weight: number;
  fee: number;
  status: TxStatus;
}

export interface Block {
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

export interface RecentTx {
  txid: string;
  fee: number;
  vsize: number;
  value: number;
}

export interface AddressStats {
  address: string;
  chain_stats: ChainStats;
  mempool_stats: ChainStats;
}

export interface ChainStats {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
}

export interface Utxo {
  txid: string;
  vout: number;
  status: TxStatus;
  value: number;
}

export interface Fees {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee: number;
  minimumFee: number;
}

export interface MempoolInfo {
  count: number;
  vsize: number;
  total_fee: number;
  fee_histogram: [number, number][];
}

export interface DifficultyAdjustment {
  progressPercent: number;
  difficultyChange: number;
  estimatedRetargetDate: number;
  remainingBlocks: number;
  remainingTime: number;
  previousRetarget: number;
  nextRetargetHeight: number;
  timeAvg: number;
  timeOffset: number;
  expectedBlocks: number;
}

export interface Price {
  time: number;
  USD: number;
  GBP: number;
  EUR: number;
  [key: string]: number;
}

export interface Network {
  tip: Block | null;
  mempool: MempoolInfo | null;
  fees: Fees | null;
  difficulty: DifficultyAdjustment | null;
  price: Price | null;
}

export interface MempoolBlock {
  blockVSize: number;
  nTx: number;
  totalFees: number;
  medianFee: number;
  feeRange: number[];
}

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

export interface PqsbDetection {
  isPqsb: boolean;
  confidence: "strong" | "weak" | "none";
  kind: "segwit" | "legacy" | "unknown";
  scriptBytes: number;
  ops: OpCounts;
  witnessItems: number;
  hasNonceOutput: boolean;
  evidence: string[];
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

export interface PqsbTxLookup {
  txid: string;
  known: PqsbRow | null;
  detection: PqsbDetection;
}

export interface PqsbScanResult {
  block: string;
  height: number;
  txCount: number;
  start: number;
  scanned: number;
  nextStart: number | null;
  hits: ({ txid: string; inserted: boolean } & PqsbDetection)[];
}

export interface ExplainResult {
  txid: string;
  explanation: string;
  model: string;
  cached: boolean;
  promptChars: number;
}

export interface FngEntry {
  value: string;
  value_classification: string;
  timestamp: string;
}

export interface FngResponse {
  name: string;
  data: FngEntry[];
}

export interface LightningStats {
  id: number;
  added: string;
  channel_count: number;
  node_count: number;
  total_capacity: number;
  tor_nodes: number;
  clearnet_nodes: number;
  clearnet_tor_nodes: number;
  unannounced_nodes: number;
  avg_capacity: number;
  med_capacity: number;
  avg_fee_rate: number;
  med_fee_rate: number;
  avg_base_fee_mtokens: number;
  med_base_fee_mtokens: number;
}

export interface LightningNodeRow {
  publicKey: string;
  alias: string;
  channels: number;
  capacity: number;
  firstSeen: number;
  updatedAt: number;
  city?: Record<string, string>;
  country?: Record<string, string>;
}

export interface LightningSearchNode {
  public_key: string;
  alias: string;
  capacity: number | null;
  channels: number | null;
  status: number;
}

export interface LightningNodeDetail {
  public_key: string;
  alias: string;
  capacity?: number;
  active_channel_count?: number;
  opened_channel_count?: number;
  closed_channel_count?: number;
  sockets?: string;
  as_number?: number;
  as_organization?: string;
  city?: Record<string, string>;
  country?: Record<string, string>;
  iso_code?: string;
  latitude?: number;
  longitude?: number;
  first_seen?: number;
  updated_at?: number;
}

export interface MiningPools {
  pools: {
    poolId: number;
    name: string;
    link?: string;
    blockCount: number;
    rank: number;
    emptyBlocks: number;
    slug: string;
    avgMatchRate?: number;
    avgFeeDelta?: string;
  }[];
  blockCount: number;
  lastEstimatedHashrate?: number;
}

export interface MiningHashrate {
  currentHashrate: number;
  currentDifficulty: number;
  hashrates: { timestamp: number; avgHashrate: number }[];
  difficulty: { time: number; height: number; difficulty: number; adjustment: number }[];
}

export interface MiningHistory {
  hashrates: { timestamp: number; avgHashrate: number }[];
  difficulty: { time: number; height: number; difficulty: number; adjustment: number }[];
  currentHashrate: number;
  currentDifficulty: number;
}

export interface MiningData {
  difficulty: DifficultyAdjustment | null;
  pools: MiningPools | null;
  hashrate: MiningHashrate | null;
}

export interface SearchResult {
  type: "block" | "tx" | "address" | "none";
  id?: string;
  height?: number;
  query?: string;
}
