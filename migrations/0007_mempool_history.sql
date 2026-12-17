-- Mempool history and transaction lifecycle/RBF tracking.
--
-- Snapshots are one aggregate row per network and unix-second timestamp. The
-- lifecycle tables store only public transaction data (txids and spent
-- outpoints); no xpubs, addresses, or private wallet material belong here.
-- All timestamps are unix seconds. Retention is enforced by pruneHistory().

CREATE TABLE IF NOT EXISTS mempool_snapshots (
  network TEXT NOT NULL,
  ts INTEGER NOT NULL,                     -- unix seconds, bucketed by writer
  count INTEGER NOT NULL CHECK (count >= 0),
  vsize INTEGER NOT NULL CHECK (vsize >= 0),
  total_fee INTEGER NOT NULL CHECK (total_fee >= 0),
  fee_histogram TEXT NOT NULL DEFAULT '[]', -- JSON: [[sat/vB, vsize], ...]
  fees TEXT NOT NULL DEFAULT '{}',          -- JSON: recommended fee rates
  PRIMARY KEY (network, ts)
);

CREATE INDEX IF NOT EXISTS idx_mempool_snapshots_network_ts
  ON mempool_snapshots (network, ts DESC);
CREATE INDEX IF NOT EXISTS idx_mempool_snapshots_retention
  ON mempool_snapshots (ts);

CREATE TABLE IF NOT EXISTS tx_lifecycle (
  network TEXT NOT NULL,
  txid TEXT NOT NULL,
  input_outpoints TEXT NOT NULL DEFAULT '[]', -- JSON: [{"txid":...,"vout":...}]
  state TEXT NOT NULL CHECK (state IN (
    'mempool', 'confirmed', 'dropped_candidate', 'replaced', 'unknown'
  )),
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  confirmed_height INTEGER,
  replacement_txid TEXT,
  last_error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (network, txid)
);

CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_rotation
  ON tx_lifecycle (state, updated_at ASC, network, txid);
CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_network_updated
  ON tx_lifecycle (network, updated_at ASC);

CREATE TABLE IF NOT EXISTS tx_lifecycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  network TEXT NOT NULL,
  txid TEXT NOT NULL,
  ts INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'mempool', 'confirmed', 'dropped_candidate', 'replaced', 'unknown'
  )),
  detail TEXT NOT NULL DEFAULT '{}',        -- JSON evidence for this transition
  UNIQUE (network, txid, ts, state)
);

CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_events_tx
  ON tx_lifecycle_events (network, txid, ts ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_tx_lifecycle_events_retention
  ON tx_lifecycle_events (ts);