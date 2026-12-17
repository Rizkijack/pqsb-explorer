export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  /** Secret: `npx wrangler secret put SUBQ_API_KEY`. */
  SUBQ_API_KEY?: string;
  /** Optional var, default subq-savant-1.4. */
  SUBQ_MODEL?: string;
  /** Optional var, default https://api.subq.ai/v1. */
  SUBQ_API_BASE?: string;
  /** Secret required for every PQSB review/admin mutation. */
  PQSB_ADMIN_TOKEN?: string;
  /** Optional qsb2 verifier sidecar endpoint. HTTPS except localhost HTTP. */
  QSB_VERIFIER_URL?: string;
  /** Optional bearer token sent to the qsb2 verifier sidecar. */
  QSB_VERIFIER_TOKEN?: string;
  /** Optional Telegram Bot API token. Enables Telegram delivery for alert rules. */
  TELEGRAM_BOT_TOKEN?: string;
  /** Optional separate alert-admin token; PQSB_ADMIN_TOKEN is also accepted. */
  ALERT_ADMIN_TOKEN?: string;
  /** Anonymous Savant per-IP quota overrides (decimal strings in wrangler vars). */
  SAVANT_ASK_IP_LIMIT?: string;
  SAVANT_ASK_IP_WINDOW_SECONDS?: string;
  SAVANT_GENERATION_IP_LIMIT?: string;
  SAVANT_GENERATION_IP_WINDOW_SECONDS?: string;
  SAVANT_REFRESH_IP_LIMIT?: string;
  SAVANT_REFRESH_IP_WINDOW_SECONDS?: string;
  /** Anonymous alert creation/test quota overrides. */
  ALERT_CREATE_IP_LIMIT?: string;
  ALERT_CREATE_IP_WINDOW_SECONDS?: string;
  ALERT_MAX_ACTIVE_RULES_PER_CLIENT?: string;
  ALERT_RULE_TTL_SECONDS?: string;
  ALERT_TEST_RULE_LIMIT?: string;
  ALERT_TEST_RULE_WINDOW_SECONDS?: string;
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
  /** Paper provenance only. External qsb2 verification is stored separately. */
  verified: number;
  created_at: number;
  has_nonce_output?: number | null;
  review_status?: PqsbReviewStatus;
  review_note?: string | null;
  reviewer?: string | null;
  reviewed_at?: number | null;
  review_updated_at?: number | null;
}

export type PqsbReviewStatus = "candidate" | "under_review" | "false_positive";
export type PqsbRegistryState =
  | "paper_verified"
  | "candidate"
  | "under_review"
  | "false_positive"
  | "externally_verified";

export interface PqsbReviewFields {
  review_status: PqsbReviewStatus;
  review_note: string | null;
  reviewer: string | null;
  reviewed_at: number | null;
  review_updated_at: number | null;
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

export type PqsbVerificationStatus = "verified" | "not_verified" | "error" | "timeout";

export interface PqsbVerificationRow {
  id: number;
  txid: string;
  method: string;
  status: PqsbVerificationStatus;
  verifier_version: string | null;
  evidence_json: string | null;
  error_json: string | null;
  created_at: number;
}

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

export interface PqsbStats {
  /** Active registry rows (false positives excluded). */
  total: number;
  activeTotal: number;
  /** All rows including auditable false positives. */
  registryTotal: number;
  /** Backward-compatible alias for paperVerified. */
  verified: number;
  paperVerified: number;
  externallyVerified: number;
  candidates: number;
  underReview: number;
  falsePositives: number;
}

export type PqsbScanSource = "cron" | "on-demand";
export type PqsbScanRunStatus = "running" | "ok" | "partial" | "error";

export interface PqsbScanCursor {
  height: number;
  start: number;
}

export interface PqsbScanRun {
  id: number;
  source: PqsbScanSource;
  status: PqsbScanRunStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  blocksScanned: number;
  txsScanned: number;
  hits: number;
  error: string | null;
}

export interface PqsbScanBlock {
  height: number;
  hash: string | null;
  txCount: number;
  scannedTx: number;
  hits: number;
  firstScanAt: number;
  lastScanAt: number;
  error: string | null;
  nextStart: number | null;
}

export interface PqsbScanTotals {
  /** Runs currently retained by bounded scanner telemetry. */
  runs: number;
  blocksScanned: number;
  txsScanned: number;
  hits: number;
}

export interface PqsbScanState {
  network: string;
  cursor: PqsbScanCursor | null;
  tip: { height: number; hash: string | null } | null;
  lag: number | null;
  lastRun: PqsbScanRun | null;
  totals: PqsbScanTotals;
}

export type AlertNetwork = "mainnet" | "testnet" | "testnet4" | "signet";
export type AlertRuleType = "address_activity" | "tx_confirmation" | "fee_threshold" | "pqsb_candidate";
export type AlertChannel = "in_app" | "telegram";
export type AlertDirection = "incoming" | "outgoing" | "both";
export type AlertDeliveryStatus = "in_app" | "pending" | "delivered" | "failed" | "skipped";

/** Internal D1 row. token_hash must never be returned by the API. */
export interface AlertRuleRecord {
  id: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  threshold: number | null;
  comparator: string | null;
  direction: AlertDirection | null;
  channel: AlertChannel;
  destination: string;
  token_hash: string;
  state: string;
  enabled: number;
  created_at: number;
  updated_at: number;
  last_checked_at: number | null;
  last_triggered_at: number | null;
  client_key?: string;
  expires_at?: number | null;
  last_client_seen_at?: number | null;
}

/** Public rule shape returned only after per-rule bearer-token auth. */
export interface AlertRule {
  id: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  threshold: number | null;
  comparator: string | null;
  direction: AlertDirection | null;
  channel: AlertChannel;
  destination: string;
  state: Record<string, unknown>;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number | null;
  lastTriggeredAt: number | null;
  expiresAt: number | null;
  lastClientSeenAt: number | null;
}

export interface AlertEvent {
  id: number;
  ruleId: string;
  eventKey: string;
  network: AlertNetwork;
  type: AlertRuleType;
  target: string;
  channel: AlertChannel;
  destination: string;
  title: string;
  body: string;
  payload: unknown;
  deliveryStatus: AlertDeliveryStatus;
  deliveryError: string | null;
  attempts: number;
  createdAt: number;
  deliveredAt: number | null;
}
