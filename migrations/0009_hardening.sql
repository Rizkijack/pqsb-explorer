-- Abuse controls and bounded background-work hardening.
--
-- 1. D1-backed fixed-window quotas for anonymous Savant, alert and history
--    tracking paths. Subjects are hashes/opaque keys, never raw IP addresses.
-- 2. Alert ownership expiry plus creator keys for per-client quotas.
-- 3. History poll rotation/attempts, replacement-search evidence and a
--    per-client tracking association table.
--
-- All timestamps are unix seconds. Every table is bounded by the Worker's
-- retention/pruning paths.

CREATE TABLE IF NOT EXISTS rate_limit_windows (
  bucket TEXT NOT NULL,
  subject TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, subject, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_windows_retention
  ON rate_limit_windows (window_start);
CREATE INDEX IF NOT EXISTS idx_rate_limit_windows_updated
  ON rate_limit_windows (updated_at);

-- Savant Q&A/answer cache retention scans by task and age; per-subject caps
-- use the subject/task/created ordering.
CREATE INDEX IF NOT EXISTS idx_ai_savant_task_created
  ON ai_savant_cache (task, created_at DESC, cache_key DESC);
CREATE INDEX IF NOT EXISTS idx_ai_savant_subject_task_created
  ON ai_savant_cache (scope, network, subject, task, created_at DESC, cache_key DESC);

-- Anonymous alert creation is tied to an opaque per-IP client key. Rules
-- expire unless their token holder interacts with them; the cron skips expired
-- rules and the admin cleanup endpoint can delete them with their events.
ALTER TABLE alert_rules ADD COLUMN client_key TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE alert_rules ADD COLUMN expires_at INTEGER;
ALTER TABLE alert_rules ADD COLUMN last_client_seen_at INTEGER;

UPDATE alert_rules
SET expires_at = COALESCE(last_client_seen_at, updated_at, created_at) + 2592000
WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_alert_rules_client_active
  ON alert_rules (client_key, enabled, expires_at);
CREATE INDEX IF NOT EXISTS idx_alert_rules_expiry
  ON alert_rules (enabled, expires_at);
CREATE INDEX IF NOT EXISTS idx_alert_rules_rotation_hardened
  ON alert_rules (enabled, expires_at, last_checked_at ASC, created_at ASC, id ASC);

-- Rotation is separate from lifecycle retention. poll_attempts/last_polled_at
-- bound repeated misses; last_seen drives unknown/dropped-row aging.
ALTER TABLE tx_lifecycle ADD COLUMN poll_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tx_lifecycle ADD COLUMN last_polled_at INTEGER;
ALTER TABLE tx_lifecycle ADD COLUMN client_key TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE tx_lifecycle ADD COLUMN replacement_evidence TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_poll_rotation
  ON tx_lifecycle (state, poll_attempts, last_polled_at ASC, last_seen ASC, network, txid);
CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_age_state
  ON tx_lifecycle (state, last_seen ASC, network, txid);
CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_client
  ON tx_lifecycle (client_key, last_seen DESC);

-- A client may track the same public txid as another client without sharing
-- ownership. This association table is the quota/cleanup boundary for the
-- future history route.
CREATE TABLE IF NOT EXISTS tx_lifecycle_clients (
  network TEXT NOT NULL,
  txid TEXT NOT NULL,
  client_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (network, txid, client_key)
);

CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_clients_client
  ON tx_lifecycle_clients (client_key, last_seen_at DESC, network, txid);
CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_clients_tx
  ON tx_lifecycle_clients (network, txid);