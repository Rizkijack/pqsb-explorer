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

export type PqsbReviewStatus = "candidate" | "under_review" | "false_positive";
export type PqsbRegistryState =
  | "paper_verified"
  | "candidate"
  | "under_review"
  | "false_positive"
  | "externally_verified";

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
  /** Paper provenance only. External qsb2 verification is exposed separately. */
  verified: number;
  created_at: number;
  has_nonce_output?: number | null;
  review_status?: PqsbReviewStatus;
  review_note?: string | null;
  reviewer?: string | null;
  reviewed_at?: number | null;
  review_updated_at?: number | null;
}

export interface PqsbRegistryRow extends PqsbRow {
  review_status: PqsbReviewStatus;
  review_note: string | null;
  reviewer: string | null;
  reviewed_at: number | null;
  review_updated_at: number | null;
  paper_verified: boolean;
  external_verified: boolean;
  external_verified_at: number | null;
  external_verifier_version: string | null;
  verification_count: number;
  state: PqsbRegistryState;
}

export interface PqsbStats {
  total: number;
  activeTotal: number;
  registryTotal: number;
  verified: number;
  paperVerified: number;
  externallyVerified: number;
  candidates: number;
  underReview: number;
  falsePositives: number;
}

export type PqsbVerificationStatus = "verified" | "not_verified" | "error" | "timeout";

export interface PqsbVerification {
  id: number;
  txid: string;
  method: string;
  status: PqsbVerificationStatus;
  verifier_version: string | null;
  evidence: unknown;
  error: unknown;
  created_at: number;
}

export interface PqsbReviewConfig {
  network: string;
  adminConfigured: boolean;
  verifier: { configured: boolean; reason: string | null };
  adminHeader: string;
  paperVerification: string;
  externalVerification: string;
}

export interface PqsbReviewQueue {
  network: string;
  filter: string;
  count: number;
  items: PqsbRegistryRow[];
}

export interface PqsbReviewDetail {
  txid: string;
  item: PqsbRegistryRow;
  state: PqsbRegistryState;
  verifications: PqsbVerification[];
}

export interface PqsbTxLookup {
  txid: string;
  known: PqsbRegistryRow | null;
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
  txid?: string;
  scope?: SavantScope;
  subject?: string;
  network?: string;
  contextVersion?: number;
  explanation: string;
  model: string;
  cached: boolean;
  promptChars: number;
  evidence?: SavantEvidence | null;
  truncated?: boolean;
}

export type SavantScope = "tx" | "block" | "address" | "pqsb";

export interface SavantEvidenceFact {
  label: string;
  value: string;
}

export interface SavantEvidenceSection {
  title: string;
  lines: string[];
}

export interface SavantLimits {
  sampled: number;
  total: number | null;
  unit: string;
  note: string;
}

export interface SavantEvidence {
  scope: SavantScope;
  subject: string;
  network: string;
  contextVersion: number;
  summary: string;
  facts: SavantEvidenceFact[];
  sections: SavantEvidenceSection[];
  warnings: string[];
  limits: SavantLimits | null;
  truncated: boolean;
}

export interface SavantEvidenceResult {
  scope: SavantScope;
  subject: string;
  network: string;
  contextVersion: number;
  evidence: SavantEvidence;
  promptChars: number;
  truncated: boolean;
}

export interface SavantAskResult {
  scope: SavantScope;
  subject: string;
  network: string;
  contextVersion: number;
  question: string;
  answer: string;
  model: string;
  cached: boolean;
  promptChars: number;
  evidence: SavantEvidence | null;
  truncated: boolean;
}

export interface SavantConfig {
  configured: boolean;
  model: string;
  contextVersion: number;
  scopes: SavantScope[];
  cache: string;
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
