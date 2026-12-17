-- Alert rules and in-app/Telegram delivery events.
--
-- Each rule has a random management token returned once at creation. Only its
-- SHA-256 hash is stored; every read, update, delete, event query and test
-- requires that token as an Authorization: Bearer credential. State is a small
-- JSON checkpoint used for baselines, edge detection and fair rotation.
-- Events are deduplicated per rule by event_key and retained for 30 days.

CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL
    CHECK (network IN ('mainnet', 'testnet', 'testnet4', 'signet')),
  type TEXT NOT NULL
    CHECK (type IN ('address_activity', 'tx_confirmation', 'fee_threshold', 'pqsb_candidate')),
  target TEXT NOT NULL,
  threshold REAL,
  comparator TEXT,
  direction TEXT CHECK (direction IN ('incoming', 'outgoing', 'both')),
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'telegram')),
  destination TEXT NOT NULL DEFAULT '', -- Telegram chat id; empty for in_app
  token_hash TEXT NOT NULL,             -- sha256 hex; plaintext token never stored
  state TEXT NOT NULL DEFAULT '{}',     -- JSON checkpoint, bounded by writer
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL,          -- unix seconds
  updated_at INTEGER NOT NULL,
  last_checked_at INTEGER,
  last_triggered_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_alert_rules_rotation
  ON alert_rules (enabled, last_checked_at ASC, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_alert_rules_network
  ON alert_rules (network, created_at DESC);

CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  network TEXT NOT NULL,
  type TEXT NOT NULL,
  target TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'telegram')),
  destination TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  delivery_status TEXT NOT NULL
    CHECK (delivery_status IN ('in_app', 'pending', 'delivered', 'failed', 'skipped')),
  delivery_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,          -- unix seconds
  delivered_at INTEGER,
  UNIQUE (rule_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_alert_events_rule
  ON alert_events (rule_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_retention
  ON alert_events (created_at);